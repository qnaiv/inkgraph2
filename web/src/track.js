// D147: 移動の記録（試合中に自分がマップのどこにいたか）。純粋なモジュール（import は scanner_reading.js の表だけ）。アプリと MCP サーバーの両方から読み込む。
// 座標は、ゲーム内の X ボタンの地図と同じ見え方の 1920x1080 の画素（sendou.ink の planner-maps の MINI と同じ）。時刻はバトル開始からの秒。
// 升目（grid）は MCP の get_stage_map が地図ごとに決めて記録に残す。列は A から右へ、行は 1 から下へ。
import { STAGE, MODE } from './scanner_reading.js';

export const TRACK_VERSION = 1;
export const ZONES = ['自陣奥', '自陣', '中央', '敵陣', '敵陣奥'];
const ZONE_EDGES = [0.15, 0.4, 0.6, 0.85]; // 自分のリスポーン地点(0)→相手のリスポーン地点(1) の線に下ろした位置で分ける
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const r1 = v => Math.round(v * 10) / 10;

/** ステージ名とルール名 → planner-maps の鍵（"<sendou のステージ id>-<SZ|TC|RM|CB|TW>"）。分からなければ null */
export function stageKey(stage, rule) {
  const id = STAGE.indexOf(stage), mode = Object.keys(MODE).find(k => MODE[k] === rule);
  return id >= 0 && mode ? `${id}-${mode}` : null;
}
// 地図画像（sendou-ink/assets の planner-maps の MINI）は、全ステージ分を assets/stage-maps/ に WebP で同梱している（D147、2026-12-20）
export const MAP_KEY_RE = /^(\d|1\d|2[0-4])-(SZ|TC|RM|CB|TW)$/;

