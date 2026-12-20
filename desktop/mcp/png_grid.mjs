// D147: ステージ地図（sendou.ink の planner-maps の MINI＝ゲーム内の X ボタンの地図と同じ見え方の 1920x1080 画像）に升目と升目の名前を描く。
// Claude がコマを見て「いまいる升目」を答えるための型紙。依存ゼロ（node:zlib だけ）。PNG の読み書き・地図のある範囲の見つけ方・升目の描画。
import zlib from 'node:zlib';

// ---- PNG（8 ビットの RGB / RGBA / グレー、インターレースなし）----
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG → { width, height, data: RGBA の Uint8Array } */
export function decodePNG(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('PNG ではありません');
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, inter = 0; const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; inter = body[12]; }
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (!w || !h) throw new Error('PNG の大きさが読めません');
  if (depth !== 8 || inter !== 0 || ![0, 2, 4, 6].includes(ctype)) throw new Error(`この PNG の形式には対応していません（depth ${depth}, color ${ctype}, interlace ${inter}）`);
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype], stride = w * ch, raw = zlib.inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0, b = y ? px[dst - stride + x] : 0, c = x >= ch && y ? px[dst - stride + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + x] = v & 255;
    }
  }
  const data = new Uint8Array(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += ch) {
    const o = i * 4;
    if (ch === 1 || ch === 2) { data[o] = data[o + 1] = data[o + 2] = px[j]; data[o + 3] = ch === 2 ? px[j + 1] : 255; }
    else { data[o] = px[j]; data[o + 1] = px[j + 1]; data[o + 2] = px[j + 2]; data[o + 3] = ch === 4 ? px[j + 3] : 255; }
  }
  return { width: w, height: h, data };
}
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = b => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, body) => { const len = Buffer.alloc(4); len.writeUInt32BE(body.length); const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(tb)); return Buffer.concat([len, tb, c]); };
/** RGB の PNG を書く（透明は捨てる） */
export function encodePNG({ width: w, height: h, data }) {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) { const o = y * (w * 3 + 1); raw[o] = 0; for (let x = 0; x < w; x++) { const s = (y * w + x) * 4, d = o + 1 + x * 3; raw[d] = data[s]; raw[d + 1] = data[s + 1]; raw[d + 2] = data[s + 2]; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- 地図のある範囲 ----
// MINI はぼかした背景の上に、くっきりした地図が描かれている。背景の玉には細かい網点があるので、4x4 で平均して網点を消してから、
// 明るさの段差が大きい画素の多い列・行を数え、いちばん多い列・行の frac 倍に届く「ひと続きの最も長い範囲」を地図とみなす（隅の文字や玉を外す）。
export function mapBounds(img, { edge = 36, frac = 0.18, gap = 6, pad = 24 } = {}) {
  const { width: W, height: H, data } = img, S = 4, w = Math.floor(W / S), h = Math.floor(H / S), g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0; for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) { const o = ((y * S + dy) * W + x * S + dx) * 4; s += data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11; }
    g[y * w + x] = s / (S * S);
  }
  const hit = new Uint8Array(w * h), col = new Uint32Array(w), row = new Uint32Array(h);
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x;
    if (Math.abs(g[i + 1] - g[i]) + Math.abs(g[i + w] - g[i]) > edge) { hit[i] = 1; col[x]++; }
  }
  const run = a => {
    let m = 0; for (const v of a) m = Math.max(m, v);
    const th = Math.max(3, m * frac); let best = null, cur = null, miss = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] >= th) { if (!cur) cur = [i, i]; cur[1] = i; miss = 0; }
      else if (cur && ++miss > gap) { if (!best || cur[1] - cur[0] > best[1] - best[0]) best = cur; cur = null; miss = 0; }
    }
    if (cur && (!best || cur[1] - cur[0] > best[1] - best[0])) best = cur;
    return best;
  };
  const cx = run(col);
  if (cx) for (let y = 0; y < h; y++) for (let x = cx[0]; x <= cx[1]; x++) row[y] += hit[y * w + x]; // 行は、地図の列の中だけで数える
  const cy = cx ? run(row) : null;
  if (!cx || !cy || (cx[1] - cx[0]) < w * 0.15 || (cy[1] - cy[0]) < h * 0.15) return { x0: Math.round(W * 0.2), y0: 0, x1: Math.round(W * 0.8), y1: H, fallback: true };
  return { x0: Math.max(0, cx[0] * S - pad), y0: Math.max(0, cy[0] * S - pad), x1: Math.min(W, (cx[1] + 1) * S + pad), y1: Math.min(H, (cy[1] + 1) * S + pad), fallback: false };
}

