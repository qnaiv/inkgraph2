// コーチングスキルの共通部品: ffmpeg の場所・録画のコマを順に取り出す・InkGraph の画面読みの部品を読み込む・作業フォルダ。
// 依存ゼロ（Node 18 以上）。リポジトリの web/src/core を直接読み込むので、このスキルは inkgraph2 の中で使う。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..', '..', '..');
export const W = 1280, H = 720;

/** InkGraph の書き出し先（desktop/mcp/server.mjs と同じ決め方） */
export const exportDir = () => process.env.INKGRAPH_AI_EXPORT_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkGraph', 'ai-export');
const readConfig = () => { try { return JSON.parse(fs.readFileSync(path.join(exportDir(), 'config.json'), 'utf8')); } catch { return {}; } };

/** ffmpeg の場所: 環境変数 → InkGraph が書いた config.json → インストール版の同梱 → PATH 上の ffmpeg */
export function findFfmpeg() {
  const cand = [process.env.INKGRAPH_FFMPEG, readConfig().ffmpeg];
  const la = process.env.LOCALAPPDATA; if (la) cand.push(path.join(la, 'Programs', 'InkGraph', 'resources', 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'));
  for (const c of cand) if (c && fs.existsSync(c)) return c;
  return 'ffmpeg';
}

/** 録画を 1280x720 の RGBA に直して、fps 枚/秒で順に返す。t は録画の先頭からの秒 */
export async function* frames(file, { fps = 2, from = 0, to = null } = {}) {
  if (!fs.existsSync(file)) throw new Error(`録画が見つかりません: ${file}`);
  const args = ['-v', 'error', '-nostdin'];
  if (from > 0) args.push('-ss', from.toFixed(3));
  args.push('-i', file);
  if (to != null) args.push('-t', Math.max(0.1, to - from).toFixed(3));
  args.push('-an', '-sn', '-vf', `fps=${fps},scale=${W}:${H}:flags=area`, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-');
  const p = spawn(findFfmpeg(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; p.stderr.on('data', d => { err += d; if (err.length > 8000) err = err.slice(-8000); });
  const exited = new Promise(res => { p.on('close', code => res(code)); p.on('error', e => res(e)); });
  const size = W * H * 4; let buf = Buffer.alloc(0), i = 0;
  try {
    for await (const chunk of p.stdout) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= size) {
        const data = new Uint8ClampedArray(buf.buffer.slice(buf.byteOffset, buf.byteOffset + size));
        buf = buf.subarray(size);
        yield { t: Math.round((from + i / fps) * 100) / 100, fr: { w: W, h: H, data } }; i++;
      }
    }
  } finally { try { p.kill(); } catch { /* 終わっている */ } }
  const code = await exited;
  if (code instanceof Error) throw new Error(code.code === 'ENOENT' ? 'ffmpeg が見つかりません（INKGRAPH_FFMPEG に ffmpeg.exe のパスを設定するか、InkGraph を一度起動してください）' : `ffmpeg エラー: ${code.message}`);
  if (i === 0) throw new Error(`コマを取り出せませんでした${err ? ': ' + err.trim().split('\n').pop() : ''}`);
}

/** 1 コマを JPEG で書き出す（box は 1280x720 での [x0,y0,x1,y1]。width はできる画像の幅） */
export function grabJpeg(file, pos, out, { box = null, width = 640 } = {}) {
  const vf = box ? `crop=iw*${box[2] - box[0]}/${W}:ih*${box[3] - box[1]}/${H}:iw*${box[0]}/${W}:ih*${box[1]}/${H},scale=${width}:-2` : `scale=${width}:-2`;
  const args = ['-v', 'error', '-nostdin', '-y', '-ss', Math.max(0, pos).toFixed(3), '-i', file, '-frames:v', '1', '-vf', vf, '-q:v', '4', out];
  return new Promise(res => { const p = spawn(findFfmpeg(), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); let err = '';
    p.stderr.on('data', d => { err += d; }); p.on('error', e => res({ ok: false, reason: e.message })); p.on('close', c => res(c === 0 && fs.existsSync(out) ? { ok: true } : { ok: false, reason: err.trim().split('\n').pop() || `ffmpeg 終了コード ${c}` })); });
}

/** InkGraph の画面読みの部品（座標・テンプレート・数字の見本）。判断のまとめ方はこのスキル側で別に持つ */
export async function loadCore() {
  const core = n => import(pathToFileURL(path.join(REPO, 'web', 'src', 'core', n)).href);
  const [assets, C, R, T, AC, HC, I] = await Promise.all(['assets.js', 'cues.js', 'result.js', 'tower.js', 'area_count.js', 'hoko_count.js', 'img.js'].map(core));
  const json = path.join(REPO, 'web', 'public', 'assets', 'inkgraph_assets.json');
  if (!fs.existsSync(json)) throw new Error(`InkGraph の見本ファイルがありません: ${json}`);
  const A = assets.prepAssets(JSON.parse(fs.readFileSync(json, 'utf8')));
  return { A, C, R, T, AC, HC, I };
}

/** 作業フォルダ: 書き出し先の coach/<名前>（--out で変えられる） */
export function workDir(name, out = null) {
  const d = out || path.join(exportDir(), 'coach', String(name).replace(/[^0-9A-Za-z_\-.]/g, '_').slice(0, 80));
  fs.mkdirSync(d, { recursive: true }); return d;
}

export const r1 = v => Math.round(v * 10) / 10;
/** 秒 → m:ss */
export const mmss = s => { const v = Math.max(0, Math.round(s)); return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`; };

/** --key value / --flag の簡単な引数読み */
export function args(argv = process.argv.slice(2)) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2), v = argv[i + 1]; if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i++; } } else o._.push(a); }
  return o;
}
