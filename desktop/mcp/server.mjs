// InkGraph AI 連携: MCP サーバー（stdio・依存ゼロ）。アプリが書き出した records.json を読み、Claude / Gemini CLI などに試合の要約を渡す。読み取り専用（D147: 移動の記録 ai-export/track/ と地図の置き場 ai-export/maps/ にだけ書く）。
// b22: 録画のあるこの PC 上では、録画のパス・指定した秒のコマ（画像）・検出の根拠・人の訂正（訂正前/後）も返す。コマは同梱の ffmpeg で 1 枚ずつ取り出す（動画全体は渡さない）。
// stdout には JSON-RPC だけを書く（ログは stderr）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decodePNG, encodePNG, renderGrid, analyzeMap, MAP_META_VERSION } from './png_grid.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'inkgraph-ai', version: '0.4.0' };

const exportDir = () => process.env.INKGRAPH_AI_EXPORT_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkGraph', 'ai-export');
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

let aggregatePromise = null;
function loadAggregate() {
  if (!aggregatePromise) {
    aggregatePromise = (async () => {
      for (const p of [path.join(HERE, 'ai_summary.js'), path.join(HERE, '..', '..', 'web', 'src', 'ai_summary.js')]) {
        if (fs.existsSync(p)) return (await import(pathToFileURL(p).href)).aggregate;
      }
      throw new Error('ai_summary.js が見つかりません');
    })();
  }
  return aggregatePromise;
}

class NoData extends Error {}
function readJson(name) {
  const file = path.join(exportDir(), name);
  if (!fs.existsSync(file)) throw new NoData(`InkGraph のデスクトップ版で試合を保存すると書き出されます。書き出し先: ${exportDir()}`);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${name} を読めませんでした: ${e.message}`); }
}
// D116: 正解データ（修正済みの試合だけ。アプリが ai-export/truth/ に 1 試合 1 ファイルで書く）
const TRUTH_FILE_RE = /^[0-9A-Za-z_]{1,120}\.json$/;
function loadTruthIndex() {
  const file = path.join(exportDir(), 'truth', 'index.json');
  if (!fs.existsSync(file)) throw new NoData(`正解データがまだありません。InkGraph のデスクトップ版で、要修正の試合を「修正済み」にすると書き出されます（未確認の検出が残っている試合は入りません）。書き出し先: ${path.join(exportDir(), 'truth')}`);
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (!j || !Array.isArray(j.matches)) throw new Error('matches がありません'); return j; } catch (e) { throw new Error(`truth/index.json を読めませんでした: ${e.message}`); }
}
function loadTruth(id) {
  const row = loadTruthIndex().matches.find(x => x.id === id);
  if (!row) throw new NoData(`id ${id} の正解データがありません。list_truth で確認してください（修正済みで、未確認の検出が 0 の試合だけが入ります）`);
  if (!TRUTH_FILE_RE.test(String(row.file || ''))) throw new Error('truth/index.json のファイル名が不正です');
  const file = path.join(exportDir(), 'truth', row.file);
  try { return { file, t: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (e) { throw new Error(`${row.file} を読めませんでした: ${e.message}`); }
}
const loadRawRecords = () => { const r = readJson('records.json'); if (!Array.isArray(r)) throw new Error('records.json の形が違います（配列ではありません）'); return r; };
// ---- D142/D143: sendou.ink の Scanner の読み ----
// D143: 試合中に読んだ試合は records.json の scanner_reading にある。それを優先する。
// desktop/scanner/scan.mjs が ai-export/scanner/<試合ID>.json（読みの添え書き）を書いた試合は、読み取りに当たる項目を Scanner の読みに差し替える。
// INKGRAPH_READING=inkgraph で差し替えをやめる（get_analysis は reading:"inkgraph" でも元の読みを返す）。
let scannerMod = null, scannerPromise = null;
function loadScannerReading() { // 同時に来た呼び出しも、読み込みが終わるのを待つ
  if (!scannerPromise) {
    scannerPromise = (async () => {
      for (const p of [path.join(HERE, 'scanner_reading.js'), path.join(HERE, '..', '..', 'web', 'src', 'scanner_reading.js')]) {
        if (fs.existsSync(p)) { try { scannerMod = await import(pathToFileURL(p).href); } catch (e) { log('scanner_reading.js を読めません:', e.message); } break; }
      }
      return scannerMod;
    })();
  }
  return scannerPromise;
}
// ---- D147: 移動の記録（track.js はアプリと同じもの）----
let trackPromise = null;
function loadTrackMod() {
  if (!trackPromise) {
    trackPromise = (async () => {
      for (const p of [path.join(HERE, 'track.js'), path.join(HERE, '..', '..', 'web', 'src', 'track.js')]) {
        if (fs.existsSync(p)) return import(pathToFileURL(p).href);
      }
      throw new Error('track.js が見つかりません');
    })();
  }
  return trackPromise;
}
// 通れる床（walk.js もアプリと同じもの）
let walkPromise = null;
function loadWalkMod() {
  if (!walkPromise) walkPromise = (async () => { for (const p of [path.join(HERE, 'walk.js'), path.join(HERE, '..', '..', 'web', 'src', 'walk.js')]) if (fs.existsSync(p)) return import(pathToFileURL(p).href); throw new Error('walk.js が見つかりません'); })();
  return walkPromise;
}
let learnPromise = null;
function loadLearnMod() {
  if (!learnPromise) learnPromise = (async () => { for (const p of [path.join(HERE, 'learn.js'), path.join(HERE, '..', '..', 'web', 'src', 'learn.js')]) if (fs.existsSync(p)) return import(pathToFileURL(p).href); throw new Error('learn.js が見つかりません'); })();
  return learnPromise;
}
const SIDE_FILE_RE = /^[0-9A-Za-z_]{1,120}\.json$/;
const safeId = id => String(id).replace(/[^0-9A-Za-z]/g, '_'); // fix_pack.js と同じ
function loadSidecar(id) {
  const name = `${safeId(id)}.json`; if (!SIDE_FILE_RE.test(name)) return null;
  const file = path.join(exportDir(), 'scanner', name);
  if (!fs.existsSync(file)) return null;
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && j.id === id && j.reading ? j : null; } catch { return null; }
}
const scannerOff = () => process.env.INKGRAPH_READING === 'inkgraph';
/** records.json の試合。Scanner の読みがある試合は差し替える（raw=true なら InkGraph の読みのまま） */
function loadRecords(raw = false) {
  const recs = loadRawRecords();
  if (raw || scannerOff() || !scannerMod) return recs.map(r => { if (!r || r.scanner_reading === undefined) return r; const { scanner_reading, ...rest } = r; return rest; });
  return recs.map(r => {
    if (!r || !r.id) return r;
    const { scanner_reading: live, ...rest } = r;
    // D143: 試合中に読んだもの（record.scanner_reading）を先に使い、無ければ録画を読み直した添え書き（ai-export/scanner/<id>.json）
    const side = live && live.reading ? { id: r.id, reading: live.reading, scanned_at: live.at || null, read_by: live.read_by || 'live', sendou_commit: live.sendou_commit || null } : loadSidecar(r.id);
    return side ? scannerMod.overlayRecord(rest, side) : rest;
  });
}

const ms = r => { const t = Date.parse(r.created || ''); return Number.isFinite(t) ? t : 0; };
const text = s => ({ content: [{ type: 'text', text: s }] });
const fail = s => ({ isError: true, content: [{ type: 'text', text: s }] });
const pretty = o => JSON.stringify(o, null, 1);

// ---- b22: 録画・コマ ----
const MAX_FRAMES = 8, FRAME_BYTES = 350 * 1024, FRAME_TIMEOUT_MS = 20000;
const readConfig = () => { try { return JSON.parse(fs.readFileSync(path.join(exportDir(), 'config.json'), 'utf8')); } catch { return {}; } };
/** ffmpeg の場所: 環境変数 → アプリが書いた config.json → 開発時の node_modules → インストール版の同梱 → PATH 上の ffmpeg */
function findFfmpeg() {
  const cand = [process.env.INKGRAPH_FFMPEG, readConfig().ffmpeg];
  try { cand.push(createRequire(path.join(HERE, '..', 'package.json'))('ffmpeg-static')); } catch { /* 開発用の依存が無い */ }
  const la = process.env.LOCALAPPDATA; if (la) cand.push(path.join(la, 'Programs', 'InkGraph', 'resources', 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'));
  for (const c of cand) if (c && fs.existsSync(c)) return c;
  return 'ffmpeg';
}
function runFfmpeg(args, timeoutMs = FRAME_TIMEOUT_MS) {
  return new Promise(resolve => {
    let p, t; const out = []; let err = '', done = false;
    const fin = v => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    try { p = spawn(findFfmpeg(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ ok: false, reason: `ffmpeg を起動できません: ${e.message}` }); }
    t = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } fin({ ok: false, reason: 'ffmpeg が時間内に終わりませんでした' }); }, timeoutMs);
    p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => { err += d; });
    p.on('error', e => fin({ ok: false, reason: e.code === 'ENOENT' ? 'ffmpeg が見つかりません（INKGRAPH_FFMPEG に ffmpeg.exe のパスを設定するか、InkGraph を一度起動して書き出しを更新してください）' : `ffmpeg エラー: ${e.message}` }));
    p.on('close', code => { const buf = Buffer.concat(out); fin(code === 0 && buf.length ? { ok: true, buf } : { ok: false, reason: `コマを取り出せませんでした（位置が録画の長さを超えている／壊れた録画の可能性）${err ? ': ' + err.trim().split('\n').pop() : ''}` }); });
  });
}
/** 1 コマ（JPEG）。容量の上限を超えたら、画質→幅の順に下げて撮り直す */
async function grabFrame(file, pos, width) {
  let w = width, q = 4, last = null;
  for (let i = 0; i < 4; i++) {
    const r = await runFfmpeg(['-v', 'error', '-ss', Math.max(0, pos).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale='min(${w},iw)':-2`, '-q:v', String(q), '-f', 'image2pipe', '-vcodec', 'mjpeg', '-']);
    if (!r.ok) return r;
    last = r;
    if (r.buf.length <= FRAME_BYTES) return r;
    if (i % 2 === 0) q += 6; else w = Math.round(w * 0.75);
  }
  return last;
}
const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
function needRecord(id, raw = false) {
  const r = loadRecords(raw).find(x => x.id === id);
  if (!r) throw new NoData(`id ${id} の試合が見つかりません。list_matches で確認してください`);
  return r;
}
/** 録画を開ける状態か。ダメなら、理由を日本語で返す */
function videoState(r) {
  const v = r.video;
  if (!v || !v.path) return { ok: false, reason: 'この試合は録画と結びついていません（録画オフで保存した試合、または録画機能の前の書き出しです）。InkGraph を起動すると書き出しが更新されます。' };
  let st = null; try { st = fs.statSync(v.path); } catch { /* 無い */ }
  if (!st || !st.isFile()) return { ok: false, v, reason: `録画ファイルが見つかりません: ${v.path}\nこの MCP は録画のある PC 上でだけコマを取り出せます。別の PC・移動/削除した録画では使えません。` };
  return { ok: true, v, size: st.size };
}
const inRange = (t, from, to) => t >= from && t <= to;

