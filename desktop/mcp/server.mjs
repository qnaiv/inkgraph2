// InkGraph AI 連携: MCP サーバー（stdio・依存ゼロ）。アプリが書き出した records.json を読み、Claude / Gemini CLI などに試合の要約を渡す。読み取り専用。
// b22: 録画のあるこの PC 上では、録画のパス・指定した秒のコマ（画像）・検出の根拠・人の訂正（訂正前/後）も返す。コマは同梱の ffmpeg で 1 枚ずつ取り出す（動画全体は渡さない）。
// D117〜D119: 解説動画の流れ（list_explain_candidates・get_explain_package・save_explain_script・make_explain_video）。書くのは ai-export/explain/<試合ID>/ の台本と、録画の隣の「解説」フォルダの mp4 だけ。
// stdout には JSON-RPC だけを書く（ログは stderr）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// D117: 解説動画（explain_video.mjs。turning_points.js を読む）
let explainPromise = null;
const loadExplain = () => (explainPromise ||= import(pathToFileURL(path.join(HERE, 'explain_video.mjs')).href));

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
const loadRecords = () => { const r = readJson('records.json'); if (!Array.isArray(r)) throw new Error('records.json の形が違います（配列ではありません）'); return r; };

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
function runFfmpeg(args) {
  return new Promise(resolve => {
    let p, t; const out = []; let err = '', done = false;
    const fin = v => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    try { p = spawn(findFfmpeg(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ ok: false, reason: `ffmpeg を起動できません: ${e.message}` }); }
    t = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } fin({ ok: false, reason: 'ffmpeg が時間内に終わりませんでした' }); }, FRAME_TIMEOUT_MS);
    p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => { err += d; });
    p.on('error', e => fin({ ok: false, reason: e.code === 'ENOENT' ? 'ffmpeg が見つかりません（INKGRAPH_FFMPEG に ffmpeg.exe のパスを設定するか、InkGraph を一度起動して書き出しを更新してください）' : `ffmpeg エラー: ${e.message}` }));
    p.on('close', code => { const buf = Buffer.concat(out); fin(code === 0 && buf.length ? { ok: true, buf } : { ok: false, reason: `コマを取り出せませんでした（位置が録画の長さを超えている／壊れた録画の可能性）${err ? ': ' + err.trim().split('\n').pop() : ''}` }); });
  });
}
// D122: 自分のデス・キル・スペシャルの決め手が出る場所（1280×720 での x0, y0, x1, y1。docs/knowledge/self-events.md）
const ZOOMS = {
  dpad: { box: [0, 520, 400, 720], what: '左下の十字キーのあたり（自分のデスの「やられた」が出る。裏付け）' },
  notice: { box: [180, 400, 1100, 720], what: '画面の下半分の中央（自分のキルの「〈名前〉をたおした!」が出る）' },
  gauge: { box: [1080, 0, 1280, 170], what: '右上のスペシャルゲージ（自分のスペシャル）' },
  count: { box: [330, 85, 950, 205], what: '上のカウントの「のこり」とホコ・ヤグラのトラック（どちらのチームの数字が場面の中で減ったか。左が自チーム）' },
  icons: { box: [330, 0, 950, 90], what: '上のイカランプ（自分のランプの×、ホコを持つ人はブキの絵がホコの絵に変わる。自動判定は左チームの左端を自分として扱う。味方が同じころやられると×を取り違えやすい）' }
};
const zoomVf = (z, w) => { const [x0, y0, x1, y1] = ZOOMS[z].box; return `crop=iw*${x1 - x0}/1280:ih*${y1 - y0}/720:iw*${x0}/1280:ih*${y0}/720,scale=${w}:-2`; };
/** 1 コマ（JPEG）。容量の上限を超えたら、画質→幅の順に下げて撮り直す。zoom があればその場所だけを切り出して拡大 */
async function grabFrame(file, pos, width, zoom = null) {
  let w = width, q = 4, last = null;
  for (let i = 0; i < 4; i++) {
    const r = await runFfmpeg(['-v', 'error', '-ss', Math.max(0, pos).toFixed(3), '-i', file, '-frames:v', '1', '-vf', zoom ? zoomVf(zoom, w) : `scale='min(${w},iw)':-2`, '-q:v', String(q), '-f', 'image2pipe', '-vcodec', 'mjpeg', '-']);
    if (!r.ok) return r;
    last = r;
    if (r.buf.length <= FRAME_BYTES) return r;
    if (i % 2 === 0) q += 6; else w = Math.round(w * 0.75);
  }
  return last;
}
const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
function needRecord(id) {
  const r = loadRecords().find(x => x.id === id);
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

const REF_FILES = { stages: 'stages.md', weapons: 'weapons.md', spec: 'splatoon3-spec.md', turning_points: 'turning-points.md', auto_rules: 'auto-rules.md', self_events: 'self-events.md', explain_lessons: 'explain-lessons.md', index: 'README.md' };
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

// スペシャル辞書: name にスペシャル名を渡すとそのファイル。ブキ名を渡すと、weapons.md の表でそのブキのスペシャルを引いて、そのファイル（D139）
function specialDict(q) {
  const files = listKnowledge('specials');
  if (!files) return fail('スペシャル辞書（knowledge/specials/）が見つかりません');
  if (!q) return text('スペシャル辞書（1 スペシャル 1 ファイル。name にスペシャル名かブキ名を渡すと、そのファイルだけ返す）:\n' + files.map(f => `- ${f.file}: ${firstLine(f.md)}`).join('\n'));
  const byName = n => files.filter(f => normName(firstLine(f.md)).includes(normName(n)));
  let hit = byName(q), via = '';
  if (!hit.length) {
    const row = (readKnowledge('weapons.md') || '').split(/\r?\n/).map(l => l.split('|').map(c => c.trim())).find(c => c.length > 4 && normName(c[1]) === normName(q));
    if (row) { const sp = row[3].replace(/\s*※\d+/, ''); hit = byName(sp); via = `${row[1]} のスペシャルは ${sp}（weapons.md）。\n\n`; }
  }
  if (hit.length === 1) return text(via + hit[0].md);
  if (hit.length > 1) return text(`「${q}」に当たるスペシャルが複数あります。正確な名前で引いてください:\n` + hit.map(f => `- ${firstLine(f.md)}`).join('\n'));
  return text(`スペシャル辞書に「${q}」はありません。スペシャル名かブキ名を topic weapons の表記で渡してください（資料はスプラトゥーン3だけ）。`);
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
        width: { type: 'integer', minimum: 160, maximum: 1280, description: '画像の幅。既定 640' },
        zoom: { type: 'string', enum: ['dpad', 'notice', 'gauge', 'icons', 'count'], description: 'その場所だけを切り出して拡大する（D122）。dpad＝左下の十字キーのあたり、notice＝下半分の中央（キルの通知）、gauge＝右上のスペシャルゲージ、icons＝上の人数アイコン、count＝上のカウントの「のこり」とホコ・ヤグラのトラック（D128。どちらのチームが進めたかを場面の初めと終わりで比べる）。自分のデス・キル・スペシャルやチームの決め手を確かめるときに使う' }
      },
      required: ['id', 'times'], additionalProperties: false
    }
  },
  {
    name: 'get_analysis',
    description: '試合の検出の根拠を返す: ルール/マッチタイプをどう決めたか（ソフトの読み・出どころ・YOLO との食い違い mode_guess/yolo_disagree）、タイマーの位置 hud_layout（トリカラは tricolor）、「のこり」が読めた割合 count_evidence、カウントの推移、デス/キル（from〜to の秒で絞れる）。ルールの誤判定やカウントの読み違いを調べるときに使う。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, from: { type: 'number', description: 'バトル開始からの秒（始め）' }, to: { type: 'number', description: 'バトル開始からの秒（終わり）' } }, required: ['id'], additionalProperties: false }
  },
  {
    name: 'get_corrections',
    description: '人が訂正した試合の「ソフトの読み（訂正前）→ 人の値（訂正後）」を返す（ルール・マッチタイプ・ステージ・勝敗・K+A・デス・カウント）と、誤検出（✗）・見逃し（追加）の時刻。検出を直す材料。id を省くと、訂正のある試合・要修正の試合を新しい順に返す。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '省略すると訂正のある試合の一覧' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: '既定 20' } }, additionalProperties: false }
  },
  {
    name: 'get_reference',
    description: 'スプラトゥーン3の資料（docs/knowledge の md）を返す。ステージ名・ブキ名・ステージ別の数値（ヤグラのカンモン、エリアの数など）・ブキのサブ/スペシャル・ルール仕様・流れが変わる観点は、記憶で書かずに必ずここから引く。name を渡すと、その名前を含む表の行だけ（見出しと表の頭つき）を返すのでトークンが少なくて済む。ブキの射程・塗り・役割・立ち回りは weapon_dict、ステージの地形・ルールごとの考え方・よく使う場所は stage_dict、スペシャルの使い方・相手に使われたときの対処は special_dict で、試合に出たブキ・ステージ・スペシャルの分だけ name で引く。対象はスプラトゥーン3だけ。',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', enum: ['stages', 'weapons', 'weapon_dict', 'stage_dict', 'special_dict', 'spec', 'turning_points', 'auto_rules', 'self_events', 'explain_lessons', 'index'], description: 'stages＝全ステージ×ルール、weapons＝全メインブキとサブ/スペシャル、weapon_dict＝ブキ辞書（name にブキ名か系統名。省くと系統の一覧）、stage_dict＝ステージ辞書（name にステージ名。省くと一覧）、special_dict＝スペシャル辞書（name にスペシャル名かブキ名。省くと一覧）、spec＝基本仕様・ルール、turning_points＝流れが変わる観点、auto_rules＝自動判定の決まり、self_events＝自分のデス・キル・スペシャルを画面のどこで見分けるか、explain_lessons＝解説動画で間違えたこと、index＝資料の目次' },
        name: { type: 'string', description: 'ステージ名・ブキ名など。含む行だけを返す（例: チョウザメ造船、スプラシューター）。stage_dict ではそのステージのファイル全体' }
      },
      required: ['topic'], additionalProperties: false
    }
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
  },
  {
    name: 'list_explain_candidates',
    description: '自分専用の解説動画にする試合の候補を返す。録画のある自分の試合を新しい順に limit 件見て、流れが大きく変わった場面（良い・悪い）の大きさ teach_score の高い順に top 件。場面の選び方は手元のルール（AI なし）。解説動画を作るときに最初に呼ぶ。',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, description: '見る試合の数。既定 20' }, top: { type: 'integer', minimum: 1, maximum: 20, description: '返す候補の数。既定 5' } }, additionalProperties: false }
  },
  {
    name: 'get_explain_package',
    description: '解説動画の素材を返す: 試合の情報、動画に使う場面 2〜3 個（向き・きっかけ・事実 facts・見立ての下書き assess・切り出し範囲 clip）、見立ての根拠になる資料の行（knowledge）、台本の書き方、そして場面ごとのコマの一覧の画像（切り出し範囲を 12 等分、4×3）。facts と assess は録画を見ずに数字から作った下書きで、ずれることがある。必ずコマの一覧を見て（細かいところは get_frames）、映像で確かめたことを台本の seen に書き、映像を正として台本を書いて save_explain_script で保存する。動画を作り始めた後は、作成の状態（video）も返す。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '試合の id（list_explain_candidates から）' } }, required: ['id'], additionalProperties: false }
  },
  {
    name: 'save_explain_script',
    description: '解説動画の台本を保存する（ai-export/explain/<試合ID>/script.json）。形は get_explain_package の script_guide のとおり。場面ごとの seen（映像で確かめたこと）が空・場面の id が素材とそろわない・語尾に「のだ」がある・試合の勝敗を分けた前提（macro）が無い・指摘のある場面でその後の動きの確かめ（followup）が無い・文に何秒の出来事か（at）が無い・at が映像で確かめた時刻でない・倒した／やられた等を言う文の時刻にその確かめが無い・これまでの解説と比べた新しい気づき（novelty）が無い、などは、理由つきのエラーで保存しない。保存したら make_explain_video で動画にする。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '試合の id' },
        script: { type: 'object', description: '{ intro:[{ text, at }], scenes:[{ id, seen:[{ t, text }], checks, narration:[{ text, at: 秒 か [始め, 終わり] }], take:[文], focus: 秒, telop, skip? }], summary:{ points:[…], narration:[文] }, macro, weapon, novelty }。at は文で話す出来事が映る秒（D137）' }
      },
      required: ['id', 'script'], additionalProperties: false
    }
  },
  {
    name: 'make_explain_video',
    description: '解説動画（mp4）を、この PC で作り始める。save_explain_script で保存した台本が要る（映像を見て書いた台本だけで作る）。読み上げはずんだもん（VOICEVOX）。VOICEVOX が起動していなければ入っているエンジンを起動し、入っていなければ失敗する（video.error に公式サイトの案内が出る）。作成は裏で進み（1〜2 分）、すぐ戻る。できたかどうかと出力先は get_explain_package の video で確かめる。出力先は録画と同じフォルダの「解説」フォルダ。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '試合の id' }, tts: { type: 'string', enum: ['voicevox', 'sapi', 'none'], description: '読み上げ。既定 voicevox（ずんだもん）。sapi・none は確かめ用' } }, required: ['id'], additionalProperties: false }
  }
];

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function explainTool(name, args) {
  const ex = await loadExplain(), dir = exportDir();
  if (name === 'list_explain_candidates') {
    const lim = Math.max(1, Math.min(100, Math.floor(+args.limit) || 20)), top = Math.max(1, Math.min(20, Math.floor(+args.top) || 5));
    const rows = await ex.candidates(loadRecords(), { limit: lim, top });
    return text(pretty({ count: rows.length, candidates: rows, note: rows.length ? '次は get_explain_package に id を渡す。teach_score は手元のルールでの目安（検出はずれることがある）。' : '録画のある自分の試合で、流れが変わった場面が 2 つ以上ある試合がありません（直近の試合）。limit を増やすと古い試合も見ます。' }));
  }
  const r = needRecord(args.id), wd = ex.workDirOf(r.id, dir);
  if (name === 'get_explain_package') {
    const pkg = await ex.buildPackage(r);
    if (ex.hasVideo(r)) await ex.withSheets(r, pkg, { exportDir: dir, workDir: wd, ffmpeg: findFfmpeg() });
    let st = ex.readStatus(r.id, dir);
    if (st && st.state === 'rendering' && st.pid && !pidAlive(st.pid)) st = { ...st, state: 'failed', error: '作成の途中で止まりました（ログ: render.log）' };
    const content = [{ type: 'text', text: pretty({ ...pkg, video_file: ex.hasVideo(r) ? r.video.path : null, script_saved: fs.existsSync(path.join(wd, 'script.json')), video: st, script_guide: ex.SCRIPT_GUIDE }) }];
    // D137: できた動画の照らし合わせ（文ごとに、話す出来事の瞬間のコマ）
    if (st && st.state === 'done' && st.verify) for (const [i, f] of (st.verify.sheets || []).entries()) {
      try { content.push({ type: 'text', text: `できた動画の照らし合わせ ${i + 1} 枚目（${st.verify.how}）` }, { type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: 'image/jpeg' }); } catch { /* 読めなければ文字だけ */ }
    }
    for (const s of pkg.scenes) if (s.sheet) {
      try { content.push({ type: 'text', text: `場面 ${s.id} のコマの一覧（${s.sheet.layout}。時刻: ${s.sheet.times.join(', ')} 秒）` }, { type: 'image', data: fs.readFileSync(s.sheet.file).toString('base64'), mimeType: 'image/jpeg' }); } catch { /* 読めなければ文字だけ */ }
    }
    return { content };
  }
  if (name === 'save_explain_script') {
    const pkg = await ex.buildPackage(r);
    if (pkg.scenes.length < 2) return fail('この試合では流れが変わった場面が 2 つ見つからないので、解説動画にできません');
    let sc; try { sc = ex.normalizeScript(args.script, pkg); } catch (e) { return fail(`台本を保存しませんでした: ${e.message}`); }
    fs.mkdirSync(wd, { recursive: true }); fs.writeFileSync(path.join(wd, 'script.json'), JSON.stringify(sc, null, 1));
    return text(pretty({ saved: path.join(wd, 'script.json'), scenes: sc.scenes.length, sentences: sc.intro.length + sc.scenes.reduce((a, s) => a + s.narration.length + s.take.length, 0) + sc.summary.narration.length, next: 'make_explain_video で動画にする' }));
  }
  if (name === 'make_explain_video') {
    if (!ex.hasVideo(r)) return fail(videoState(r).reason || 'この試合の録画が見つかりません');
    if (!fs.existsSync(path.join(wd, 'script.json'))) return fail('台本がありません。get_explain_package でコマの一覧を見て、映像で確かめたこと（seen）つきの台本を save_explain_script で保存してから作ってください');
    const st = ex.readStatus(r.id, dir);
    if (st && st.state === 'rendering' && st.pid && pidAlive(st.pid)) return text(pretty({ state: 'rendering', started: st.started, note: 'すでに作成中です。get_explain_package の video で確かめてください' }));
    fs.mkdirSync(wd, { recursive: true });
    const logf = path.join(wd, 'render.log'), fd = fs.openSync(logf, 'w');
    const a = [path.join(HERE, 'explain_video.mjs'), '--id', r.id, '--export-dir', dir];
    if (args.tts) a.push('--tts', String(args.tts));
    const p = spawn(process.execPath, a, { detached: true, windowsHide: true, stdio: ['ignore', fd, fd], env: process.env });
    p.unref(); fs.closeSync(fd);
    return text(pretty({ state: 'started', pid: p.pid, script: '保存した台本', log: logf, note: '1〜2 分かかります。できたら get_explain_package の video.state が done になり、video.out に mp4 の場所が出ます。' }));
  }
  return null;
}

