// 解説動画の最小の流れ（D117〜D121）: 試合を選ぶ → 流れが変わった場面を 2〜3 個 → 原本のコマを Claude が見て台本 → 字幕と読み上げつきの mp4。
// 場面の候補と見立ての下書き（資料の観点に照らした意見と根拠）は turning_points.js（AI なし）。自動解析はずれることがあるので、
// Claude は場面ごとのコマの一覧（frames/<場面>.jpg）を必ず見て、映像で確かめたこと（seen）を台本に書き、映像を正として台本を書く（D119）。
// 動画化は ffmpeg（InkGraph 同梱）、読み上げはずんだもん（VOICEVOX）。VOICEVOX が起動していなければ、入っているエンジンを起動する。入っていなければエラー（公式サイトから入れる）。
// 依存ゼロ（Node 18 以上。Electron の ELECTRON_RUN_AS_NODE でも動く）。MCP サーバー（server.mjs）からも読み込まれる。
//
// コマンド（録画のある PC で）:
//   node desktop/mcp/explain_video.mjs --pick                 解説に向く試合の候補（直近 20 試合から）
//   node desktop/mcp/explain_video.mjs --id best --package    場面と見立て、場面ごとのコマの一覧（Claude に渡す素材）を書くだけ
//   node desktop/mcp/explain_video.mjs --id best              mp4 を作る（Claude が書いた台本 script.json が要る）
//   node desktop/mcp/explain_video.mjs --id best --draft      台本なしで、見立ての下書きから作る（映像を見ていない確かめ用）
//   オプション: --id <試合ID|best> --script <台本.json> --out <mp4> --voicevox-path <run.exe> --export-dir <ai-export>
//              --tts sapi|none は確かめ用（ずんだもんではない声・音なし）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPT_FORMAT = 3;
export const DEFAULTS = { tts: 'voicevox', voicevox: 'http://127.0.0.1:50021', speed: 1.2, width: 1280, height: 720, fps: 30, gameVolume: 0.3 };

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
  return tp.pickMatches(records, { limit, top, filter: needVideo ? hasVideo : null, optOf: tpOpt });
}
/** stages.md §3 のカンモン（到達時ののこり − 突破時ののこり）。値の無いカンモンから先は使わない */
const kanmonCache = new Map();
export function kanmonOf(stage, dir = knowledgeDir()) {
  if (!dir || !stage) return null;
  if (kanmonCache.has(stage)) return kanmonCache.get(stage);
  let out = null;
  try {
    const md = fs.readFileSync(path.join(dir, 'stages.md'), 'utf8'), i = md.indexOf('## 3. ガチヤグラ');
    const row = i < 0 ? null : md.slice(i).split(/\r?\n/).find(l => l.startsWith(`| ${stage} |`));
    if (row) {
      out = [];
      for (const c of cells(row).slice(2, 5)) { const m = /^(\d+)\s*[−-]\s*(\d+)$/.exec(c); if (!m) break; out.push([+m[1], +m[2]]); }
      if (!out.length) out = null;
    }
  } catch { /* 資料が無い */ }
  kanmonCache.set(stage, out);
  return out;
}
const tpOpt = r => ({ kanmon: r && r.rule === 'ガチヤグラ' ? kanmonOf(r.stage) : null });
// 資料（docs/knowledge。インストール版は mcp/knowledge）から、場面に要る行だけを抜く（D118。丸ごとは渡さない）
function knowledgeDir() {
  for (const d of [path.join(HERE, 'knowledge'), path.join(HERE, '..', '..', 'docs', 'knowledge')]) if (fs.existsSync(path.join(d, 'turning-points.md'))) return d;
  return null;
}
const cells = line => line.split('|').slice(1, -1).map(x => x.trim().replace(/\*\*/g, '').replace(/`/g, ''));
const cut = (s, n) => { const a = [...String(s || '')]; return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); };
/** turning-points.md の観点の行: { id: { name, good, bad } } */
export function viewRows(ids, dir = knowledgeDir()) {
  const out = {}; if (!dir || !ids.length) return out;
  for (const line of fs.readFileSync(path.join(dir, 'turning-points.md'), 'utf8').split(/\r?\n/)) {
    const m = /^\|\s*([KNZYHA]\d\d)\s*\|/.exec(line); if (!m || !ids.includes(m[1]) || out[m[1]]) continue;
    const c = cells(line); out[m[1]] = { name: c[1], good: cut(c[2], 90), bad: cut(c[3], 90) };
  }
  return out;
}
/** ステージ辞書（stages/<英名>.md）の「ルールごとの考え方」の、その試合のルールの行 */
export function stageRow(stage, rule, dir = knowledgeDir()) {
  if (!dir || !stage || !rule) return null;
  const sd = path.join(dir, 'stages'); if (!fs.existsSync(sd)) return null;
  for (const f of fs.readdirSync(sd).filter(f => f.endsWith('.md') && f !== 'README.md')) {
    const md = fs.readFileSync(path.join(sd, f), 'utf8'), first = md.split(/\r?\n/, 1)[0];
    if (!first.startsWith(`# ${stage}（`)) continue;
    const row = md.split(/\r?\n/).find(l => l.startsWith(`| ${rule} |`));
    return row ? { stage, rule, text: cut(cells(row)[1], 160), file: `stages/${f}` } : { stage, rule, text: null, file: `stages/${f}` };
  }
  return null;
}
/**
 * D122: 場面ごとの自動判定の記録（自分のデス・キル・スペシャル、自分のアイコンが×だった区間）。
 * 台本ではこれとコマを照らし合わせて checks に書く。記録を無視も鵜呑みもしない。
 */
export const AUTO_PAD = 3;
const nums = a => (Array.isArray(a) ? a : []).filter(x => Number.isFinite(x));
export function autoOf(r, clip) {
  const [a, b] = clip, inC = t => t >= a - AUTO_PAD && t <= b + AUTO_PAD;
  const l0 = r.downs && Array.isArray(r.downs.L0) ? r.downs.L0 : [];
  return {
    self_deaths: nums(r.deaths).filter(inC), self_kills: nums(r.kills).filter(inC), self_specials: nums(r.specials).filter(inC),
    self_icon_down: l0.filter(iv => Array.isArray(iv) && Number.isFinite(iv[0]) && iv[0] <= b + AUTO_PAD && (Number.isFinite(iv[1]) ? iv[1] : iv[0]) >= a - AUTO_PAD),
    count: countOf(r, clip)
  };
}
/**
 * D128: 場面の初めと終わりのカウント（自動判定の count_series。進んだ量＝100−のこり）と、どちらのチームが進めたか。
 * どちらのチームが目標を持っている・進めているかを台本で言う前に、これを get_frames の zoom:count で確かめる。
 * 自分が落ちている間・マップ中は読めず飛ぶことがある（D123）ので、その区間をまたぐときは映像を正とする。
 */
export const COUNT_MOVE = 2;
export function countOf(r, clip) {
  const [a, b] = clip;
  const pts = (Array.isArray(r.count_series) ? r.count_series : []).filter(p => Array.isArray(p) && [0, 1, 2].every(i => Number.isFinite(p[i])) && p[0] >= a - 1 && p[0] <= b + 1);
  if (pts.length < 2) return null;
  const s = pts[0], e = pts[pts.length - 1], own = e[1] - s[1], enemy = e[2] - s[2];
  const o = own >= COUNT_MOVE, en = enemy >= COUNT_MOVE;
  const moved = o && en ? 'both' : o ? 'own' : en ? 'enemy' : 'none';
  const best = /ホコ|ヤグラ/.test(String(r.rule || ''));
  const out = { from: { t: s[0], own: s[1], enemy: s[2] }, to: { t: e[0], own: e[1], enemy: e[2] }, own_gain: own, enemy_gain: enemy, moved };
  // D129: ホコ・ヤグラのカウントは、それまでの最高記録を超えるまで減らない。動いていなくても、どちらも進めていないとは限らない
  if (best && moved !== 'both') out.note = 'ホコ・ヤグラのカウントは、それまでの最高記録を超えるまで減らない。' + (moved === 'none' ? 'カウントが動いていなくても、どちらかが持って進めていることがある。' : `${moved === 'own' ? '相手' : '自チーム'}の数字が動いていなくても、${moved === 'own' ? '相手' : '自チーム'}が持っていた時間があるかもしれない。`) + 'どちらのチームかは目標の色とトラックの位置の動きで決める';
  return out;
}
export function autoTotals(r) {
  const d = nums(r.deaths).length, dr = Number.isFinite(r.deaths_result) ? r.deaths_result : null;
  const gap = dr == null ? null : dr - d;
  return {
    result_screen: { ka: Number.isFinite(r.ka) ? r.ka : null, deaths: dr },
    record: { deaths: d, kills: nums(r.kills).length, specials: nums(r.specials).length },
    note: (gap == null ? '結果画面のデス数が読めていない' : gap > 0 ? `結果画面のデスは ${dr}、記録は ${d}。記録に無い自分のデスが ${gap} 回ある` : gap < 0 ? `結果画面のデスは ${dr}、記録は ${d}。記録に余分な自分のデスが ${-gap} 回ある` : '結果画面と記録のデス数は同じ') + killGapNote(r)
  };
}
/** D123: K+A と記録のキルの差（アシストか記録に無いキル） */
function killGapNote(r) {
  if (!Number.isFinite(r.ka)) return '';
  const k = nums(r.kills).length, g = r.ka - k;
  return g > 0 ? `。K+A は ${r.ka}、記録のキルは ${k}。差の ${g} はアシストか記録に無いキル（「たおした!」の通知が見えないものは自分のキルと言わない）` : `。K+A は ${r.ka}、記録のキルは ${k}`;
}
/** D122: 自分のデス・キル・スペシャルを画面のどこで見分けるか（docs/knowledge/self-events.md の要点） */
export const SELF_CUES = {
  self_death: '決め手は、相手のブキ名・名前つきで大きく出る「〈ブキ名〉でやられた!」と、そのあとの「復活まであと◯秒」の画面。やられた直後にマップを開いていると「〈ブキ名〉でやられた!」は隠れるので、そのときは「復活まであと◯秒」で決める（D125）。上のイカランプのうち自分のランプに×が付いたのも決め手（味方が同じころやられていると取り違えやすいので、ブキ名つきの「やられた!」や「復活まで」が出た時刻と×が付いた順番を合わせて、どれが自分のランプか決めてから使う）（get_frames zoom:icons。ユーザーの言葉「自分がやられたか味方がやられたか確実に判断するのはイカランプの位置」。D126）。左下の十字キーのあたりの「やられた」（zoom:dpad）は裏付けだけ。画面の下などに小さく出た「やられた!」だけ・自分以外のランプの×・近くで誰かが倒れただけでは味方かもしれない（味方のやられで小さな「やられた!」が出た例がある）',
  self_kill: '決め手は画面の下半分の中央に出る「〈名前〉をたおした!」の通知（zoom:notice）。相手の名前タグやアイコンに×が付いただけでは、味方のキルか自分のアシストかもしれない（D123）。そのときは「キミが倒した」と言わず「倒すのに絡んだ」くらいにする',
  self_carry: '誰がホコを持っているかは、上のイカランプのホコ印で見る（zoom:icons。ユーザーの言葉「誰が矛持ってるかもイカランプ見たらわかる」「イカランプのとこの武器がホコに変わらなかったっけ？」。ホコを持っている人のランプのブキの絵がガチホコの絵に変わる。録画ではまだ一度も見えていない。D126）。「ガチホコを失った!」は味方が落としたときにも出る（マヒマヒの 139.9 秒、ユーザーは持っていなかった）ので、これで自分が持っていたとは言わない。ホコの絵も、自分がホコの攻撃をしている姿も見えなければ「キミがホコを持って」と言わない。ホコを持って前に出た人が味方なら、味方の動きとして話す',
  count_hidden: '自分が落ちている間・マップを開いている間はカウントが読めず、復活後に一気に飛ぶ。自分のデスをまたぐカンモンの秒数やカウントの前後関係は数字を使わず映像で決める（D123）',
  obj_team: 'ホコ・ヤグラ・エリア・アサリを「相手が持っている・進めている」「こっちが持っている・進めている」と言う前に、どちらのチームかを場面ごとに必ず決める（ユーザーの言葉「相手が持ってるか自チームが持ってるかをちゃんと判別してほしい」「確かめられるようにしてほしい」「それ分かんなかったら分析すらできないから」。D127・D128・D129）。ホコ（ヤグラも同じ仕組みの見込み）は、相手が持っていても、それまでの最高記録を超えるまでカウントは減らない（ユーザーの指摘）。だからカウントが減っていないことは「どちらも進めていない」「奪い合いで止まっていた」の根拠にならない。主な決め手は 3 つ。(0) 確保の文字: ホコは味方が取ると「ガチホコを うばった!」、相手が取ると「ガチホコを うばわれた!」と出る（splatoon3-spec.md）。取った瞬間のチームは決まるが、そのあと落とした・取り返したかは続けて見る。「ガチホコを失った!」は味方が落としたときにも出るので使わない。(1) 目標の色: ホコを持っている人・ヤグラ・エリアの塗り・アサリのゴールの光が、自分のインク（自分の撃った弾・足元の塗り）と同じ色か。(2) トラックの位置の動き: 上のトラック（zoom:count）でホコ・ヤグラの印がどちらへ動いたか。どちら向きが自チームの前進かは、自チームのカウントが実際に減った場面で印が動いた向きで確かめる。カウントの数字の動き（scenes[].auto.count）は、減ったときだけ使える補助（減ったほうのチームが進めた）。自分が落ちている間・マップ中は数字が読めない。ヤグラは進む道が確保しているチームのインクの色で光り、画面中央のゲージで動きが見える（splatoon3-spec.md）。リードの表示・ヤグラの自動判定の owner だけでは決めない',
  self_special: '決め手は右上の自分のスペシャルゲージ（zoom:gauge）が満タンから、生きているうちに減ること。画面にスペシャルの演出が映っただけでは味方・敵のかもしれない',
  how_auto_decides: '自動判定はこれらの印のうち 2 つ以上が一致したものを記録にする（重みは較正前の初期値）。漏れも余分もある',
  sheet_too_small: 'コマの一覧（1 コマ 384×216）ではこれらの文字は読めない。言い切る前に get_frames の zoom で見る'
};
/** D131: ブキ辞書（docs/knowledge/weapons/*.md）の 1 行。{ name, range, paint, role } か null */
export function weaponRow(name, dir = knowledgeDir()) {
  const want = String(name || '').replace(/\s+/g, '');
  if (!want) return null;
  let files = []; try { files = fs.readdirSync(path.join(dir, 'weapons')).filter(f => f.endsWith('.md')); } catch { return null; }
  for (const f of files) {
    const md = fs.readFileSync(path.join(dir, 'weapons', f), 'utf8');
    for (const l of md.split(/\r?\n/)) {
      if (!l.startsWith('| ')) continue;
      const c = cells(l);
      if (c[0] && c[0].replace(/\s+/g, '') === want) return { name: c[0], range: c[1], paint: c[2], role: c[3], file: f };
    }
  }
  return null;
}
/** D131: 指摘の優先の段（docs/knowledge/advice-priority.md の表の行） */
export function priorityRows(dir = knowledgeDir()) {
  let md = ''; try { md = fs.readFileSync(path.join(dir, 'advice-priority.md'), 'utf8'); } catch { return []; }
  return md.split(/\r?\n/).filter(l => /^\| [1-9] \|/.test(l)).map(l => { const c = cells(l); return cut(`段${c[0]} ${c[1]}（${c[2]}）。例: ${c[3]}`, 260); });
}
/** D122: これまでの間違い（docs/knowledge/explain-lessons.md の表の行） */
export function lessonRows(dir = knowledgeDir()) {
  let md = ''; try { md = fs.readFileSync(path.join(dir, 'explain-lessons.md'), 'utf8'); } catch { return []; }
  return md.split(/\r?\n/).filter(l => /^\| L\d+ \|/.test(l)).map(l => { const c = cells(l); return cut(`${c[1]} → ${c[3]}`, 220); });
}
/** D136: これまでの解説で言ったこと（ai-export/explain/<試合ID>/script.json から。いま作る試合は除く） */
export function historyRows(exceptId, dir = exportDir()) {
  const root = path.join(dir, 'explain'), out = [];
  let ds = []; try { ds = fs.readdirSync(root); } catch { return out; }
  const skip = exceptId == null ? null : safeId(exceptId);
  for (const d of ds) {
    if (d === skip) continue;
    let sc; try { sc = JSON.parse(fs.readFileSync(path.join(root, d, 'script.json'), 'utf8')); } catch { continue; }
    if (!sc || sc.draft) continue;
    const points = strList(sc.summary && sc.summary.points, 4, 20);
    if (!points.length) continue;
    const nv = sc.novelty || {};
    out.push({ id: sc.id || d, point: (sc.macro && sc.macro.point) || points[0], tier: sc.macro && sc.macro.tier || null, points, weapon: sc.weapon && sc.weapon.name || null, new: nv.new || null, improved: nv.improved || null });
  }
  return out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}