const REF_FILES = { stages: 'stages.md', weapons: 'weapons.md', spec: 'splatoon3-spec.md', turning_points: 'turning-points.md', auto_rules: 'auto-rules.md', index: 'README.md' };
function readKnowledge(file) {
  for (const dir of [path.join(HERE, 'knowledge'), path.join(HERE, '..', '..', 'docs', 'knowledge')]) {
    try { return fs.readFileSync(path.join(dir, file), 'utf8'); } catch { /* 次の場所 */ }
  }
  return null;
}
// name を含む表の行だけを、その節の見出しと表の頭（見出し行と区切り行）をつけて返す。
// 辞書（knowledge/weapons/・knowledge/stages/）のファイル一覧。最初に見つかった knowledge フォルダから読む。
function listKnowledge(sub) {
  for (const dir of [path.join(HERE, 'knowledge', sub), path.join(HERE, '..', '..', 'docs', 'knowledge', sub)]) {
    try { return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().map(f => ({ file: `${sub}/${f}`, md: fs.readFileSync(path.join(dir, f), 'utf8') })); } catch { /* 次の場所 */ }
  }
  return null;
}
const normName = s => String(s).normalize('NFKC').replace(/\s+/g, '');
const firstLine = md => (md.split(/\r?\n/).find(l => l.startsWith('# ')) || '').slice(2).trim();
// 返す行が参照している出典 [n] だけを、そのファイルの「## 出典」から抜き出す
function pickSources(md, rowsText) {
  const refs = new Set([...rowsText.matchAll(/\[(\d+)\]/g)].map(m => m[1]));
  const i = md.indexOf('\n## 出典');
  if (i < 0 || !refs.size) return '';
  return md.slice(i).split(/\r?\n/).filter(l => { const m = l.match(/^- \[(\d+)\]/); return m && refs.has(m[1]); }).join('\n');
}
function weaponDict(q) {
  const files = listKnowledge('weapons');
  if (!files) return fail('ブキ辞書（knowledge/weapons/）が見つかりません');
  if (!q) return text('ブキ辞書（系統ごとに 1 ファイル。name にブキ名か系統名を渡すと、その分だけ返す）:\n' + files.map(f => `- ${f.file}: ${firstLine(f.md)}`).join('\n'));
  const cls = files.find(f => normName(firstLine(f.md)).startsWith(normName(q + '（')));
  if (cls) return text(cls.md);
  const parts = [];
  for (const f of files) {
    const rows = pickRows(f.md, q);
    if (rows) parts.push(`## ${f.file}\n${rows}\n\n出典:\n${pickSources(f.md, rows)}`);
  }
  return parts.length ? text(`ブキ辞書のうち「${q}」を含む行:\n\n${parts.join('\n\n')}`) : text(`ブキ辞書に「${q}」を含む行はありません。表記は topic weapons の一覧に合わせてください（資料はスプラトゥーン3だけ）。`);
}
function stageDict(q) {
  const files = listKnowledge('stages');
  if (!files) return fail('ステージ辞書（knowledge/stages/）が見つかりません');
  if (!q) return text('ステージ辞書（1 ステージ 1 ファイル。name にステージ名を渡すと、そのファイルだけ返す）:\n' + files.map(f => `- ${f.file}: ${firstLine(f.md)}`).join('\n'));
  const hit = files.filter(f => normName(firstLine(f.md)).includes(normName(q)));
  if (hit.length === 1) return text(hit[0].md);
  if (hit.length > 1) return text(`「${q}」に当たるステージが複数あります。正確な名前で引いてください:\n` + hit.map(f => `- ${firstLine(f.md)}`).join('\n'));
  return text(`ステージ辞書に「${q}」はありません。表記は topic stages の一覧に合わせてください（資料はスプラトゥーン3だけ）。`);
}

function pickRows(md, name) {
  const out = []; let heading = '', head = null, lastHeadShown = null;
  const lines = md.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^#{1,4} /.test(l)) { heading = l; head = null; continue; }
    if (l.startsWith('|')) {
      if (!head && lines[i + 1] && /^\|\s*:?-{2,}/.test(lines[i + 1])) { head = [l, lines[i + 1]]; i++; continue; }
      if (head && l.includes(name)) {
        const key = heading + '\n' + head[0];
        if (lastHeadShown !== key) { out.push('', heading, head[0], head[1]); lastHeadShown = key; }
        out.push(l);
      }
      continue;
    }
    head = null;
  }
  return out.join('\n').trim();
}

