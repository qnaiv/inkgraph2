// D147: 移動の記録が自分で育つ仕組み（ステージごと）。トークンを増やさずに、次の試合の精度を上げる。
// 学ぶ元は、その地図のすべての記録（ai-export/track/*.json）にある確かな点:
//   人がドラッグで直した点（いちばん確か。直す前の Claude の推定は orig に残る）・地図で見た点・リスポーン・ジャンプ・自信 1 の点。
// 学んだことは記録から毎回作り直す（記録の点を直したり消したりすれば、学びも変わる）。取り消しは ai-export/walk/<鍵>.json の suppress で残す。
//   1. 床: 人が直した点が、通れないと見なされている所にあれば、そこを床にする（すぐ使う）。
//   2. 近道: 確かな点どうしが、床の道では間に合わない速さでつながっていれば、地図に無い通り道（インクレール・ジャンプ台・飛び降り）があると見なす。
//            同じ所で 2 回（別の試合か、離れた時刻）見つかったら使う。1 回だけのものは候補として見せるだけ。
//   3. 読み違いの癖: Claude が推定した升目を、人が同じ別の場所へ直したことが 2 回以上（その升目の直しの 6 割以上）あれば、
//            次からその升目の推定はそこへ寄せる（自信は少し下げる）。読み直しはしない。
//   4. 景色の見本: 確かな点のコマを小さな白黒の絵（64x36）にして、ステージごとにためる（MCP が ffmpeg で作る。ai-export/samples/<鍵>.json）。
//            次の試合では、似た景色のコマに「見本ではこの升目」という手がかりを付ける。
import { WALK_CELL, cellIndex, cellCenter, walkableAt, findPath, pathLength } from './walk.js';

export const FIRM_POINT = p => p && (p.src === 'human' || p.src === 'map_open' || p.anchor === 'respawn' || p.anchor === 'map_open' || p.anchor === 'jump' || p.conf >= 1);
const SPEED = 160; // walk.js の fitToFloor と同じ（画素/秒）
const cellKey = (x, y) => `${Math.floor(x / (WALK_CELL * 2))}_${Math.floor(y / (WALK_CELL * 2))}`; // 24 画素の升でまとめる

/**
 * tracks: その地図の記録の配列。walk: buildWalk（同梱＋書き足し。学びは入れない）。suppressed: 取り消した学びの id の集まり
 * 戻り値: { fixes: buildWalk に足す直し（使うものだけ）, candidates: 1 回だけ見つかった近道, remaps: 読み違いの癖, counts }
 */