/** 升目の名前（"C4"）→ その升目の中心の座標。小数の位置も書ける（"C4" の右下寄りなら "C4@0.8,0.7"） */
export function cellToXY(cell, grid) {
  const m = /^([A-Z])(\d{1,2})(?:@([01](?:\.\d+)?),([01](?:\.\d+)?))?$/.exec(String(cell || '').trim().toUpperCase());
  if (!m || !grid) return null;
  const col = LETTERS.indexOf(m[1]), row = Number(m[2]) - 1;
  if (col < 0 || col >= grid.cols || row < 0 || row >= grid.rows) return null;
  const fx = m[3] !== undefined ? Number(m[3]) : 0.5, fy = m[4] !== undefined ? Number(m[4]) : 0.5;
  return { x: r1(grid.x0 + (col + fx) * grid.cell), y: r1(grid.y0 + (row + fy) * grid.cell) };
}
/** 座標 → 升目の名前 */
export function xyToCell(x, y, grid) {
  if (!grid || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const col = Math.floor((x - grid.x0) / grid.cell), row = Math.floor((y - grid.y0) / grid.cell);
  return col >= 0 && col < grid.cols && row >= 0 && row < grid.rows ? `${LETTERS[col]}${row + 1}` : null;
}

/** 自陣奥〜敵陣奥。自分のリスポーン地点→相手のリスポーン地点の線に下ろした位置で分ける。リスポーン地点が分からなければ null */
export function zoneAt(x, y, spawn) {
  const s = progressAt(x, y, spawn);
  if (s === null) return null;
  let i = 0; while (i < ZONE_EDGES.length && s >= ZONE_EDGES[i]) i++;
  return ZONES[i];
}
/** 自分のリスポーン地点を 0、相手を 1 とした前後の位置（0 未満・1 超えもある） */
export function progressAt(x, y, spawn) {
  const a = spawn && spawn.own, b = spawn && spawn.enemy;
  if (!a || !b || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  return L ? Math.round(((x - a.x) * dx + (y - a.y) * dy) / L * 100) / 100 : null;
}

const SRC = ['claude', 'map_open', 'human', 'pc'];
/**
 * 記録を整える。点は時刻順、同じ時刻（0.5 秒以内）は人が直した点を優先して 1 つにする。
 * raw: { stage, rule, stage_key, grid, spawn:{own:{x,y}, enemy:{x,y}}, interval, points:[{t, x?, y?, cell?, conf?, src?, anchor?, note?}], seen:[{t, cells:[..], who}] }
 */
export function normalizeTrack(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('記録がありません');
  const grid = raw.grid && ['x0', 'y0', 'cell', 'cols', 'rows'].every(k => Number.isFinite(raw.grid[k])) ? { x0: raw.grid.x0, y0: raw.grid.y0, cell: raw.grid.cell, cols: raw.grid.cols, rows: raw.grid.rows } : null;
  if (!grid) throw new Error('升目（grid）がありません。get_stage_map で地図を見てから記録してください');
  const pt = p => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: r1(p.x), y: r1(p.y) } : null);
  const spawn = raw.spawn ? { own: pt(raw.spawn.own), enemy: pt(raw.spawn.enemy) } : { own: null, enemy: null };
  const points = [], bad = [];
  for (const p of Array.isArray(raw.points) ? raw.points : []) {
    const t = Number(p && p.t);
    let xy = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: r1(p.x), y: r1(p.y) } : cellToXY(p && p.cell, grid);
    if (!Number.isFinite(t) || !xy) { bad.push(p && (p.cell || p.t)); continue; }
    const conf = Number.isFinite(p.conf) ? Math.max(0, Math.min(1, p.conf)) : 0.5, src = SRC.includes(p.src) ? p.src : 'claude';
    const o = { t: r1(t), x: xy.x, y: xy.y, cell: xyToCell(xy.x, xy.y, grid), conf: src === 'human' ? 1 : conf, src };
    if (p.anchor) o.anchor = String(p.anchor).slice(0, 20);
    if (p.note) o.note = String(p.note).slice(0, 60);
    // D147（自分で学ぶ）: 人が直す前の推定（orig）と、床に寄せた・癖で寄せた・速すぎた印は残す
    if (p.orig && Number.isFinite(p.orig.x) && Number.isFinite(p.orig.y)) o.orig = { x: r1(p.orig.x), y: r1(p.orig.y), src: SRC.includes(p.orig.src) ? p.orig.src : 'claude', conf: Number.isFinite(p.orig.conf) ? p.orig.conf : null };
    if (Number.isFinite(p.ox) && Number.isFinite(p.oy)) { o.ox = r1(p.ox); o.oy = r1(p.oy); }
    if (p.snapped) o.snapped = true; if (p.too_fast) o.too_fast = true; if (p.remapped) o.remapped = String(p.remapped).slice(0, 60);
    o.zone = zoneAt(o.x, o.y, spawn);
    points.push(o);
  }
  points.sort((a, b) => a.t - b.t || (b.src === 'human') - (a.src === 'human'));
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.t - p.t) < 0.5) { if (p.src === 'human' && last.src !== 'human') out[out.length - 1] = p; continue; }
    out.push(p);
  }
  const seen = (Array.isArray(raw.seen) ? raw.seen : []).map(s => {
    const cells = (Array.isArray(s && s.cells) ? s.cells : []).map(c => ({ cell: String(c), ...(cellToXY(c, grid) || {}) })).filter(c => Number.isFinite(c.x));
    return Number.isFinite(Number(s && s.t)) && cells.length ? { t: r1(Number(s.t)), who: s.who === 'ally' ? 'ally' : 'enemy', cells } : null;
  }).filter(Boolean).sort((a, b) => a.t - b.t);
  return {
    version: TRACK_VERSION, id: raw.id || null, stage: raw.stage || null, rule: raw.rule || null, stage_key: raw.stage_key || null,
    grid, spawn, interval: Number.isFinite(raw.interval) ? raw.interval : null,
    source: raw.source || 'claude-frames', updated: raw.updated || null, points: out, seen, rejected: bad.length ? bad.slice(0, 20) : undefined
  };
}

/** 前の記録で人が直した点を、新しい記録に残す（同じ時刻の点は人の点を優先） */
/** D147: 「移動」画面の表示範囲。保存した升目の範囲に、両リスポーン（±1 マス）と全部の点（±半マス）が入るように広げる。
 *  升目を作る仕組みが変わる前に保存した記録でも、リスポーン付近が切れないようにする。地図（1920x1080）の外には出さない。 */