/** 試合 1 件の素材: 試合の情報と、動画に使う場面（事実・見立て・切り出し範囲）、見立ての根拠になる資料の行。千〜2 千字程度 */
export async function buildPackage(r) {
  const tp = await loadTP();
  const all = tp.turningPoints(r, tpOpt(r)), scenes = tp.pickVideoScenes(all);
  const strip = ({ conf, ...s }) => s;
  const ids = [...new Set(scenes.flatMap(s => [...s.views, ...((s.assess && s.assess.basis) || [])]))];
  const views = viewRows(ids.filter(id => !id.startsWith('spec.')));
  const spec = Object.fromEntries(ids.filter(id => id.startsWith('spec.')).map(id => [id, tp.SPEC_BASIS[id]]));
  return {
    format: SCRIPT_FORMAT, id: r.id,
    match: { created: r.created, rule: r.rule, stage: r.stage, result: r.result, battle_sec: r.battle_sec, ka: r.ka, deaths: Array.isArray(r.deaths) ? r.deaths.length : null, fix: r.fix },
    teach_score: all.teach_score, has_downs: all.has_downs, flow: all.flow, overtime: all.overtime,
    scenes: scenes.map(strip).map(s => ({ ...s, auto: autoOf(r, s.clip) })),
    auto_totals: autoTotals(r),
    view_names: Object.fromEntries(ids.filter(v => tp.VIEW_NAMES[v]).map(v => [v, tp.VIEW_NAMES[v]])),
    knowledge: { views, spec, stage: stageRow(r.stage, r.rule), weapon: 'この記録には自分のブキが入っていない。台本を書く前に、自分のブキを映像（試合開始の画面・結果画面・自分のイカランプ・スペシャルの種類）で確かめ、get_reference の weapon_dict で射程・塗り・役割を引いて、台本の weapon に書く。指摘はその役割に合わせる（D131）', self_cues: SELF_CUES, lessons: lessonRows(), priority: priorityRows(), history: historyRows(r.id) },
    note: '自動解析（facts・assess・self）は録画を見ずに数字から作った下書きで、ずれることがある。台本は scenes[].sheet のコマの一覧（と必要なら get_frames）で映像を見て書き、映像と食い違うときは映像を正とする。時刻はバトル開始からの秒。views・assess.basis の番号（K04 など）は資料の行を指す内部の印で、動画には出さない。look は録画のコマで確かめる時刻（get_frames）。facts の値だけが事実（seq は攻め合いの中のやられの順と、そのあとの人数。alive は「自チーム（自分を含む）v 相手」）。assess は資料の観点に当てはめた見立て（意見・次に試すこと・根拠の ID）で、knowledge にその観点の行（turning-points.md）・仕様の数値（splatoon3-spec.md）・ステージ辞書のこのルールの行がある。「最初」と言えるのは self_role が trigger_good／trigger_bad のときだけ（4 対 4 で始まった攻め合いの 1 人目）。has_downs=false の書き出しは味方・敵のやられ時刻が無く、自分のデス・キルと death_ctx の人数だけ。検出はずれることがある（reviewed=false は人が確認していない）。自分のキル・デスの記録にも漏れや数秒のずれがあり、記録に無いキルもあるので、誰が倒した・落ちた・その前後関係はコマで決める。「自分がやられた」は、自分の画面がやられた画面に変わった・操作が止まったのを映像で確かめたときだけ言い、見分けられなければ味方のこととして扱う（D121）。カンモンの situation.timing が measured でないときはカウントの読み取りが飛んでいて、止まっていた時間は分からない（0 秒での突破はゲームの仕様上ありえない）。scenes[].auto はその場面の自動判定の記録（自分のデス・キル・スペシャルの秒、自分のアイコンが×だった区間）、auto_totals は結果画面の数との比べ。自分のデス・キル・スペシャルを台本で言うときは、auto の記録と、knowledge.self_cues の決め手を get_frames の zoom で見た結果を照らし合わせて checks に書く（D122）。knowledge.lessons はこれまでの間違いなので、台本を書く前に読む。自分が落ちている間・マップを開いている間はカウントが読めず復活後に一気に飛ぶので、自分のデスをまたぐカンモンの秒数やカウントの前後関係は数字を使わない（D123）。'
  };
}
/**
 * 場面ごとのコマの一覧（D119）: 切り出し範囲を 12 等分した時刻のコマを 4×3 に並べた 1 枚の JPEG（1 コマ 384×216）。
 * Claude はこれを見て、自動解析の事実が映像と合っているかを確かめる。返り値: { <場面id>: { file, times, layout } }
 */
