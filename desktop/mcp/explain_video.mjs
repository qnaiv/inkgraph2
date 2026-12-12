// 解説動画の最小の流れ（D117）: 試合を選ぶ → 流れが変わった場面を 2〜3 個 → 台本 → 字幕と読み上げつきの mp4。
// 場面選びと定型文は turning_points.js（AI なし）。Claude が台本（script.json）を書けばそれを、無ければ定型文をそのまま読む。
// 動画化は ffmpeg（InkGraph 同梱）、読み上げは VOICEVOX（起動していれば）→ Windows の音声合成（SAPI）→ 音なし（字幕だけ）の順に使う。
// 依存ゼロ（Node 18 以上。Electron の ELECTRON_RUN_AS_NODE でも動く）。MCP サーバー（server.mjs）からも読み込まれる。
//
// コマンド（録画のある PC で）:
//   node desktop/mcp/explain_video.mjs --pick                 解説に向く試合の候補（直近 20 試合から）
//   node desktop/mcp/explain_video.mjs --id best --package    場面と定型文（Claude に渡す素材）を書くだけ
//   node desktop/mcp/explain_video.mjs --id best              mp4 を作る（台本があれば使う）
//   オプション: --id <試合ID|best> --script <台本.json> --out <mp4> --tts auto|voicevox|sapi|none --speaker <VOICEVOX の話者 ID> --export-dir <ai-export>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPT_FORMAT = 1;
export const DEFAULTS = { tts: 'auto', speaker: 3, voicevox: 'http://127.0.0.1:50021', speed: 1.15, width: 1280, height: 720, fps: 30, gameVolume: 0.3 };
// VOICEVOX の話者 ID → クレジットの名前（動画の最後に「VOICEVOX:名前」を出す。利用規約で必要）
const VOICEVOX_NAMES = { 2: '四国めたん', 3: 'ずんだもん', 8: '春日部つむぎ', 13: '青山龍星', 14: '冥鳴ひまり' };

// ---- 場所 ----
export function exportDir() {
  if (process.env.INKGRAPH_AI_EXPORT_DIR) return process.env.INKGRAPH_AI_EXPORT_DIR;
  const ad = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const cand = [path.join(ad, 'InkGraph', 'ai-export'), path.join(ad, 'inkgraph-desktop', 'ai-export')];
  return cand.find(d => fs.existsSync(path.join(d, 'records.json'))) || cand[0];
}
const safeId = id => String(id).replace(/[^0-9A-Za-z_]/g, '_').slice(0, 120);
export const workDirOf = (id, dir = exportDir()) => path.join(dir, 'explain', safeId(id));

let tpPromise = null;
export function loadTP() {
  if (!tpPromise) tpPromise = (async () => {
    for (const p of [path.join(HERE, 'turning_points.js'), path.join(HERE, '..', '..', 'web', 'src', 'turning_points.js')]) if (fs.existsSync(p)) return import(pathToFileURL(p).href);
    throw new Error('turning_points.js が見つかりません');
  })();
  return tpPromise;
}
export function loadRecords(dir = exportDir()) {
  const f = path.join(dir, 'records.json');
  if (!fs.existsSync(f)) throw new Error(`records.json がありません（InkGraph のデスクトップ版で試合を保存すると書き出されます）: ${f}`);
  const r = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!Array.isArray(r)) throw new Error('records.json の形が違います');
  return r;
}
export const hasVideo = r => !!(r && r.video && r.video.path && Number.isFinite(r.video.battle_start_pos) && fs.existsSync(r.video.path));