// ---- 升目 ----
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** 地図のある範囲に升目を当てる。cell は 1920x1080 の画素。列は A から右へ、行は 1 から下へ */
export function gridFor(bounds, { cell = 48, maxCols = 26 } = {}) {
  let c = cell; while (Math.ceil((bounds.x1 - bounds.x0) / c) > maxCols) c += 4;
  const cols = Math.ceil((bounds.x1 - bounds.x0) / c), rows = Math.ceil((bounds.y1 - bounds.y0) / c);
  const cx = (bounds.x0 + bounds.x1) / 2, cy = (bounds.y0 + bounds.y1) / 2;
  return { x0: Math.round(cx - cols * c / 2), y0: Math.round(cy - rows * c / 2), cell: c, cols, rows, frame: [1920, 1080] };
}
export const cellLabel = (col, row) => `${LETTERS[col]}${row + 1}`;

// 5x7 の文字（升目の名前に使う A〜Z と 0〜9 だけ）
const FONT = {
  A: '01110100011000111111100011000110001', B: '11110100011000111110100011000111110', C: '01110100011000010000100001000101110', D: '11110100011000110001100011000111110',
  E: '11111100001000011110100001000011111', F: '11111100001000011110100001000010000', G: '01110100011000010111100011000101111', H: '10001100011000111111100011000110001',
  I: '01110001000010000100001000010001110', J: '00111000100001000010000101001001100', K: '10001100101010011000101001001010001', L: '10000100001000010000100001000011111',
  M: '10001110111010110101100011000110001', N: '10001100011100110101100111000110001', O: '01110100011000110001100011000101110', P: '11110100011000111110100001000010000',
  Q: '01110100011000110001101011001001101', R: '11110100011000111110101001001010001', S: '01111100001000001110000010000111110', T: '11111001000010000100001000010000100',
  U: '10001100011000110001100011000101110', V: '10001100011000110001100010101000100', W: '10001100011000110101101011010101010', X: '10001100010101000100010101000110001',
  Y: '10001100010101000100001000010000100', Z: '11111000010001000100010001000011111',
  0: '01110100011001110101110011000101110', 1: '00100011000010000100001000010001110', 2: '01110100010000100010001000100011111', 3: '11111000100010000010000011000101110',
  4: '00010001100101010010111110001000010', 5: '11111100001111000001000011000101110', 6: '00110010001000011110100011000101110', 7: '11111000010001000100010000100001000',
  8: '01110100011000101110100011000101110', 9: '01110100011000101111000010001001100'
};
function put(img, x, y, rgb, a = 1) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const o = (y * img.width + x) * 4, d = img.data;
  d[o] = d[o] * (1 - a) + rgb[0] * a; d[o + 1] = d[o + 1] * (1 - a) + rgb[1] * a; d[o + 2] = d[o + 2] * (1 - a) + rgb[2] * a;
}
function text(img, s, x, y, scale, rgb) {
  for (const ch of s) {
    const g = FONT[ch];
    if (g) for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r * 5 + c] === '1') for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(img, x + c * scale + dx, y + r * scale + dy, rgb);
    x += 6 * scale;
  }
}
const textWidth = (s, scale) => s.length * 6 * scale - scale;

