// D147: 通れる床（歩ける所）の地図と、床だけを通る道。
// ステージごとに 12 画素の升（160x90）で 0＝通れない（場外など）・1＝床・2＝壁や段差の上（通れるが遠回り扱い）を持つ（assets/stage-maps/walk.json）。
// インクレール・ジャンプ台・段差の飛び降りなどの通り道は「つながり（links）」として後から足せる。
// 足し方は 2 つ: 同梱の assets/stage-maps/links.json（みんなで使う）と、Claude や人が分析しながら書き足す手元の ai-export/walk/<鍵>.json（直し）。
// 直しは理由（試合・時刻・メモ）つきで残し、取り消しは消さずに removed の印を付ける（あとで見直せるように）。
export const WALK_CELL = 12, WALK_W = 160, WALK_H = 90;
export const FIX_KINDS = ['rail', 'jump', 'drop', 'floor', 'block']; // つながり: rail・jump・drop（片道が多い）／塗り: floor（通れる）・block（通れない）

/** "値:長さ,値:長さ,…" → Uint8Array */
export function decodeRLE(s, n = WALK_W * WALK_H) {
  const out = new Uint8Array(n); let i = 0;
  for (const part of String(s || '').split(',')) { if (!part) continue; const [v, len] = part.split(':').map(Number); out.fill(v, i, Math.min(n, i + len)); i += len; }
  return out;
}
export function encodeRLE(a) {
  const out = []; let v = a[0], len = 0;
  for (let i = 0; i < a.length; i++) { if (a[i] === v) len++; else { out.push(`${v}:${len}`); v = a[i]; len = 1; } }
  out.push(`${v}:${len}`); return out.join(',');
}
const clampC = (c, n) => Math.max(0, Math.min(n - 1, c));
export const cellIndex = (x, y) => clampC(Math.floor(y / WALK_CELL), WALK_H) * WALK_W + clampC(Math.floor(x / WALK_CELL), WALK_W);
export const cellCenter = i => ({ x: (i % WALK_W) * WALK_CELL + WALK_CELL / 2, y: Math.floor(i / WALK_W) * WALK_CELL + WALK_CELL / 2 });

/** 同梱の升（rle）に、同梱のつながりと手元の直しを重ねた「使う地図」を作る。fixes は removed を除いて使う */
export function buildWalk(rle, links = [], fixes = []) {
  const data = decodeRLE(rle), active = [...(links || []), ...(fixes || []).filter(f => f && f.status !== 'removed')];
  const paint = (f, v) => { const r = Math.max(WALK_CELL / 2, Number(f.radius) || WALK_CELL * 2), c = f.at || f.from; if (!c) return;
    for (let y = c.y - r; y <= c.y + r; y += WALK_CELL / 2) for (let x = c.x - r; x <= c.x + r; x += WALK_CELL / 2) if (Math.hypot(x - c.x, y - c.y) <= r) data[cellIndex(x, y)] = v; };
  for (const f of active) if (f.kind === 'floor') paint(f, 1); else if (f.kind === 'block') paint(f, 0);
  const edges = new Map(); // 升の番号 → [{to, cost}]
  for (const f of active) {
    if (!['rail', 'jump', 'drop'].includes(f.kind) || !f.from || !f.to) continue;
    const a = cellIndex(f.from.x, f.from.y), b = cellIndex(f.to.x, f.to.y), d = Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y) / WALK_CELL;
    const cost = Number.isFinite(f.cost) ? f.cost : d * (f.kind === 'rail' ? 0.5 : f.kind === 'jump' ? 0.4 : 0.8); // レールやジャンプ台は歩くより速い
    const add = (u, v) => { if (!edges.has(u)) edges.set(u, []); edges.get(u).push({ to: v, cost }); };
    add(a, b); if (!(f.oneway ?? f.kind !== 'rail')) add(b, a);
    if (!data[a]) data[a] = 1; if (!data[b]) data[b] = 1; // つながりの端は床にする
  }
  return { data, edges };
}
export const walkableAt = (walk, x, y) => walk.data[cellIndex(x, y)] > 0;