// ---- 素材（Claude に渡すもの） ----
/** 候補: 録画のある自分の試合から、解説に向く順 */
export async function candidates(records, { limit = 20, top = 5, needVideo = true } = {}) {
  const tp = await loadTP();
  return tp.pickMatches(records, { limit, top, filter: needVideo ? hasVideo : null });
}
/** 試合 1 件の素材: 試合の情報と、動画に使う場面（定型文・事実・切り出し範囲）。数百〜千字程度 */
export async function buildPackage(r) {
  const tp = await loadTP();
  const all = tp.turningPoints(r), scenes = tp.pickVideoScenes(all);
  const strip = ({ score, conf, ...s }) => ({ ...s, score });
  return {
    format: SCRIPT_FORMAT, id: r.id,
    match: { created: r.created, rule: r.rule, stage: r.stage, result: r.result, battle_sec: r.battle_sec, ka: r.ka, deaths: Array.isArray(r.deaths) ? r.deaths.length : null, fix: r.fix },
    teach_score: all.teach_score, has_downs: all.has_downs, flow: all.flow, overtime: all.overtime,
    scenes: scenes.map(strip),
    view_names: Object.fromEntries([...new Set(scenes.flatMap(s => s.views))].map(v => [v, tp.VIEW_NAMES[v]])),
    note: '時刻はバトル開始からの秒。text は定型文（台本の元）。facts の値だけが事実。has_downs=false の書き出しは味方・敵のやられ時刻が無く、自分のデス・キルとカウントだけで選んでいる。検出はずれることがある（reviewed=false は人が確認していない）。'
  };
}
/** 台本の決まり（Claude に見せる） */
export const SCRIPT_GUIDE = [
  '台本（script）の形: { "title": "40字以内", "intro": ["文"]（0〜2文）, "scenes": [{ "id": "s1", "caption": "30字以内の見出し", "narration": ["文", …]（1〜5文） }], "summary": { "points": ["40字以内"]（1〜3個）, "narration": ["文"]（1〜3文） } }',
  'scenes の id は素材の scenes と同じものを、同じ順で全部。1 文は 80 字以内。読み上げるので、記号・英字・カッコを避け、話し言葉にする。',
  '事実は素材の facts・text・試合の情報だけを使い、足さない。位置・塗りなど素材に無いことは、録画のコマを見て確かめた場合だけ一言足す。原因は断定せず、観察と問いにとどめる。',
  'ブキ名・ステージ名は get_reference の資料の表記に合わせる。全体で 1〜2 分（全部で 20 文前後）に収める。'
].join('\n');
const clampStr = (s, n) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, n);
const strList = (a, max, n) => (Array.isArray(a) ? a : []).map(x => clampStr(x, n)).filter(Boolean).slice(0, max);
/** 台本を確かめて整える。合わなければ Error（理由つき） */
export function normalizeScript(script, pkg) {
  if (!script || typeof script !== 'object') throw new Error('台本がオブジェクトではありません');
  const ids = pkg.scenes.map(s => s.id), got = Array.isArray(script.scenes) ? script.scenes : [];
  const scenes = ids.map(id => {
    const s = got.find(x => x && x.id === id);
    if (!s) throw new Error(`台本に場面 ${id} がありません（素材の場面: ${ids.join(', ')}）`);
    const narration = strList(s.narration, 5, 120);
    if (!narration.length) throw new Error(`場面 ${id} の narration が空です`);
    return { id, caption: clampStr(s.caption, 30), narration };
  });
  const extra = got.filter(x => x && !ids.includes(x.id)).map(x => x.id);
  if (extra.length) throw new Error(`素材に無い場面があります: ${extra.join(', ')}`);
  const sm = script.summary || {};
  return { format: SCRIPT_FORMAT, id: pkg.id, title: clampStr(script.title, 40), intro: strList(script.intro, 2, 120), scenes, summary: { points: strList(sm.points, 3, 40), narration: strList(sm.narration, 3, 120) } };
}
/** 台本が無いときの台本（定型文をそのまま読む） */
export function defaultScript(pkg) {
  const n = pkg.scenes.length;
  return {
    format: SCRIPT_FORMAT, id: pkg.id, title: '',
    intro: [`この試合で流れが大きく変わった場面を、${n} つ振り返ります。`],
    scenes: pkg.scenes.map(s => ({ id: s.id, caption: s.text[0].replace(/^\d+:\d\d /, '').replace(/^(良い|悪い)流れ：/, ''), narration: s.text.slice(1).filter(x => x && !x.startsWith('※')) })),
    summary: { points: ['最初に落ちたのは誰か', '人数差がカウントにつながったか'], narration: ['見るポイントは、最初に落ちたのが誰か、そのあと人数差がカウントにつながったか、です。'] }
  };
}

