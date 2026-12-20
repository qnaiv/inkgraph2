/**
 * One Scanner read of a stream of frames: the detectors, their scheduler and the
 * timeline, as sendou.ink runs them per frame (scripts/scanner/scan-vod.ts and
 * the Live tab's analyzer worker), plus the per-match output InkGraph keeps.
 * Shared by the realtime worker (live-worker.ts) and the recording tool (main.ts).
 *
 * Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE).
 */
import { runDetectorPass } from "~/features/scanner/core/detectors/frame-pass";
import type { ScoreboardResources } from "~/features/scanner/core/detectors/scoreboard/index";
import { createAllDetectors } from "~/features/scanner/core/detectors/registry";
import { DetectorScheduler } from "~/features/scanner/core/detectors/scheduler";
import type { DetectedEvent } from "~/features/scanner/core/events";
import * as EventVersion from "~/features/scanner/core/event-version";
import { type FrameData, imageFromFrameData, normalizeFrame } from "~/features/scanner/core/image";
import { buildScannerMatches } from "~/features/scanner/core/match-builder";
import { TimelineBuilder } from "~/features/scanner/core/timeline/index";

/** 出力の形の版。web/src/scanner_live.js・desktop/scanner/run.mjs・scanner_reading.js が見る */
export const OUTPUT_VERSION = 2;
/** 取り込んだ sendou.ink のコミット（build.mjs が vendor/sendou.ink/SOURCE.json から埋める） */
declare const __SENDOU_COMMIT__: string;
export const SENDOU_COMMIT: string = typeof __SENDOU_COMMIT__ === "string" ? __SENDOU_COMMIT__ : "unknown";
export const FRAME_WIDTH = 1920;
export const FRAME_HEIGHT = 1080;

export interface BuiltOutput {
	output: number;
	event_version: number;
	sendou_commit: string;
	/** 区間に重なった試合。結果画面が読めていない試合（unbacked）も入る */
	matches: { match: unknown; unbacked: boolean; sources: number | null }[];
	/** 自分がやられたときの「復活まで」の画面（Death）。倒した相手のブキ・名前 */
	deaths: { t: number; weaponId: number | null; weaponType: string | null; name: string | null }[];
}

export class ScannerReader {
	readonly detectors;
	readonly scheduler;
	readonly timeline = new TimelineBuilder();
	analyzed = 0;
	ms = 0;

	constructor(resources: ScoreboardResources, startT = 0) {
		this.detectors = createAllDetectors(resources);
		this.scheduler = new DetectorScheduler(this.detectors);
		this.scheduler.reset(startT);
	}

	/** Detectors due at `t`; an empty list means the frame need not be read back. */
	due(t: number): string[] {
		return this.scheduler.dueDetectors(t);
	}

	nextDueT(): number {
		return this.scheduler.nextDueT();
	}

	/** Runs the due detectors on one 1920x1080 RGBA frame taken at `t`. */
	async analyze(pixels: FrameData, t: number, due: string[]): Promise<void> {
		const started = performance.now();
		const frame = normalizeFrame(imageFromFrameData(pixels));
		await runDetectorPass({
			frame,
			t,
			detectors: this.detectors,
			due,
			scheduler: this.scheduler,
			timeline: this.timeline,
			telemetry: null,
			runSteps: undefined,
		});
		this.analyzed++;
		this.ms += performance.now() - started;
	}

	get events(): readonly DetectedEvent[] {
		return this.timeline.events as readonly DetectedEvent[];
	}

	/** The matches built from events between `from` and `to` (seconds on the reader's clock; whole timeline when omitted). */
	build(from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY): BuiltOutput {
		const events = this.events.filter((e) => e.t >= from && e.t <= to);
		const backed = new Set(buildScannerMatches(events).map((b) => b.match.startsAt));
		const built = buildScannerMatches(events, undefined, { unbacked: true });
		return {
			output: OUTPUT_VERSION,
			event_version: EventVersion.CURRENT,
			sendou_commit: SENDOU_COMMIT,
			matches: built.map((b) => ({
				match: b.match,
				unbacked: !backed.has(b.match.startsAt),
				sources: Array.isArray((b as { sources?: unknown }).sources) ? (b as { sources: unknown[] }).sources.length : null,
			})),
			deaths: events
				.filter((e) => e.type === "Death")
				.map((e) => {
					const d = e.data as { weaponId?: number; weaponType?: string; name?: string };
					return { t: e.t, weaponId: d.weaponId ?? null, weaponType: d.weaponType ?? null, name: d.name ?? null };
				}),
		};
	}

}
