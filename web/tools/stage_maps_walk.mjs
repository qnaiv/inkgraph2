// D147: 同梱するステージ地図から「通れる床」の升（assets/stage-maps/walk.json）を作る。元の PNG（色を減らす前）から求める。
// 使い方: node web/tools/stage_maps_walk.mjs <元の MINI を置いたフォルダ> [見本画像を書くフォルダ]
// 地図の絵は灰色（床・低い所）と白（壁や段差の縁）で描かれ、場外はぼかした色つきの背景。灰色っぽい所を床と見なし、
// リスポーン地点とつながる所だけを残す（背景にたまたまある灰色を拾わないように）。初めの版なので間違いはある。
// 間違いは、Claude や人が分析しながら ai-export/walk/<鍵>.json に書き足して直す（web/src/walk.js）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG, encodePNG } from '../../desktop/mcp/png_grid.mjs';
import { WALK_CELL, WALK_W, WALK_H, encodeRLE } from '../src/walk.js';
const [src, preview] = process.argv.slice(2);
if (!src) { console.error('使い方: node web/tools/stage_maps_walk.mjs <元の MINI のフォルダ> [見本画像のフォルダ]'); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url)), outDir = path.join(here, '..', '..', 'assets', 'stage-maps');
const meta = JSON.parse(fs.readFileSync(path.join(outDir, 'meta.json'), 'utf8'));
export const WALK_VERSION = 1;
const maps = {}, stats = {};
for (const f of fs.readdirSync(src).sort()) {
  const m = /^((?:\d|1\d|2[0-4])-(?:SZ|TC|RM|CB|TW))-MINI\.png$/.exec(f); if (!m) continue;
  const key = m[1], img = decodePNG(fs.readFileSync(path.join(src, f))), { width: W, data: d } = img;
  const cells = new Uint8Array(WALK_W * WALK_H), lines = new Uint8Array(WALK_W * WALK_H);
  for (let cy = 0; cy < WALK_H; cy++) for (let cx = 0; cx < WALK_W; cx++) {
    let floor = 0, high = 0, n = 0, sum = 0, sum2 = 0;
    for (let y = cy * WALK_CELL; y < (cy + 1) * WALK_CELL; y += 2) for (let x = cx * WALK_CELL; x < (cx + 1) * WALK_CELL; x += 2) {
      const o = (y * W + x) * 4, r = d[o], g = d[o + 1], b = d[o + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), avg = (r + g + b) / 3; n++;
      sum += avg; sum2 += avg * avg;
      const neutral = mx - mn <= 14, magenta = r - g > 35 && b - g > 25; // ガチエリアのパネルなどは赤紫
      if ((neutral && avg >= 18 && avg <= 205) || magenta) floor++; else if (neutral && avg > 205) high++;
    }
    cells[cy * WALK_W + cx] = floor / n >= 0.4 ? 1 : (floor + high) / n >= 0.45 ? 2 : 0;
    if (Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)) > 10) lines[cy * WALK_W + cx] = 1; // くっきりした線や縁がある升
  }
  // ぼかした背景には線が無い。線のある升から NEAR 升より遠い所は、灰色でも背景と見なす（地図のまわりに灰色の背景がある地図で、床が広がらないように）
  const NEAR = 3, dist = new Uint8Array(cells.length).fill(255), bq = [];
  for (let i = 0; i < cells.length; i++) if (lines[i]) { dist[i] = 0; bq.push(i); }
  for (let h = 0; h < bq.length; h++) { const u = bq[h], ux = u % WALK_W, uy = Math.floor(u / WALK_W); if (dist[u] >= NEAR) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = ux + dx, Y = uy + dy; if (X < 0 || Y < 0 || X >= WALK_W || Y >= WALK_H) continue; const v = Y * WALK_W + X; if (dist[v] > dist[u] + 1) { dist[v] = dist[u] + 1; bq.push(v); } } }
  for (let i = 0; i < cells.length; i++) if (dist[i] > NEAR) cells[i] = 0;
  // リスポーン地点とつながる所だけ残す（8 方向）
  const keep = new Uint8Array(cells.length), q = [], sp = meta.maps[key] && meta.maps[key].spawns || {};
  for (const s of [sp.yellow, sp.blue]) { if (!s) continue; const i = Math.floor(s.y / WALK_CELL) * WALK_W + Math.floor(s.x / WALK_CELL);
    // リスポーンの輪は色つきなので、近くの床から始める
    for (let r = 0; r <= 4; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const j = i + dy * WALK_W + dx; if (j >= 0 && j < cells.length && cells[j] && !keep[j]) { keep[j] = 1; q.push(j); } } }
  while (q.length) { const u = q.pop(), ux = u % WALK_W, uy = Math.floor(u / WALK_W);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = ux + dx, Y = uy + dy; if (X < 0 || Y < 0 || X >= WALK_W || Y >= WALK_H) continue; const v = Y * WALK_W + X; if (cells[v] && !keep[v]) { keep[v] = 1; q.push(v); } } }
  // リスポーンの輪の上（色つきで床に見えない所）も床にする
  for (const s of [sp.yellow, sp.blue]) if (s) for (let y = s.y - 30; y <= s.y + 30; y += 6) for (let x = s.x - 30; x <= s.x + 30; x += 6) { const j = Math.floor(y / WALK_CELL) * WALK_W + Math.floor(x / WALK_CELL); if (j >= 0 && j < cells.length) { if (!cells[j]) cells[j] = 1; keep[j] = 1; } }
  for (let i = 0; i < cells.length; i++) if (!keep[i]) cells[i] = 0;
  // 床に囲まれた小さな穴（30 升以下）は床にする（エリアの模様などで床に見えなかった所）。外とつながる穴は残す
  const out0 = new Uint8Array(cells.length), hq = [];
  for (let x = 0; x < WALK_W; x++) for (const y of [0, WALK_H - 1]) { const i = y * WALK_W + x; if (!cells[i] && !out0[i]) { out0[i] = 1; hq.push(i); } }
  for (let y = 0; y < WALK_H; y++) for (const x of [0, WALK_W - 1]) { const i = y * WALK_W + x; if (!cells[i] && !out0[i]) { out0[i] = 1; hq.push(i); } }
  for (let h = 0; h < hq.length; h++) { const u = hq[h], ux = u % WALK_W, uy = Math.floor(u / WALK_W);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = ux + dx, Y = uy + dy; if (X < 0 || Y < 0 || X >= WALK_W || Y >= WALK_H) continue; const v = Y * WALK_W + X; if (!cells[v] && !out0[v]) { out0[v] = 1; hq.push(v); } } }
  const seenH = new Uint8Array(cells.length);
  for (let i = 0; i < cells.length; i++) { if (cells[i] || out0[i] || seenH[i]) continue; const comp = [i]; seenH[i] = 1;
    for (let h = 0; h < comp.length; h++) { const u = comp[h], ux = u % WALK_W, uy = Math.floor(u / WALK_W);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = ux + dx, Y = uy + dy; if (X < 0 || Y < 0 || X >= WALK_W || Y >= WALK_H) continue; const v = Y * WALK_W + X; if (!cells[v] && !seenH[v]) { seenH[v] = 1; comp.push(v); } } }
    if (comp.length <= 30) for (const u of comp) cells[u] = 1; }
  maps[key] = encodeRLE(cells);
  const cov = cells.reduce((a, v) => a + (v ? 1 : 0), 0) / cells.length; stats[key] = Math.round(cov * 100);
  if (preview && /-(SZ)$/.test(key)) { // 見本: 床＝緑、壁や段差の上＝黄、通れない＝そのまま暗く
    const out = new Uint8Array(d.length);
    for (let i = 0; i < W * img.height; i++) { const x = i % W, y = Math.floor(i / W), v = cells[Math.min(WALK_H - 1, Math.floor(y / WALK_CELL)) * WALK_W + Math.min(WALK_W - 1, Math.floor(x / WALK_CELL))], o = i * 4;
      const tint = v === 1 ? [40, 200, 80] : v === 2 ? [230, 200, 40] : null;
      for (let c = 0; c < 3; c++) out[o + c] = tint ? Math.round(d[o + c] * 0.5 + tint[c] * 0.5) : Math.round(d[o + c] * 0.35); out[o + 3] = 255; }
    fs.mkdirSync(preview, { recursive: true }); fs.writeFileSync(path.join(preview, `${key}-walk.png`), encodePNG({ width: W, height: img.height, data: out }));
  }
}
fs.writeFileSync(path.join(outDir, 'walk.json'), JSON.stringify({ v: WALK_VERSION, cell: WALK_CELL, w: WALK_W, h: WALK_H, note: '0＝通れない・1＝床・2＝壁や段差の上。web/tools/stage_maps_walk.mjs で作る', maps }) + '\n');
console.log(`${Object.keys(maps).length} 枚 → walk.json`); console.log(JSON.stringify(stats));