export const SHEET = { cols: 4, rows: 3, w: 384, h: 216 };
export async function sceneSheets(r, pkg, { exportDir: dir, workDir, ffmpeg: ffPath } = {}) {
  if (!hasVideo(r)) return {};
  const wd = workDir || workDirOf(r.id, dir), fd = path.join(wd, 'frames'); fs.mkdirSync(fd, { recursive: true });
  const ff = ffPath || findFfmpeg(dir), n = SHEET.cols * SHEET.rows, out = {};
  for (const s of pkg.scenes) {
    const [a, b] = s.clip, len = Math.max(1, b - a), step = len / n;
    const times = Array.from({ length: n }, (_, i) => Math.round((a + step * (i + 0.5)) * 10) / 10);
    const file = path.join(fd, `${s.id}.jpg`);
    await ffmpeg(ff, ['-ss', Math.max(0, r.video.battle_start_pos + a).toFixed(2), '-t', len.toFixed(2), '-i', r.video.path,
      '-vf', `fps=${(n / len).toFixed(4)},scale=${SHEET.w}:${SHEET.h},tile=${SHEET.cols}x${SHEET.rows}`, '-frames:v', '1', '-q:v', '4', file]);
    out[s.id] = { file, times, layout: `${SHEET.cols}列×${SHEET.rows}行。左上から右へ、行ごとに時刻順（約 ${step.toFixed(1)} 秒おき）` };
  }
  return out;
}
/** 素材にコマの一覧を足す（作れなければそのまま） */
export async function withSheets(r, pkg, opt = {}) {
  let sh = {}; try { sh = await sceneSheets(r, pkg, opt); } catch (e) { pkg.sheet_error = e.message; }
  pkg.scenes.forEach(s => { if (sh[s.id]) s.sheet = sh[s.id]; });
  return pkg;
}
/** 台本の決まり（Claude に見せる） */
export const SCRIPT_GUIDE = [
  'いちばん大事: 台本は映像を見てから書く。素材の facts・assess・self は録画を見ずに数字から作った下書きで、やられの見落とし・人数のずれがある。場面ごとに scenes[].sheet のコマの一覧（4×3、時刻は sheet.times）を必ず見て、誰が落ちたか・自分が生きていたか・どこで何をしていたか・ヤグラやエリアがどうなっていたかを確かめる。細かいところは get_frames で見る。',
  '映像で確かめたことは、場面ごとに seen（{ t: 秒, text: 短い文 } を 1〜6 個。例 { t: 92, text: "自分がヤグラ横で敵を1人倒す" }）に書く。映像と facts が食い違うときは、映像ではっきり見えたこと（決め手）だけを正として narration・take を書き、食い違いを seen に「下書きでは〜だが、映像では〜」と残す。見えた気がするだけなら、どちらも言わない（D122）。映像で見ても流れが動いていない場面は skip: true にしてよい（残りが 1 つ以上）。',
  '台本（script）の形: { "intro": [{ "text": "文", "at": 秒 }]（1〜2文）, "scenes": [{ "id": "s1", "seen": [{ "t": 秒, "text": "見たこと" }], "checks": [{ "t": 秒, "kind": "self_death | self_kill | self_special", "record": true/false, "saw": "見たものと場所", "cue": "決め手", "verdict": "一致 | 映像で訂正 | 記録のみ | 不明" }], "narration": [{ "text": "文", "at": 秒 か [始め, 終わり] }]（1〜3文。何が起きたか）, "take": ["文"]（1〜3文。見立て）, "focus": 秒（take・telop で話す出来事の時刻）, "telop": "20字以内。こうすべきという指摘", "skip": false }], "summary": { "points": ["20字以内"]（1〜3個。こうすべきという指摘）, "narration": ["文"]（1〜2文） }, "novelty": { "repeats": [], "new": "", "new_from": "", "improved": "" }, "macro": { "decided_by": "文。試合の勝敗を大きく分けたこと", "evidence": ["時刻つきの文"]（1〜4個）, "point": "20字以内。前提・立ち回りとしてこうすべき", "none_reason": "大きな前提の問題が無いときだけ、その理由", "tier": 段の番号, "skipped": ["上の段ごとに、できていた・当てはまらない理由"] }, "weapon": { "name": "自分のブキ名（資料の表記）", "from": "映像のどこで確かめたか" } }。指摘（telop・take）のある場面には "followup": { "t": 秒, "to": 秒, "saw": "その後の動き", "did": "していない | 一部した | した", "doable": "できた | できなかった", "doable_saw": "その瞬間に取れる状況だったかを見たこと", "near": "後衛のときだけ。キミに近づいていた敵" } も書く（D130・D138）',
  'いちばん先に試合全体を見る（D130）: 場面ごとの細かい操作（ミクロ）より、試合の勝敗を大きく分けた前提や立ち回り（マクロ）を優先して指摘する。手順: (1) 素材の flow・match と、試合全体のコマ（get_frames で 15〜20 秒おきに zoom:count。カウント・人数・残り時間）を見て、どの時間帯にカウント差がついたか・リードが入れ替わったかを決める。(2) その時間帯に何が起きていたかを見る（人数不利のまま取りに行って落ち続けた、有利を目標に変えなかった、打開の人数がそろわなかった、確保したあと抑えずすぐ取り返された、リード中に無理に前へ出た、スペシャルを合わせなかった など。knowledge.views と turning-points.md の観点、ステージ辞書のこのルールの行に照らす）。(3) macro に、勝敗を分けたこと（decided_by）、その根拠を時刻つきで（evidence）、前提としてこうすべき（point）を書く。point は summary.points の先頭に入り、intro と summary.narration もこの話から入る。(4) 大きな前提の問題が見当たらない（勝敗が終盤の一瞬で決まった、など）ときだけ、point を空にして none_reason に理由を書き、場面ごとのミクロな指摘にする。終盤の 1 場面の操作だけを見て「こうすべき」と言う前に、そもそもそこまで追い込まれた理由を探す。',
  '指摘は優先の段の順に決める（D131）: knowledge.priority（advice-priority.md）の段 1 から順に、その試合でできていたかを映像で確かめ、できていなかった段のうち一番上のものを macro.point にする。macro.tier にその段の番号、macro.skipped に上の段ごとに「できていた・当てはまらない」理由を 1 つずつ書く（段 3 なら 2 個）。どの段にも問題が無いときは none_reason と、全部の段の skipped。',
  '自分のブキの役割に合わせる（D131）: 自分のブキを映像で確かめ、get_reference の weapon_dict で射程・塗り・役割を引いて weapon に書く。指摘はその役割に合うものだけ。塗りが「弱」のブキ（ブラスターなど）に「塗りに回ろう」「塗り合いをしよう」は的外れ（塗り合えば負ける）なので、倒して人数有利を作る・塗れる味方が塗る間に抑える、のような役割に合う指摘にする。後衛・長射程に「前に詰めよう」も同じ。辞書の値が「未確定」なら、その値に頼る指摘はしない。',
  'スペシャルは辞書で引く（D139）: 自分のスペシャルや、指摘に関わる相手のスペシャル（手前に張られたグレートバリア、ウルトラハンコなど）に触れるときは、get_reference の special_dict（スペシャル名かブキ名）で使い方・相手に使われたときの対処・プレイヤー本人の経験則を引いて、それに合わせて言う。スペシャルの仕様や対処を記憶で言わない。',
  '指摘する行動が、その瞬間に取れたかを確かめる（D138）: 「乗れば延長」「乗り手を真っ先に」のように正しくても、その瞬間に乗ったら（狙いに行ったら）すぐやられる状況なら、言っても解決にならない浅い指摘になる。followup に doable（できた／できなかった）と doable_saw（その時刻のキミの周りの敵の数と位置・人数をコマで見たこと）を書く。できなかったなら、その指摘は書かずに、そうなった前の原因（逆転されたあと打開で中央を取り切れず、中央を取られたまま再開した、など）を試合の前のほうでさかのぼって探し、macro か前の場面の指摘にする。正解が一つに決まらないときは「こういう手もあった」と選択肢を 2 つまで並べ、断定しない。自分のブキが後衛（役割に後衛、または射程が超長）なら followup.near に、そのときキミに近づいていた敵（ブキ・スペシャル・位置、いなければ「いない」）を書く。手前に敵が来ているのに目標の敵（ヤグラの乗り手・ホコ持ち）を狙わせる指摘は、手前を先に処理する指摘にするか、それでも目標を狙うべき理由を near_first に書く（K19）。ヤグラは乗り手を倒してもすぐ乗り直されれば進むので、乗り手を倒すことだけを延命の答えにしない（Y08）。',
  '指摘する前に、その後の動きを確かめる（D130）: telop・take で「〜しよう」「〜すべき」と言う行動を、キミがすでにしていたら指摘にならない。指摘を書く場面では、きっかけのあと（少なくとも 5 秒、場面の終わりまで）をコマで見て、followup に その間（t〜to）・見た動き（saw）・did（していない／一部した／した）を書く。did が「した」なら、その指摘は書かない（間に合わなかった理由、たとえば人数・時間・距離が足りなかったことを、前提の問題として macro か別の指摘にする）。「一部した」なら「もっと早く」「もう1人と合わせて」のように、足りなかったところだけを言う。「していない」のときだけ、そのまま指摘してよい。指摘しても結果は変わらなかったと見えるとき（残り時間・人数でもう間に合わない）は、その場面の操作より前提を指摘する。',
  'セリフと映像を合わせる（D137）: intro・narration の文は 1 つずつ { text, at }。at はその文で話す出来事が映る秒（バトル開始から）で、1 つか [始め, 終わり]（25 秒まで）。at の秒は seen か checks の t に書いた、映像で確かめた時刻にする。映す範囲は素材の clip ではなく at から決まる（最初の出来事の 3 秒前〜最後の出来事の 2 秒後。離れた文は間を切ってつなぐ）ので、場面の範囲の外の出来事を話したいときは get_frames でその秒を見て seen に足し、その秒を at にする。「やられたけど、そのあと倒した」のような文は [やられた秒, 倒した秒] にして、両方の確かめを checks に書く（倒した・やられた・持っている等は、at の範囲の前後 3 秒（持っている側は 10 秒）に確かめが要る）。take・telop で話す出来事の秒を focus に書く（スローはそこを中心にする）。動画ができたら video.verify の一覧（文ごとに、話す出来事の瞬間のコマ）を必ず見て、文の内容がそのコマに映っているかを確かめる。合わない文があれば、台本を直して作り直し、合うまでユーザーに渡さない。',
  '書く前に knowledge.lessons（これまでの間違い）を読む。どれも「見えた気がすること」を決め手を確かめずに言い切ったか、記録と映像を照らし合わせなかったのが原因。',
  '自分（キミ）のデス・キル・スペシャルを intro・narration・take・telop・summary で言うときは、その場面の checks に 1 つずつ書く（D122）。手順: (1) scenes[].auto の記録（self_deaths・self_kills・self_specials の秒）と auto_totals を見る。(2) その秒の前後を get_frames の zoom で見る。knowledge.self_cues の決め手（自分のデス＝相手のブキ名つきの「〈ブキ名〉でやられた!」か「復活まであと◯秒」か自分のイカランプの×。自分がホコを持っている＝自分のイカランプのホコ印。自分のキル＝「たおした」の通知 zoom:notice。自分のスペシャル＝右上のゲージ zoom:gauge）が映っているか。(3) record は auto にその秒の記録があるか（前後 3 秒）、saw は見たものと画面の場所、verdict は 一致（記録があり、決め手も見えた。cue にその決め手）・映像で訂正（記録と違うが決め手がはっきり映っている。cue にその決め手）・記録のみ（記録はあるが映像で決め手が見えない。言ってよいが責める見立てにはしない）・不明（言わない）。記録を無視しない: 記録に無いのに弱い印（アイコンの×・誰かが倒れた）だけで「自分が」と言わない。記録にあるのに映像で見えないだけで消さない。相手に×が付いたのに「たおした!」の通知が無いときはアシストか味方のキルなので、「キミが倒した」ではなく「倒すのに絡んだ」くらいにする（D123）。ホコ・ヤグラ・エリア・アサリをどちらのチームが持っている・進めているかは、分析の土台なので場面ごとに必ず決める（D127・D128）: (1) scenes[].auto.count の moved（own＝自チームの数字が減った・enemy＝相手・both・none＝どちらも減っていない）を見る。ホコ・ヤグラは最高記録を超えるまでカウントが減らないので、none でも「止まっていた」とは限らない（D129）。(2) get_frames の zoom:count で場面の初めと終わりのトラックの印と「のこり」を見る（左が自チーム）。印がどちら向きに動くと自チームの前進かは、自チームの数字が実際に減った場面で確かめる。(3) ホコは「ガチホコを うばった!」（味方が取った）と「うばわれた!」（相手が取った）の文字、ヤグラは進む道の光の色、持っている人・エリアの色を自分のインクの色と比べる。(4) 決まったら checks に kind: obj_enemy か obj_own、cue に決め手（確保の文字・目標の色・トラックの位置の動き・カウントの数字の動き）を書く。「奪い合いで止まっていた」と言うのは、トラックの印も動かず、色も入れ替わっていたときだけ。',
  '読み上げはずんだもんの声だが、語尾の「のだ」「なのだ」は使わない。「〜だね」「〜してる」「〜しよう」くらいのくだけた話し言葉で、友だちとリプレイを見ながら話す感じ。視聴者は「キミ」。です・ます調や「振り返ります」「見ていきましょう」のような硬い言い方はしない。intro は前置きなしで、いちばん大きい場面を一言でつかむ。',
  '画面に出る文字は、セリフの字幕と、telop（こうすべきという指摘）と、summary.points だけ。telop・points は「カンモンで乗っている人を先に落とす」のように、次にどうすべきかを短く言い切る（「ここ！」「根拠:」のような見出しや合図は書かない）。根拠は take の中で話す。',
  '1 文は 60 字以内。読み上げるので、記号・英字・カッコを避ける。人数は「2対4」、時刻は「1分40秒」のように言う。「最初に落ちた／倒した」と言ってよいのは、映像で 4 対 4 から 1 人目だと確かめたときだけ。それ以外は「味方が2人落ちて2対4になったところで」のように人数で言う。',
  'take は 1〜2 文で全部で 60 字くらいまで（読み上げの間はスローの映像を流すので、長いと間延びする）。take は問いかけで終わらせず、意見をはっきり言い、なぜそう思うかまで言う。根拠は素材の knowledge（観点の勝ち形・負け形、仕様の数値、ステージ辞書のこのルールの行）と、映像で見たこと。資料にも映像にも無いことは足さない。観点の番号（K04 など）は見る人に通じないので、台本のどこにも書かない。',
  '場面の facts.situation（kanmon＝カンモンの攻防、last_alive＝自分以外の味方が全員落ちた、big_adv＝2人差以上の人数有利）は「そのとき自分がどこで何をしていたか」が見どころ。コマで自分の位置と動きを確かめて言う。',
  '自分のキル・デスの記録には漏れや数秒のずれがある（記録に無いキルもある）。自分が倒した・落ちた、その順番、カンモン突破やエリア確保の前か後かは、必ずコマで見てから言う。記録だけで「突破の瞬間に落ちていた」「味方が突破してくれた」のように前後関係や誰の手柄かを決めない。',
  '「自分（キミ）がやられた」と言ってよいのは、映像で自分だと確かめられたときだけ。自分の画面がやられた画面に切り替わる（倒した相手が映り、そのあと復活を待つ）、自分の操作が止まる、のどちらかが見えること。画面上の人数のアイコンに×が付いた・近くで誰かがやられた、だけでは味方かもしれない。見分けられないときは「味方がやられた」と言うか、触れない。記録（facts・self）に自分のデスが無い時刻で自分がやられたと言うのは、上の確かめができたときだけにし、seen にその根拠（何が映っていたか）を書く。',
  'カンモンは乗ってカンモンの数字を減らさないと突破できないので、「0秒で突破」のようなことはありえない。situation.timing が measured でないときはカウントの読み取りが飛んでいて、止まっていた時間は分からないので、秒数は言わない（break_between は突破がその間のどこかという意味）。ゲームの仕様に合わない数字が素材にあったら、言わずに映像で確かめる。',
  '同じ指摘のくり返しと新しい気づき（D136）: knowledge.history はこれまでの解説で言ったこと（試合・段・指摘・新しい気づき）。台本の novelty に { repeats: [macro.point と同じ意味の過去の指摘（history の point・points の言葉そのまま）], new: 今回の新しい気づき（20 字以内、history のどれとも違う観点）, new_from: new を映像のどこで確かめたか（時刻つき）, improved: 前の解説で言ったことが今回できていた場面（時刻つき） か improved_none: できていた場面が無い理由 } を書く。macro.point が前にも言った指摘なら、その話はひとことで流し（「前にも言ったけど」くらいで 1 文）、new に「加えてこうしてもいいかも」という、まだ言ったことのない指摘を 1 つ足す（例: 下がって待つ間に塗っておく・スペシャルを溜めておく・どこまで下がるか）。new は summary.points に入り、画面に出る。改善した場面があれば、くり返しの指摘より先に褒める。history が空のときは improved・improved_none はいらない。',
  '動画を渡したら、必ずユーザーに感想を聞く（D131）: 的外れな指摘・事実の間違い・分かりにくいところが無かったか。指摘をもらったら、なぜ間違えたかを explain-lessons.md に 1 行足し、決まりを DECISIONS.md に D 番号で残し、観点・優先の段・ブキやステージの辞書を直してから作り直す。',
  'scenes の id は素材の scenes と同じものを、同じ順で全部（使わない場面は skip: true）。全体で 1〜2 分（全部で 15〜20 文）に収める。ステージ名・ブキ名は get_reference の資料の表記に合わせる。'
].join('\n');
const clampStr = (s, n) => [...String(s ?? '').replace(/[\r\n]+/g, ' ').trim()].slice(0, n).join('');
const strList = (a, max, n) => (Array.isArray(a) ? a : []).map(x => clampStr(x, n)).filter(Boolean).slice(0, max);
// D122: 自分のデス・キル・スペシャルは、自動判定の記録と映像の決め手を照らし合わせた checks があるときだけ言える
export const CHECK_KINDS = { self_death: '自分のデス', self_kill: '自分のキル', self_special: '自分のスペシャル', self_carry: '自分がホコを持っていること', obj_enemy: '相手チームが目標（ホコ・ヤグラ・エリア・アサリ）を持っている・進めていること', obj_own: '自分のチーム（味方）が目標（ホコ・ヤグラ・エリア・アサリ）を持っている・進めていること' };
const AUTO_KEY = { self_death: 'self_deaths', self_kill: 'self_kills', self_special: 'self_specials' };
export const VERDICTS = ['一致', '映像で訂正', '記録のみ', '不明'];
export const DECISIVE_CUES = { self_death: ['やられた相手の表示', '復活までの表示', 'イカランプの×'], self_kill: ['たおした通知'], self_special: ['ゲージ'], self_carry: ['イカランプのホコ印'], obj_enemy: ['確保の文字', '目標の色', 'トラックの位置の動き', 'カウントの数字の動き'], obj_own: ['確保の文字', '目標の色', 'トラックの位置の動き', 'カウントの数字の動き'] };
const SAY_OK = ['一致', '映像で訂正', '記録のみ'];
const SUBJ = '(キミ|自分)(が|は|も|って)';
const OBJ = '(ガチホコ|ホコ|ヤグラ|エリア|アサリ|カウント|ゴール)';
const OBJ_TAIL = `[^。！？!?]{0,12}?${OBJ}[^。！？!?]{0,8}?(進め|運|乗|持|確保|取|押し込|入れ|奪|減)(?!(さ|ら|た)?せ?な|ず|たい|ったら|たら|ってから|てから|よう|ろう)`;
export const SELF_CLAIM = {
  self_death: new RegExp(SUBJ + '[^。、！？!?]{0,8}?(落ち|やられ|デス|倒され)(?!な|ず)'),
  self_kill: new RegExp(SUBJ + '[^。、！？!?]{0,8}?(倒し|キル|落とし|仕留め)(?!たい|な|ず)'),
  self_special: new RegExp(SUBJ + '[^。、！？!?]{0,10}?(スペシャル|スペ)'),
  self_carry: new RegExp(SUBJ + '[^。、！？!?]{0,8}?(ガチホコ|ホコ)(を|も)?(持|運|担)(?!たない|たず)'),
  // D127: どちらのチームが目標を持っている・進めているか。助言（〜させない・〜したら）は数えない
  obj_enemy: new RegExp(`((相手|敵)(チーム)?(が|に|は|も|の)${OBJ_TAIL})|(${OBJ}[^。！？!?]{0,8}?(進められ|押し込まれ|運ばれ|取られ|確保され|奪われ|乗られ|入れられ|減らされ)(?!な|ず))`),
  obj_own: new RegExp(`(味方|こっち|自チーム|キミたち|自分たち|うち)(のチーム)?(が|は|も|の)${OBJ_TAIL}`)
};
export const claimsIn = texts => Object.keys(SELF_CLAIM).filter(k => texts.some(t => SELF_CLAIM[k].test(String(t))));
function normChecks(list, sc) {
  const id = sc.id, out = [];
  for (const c of (Array.isArray(list) ? list : []).slice(0, 8)) {
    if (!c || typeof c !== 'object') throw new Error(`場面 ${id} の checks の形が違います（{ t, kind, record, saw, cue, verdict }）`);
    const kind = c.kind, t = Number(c.t), verdict = c.verdict, label = CHECK_KINDS[kind];
    if (!label) throw new Error(`場面 ${id} の checks の kind は ${Object.keys(CHECK_KINDS).join(' / ')} のどれかです`);
    if (!Number.isFinite(t)) throw new Error(`場面 ${id} の checks に秒（t）がありません`);
    if (!VERDICTS.includes(verdict)) throw new Error(`場面 ${id} の checks の verdict は ${VERDICTS.join(' / ')} のどれかです`);
    const saw = clampStr(c.saw, 120), cue = clampStr(c.cue, 30);
    if (!saw) throw new Error(`場面 ${id} の checks（${t}秒の${label}）に、見たものと画面の場所（saw）を書いてください`);
    const hasAuto = !!AUTO_KEY[kind];
    const rec = hasAuto && ((sc.auto && sc.auto[AUTO_KEY[kind]]) || []).some(x => Math.abs(x - t) <= AUTO_PAD);
    if (!hasAuto && (verdict === '記録のみ' || verdict === '映像で訂正')) throw new Error(`場面 ${id} の checks: ${label}は自動判定の記録が無いので、決め手が見えたら「一致」（cue に決め手）、見えなければ「不明」です（D126）`);
    if (typeof c.record !== 'boolean' || c.record !== rec) throw new Error(`場面 ${id} の checks: ${t}秒の${label}は、自動判定の記録に${rec ? 'あります' : 'ありません'}（scenes[].auto を見て record を ${rec} にしてください）`);
    if (hasAuto && (verdict === '一致' || verdict === '記録のみ') && !rec) throw new Error(`場面 ${id} の checks: ${t}秒の${label}は記録に無いので「${verdict}」にはできません。決め手が映っていれば「映像で訂正」、見えなければ「不明」です`);
    if (verdict === '一致' && !DECISIVE_CUES[kind].includes(cue)) throw new Error(`場面 ${id} の checks: ${t}秒の${label}を「一致」にするには、決め手（cue）が ${DECISIVE_CUES[kind].join(' / ')} のどれかで、get_frames の zoom で見えていることが要ります。決め手が見えず記録だけなら「記録のみ」にしてください（D124）`);
    if (verdict === '映像で訂正' && !DECISIVE_CUES[kind].includes(cue)) throw new Error(`場面 ${id} の checks: ${t}秒の${label}を映像で訂正するには、決め手（cue）が ${DECISIVE_CUES[kind].join(' / ')} のどれかで、get_frames の zoom で見えていることが要ります。見えなければ「不明」にして台本では言わないでください（D122）`);
    if ((kind === 'obj_enemy' || kind === 'obj_own') && cue === 'カウントの数字の動き' && verdict === '一致' && sc.auto && sc.auto.count) {
      const mv = sc.auto.count.moved, want = kind === 'obj_enemy' ? 'enemy' : 'own';
      if (mv !== want && mv !== 'both') throw new Error(`場面 ${id} の checks: 自動判定のカウントでは、この場面で${mv === 'none' ? 'どちらの数字も減っていません' : mv === 'own' ? '自チームの数字が進んでいます' : '相手の数字が進んでいます'}（scenes[].auto.count）。カウントの数字の動きを決め手にできるのは、そのチームの数字が実際に減ったときだけです。ホコ・ヤグラは最高記録を超えるまでカウントが減らないので、目標の色かトラックの位置の動き（get_frames の zoom:count）で確かめてください（D128・D129）`);
    }
    out.push({ t, kind, record: rec, saw, cue, verdict });
  }
  return out;
}
// D137: セリフと映像を合わせる。台本の文は { text, at }。at はその文で話す出来事の秒（1 つか [始め, 終わり]）で、
// 映像で確かめた時刻（seen・checks の t）にあること。映す範囲は at から決まる（素材の clip には縛られない）
export const AT_NEAR = 1.5, SPAN_MAX = 25;
const CLAIM_NEAR = { self_death: 3, self_kill: 3, self_special: 3, self_carry: 10, obj_enemy: 10, obj_own: 10 };
function normSeen(list, id) {
  return (Array.isArray(list) ? list : []).slice(0, 8).map((x, i) => {
    if (!x || typeof x !== 'object' || !Number.isFinite(Number(x.t))) throw new Error(`場面 ${id} の seen の ${i + 1} 個目は { t: 秒, text: 見たこと } の形にしてください（D137）`);
    const text = clampStr(x.text, 120);
    if (!text) throw new Error(`場面 ${id} の seen の ${i + 1} 個目（${x.t}秒）に、見たこと（text）がありません`);
    return { t: Number(x.t), text };
  });
}
// 保存した台本（文は文字列、時刻は at・intro_at の並び）を読み直すときは、文と時刻を組にする
const zipAt = (list, ats) => (Array.isArray(list) && Array.isArray(ats) ? list.map((x, i) => (typeof x === 'string' ? { text: x, at: ats[i] } : x)) : list);
function sayList(list, max, where) {
  return (Array.isArray(list) ? list : []).slice(0, max).map((x, i) => {
    if (!x || typeof x !== 'object' || typeof x.text !== 'string') throw new Error(`${where} の ${i + 1} 文目は { text: 文, at: 秒 か [始め, 終わり] } の形にしてください。at はその文で話す出来事が映る時刻です（D137）`);
    return { text: clampStr(x.text, 120), at: x.at };
  }).filter(x => x.text);
}
function atSpan(v, known, where) {
  const span = Array.isArray(v) ? v.map(Number) : [Number(v), Number(v)];
  if (v === undefined || v === null || span.length !== 2 || !span.every(Number.isFinite)) throw new Error(`${where} に時刻（at）がありません。その文で話す出来事が映る秒（バトル開始から）を、1 つか [始め, 終わり] で書いてください（D137）`);
  const [a, b] = span;
  if (b < a) throw new Error(`${where} の at は [始め, 終わり] の順にしてください`);
  if (b - a > SPAN_MAX) throw new Error(`${where} の at は ${SPAN_MAX} 秒以内にしてください（${a}〜${b}秒）。長い流れは文を分けて、それぞれの出来事の時刻にします（D137）`);
  for (const t of new Set([a, b])) if (!known.some(k => Math.abs(k - t) <= AT_NEAR)) throw new Error(`${where} の時刻 ${t} 秒は、映像で確かめた時刻（seen・checks の t）にありません。get_frames でその秒を見て seen に足すか、確かめた秒にしてください（D137）`);
  return [a, b];
}
function claimNear(text, span, checks, where) {
  for (const k of claimsIn([text])) {
    const n = CLAIM_NEAR[k];
    if (!checks.some(c => c.kind === k && SAY_OK.includes(c.verdict) && c.t >= span[0] - n && c.t <= span[1] + n)) throw new Error(`${where} は${CHECK_KINDS[k]}の話ですが、その確かめ（checks）が at の範囲（${span[0]}〜${span[1]}秒、前後 ${n} 秒まで）にありません。その文で話す出来事の時刻を at にして、映る範囲に入れてください（D137）`);
  }
}
/** 台本を確かめて整える。合わなければ Error（理由つき） */
export function normalizeScript(script, pkg, { draft = false } = {}) {
  if (!script || typeof script !== 'object') throw new Error('台本がオブジェクトではありません');
  const ids = pkg.scenes.map(s => s.id), got = Array.isArray(script.scenes) ? script.scenes : [];
  const miss = ids.filter(id => !got.some(x => x && x.id === id));
  if (miss.length) throw new Error(`台本に場面 ${miss.join(', ')} がありません（素材の場面: ${ids.join(', ')}。使わない場面は skip: true）`);
  const scenes = ids.map(id => {
    const s = got.find(x => x && x.id === id);
    if (s.skip === true) return null;
    const seen = draft ? strList(s.seen, 6, 120) : normSeen(s.seen, id);
    if (!seen.length && !draft) throw new Error(`場面 ${id} の seen が空です。コマの一覧（scenes[].sheet）か get_frames で映像を見て、確かめたことを { t: 秒, text: 文 } で書いてください`);
    const nar = draft ? strList(s.narration, 4, 120).map(text => ({ text })) : sayList(zipAt(s.narration, s.at), 4, `場面 ${id} の narration`);
    if (!nar.length) throw new Error(`場面 ${id} の narration が空です`);
    const narration = nar.map(x => x.text);
    const take = strList(s.take, 3, 120), telop = clampStr(s.telop, 20);
    const checks = draft ? [] : normChecks(s.checks, pkg.scenes.find(x => x.id === id));
    if (!draft) for (const k of claimsIn([...narration, ...take, telop])) {
      if (!checks.some(c => c.kind === k && SAY_OK.includes(c.verdict))) throw new Error(`場面 ${id} で${CHECK_KINDS[k]}を言っていますが、checks にその確かめ（verdict が ${SAY_OK.join('・')}）がありません。${AUTO_KEY[k] ? 'scenes[].auto の記録と、get_frames の zoom で見た決め手を照らし合わせて書いてください（D122）' : `決め手（${DECISIVE_CUES[k].join(' / ')}）を映像で見て kind: ${k} の確かめを足すか、どちらのチームか言わずに書いてください（knowledge.self_cues.${k.startsWith('obj_') ? 'obj_team' : k}、D127）`}`);
    }
    // D137: セリフごとに「何秒の出来事か」（at）。確かめた時刻（seen・checks）にあること、言っている出来事の確かめがその範囲にあること
    let at = null, focus = null;
    if (!draft) {
      const known = [...seen.map(x => x.t), ...checks.map(c => c.t)];
      at = nar.map((x, i) => atSpan(x.at, known, `場面 ${id} の narration ${i + 1} 文目「${cut(x.text, 16)}」`));
      nar.forEach((x, i) => claimNear(x.text, at[i], checks, `場面 ${id} の narration ${i + 1} 文目「${cut(x.text, 16)}」`));
      if (take.length) focus = atSpan(s.focus, known, `場面 ${id} の focus（take・telop で話す出来事の時刻）`)[0];
    }
    const followup = draft ? null : normFollowup(s.followup, id, take, telop);
    return { id, seen, checks, narration, ...(at ? { at } : {}), take, ...(focus !== null ? { focus } : {}), telop, ...(followup ? { followup } : {}) };
  }).filter(Boolean);
  if (!scenes.length) throw new Error('全部の場面が skip です。1 つ以上は残してください');
  const extra = got.filter(x => x && !ids.includes(x.id)).map(x => x.id);
  if (extra.length) throw new Error(`素材に無い場面があります: ${extra.join(', ')}`);
  const sm = script.summary || {};
  const introIn = draft ? strList(script.intro, 2, 120).map(text => ({ text })) : sayList(zipAt(script.intro, script.intro_at), 2, 'intro');
  const intro = introIn.map(x => x.text);
  let intro_at = null;
  if (!draft && intro.length) {
    const known = scenes.flatMap(x => [...x.seen.map(y => y.t), ...x.checks.map(c => c.t)]), allChecks = scenes.flatMap(x => x.checks);
    intro_at = introIn.map((x, i) => atSpan(x.at, known, `intro の ${i + 1} 文目「${cut(x.text, 16)}」`));
    introIn.forEach((x, i) => claimNear(x.text, intro_at[i], allChecks, `intro の ${i + 1} 文目「${cut(x.text, 16)}」`));
  }
  const noNoda = t => String(t).includes('のだ');
  const all = [...intro, ...scenes.flatMap(x => [...x.narration, ...x.take]), ...strList(sm.narration, 2, 120)];
  if (!draft && all.some(noNoda)) throw new Error('語尾の「のだ」は使わない決まりです（D119）。「〜だね」「〜してる」などに直してください');
  // カンモンは乗って数字を減らさないと突破できないので、0 秒での突破はゲームの仕様上ありえない（D120）
  const zeroKanmon = t => /(^|[^0-9０-９])[0０]秒で(突破|割)/.test(String(t)) || /(カンモン|関門)[^。]*一瞬で(突破|割)/.test(String(t));
  if (!draft) for (const k of claimsIn([...intro, ...strList(sm.narration, 2, 120), ...strList(sm.points, 3, 20)])) {
    if (!scenes.some(x => x.checks.some(c => c.kind === k && SAY_OK.includes(c.verdict)))) throw new Error(`intro か summary で${CHECK_KINDS[k]}を言っていますが、どの場面の checks にもその確かめがありません（D122）`);
  }
  if ([...all, ...scenes.map(x => x.telop)].some(zeroKanmon)) throw new Error('カンモンを「0秒」「一瞬」で突破する、はゲームの仕様上ありえません（D120）。カウントの読み取りが飛んだ数字なので、秒数は言わずに映像で確かめた内容で書いてください');
  const macro = draft ? null : normMacro(script.macro);
  const weapon = draft ? null : normWeapon(script.weapon);
  if (weapon && weapon.paint === '弱') {
    const adv = [...(macro && macro.point ? [macro.point] : []), ...strList(sm.points, 3, 20), ...scenes.flatMap(x => [x.telop, ...x.take])].filter(t => PAINT_ADVICE.test(String(t)));
    if (adv.length) throw new Error(`${weapon.name}は塗りが「弱」（ブキ辞書）なので、「${adv[0]}」のような塗りに回る指摘は的外れです。倒して人数有利を作る・塗れる味方が塗る間に抑える、のように役割（${weapon.role}）に合う指摘にしてください（D131）`);
  }
  if (!draft) checkBackline(weapon, scenes, macro);
  const novelty = draft ? null : normNovelty(script.novelty, macro, (pkg.knowledge && pkg.knowledge.history) || []);
  if (novelty && weapon && weapon.paint === '弱' && PAINT_ADVICE.test(novelty.new)) throw new Error(`${weapon.name}は塗りが「弱」（ブキ辞書）なので、新しい気づき「${novelty.new}」のような塗りに回る指摘は的外れです（D131）`);
  let points = strList(sm.points, 3, 20);
  if (macro && macro.point) points = [macro.point, ...points.filter(x => x !== macro.point)];
  if (novelty && !points.includes(novelty.new)) points = [...points.slice(0, macro && macro.point ? 1 : 0), novelty.new, ...points.slice(macro && macro.point ? 1 : 0)];
  points = points.slice(0, 3);
  if (!draft) {
    const ok = new Set([...(macro && macro.point ? [macro.point] : []), ...(novelty ? [novelty.new] : []), ...scenes.map(x => x.telop).filter(Boolean)]);
    const loose = points.filter(x => !ok.has(x));
    if (loose.length) throw new Error(`summary.points の「${loose.join('」「')}」は、macro.point か、followup で確かめた場面の telop のどれかと同じ言葉にしてください。その後の動きを確かめていない指摘はまとめに出しません（D130）`);
  }
  return { format: SCRIPT_FORMAT, id: pkg.id, draft: !!draft, intro, ...(intro_at ? { intro_at } : {}), scenes, summary: { points, narration: strList(sm.narration, 2, 120) }, ...(macro ? { macro } : {}), ...(weapon ? { weapon } : {}), ...(novelty ? { novelty } : {}) };
}
// D130: 指摘した行動を、その後すでにしていなかったか
export const FOLLOWUP_DID = ['していない', '一部した', 'した'];
function normFollowup(f, id, take, telop) {
  if (!telop && !take.length) return null;
  if (!f || typeof f !== 'object') throw new Error(`場面 ${id} に指摘（telop・take）があるので、followup（{ t, to, saw, did }）を書いてください。指摘する行動を、そのあとキミがすでにしていなかったかをコマで見て確かめます（D130）`);
  const t = Number(f.t), to = Number(f.to), saw = clampStr(f.saw, 160), did = f.did;
  if (!Number.isFinite(t) || !Number.isFinite(to) || to - t < 5) throw new Error(`場面 ${id} の followup は、きっかけ（t）から 5 秒以上あと（to）までを見てください（D130）`);
  if (!saw) throw new Error(`場面 ${id} の followup に、その間のキミの動き（saw）を書いてください（D130）`);
  if (!FOLLOWUP_DID.includes(did)) throw new Error(`場面 ${id} の followup の did は ${FOLLOWUP_DID.join(' / ')} のどれかです（D130）`);
  if (did === 'した') throw new Error(`場面 ${id}: 指摘「${telop || take[0]}」の行動は、そのあとキミがすでにしています（followup）。この指摘は書かずに、それでも届かなかった理由（人数・時間・距離など）を macro か別の指摘にしてください（D130）`);
  // D138: その行動が、その瞬間に取れる状況だったか
  const doable = f.doable, doable_saw = clampStr(f.doable_saw, 160), near = clampStr(f.near, 120);
  if (!FOLLOWUP_DOABLE.includes(doable)) throw new Error(`場面 ${id} の followup に doable（${FOLLOWUP_DOABLE.join(' / ')}）を書いてください。指摘「${telop || take[0]}」の行動が、その瞬間に取れる状況だったか（キミの周りの敵の数と位置・人数）をコマで見て決めます（D138）`);
  if (!doable_saw) throw new Error(`場面 ${id} の followup.doable_saw に、取れる状況だったかを決めた映像（時刻・キミの周りの敵の数と位置・人数）を書いてください（D138）`);
  if (doable === 'できなかった') throw new Error(`場面 ${id}: 指摘「${telop || take[0]}」の行動は、その瞬間には取れる状況ではありませんでした（followup.doable）。言っても解決にならない浅い指摘になります。そうなってしまった前の原因（逆転のあと打開で中央を取り切れなかった、など）を試合の前のほうで探し、macro か前の場面の指摘にしてください（D138）`);
  const near_first = clampStr(f.near_first, 120);
  return { t, to, saw, did, doable, doable_saw, ...(near ? { near } : {}), ...(near_first ? { near_first } : {}) };
}
export const FOLLOWUP_DOABLE = ['できた', 'できなかった'];
// D138: 後衛は手前の敵から処理して自衛が先（K19）。目標の敵を狙う指摘の前に、キミに近づいていた敵を見る
const BACKLINE = w => /後衛/.test(w.role || '') || /超長/.test(w.range || '');
const OBJ_TARGET = /乗り手|乗ってる(人|敵)|乗っている(人|敵)|ホコ持ち|ホコを持(つ|って)(人|敵)|(ヤグラ|ホコ)の(人|敵)/;
function checkBackline(weapon, scenes, macro) {
  if (!weapon || !BACKLINE(weapon)) return;
  for (const sc of scenes) {
    if (!sc.followup) continue;
    if (!sc.followup.near) throw new Error(`${weapon.name}は後衛（ブキ辞書: ${weapon.role}・射程${weapon.range}）なので、場面 ${sc.id} の followup.near に、そのときキミに近づいていた敵（ブキ・スペシャル・位置。いなければ「いない」）を書いてください。後衛は手前の敵から処理して自衛するのが先です（K19、D138）`);
    const adv = [sc.telop, ...sc.take, ...(macro && macro.point ? [macro.point] : [])].find(t => OBJ_TARGET.test(String(t)));
    if (adv && !/^(いない|いなかった|なし|無し)/.test(sc.followup.near) && !sc.followup.near_first) throw new Error(`場面 ${sc.id}: 後衛のキミに「${adv}」と目標の敵を狙わせる指摘ですが、手前に「${sc.followup.near}」が来ていました。放置するとキミがやられて後ろが空きます（K16・K19）。手前の敵を先に処理する指摘にするか、それでも目標を狙うべき理由を followup.near_first に書いてください（D138）`);
  }
}
// D130: 試合の勝敗を大きく分けた前提（マクロ）を先に決める
function normMacro(m) {
  if (!m || typeof m !== 'object') throw new Error('macro（{ decided_by, evidence, point } か、前提の問題が無いときは { decided_by, evidence, none_reason }）を書いてください。場面の細かい操作より先に、試合全体で勝敗を大きく分けたことを決めます（D130）');
  const decided_by = clampStr(m.decided_by, 120), evidence = strList(m.evidence, 4, 120), point = clampStr(m.point, 20), none_reason = clampStr(m.none_reason, 120);
  if (!decided_by) throw new Error('macro.decided_by に、試合の勝敗を大きく分けたことを書いてください（D130）');
  if (!evidence.length) throw new Error('macro.evidence に、試合全体のコマやカウントで見た根拠を時刻つきで書いてください（D130）');
  if (!point && !none_reason) throw new Error('macro.point（前提・立ち回りとしてこうすべき）か、大きな前提の問題が無いなら macro.none_reason を書いてください（D130）');
  const tiers = priorityRows().length || 5, tier = Number(m.tier), skipped = strList(m.skipped, 8, 120);
  if (point) {
    if (!Number.isInteger(tier) || tier < 1 || tier > tiers) throw new Error(`macro.tier に、macro.point が優先の段（knowledge.priority）の何段目かを 1〜${tiers} で書いてください（D131）`);
    if (skipped.length < tier - 1) throw new Error(`macro.point は段 ${tier} なので、macro.skipped に上の段（段 1〜${tier - 1}）それぞれについて「できていた・当てはまらない」理由を書いてください。上の段から順に確かめます（D131）`);
  } else if (skipped.length < tiers) throw new Error(`macro.none_reason のときは、macro.skipped に段 1〜${tiers} それぞれ、できていた・当てはまらない理由を書いてください（D131）`);
  return { decided_by, evidence, point, ...(point ? { tier, skipped: skipped.slice(0, tier - 1) } : { none_reason, skipped }) };
}
// D136: 前に言った指摘のくり返しは短くし、毎回まだ言っていない気づきを 1 つ足す。できるようになったことも見る
const normPt = t => String(t || '').replace(/[\s、。！!？?]/g, '');
function normNovelty(n, macro, history) {
  if (!n || typeof n !== 'object') throw new Error('novelty（{ repeats, new, new_from, improved か improved_none }）を書いてください。knowledge.history（これまでの解説で言ったこと）と比べて、くり返しの指摘はひとことで流し、まだ言っていない気づきを毎回 1 つ足します（D136）');
  const said = new Map();
  for (const h of history) for (const p of [h.point, ...(h.points || []), h.new].filter(Boolean)) said.set(normPt(p), p);
  const repeats = strList(n.repeats, 4, 20), unknown = repeats.filter(p => !said.has(normPt(p)));
  if (unknown.length) throw new Error(`novelty.repeats の「${unknown.join('」「')}」は knowledge.history にありません。history の指摘の言葉そのままで書いてください（D136）`);
  const mp = macro && macro.point;
  if (mp && said.has(normPt(mp)) && !repeats.some(p => normPt(p) === normPt(mp))) throw new Error(`macro.point「${mp}」は前の解説でも言っています（knowledge.history）。novelty.repeats に入れて、その話はひとことで流してください（D136）`);
  const nw = clampStr(n.new, 20), from = clampStr(n.new_from, 120);
  if (!nw) throw new Error('novelty.new に、今回の新しい気づき（まだ言ったことのない指摘、20 字以内）を 1 つ書いてください（D136）');
  if (said.has(normPt(nw))) throw new Error(`novelty.new「${nw}」は前の解説で言っています。まだ言ったことのない観点にしてください（D136）`);
  if (repeats.length && mp && normPt(nw) === normPt(mp)) throw new Error('macro.point が前と同じなので、novelty.new には「加えてこうしてもいいかも」という別の指摘を書いてください（D136）');
  if (!from) throw new Error('novelty.new_from に、新しい気づきを映像のどこで確かめたか（時刻つき）を書いてください（D136）');
  const improved = clampStr(n.improved, 120), improved_none = clampStr(n.improved_none, 120);
  if (history.length && !improved && !improved_none) throw new Error('novelty.improved（前の解説で言ったことが今回できていた場面、時刻つき）か novelty.improved_none（無かった理由）を書いてください（D136）');
  return { repeats, new: nw, new_from: from, ...(improved ? { improved } : improved_none ? { improved_none } : {}) };
}
// D131: 自分のブキと、その役割に合わない指摘
const PAINT_ADVICE = /塗(り|っ)[^。、！？!?]{0,6}?(に回|に行|合いを|合おう|広げよう|返そう|て確保|ていこう|ておこう|よう|べき)|塗りに回|塗り合いをしよう|塗って確保/;
function normWeapon(w) {
  if (!w || typeof w !== 'object' || !clampStr(w.name, 30)) throw new Error('weapon（{ name, from }）に、映像で確かめた自分のブキ名と、どこで確かめたかを書いてください。指摘をブキの役割に合わせるためです（D131）');
  const name = clampStr(w.name, 30), from = clampStr(w.from, 80);
  if (!from) throw new Error('weapon.from に、自分のブキを映像のどこで確かめたかを書いてください（D131）');
  const row = weaponRow(name);
  if (!row) throw new Error(`weapon.name「${name}」がブキ辞書にありません。get_reference の weapon_dict の表記に合わせてください（D131）`);
  return { name: row.name, from, range: row.range, paint: row.paint, role: row.role };
}