async function callTool(name, args = {}) {
  try {
    if (name === 'get_summary') {
      const aggregate = await loadAggregate();
      const out = aggregate(loadRecords(), { window: args.window || null, rule: args.rule || null, stage: args.stage || null });
      return text(NOTE + '\n' + pretty(out));
    }
    if (name === 'list_matches') {
      const lim = Math.max(1, Math.min(50, Number.isFinite(+args.limit) && args.limit ? Math.floor(+args.limit) : 10));
      const rows = loadRecords().filter(r => (!args.rule || r.rule === args.rule) && (!args.stage || r.stage === args.stage) && (!args.result || r.result === args.result))
        .sort((a, b) => ms(b) - ms(a)).slice(0, lim)
        .map(r => ({ id: r.id, created: r.created, rule: r.rule, stage: r.stage, result: r.result, battle_sec: r.battle_sec, ka: r.ka, deaths: Array.isArray(r.deaths) ? r.deaths.length : null, first_death: r.first_death, fix: r.fix }));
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
      if (args.zoom != null && !ZOOMS[args.zoom]) return fail(`zoom は ${Object.keys(ZOOMS).join(' / ')} のどれかです`);
      const zoom = args.zoom || null;
      const content = [], errs = [];
      for (const t of times) {
        const pos = t + off;
        if (pos < 0) { errs.push(`${t} 秒: 録画の開始より前です（録画内の位置 ${pos.toFixed(1)} 秒）`); continue; }
        const g = await grabFrame(st.v.path, pos, width, zoom);
        if (!g.ok) { errs.push(`${t} 秒（録画内 ${pos.toFixed(1)} 秒）: ${g.reason}`); continue; }
        content.push({ type: 'text', text: `${base === 'battle' ? 'バトル開始から' : '録画の先頭から'} ${t} 秒（録画内 ${pos.toFixed(1)} 秒）${zoom ? `・拡大: ${ZOOMS[zoom].what}` : ''}` });
        content.push({ type: 'image', data: g.buf.toString('base64'), mimeType: 'image/jpeg' });
      }
      if (!content.length) return fail(errs.join('\n'));
      if (errs.length) content.push({ type: 'text', text: '取れなかったコマ:\n' + errs.join('\n') });
      return { content };
    }
    if (name === 'get_analysis') {
      const r = needRecord(args.id), from = Number.isFinite(num(args.from)) ? num(args.from) : -Infinity, to = Number.isFinite(num(args.to)) ? num(args.to) : Infinity;
      if (!r.diag) return fail('この試合の書き出しには検出の根拠がありません（古い書き出しです）。InkGraph を起動すると更新されます。');
      const deaths = Array.isArray(r.death_ctx) && r.death_ctx.length ? r.death_ctx.filter(d => inRange(d.t, from, to)) : (r.deaths || []).filter(t => inRange(t, from, to)).map(t => ({ t }));
      return text(pretty({ id: r.id, created: r.created, rule: r.rule, match_type: r.match_type, stage: r.stage, battle_sec: r.battle_sec, diag: r.diag, count_series_columns: ['バトル開始からの秒', '自チームのカウント', '相手のカウント'], count_series: (r.count_series || []).filter(x => inRange(x[0], from, to)), deaths, kills: (r.kills || []).filter(t => inRange(t, from, to)), tags: r.tags }));
    }
    if (name === 'get_corrections') {
      const recs = loadRecords();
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
      if (args.topic === 'special_dict') return specialDict(q0);
      const file = REF_FILES[args.topic];
      if (!file) return fail(`topic は ${[...Object.keys(REF_FILES), 'weapon_dict', 'stage_dict', 'special_dict'].join(' / ')} のどれかです`);
      const md = readKnowledge(file);
      if (md == null) return fail(`資料 ${file} が見つかりません（knowledge フォルダがありません）`);
      const q = typeof args.name === 'string' ? args.name.trim() : '';
      if (!q) return text(md);
      const rows = pickRows(md, q);
      return rows ? text(`${file} のうち「${q}」を含む行:\n${rows}`) : text(`${file} の表に「${q}」を含む行はありません。表記ゆれなら topic だけで全体を見てください（資料はスプラトゥーン3だけ）。`);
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
    if (['list_explain_candidates', 'get_explain_package', 'save_explain_script', 'make_explain_video'].includes(name)) return await explainTool(name, args || {});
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
