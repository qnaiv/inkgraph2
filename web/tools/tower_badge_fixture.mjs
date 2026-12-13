// D130: tools/fixtures/tower_count/badges/*.jpg（PC で録画から切り出したバッジの帯）から、バッジ 1 枚ずつの切り出しと人が読んだ値を
// badge_crops.json（ラベルと大きさ）と badge_crops.raw.gz（RGB をつなげたもの）にまとめる（tower_count_check の (7) が使う）。Node は jpg を読めないので、先に Python(PIL) で生の RGB にする:
//   python3 -c "import json;from PIL import Image;D='web/tools/fixtures/tower_count/badges/';I=json.load(open(D+'index.json'))['items'];open('/tmp/badges.raw','wb').write(b''.join(Image.open(D+i['file']).convert('RGB').tobytes() for i in I))"
//   node web/tools/tower_badge_fixture.mjs /tmp/badges.raw
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { crop, hsv } from '../src/core/img.js'; import { badgeCrop } from '../src/core/tower.js';
const D = path.join(import.meta.dirname, 'fixtures/tower_count'); const I = JSON.parse(fs.readFileSync(path.join(D, 'badges/index.json'))).items;
const raw = fs.readFileSync(process.argv[2] || '/tmp/badges.raw'), W = 1280, H = 720;
// チームの色（0〜179）。PC の切り出しのメモどおり、0130 は自=ティール・敵=ピンク、0115 は自=黄・敵=青
const TH = s => s.startsWith('20261107') ? [82, 167] : [28, 128];
const out = [], bufs = []; let off = 0;
I.forEach((m, k) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < 90; y++) for (let x = 0; x < 620; x++) { const s = ((k * 90 + y) * 620 + x) * 3, o = ((110 + y) * W + 330 + x) * 4; data[o] = raw[s]; data[o + 1] = raw[s + 1]; data[o + 2] = raw[s + 2]; data[o + 3] = 255; }
  const fr = { w: W, h: H, data }, band = crop(fr, 330, 122, 950, 190), h = hsv(band);
  ['own', 'enemy'].forEach((side, i) => { if (m[side] == null) return; const b = badgeCrop(fr, band, h, TH(m.source)[i]); if (!b) return;
    const c = b.c, px = Buffer.alloc(c.w * c.h * 3); for (let j = 0; j < c.w * c.h; j++) { px[j * 3] = c.r[j]; px[j * 3 + 1] = c.g[j]; px[j * 3 + 2] = c.b[j]; }
    out.push({ file: m.file, side, truth: m[side], w: c.w, h: c.h, off }); bufs.push(px); off += px.length; });
});
fs.writeFileSync(path.join(D, 'badge_crops.json'), JSON.stringify(out));
fs.writeFileSync(path.join(D, 'badge_crops.raw.gz'), zlib.gzipSync(Buffer.concat(bufs), { level: 9 }));
console.log(out.length, 'badges');