export function viewBoxFor(track) {
  const g = track.grid, c = g.cell || 48;
  let x0 = g.x0, y0 = g.y0, x1 = g.x0 + g.cols * c, y1 = g.y0 + g.rows * c;
  const add = (p, pad) => { if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return; x0 = Math.min(x0, p.x - pad); y0 = Math.min(y0, p.y - pad); x1 = Math.max(x1, p.x + pad); y1 = Math.max(y1, p.y + pad); };
  const sp = track.spawn || {};
  add(sp.own, c); add(sp.enemy, c);
  for (const p of track.points || []) add(p, c / 2);
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(1920, x1); y1 = Math.min(1080, y1);
  return [x0, y0, x1 - x0, y1 - y0];
}

/** D147: 出来事（デス・キル・スペシャル）の印を置く場所。posAt で決まらないときは、
 *  デスは直前の点（5 秒以内。やられる前にいた場所）、キル・スペシャルは前後いちばん近い点（3 秒以内、デスはまたがない）を使う */
export function markPos(track, t, kind, deaths = []) {
  const p = posAt(track, t - 1, { deaths }) || posAt(track, t, { deaths });
  if (p) return { x: p.x, y: p.y };
  const ps = (track && track.points) || [];
  if (kind === 'death') { const q = [...ps].reverse().find(q => q.t <= t && t - q.t <= 5); return q ? { x: q.x, y: q.y } : null; }
  let best = null;
  for (const q of ps) {
    const d = Math.abs(q.t - t); if (d > 3) continue;
    const a = Math.min(q.t, t), b = Math.max(q.t, t); if (deaths.some(x => x > a && x < b)) continue;
    if (!best || d < best.d) best = { d, x: q.x, y: q.y };
  }
  return best ? { x: best.x, y: best.y } : null;
}

/** D147: 印が重ならないよう、近すぎる印を少しずらす（時刻順に置き、先に置いた印との間が minDist 未満なら周りの空いた所へ）。
 *  items: [{x, y, ...}] → 同じ並びで x, y をずらした写し */
export function spreadMarks(items, minDist) {
  const placed = [];
  return items.map(it => {
    if (!Number.isFinite(it.x) || !Number.isFinite(it.y)) return it;
    const free = (x, y) => placed.every(p => Math.hypot(p.x - x, p.y - y) >= minDist - 1e-6);
    let x = it.x, y = it.y;
    if (!free(x, y)) {
      outer: for (let ring = 1; ring <= 4; ring++) for (let k = 0; k < 6 * ring; k++) {
        const a = (k / (6 * ring)) * Math.PI * 2, nx = it.x + Math.cos(a) * minDist * ring, ny = it.y + Math.sin(a) * minDist * ring;
        if (free(nx, ny)) { x = nx; y = ny; break outer; }
      }
    }
    x = Math.round(x * 10) / 10; y = Math.round(y * 10) / 10;
    placed.push({ x, y });
    return { ...it, x, y, moved: x !== it.x || y !== it.y };
  });
}

export function mergeHuman(prev, next) {
  const keep = prev && Array.isArray(prev.points) ? prev.points.filter(p => p.src === 'human') : [];
  return keep.length ? { ...next, points: [...(next.points || []), ...keep] } : next;
}

/** 時刻 t の位置。前後の点が maxGap 秒より離れていれば null（分からない区間）。デスをまたぐ間はつながない */
export function posAt(track, t, { maxGap = 8, deaths = [] } = {}) {
  const ps = track && track.points || [];
  if (!ps.length) return null;
  let i = ps.findIndex(p => p.t >= t);
  if (i === 0) return ps[0].t - t <= 1 ? { ...ps[0] } : null;
  if (i < 0) return t - ps[ps.length - 1].t <= 1 ? { ...ps[ps.length - 1] } : null;
  const a = ps[i - 1], b = ps[i];
  if (b.t - a.t > maxGap || deaths.some(d => d > a.t && d < b.t)) return t - a.t <= 1 ? { ...a } : b.t - t <= 1 ? { ...b } : null;
  const f = (t - a.t) / (b.t - a.t || 1), x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
  return { t, x: r1(x), y: r1(y), conf: Math.min(a.conf, b.conf), zone: zoneAt(x, y, track.spawn), interp: true };
}