// 台本が無いときの下書き（--draft。映像を見ていない確かめ用。ため口で、語尾に「のだ」は付けない。見立ては assess.key ごとの言い方）
const say = a => String(a || '').replace('v', '対');
const secJa = t => { const s = Math.max(0, Math.round(t)); return s >= 60 ? `${Math.floor(s / 60)}分${s % 60 ? `${s % 60}秒` : ''}` : `${s}秒`; };
const WHO_ZUN = { 'あなた': 'キミが落ちて', '味方': '味方が落ちて', '敵（あなたのキル）': 'キミが倒して', '敵': '敵が落ちて' };
const RULE_SHORT = { ガチエリア: 'エリア', ガチヤグラ: 'ヤグラ', ガチホコバトル: 'ホコ', ガチアサリ: 'アサリ', ナワバリバトル: 'ナワバリ' };
const zunMe = me => me.deaths.length ? `キミはその間の${secJa(me.deaths[0])}に落ちてるね。` : me.down_at_start ? 'キミはこのとき復活待ちだった。'
  : me.kills.length ? `キミもその間に${me.kills.length}人倒してるね。` : 'キミは倒しも落ちもしてないから、どこで何をしてたかは録画で見てみよう。';
const ZUN_TAKE = {
  big_adv_dakai_miss: s => [`打開の途中で${say(s.facts.situation.alive)}まで有利を作ったのに、カウントを取り返せてないね。2人差は戦力で約4倍だから、ここは一気に前に出て打開しきる場面だね。`, zunMe(s.facts.situation.me)],
  big_adv_miss: s => [`${say(s.facts.situation.alive)}の大きな有利があったのに、カウントにつながってないね。相手が戻る前に目標に向かいたかった。`, zunMe(s.facts.situation.me)],
  big_adv_conv: s => [`${say(s.facts.situation.alive)}の有利を作って、そのままカウントを${s.facts.situation.gain}進めてるね。有利をちゃんと目標に変えられてるね！`],
  big_adv: s => [`${say(s.facts.situation.alive)}の大きな有利ができてるね。`, zunMe(s.facts.situation.me)],
  last_alive_down: s => [`味方が全員落ちて、キミ1人になった。そのあとキミも落ちて全滅だね。`, '1人残ったら、倒しに行くより下がるか隠れて、味方の復活を待つ方が押し込まれずに済む。どこにいたかは録画で見てみよう。'],
  last_alive_ok: s => ['味方が全員落ちてキミ1人になったけど、ちゃんと生き残ってるね。全滅しなかったのは大きい！'],
  kanmon_lost: s => s.facts.situation.timing === 'measured'
    ? [`相手のヤグラがカンモンに着いてから${Math.round(s.facts.situation.sec)}秒で突破された。カンモンで止まってる間が、乗ってる人を落とすいちばんのチャンスだね。`, zunMe(s.facts.situation.me)]
    : ['相手のヤグラにカンモンを突破された。カンモンで止まってる間が、乗ってる人を落とすいちばんのチャンスだね。'],
  kanmon_break: s => s.facts.situation.timing === 'measured'
    ? [`カンモンを${Math.round(s.facts.situation.sec)}秒で突破してるね！突破したカンモンではもう止まらないから、大きな前進だね。`]
    : ['カンモンを突破してるね！突破したカンモンではもう止まらないから、大きな前進だね。'],
  outnumbered_death: s => [`落ちる前から${say(s.self.deaths[0].alive)}で、もう不利だった。`, '人数不利は1人差でも戦力差がかなり大きいから、ここは下がって味方がそろうのを待つのが正解だね。'],
  first_death_lead: () => ['カウントはリードしてた。リード中は待って迎え撃てばいいから、ここで先に仕掛けて落ちるのはもったいないね。'],
  first_death_dakai: () => ['打開は味方とそろって入るのが基本だね。先に落ちると3対4からの打開になって、かなり苦しい。'],
  wipe: s => [`短い間に味方が${s.facts.own_down}人落ちた。`, 'まとめて落ちると押し込まれるから、誰か1人でも下がって生き残るのが大事だね。'],
  first_death: () => ['4対4の1人目は重い。復活まで約8.5秒は3対4だから、確実に勝てる撃ち合いじゃなければ避けたい。'],
  trade_up: s => [`${say(s.self.deaths[0].alive)}で有利だったのに相打ちだね。有利なときは1対1を受けずに、数で押せばよかった。`],
  absent: () => ['このときキミは復活待ちで、3人で受けることになった。その前のデスがここで響いてるね。'],
  heavy_death: s => [`落ちた直後にエリアを取られて、カウントを${s.facts.run.delta}進められた。`, 'エリアの手前で落ちると重い。どこで落ちたかは録画で見てみよう。'],
  enemy_tower: s => [`ヤグラを${s.facts.run.delta}も進められた。乗ってる人を早く落として止めたかった。`],
  enemy_area: s => [`1回で${s.facts.run.delta}カウント取られた。確保されたら、まずエリアを塗り返して止めるのが先だね。`],
  enemy_rain: s => [`1回の進軍で${s.facts.run.delta}進められた。ホコを持ってる人を早く落とせば、ここまで進まないね。`],
  lost_number: () => ['ここで人数差をつけられて、流れが相手に行った。不利なときは下がって立て直す。'],
  first_kill_conv: s => ['4対4から先に倒して人数有利を作って、そのままカウントを取り切ってるね。', `有利な約8.5秒をちゃんと目標に使えてる、いい形だね！`],
  first_kill: () => ['4対4から先に倒したのはナイスだね！', 'この有利をカウントにつなげられると、もっと強い。'],
  trade_down: s => [`${say(s.self.deaths[0].alive)}の不利なところで相打ちにして、差を広げさせてないね。地味だけど大事だね。`],
  dakai_ok: s => [`押し込まれてたところから、敵を${s.facts.enemy_down}人落として取り返してるね。そろって入れた打開だね！`],
  kill_conv: s => [`倒して有利を広げて、カウントを${s.facts.run.delta}進めてるね。人数有利を目標に変えられてるね！`],
  enemy_wipe: s => [`短い間に敵を${s.facts.enemy_down}人まとめて落としてるね。まとめて倒すと長く有利でいられる。`],
  gain_number: () => ['人数差をつけて流れを持ってきた。有利になったら、すぐ目標に向かう。']
};
const ZUN_TELOP = {
  big_adv_dakai_miss: '有利のうちに打開しきる', big_adv_miss: '有利なら目標へ向かう', big_adv_conv: '有利をそのまま目標へ', big_adv: '有利なら前に出る',
  last_alive_down: '1人残ったら下がって待つ', last_alive_ok: '1人残ったら生き残る', kanmon_lost: 'カンモンで乗り手を落とす', kanmon_break: 'カンモンは複数人で乗る',
  outnumbered_death: '不利なら下がって待つ', first_death_lead: 'リード中は待って迎え撃つ', first_death_dakai: '打開はそろって入る', wipe: '1人は下がって生き残る',
  first_death: '1人目で落ちない', trade_up: '有利なら数で押す', absent: '攻められる前に落ちない', heavy_death: 'エリア手前で落ちない',
  enemy_tower: '乗ってる人を早く落とす', enemy_area: '確保されたらまず塗り返す', enemy_rain: 'ホコ持ちを早く落とす', lost_number: '不利なら下がって立て直す',
  first_kill_conv: '先に倒して目標へ', first_kill: '先に倒したら目標へ', trade_down: '不利なら相打ちでもOK', dakai_ok: 'そろって入る打開',
  kill_conv: '有利になったら目標へ', enemy_wipe: 'まとめて倒して押し込む', gain_number: '有利になったら目標へ'
};
function zunWhat(s) {
  const f = s.facts, steps = (f.seq || []).filter(x => x.after), out = [];
  if (steps.length >= 2 && f.alive_before) out.push(`${secJa(s.t)}、${say(f.alive_before)}から、${steps.slice(0, 4).map(x => `${WHO_ZUN[x.who]}${say(x.after)}`).join('、')}になった。`);
  else if (f.fight && f.net) out.push(`${secJa(s.t)}、${f.net > 0 ? `敵が${f.enemy_down}人` : `味方が${f.own_down}人`}落ちた。`);
  if (f.run) out.push(f.run.side === 'own' ? `そこからカウントを${f.run.delta}進めた！` : `そのあと相手にカウントを${f.run.delta}進められた。`);
  const sit = f.situation;
  if (sit && sit.kind === 'kanmon' && sit.reach_t != null) out.unshift(`${secJa(sit.reach_t)}、${sit.side === 'own' ? 'こっちの' : '相手の'}ヤグラがカンモン${sit.n}に着いた。`);
  else if (sit && sit.kind === 'kanmon') out.unshift(`${secJa(sit.break_between[1])}までに、${sit.side === 'own' ? 'こっちの' : '相手の'}ヤグラがカンモン${sit.n}を突破した。`);
  if (sit && (sit.kind === 'last_alive' || sit.kind === 'big_adv') && !out.some(x => x.includes(say(sit.alive)))) out.unshift(`${secJa(sit.focus)}、${say(sit.alive)}になった。`);
  if (sit) return out.slice(0, 2);
  const me = s.self || { deaths: [], kills: [] };
  if (s.self_role === 'trigger_good') out.push('最初に倒したのはキミだね！');
  else if (s.self_role === 'trigger_bad') out.push('4対4から最初に落ちたのはキミだね。');
  else if (s.self_role === 'involved' && me.deaths.length) out.push(me.deaths[0].alive ? `キミは${say(me.deaths[0].alive)}のところで落ちてるね。` : 'キミもここで落ちてるね。');
  else if (s.self_role === 'involved') out.push('キミも倒してるね。');
  else if (s.self_role === 'absent') out.push('キミはこのとき復活待ちだった。');
  if (!out.length) out.push(s.dir === 'good' ? `${secJa(s.t)}、流れがこっちに来た。` : `${secJa(s.t)}、流れが相手に行った。`);
  return out.slice(0, 3);
}
export function defaultScript(pkg) {
  const m = pkg.match || {}, rs = RULE_SHORT[m.rule] || m.rule || '', n = pkg.scenes.length;
  const scenes = pkg.scenes.map(s => {
    const a = s.assess || {};
    return { id: s.id, seen: [], narration: zunWhat(s),
      take: (ZUN_TAKE[a.key] || ZUN_TAKE[s.dir === 'good' ? 'gain_number' : 'lost_number'])(s), telop: clampStr(ZUN_TELOP[a.key] || a.next || '', 20) };
  });
  const pts = [...new Set(scenes.map(s => s.telop).filter(Boolean))].slice(0, 3);
  return {
    format: SCRIPT_FORMAT, id: pkg.id, draft: true,
    intro: [`${m.stage || ''}の${rs}、流れが動いたところを${n}つ見ていこう！`],
    scenes,
    summary: { points: pts, narration: ['次の試合では、このどれかひとつだけ意識してみよう。じゃあまたね！'] }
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

// ---- 読み上げ（D118: ずんだもん＝VOICEVOX だけ。起動していなければ、入っている VOICEVOX のエンジンを起動する） ----
export const VOICEVOX_SITE = 'https://voicevox.hiroshiba.jp/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function voicevoxUp(base) {
  try { const c = new AbortController(); const t = setTimeout(() => c.abort(), 1500); const r = await fetch(`${base}/version`, { signal: c.signal }); clearTimeout(t); return r.ok; } catch { return false; }
}
/** 入っている VOICEVOX のエンジン（run.exe）の候補。既定のインストール先（ユーザーごと・全員）と、新旧の置き場所 */
export function voicevoxEngines(extra) {
  const la = process.env.LOCALAPPDATA, pf = process.env.ProgramFiles, out = [extra];
  for (const b of [la && path.join(la, 'Programs', 'VOICEVOX'), pf && path.join(pf, 'VOICEVOX')]) if (b) out.push(path.join(b, 'vv-engine', 'run.exe'), path.join(b, 'run.exe'));
  return out.filter(Boolean);
}
/** VOICEVOX につながるようにする。自分で起動したら、その子プロセスを返す（終わったら止める） */
export async function ensureVoicevox(opt, log = () => {}) {
  if (await voicevoxUp(opt.voicevox)) return null;
  const exe = voicevoxEngines(opt.voicevoxPath).find(p => fs.existsSync(p));
  if (!exe) throw new Error(`VOICEVOX が見つかりません。読み上げはずんだもん（VOICEVOX）を使うので、公式サイト ${VOICEVOX_SITE} から VOICEVOX を入れてください。入れたあとは、ここから自動で起動します`);
  const u = new URL(opt.voicevox);
  log(`VOICEVOX のエンジンを起動します（${exe}）`);
  const p = spawn(exe, ['--host', u.hostname, '--port', u.port || '50021'], { windowsHide: true, stdio: 'ignore', cwd: path.dirname(exe) });
  p.on('error', () => {});
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await voicevoxUp(opt.voicevox)) return p;
    if (p.exitCode != null) break;
  }
  try { p.kill(); } catch { /* 止まっている */ }
  throw new Error('VOICEVOX のエンジンが起動しませんでした（90 秒待ちました）。VOICEVOX のアプリを開いてから、もう一度作ってください');
}
/** ずんだもん（ノーマル）の話者 ID。/speakers から名前で探す（見つからなければ 3） */
async function zundamon(base) {
  try {
    const r = await fetch(`${base}/speakers`); const list = await r.json();
    const z = list.find(s => s.name === 'ずんだもん'), st = z && (z.styles.find(x => x.name === 'ノーマル') || z.styles[0]);
    if (st) return st.id;
  } catch { /* 古い VOICEVOX */ }
  return 3;
}
async function voicevoxSay(text, { voicevox, speed }, speaker) {
  const q = await fetch(`${voicevox}/audio_query?text=${encodeURIComponent(text)}&speaker=${speaker}`, { method: 'POST' });
  if (!q.ok) throw new Error(`VOICEVOX audio_query ${q.status}`);
  const query = await q.json(); query.speedScale = speed; query.intonationScale = 1.15; query.prePhonemeLength = 0.05; query.postPhonemeLength = 0.05;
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
/**
 * 文の一覧 → 文ごとの WAV。既定はずんだもん（VOICEVOX）で、無ければエラー（ほかの声に勝手に替えない）。
 * sapi（Windows の声）と none（音なし・字幕だけ）は、明示したとき（確かめ用）だけ。
 */
export async function synthesize(texts, wd, opt, log = () => {}) {
  const want = !opt.tts || opt.tts === 'auto' ? 'voicevox' : opt.tts;
  if (want === 'voicevox') {
    const started = await ensureVoicevox(opt, log);
    try {
      const sp = await zundamon(opt.voicevox), out = [];
      for (const t of texts) out.push(await voicevoxSay(t, opt, sp));
      return { engine: 'voicevox', credit: 'VOICEVOX:ずんだもん', wavs: out.map(wavInfo) };
    } finally { if (started) { try { started.kill(); } catch { /* 止まっている */ } } }
  }
  if (want === 'sapi') {
    if (process.platform !== 'win32') throw new Error('Windows の音声合成は Windows でだけ使えます');
    return { engine: 'sapi', credit: null, wavs: (await sapiSayAll(texts, wd)).map(wavInfo) };
  }
  if (want !== 'none') throw new Error(`読み上げの指定が違います: ${want}（voicevox / sapi / none）`);
  // 音なし: 文の長さから表示時間を決める（1 字 0.14 秒、最低 1.8 秒）
  const fmt = silentFmt(), info = { byteRate: 48000, align: 2 };
  return { engine: 'none', credit: null, wavs: texts.map(t => wavInfo(wavFrom(fmt, silence(info, Math.max(1.8, [...t].length * 0.14))))) };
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

/** 文の WAV を、決めた時刻（offsets 秒）に置く（前の文と重なれば後ろへずらす）→ { buf, dur, parts } （D137） */
function joinWavsAt(wavs, offsets, gap = 0.25) {
  if (!wavs.length) return joinWavs([]);
  const f = wavs[0], chunks = [], parts = []; let t = 0;
  wavs.forEach((w, i) => {
    if (!w.fmt.equals(f.fmt)) throw new Error('読み上げの音声の形式がそろっていません');
    const st = Math.max(offsets[i] || 0, i ? t + gap : 0);
    if (st > t) { chunks.push(silence(f, st - t)); t = st; }
    parts.push({ start: t, dur: w.dur }); chunks.push(w.data); t += w.dur;
  });
  return { buf: wavFrom(f.fmt, Buffer.concat(chunks)), dur: t, parts };
}
/**
 * 文の時刻から「映す範囲（ショット）」を決める（D137）。spans は文ごとの [始め, 終わり]（試合の秒）。
 * 前の文の範囲から GAP 秒以内なら同じショットでつなぎ、離れていれば切る（間は映さない）。
 * 返り値: [{ from, to, idx:[文の番号] }]。from は最初の出来事の PRE 秒前、to は最後の出来事の POST 秒後
 */
export const SHOT = { PRE: 3, POST: 2, GAP: 12 };
export function shotsOf(spans) {
  const out = [];
  spans.forEach(([a, b], i) => {
    const cur = out[out.length - 1];
    if (cur && a >= cur.a0 && a <= cur.b1 + SHOT.GAP) { cur.idx.push(i); cur.b1 = Math.max(cur.b1, b); }
    else out.push({ a0: a, b1: b, idx: [i] });
  });
  return out.map(x => ({ from: Math.max(0, x.a0 - SHOT.PRE), to: x.b1 + SHOT.POST, idx: x.idx }));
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
// ポンと出る（小さく出て、少し大きくなって戻る）。fx は台本の文を通さない固定の演出だけ（esc しない）
const POP = '{\\fscx35\\fscy35\\t(0,160,\\fscx112\\fscy112)\\t(160,280,\\fscx100\\fscy100)}';
const FADE = '{\\fad(120,150)}';
function ass(font, events) {
  // 色は &HAABBGGRR。ずんだもんの緑（縁取り）・黄色（ここ！・テロップ）
  const st = (name, size, primary, outline, back, bold, border, ol, sh, align, ml, mr, mv) => `Style: ${name},${font},${size},${primary},&H000000FF,${outline},${back},${bold},0,0,0,100,100,0,0,${border},${ol},${sh},${align},${ml},${mr},${mv},1`;
  const G = '&H001F7D2E', Y = '&H004DE1FF', K = '&H00000000';
  return ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1280', 'PlayResY: 720', 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    st('Sub', 40, '&H00FFFFFF', G, '&H96000000', -1, 1, 4, 1, 2, 40, 40, 14),
    st('Telop', 40, Y, K, '&H96000000', -1, 1, 4, 1, 8, 40, 40, 0),
    st('Point', 40, '&H00FFFFFF', G, '&H80000000', -1, 1, 5, 2, 5, 40, 40, 0),
    st('Credit', 18, '&H00C8C8C8', K, '&H80000000', 0, 1, 1, 0, 9, 12, 12, 0),
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events.map(e => `Dialogue: ${e.layer ?? 0},${tc(e.s)},${tc(e.e)},${e.style},,0,0,${e.mv ?? 0},,${e.pos ? `{\\pos(${e.pos[0]},${e.pos[1]})}` : ''}${e.fx || ''}${esc(e.text)}`), ''].join('\n');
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
  const blur = /\sgblur\s/.test(f.out) ? 'gblur=sigma=12' : /\sboxblur\s/.test(f.out) ? 'boxblur=10:2' : null;
  return { subs: /\ssubtitles\s/.test(f.out), venc, blur };
}
async function hasAudio(ff, file) { const r = await run(ff, ['-hide_banner', '-i', file]); return /Stream #.*Audio:/.test(r.err); }
async function ffmpeg(ff, args, cwd) {
  const r = await run(ff, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd });
  if (r.code !== 0) throw new Error(`ffmpeg が失敗しました: ${(r.err || '').trim().split('\n').slice(-3).join(' / ')}`);
}

/**
 * mp4 を作る。pkg は buildPackage、script は normalizeScript 済み（--draft のときだけ defaultScript）。
 * 画面の作り（D119）: ゲーム画面を 960×540 にして上に置き、下の 180px をセリフの帯にする（字幕がゲーム画面にかからない）。
 *   帯の上の段 … こうすべきという指摘（telop）。帯の下の段 … セリフの字幕。右上の隅にクレジット「VOICEVOX:ずんだもん」
 *   ゲーム画面には文字を重ねない（「ここ！」「根拠:」・札・題は出さない）。まとめだけ、ぼかした映像の上に指摘（points）を並べる
 *   つかみ … いちばん大きい場面の映像（少し暗く）で intro を読む
 *   場面 … 切り出しの映像で narration → きっかけの前後を 0.5 倍のスローで take（帯の上の段に telop）
 *   まとめ … 最後の場面の映像をぼかして、points を並べ、summary.narration を読む
 * 返り値: { out, engine, credit, duration, warnings }
 */
export async function render(r, pkg, script, opt = {}, log = () => {}) {
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opt).filter(([, v]) => v !== undefined)) }, warnings = [], warn = m => { warnings.push(m); log('注意: ' + m); };
  if (!hasVideo(r)) throw new Error('この試合の録画が見つかりません（録画のある PC で、録画を動かしていない状態で実行してください）');
  const wd = o.workDir || workDirOf(r.id, o.exportDir); fs.mkdirSync(wd, { recursive: true });
  const ff = o.ffmpeg || findFfmpeg(o.exportDir), caps = await ffmpegCaps(ff);
  if (!caps.subs) warn('この ffmpeg は字幕（libass）に対応していないので、字幕なしで作ります');
  const font = o.font || (process.platform === 'win32' ? 'Meiryo' : 'Noto Sans CJK JP');
  const W = o.width, H = o.height, FPS = o.fps, GW = Math.round(W * 0.75 / 2) * 2, GH = Math.round(H * 0.75 / 2) * 2, BAND = H - GH;
  const vscale = `scale=${GW}:${GH}:force_original_aspect_ratio=decrease,setsar=1`, vpad = `pad=${W}:${H}:(ow-iw)/2:0:color=0x101418,fps=${FPS}`;
  const AF = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
  const enc = [...caps.venc, '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];
  const LEAD = 0.5, dim = 'colorchannelmixer=rr=0.55:gg=0.55:bb=0.55';

  // 読み上げ（全部の文をまとめて合成）。並び: つかみ, 場面ごとに [起きたこと, 見立て], まとめ
  const blocks = [script.intro, ...script.scenes.flatMap(s => [s.narration, s.take || []]), script.summary.narration];
  const flat = blocks.flatMap(b => b.filter(Boolean));
  const syn = await synthesize(flat, wd, o, log); let k = 0;
  const raw = blocks.map(b => b.filter(Boolean).map(() => syn.wavs[k++]));
  const voiced = raw.map(ws => joinWavs(ws, 0.25));
  const credit = syn.credit;
  if (script.draft) warn('映像を見ていない下書きの台本で作りました（--draft。確かめ用）');
  if (syn.engine !== 'voicevox') warn(syn.engine === 'none' ? '読み上げなし（字幕だけ）で作りました' : 'ずんだもんではなく Windows の声で作りました（確かめ用）');

  const segs = [], audioIn = await hasAudio(ff, r.video.path), m = pkg.match, last = (o.gameVolume ?? 0.3);
  const subsOf = (parts, texts, at = LEAD) => parts.map((p, i) => ({ s: at + p.start, e: at + p.start + p.dur + 0.2, style: 'Sub', text: wrapJa(texts[i], 28), fx: FADE }));
  const cred = D => (credit ? [{ s: 0, e: D, style: 'Credit', text: credit, pos: [W - 12, GH + 6], layer: 2 }] : []);
  const telopAt = [W / 2, GH + 12];
  const sf = name => (caps.subs ? `,subtitles=f=${name}` : '');
  const at = t => Math.max(0, r.video.battle_start_pos + t);
  const gameA = vol => (audioIn ? `[0:a]${AF},volume=${vol},apad[ga]` : `anullsrc=r=48000:cl=stereo[ga]`);
  const mixA = `[1:a]${AF},adelay=${Math.round(LEAD * 1000)}:all=1,apad[na];[ga][na]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[a]`;
  const write = (name, v, ev) => { fs.writeFileSync(path.join(wd, `${name}.wav`), v.buf); fs.writeFileSync(path.join(wd, `${name}.ass`), ass(font, ev)); };
  // 録画の一部（src 秒から len 秒）を D 秒にする。足りない分は最後のコマで止める
  const clipSeg = async (name, src, len, D, vf, vol) => {
    const pad = Math.max(0, D - len) + 0.2;
    await ffmpeg(ff, ['-ss', src.toFixed(2), '-t', len.toFixed(2), '-i', r.video.path, '-i', `${name}.wav`,
      '-filter_complex', `[0:v]${vscale}${vf ? ',' + vf : ''},${vpad},tpad=stop_mode=clone:stop_duration=${pad.toFixed(2)}${sf(`${name}.ass`)}[v];${gameA(vol)};${mixA}`,
      '-map', '[v]', '-map', '[a]', ...enc, '-t', D.toFixed(2), `${name}.mp4`], wd);
    segs.push({ file: `${name}.mp4`, dur: D, start: segs.reduce((a, x) => a + x.dur, 0) });
  };
  // D137: 文の時刻に合わせて映す。ショットごとに、最初の出来事の少し前から最後の出来事の少し後まで（読み上げが長ければその分も実際の映像）
  const verify = [], late = [];
  const shotSegs = async (name, spans, ws, texts, { vf = null, vol = last, label }) => {
    for (const [j, sh] of shotsOf(spans).entries()) {
      const offs = [], wv = sh.idx.map(i => ws[i]);
      let t = 0;
      sh.idx.forEach((i, q) => { const o = Math.max(LEAD, spans[i][0] - sh.from - 0.6, q ? t + 0.25 : 0); offs.push(o - LEAD); t = o + ws[i].dur; });
      const v = joinWavsAt(wv, offs), D = Math.max(sh.to - sh.from, LEAD + v.dur + 0.6), nm = `${name}_${j}`;
      write(nm, v, [...subsOf(v.parts, sh.idx.map(i => texts[i])), ...cred(D)]);
      await clipSeg(nm, at(sh.from), D, D, vf, vol);
      const seg = segs[segs.length - 1];
      sh.idx.forEach((i, q) => {
        const say = LEAD + v.parts[q].start, ev = [...new Set(spans[i])].map(g => Math.round((seg.start + g - sh.from) * 100) / 100);
        if (say > spans[i][1] - sh.from + 1) late.push(`${label} ${i + 1} 文目は、出来事（${spans[i][1]}秒）より ${(say - (spans[i][1] - sh.from)).toFixed(1)} 秒遅れて流れます`);
        verify.push({ n: verify.length + 1, where: label, text: texts[i], at: spans[i], video_t: ev, say_t: Math.round((seg.start + say) * 100) / 100 });
      });
      log(`${label} ${j + 1} 個目の範囲 ${sh.from.toFixed(1)}〜${(sh.from + D).toFixed(1)} 秒（${D.toFixed(1)} 秒）`);
    }
  };
  const trigOf = ps => (ps.trigger ? ps.trigger.t : ps.t);

  // 1) つかみ: いちばん大きい場面の映像（少し暗く）で intro を読む
  if (script.intro_at) await shotSegs('seg0', script.intro_at, raw[0], script.intro.filter(Boolean), { vf: dim, vol: last * 0.6, label: 'つかみ' });
  else { const top = [...pkg.scenes].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0], v = voiced[0];
    const D = Math.max(3.2, LEAD + v.dur + 0.5), src = at(trigOf(top) - 1.5);
    write('seg0', v, [...subsOf(v.parts, script.intro.filter(Boolean)), ...cred(D)]);
    await clipSeg('seg0', src, Math.min(D, 6), D, dim, last * 0.6); log(`つかみ ${D.toFixed(1)} 秒`); }

  // 2) 場面: 映像＋起きたこと → スローで見立て（帯の上の段に指摘）
  for (let i = 0; i < script.scenes.length; i++) {
    const sc = script.scenes[i], ps = pkg.scenes.find(s => s.id === sc.id), n = i + 1;
    const vA = voiced[1 + 2 * i], vB = voiced[2 + 2 * i];
    if (sc.at) await shotSegs(`seg${n}a`, sc.at, raw[1 + 2 * i], sc.narration, { label: `場面 ${n}（${sc.id}）` });
    else {
      const clipLen = ps.clip[1] - ps.clip[0], D = Math.max(clipLen, LEAD + vA.dur + 0.6);
      write(`seg${n}a`, vA, [...subsOf(vA.parts, sc.narration), ...cred(D)]);
      await clipSeg(`seg${n}a`, at(ps.clip[0]), clipLen, D, null, last); log(`場面 ${n}（${sc.id}）${D.toFixed(1)} 秒`);
    }
    if (!(sc.take && sc.take.length)) continue;
    // スロー: きっかけの 2.5 秒前から 0.5 倍。読み上げが長ければ、その分だけ元の映像を長く使う（止まった絵にしない。D119）。ゲームの音は消す
    const DB = Math.max(8, LEAD + vB.dur + 0.6), srcLen = Math.min(DB / 2 + 0.2, 14), s0 = Math.max(0, (Number.isFinite(sc.focus) ? sc.focus : trigOf(ps)) - Math.min(2.5, srcLen / 2));
    write(`seg${n}b`, vB, [...(sc.telop ? [{ s: 0.3, e: DB, style: 'Telop', text: sc.telop, pos: telopAt, fx: '{\\an8}' + FADE, layer: 1 }] : []),
      ...subsOf(vB.parts, sc.take), ...cred(DB)]);
    await clipSeg(`seg${n}b`, at(s0), srcLen, DB, `setpts=2*PTS,fps=${FPS}`, 0);
    if (Number.isFinite(sc.focus)) verify.push({ n: verify.length + 1, where: `場面 ${n}（${sc.id}）の見立て`, text: sc.take.join(' ') + (sc.telop ? `（指摘: ${sc.telop}）` : ''), at: [sc.focus, sc.focus], video_t: [Math.round((segs[segs.length - 1].start + (sc.focus - s0) * 2) * 100) / 100], say_t: Math.round((segs[segs.length - 1].start + LEAD) * 100) / 100 });
    log(`場面 ${n} のスロー ${DB.toFixed(1)} 秒`);
  }

  // 3) まとめ: 最後の場面の映像をぼかして、こうすべきという指摘を並べる
  { const v = voiced[voiced.length - 1], ps = pkg.scenes.find(s => s.id === script.scenes[script.scenes.length - 1].id), pts = script.summary.points;
    const D = Math.max(4.5, LEAD + v.dur + 1.0, 1.2 + 0.6 * pts.length + 2), top = GH / 2 - (pts.length - 1) * 40;
    const ev = [...pts.map((p, i) => ({ s: 0.5 + 0.6 * i, e: D, style: 'Point', text: p, pos: [W / 2, top + 80 * i], fx: POP, layer: 1 })),
      ...subsOf(v.parts, script.summary.narration), ...cred(D)];
    write('segz', v, ev);
    const lastT = sc => (sc.at ? Math.max(...sc.at.map(x => x[1])) + SHOT.POST : null), zEnd = lastT(script.scenes[script.scenes.length - 1]) ?? ps.clip[1];
    await clipSeg('segz', at(Math.max(0, zEnd - 3)), 3, D, [caps.blur, dim].filter(Boolean).join(','), 0); log(`まとめ ${D.toFixed(1)} 秒`); }

  // つなぐ
  fs.writeFileSync(path.join(wd, 'list.txt'), segs.map(s => `file '${s.file}'`).join('\n') + '\n');
  const out = o.out || defaultOut(r);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await ffmpeg(ff, ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-movflags', '+faststart', out], wd);
  for (const m of late) warn(m);
  const check = verify.length ? await verifySheets(ff, out, wd, verify, { W, GW, GH, FPS }).catch(e => { warn(`照らし合わせの一覧を作れませんでした: ${e.message}`); return null; }) : null;
  for (const f of fs.readdirSync(wd)) if (/^(seg\w+\.(mp4|ass|wav)|n\d+\.wav|tts_\d+\.wav|tts_jobs\.json|tts_sapi\.ps1|list\.txt)$/.test(f)) { try { fs.unlinkSync(path.join(wd, f)); } catch { /* ignore */ } }
  return { out, engine: syn.engine, credit: credit || null, duration: Math.round(segs.reduce((a, s) => a + s.dur, 0) * 10) / 10, warnings, ...(check ? { verify: check } : {}) };
}
/**
 * 仕上がりの照らし合わせ（D137）: 文ごとに、その文で話す出来事の瞬間（video_t）の出来上がった動画のコマを並べる（ゲーム画面だけ、3 列）。
 * Claude はこれを見て、文の内容（たおした・やられた・どちらが持っている など）がそのコマに映っているかを確かめ、合わなければ渡さない。
 * 返り値: { sheets:[ファイル], items:[{ n, where, text, at, video_t, say_t, frames:[コマの番号] }], how }
 */
