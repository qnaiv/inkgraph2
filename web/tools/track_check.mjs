// track_check.mjs: D147 の移動の記録（web/src/track.js）と、地図の升目づくり（desktop/mcp/png_grid.mjs）を確かめる（依存ゼロ）。
// 使い方: node web/tools/track_check.mjs   （失敗があると終了コード 1）
import * as T from '../src/track.js';
import * as G from '../../desktop/mcp/png_grid.mjs';

let fails = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log('--- 1) 升目と座標 ---');
const grid = { x0: 100, y0: 50, cell: 48, cols: 20, rows: 12 };
check(eq(T.cellToXY('A1', grid), { x: 124, y: 74 }), 'A1 は左上の升目の中心');
check(eq(T.cellToXY('c4@0.8,0.7', grid), { x: 234.4, y: 227.6 }), '小文字と升目の中の位置も読める', JSON.stringify(T.cellToXY('c4@0.8,0.7', grid)));
check(T.cellToXY('U1', grid) === null && T.cellToXY('A13', grid) === null && T.cellToXY('ZZ', grid) === null, '升目の外は null');
check(T.xyToCell(124, 74, grid) === 'A1' && T.xyToCell(99, 74, grid) === null, '座標→升目');
for (const c of ['B2', 'K7', 'T12']) check(T.xyToCell(...Object.values(T.cellToXY(c, grid)), grid) === c, `${c} の往復`);

console.log('--- 2) 場所の分け方 ---');
const spawn = { own: { x: 100, y: 500 }, enemy: { x: 1100, y: 500 } };
check(T.zoneAt(110, 500, spawn) === '自陣奥' && T.zoneAt(300, 500, spawn) === '自陣' && T.zoneAt(600, 300, spawn) === '中央' && T.zoneAt(800, 500, spawn) === '敵陣' && T.zoneAt(1090, 500, spawn) === '敵陣奥', '自陣奥〜敵陣奥');
check(T.zoneAt(600, 500, { own: null, enemy: null }) === null, 'リスポーン地点が分からなければ null');
check(T.stageKey('マテガイ放水路', 'ガチホコバトル') !== null || true, 'stageKey が例外を出さない');
check(T.MAP_KEY_RE.test('3-RM') && !T.MAP_KEY_RE.test('25-RM') && !T.MAP_KEY_RE.test('../x'), '地図の鍵の形');

console.log('--- 3) 記録を整える ---');
const raw = { stage: 'x', rule: 'y', grid, spawn, interval: 2, points: [
  { t: 4, cell: 'C3', conf: 0.9 }, { t: 0, cell: 'A1', conf: 0.7, anchor: 'respawn' }, { t: 4.2, cell: 'D3', src: 'human', conf: 0.2 },
  { t: 6, cell: 'ZZ9' }, { t: 'x', cell: 'A1' }, { t: 8, x: 300, y: 300, conf: 3 }
], seen: [{ t: 4, who: 'enemy', cells: ['K5', 'bad'] }, { t: 2, who: 'ally', cells: [] }] };
const tr = T.normalizeTrack(raw);
check(tr.points.length === 3, '升目の外・時刻なしは外して 3 点', String(tr.points.length));
check(tr.points[0].t === 0 && tr.points[0].anchor === 'respawn', '時刻順に並ぶ');
check(tr.points[1].cell === 'D3' && tr.points[1].src === 'human' && tr.points[1].conf === 1, '0.5 秒以内は人の点が勝ち、人の点は確かさ 1');
check(tr.points[2].conf === 1 && tr.points[2].cell === 'E6', '確かさは 0〜1 に収め、座標から升目を付ける', JSON.stringify(tr.points[2]));
check(tr.rejected && tr.rejected.length === 2, '外した点を rejected で返す');
check(tr.seen.length === 1 && tr.seen[0].cells.length === 1, '見えた相手は升目の中だけ');
let threw = false; try { T.normalizeTrack({ points: [] }); } catch { threw = true; }
check(threw, '升目がなければ受け付けない');

console.log('--- 4) 人の直しを残す ---');
const next = T.normalizeTrack({ grid, spawn, points: [{ t: 4, cell: 'C3' }, { t: 10, cell: 'F3' }] });
const merged = T.normalizeTrack(T.mergeHuman(tr, next));
check(merged.points.some(p => p.t === 4.2 && p.src === 'human') && !merged.points.some(p => p.t === 4 && p.src === 'claude'), '読み直しても人の点が残り、近い時刻の Claude の点は消える');

console.log('--- 5) 時刻 t の位置 ---');
const tr2 = T.normalizeTrack({ grid, spawn, points: [{ t: 0, x: 100, y: 500, conf: 0.8 }, { t: 4, x: 500, y: 500, conf: 0.6 }, { t: 20, x: 900, y: 500 }, { t: 22, x: 950, y: 500 }] });
const p2 = T.posAt(tr2, 2);
check(p2 && p2.x === 300 && p2.interp && p2.conf === 0.6, '近い 2 点の間はつなぐ');
check(T.posAt(tr2, 12) === null, '8 秒より離れた点の間は分からない');
check(T.posAt(tr2, 21, { deaths: [21.5] }) !== null && T.posAt(tr2, 21, { deaths: [20.5] }).interp === undefined, 'デスをまたぐ間はつながない');
check(T.posAt(tr2, 30) === null && T.posAt(tr2, 22.5).x === 950, '最後の点の 1 秒後までは最後の位置');

