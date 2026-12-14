/**
 * InkGraph に組み込んだ sendou.ink Scanner で、保存済みの録画を読み直す道具（D143）。
 * ふだんは試合中にリアルタイムで読む（live-worker.ts）。これは過去の録画や読み直し用。
 * 録画 1 本を読み、試合ごとの ScannerMatch と「復活まで」の画面（Death）を JSON で書く。
 *
 * sendou.ink の scripts/scanner/scan-vod.ts の「1 本の流れで ffmpeg のコマ割りどおりに読む」
 * 部分と同じ手順（DetectorScheduler → runDetectorPass → TimelineBuilder）を、
 * InkGraph 同梱の ffmpeg とアセットで動かす。GPU・replay・telemetry は持たない。
 *
 * Electron を Node として起動して動かす（ELECTRON_RUN_AS_NODE=1）。
 *   inkgraph-scanner.mjs --video <file> --ffmpeg <ffmpeg.exe> --assets <dir> --out <json>
 *                        [--fps 8] [--start S] [--duration S] [--events <events.jsonl>]
 * 進み具合は標準エラーに 1 行 JSON（{"progress": t}）で出す。
 *
 * Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE).
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as EventVersion from "~/features/scanner/core/event-version";
import { decodePng } from "./png-node";
import { FRAME_HEIGHT, FRAME_WIDTH, ScannerReader } from "./reader";
import { loadBundledResources } from "./resources";

const FRAME_BYTES = FRAME_WIDTH * FRAME_HEIGHT * 4;
const DEFAULT_FPS = 8;

interface Options {
	video: string;
	ffmpeg: string;
	assets: string;
	out: string;
	fps: number;
	start: number;
	duration: number | undefined;
	events: string | undefined;
}

function parseArgs(argv: string[]): Options {
	const o: Partial<Options> = { fps: DEFAULT_FPS, start: 0 };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const v = argv[i + 1];
		if (a === "--video") o.video = v;
		else if (a === "--ffmpeg") o.ffmpeg = v;
		else if (a === "--assets") o.assets = v;
		else if (a === "--out") o.out = v;
		else if (a === "--fps") o.fps = Number(v);
		else if (a === "--start") o.start = Number(v);
		else if (a === "--duration") o.duration = Number(v);
		else if (a === "--events") o.events = v;
		else throw new Error(`unknown argument ${a}`);
		i++;
	}
	if (!o.video || !o.ffmpeg || !o.assets || !o.out) {
		throw new Error("usage: --video <file> --ffmpeg <exe> --assets <dir> --out <json>");
	}
	if (!(o.fps! > 0) || !(o.start! >= 0)) throw new Error("bad --fps / --start");
	return o as Options;
}

async function scan(opts: Options, reader: ScannerReader) {
	const args = [
		"-hide_banner",
		"-loglevel",
		"error",
		...(opts.start > 0 ? ["-ss", String(opts.start)] : []),
		"-i",
		opts.video,
		...(opts.duration !== undefined ? ["-t", String(opts.duration)] : []),
		"-vf",
		`fps=${opts.fps},scale=${FRAME_WIDTH}:${FRAME_HEIGHT}`,
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgba",
		"pipe:1",
	];
	const ffmpeg = spawn(opts.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
	let ffmpegErr = "";
	ffmpeg.stderr.on("data", (d) => {
		ffmpegErr = (ffmpegErr + d).slice(-4000);
	});
	const closed = new Promise<number | null>((resolve, reject) => {
		ffmpeg.on("error", reject);
		ffmpeg.on("close", resolve);
	});
	const frameBuffer = Buffer.alloc(FRAME_BYTES);
	const pixels = new Uint8ClampedArray(frameBuffer.buffer, frameBuffer.byteOffset, FRAME_BYTES);
	let frameFill = 0;
	let decoded = 0;
	let nextProgress = opts.start;
	for await (const chunk of ffmpeg.stdout as AsyncIterable<Buffer>) {
		let offset = 0;
		while (offset < chunk.length) {
			const take = Math.min(FRAME_BYTES - frameFill, chunk.length - offset);
			chunk.copy(frameBuffer, frameFill, offset, offset + take);
			frameFill += take;
			offset += take;
			if (frameFill < FRAME_BYTES) continue;
			frameFill = 0;
			const t = opts.start + decoded / opts.fps;
			decoded++;
			if (t >= nextProgress) {
				process.stderr.write(`${JSON.stringify({ progress: Math.round(t), events: reader.events.length })}\n`);
				nextProgress = t + 10;
			}
			const due = reader.due(t);
			if (due.length === 0) continue;
			await reader.analyze({ width: FRAME_WIDTH, height: FRAME_HEIGHT, data: pixels }, t, due);
		}
	}
	const code = await closed;
	if (code !== 0) throw new Error(`ffmpeg exited with code ${code}: ${ffmpegErr.trim()}`);
	return decoded;
}

function roundFraction(_key: string, value: unknown) {
	return typeof value === "number" && !Number.isInteger(value) ? Math.round(value * 1e4) / 1e4 : value;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const started = Date.now();
	const { resources, missingIcons, missingAtlases } = await loadBundledResources({
		read: async (rel) => {
			try {
				return readFileSync(join(opts.assets, rel));
			} catch {
				return null;
			}
		},
		png: async (bytes) => decodePng(bytes),
	});
	const reader = new ScannerReader(resources, opts.start);
	const decoded = await scan(opts, reader);
	const out = reader.build();
	if (opts.events) {
		const lines = [
			JSON.stringify({ events: EventVersion.CURRENT, source: "inkgraph", fps: opts.fps, start: opts.start }),
			...reader.events.map(({ type, t, detectedAt, scores, data }) =>
				JSON.stringify({ type, t, detectedAt, scores, data }, roundFraction),
			),
		];
		writeFileSync(opts.events, `${lines.join("\n")}\n`);
	}
	writeFileSync(
		opts.out,
		JSON.stringify({
			...out,
			stats: {
				fps: opts.fps,
				frames_decoded: decoded,
				frames_analyzed: reader.analyzed,
				analyze_ms: Math.round(reader.ms),
				events: reader.events.length,
				seconds: Math.round((Date.now() - started) / 100) / 10,
				missing_icons: missingIcons,
				missing_atlases: missingAtlases,
			},
		}),
	);
}

main().catch((err) => {
	process.stderr.write(`${JSON.stringify({ error: String(err?.stack ?? err) })}\n`);
	process.exit(1);
});