export const VERIFY = { cols: 3, rows: 4, w: 640, h: 360 };
async function verifySheets(ff, out, wd, items, { W, GW, GH }) {
  const fd = path.join(wd, 'frames'); fs.mkdirSync(fd, { recursive: true });
  for (const f of fs.readdirSync(fd)) if (/^(verify_\d+\.jpg|v_\d+\.jpg)$/.test(f)) fs.unlinkSync(path.join(fd, f));
  const shots = []; items.forEach(it => { it.frames = it.video_t.map(t => { shots.push(t); return shots.length; }); });
  for (const [i, t] of shots.entries()) await ffmpeg(ff, ['-ss', Math.max(0, t).toFixed(2), '-i', out, '-frames:v', '1', '-vf', `crop=${GW}:${GH}:${(W - GW) / 2}:0,scale=${VERIFY.w}:${VERIFY.h}`, '-q:v', '4', path.join(fd, `v_${String(i + 1).padStart(3, '0')}.jpg`)]);
  const per = VERIFY.cols * VERIFY.rows, sheets = [];
  for (let p = 0; p * per < shots.length; p++) {
    const file = path.join(fd, `verify_${p + 1}.jpg`), n = Math.min(per, shots.length - p * per), rows = Math.ceil(n / VERIFY.cols);
    await ffmpeg(ff, ['-start_number', String(p * per + 1), '-i', path.join(fd, 'v_%03d.jpg'), '-vf', `tile=${VERIFY.cols}x${rows}:padding=4:color=white`, '-frames:v', '1', '-q:v', '4', file]);
    sheets.push(file);
  }
  for (const f of fs.readdirSync(fd)) if (/^v_\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(fd, f));
  return { sheets, items, how: `コマの一覧は ${VERIFY.cols} 列×${VERIFY.rows} 行で 1 枚。左上から右へ、行ごとに items[].frames の番号の順（1 枚目が 1〜${per}）。各コマは、その文で話す出来事の瞬間（video_t 秒）の出来上がった動画。文の内容がコマに映っているかを確かめ、合わなければ台本を直して作り直す（D137）` };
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
  fs.mkdirSync(wd, { recursive: true });
  if (a.package) await withSheets(r, pkg, { exportDir: dir, workDir: wd, ffmpeg: a.ffmpeg });
  fs.writeFileSync(path.join(wd, 'package.json'), JSON.stringify(pkg, null, 1));
  if (a.package) { console.log(JSON.stringify(pkg, null, 1)); return; }
  if (pkg.scenes.length < 2) throw new Error('この試合では流れが変わった場面が 2 つ見つかりませんでした');
  const sp = a.script || (fs.existsSync(path.join(wd, 'script.json')) ? path.join(wd, 'script.json') : null);
  if (!sp && !a.draft) throw new Error('台本（script.json）がありません。--package で素材とコマの一覧を作り、Claude に映像を見て台本を書いてもらってください（映像を見ない確かめ用は --draft）');
  const script = sp ? normalizeScript(JSON.parse(fs.readFileSync(sp, 'utf8')), pkg, { draft: !!a.draft }) : defaultScript(pkg);
  log(`試合 ${r.id}（${r.rule} ${r.stage}）、台本: ${sp || '見立ての下書き（映像を見ていない）'}`);
  writeStatus(r.id, dir, { state: 'rendering', started: new Date().toISOString(), pid: process.pid });
  try {
    const res = await render(r, pkg, script, { exportDir: dir, workDir: wd, out: a.out, tts: a.tts, voicevox: a.voicevox, voicevoxPath: a['voicevox-path'], font: a.font, ffmpeg: a.ffmpeg }, log);
    writeStatus(r.id, dir, { state: 'done', finished: new Date().toISOString(), ...res });
    console.log(JSON.stringify(res, null, 1));
  } catch (e) { writeStatus(r.id, dir, { state: 'failed', finished: new Date().toISOString(), error: e.message }); throw e; }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { process.stderr.write(`エラー: ${e.message}\n`); process.exit(1); });
