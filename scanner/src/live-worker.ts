/**
 * InkGraph のリアルタイム読み取り（D143）。sendou.ink Scanner の Live モードと同じ考え方で、
 * キャプチャの映像をコマごとに受け取り、その場で検出器にかける Web Worker。
 *
 * 受け取る: { type:'init', assetsBase }                       → { type:'ready', missingIcons, missingAtlases }
 *          { type:'frame', t, bitmap }  （ImageBitmap を渡す）    → { type:'ack', t, read, ms, nextDue, events }
 *          { type:'build', id, from, to }                      → { type:'built', id, out }（reader.ts の BuiltOutput）
 * t は InkGraph のセッション時刻（秒）。試合の battle と同じ物差し。
 * 予定の検出器が無いコマは読み戻さずに捨てる（負荷を下げる）。
 *
 * Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE).
 */
import { decodePngAsync } from "./png-browser";
import { FRAME_HEIGHT, FRAME_WIDTH, ScannerReader } from "./reader";
import { loadBundledResources } from "./resources";

declare const self: {
	postMessage(m: unknown, transfer?: Transferable[]): void;
	onmessage: ((e: MessageEvent) => void) | null;
};

let reader: ScannerReader | null = null;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

async function init(assetsBase: string) {
	const base = assetsBase.endsWith("/") ? assetsBase : `${assetsBase}/`;
	const { resources, missingIcons, missingAtlases } = await loadBundledResources({
		read: async (rel) => {
			try {
				const res = await fetch(new URL(rel, base));
				return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
			} catch {
				return null;
			}
		},
		png: (bytes) => decodePngAsync(bytes),
	});
	reader = new ScannerReader(resources);
	canvas = new OffscreenCanvas(FRAME_WIDTH, FRAME_HEIGHT);
	ctx = canvas.getContext("2d", { willReadFrequently: true });
	self.postMessage({ type: "ready", missingIcons, missingAtlases });
}

async function frame(t: number, bitmap: ImageBitmap) {
	if (!reader || !ctx) {
		bitmap.close();
		return self.postMessage({ type: "ack", t, read: false, ms: 0, nextDue: t, events: 0 });
	}
	const due = reader.due(t);
	if (due.length === 0) {
		bitmap.close();
		return self.postMessage({ type: "ack", t, read: false, ms: 0, nextDue: reader.nextDueT(), events: reader.events.length });
	}
	const started = performance.now();
	ctx.drawImage(bitmap, 0, 0, FRAME_WIDTH, FRAME_HEIGHT);
	bitmap.close();
	const img = ctx.getImageData(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
	await reader.analyze({ width: FRAME_WIDTH, height: FRAME_HEIGHT, data: img.data }, t, due);
	self.postMessage({
		type: "ack",
		t,
		read: true,
		ms: Math.round(performance.now() - started),
		nextDue: reader.nextDueT(),
		events: reader.events.length,
	});
}

let chain: Promise<unknown> = Promise.resolve();
self.onmessage = (e: MessageEvent) => {
	const m = e.data;
	// 1 つずつ順に処理する（init が終わる前のコマ・build を待たせる）
	chain = chain
		.then(async () => {
			if (m.type === "init") await init(m.assetsBase);
			else if (m.type === "frame") await frame(m.t, m.bitmap);
			else if (m.type === "build") self.postMessage({ type: "built", id: m.id, out: reader ? reader.build(m.from, m.to) : null });
		})
		.catch((err) => {
			if (m.type === "frame") m.bitmap?.close?.();
			self.postMessage({ type: "error", id: m.id ?? null, of: m.type, error: String(err?.stack ?? err) });
		});
};
