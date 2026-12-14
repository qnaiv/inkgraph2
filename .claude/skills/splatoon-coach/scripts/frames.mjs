#!/usr/bin/env node
// 録画の指定した秒のコマを JPEG で書き出す（Claude が Read で見る）。InkGraph の記録が無い録画でも使える。
// 使い方: node frames.mjs <録画> --at 12.5,40,41 [--battle-start 録画内のバトル開始の秒] [--zoom icons,dpad] [--width 640] [--out フォルダ]
//   --battle-start を付けると --at は「バトル開始からの秒」、付けなければ「録画の先頭からの秒」。
//   zoom: full（全体）・icons（上のイカランプ）・count（カウントとトラック）・dpad（左下の「やられた」）・notice（下半分の「たおした!」）・gauge（右上のゲージ）・result（結果画面の上半分）
// コマの一覧（小さい全体図）では画面の文字は読めない。言い切る前に zoom で見る（docs/knowledge/self-events.md）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { grabJpeg, r1, args as parseArgs, workDir } from './lib.mjs';

// 1280x720 での [x0, y0, x1, y1]（desktop/mcp/server.mjs の ZOOMS と同じ場所）
export const ZOOMS = {
  full: null,
  icons: [330, 0, 950, 90],
  count: [330, 85, 950, 205],
  dpad: [0, 520, 400, 720],
  notice: [180, 400, 1100, 720],
  gauge: [1080, 0, 1280, 170],
  result: [0, 0, 1280, 400]
};
async function main() {
  const a = parseArgs(); const video = a._[0];
  if (!video || !a.at) { console.error('使い方: node frames.mjs <録画> --at 秒,秒 [--battle-start 秒] [--zoom icons,dpad] [--width 640] [--out フォルダ]'); process.exit(2); }
  const base = a['battle-start'] != null ? Number(a['battle-start']) : 0, width = Math.max(160, Math.min(1280, Number(a.width || 640)));
  const zooms = String(a.zoom || 'full').split(',').map(s => s.trim()).filter(Boolean);
  for (const z of zooms) if (!(z in ZOOMS)) { console.error(`zoom は ${Object.keys(ZOOMS).join(' / ')} のどれか`); process.exit(2); }
  const ts = String(a.at).split(',').map(Number).filter(Number.isFinite).slice(0, 12);
  const dir = path.join(a.out || workDir(path.basename(video).replace(/\.[^.]+$/, '')), 'frames'); fs.mkdirSync(dir, { recursive: true });
  const out = [];
  for (const t of ts) for (const z of zooms) { const pos = base + t, f = path.join(dir, `t${String(r1(t)).replace('.', '_')}_${z}.jpg`);
    const r = await grabJpeg(video, pos, f, { box: ZOOMS[z], width: z === 'full' ? width : Math.min(1280, width * 1.5) }); out.push(r.ok ? { t, zoom: z, file: f } : { t, zoom: z, error: r.reason }); }
  console.log(JSON.stringify(out, null, 1));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exit(1); });