/** いちばん近い床（1。無ければ 2）の升の真ん中。maxR 升より遠ければ null */
export function nearestFloor(walk, x, y, maxR = 12) {
  const cx = clampC(Math.floor(x / WALK_CELL), WALK_W), cy = clampC(Math.floor(y / WALK_CELL), WALK_H);
  for (const want of [1, 2]) {
    let best = null;
    for (let r = 0; r <= maxR && !best; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const X = cx + dx, Y = cy + dy; if (X < 0 || Y < 0 || X >= WALK_W || Y >= WALK_H) continue;
      if (walk.data[Y * WALK_W + X] !== want) continue;
      const c = cellCenter(Y * WALK_W + X), d = Math.hypot(c.x - x, c.y - y); if (!best || d < best.d) best = { ...c, d };
    }
    if (best) return { x: best.x, y: best.y };
  }
  return null;
}

/** 床だけを通る道（A*、8 方向。壁や段差の上 2 は 3 倍の重み、つながりも使う）。[[x,y],…]（両端は与えた点）。見つからなければ null */
export function findPath(walk, a, b, { maxNodes = 20000 } = {}) {
  let s = cellIndex(a.x, a.y), g = cellIndex(b.x, b.y);
  if (!walk.data[s]) { const n = nearestFloor(walk, a.x, a.y, 3); if (!n) return null; s = cellIndex(n.x, n.y); }
  if (!walk.data[g]) { const n = nearestFloor(walk, b.x, b.y, 3); if (!n) return null; g = cellIndex(n.x, n.y); }
  if (s === g) return [[a.x, a.y], [b.x, b.y]];
  const N = WALK_W * WALK_H, gs = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const gx = g % WALK_W, gy = Math.floor(g / WALK_W), h = i => { const dx = Math.abs(i % WALK_W - gx), dy = Math.abs(Math.floor(i / WALK_W) - gy); return Math.max(dx, dy) + 0.414 * Math.min(dx, dy); };
  const heap = []; const push = (f, i) => { heap.push([f, i]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
  gs[s] = 0; push(h(s), s); let n = 0;
  while (heap.length && n++ < maxNodes) {
    const [, u] = pop(); if (closed[u]) continue; closed[u] = 1;
    if (u === g) break;
    const ux = u % WALK_W, uy = Math.floor(u / WALK_W);
    const step = (v, base) => { const w = walk.data[v]; if (!w || closed[v]) return; const c = gs[u] + base * (w === 2 ? 3 : 1); if (c < gs[v]) { gs[v] = c; from[v] = u; push(c + h(v), v); } };
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue; const X = ux + dx, Y = uy + dy; if (X < 0 || Y < 0 || X >= WALK_W || Y >= WALK_H) continue;
      if (dx && dy && (!walk.data[uy * WALK_W + X] || !walk.data[Y * WALK_W + ux])) continue; // 角をすり抜けない
      step(Y * WALK_W + X, dx && dy ? 1.414 : 1);
    }
    for (const e of walk.edges.get(u) || []) { if (closed[e.to]) continue; const c = gs[u] + e.cost; if (c < gs[e.to]) { gs[e.to] = c; from[e.to] = u; push(c + h(e.to), e.to); } }
  }
  if (from[g] < 0) return null;
  const cells = []; for (let i = g; i !== s && i >= 0; i = from[i]) cells.push(i); cells.reverse();
  const out = [[a.x, a.y]];
  for (const i of cells.slice(0, -1)) { const c = cellCenter(i); out.push([c.x, c.y]); }
  out.push([b.x, b.y]);
  return simplify(out, walk);
}
// 道の途中の点を、床の上を一直線に行ける間は間引く（線が升目のギザギザにならないように）
function lineOK(walk, p, q) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.ceil(d / (WALK_CELL / 2)); for (let k = 1; k < n; k++) { const x = p[0] + (q[0] - p[0]) * k / n, y = p[1] + (q[1] - p[1]) * k / n; if (!walk.data[cellIndex(x, y)]) return false; } return true; }
function simplify(pts, walk) {
  const out = [pts[0]]; let i = 0;
  while (i < pts.length - 1) { let j = pts.length - 1; while (j > i + 1 && !lineOK(walk, pts[i], pts[j])) j--; out.push(pts[j]); i = j; }
  return out;
}
export const pathLength = p => { let d = 0; for (let i = 1; i < p.length; i++) d += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return d; };
/** 道の上で、はじめから割合 f（0〜1）の所 */
export function alongPath(p, f) {
  const L = pathLength(p) * Math.max(0, Math.min(1, f)); let acc = 0;
  for (let i = 1; i < p.length; i++) { const d = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); if (acc + d >= L) { const r = d ? (L - acc) / d : 0; return { x: p[i - 1][0] + (p[i][0] - p[i - 1][0]) * r, y: p[i - 1][1] + (p[i][1] - p[i - 1][1]) * r }; } acc += d; }
  const e = p[p.length - 1]; return { x: e[0], y: e[1] };
}