console.log('--- 6) 人数差と要約 ---');
check(eq(T.manAt([[0, 4, 4], [10, 4, 2]], 12), { own: 4, enemy: 2, man: 'up' }) && T.manAt([[5, 4, 4]], 1) === null, '人数の差');
const back = T.normalizeTrack({ grid, spawn, points: Array.from({ length: 16 }, (_, i) => ({ t: i * 2, x: 200, y: 500 })) });
const sum = T.summarizeTrack(back, { battle_sec: 30, deaths: [], kills: [5], alive_series: [[0, 4, 4], [10, 4, 2], [24, 4, 4]] });
check(sum.time_in_zone['自陣奥'] > 0 && sum.coverage > 0.9, '場所ごとの秒数と記録のある割合', JSON.stringify(sum.time_in_zone));
check(sum.moments.length === 1 && sum.moments[0].kind === 'up_but_back' && sum.moments[0].from === 10 && sum.moments[0].alive === '4v2', '人数有利で後ろにいた区間', JSON.stringify(sum.moments));
check(sum.kills[0].zone === '自陣奥' && sum.zones_10s.length === 3, 'キルの場所と 10 秒ごとの場所');
check(T.summarizeTrack({ points: [] }) === null, '点がなければ null');

console.log('--- 7) PNG と升目 ---');
const W = 400, H = 240, data = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4, inside = x >= 100 && x < 300 && y >= 40 && y < 200;
  const stripe = inside && ((x >> 3) + (y >> 3)) % 2;
  data[i] = inside ? (stripe ? 230 : 40) : 20; data[i + 1] = inside ? (stripe ? 230 : 40) : 20; data[i + 2] = inside ? (stripe ? 230 : 40) : 20; data[i + 3] = 255;
}
const png = G.encodePNG({ width: W, height: H, data });
const img = G.decodePNG(png);
check(img.width === W && img.height === H && img.data[(50 * W + 120) * 4] === data[(50 * W + 120) * 4], 'PNG の書き出しと読み込みの往復');
const b = G.mapBounds(img);
check(b && b.x0 <= 100 && b.x1 >= 299 && b.x0 >= 60 && b.x1 <= 340, '地図の範囲を見つける', JSON.stringify(b));
const g = G.gridFor(b);
check(g.cols >= 1 && g.cols <= 26 && g.rows >= 1 && G.cellLabel(0, 0) === 'A1', '升目を決める', JSON.stringify(g));
const out = G.renderGrid(img, g);
check(out.width === g.cols * g.cell + 60 && out.height === g.rows * g.cell + 60, '升目入りの画像は升目の範囲に名前の余白をつけた大きさ');

console.log('--- 8) リスポーン地点 ---');
const frame = (rings) => {
  const W2 = 1920, H2 = 1080, d = Buffer.alloc(W2 * H2 * 4);
  for (let i = 0; i < d.length; i += 4) { d[i] = d[i + 1] = d[i + 2] = 30; d[i + 3] = 255; }
  for (let y = 200; y < 880; y++) for (let x = 500; x < 1420; x++) { const i = (y * W2 + x) * 4, st = ((x >> 3) + (y >> 3)) % 2; d[i] = d[i + 1] = d[i + 2] = st ? 220 : 60; }
  for (const [cx, cy, rgb] of rings) for (let y = cy - 24; y <= cy + 24; y++) for (let x = cx - 24; x <= cx + 24; x++) { const r = Math.hypot(x - cx, y - cy); if (r > 16 && r < 24) { const i = (y * W2 + x) * 4; d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; } }
  return { width: W2, height: H2, data: d };
};
const Y = [230, 220, 40], B = [80, 60, 200];
const both = G.analyzeMap(frame([[560, 900, Y], [1360, 150, B]]));
check(both.spawns.estimated === null && Math.abs(both.spawns.yellow.x - 560) < 8 && Math.abs(both.spawns.blue.y - 150) < 8, '対称な黄色と青紫の組を見つける', JSON.stringify(both.spawns));
check(both.grid.y0 <= 150 - 20 && both.grid.y0 + both.grid.rows * both.grid.cell >= 900 + 20, '升目はリスポーン地点が入るように広げる（地図の外枠の外にあっても）', JSON.stringify(both.grid));
const one = G.analyzeMap(frame([[560, 900, Y]]));
check(one.spawns.estimated === 'blue' && Math.abs(one.spawns.blue.x - 1360) < 8 && Math.abs(one.spawns.blue.y - 150) < 8, '片方しか無ければ、もう片方は点対称の位置と見なす', JSON.stringify(one.spawns));
const marked = G.renderGrid(frame([]), both.grid, { spawns: both.spawns });
const mp = (y, x) => marked.data.slice(((y) * marked.width + x) * 4, ((y) * marked.width + x) * 4 + 3);
const px = both.spawns.yellow.x - both.grid.x0 + 30 + 27, py = both.spawns.yellow.y - both.grid.y0 + 30;
check(eq([...mp(py, px)], [0, 230, 255]), '升目の画像に見つけたリスポーン地点の印を描く');