export function learnFromTracks(tracks, walk, suppressed = new Set()) {
  const floors = new Map(), links = new Map(), remap = new Map();
  for (const tr of tracks || []) {
    if (!tr || !Array.isArray(tr.points)) continue;
    const id = tr.id || '?', pts = tr.points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.t - b.t);
    // 1. 人の点が通れない所にある
    for (const p of pts) if (p.src === 'human' && walk && !walkableAt(walk, p.x, p.y)) {
      const k = `L-floor-${cellIndex(p.x, p.y)}`; if (!floors.has(k)) floors.set(k, { id: k, kind: 'floor', at: cellCenter(cellIndex(p.x, p.y)), radius: WALK_CELL * 1.5, by: 'learned', evidence: [] });
      floors.get(k).evidence.push({ match: id, t: p.t, why: '人が直した点が、通れないと見なされていた所にある' });
    }
    // 2. 確かな点どうしが床の道では間に合わない
    const firm = pts.filter(FIRM_POINT), deaths = (tr.deaths || []);
    for (let i = 1; i < firm.length; i++) {
      const a = firm[i - 1], b = firm[i], dt = b.t - a.t;
      if (!(dt > 0) || dt > 8 || b.anchor === 'respawn' || b.anchor === 'jump' || a.anchor === 'jump' || deaths.some(d => d > a.t && d <= b.t)) continue;
      const path = walk ? findPath(walk, a, b) : null, dist = path ? pathLength(path) : Infinity;
      if (dist <= SPEED * dt * 1.2) continue;
      const k = `L-link-${cellKey(a.x, a.y)}-${cellKey(b.x, b.y)}`;
      if (!links.has(k)) links.set(k, { id: k, kind: 'drop', from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y }, oneway: true, by: 'learned', evidence: [] });
      links.get(k).evidence.push({ match: id, t: b.t, why: `確かな点の間 ${Math.round(dt * 10) / 10} 秒で、床の道（${Number.isFinite(dist) ? Math.round(dist) : '道なし'}）では届かない` });
    }
    // 3. 読み違いの癖（人が直した点の、直す前の推定）
    for (const p of pts) if (p.src === 'human' && p.orig && p.orig.src !== 'human' && Number.isFinite(p.orig.x)) {
      const from = cellKey(p.orig.x, p.orig.y); if (Math.hypot(p.x - p.orig.x, p.y - p.orig.y) < WALK_CELL * 2) continue; // 少し動かしただけの直しは癖にしない
      if (!remap.has(from)) remap.set(from, { from, total: 0, to: [] });
      const r = remap.get(from); r.total++;
      let c = r.to.find(c => Math.hypot(c.x / c.n - p.x, c.y / c.n - p.y) <= WALK_CELL * 4); // 直した先は 48 画素以内をひとまとめに
      if (!c) { c = { n: 0, x: 0, y: 0, evidence: [] }; r.to.push(c); }
      c.n++; c.x += p.x; c.y += p.y; c.evidence.push({ match: id, t: p.t });
    }
  }
  const distinct = ev => new Set(ev.map(e => `${e.match}@${Math.round(e.t / 20)}`)).size;
  const fixes = [], candidates = [];
  for (const f of floors.values()) if (!suppressed.has(f.id)) fixes.push(f);
  for (const l of links.values()) { if (suppressed.has(l.id)) continue; (distinct(l.evidence) >= 2 ? fixes : candidates).push(l); }
  const remaps = [];
  for (const r of remap.values()) {
    let best = null; for (const t of r.to) if (!best || t.n > best.n) best = t;
    const id = `L-remap-${r.from}`;
    if (best && best.n >= 2 && best.n / r.total >= 0.6 && !suppressed.has(id)) remaps.push({ id, from: r.from, to: { x: Math.round(best.x / best.n), y: Math.round(best.y / best.n) }, n: best.n, total: r.total, evidence: best.evidence });
  }
  return { fixes, candidates, remaps, counts: { floor: [...floors.values()].filter(f => !suppressed.has(f.id)).length, link: fixes.filter(f => f.kind !== 'floor').length, candidate: candidates.length, remap: remaps.length } };
}

/** 読み違いの癖を、Claude の推定点（確かでない点）に当てる。寄せた点は remapped を付け、自信を 0.8 倍にする */
export function applyRemaps(points, remaps) {
  if (!remaps || !remaps.length) return { points, moved: 0 };
  const by = new Map(remaps.map(r => [r.from, r])); let moved = 0;
  const out = points.map(p => {
    if (FIRM_POINT(p) || !Number.isFinite(p.x)) return p;
    const r = by.get(cellKey(p.x, p.y)); if (!r) return p;
    moved++; return { ...p, ox: p.ox ?? p.x, oy: p.oy ?? p.y, x: r.to.x, y: r.to.y, conf: Math.round((p.conf ?? 0.5) * 80) / 100, remapped: r.id };
  });
  return { points: out, moved };
}

// ---- 景色の見本（64x36 の白黒） ----
export const SAMPLE_W = 64, SAMPLE_H = 36;
/** 2 つの白黒の絵の似ている度合い（正規化相互相関、-1〜1） */
export function similarity(a, b) {
  const n = Math.min(a.length, b.length); if (!n) return -1;
  let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : -1;
}
/** frame に似た見本（別の試合のもの）。score が min 以上のいちばん似たもの、無ければ null */
export function bestSample(frame, samples, { exclude = null, min = 0.8 } = {}) {
  let best = null;
  for (const s of samples || []) { if (exclude && s.match === exclude) continue; const sc = similarity(frame, s.v); if (sc >= min && (!best || sc > best.score)) best = { ...s, score: sc }; }
  return best;
}
