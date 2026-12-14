/**
 * sendou.ink の checkout から、同梱 Scanner が使うファイルだけを vendor/sendou.ink に写す（D143）。
 *   cd scanner && npm ci && node tools/vendor.mjs <sendou.ink の checkout>
 * どのファイルが要るかは esbuild に辿らせて決める（src/live-worker.ts と src/main.ts から届くもの）。
 * ファイルの中身は書き換えない。写した元のコミットを vendor/sendou.ink/SOURCE.json に残す。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const src = process.argv[2] && resolve(process.argv[2]);
if (!src || !existsSync(join(src, "app", "features", "scanner"))) {
	console.error("usage: node tools/vendor.mjs <sendou.ink checkout>");
	process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const out = join(root, "vendor", "sendou.ink");
const r = await esbuild.build({
	entryPoints: [join(root, "src", "live-worker.ts"), join(root, "src", "main.ts")],
	bundle: true,
	format: "esm",
	platform: "node",
	write: false,
	outdir: "/tmp/inkgraph-vendor",
	alias: { "~": join(src, "app") },
	nodePaths: [join(root, "node_modules")],
	metafile: true,
	logLevel: "error",
});
const files = Object.keys(r.metafile.inputs)
	.map((f) => resolve(f))
	.filter((f) => f.startsWith(join(src, "app") + "/"))
	.sort();
rmSync(join(out, "app"), { recursive: true, force: true });
for (const f of files) {
	const to = join(out, relative(src, f));
	mkdirSync(dirname(to), { recursive: true });
	copyFileSync(f, to);
}
copyFileSync(join(src, "LICENSE"), join(out, "LICENSE"));
const commit = execFileSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
writeFileSync(
	join(out, "SOURCE.json"),
	`${JSON.stringify({ from: "https://github.com/sendou-ink/sendou.ink", commit, license: "AGPL-3.0", files: files.map((f) => relative(src, f)) }, null, 2)}\n`,
);
console.log(`copied ${files.length} files from ${commit}`);
