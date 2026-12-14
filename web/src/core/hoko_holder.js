// D131: ガチホコを持っているチーム。画面上部のトラックの上を動くホコの印で見分ける（PC で録画から切り出した マヒマヒ 2 試合 16 枚で確かめた）。
// - 誰も持っていない: 金色(くすんだ黄)の丸に白い錨。縁が白く、中が金色
// - 持っている: 持っているチームの色の丸に、白い丸っこい印。縁がチームの色で、中が白
// のこりの数字は、相手が持っていても記録を超えるまで減らないので、持っている側の決め手にはならない（splatoon3-spec.md §7）。この印が決め手。
import { crop, hsv, hueDist } from './img.js';
// 1280x720 座標。トラックは y≈103、x は 345〜935
const BAND = [330, 78, 950, 128], R = 13, CY = [22, 28]; // D139: 印の中心はトラックの線の上（帯の中で 24〜26）。上下にずれた所は背景
let _off = null;
function offsets(w) { // 中心から 0.45R 未満（中）と 0.7R〜R（縁）の画素の位置。縁は 4 つ（上・右・下・左）に分けて持つ
  if (_off && _off.w === w) return _off; const C = [], E = [], Q = [];
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) { const d = Math.hypot(x, y) / R; if (d < 0.45) C.push(y * w + x); else if (d >= 0.7 && d < 1) { E.push(y * w + x); Q.push(Math.abs(x) >= Math.abs(y) ? (x < 0 ? 3 : 1) : (y < 0 ? 0 : 2)); } }
  return (_off = { w, C: Int32Array.from(C), E: Int32Array.from(E), Q: Uint8Array.from(Q) });
}
/** th = [自チームの色相, 敵チームの色相]。見つかれば { x, owner: 'own'|'enemy'|'neutral', score }、見つからなければ null（地図を開いている、やられて画面が変わっている など） */
export function hokoIcon(fr, th) {
  const c = crop(fr, ...BAND), h = hsv(c), n = c.w * c.h, W = new Uint8Array(n), O = new Uint8Array(n), Ey = new Uint8Array(n), G = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const H = h.H[i], S = h.S[i], V = h.V[i]; W[i] = V > 190 && S < 70 ? 1 : 0;
    if (S > 130 && V > 150) { O[i] = hueDist(H, th[0]) < 10 ? 1 : 0; Ey[i] = hueDist(H, th[1]) < 10 ? 1 : 0; }
    G[i] = H >= 20 && H <= 40 && S > 100 && V > 60 && V <= 170 ? 1 : 0; }
  const { C, E, Q } = offsets(c.w), nc = C.length, ne = E.length, qn = [0, 0, 0, 0]; for (let k = 0; k < ne; k++) qn[Q[k]]++; let best = null;
  for (let cy = CY[0]; cy <= CY[1]; cy++) for (let cx = R + 3; cx < c.w - R - 3; cx++) {
    const p = cy * c.w + cx; let cw = 0, cg = 0, ew = 0, eo = 0, ee = 0; const qo = [0, 0, 0, 0], qe = [0, 0, 0, 0];
    for (let k = 0; k < nc; k++) { const q = p + C[k]; cw += W[q]; cg += G[q]; }
    for (let k = 0; k < ne; k++) { const q = p + E[k]; ew += W[q]; eo += O[q]; ee += Ey[q]; qo[Q[k]] += O[q]; qe[Q[k]] += Ey[q]; }
    cw /= nc; cg /= nc; ew /= ne; eo /= ne; ee /= ne;
    // D139: 縁のチームの色は、輪のどこを見ても少しはある（4 つに分けた一番少ないところ）。背景に自チームのインクと白いものが重なっただけの所は、片側にしか色が無い
    const mo = Math.min(qo[0] / qn[0], qo[1] / qn[1], qo[2] / qn[2], qo[3] / qn[3]), me = Math.min(qe[0] / qn[0], qe[1] / qn[1], qe[2] / qn[2], qe[3] / qn[3]);
    // 持っている: 中が白く、縁がチームの色で白くない。誰も持っていない: 縁が白く、中に金色
    const cand = [];
    if (cw >= 0.7 && ew <= 0.2) for (const [o, f, m] of [['own', eo, mo], ['enemy', ee, me]]) if (f >= 0.3 && m >= 0.12) cand.push([o, Math.min(cw, 2 * f, 4 * m)]);
    if (ew >= 0.4 && cg >= 0.15) cand.push(['neutral', Math.min(ew, 2.5 * cg)]);
    for (const [o, s] of cand) if (!best || s > best.score) best = { x: cx + BAND[0], owner: o, score: +s.toFixed(2) };
  }
  return best;
}
