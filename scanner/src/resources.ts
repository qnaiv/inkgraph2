/**
 * ScoreboardResources from the assets bundled with InkGraph (web/public/scanner/assets).
 * Same sets sendou.ink's node/resources.ts and worker/resources.ts load, but every
 * image is a plain RGBA PNG (converted once by scanner/tools/convert-assets.mjs),
 * so neither side needs a native image library. `io` reads a file under the
 * assets folder (fs in Node, fetch in the worker) and decodes a PNG.
 *
 * Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE).
 */
import {
	loadPlannerStages,
	type PlannerManifest,
	type PlannerStage,
} from "~/features/scanner/core/detectors/minimap/stage";
import type { ScoreboardResources } from "~/features/scanner/core/detectors/scoreboard/index";
import { type AtlasMeta, type GlyphSet, loadGlyphSet } from "~/features/scanner/core/glyphs";
import type { FrameData } from "~/features/scanner/core/image";
import { assembleScoreboardResources } from "~/features/scanner/core/resources";

export interface AssetIO {
	/** bytes of a file under the assets folder; null when it is not there */
	read(rel: string): Promise<Uint8Array | null>;
	png(bytes: Uint8Array): Promise<FrameData>;
}

export interface LoadedResources {
	resources: ScoreboardResources;
	missingIcons: string[];
	missingAtlases: string[];
}

export async function loadBundledResources(io: AssetIO): Promise<LoadedResources> {
	const missingAtlases: string[] = [];
	const text = async (rel: string) => {
		const b = await io.read(rel);
		return b ? new TextDecoder().decode(b) : null;
	};
	const { resources, missingIcons } = await assembleScoreboardResources({
		readIcon: async (dir, id) => {
			const b = await io.read(`img/${dir}/${id}.png`);
			if (!b) throw new Error(`missing icon ${dir}/${id}`);
			return io.png(b);
		},
		loadAtlas: async (name) => {
			const [png, json] = await Promise.all([io.read(`glyphs/${name}.png`), text(`glyphs/${name}.json`)]);
			if (!png || !json) {
				missingAtlases.push(name);
				return () => null;
			}
			const meta = JSON.parse(json) as AtlasMeta;
			const image = await io.png(png);
			let set: GlyphSet | null = null;
			return () => {
				set ??= loadGlyphSet(image, meta);
				return set;
			};
		},
		loadPlannerStages: async () => {
			const [png, json] = await Promise.all([io.read("planner/signatures.png"), text("planner/manifest.json")]);
			if (!png || !json) {
				missingAtlases.push("planner");
				return () => null;
			}
			const manifest = JSON.parse(json) as PlannerManifest;
			const atlas = await io.png(png);
			let stages: PlannerStage[] | null = null;
			return () => {
				stages ??= loadPlannerStages(atlas, manifest);
				return stages;
			};
		},
	});
	return { resources, missingIcons, missingAtlases };
}