// ---- D147: ステージ地図と移動の記録 ----
const TRACE_TIMEOUT_MS = 120000, MAX_SHEETS = 8;
const mapsDir = () => path.join(exportDir(), 'maps');
const trackDir = () => path.join(exportDir(), 'track');
const writeAtomic = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); };
/** 試合（id）か、ステージ名とルール名から、地図の鍵を決める */
async function mapTarget(args) {
  const T = await loadTrackMod();
  let stage = args.stage || null, rule = args.rule || null;
  if (args.id) { const r = needRecord(args.id); stage = stage || r.stage; rule = rule || r.rule; }
  if (!stage || !rule) throw new NoData('ステージとルールが分かりません。id を渡すか、stage と rule を渡してください');
  const key = T.stageKey(stage, rule);
  if (!key) throw new NoData(`「${stage}」「${rule}」の地図が見つかりません（表記は get_reference の stages に合わせてください。資料はスプラトゥーン3だけ）`);
  return { T, stage, rule, key };
}
/** 同梱のステージ地図（assets/stage-maps。インストール版は resources/mcp/stage-maps）。INKGRAPH_STAGE_MAPS_DIR で差し替えられる（試験用） */
function stageMapsDir() {
  const cand = [process.env.INKGRAPH_STAGE_MAPS_DIR, path.join(HERE, 'stage-maps'), path.join(HERE, '..', '..', 'assets', 'stage-maps')];
  for (const c of cand) if (c && fs.existsSync(path.join(c, 'meta.json'))) return c;
  return null;
}
let bundledMeta;
const bundledMetaOf = key => { if (bundledMeta === undefined) { try { bundledMeta = JSON.parse(fs.readFileSync(path.join(stageMapsDir(), 'meta.json'), 'utf8')); } catch { bundledMeta = null; } } return bundledMeta && bundledMeta.v === MAP_META_VERSION && bundledMeta.maps ? bundledMeta.maps[key] || null : null; };
// ---- D147: 通れる床の地図。同梱の walk.json（地図から作った升）＋同梱の links.json（みんなで使う通り道）＋手元の直し（ai-export/walk/<鍵>.json） ----
const walkFixDir = () => path.join(exportDir(), 'walk');
const walkFixFile = key => path.join(walkFixDir(), `${key}.json`);
let bundledWalk;
function bundledWalkOf(key) {
  if (bundledWalk === undefined) { try { const d = stageMapsDir(); bundledWalk = { walk: JSON.parse(fs.readFileSync(path.join(d, 'walk.json'), 'utf8')), links: (() => { try { return JSON.parse(fs.readFileSync(path.join(d, 'links.json'), 'utf8')); } catch { return { links: {} }; } })() }; } catch { bundledWalk = null; } }
  if (!bundledWalk || !bundledWalk.walk.maps || !bundledWalk.walk.maps[key]) return null;
  return { rle: bundledWalk.walk.maps[key], links: (bundledWalk.links.links && bundledWalk.links.links[key]) || [] };
}
const readWalkFixes = key => { try { const j = JSON.parse(fs.readFileSync(walkFixFile(key), 'utf8')); return Array.isArray(j.fixes) ? j.fixes : []; } catch { return []; } };
const writeWalkFixes = (key, fixes) => { fs.mkdirSync(walkFixDir(), { recursive: true }); writeAtomic(walkFixFile(key), JSON.stringify({ key, note: 'Claude や人が分析しながら書き足した、通れる床の直し（web/src/walk.js の buildWalk）。取り消しは status: removed', fixes }, null, 1)); };
async function walkFor(key) { const b = bundledWalkOf(key); if (!b) return null; const W = await loadWalkMod(); return W.buildWalk(b.rle, b.links, readWalkFixes(key)); }
/** その地図の記録すべて（学ぶ元）。デスの時刻は records から足す */
function tracksForKey(key) {
  let files = []; try { files = fs.readdirSync(trackDir()).filter(f => f.endsWith('.json')); } catch { return []; }
  const recs = new Map(); try { for (const r of loadRecords()) recs.set(safeId(r.id), r); } catch { /* 記録がまだ無い */ }
  const out = [];
  for (const f of files) { try { const tr = JSON.parse(fs.readFileSync(path.join(trackDir(), f), 'utf8')); if (tr.stage_key !== key) continue; const r = recs.get(f.replace(/\.json$/, '')); out.push({ ...tr, deaths: (r && r.deaths) || [] }); } catch { /* 壊れた記録は飛ばす */ } }
  return out;
}
/** 学んだこと（learn.js）。取り消した学びは ai-export/walk/<鍵>.json に suppress で残っている */
async function learnedFor(key) {
  const base = await walkFor(key); if (!base) return null;
  const L = await loadLearnMod(), sup = new Set(readWalkFixes(key).filter(f => f.kind === 'suppress' || (String(f.id).startsWith('L-') && f.status === 'removed')).map(f => f.id));
  return L.learnFromTracks(tracksForKey(key), base, sup);
}
/** 書き足しと学びを重ねた、使う地図 */
async function walkWithLearned(key) {
  const b = bundledWalkOf(key); if (!b) return { walk: null, learned: null };
  const W = await loadWalkMod(), learned = await learnedFor(key);
  return { walk: W.buildWalk(b.rle, b.links, [...readWalkFixes(key), ...(learned ? learned.fixes : [])]), learned };
}
// ---- 景色の見本（確かな点のコマを 64x36 の白黒にしてためる。ai-export/samples/<鍵>.json） ----
const sampleFile = key => path.join(exportDir(), 'samples', `${key}.json`);
const readSamples = key => { try { return JSON.parse(fs.readFileSync(sampleFile(key), 'utf8')).samples || []; } catch { return []; } };
const MAX_SAMPLES = 3000, SAMPLE_BYTES = 64 * 36;
async function grayAt(file, pos) { const r = await runFfmpeg(['-v', 'error', '-ss', Math.max(0, pos).toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', '-']); return r.ok && r.buf.length >= SAMPLE_BYTES ? r.buf.subarray(0, SAMPLE_BYTES) : null; }
/** その地図の記録の確かな点のうち、まだ見本に無いものを足す（1 回で最大 limit 枚） */
async function syncSamples(key, limit = 40) {
  const L = await loadLearnMod(), samples = readSamples(key), have = new Set(samples.map(s => `${s.match}@${s.t}`)); let added = 0;
  const recs = new Map(); try { for (const r of loadRecords()) recs.set(String(r.id), r); } catch { return { added, total: samples.length }; }
  for (const tr of tracksForKey(key)) {
    const r = recs.get(String(tr.id)); if (!r) continue; const st = videoState(r), off = st.ok ? num(st.v.battle_start_pos) : NaN; if (!st.ok || !Number.isFinite(off)) continue;
    for (const p of tr.points) {
      if (added >= limit) break; if (!L.FIRM_POINT(p) || have.has(`${tr.id}@${p.t}`)) continue;
      const g = await grayAt(st.v.path, off + p.t); if (!g) continue;
      samples.push({ match: String(tr.id), t: p.t, x: p.x, y: p.y, src: p.src, v: Buffer.from(g).toString('base64'), added: new Date().toISOString() }); have.add(`${tr.id}@${p.t}`); added++;
    }
  }
  if (added) { const keep = samples.slice(-MAX_SAMPLES); fs.mkdirSync(path.dirname(sampleFile(key)), { recursive: true }); writeAtomic(sampleFile(key), JSON.stringify({ key, note: '確かな点（人が直した・地図で見た・リスポーンなど）のコマを 64x36 の白黒にした見本。get_trace_frames の手がかりに使う', samples: keep })); }
  return { added, total: Math.min(samples.length, MAX_SAMPLES) };
}

/** 地図画像（MINI）を手元に置く。アプリに同梱した WebP を、同梱の ffmpeg で PNG にして ai-export/maps/ に置く（この MCP は node だけで動き、WebP を読めないため。ネットには取りに行かない）。
 *  升目とリスポーン地点は、同梱の meta.json（元の PNG から求めたもの）を使う。手元にだけある画像は、ここで一度だけ求めて残す */
async function ensureMap(key, T) {
  if (!T.MAP_KEY_RE.test(key)) throw new Error('地図の鍵が不正です');
  const png = path.join(mapsDir(), `${key}-MINI.png`), meta = path.join(mapsDir(), `${key}.json`);
  if (!fs.existsSync(png)) {
    const dir = stageMapsDir(), webp = dir && path.join(dir, `${key}-MINI.webp`);
    if (!webp || !fs.existsSync(webp)) throw new Error(`同梱の地図画像が見つかりません（${key}）。InkGraph を入れ直すか、新しい版に更新してください`);
    const r = await runFfmpeg(['-v', 'error', '-i', webp, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-vcodec', 'png', '-']);
    if (!r.ok) throw new Error(`地図画像を PNG にできませんでした: ${r.reason}`);
    decodePNG(r.buf); // 壊れた画像は置かない
    writeAtomic(png, r.buf);
    const bm = bundledMetaOf(key);
    if (bm) writeAtomic(meta, JSON.stringify({ v: MAP_META_VERSION, key, ...bm, from: 'bundled', made: new Date().toISOString() }, null, 1));
  }
  let m = null; try { m = JSON.parse(fs.readFileSync(meta, 'utf8')); } catch { /* まだ無い */ }
  const img = decodePNG(fs.readFileSync(png));
  if (!m || !m.grid || m.v !== MAP_META_VERSION) { // v が古い升目は作り直す（v2: リスポーン地点が入るように升目を広げる）
    const { bounds, grid, spawns } = analyzeMap(img);
    m = { v: MAP_META_VERSION, key, bounds, grid, spawns, made: new Date().toISOString() };
    writeAtomic(meta, JSON.stringify(m, null, 1));
  }
  return { ...m, img, png };
}
/** 升目つきの地図を JPEG で（ffmpeg が無ければ PNG で）返す */
async function gridImage(map) {
  const file = path.join(mapsDir(), `${map.key}-grid-v${MAP_META_VERSION}.png`);
  if (!fs.existsSync(file)) writeAtomic(file, encodePNG(renderGrid(map.img, map.grid, { spawns: map.spawns })));
  const j = await runFfmpeg(['-v', 'error', '-i', file, '-q:v', '3', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-']);
  return j.ok ? { data: j.buf, mime: 'image/jpeg' } : { data: fs.readFileSync(file), mime: 'image/png' };
}
const trackFile = id => path.join(trackDir(), `${safeId(id)}.json`);
function readTrack(id) { try { return JSON.parse(fs.readFileSync(trackFile(id), 'utf8')); } catch { return null; } }
/** 録画の from〜to 秒を interval 秒おきに切り出し、2x2 のまとめ画像にする（JPEG が続けて出てくるので切り分ける） */
async function traceSheets(file, pos, span, interval, width) {
  const r = await runFfmpeg(['-v', 'error', '-ss', Math.max(0, pos).toFixed(3), '-t', span.toFixed(3), '-i', file, '-vf', `fps=1/${interval},scale=${width}:-2,tile=2x2`, '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'], TRACE_TIMEOUT_MS);
  if (!r.ok) return r;
  const out = [], b = r.buf; let start = -1;
  for (let i = 0; i + 2 < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) { if (start >= 0) out.push(b.subarray(start, i)); start = i; }
  if (start >= 0) out.push(b.subarray(start));
  return { ok: true, sheets: out };
}

const NOTE = '注意: enough が false の窓（試合数が少ない）は、助言の根拠にしない。quality（除外した試合・要修正のまま・注意書き）と、各値の lo/hi（95% 信頼区間）を必ず踏まえ、断言せず「傾向」として話すこと。';

const TOOLS = [
  {
    name: 'get_summary',
    description: 'プレイヤー本人のスプラトゥーン3の戦績を、集計済みの要約で返す。戦績・上達・負けパターン・デスの傾向を聞かれたら、最初にこのツールを呼ぶ。窓は「今日の連戦」「直近20試合」「直近30日」の3つを同時に返す（window で1つに絞れる。all は全期間）。勝率とデス/分には信頼区間（lo/hi）が付く。ルールやステージで絞れる（件数が足りないと窓が自動で広がり widened_from に出る）。数値はアプリが計算済みなので、自分で計算し直さない。',
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', enum: ['today', 'last20', 'last30d', 'all'], description: '省略すると today / last20 / last30d の3つを返す' },
        rule: { type: 'string', description: 'ルールで絞る。例: ガチヤグラ、ガチアサリ、ガチエリア、ガチホコバトル' },
        stage: { type: 'string', description: 'ステージ名で絞る。例: チョウザメ造船' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_matches',
    description: '試合の一覧を新しい順に返す（id・日時・ルール・ステージ・勝敗・時間・K+A・デス数・最初のデスの秒・要修正の状態）。get_summary で気になった試合を探すときに使う。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: '件数。既定10、最大50' },
        rule: { type: 'string' }, stage: { type: 'string' },
        result: { type: 'string', enum: ['WIN', 'LOSE'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_match',
    description: '試合1件の詳細（デスとキルの時刻＝バトル開始からの秒、スペシャルの溜め/未使用のままデス/発動の数など）を返す。id は list_matches か get_summary の match_ids から取る。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '試合の id' } }, required: ['id'], additionalProperties: false }
  },
  {
    name: 'get_video',
    description: '試合の録画の情報（この PC 上のパス・存在するか・サイズ・バトル開始の録画内の位置）を返す。コマを見る前に、録画があるか確かめるのに使う。録画が無い・移動した場合は、その理由を返す。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '試合の id' } }, required: ['id'], additionalProperties: false }
  },
  {
    name: 'get_frames',
    description: `録画の指定した秒のコマを画像（JPEG）で返す。times は get_match のデス/キルと同じ「バトル開始からの秒」（base:"video" なら録画の先頭からの秒）。最大 ${MAX_FRAMES} 枚・1 枚 約350KB 以内に縮小。誤検出・見逃しの疑いがある時刻の前後（例: t-2, t, t+2）を見て、検出が合っているか確かめる。録画がこの PC に無いと使えない。`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '試合の id' },
        times: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: MAX_FRAMES, description: '見たい時刻（秒）' },
        base: { type: 'string', enum: ['battle', 'video'], description: '既定 battle＝バトル開始からの秒。video＝録画の先頭からの秒' },
        width: { type: 'integer', minimum: 160, maximum: 1280, description: '画像の幅。既定 640' }
      },
      required: ['id', 'times'], additionalProperties: false
    }
  },
  {
    name: 'get_analysis',
    description: '試合の検出の根拠を返す: ルール/マッチタイプをどう決めたか（ソフトの読み・出どころ・YOLO との食い違い mode_guess/yolo_disagree）、タイマーの位置 hud_layout（トリカラは tricolor）、「のこり」が読めた割合 count_evidence、カウントの推移、デス/キル（from〜to の秒で絞れる）。ルールの誤判定やカウントの読み違いを調べるときに使う。sendou.ink の Scanner で読んだ試合（reading:"scanner"、D142）は、ヤグラ・ホコ・エリアを持っているチームの区間 holder、味方・相手がやられた時刻 lamp_deaths、スペシャルを溜めていた区間、8 人のブキ・K/D・ギアパワー（abilities、sendou.ink の略号）、デスごとの倒した相手、倒した相手の名前 kill_log、8 人のスペシャルが溜まっていた区間 lamp_specials、ペナルティ penalty_series、最終カウント final_score（ノックアウトは 100 対 0 になり、負けた側の進みは count_series を見る）も返す。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, from: { type: 'number', description: 'バトル開始からの秒（始め）' }, to: { type: 'number', description: 'バトル開始からの秒（終わり）' }, reading: { type: 'string', enum: ['scanner', 'inkgraph'], description: 'どちらの読みを返すか。省くと、Scanner で読んだ試合は Scanner の読み（D142）' } }, required: ['id'], additionalProperties: false }
  },
  {
    name: 'get_corrections',
    description: '人が訂正した試合の「ソフトの読み（訂正前）→ 人の値（訂正後）」を返す（ルール・マッチタイプ・ステージ・勝敗・K+A・デス・カウント）と、誤検出（✗）・見逃し（追加）の時刻。検出を直す材料。id を省くと、訂正のある試合・要修正の試合を新しい順に返す。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '省略すると訂正のある試合の一覧' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: '既定 20' } }, additionalProperties: false }
  },
  {
    name: 'get_reference',
    description: 'スプラトゥーン3の資料（docs/knowledge の md）を返す。ステージ名・ブキ名・ステージ別の数値（ヤグラのカンモン、エリアの数など）・ブキのサブ/スペシャル・ルール仕様・流れが変わる観点は、記憶で書かずに必ずここから引く。name を渡すと、その名前を含む表の行だけ（見出しと表の頭つき）を返すのでトークンが少なくて済む。ブキの射程・塗り・役割・立ち回りは weapon_dict、ステージの地形・ルールごとの考え方・よく使う場所は stage_dict で、試合に出たブキ・ステージの分だけ name で引く。対象はスプラトゥーン3だけ。',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', enum: ['stages', 'weapons', 'weapon_dict', 'stage_dict', 'spec', 'turning_points', 'auto_rules', 'index'], description: 'stages＝全ステージ×ルール、weapons＝全メインブキとサブ/スペシャル、weapon_dict＝ブキ辞書（name にブキ名か系統名。省くと系統の一覧）、stage_dict＝ステージ辞書（name にステージ名。省くと一覧）、spec＝基本仕様・ルール、turning_points＝流れが変わる観点、auto_rules＝自動判定の決まり、index＝資料の目次' },
        name: { type: 'string', description: 'ステージ名・ブキ名など。含む行だけを返す（例: チョウザメ造船、スプラシューター）。stage_dict ではそのステージのファイル全体' }
      },
      required: ['topic'], additionalProperties: false
    }
  },
  {
    name: 'get_stage_map',
    description: 'D147 移動の記録用: ステージ地図（ゲーム内で X ボタンを押すと出る地図と同じ見え方）に升目（列 A〜、行 1〜）を引いた画像を返す。コマを見て自分のいる升目を答える型紙。黄色と青紫の輪がリスポーン地点（どちらが自チームかは試合の最初のコマで確かめる）。画像は sendou.ink の planner-maps から作ってアプリに同梱したもの（ネットには取りに行かない）。id を渡すとその試合のステージ・ルールの地図。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '試合の id' }, stage: { type: 'string', description: 'id の代わりにステージ名' }, rule: { type: 'string', description: 'id の代わりにルール名' } }, additionalProperties: false }
  },
  {
    name: 'get_trace_frames',
    description: `D147 移動の記録用: 録画の from〜to 秒（バトル開始からの秒）を interval 秒おきに切り出し、4 コマを 2x2 に並べたまとめ画像で返す（左上→右上→左下→右下の順、各画像の前に秒を書く）。1 回に最大 ${MAX_SHEETS} 枚＝${MAX_SHEETS * 4} コマ。続きは返ってくる next_from から呼ぶ。デス・キル・スペシャルの前後は interval 1 で細かく見る。録画がこの PC に無いと使えない。`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' }, from: { type: 'number', description: 'バトル開始からの秒（始め）。既定 0' }, to: { type: 'number', description: 'バトル開始からの秒（終わり）。既定は試合の終わり' },
        interval: { type: 'number', minimum: 0.5, maximum: 10, description: '何秒おきか。既定 2' },
        width: { type: 'integer', minimum: 320, maximum: 960, description: '1 コマの幅。既定 640（まとめ画像は 2 倍の幅）' }
      },
      required: ['id'], additionalProperties: false
    }
  },
  {
    name: 'save_track',
    description: 'D147 移動の記録を保存する（アプリの「移動」で見られ、人が点を直せる）。points は時刻順でなくてよい: {t: バトル開始からの秒, cell: get_stage_map の升目（"K12"、升目の中の位置は "K12@0.2,0.8"）, conf: 自信 0〜1（X の地図を開いて自分の印が見えた点は 1）, anchor: 根拠（map_open＝地図で見た／respawn＝復活直後／jump＝スーパージャンプ着地／landmark＝目印で特定）, note: 短いメモ}。自分の居場所が分からないコマ（やられている間・画面が隠れている）は点を入れない。seen は地図を開いたときなどに見えた相手（who:"enemy"）・味方（"ally"）の升目。own_spawn は自チームのリスポーン地点の色（既定 yellow）。前の記録で人が直した点は残る。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        points: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'object', properties: { t: { type: 'number' }, cell: { type: 'string' }, conf: { type: 'number' }, anchor: { type: 'string' }, note: { type: 'string' } }, required: ['t', 'cell'] } },
        own_spawn: { type: 'string', enum: ['yellow', 'blue'], description: '自チームのリスポーン地点の色。既定 yellow' },
        spawn_cells: { type: 'object', properties: { own: { type: 'string' }, enemy: { type: 'string' } }, description: '地図にリスポーン地点の輪が無いときだけ、升目で渡す' },
        seen: { type: 'array', maxItems: 300, items: { type: 'object', properties: { t: { type: 'number' }, who: { type: 'string', enum: ['enemy', 'ally'] }, cells: { type: 'array', items: { type: 'string' } } }, required: ['t', 'cells'] } },
        interval: { type: 'number', description: '何秒おきに見たか' },
        append: { type: 'boolean', description: 'true で前の記録に足す（今回の点と 0.5 秒以内の前の点は今回の点に置き換わる）。既定 false は、人が直した点だけ残して今回の点で置き換える。少しずつ読んで保存するときは true' }
      },
      required: ['id', 'points'], additionalProperties: false
    }
  },
  {
    name: 'get_track',
    description: 'D147 保存した移動の記録と、その要約（場所ごとの時間・10 秒ごとの場所・デスとキルの場所・人数有利で後ろ／人数不利で前にいた区間）を返す。場所は自陣奥・自陣・中央・敵陣・敵陣奥。解説ではこの要約と get_analysis を合わせて「人数差と立ち位置」を見る。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, points: { type: 'boolean', description: 'true で点も全部返す（既定は要約だけ）' } }, required: ['id'], additionalProperties: false }
  },
  {
    name: 'add_walk_fix',
    description: 'D147 通れる床の地図を直す（このPCの ai-export/walk/ に書き足す。次の save_track と「移動」の線から使う）。試合を読んでいて、地図の上では通れない所を通ったと分かったとき（インクレールに乗っていた・ジャンプ台で飛んだ・段差を飛び降りた・床と見なされていない所に立っていた）や、通れると見なされている所が実は通れないと分かったときに使う。kind: rail（インクレール、from→to、既定は両方向）／jump（ジャンプ台、from→to、片道）／drop（段差の飛び降り、from→to、片道）／floor（at のまわり radius 升を通れる所に）／block（at のまわりを通れない所に）。根拠として、気づいた試合の id と秒、何を見たかの note を必ず残す。間違いは remove_walk_fix で取り消す。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '根拠の試合（get_match の id）。この試合のステージ・ルールの地図を直す' },
        t: { type: 'number', description: '根拠の時刻（バトル開始からの秒）' },
        kind: { type: 'string', enum: ['rail', 'jump', 'drop', 'floor', 'block'] },
        from: { type: 'string', description: 'rail・jump・drop の始まりの升目（get_stage_map の升目。"K12" か "K12@0.2,0.8"）' },
        to: { type: 'string', description: 'rail・jump・drop の終わりの升目' },
        at: { type: 'string', description: 'floor・block の真ん中の升目' },
        radius: { type: 'number', minimum: 0.25, maximum: 4, description: 'floor・block の半径（升の数。既定 1）' },
        oneway: { type: 'boolean', description: 'rail を片道にするとき true（jump・drop は既定で片道）' },
        note: { type: 'string', description: '何を見てそう判断したか（例: 「1:32 のコマでインクレールに乗って中央の高台へ」）' }
      },
      required: ['id', 't', 'kind', 'note'], additionalProperties: false
    }
  },
  {
    name: 'list_walk_fixes',
    description: 'D147 通れる床の地図への直しの一覧（取り消したものも含む）と、記録の確かな点から自動で学んだこと（learned: 床・近道・読み違いの癖。根拠の試合と秒つき）。id（試合）か stage と rule で地図を選ぶ。見直して、間違いは remove_walk_fix で取り消す。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, stage: { type: 'string' }, rule: { type: 'string' } }, additionalProperties: false }
  },
  {
    name: 'remove_walk_fix',
    description: 'D147 通れる床の地図への直しを取り消す（消さずに status: removed の印と理由を残すので、あとで見直せる）。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '試合の id（その地図を選ぶ）' }, stage: { type: 'string' }, rule: { type: 'string' }, fix_id: { type: 'string' }, reason: { type: 'string' } }, required: ['fix_id', 'reason'], additionalProperties: false }
  },
  {
    name: 'list_truth',
    description: '正解データ（人が「修正済み」にした試合。デス・キル・スペシャルの正しい時刻と、直した後のルール・ステージなど）の一覧を新しい順に返す。検出の精度を測る・直すときの物差し。各行に、正しい回数（counts）、ソフトの誤検出の数（false_positives）・見逃しの数（misses）、人が直した結果画面の項目（result_fixes）が付く。要修正パック（ZIP）は要らない。',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200, description: '既定 50' }, rule: { type: 'string', description: 'ルールで絞る（直した後の値）' } }, additionalProperties: false }
  },
  {
    name: 'get_truth',
    description: '正解データ 1 試合分: 正しいデス・キル・スペシャルの時刻（at＝バトル開始からの秒、t＝解析時刻）、ソフトの誤検出・見逃し、直した後の結果画面の値（ルール・ステージ・マッチタイプ・K+A・デス・スペシャル）、人が直した項目（ソフトの読み→人の値）。検出をやり直す信号（cues）は大きいので返さず、そのファイルの場所（file）を返す。回帰テストに取り込むには、リポジトリで node web/tools/regress_import.mjs --from-export を実行する。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'list_truth の id' } }, required: ['id'], additionalProperties: false }
  }
];