const FIRM = p => p.src === 'human' || p.src === 'map_open' || p.anchor === 'respawn' || p.anchor === 'map_open' || p.anchor === 'jump' || p.conf >= 1;
/**
 * 点を床に合わせる。確かな点（人が直した・地図で見た・リスポーン・ジャンプ・自信 1）は動かさない。
 *  - 床でない所（場外など）の推定点は、いちばん近い床へ寄せる（元の場所は ox, oy に残し、snapped を付ける）
 *  - 前の点から床の道で maxSpeed 画素/秒より速く動かないと届かない点は、自信を半分にして too_fast を付ける（リスポーン・ジャンプ直後とデスをまたぐ間は除く）
 * 戻り値: { points, snapped, slowed }
 */
export function fitToFloor(points, walk, { maxSpeed = 160, deaths = [] } = {}) {
  let snapped = 0, slowed = 0;
  const out = points.map(p => {
    if (FIRM(p) || !Number.isFinite(p.x) || walkableAt(walk, p.x, p.y)) return { ...p };
    const n = nearestFloor(walk, p.x, p.y); if (!n) return { ...p };
    snapped++; return { ...p, ox: p.ox ?? p.x, oy: p.oy ?? p.y, x: n.x, y: n.y, snapped: true };
  });
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1], b = out[i]; if (FIRM(b) || b.too_fast || b.anchor === 'respawn' || a.anchor === 'jump' || b.anchor === 'jump') continue; // 前の保存で印を付けた点は、もう一度は下げない
    if (deaths.some(d => d > a.t && d <= b.t)) continue;
    const dt = b.t - a.t; if (!(dt > 0) || dt > 8) continue;
    const path = findPath(walk, a, b), dist = path ? pathLength(path) : Math.hypot(b.x - a.x, b.y - a.y) * 1.5;
    if (dist > maxSpeed * dt) { out[i] = { ...b, conf: Math.round((b.conf ?? 0.5) * 50) / 100, too_fast: true }; slowed++; }
  }
  return { points: out, snapped, slowed };
}

/** 道のはじめから割合 f までの部分（[[x,y],…]） */
export function pathPrefix(p, f) {
  const L = pathLength(p) * Math.max(0, Math.min(1, f)), out = [p[0]]; let acc = 0;
  for (let i = 1; i < p.length; i++) { const d = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); if (acc + d >= L) { const r = d ? (L - acc) / d : 0; out.push([p[i - 1][0] + (p[i][0] - p[i - 1][0]) * r, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * r]); return out; } out.push(p[i]); acc += d; }
  return out;
}