// ---- 読み上げ ----
function wavInfo(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('WAV ではありません');
  let p = 12, fmt = null, data = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4); let size = buf.readUInt32LE(p + 4);
    if (id === 'data' && (size === 0 || size === 0xFFFFFFFF || p + 8 + size > buf.length)) size = buf.length - p - 8;
    if (id === 'fmt ') fmt = buf.subarray(p + 8, p + 8 + size);
    if (id === 'data') { data = buf.subarray(p + 8, p + 8 + size); break; }
    p += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV の fmt/data がありません');
  const ch = fmt.readUInt16LE(2), rate = fmt.readUInt32LE(4), byteRate = fmt.readUInt32LE(8), align = fmt.readUInt16LE(12), bits = fmt.readUInt16LE(14);
  return { fmt: Buffer.from(fmt), data, ch, rate, byteRate, align, bits, dur: data.length / byteRate };
}
function wavFrom(fmt, data) {
  const h = Buffer.alloc(12 + 8 + fmt.length + 8);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(fmt.length, 16); fmt.copy(h, 20);
  h.write('data', 20 + fmt.length, 'ascii'); h.writeUInt32LE(data.length, 24 + fmt.length);
  return Buffer.concat([h, data]);
}
function silentFmt() { const f = Buffer.alloc(16); f.writeUInt16LE(1, 0); f.writeUInt16LE(1, 2); f.writeUInt32LE(24000, 4); f.writeUInt32LE(48000, 8); f.writeUInt16LE(2, 12); f.writeUInt16LE(16, 14); return f; }
const silence = (info, sec) => Buffer.alloc(Math.round(sec * info.byteRate / info.align) * info.align);