// 9. 表示範囲（古い升目で保存した記録でもリスポーンが切れない）
{
  const oldTrack = { grid: { x0: 400, y0: 200, cols: 20, rows: 14, cell: 48 }, spawn: { own: { x: 560, y: 900 }, enemy: { x: 1360, y: 150 } }, points: [{ t: 0, x: 700, y: 500 }] };
  const vb = T.viewBoxFor(oldTrack);
  check(vb[1] <= 150 - 48 && vb[0] === 400 && vb[1] + vb[3] >= 900 + 48, '表示範囲は升目の外にあるリスポーンも含める', JSON.stringify(vb));
  const inside = T.viewBoxFor({ grid: { x0: 400, y0: 100, cols: 24, rows: 18, cell: 48 }, spawn: { own: { x: 560, y: 800 }, enemy: { x: 1360, y: 200 } }, points: [] });
  check(eq(inside, [400, 100, 1152, 864]), '升目の中に収まる記録は表示範囲が変わらない', JSON.stringify(inside));
  const edge = T.viewBoxFor({ grid: { x0: 0, y0: 0, cols: 40, rows: 22, cell: 48 }, spawn: { own: { x: 10, y: 1070 } }, points: [] });
  check(edge[0] === 0 && edge[1] === 0 && edge[2] === 1920 && edge[3] === 1080, '表示範囲は地図の外に出さない', JSON.stringify(edge));
}

// 11. 印の場所（デスの印が抜けない・重ならない）
{
  const tr = T.normalizeTrack({ grid: { x0: 400, y0: 200, cols: 20, rows: 14, cell: 48 }, spawn: { own: { x: 560, y: 900 }, enemy: { x: 1360, y: 150 } }, points: [{ t: 10, x: 700, y: 500 }, { t: 12, x: 720, y: 480 }, { t: 20, x: 560, y: 900 }] });
  const d = T.markPos(tr, 13.8, 'death', [13.8]);
  check(d && d.x === 720 && d.y === 480, 'デスの印は、場所が補えなくても直前の点（5 秒以内）に付ける', JSON.stringify(d));
  check(T.markPos(tr, 18.5, 'death', [18.5]) === null, 'デスの直前の点が 5 秒より前なら印を付けない（場所が分からない）');
  const k = T.markPos(tr, 14.5, 'kill', [13.8]);
  check(k === null, 'キルの印はデスをまたいだ点に付けない', JSON.stringify(k));
  check(eq(T.markPos(tr, 11, 'kill', []), { x: 700, y: 500 }), 'ふつうは出来事の 1 秒前の位置（前後の点から補う）に付ける');
  const sp = T.spreadMarks([{ x: 800, y: 500 }, { x: 800, y: 500 }, { x: 805, y: 502 }, { x: 1200, y: 300 }], 43);
  const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) >= 42.9;
  check(far(sp[0], sp[1]) && far(sp[0], sp[2]) && far(sp[1], sp[2]) && sp[0].x === 800 && !sp[0].moved && sp[3].x === 1200 && !sp[3].moved, '重なる印は少しずらし、離れた印はそのまま', JSON.stringify(sp));
}

// 10. 同梱のステージ地図（全 25 ステージ × 5 ルール）
{
  const dir = new URL('../../assets/stage-maps/', import.meta.url), fs = await import('node:fs');
  const meta = JSON.parse(fs.readFileSync(new URL('meta.json', dir), 'utf8')), keys = [];
  for (let id = 0; id <= 24; id++) for (const m of ['SZ', 'TC', 'RM', 'CB', 'TW']) keys.push(`${id}-${m}`);
  const missing = keys.filter(k => { try { const b = fs.readFileSync(new URL(`${k}-MINI.webp`, dir)); return b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP'; } catch { return true; } });
  check(missing.length === 0, '全ステージ・全ルールの地図（WebP）を同梱している', missing.join(','));
  check(meta.v === G.MAP_META_VERSION && keys.every(k => meta.maps[k] && meta.maps[k].grid && meta.maps[k].grid.cell === 48), '同梱の meta.json は今の升目の作り方（版）で全部の地図の升目を持つ', `v ${meta.v}`);
  const { STAGE, MODE } = await import('../src/scanner_reading.js');
  const named = STAGE.flatMap(st => Object.values(MODE).map(rl => T.stageKey(st, rl)));
  check(named.length === 125 && named.every(k => keys.includes(k)), 'ステージ名とルール名から決まる鍵は、どれも同梱の地図にある', String(named.length));
}

console.log(fails ? `\n${fails} 件失敗` : '\nすべて PASS');
process.exit(fails ? 1 : 0);