/** 地図（1920x1080 の RGBA）を升目の範囲で切り出し、周りに名前の余白をつけて、線と名前を描いた画像を返す */
export function renderGrid(img, grid, opts = {}) {
  const { margin = 30, scale = 2 } = opts;
  const { x0, y0, cell, cols, rows } = grid, mw = cols * cell, mh = rows * cell;
  const W = mw + margin * 2, H = mh + margin * 2, out = { width: W, height: H, data: new Uint8Array(W * H * 4) };
  out.data.fill(24); for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
    const sx = x0 + x, sy = y0 + y, o = ((y + margin) * W + x + margin) * 4;
    if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
    const s = (sy * img.width + sx) * 4; out.data[o] = img.data[s]; out.data[o + 1] = img.data[s + 1]; out.data[o + 2] = img.data[s + 2];
  }
  // 線: 1 升ごとに細い線、5 升ごとに太い線（数えやすくする）
  for (let c = 0; c <= cols; c++) { const x = margin + c * cell, thick = c % 5 === 0; for (let y = margin; y < margin + mh; y++) { put(out, x, y, [255, 60, 200], thick ? 0.9 : 0.55); if (thick) put(out, x + 1, y, [255, 60, 200], 0.9); } }
  for (let r = 0; r <= rows; r++) { const y = margin + r * cell, thick = r % 5 === 0; for (let x = margin; x < margin + mw; x++) { put(out, x, y, [255, 60, 200], thick ? 0.9 : 0.55); if (thick) put(out, x, y + 1, [255, 60, 200], 0.9); } }
  // 名前: 上下に列の文字、左右に行の数字
  for (let c = 0; c < cols; c++) { const s = LETTERS[c], x = margin + c * cell + Math.round((cell - textWidth(s, scale)) / 2); text(out, s, x, Math.round((margin - 7 * scale) / 2), scale, [255, 255, 255]); text(out, s, x, margin + mh + Math.round((margin - 7 * scale) / 2), scale, [255, 255, 255]); }
  for (let r = 0; r < rows; r++) { const s = String(r + 1), y = margin + r * cell + Math.round((cell - 7 * scale) / 2); text(out, s, Math.round((margin - textWidth(s, scale)) / 2), y, scale, [255, 255, 255]); text(out, s, margin + mw + Math.round((margin - textWidth(s, scale)) / 2), y, scale, [255, 255, 255]); }
  // 見つけたリスポーン地点に印（水色の輪と Y／B）。Claude が地図の輪と重なっているか確かめられるように
  for (const [p, label] of [[opts.spawns && opts.spawns.yellow, 'Y'], [opts.spawns && opts.spawns.blue, 'B']]) {
    if (!p) continue;
    const cx = p.x - x0 + margin, cy = p.y - y0 + margin;
    for (let a = 0; a < 360; a += 0.5) for (const r of [26, 27, 28]) put(out, Math.round(cx + r * Math.cos(a * Math.PI / 180)), Math.round(cy + r * Math.sin(a * Math.PI / 180)), [0, 230, 255]);
    text(out, label, cx + 30, cy - 30, scale + 1, [0, 230, 255]);
  }
  return out;
}

