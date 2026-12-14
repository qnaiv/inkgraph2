/**
 * sendou-ink/assets の Scanner 用アセットを、InkGraph に同梱する形（RGBA の PNG）にする。
 * 実行時に sharp や @napi-rs/canvas を要らなくするため（../src/png.ts だけで読める）。
 *
 *   cd scanner && npm ci && node tools/convert-assets.mjs <sendou-ink/assets の checkout>
 *
 * 読む: <assets>/assets/img/{main-weapons,special-weapons,sub-weapons,abilities,modes}/*.avif|png
 *       <assets>/assets/scanner/v2/glyphs/*.png + *.json, <assets>/assets/scanner/v1/planner/*
 * 書く: web/public/scanner/assets/{img/<dir>/<id>.png, glyphs/, planner/}
 * AVIF は sendou.ink の node/image-io.ts と同じく sharp で ensureAlpha → raw（ストレートα）で読む。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const src = process.argv[2];
if (!src || !existsSync(join(src, "assets"))) {
	console.error("usage: node tools/convert-assets.mjs <sendou-ink/assets checkout>");
	process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "..", "web", "public", "scanner", "assets");
rmSync(out, { recursive: true, force: true });

async function toPng(from, to) {
	const { data, info } = await sharp(from).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	mkdirSync(dirname(to), { recursive: true });
	await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
		.png({ compressionLevel: 9, palette: false })
		.toFile(to);
}

let n = 0;
for (const dir of ["main-weapons", "special-weapons", "sub-weapons", "abilities", "modes"]) {
	const from = join(src, "assets", "img", dir);
	for (const f of readdirSync(from)) {
		const m = f.match(/^(.+)\.(avif|png)$/);
		if (!m) continue;
		await toPng(join(from, f), join(out, "img", dir, `${m[1]}.png`));
		n++;
	}
}
const glyphs = join(src, "assets", "scanner", "v2", "glyphs");
for (const f of readdirSync(glyphs)) {
	if (f.endsWith(".png")) await toPng(join(glyphs, f), join(out, "glyphs", f));
	else if (f.endsWith(".json")) {
		mkdirSync(join(out, "glyphs"), { recursive: true });
		copyFileSync(join(glyphs, f), join(out, "glyphs", f));
	} else continue;
	n++;
}
const planner = join(src, "assets", "scanner", "v1", "planner");
mkdirSync(join(out, "planner"), { recursive: true });
await toPng(join(planner, "signatures.png"), join(out, "planner", "signatures.png"));
copyFileSync(join(planner, "manifest.json"), join(out, "planner", "manifest.json"));
n += 2;

let commit = null;
try {
	commit = execFileSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {}
writeFileSync(
	join(out, "SOURCE.json"),
	`${JSON.stringify({ from: "https://github.com/sendou-ink/assets", commit, files: n }, null, 2)}\n`,
);
console.log(`wrote ${n} files to ${out}`);
