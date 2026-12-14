// D142: 保存済みの試合の録画を sendou.ink の Scanner で読み、ai-export/scanner/<試合ID>.json（読みの添え書き）を作る。
// MCP サーバーは、添え書きがある試合では、読み取りに当たる項目（ルール・ステージ・デス・キル・スペシャル・カウント・持っているチームなど）を Scanner の読みに差し替えて返す。
// 使い方（リポジトリの desktop で）:
//   node scanner/scan.mjs --sendou <sendou.ink のフォルダ> [--recent N | --id 試合ID ...] [--force] [--fps 8] [--dry]
//   --recent N … 新しい順に N 試合（省くと 1）。--force … 添え書きがあっても読み直す。--dry … 読む予定の試合を並べるだけ
// 書き出し先は INKGRAPH_AI_EXPORT_DIR か %APPDATA%/InkGraph/ai-export（MCP サーバーと同じ）。録画と sendou.ink の中身はどこにも送らない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanVideo, checkSendou } from './run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const exportDir = () => process.env.INKGRAPH_AI_EXPORT_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkGraph', 'ai-export');
const safeId = id => String(id).replace(/[^0-9A-Za-z]/g, '_'); // fix_pack.js と同じ
export const sidecarPath = (dir, id) => path.join(dir, 'scanner', `${safeId(id)}.json`);

async function loadReading() {
  for (const p of [path.join(HERE, '..', 'mcp', 'scanner_reading.js'), path.join(HERE, '..', '..', 'web', 'src', 'scanner_reading.js')]) if (fs.existsSync(p)) return import(pathToFileURL(p).href);
  throw new Error('scanner_reading.js が見つかりません');
}
function ffmpegDir() {
  const cand = [process.env.INKGRAPH_FFMPEG];
  try { cand.push(JSON.parse(fs.readFileSync(path.join(exportDir(), 'config.json'), 'utf8')).ffmpeg); } catch { /* 無ければ次 */ }
  try { cand.push(createRequire(path.join(HERE, '..', 'package.json'))('ffmpeg-static')); } catch { /* 開発用の依存が無い */ }
  for (const c of cand) if (c && fs.existsSync(c)) return path.dirname(c);
  return null; // PATH の ffmpeg に任せる
}

function parseArgs(argv) {
  const o = { ids: [], recent: null, force: false, dry: false, fps: null, sendou: process.env.INKGRAPH_SENDOU_DIR || null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--sendou') o.sendou = argv[++i];
    else if (a === '--id') o.ids.push(argv[++i]);
    else if (a === '--recent') o.recent = +argv[++i];
    else if (a === '--fps') o.fps = +argv[++i];
    else if (a === '--force') o.force = true;
    else if (a === '--dry') o.dry = true;
    else throw new Error(`知らない引数: ${a}`);
  }
  return o;
}

/** 1 試合ぶん: 録画を読み、バトルに重なる試合を選び、読みに直して添え書きを書く */
export async function scanRecord(rec, { sendou, fps, dir, R, onProgress }) {
  const v = rec.video || {};
  if (!v.path) return { ok: false, reason: '録画がありません' };
  const res = await scanVideo(v.path, { sendou, fps, ffmpegDir: ffmpegDir(), workDir: path.join(dir, 'scanner', 'work'), onProgress });
  if (!res.ok) return res;
  const pick = R.pickMatch(res.matches, { battle_start_pos: v.battle_start_pos, battle_sec: rec.battle_sec });
  if (!pick) return { ok: false, reason: `録画から試合を組み立てられませんでした（読めた試合 ${res.matches.length} 件、バトルの区間に重なるものなし）` };
  const reading = R.readingOf(pick.match, { battle_start_pos: v.battle_start_pos, battle_sec: rec.battle_sec, deathEvents: res.deaths });
  const side = { id: rec.id, scanned_at: new Date().toISOString(), sendou_commit: res.commit || null, bridge: res.bridge ?? null, event_version: res.event_version ?? null, video: { path: v.path, bytes: v.bytes || null }, reading, raw: { unbacked: !!pick.unbacked, match: pick.match, other_matches: res.matches.length - 1 } };
  const file = sidecarPath(dir, rec.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(side)); fs.renameSync(tmp, file);
  for (const f of [res.tape, res.csv]) { try { fs.rmSync(f, { force: true }); } catch { /* 残っても害はない */ } }
  return { ok: true, file, reading };
}

async function main() {
  const o = parseArgs(process.argv.slice(2)), dir = exportDir();
  const R = await loadReading();
  const recs = JSON.parse(fs.readFileSync(path.join(dir, 'records.json'), 'utf8'));
  let targets = recs.filter(r => r && r.id && r.video && r.video.path);
  if (o.ids.length) targets = targets.filter(r => o.ids.includes(r.id));
  else targets = targets.sort((a, b) => (Date.parse(b.created || '') || 0) - (Date.parse(a.created || '') || 0)).slice(0, o.recent || 1);
  if (!o.force) targets = targets.filter(r => !fs.existsSync(sidecarPath(dir, r.id)));
  if (!targets.length) { console.log('読む試合がありません（録画のある試合が無いか、もう読んであります。読み直すなら --force）'); return; }
  if (o.dry) { for (const r of targets) console.log(`${r.id}  ${r.created || ''}  ${r.rule || ''} ${r.stage || ''}  ${r.video.path}`); return; }
  const chk = checkSendou(o.sendou); if (!chk.ok) throw new Error(chk.reason);
  let ok = 0;
  for (const [i, r] of targets.entries()) {
    console.log(`[${i + 1}/${targets.length}] ${r.id} ${r.rule || ''} ${r.stage || ''}`);
    const t0 = Date.now();
    const res = await scanRecord(r, { sendou: o.sendou, fps: o.fps, dir, R, onProgress: l => process.stderr.write(`  ${l}\r`) });
    if (!res.ok) { console.log(`  読めませんでした: ${res.reason}`); continue; }
    ok++;
    const d = R.compareWithRecord(r, res.reading);
    console.log(`  ${Math.round((Date.now() - t0) / 1000)} 秒。InkGraph との違い: ${d && Object.keys(d).length ? JSON.stringify(d) : 'なし'}`);
  }
  console.log(`${ok}/${targets.length} 試合を読みました。書き出し先: ${path.join(dir, 'scanner')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exit(1); });
