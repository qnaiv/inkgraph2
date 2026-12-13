// holder_bands.json / .raw.gz（tools/holder_fixture.mjs が作る）から、帯だけが入った 1280x720 のコマを作る
import fs from 'node:fs'; import zlib from 'node:zlib';
export function holderFrames(name) {
  const J = JSON.parse(fs.readFileSync(new URL('../fixtures/holder_bands.json', import.meta.url)))[name], RAW = zlib.gunzipSync(fs.readFileSync(new URL('../fixtures/holder_bands.raw.gz', import.meta.url)));
  return J.map(m => { const data = new Uint8ClampedArray(1280 * 720 * 4);
    for (const { box: [x0, y0, x1, y1], off } of m.bands) { const w = x1 - x0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const s = off + ((y - y0) * w + x - x0) * 3, o = (y * 1280 + x) * 4; data[o] = RAW[s]; data[o + 1] = RAW[s + 1]; data[o + 2] = RAW[s + 2]; data[o + 3] = 255; } }
    return { ...m, fr: { w: 1280, h: 720, data } }; });
}
