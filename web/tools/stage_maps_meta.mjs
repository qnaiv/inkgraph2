// D147: 同梱するステージ地図の升目とリスポーン地点（assets/stage-maps/meta.json）を、sendou-ink/assets の元の PNG から求める。
// 使い方: node web/tools/stage_maps_meta.mjs <元の MINI を置いたフォルダ> <sendou-ink/assets のコミット>
// 地図の見つけ方（png_grid.mjs の analyzeMap）を変えて MAP_META_VERSION を上げたら、作り直す。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG, analyzeMap, MAP_META_VERSION } from '../../desktop/mcp/png_grid.mjs';
const [src, commit] = process.argv.slice(2);
if (!src || !commit) { console.error('使い方: node web/tools/stage_maps_meta.mjs <元の MINI のフォルダ> <コミット>'); process.exit(2); }
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'stage-maps', 'meta.json');
const maps = {};
for (const f of fs.readdirSync(src).sort()) {
  const m = /^((?:\d|1\d|2[0-4])-(?:SZ|TC|RM|CB|TW))-MINI\.png$/.exec(f); if (!m) continue;
  const { bounds, grid, spawns } = analyzeMap(decodePNG(fs.readFileSync(path.join(src, f))));
  maps[m[1]] = { bounds, grid, spawns };
}
fs.writeFileSync(out, JSON.stringify({ v: MAP_META_VERSION, source: 'https://github.com/sendou-ink/assets/tree/main/assets/planner-maps', commit, maps }, null, 1) + '\n');
console.log(`${Object.keys(maps).length} 枚 → ${out}`);