async function voicevoxUp(base) {
  try { const c = new AbortController(); const t = setTimeout(() => c.abort(), 1500); const r = await fetch(`${base}/version`, { signal: c.signal }); clearTimeout(t); return r.ok; } catch { return false; }
}
async function voicevoxSay(text, { voicevox, speaker, speed }) {
  const q = await fetch(`${voicevox}/audio_query?text=${encodeURIComponent(text)}&speaker=${speaker}`, { method: 'POST' });
  if (!q.ok) throw new Error(`VOICEVOX audio_query ${q.status}`);
  const query = await q.json(); query.speedScale = speed;
  const s = await fetch(`${voicevox}/synthesis?speaker=${speaker}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query) });
  if (!s.ok) throw new Error(`VOICEVOX synthesis ${s.status}`);
  return Buffer.from(await s.arrayBuffer());
}
const SAPI_PS1 = [
  'param([string]$jobs)',
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  "$v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ja-JP' } | Select-Object -First 1",
  "if (-not $v) { Write-Output 'NO_JA_VOICE'; exit 3 }",
  '$s.SelectVoice($v.VoiceInfo.Name)',
  '$s.Rate = 1',
  '$list = Get-Content -Raw -Encoding UTF8 $jobs | ConvertFrom-Json',
  'foreach ($j in $list) { $s.SetOutputToWaveFile($j.out); $s.Speak($j.text) }',
  '$s.SetOutputToNull(); $s.Dispose()'
].join('\r\n');
function run(cmd, args, opts = {}) {
  return new Promise(resolve => {
    let out = '', err = '', p;
    try { p = spawn(cmd, args, { windowsHide: true, ...opts }); } catch (e) { return resolve({ code: -1, out, err: e.message }); }
    p.stdout && p.stdout.on('data', d => { out += d; }); p.stderr && p.stderr.on('data', d => { err += d; });
    p.on('error', e => resolve({ code: -1, out, err: e.message }));
    p.on('close', code => resolve({ code, out, err }));
  });
}
async function sapiSayAll(texts, wd) {
  const ps1 = path.join(wd, 'tts_sapi.ps1'), jobs = path.join(wd, 'tts_jobs.json');
  fs.writeFileSync(ps1, SAPI_PS1, 'ascii');
  const list = texts.map((text, i) => ({ text, out: path.join(wd, `tts_${i}.wav`) }));
  fs.writeFileSync(jobs, JSON.stringify(list), 'utf8');
  const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, jobs]);
  if (r.code !== 0) throw new Error(r.out.includes('NO_JA_VOICE') ? 'Windows に日本語の音声（ja-JP）が入っていません' : `Windows の音声合成に失敗しました: ${(r.err || r.out).trim().slice(-300)}`);
  return list.map(j => fs.readFileSync(j.out));
}
/** 文の一覧 → 文ごとの WAV。engine を決めて返す */
export async function synthesize(texts, wd, opt, log = () => {}) {
  const want = opt.tts || 'auto';
  if (want === 'voicevox' || want === 'auto') {
    if (await voicevoxUp(opt.voicevox)) {
      const out = []; for (const t of texts) out.push(await voicevoxSay(t, opt));
      return { engine: 'voicevox', wavs: out.map(wavInfo) };
    }
    if (want === 'voicevox') throw new Error(`VOICEVOX に繋がりません（${opt.voicevox}）。VOICEVOX を起動してください`);
    log('VOICEVOX が起動していないので、ほかの読み上げを使います');
  }
  if ((want === 'sapi' || want === 'auto') && process.platform === 'win32') {
    try { return { engine: 'sapi', wavs: (await sapiSayAll(texts, wd)).map(wavInfo) }; }
    catch (e) { if (want === 'sapi') throw e; log(`${e.message}。読み上げなし（字幕だけ）で作ります`); }
  }
  // 音なし: 文の長さから表示時間を決める（1 字 0.14 秒、最低 1.8 秒）
  const fmt = silentFmt(), info = { byteRate: 48000, align: 2 };
  return { engine: 'none', wavs: texts.map(t => wavInfo(wavFrom(fmt, silence(info, Math.max(1.8, [...t].length * 0.14))))) };
}
/** 文の WAV をつなぐ（間に gap 秒）→ { buf, dur, parts:[{start, dur}] } */
function joinWavs(wavs, gap = 0.3) {
  if (!wavs.length) { const fmt = silentFmt(); return { buf: wavFrom(fmt, silence({ byteRate: 48000, align: 2 }, 0.5)), dur: 0.5, parts: [] }; }
  const f = wavs[0], chunks = [], parts = []; let t = 0;
  wavs.forEach((w, i) => {
    if (!w.fmt.equals(f.fmt)) throw new Error('読み上げの音声の形式がそろっていません');
    parts.push({ start: t, dur: w.dur }); chunks.push(w.data); t += w.dur;
    if (i < wavs.length - 1) { const s = silence(f, gap); chunks.push(s); t += gap; }
  });
  return { buf: wavFrom(f.fmt, Buffer.concat(chunks)), dur: t, parts };
}

// ---- 字幕（ASS） ----
const tc = s => { const c = Math.max(0, Math.round(s * 100)); const h = Math.floor(c / 360000), m = Math.floor(c / 6000) % 60, ss = Math.floor(c / 100) % 60, cs = c % 100; return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cs).padStart(2, '0')}`; };
/** 字幕の折り返し（libass は空白でしか折り返さないので、日本語は自分で折る）。句読点の後ろを優先 */
export function wrapJa(text, max = 26) {
  const out = []; let line = '', w = 0, strong = -1, weak = -1;
  const width = str => [...str].reduce((a, c) => a + (/[\x20-\x7e]/.test(c) ? 0.55 : 1), 0);
  for (const ch of String(text)) {
    line += ch; w += width(ch);
    if (/[、。！？!?）」]/.test(ch)) strong = line.length; else if (/\s/.test(ch)) weak = line.length;
    if (w >= max) {
      const near = b => b > 0 && line.length - b <= 9;
      const cut = near(strong) ? strong : near(weak) ? weak : line.length;
      out.push(line.slice(0, cut).trim()); line = line.slice(cut); w = width(line); strong = weak = -1;
    }
  }
  if (line.trim()) out.push(line.trim());
  return out.join('\n');
}
const esc = s => String(s).replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝').replace(/\r?\n/g, '\\N');
function ass(font, events) {
  const st = (name, size, primary, outline, back, bold, border, ol, align, ml, mr, mv) => `Style: ${name},${font},${size},${primary},&H000000FF,${outline},${back},${bold},0,0,0,100,100,0,0,${border},${ol},0,${align},${ml},${mr},${mv},1`;
  return ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1280', 'PlayResY: 720', 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    st('Sub', 40, '&H00FFFFFF', '&H00000000', '&H80000000', -1, 1, 3, 2, 70, 70, 34),
    st('TagGood', 30, '&H00FFFFFF', '&H00307A1E', '&H00307A1E', -1, 3, 8, 7, 28, 28, 24),
    st('TagBad', 30, '&H00FFFFFF', '&H002A2AB8', '&H002A2AB8', -1, 3, 8, 7, 28, 28, 24),
    st('Mark', 36, '&H0000E1FF', '&H00000000', '&H80000000', -1, 1, 4, 8, 20, 20, 90),
    st('Title', 54, '&H00FFFFFF', '&H00000000', '&H00000000', -1, 1, 2, 5, 60, 60, 0),
    st('Body', 34, '&H00FFFFFF', '&H00000000', '&H00000000', 0, 1, 2, 7, 120, 120, 0),
    st('Small', 24, '&H00C8C8C8', '&H00000000', '&H00000000', 0, 1, 1, 3, 30, 30, 20),
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events.map(e => `Dialogue: 0,${tc(e.s)},${tc(e.e)},${e.style},,0,0,${e.mv ?? 0},,${e.pos ? `{\\pos(${e.pos[0]},${e.pos[1]})}` : ''}${esc(e.text)}`), ''].join('\n');
}

