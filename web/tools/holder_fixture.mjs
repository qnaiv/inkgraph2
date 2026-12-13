// D131/D132: tools/fixtures/{hoko_holder,area_holder}/*_header.jpg（PC で録画から切り出した画面上部 1280x240）から、判別に使う帯だけを
// holder_bands.json（ラベルと帯の位置）と holder_bands.raw.gz（帯の RGB をつなげたもの）にまとめる（hoko_count_check / area_count_check が使う）。Node は jpg を読めないので、先に Python(PIL) で生の RGB にする:
//   python3 -c "import json;from PIL import Image;[open(f'/tmp/{n}.raw','wb').write(b''.join(Image.open(f'web/tools/fixtures/{n}/'+i['file']).convert('RGB').tobytes() for i in json.load(open(f'web/tools/fixtures/{n}/index.json'))['items'])) for n in ['hoko_holder','area_holder']]"
//   node web/tools/holder_fixture.mjs /tmp
// チームの色（0〜179）は、画面上部のブキの絵の板（左=自チーム、右=相手）で一番多い色。アプリは試合の最初にイカランプから決める（analyzer.js の fixHue）
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { crop, hsv } from '../src/core/img.js'; import { AREA_PANELS } from '../src/core/area_count.js';
const F = path.join(import.meta.dirname, 'fixtures'), dir = process.argv[2] || '/tmp';
// 帯: ホコ = トラック（x330〜950, y84〜122）、エリア = 左右のパネル
const BOX = { hoko_holder: [[330, 84, 950, 122]], area_holder: [AREA_PANELS.own, AREA_PANELS.enemy] };
const hues = fr => [[340, 590], [690, 940]].map(([x0, x1]) => { const c = crop(fr, x0, 15, x1, 70), h = hsv(c), H = new Array(180).fill(0); for (let i = 0; i < c.w * c.h; i++) if (h.S[i] > 150 && h.V[i] > 130) H[h.H[i]]++; return H.indexOf(Math.max(...H)); });
const out = {}, bufs = []; let off = 0;
for (const name of Object.keys(BOX)) {
  const I = JSON.parse(fs.readFileSync(path.join(F, name, 'index.json'))).items, raw = fs.readFileSync(path.join(dir, name + '.raw'));
  out[name] = I.map((m, k) => {
    const data = new Uint8ClampedArray(1280 * 720 * 4); for (let i = 0; i < 1280 * 240; i++) { const s = (k * 1280 * 240 + i) * 3; data[i * 4] = raw[s]; data[i * 4 + 1] = raw[s + 1]; data[i * 4 + 2] = raw[s + 2]; data[i * 4 + 3] = 255; }
    const fr = { w: 1280, h: 720, data };
    return { file: m.file, t: m.t, holder: m.holder, th: hues(fr), bands: BOX[name].map(b => { const c = crop(fr, ...b), px = Buffer.alloc(c.w * c.h * 3); for (let j = 0; j < c.w * c.h; j++) { px[j * 3] = c.r[j]; px[j * 3 + 1] = c.g[j]; px[j * 3 + 2] = c.b[j]; } bufs.push(px); const r = { box: b, off, len: px.length }; off += px.length; return r; }) };
  });
}
fs.writeFileSync(path.join(F, 'holder_bands.json'), JSON.stringify(out));
fs.writeFileSync(path.join(F, 'holder_bands.raw.gz'), zlib.gzipSync(Buffer.concat(bufs), { level: 9 }));
console.log(Object.entries(out).map(([k, v]) => `${k} ${v.length}`).join(', '));