/** 人数の差（alive_series: [[秒, 自チームの生存数, 相手の生存数], …] の変わり目） */
export function manAt(alive, t) {
  if (!Array.isArray(alive) || !alive.length) return null;
  let cur = null; for (const a of alive) { if (a[0] > t) break; cur = a; }
  if (!cur) return null;
  return { own: cur[1], enemy: cur[2], man: cur[1] > cur[2] ? 'up' : cur[1] < cur[2] ? 'down' : 'even' };
}

/**
 * 解説に使う要約。ctx: { battle_sec, deaths:[秒], kills:[秒], alive_series }
 * - zones_10s: 10 秒ごとの、いちばん長くいた場所
 * - time_in_zone: 場所ごとの秒数（記録のある区間だけ）
 * - deaths: デスの直前にいた場所
 * - moments: 人数有利なのに自陣奥・自陣にいた／人数不利なのに敵陣・敵陣奥にいた区間（6 秒以上）。良し悪しの判断はしない（ブキの役割による）
 */
export function summarizeTrack(track, ctx = {}) {
  if (!track || !track.points || !track.points.length) return null;
  const deaths = Array.isArray(ctx.deaths) ? ctx.deaths : [], kills = Array.isArray(ctx.kills) ? ctx.kills : [];
  const end = Number.isFinite(ctx.battle_sec) ? ctx.battle_sec : track.points[track.points.length - 1].t;
  const step = 1, samples = [];
  for (let t = 0; t <= end; t += step) { const p = posAt(track, t, { deaths }); samples.push({ t, zone: p ? p.zone : null, prog: p ? progressAt(p.x, p.y, track.spawn) : null, man: manAt(ctx.alive_series, t) }); }
  const time_in_zone = Object.fromEntries(ZONES.map(z => [z, 0]));
  for (const s of samples) if (s.zone) time_in_zone[s.zone] += step;
  const zones_10s = [];
  for (let a = 0; a < end; a += 10) {
    const cnt = {}; for (const s of samples) if (s.t >= a && s.t < a + 10 && s.zone) cnt[s.zone] = (cnt[s.zone] || 0) + 1;
    const top = Object.entries(cnt).sort((x, y) => y[1] - x[1])[0];
    zones_10s.push([a, top ? top[0] : null]);
  }
  const moments = [];
  const kindOf = s => (!s.man || !s.zone ? null : s.man.man === 'up' && (s.zone === '自陣奥' || s.zone === '自陣') ? 'up_but_back' : s.man.man === 'down' && (s.zone === '敵陣' || s.zone === '敵陣奥') ? 'down_but_forward' : null);
  let run = null;
  for (const s of samples.concat([{ t: end + step }])) {
    const k = s.zone !== undefined ? kindOf(s) : null;
    if (run && k === run.kind) { run.to = s.t; continue; }
    if (run && run.to - run.from >= 6) moments.push({ from: run.from, to: run.to, kind: run.kind, zone: run.zone, alive: run.alive });
    run = k ? { kind: k, from: s.t, to: s.t, zone: s.zone, alive: `${s.man.own}v${s.man.enemy}` } : null;
  }
  const at = t => { const p = posAt(track, t - 1, { deaths }) || posAt(track, t - 3, { deaths }); return p ? { cell: xyToCell(p.x, p.y, track.grid), zone: p.zone } : { cell: null, zone: null }; };
  const known = samples.filter(s => s.zone).length;
  return {
    coverage: samples.length ? Math.round(known / samples.length * 100) / 100 : 0,
    points: track.points.length, human_points: track.points.filter(p => p.src === 'human').length, low_conf_points: track.points.filter(p => p.conf < 0.5).length,
    time_in_zone, zones_10s,
    deaths: deaths.map(t => ({ t, ...at(t) })), kills: kills.map(t => ({ t, ...at(t) })),
    moments,
    note: 'zone は自分のリスポーン地点→相手のリスポーン地点の線で 5 つに分けた場所。moments は人数有利で後ろ（up_but_back）・人数不利で前（down_but_forward）にいた区間で、良し悪しはブキの役割と状況で判断する（後衛は後ろにいて当然のことが多い）'
  };
}