async function callTool(name, args = {}) {
  try {
    await loadScannerReading();
    if (name === 'get_summary') {
      const aggregate = await loadAggregate();
      const out = aggregate(loadRecords(), { window: args.window || null, rule: args.rule || null, stage: args.stage || null });
      return text(NOTE + '\n' + pretty(out));
    }
    if (name === 'list_matches') {
      const lim = Math.max(1, Math.min(50, Number.isFinite(+args.limit) && args.limit ? Math.floor(+args.limit) : 10));
      const rows = loadRecords().filter(r => (!args.rule || r.rule === args.rule) && (!args.stage || r.stage === args.stage) && (!args.result || r.result === args.result))
        .sort((a, b) => ms(b) - ms(a)).slice(0, lim)
        .map(r => ({ id: r.id, created: r.created, rule: r.rule, stage: r.stage, result: r.result, battle_sec: r.battle_sec, ka: r.ka, deaths: Array.isArray(r.deaths) ? r.deaths.length : null, first_death: r.first_death, fix: r.fix, reading: r.reading || 'inkgraph' }));
      return text(pretty({ count: rows.length, matches: rows }));
    }
    if (name === 'get_match') {
      const r = loadRecords().find(x => x.id === args.id);
      return r ? text(pretty(r)) : fail(`id ${args.id} の試合が見つかりません。list_matches で確認してください`);
    }
    if (name === 'get_video') {
      const r = needRecord(args.id), st = videoState(r);
      if (!st.ok && !st.v) return fail(st.reason);
      return text(pretty({ id: r.id, exists: st.ok, path: r.video.path, file: r.video.file, bytes_on_disk: st.ok ? st.size : null, battle_start_pos_sec: r.video.battle_start_pos, battle_sec: r.battle_sec, ffmpeg: findFfmpeg(), note: st.ok ? 'get_frames に、get_match と同じ「バトル開始からの秒」を渡すとコマを見られる' : st.reason }));
    }
    if (name === 'get_frames') {
      const r = needRecord(args.id);
      const times = Array.isArray(args.times) ? args.times.map(num) : [];
      if (!times.length || times.some(t => !Number.isFinite(t))) return fail('times に、見たい時刻（秒）の数値を 1 つ以上渡してください');
      if (times.length > MAX_FRAMES) return fail(`一度に取れるのは ${MAX_FRAMES} 枚までです（${times.length} 枚指定）`);
      const st = videoState(r);
      if (!st.ok) return fail(st.reason);
      const base = args.base === 'video' ? 'video' : 'battle', off = base === 'battle' ? num(st.v.battle_start_pos) : 0;
      if (!Number.isFinite(off)) return fail('この試合は録画の開始位置（t0）が分からないので、バトル開始からの秒では指定できません。base:"video" で録画の先頭からの秒を渡してください');
      const width = Math.max(160, Math.min(1280, Number.isFinite(+args.width) && args.width ? Math.floor(+args.width) : 640));
      const content = [], errs = [];
      for (const t of times) {
        const pos = t + off;
        if (pos < 0) { errs.push(`${t} 秒: 録画の開始より前です（録画内の位置 ${pos.toFixed(1)} 秒）`); continue; }
        const g = await grabFrame(st.v.path, pos, width);
        if (!g.ok) { errs.push(`${t} 秒（録画内 ${pos.toFixed(1)} 秒）: ${g.reason}`); continue; }
        content.push({ type: 'text', text: `${base === 'battle' ? 'バトル開始から' : '録画の先頭から'} ${t} 秒（録画内 ${pos.toFixed(1)} 秒）` });
        content.push({ type: 'image', data: g.buf.toString('base64'), mimeType: 'image/jpeg' });
      }
      if (!content.length) return fail(errs.join('\n'));
      if (errs.length) content.push({ type: 'text', text: '取れなかったコマ:\n' + errs.join('\n') });
      return { content };
    }
    if (name === 'get_analysis') {
      const r = needRecord(args.id, args.reading === 'inkgraph'), from = Number.isFinite(num(args.from)) ? num(args.from) : -Infinity, to = Number.isFinite(num(args.to)) ? num(args.to) : Infinity;
      if (!r.diag) return fail('この試合の書き出しには検出の根拠がありません（古い書き出しです）。InkGraph を起動すると更新されます。');
      const deaths = Array.isArray(r.death_ctx) && r.death_ctx.length ? r.death_ctx.filter(d => inRange(d.t, from, to)) : (r.deaths || []).filter(t => inRange(t, from, to)).map(t => ({ t }));
      const out = { id: r.id, created: r.created, reading: r.reading || 'inkgraph', rule: r.rule, match_type: r.match_type, stage: r.stage, battle_sec: r.battle_sec, diag: r.diag, count_series_columns: ['バトル開始からの秒', '自チームのカウント', '相手のカウント', '1 なら推定（画面のカウントが読めなかった区間を前後の値でつないだ。到着・突破の時刻の根拠にしない）'], count_series: (r.count_series || []).filter(x => inRange(x[0], from, to)), deaths, kills: (r.kills || []).filter(t => inRange(t, from, to)), tags: r.tags };
      if (r.holder !== undefined) { out.holder = Array.isArray(r.holder) ? r.holder.filter(x => x[1] >= from && x[0] <= to) : null; out.holder_columns = ['開始秒', '終了秒', 'own=自チーム / enemy=相手 / none=誰も持っていない（ヤグラは乗っている、エリアは取っている）']; }
      if (r.lamp_deaths !== undefined) out.lamp_deaths = r.lamp_deaths ? { ally: r.lamp_deaths.ally.filter(x => inRange(x[0], from, to)), enemy: r.lamp_deaths.enemy.filter(x => inRange(x[0], from, to)) } : null;
      if (r.reading === 'scanner') {
        out.lamp_deaths_columns = ['バトル開始からの秒', '結果画面の並びの位置（0 から）', '名前'];
        out.special_intervals = (r.special_intervals || []).filter(x => x.end >= from && x.ready <= to);
        out.players = r.players; out.weapon = r.weapon; out.reconciliation = r.reconciliation ?? null; out.final_score = r.final_score ?? null; out.penalty_series = (r.penalty_series || []).filter(x => inRange(x[0], from, to)); out.kill_log = (r.kill_log || []).filter(x => inRange(x[0], from, to)); out.lamp_specials = r.lamp_specials ?? null;
        out.inkgraph_differs = r.inkgraph_reading ? r.inkgraph_reading.differs : null;
        if (Array.isArray(r.alive_series)) { out.alive_series = r.alive_series.filter(x => inRange(x[0], from, to)); out.alive_series_columns = ['バトル開始からの秒', '自チームの生きている人数', '相手の生きている人数（変わった時刻だけ）']; }
        out.note = 'reading:"scanner" は sendou.ink の Scanner の読み。deaths[].killed_by は「復活まで」の画面に出た倒した相手。デス・キル・スペシャルは InkGraph の検知と突き合わせ、結果画面の回数に合わせて組み立てたもの（reconciliation に内訳。from は both / inkgraph / scanner）。InkGraph の元の読みは reading:"inkgraph" で見られる';
      }
      const tr = readTrack(r.id); // D147: 移動の記録があれば要約を付ける
      if (tr) { try { const T = await loadTrackMod(); out.track_summary = T.summarizeTrack(tr, { battle_sec: num(r.battle_sec), deaths: r.deaths || [], kills: r.kills || [], alive_series: r.alive_series || null }); } catch (e) { out.track_summary = { error: e.message }; } }
      return text(pretty(out));
    }
    if (name === 'get_corrections') {
      const recs = loadRecords(true); // 人の訂正は InkGraph の読みに対するもの
      const row = r => ({ id: r.id, created: r.created, fix: r.fix, rule: r.rule, match_type: r.match_type, stage: r.stage, corrections: r.corrections || null, diag: r.diag ? { hud_layout: r.diag.hud_layout, rule_source: r.diag.rule_source, yolo_disagree: r.diag.yolo_disagree, count_evidence: r.diag.count_evidence } : null });
      if (args.id) { const r = recs.find(x => x.id === args.id); return r ? text(pretty(row(r))) : fail(`id ${args.id} の試合が見つかりません。list_matches で確認してください`); }
      const lim = Math.max(1, Math.min(50, Number.isFinite(+args.limit) && args.limit ? Math.floor(+args.limit) : 20));
      const has = r => r.fix !== 'none' || (r.corrections && (r.corrections.fields.length || r.corrections.false_positives.length || r.corrections.misses.length));
      const rows = recs.filter(has).sort((a, b) => ms(b) - ms(a)).slice(0, lim).map(row);
      return text(pretty({ count: rows.length, matches: rows, note: 'corrections.fields＝結果画面の項目の訂正（software＝ソフトの読み、human＝人の値）。false_positives＝人が✗にした検出、misses＝人が足した見逃し（時刻はバトル開始からの秒）。' }));
    }
    if (name === 'get_reference') {
      const q0 = typeof args.name === 'string' ? args.name.trim() : '';
      if (args.topic === 'weapon_dict') return weaponDict(q0);
      if (args.topic === 'stage_dict') return stageDict(q0);
      const file = REF_FILES[args.topic];
      if (!file) return fail(`topic は ${[...Object.keys(REF_FILES), 'weapon_dict', 'stage_dict'].join(' / ')} のどれかです`);
      const md = readKnowledge(file);
      if (md == null) return fail(`資料 ${file} が見つかりません（knowledge フォルダがありません）`);
      const q = typeof args.name === 'string' ? args.name.trim() : '';
      if (!q) return text(md);
      const rows = pickRows(md, q);
      return rows ? text(`${file} のうち「${q}」を含む行:\n${rows}`) : text(`${file} の表に「${q}」を含む行はありません。表記ゆれなら topic だけで全体を見てください（資料はスプラトゥーン3だけ）。`);
    }
    if (name === 'get_stage_map') {
      const { T, stage, rule, key } = await mapTarget(args), map = await ensureMap(key, T), img = await gridImage(map);
      const sp = map.spawns || {}, cellOf = p => (p ? T.xyToCell(p.x, p.y, map.grid) : null);
      return { content: [
        { type: 'text', text: pretty({ stage, rule, key, grid: map.grid, spawn_cells: { yellow: cellOf(sp.yellow), blue: cellOf(sp.blue), estimated: sp.estimated || null }, note: '升目は列 A〜（左→右）・行 1〜（上→下）。5 升ごとに太線。見つけたリスポーン地点に水色の輪と Y（黄色）・B（青紫）の印を描いてある。印が地図のリスポーン地点の輪と重なっていなければ（estimated が blue・yellow・unsure のときは特に）、save_track の spawn_cells に自チームと相手のリスポーン地点の升目を渡す。地図画像: sendou.ink（sendou-ink/assets の planner-maps）' }) },
        { type: 'image', data: img.data.toString('base64'), mimeType: img.mime }
      ] };
    }
    if (name === 'get_trace_frames') {
      const r = needRecord(args.id), st = videoState(r);
      if (!st.ok) return fail(st.reason);
      const off = num(st.v.battle_start_pos);
      if (!Number.isFinite(off)) return fail('この試合は録画の開始位置が分からないので、移動の記録に使えません');
      const interval = Math.max(0.5, Math.min(10, Number.isFinite(+args.interval) && args.interval ? +args.interval : 2));
      const width = Math.max(320, Math.min(960, Number.isFinite(+args.width) && args.width ? Math.floor(+args.width) : 640));
      const end = Number.isFinite(num(args.to)) ? num(args.to) : (Number.isFinite(num(r.battle_sec)) ? num(r.battle_sec) : NaN);
      if (!Number.isFinite(end)) return fail('試合の長さが分かりません。to を渡してください');
      const from = Math.max(0, Number.isFinite(num(args.from)) ? num(args.from) : 0);
      if (from >= end) return fail(`from（${from}）が試合の終わり（${end}）以降です`);
      const per = interval * 4, to = Math.min(end, from + per * MAX_SHEETS), span = to - from;
      const g = await traceSheets(st.v.path, from + off, span, interval, width);
      if (!g.ok) return fail(g.reason);
      const content = [], r1 = v => Math.round(v * 10) / 10, pos = ['左上', '右上', '左下', '右下'];
      g.sheets.forEach((buf, i) => {
        const ts = [0, 1, 2, 3].map(k => r1(from + (i * 4 + k) * interval)).filter(t => t < to + 0.01);
        content.push({ type: 'text', text: `まとめ ${i + 1}: ${ts.map((t, k) => `${pos[k]} ${t} 秒`).join('・')}` });
        content.push({ type: 'image', data: buf.toString('base64'), mimeType: 'image/jpeg' });
      });
      // 景色の見本からの手がかり（別の試合の確かな点のコマに似ていれば、その升目）。見本はここで最新にする
      let hints = [], samples_n = 0;
      try {
        const { T, key } = await mapTarget({ id: args.id }), map = await ensureMap(key, T), L = await loadLearnMod();
        await syncSamples(key); const samples = readSamples(key).map(sm => ({ ...sm, v: Buffer.from(sm.v, 'base64') })); samples_n = samples.length;
        if (samples.length) {
          const gr = await runFfmpeg(['-v', 'error', '-ss', (from + off).toFixed(3), '-t', span.toFixed(3), '-i', st.v.path, '-vf', `fps=1/${interval},scale=64:36,format=gray`, '-f', 'rawvideo', '-'], TRACE_TIMEOUT_MS);
          if (gr.ok) for (let k = 0; (k + 1) * SAMPLE_BYTES <= gr.buf.length; k++) {
            const b = L.bestSample(gr.buf.subarray(k * SAMPLE_BYTES, (k + 1) * SAMPLE_BYTES), samples, { exclude: String(r.id), min: 0.85 });
            if (b) hints.push({ t: r1(from + k * interval), cell: T.xyToCell(b.x, b.y, map.grid), score: Math.round(b.score * 100) / 100, from: { match: b.match, t: b.t, src: b.src } });
          }
        }
      } catch { /* 見本が使えなくても、コマは返す */ }
      content.push({ type: 'text', text: pretty({ from, to: r1(to), interval, frames: Math.ceil(span / interval), next_from: to < end - 0.01 ? r1(to) : null, battle_sec: r.battle_sec, hints, samples: samples_n, hints_note: hints.length ? 'hints は、別の試合の確かな点のコマに景色が似ているコマと、そのときの升目（score は似ている度合い 0〜1）。コマを見て景色が合っていれば、その升目を conf 0.7 くらいで使ってよい（読み込みが減る）。合わなければ無視する' : undefined }) });
      return { content };
    }
    if (name === 'save_track') {
      const r = needRecord(args.id), { T, stage, rule, key } = await mapTarget({ id: args.id }), map = await ensureMap(key, T);
      let spawn;
      if (args.spawn_cells && args.spawn_cells.own && args.spawn_cells.enemy) spawn = { own: T.cellToXY(args.spawn_cells.own, map.grid), enemy: T.cellToXY(args.spawn_cells.enemy, map.grid) };
      else { const sp = map.spawns || {}, own = args.own_spawn === 'blue' ? 'blue' : 'yellow'; spawn = { own: sp[own] || null, enemy: sp[own === 'blue' ? 'yellow' : 'blue'] || null }; }
      if (!spawn.own || !spawn.enemy) return fail('リスポーン地点が分かりません。spawn_cells に自チームと相手のリスポーン地点の升目を渡してください（get_stage_map の画像で確かめる）');
      const raw = { id: r.id, stage, rule, stage_key: key, grid: map.grid, spawn, interval: num(args.interval), source: 'claude-frames', updated: new Date().toISOString(), points: (args.points || []).map(p => ({ ...p, src: p && p.anchor === 'map_open' ? 'map_open' : 'claude' })), seen: args.seen || [] };
      const prev = readTrack(r.id);
      if (args.append === true && prev && Array.isArray(prev.points)) {
        const fresh = T.normalizeTrack({ ...raw, points: raw.points }).points;
        raw.points = [...prev.points.filter(p => p.src !== 'human' && !fresh.some(q => Math.abs(q.t - p.t) < 0.5)), ...raw.points];
        raw.seen = [...(prev.seen || []).map(x => ({ ...x, cells: x.cells.map(c => c.cell) })).filter(x => !raw.seen.some(y => Math.abs(Number(y.t) - x.t) < 0.5)), ...raw.seen];
      }
      const tr = T.normalizeTrack(T.mergeHuman(prev, raw));
      const rejected = tr.rejected; delete tr.rejected;
      // 通れる床に合わせる: 場外などに置いた推定点は近くの床へ寄せ、床の道で速すぎる点は自信を下げる（確かな点・人が直した点は動かさない）
      // 学んだこと（ほかの記録の人の直し・確かな点）も使う: 読み違いの癖に当たる推定点は寄せ、学んだ床と近道を地図に足す
      let fit = null, remapped = 0;
      const { walk, learned } = await walkWithLearned(key);
      if (walk && tr.points.length) {
        const W = await loadWalkMod(), L = await loadLearnMod();
        const rm = L.applyRemaps(tr.points, learned ? learned.remaps : []); remapped = rm.moved;
        fit = W.fitToFloor(rm.points, walk, { deaths: r.deaths || [] });
        tr.points = fit.points.map(p => (p.snapped || p.remapped) ? { ...p, cell: T.xyToCell(p.x, p.y, tr.grid), zone: T.zoneAt(p.x, p.y, tr.spawn) } : p);
      }
      if (!tr.points.length) return fail(`点が 1 つも読めませんでした。cell は get_stage_map の升目（例 K12）で渡してください${rejected ? `（読めなかった: ${rejected.join(', ')}）` : ''}`);
      writeAtomic(trackFile(r.id), JSON.stringify(tr));
      const sum = T.summarizeTrack(tr, { battle_sec: num(r.battle_sec), deaths: r.deaths || [], kills: r.kills || [], alive_series: r.alive_series || null });
      return text(pretty({ saved: trackFile(r.id), points: tr.points.length, rejected: rejected || [], learned: learned ? { ...learned.counts, remapped_here: remapped } : null, floor: fit ? { snapped: fit.snapped, too_fast: fit.slowed, snapped_at: tr.points.filter(p => p.snapped).map(p => p.t).slice(0, 30), too_fast_at: tr.points.filter(p => p.too_fast).map(p => p.t).slice(0, 30) } : null, summary: sum, note: 'InkGraph の試合の詳細の「移動」で見られます。人が点を直すと、次に記録しても直した点が残ります。floor.snapped は床でない所に置いて近くの床へ寄せた点、too_fast は床の道では間に合わない点（自信を半分にした）。寄せた所が実は通れる（インクレール・段差など）なら add_walk_fix で通れる地図を直す' }));
    }
    if (name === 'add_walk_fix') {
      const { T, key } = await mapTarget({ id: args.id }), map = await ensureMap(key, T), W = await loadWalkMod();
      if (!W.FIX_KINDS.includes(args.kind)) return fail('kind は rail・jump・drop・floor・block のどれか');
      const xy = c => (c ? T.cellToXY(String(c), map.grid) : null), fix = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind: args.kind, by: 'claude', added: new Date().toISOString(), status: 'active', note: String(args.note || '').slice(0, 300), evidence: { match: String(args.id), t: num(args.t) } };
      if (['rail', 'jump', 'drop'].includes(args.kind)) { fix.from = xy(args.from); fix.to = xy(args.to); if (!fix.from || !fix.to) return fail('rail・jump・drop は from と to の升目が要ります'); if (args.oneway !== undefined) fix.oneway = !!args.oneway; }
      else { fix.at = xy(args.at); if (!fix.at) return fail('floor・block は at の升目が要ります'); fix.radius = Math.round((Number(args.radius) || 1) * map.grid.cell); }
      const fixes = readWalkFixes(key); fixes.push(fix); writeWalkFixes(key, fixes);
      return text(pretty({ key, added: fix, active: fixes.filter(f => f.status !== 'removed').length, note: '次の save_track と、アプリの「移動」の線から使われます。間違いなら remove_walk_fix で取り消せます' }));
    }
    if (name === 'list_walk_fixes' || name === 'remove_walk_fix') {
      const { T, key } = await mapTarget({ id: args.id, stage: args.stage, rule: args.rule }), map = await ensureMap(key, T), fixes = readWalkFixes(key);
      if (name === 'remove_walk_fix' && String(args.fix_id).startsWith('L-')) { // 学んだことの取り消しは、記録から毎回作り直すので suppress として残す
        if (fixes.some(x => x.id === args.fix_id)) return fail(`${args.fix_id} はもう取り消してあります`);
        fixes.push({ id: String(args.fix_id), kind: 'suppress', status: 'removed', by: 'claude', removed: new Date().toISOString(), removed_reason: String(args.reason || '').slice(0, 300) }); writeWalkFixes(key, fixes);
        return text(pretty({ key, removed: args.fix_id, note: '学んだことを取り消しました（次から使いません）' }));
      }
      if (name === 'remove_walk_fix') {
        const f = fixes.find(x => x.id === args.fix_id); if (!f) return fail(`直し ${args.fix_id} が見つかりません（list_walk_fixes で確かめる）`);
        f.status = 'removed'; f.removed = new Date().toISOString(); f.removed_reason = String(args.reason || '').slice(0, 300); writeWalkFixes(key, fixes);
        return text(pretty({ key, removed: f.id, active: fixes.filter(x => x.status !== 'removed').length }));
      }
      const cellOf = p => (p ? T.xyToCell(p.x, p.y, map.grid) : null);
      const learned = await learnedFor(key), lv = l => ({ id: l.id, kind: l.kind, from: cellOf(l.from), to: cellOf(l.to), at: cellOf(l.at), evidence: l.evidence });
      return text(pretty({ key, learned: learned ? { used: learned.fixes.map(lv), candidates: learned.candidates.map(lv), remaps: learned.remaps.map(m => ({ id: m.id, to: cellOf(m.to), n: m.n, total: m.total, evidence: m.evidence })), note: '記録の確かな点から自動で学んだこと。間違いは remove_walk_fix（fix_id に L- の id）で取り消す。candidates は 1 回だけ見つかった近道で、まだ使っていない' } : null, count: fixes.length, active: fixes.filter(f => f.status !== 'removed').length, fixes: fixes.filter(f => f.kind !== 'suppress').map(f => ({ id: f.id, kind: f.kind, status: f.status, from: cellOf(f.from), to: cellOf(f.to), at: cellOf(f.at), radius_cells: f.radius ? Math.round(f.radius / map.grid.cell * 100) / 100 : undefined, oneway: f.oneway, note: f.note, evidence: f.evidence, by: f.by, added: f.added, removed_reason: f.removed_reason })), shared: (bundledWalkOf(key) || { links: [] }).links.length }));
    }
    if (name === 'get_track') {
      const r = needRecord(args.id), T = await loadTrackMod(), tr = readTrack(r.id);
      if (!tr) return fail(`この試合の移動の記録はまだありません。get_stage_map → get_trace_frames → save_track で作れます`);
      const sum = T.summarizeTrack(tr, { battle_sec: num(r.battle_sec), deaths: r.deaths || [], kills: r.kills || [], alive_series: r.alive_series || null });
      const out = { id: r.id, stage: tr.stage, rule: tr.rule, updated: tr.updated, source: tr.source, summary: sum };
      if (args.points) { out.points_columns = ['秒', '升目', '場所', '自信', '出どころ(claude/map_open/human)']; out.points = tr.points.map(p => [p.t, p.cell, p.zone, p.conf, p.src]); out.seen = tr.seen; }
      return text(pretty(out));
    }
    if (name === 'list_truth') {
      const idx = loadTruthIndex(), lim = Math.max(1, Math.min(200, Number.isFinite(+args.limit) && args.limit ? Math.floor(+args.limit) : 50));
      const rows = idx.matches.filter(r => !args.rule || r.rule === args.rule).slice(0, lim).map(({ file, ...r }) => r);
      return text(pretty({ count: rows.length, total: idx.matches.length, updated: idx.updated, dir: path.join(exportDir(), 'truth'), matches: rows, note: 'counts＝人が確かめた正しい回数。false_positives / misses＝ソフトの誤検出・見逃しの数。result_fixes＝人が直した結果画面の項目。詳しくは get_truth。' }));
    }
    if (name === 'get_truth') {
      const { file, t } = loadTruth(args.id), b = Number(t.battle_start) || 0;
      const rel = e => ({ ...e, at: Math.round((e.t - b) * 10) / 10 });
      const sw = t.software || {};
      return text(pretty({
        id: t.id, created: t.created, fixed_at: t.fixed_at, file,
        truth_result: (t.truth && t.truth.result) || null, counts: t.counts,
        events: ((t.truth && t.truth.events) || []).map(rel),
        software_errors: { false_positives: ((t.diff && t.diff.false_positives) || []).map(rel), misses: ((t.diff && t.diff.misses) || []).map(rel), result_fixes: (t.diff && t.diff.result_fixes) || [] },
        software_read: { match_type: sw.match_type ?? null, result_screen: sw.result_screen ?? null, source_height: sw.source ? sw.source.height ?? null : null, has_cues: !!sw.cues },
        note: 'at＝バトル開始からの秒（get_match・get_frames と同じ）。t＝解析時刻（回帰テストの truth.json と同じ）。events は ✓ にした検出と人が足した見逃し。'
      }));
    }
    return null;
  } catch (e) {
    return fail(e instanceof NoData ? e.message : `エラー: ${e.message}`);
  }
}

const send = o => process.stdout.write(JSON.stringify(o) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  const isNote = id === undefined || id === null;
  if (method === 'initialize') {
    const want = params && params.protocolVersion;
    return reply(id, { protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0], capabilities: { tools: {} }, serverInfo: SERVER_INFO });
  }
  if (method === 'notifications/initialized' || (isNote && String(method).startsWith('notifications/'))) return;
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const res = await callTool(params && params.name, params && params.arguments);
    return res ? reply(id, res) : error(id, -32602, `unknown tool: ${params && params.name}`);
  }
  if (!isNote) return error(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return error(null, -32700, 'Parse error'); }
  handle(msg).catch(e => { log('handler error', e && e.stack || e); if (msg && msg.id !== undefined && msg.id !== null) error(msg.id, -32603, 'Internal error'); });
});
rl.on('close', () => process.exit(0));