// ---- ffmpeg ----
export function findFfmpeg(dir = exportDir()) {
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { /* 無い */ }
  const cand = [process.env.INKGRAPH_FFMPEG, cfg.ffmpeg];
  try { cand.push(createRequire(path.join(HERE, '..', 'package.json'))('ffmpeg-static')); } catch { /* 開発用の依存が無い */ }
  const la = process.env.LOCALAPPDATA; if (la) cand.push(path.join(la, 'Programs', 'InkGraph', 'resources', 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'));
  for (const c of cand) if (c && fs.existsSync(c)) return c;
  return 'ffmpeg';
}
async function ffmpegCaps(ff) {
  const f = await run(ff, ['-hide_banner', '-filters']), e = await run(ff, ['-hide_banner', '-encoders']);
  if (f.code === -1) throw new Error(`ffmpeg を起動できません（${ff}）: ${f.err}`);
  const venc = /\blibx264\b/.test(e.out) ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'] : /\bh264_mf\b/.test(e.out) ? ['-c:v', 'h264_mf', '-b:v', '5M'] : ['-c:v', 'mpeg4', '-q:v', '3'];
  return { subs: /\ssubtitles\s/.test(f.out), venc };
}
async function hasAudio(ff, file) { const r = await run(ff, ['-hide_banner', '-i', file]); return /Stream #.*Audio:/.test(r.err); }
async function ffmpeg(ff, args, cwd) {
  const r = await run(ff, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd });
  if (r.code !== 0) throw new Error(`ffmpeg が失敗しました: ${(r.err || '').trim().split('\n').slice(-3).join(' / ')}`);
}

/**
 * mp4 を作る。pkg は buildPackage、script は normalizeScript 済み（無ければ defaultScript）。
 * 返り値: { out, engine, duration, warnings }
 */
export async function render(r, pkg, script, opt = {}, log = () => {}) {
  const o = { ...DEFAULTS, ...opt }, warnings = [], warn = m => { warnings.push(m); log('注意: ' + m); };
  if (!hasVideo(r)) throw new Error('この試合の録画が見つかりません（録画のある PC で、録画を動かしていない状態で実行してください）');
  const wd = o.workDir || workDirOf(r.id, o.exportDir); fs.mkdirSync(wd, { recursive: true });
  const ff = o.ffmpeg || findFfmpeg(o.exportDir), caps = await ffmpegCaps(ff);
  if (!caps.subs) warn('この ffmpeg は字幕（libass）に対応していないので、字幕なしで作ります');
  const font = o.font || (process.platform === 'win32' ? 'Meiryo' : 'Noto Sans CJK JP');
  const W = o.width, H = o.height, FPS = o.fps;
  const vfit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}`;
  const AF = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
  const enc = [...caps.venc, '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];
  const LEAD = 0.6;

  // 読み上げ（全部の文をまとめて合成）
  const blocks = [script.intro.length ? script.intro : [''], ...script.scenes.map(s => s.narration), script.summary.narration];
  const flat = blocks.flatMap(b => b.filter(Boolean));
  const syn = await synthesize(flat, wd, o, log); let k = 0;
  const voiced = blocks.map(b => joinWavs(b.filter(Boolean).map(() => syn.wavs[k++])));
  const credit = syn.engine === 'voicevox' ? `VOICEVOX:${VOICEVOX_NAMES[o.speaker] || `話者${o.speaker}`}` : '';
  if (syn.engine === 'none') warn('読み上げなし（字幕だけ）で作りました');

  const segs = [], audioIn = await hasAudio(ff, r.video.path), m = pkg.match;
  const when = m.created ? new Date(m.created).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const head = [when, m.rule, m.stage, m.result === 'WIN' ? '勝ち' : m.result === 'LOSE' ? '負け' : ''].filter(Boolean).join('  ');
  const subsOf = (parts, texts) => parts.map((p, i) => ({ s: LEAD + p.start, e: LEAD + p.start + p.dur + 0.25, style: 'Sub', text: wrapJa(texts[i]) }));
  const sf = name => (caps.subs ? `,subtitles=f=${name}` : '');

  // 1) タイトル
  { const v = voiced[0], D = Math.max(3.5, LEAD + v.dur + 0.8), texts = script.intro.filter(Boolean);
    fs.writeFileSync(path.join(wd, 'n0.wav'), v.buf);
    fs.writeFileSync(path.join(wd, 'seg0.ass'), ass(font, [
      { s: 0, e: D, style: 'Title', text: script.title || 'この試合の流れが変わった場面', pos: [W / 2, 300] },
      { s: 0, e: D, style: 'Body', text: head, pos: [W / 2 - 300, 380] },
      { s: 0, e: D, style: 'Body', text: `場面 ${script.scenes.length} つ`, pos: [W / 2 - 300, 430] },
      ...subsOf(v.parts, texts)]));
    await ffmpeg(ff, ['-f', 'lavfi', '-i', `color=c=0x14142a:s=${W}x${H}:r=${FPS}:d=${D.toFixed(2)}`, '-i', 'n0.wav',
      '-filter_complex', `[0:v]null${sf('seg0.ass')}[v];[1:a]${AF},adelay=${Math.round(LEAD * 1000)}:all=1,apad[a]`, '-map', '[v]', '-map', '[a]', ...enc, '-t', D.toFixed(2), 'seg0.mp4'], wd);
    segs.push({ file: 'seg0.mp4', dur: D }); log(`タイトル ${D.toFixed(1)} 秒`); }

  // 2) 場面
  for (let i = 0; i < script.scenes.length; i++) {
    const sc = script.scenes[i], ps = pkg.scenes.find(s => s.id === sc.id), v = voiced[i + 1], n = i + 1;
    const clipLen = ps.clip[1] - ps.clip[0], D = Math.max(clipLen, LEAD + v.dur + 0.8), pad = Math.max(0, D - clipLen) + 0.2;
    const pos = r.video.battle_start_pos + ps.clip[0];
    const tag = `${ps.dir === 'good' ? '良い流れ' : '悪い流れ'}  ${n}/${script.scenes.length}  ${sc.caption}`;
    const ev = [{ s: 0, e: D, style: ps.dir === 'good' ? 'TagGood' : 'TagBad', text: tag }, ...subsOf(v.parts, sc.narration)];
    if (ps.trigger) { const tr = ps.trigger.t - ps.clip[0]; if (tr >= 0 && tr < clipLen) ev.push({ s: Math.max(0, tr - 0.5), e: tr + 2.5, style: 'Mark', text: `▼ きっかけ ${ps.trigger.kind === 'own_death' ? '（あなたのデス）' : ps.trigger.kind === 'own_kill' ? '（あなたのキル）' : ps.trigger.kind === 'ally_down' ? '（味方がやられた）' : '（敵がやられた）'}` }); }
    // バトル内の時刻（右下）
    ev.push({ s: 0, e: clipLen, style: 'Small', text: `試合 ${Math.floor(ps.clip[0] / 60)}:${String(Math.round(ps.clip[0] % 60)).padStart(2, '0')}〜` });
    fs.writeFileSync(path.join(wd, `n${n}.wav`), v.buf);
    fs.writeFileSync(path.join(wd, `seg${n}.ass`), ass(font, ev));
    const ga = audioIn ? `[0:a]${AF},volume=${o.gameVolume},apad[ga]` : `anullsrc=r=48000:cl=stereo[ga]`;
    await ffmpeg(ff, ['-ss', pos.toFixed(2), '-t', clipLen.toFixed(2), '-i', r.video.path, '-i', `n${n}.wav`,
      '-filter_complex', `[0:v]${vfit},tpad=stop_mode=clone:stop_duration=${pad.toFixed(2)}${sf(`seg${n}.ass`)}[v];${ga};[1:a]${AF},adelay=${Math.round(LEAD * 1000)}:all=1,apad[na];[ga][na]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[a]`,
      '-map', '[v]', '-map', '[a]', ...enc, '-t', D.toFixed(2), `seg${n}.mp4`], wd);
    segs.push({ file: `seg${n}.mp4`, dur: D }); log(`場面 ${n}（${sc.id}）${D.toFixed(1)} 秒`);
  }

  // 3) まとめ
  { const n = script.scenes.length + 1, v = voiced[n], D = Math.max(5, LEAD + v.dur + 1.0);
    const lines = script.scenes.map((s, i) => `${i + 1}. ${s.caption}`), pts = script.summary.points;
    const ev = [{ s: 0, e: D, style: 'Title', text: 'まとめ', pos: [W / 2, 110] },
      { s: 0, e: D, style: 'Body', text: lines.join('\n'), pos: [120, 180] },
      ...(pts.length ? [{ s: 0, e: D, style: 'Body', text: '次に見るポイント\n' + pts.map(p => `・${p}`).join('\n'), pos: [120, 380] }] : []),
      ...subsOf(v.parts, script.summary.narration)];
    if (credit) ev.push({ s: 0, e: D, style: 'Small', text: credit });
    fs.writeFileSync(path.join(wd, `n${n}.wav`), v.buf);
    fs.writeFileSync(path.join(wd, `seg${n}.ass`), ass(font, ev));
    await ffmpeg(ff, ['-f', 'lavfi', '-i', `color=c=0x14142a:s=${W}x${H}:r=${FPS}:d=${D.toFixed(2)}`, '-i', `n${n}.wav`,
      '-filter_complex', `[0:v]null${sf(`seg${n}.ass`)}[v];[1:a]${AF},adelay=${Math.round(LEAD * 1000)}:all=1,apad[a]`, '-map', '[v]', '-map', '[a]', ...enc, '-t', D.toFixed(2), `seg${n}.mp4`], wd);
    segs.push({ file: `seg${n}.mp4`, dur: D }); log(`まとめ ${D.toFixed(1)} 秒`); }

  // つなぐ
  fs.writeFileSync(path.join(wd, 'list.txt'), segs.map(s => `file '${s.file}'`).join('\n') + '\n');
  const out = o.out || defaultOut(r);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await ffmpeg(ff, ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-movflags', '+faststart', out], wd);
  for (const f of fs.readdirSync(wd)) if (/^(seg\d+\.(mp4|ass)|n\d+\.wav|tts_\d+\.wav|tts_jobs\.json|tts_sapi\.ps1|list\.txt)$/.test(f)) { try { fs.unlinkSync(path.join(wd, f)); } catch { /* ignore */ } }
  return { out, engine: syn.engine, credit: credit || null, duration: Math.round(segs.reduce((a, s) => a + s.dur, 0) * 10) / 10, warnings };
}
/** 既定の出力先: 録画と同じフォルダの「解説」フォルダに、録画の名前＋_解説.mp4 */
export function defaultOut(r) {
  const p = r.video.path, base = path.basename(p).replace(/\.[^.]+$/, '');
  return path.join(path.dirname(p), '解説', `${base}_解説.mp4`);
}

// ---- 状態（MCP から作らせたとき用） ----
export const statusFile = (id, dir) => path.join(workDirOf(id, dir), 'status.json');
export function readStatus(id, dir) { try { return JSON.parse(fs.readFileSync(statusFile(id, dir), 'utf8')); } catch { return null; } }
function writeStatus(id, dir, st) { fs.mkdirSync(workDirOf(id, dir), { recursive: true }); fs.writeFileSync(statusFile(id, dir), JSON.stringify(st, null, 1)); }

// ---- コマンド ----
function parseArgs(argv) {
  const a = {}; for (let i = 0; i < argv.length; i++) { const k = argv[i]; if (!k.startsWith('--')) continue; const n = argv[i + 1]; if (n === undefined || n.startsWith('--')) a[k.slice(2)] = true; else { a[k.slice(2)] = n; i++; } }
  return a;
}
export async function resolveRecord(records, id) {
  if (id && id !== 'best' && id !== true) { const r = records.find(x => x.id === id); if (!r) throw new Error(`id ${id} の試合がありません`); return r; }
  const c = await candidates(records, {});
  if (!c.length) throw new Error('解説に向く試合が見つかりません（録画のある自分の試合で、場面が 2 つ以上あるもの。直近 20 試合）');
  return records.find(x => x.id === c[0].id);
}
async function main() {
  const a = parseArgs(process.argv.slice(2)), dir = a['export-dir'] || exportDir(), log = m => process.stderr.write(m + '\n');
  const records = loadRecords(dir);
  if (a.pick) { console.log(JSON.stringify(await candidates(records, { limit: +a.limit || 20, top: +a.top || 5 }), null, 1)); return; }
  const r = await resolveRecord(records, a.id), pkg = await buildPackage(r), wd = workDirOf(r.id, dir);
  fs.mkdirSync(wd, { recursive: true }); fs.writeFileSync(path.join(wd, 'package.json'), JSON.stringify(pkg, null, 1));
  if (a.package) { console.log(JSON.stringify(pkg, null, 1)); return; }
  if (pkg.scenes.length < 2) throw new Error('この試合では流れが変わった場面が 2 つ見つかりませんでした');
  const sp = a.script || (fs.existsSync(path.join(wd, 'script.json')) ? path.join(wd, 'script.json') : null);
  const script = sp ? normalizeScript(JSON.parse(fs.readFileSync(sp, 'utf8')), pkg) : defaultScript(pkg);
  log(`試合 ${r.id}（${r.rule} ${r.stage}）、台本: ${sp || '定型文'}`);
  writeStatus(r.id, dir, { state: 'rendering', started: new Date().toISOString(), pid: process.pid });
  try {
    const res = await render(r, pkg, script, { exportDir: dir, workDir: wd, out: a.out, tts: a.tts, speaker: a.speaker ? +a.speaker : undefined, voicevox: a.voicevox, font: a.font, ffmpeg: a.ffmpeg }, log);
    writeStatus(r.id, dir, { state: 'done', finished: new Date().toISOString(), ...res });
    console.log(JSON.stringify(res, null, 1));
  } catch (e) { writeStatus(r.id, dir, { state: 'failed', finished: new Date().toISOString(), error: e.message }); throw e; }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { process.stderr.write(`エラー: ${e.message}\n`); process.exit(1); });