// ---- リスポーン地点 ----
// MINI ではリスポーン地点が黄色（左下側）と青紫（右上側）の輪で描かれる。同じ色の印はほかにもある（ホコ台・アサリのゴールなど）ので、
// 色ごとに 4x4 にまとめた塊を作る。地図は画面の左右の中心（x=960）について対称なので、2 つの中点が x=960 に近く、縦は 525 に近い組を選ぶ。
// 地図の範囲（bounds）は端のリスポーン地点を切ってしまうことがあるので、広げた範囲で探す。片方しか無ければ、もう片方は点対称の位置と見なす（estimated）。
export function detectSpawns(img, bounds, { margin = 160, tol = 70 } = {}) {
  // 25 ステージのガチエリアの MINI で（23 を除く）、2 つのリスポーン地点の中点はおよそ (960, 525)（縦は 500〜550）だった
  const CY = img.height * 525 / 1080;
  const box = { x0: Math.max(0, bounds.x0 - margin), y0: Math.max(0, bounds.y0 - margin), x1: Math.min(img.width, bounds.x1 + margin), y1: Math.min(img.height, bounds.y1 + margin) };
  const all = spawnBlobs(img, box), ys = all[1], bs = all[2], CX = img.width / 2;
  let best = null;
  for (const y of ys) for (const b of bs) {
    const off = Math.abs((y.x + b.x) / 2 - CX), offY = Math.abs((y.y + b.y) / 2 - CY);
    if (off > tol) continue; // 縦の中点は点対称の地図で 525 前後。左右対称の地図（例 23）は下にずれるので、ずれは減点だけにする
    const score = off + offY - Math.hypot(y.x - b.x, y.y - b.y) * 0.05;
    if (!best || score < best.score) best = { score, y, b };
  }
  const cy = CY, mirror = p => ({ x: Math.round(2 * CX - p.x), y: Math.round(2 * cy - p.y) });
  const far = list => list.filter(p => Math.abs(p.x - CX) < CX * 0.6).sort((a, c) => c.d - a.d)[0] || null;
  if (best) return { yellow: { x: best.y.x, y: best.y.y }, blue: { x: best.b.x, y: best.b.y }, estimated: null };
  const y1 = far(ys), b1 = far(bs);
  if (y1 && b1) return { yellow: { x: y1.x, y: y1.y }, blue: { x: b1.x, y: b1.y }, estimated: 'unsure' }; // 対称な組が無い（例 23 リュウグウターミナル）
  if (y1) return { yellow: { x: y1.x, y: y1.y }, blue: mirror(y1), estimated: 'blue' };
  if (b1) return { yellow: mirror(b1), blue: { x: b1.x, y: b1.y }, estimated: 'yellow' };
  return { yellow: null, blue: null, estimated: null };
}
/** 黄色（1）と青紫（2）の塊を、地図の中心からの距離 d つきで全部返す */
function spawnBlobs(img, bounds) {
  const { width: W, height: H, data } = img, S = 4, w = Math.floor(W / S), h = Math.floor(H / S);
  const kind = (r, g, b) => (r > 170 && g > 150 && b < 110 && r - b > 90 ? 1 : b > 150 && r < 140 && g < 120 && b - g > 70 ? 2 : 0);
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = [0, 0, 0];
    for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) { const o = ((y * S + dy) * W + x * S + dx) * 4; c[kind(data[o], data[o + 1], data[o + 2])]++; }
    cells[y * w + x] = c[1] >= 3 ? 1 : c[2] >= 3 ? 2 : 0;
  }
  const cx = (bounds.x0 + bounds.x1) / 2, cy = (bounds.y0 + bounds.y1) / 2, out = { 1: [], 2: [] }, seen = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!cells[i] || seen[i]) continue;
    const k = cells[i], st = [i]; seen[i] = 1; let n = 0, sx = 0, sy = 0;
    while (st.length) {
      const j = st.pop(), x = j % w, y = (j - x) / w; n++; sx += x; sy += y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const nx = x + dx, ny = y + dy, q = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && !seen[q] && cells[q] === k) { seen[q] = 1; st.push(q); }
      }
    }
    if (n < 6) continue;
    const px = (sx / n + 0.5) * S, py = (sy / n + 0.5) * S;
    if (px < bounds.x0 || px > bounds.x1 || py < bounds.y0 || py > bounds.y1) continue;
    out[k].push({ x: Math.round(px), y: Math.round(py), d: Math.hypot(px - cx, py - cy), n });
  }
  return out;
}

/** 地図の範囲・升目・リスポーン地点をまとめて求める。升目はリスポーン地点が入るように範囲を広げてから当てる */
export const MAP_META_VERSION = 2;
export function analyzeMap(img, opts = {}) {
  const b0 = mapBounds(img), spawns = detectSpawns(img, b0), bounds = { ...b0 }, pad = 64;
  for (const p of [spawns.yellow, spawns.blue]) if (p) {
    bounds.x0 = Math.max(0, Math.min(bounds.x0, p.x - pad)); bounds.y0 = Math.max(0, Math.min(bounds.y0, p.y - pad));
    bounds.x1 = Math.min(img.width, Math.max(bounds.x1, p.x + pad)); bounds.y1 = Math.min(img.height, Math.max(bounds.y1, p.y + pad));
  }
  return { bounds, grid: gridFor(bounds, opts), spawns };
}
