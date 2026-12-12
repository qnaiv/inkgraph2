// 解説動画の最小の流れ（D117・D118）: 試合を選ぶ → 流れが変わった場面を 2〜3 個 → 台本 → 字幕と読み上げつきの mp4。
// 場面選びと見立て（資料の観点に照らした意見と根拠）は turning_points.js（AI なし）。Claude が台本（script.json）を書けばそれを、無ければ見立てを元にした台本を読む。
// 動画化は ffmpeg（InkGraph 同梱）、読み上げはずんだもん（VOICEVOX）。VOICEVOX が起動していなければ、入っているエンジンを起動する。入っていなければエラー（公式サイトから入れる）。
// 依存ゼロ（Node 18 以上。Electron の ELECTRON_RUN_AS_NODE でも動く）。MCP サーバー（server.mjs）からも読み込まれる。
//
// コマンド（録画のある PC で）:
//   node desktop/mcp/explain_video.mjs --pick                 解説に向く試合の候補（直近 20 試合から）
//   node desktop/mcp/explain_video.mjs --id best --package    場面と見立て（Claude に渡す素材）を書くだけ
//   node desktop/mcp/explain_video.mjs --id best              mp4 を作る（台本があれば使う）
//   オプション: --id <試合ID|best> --script <台本.json> --out <mp4> --voicevox-path <run.exe> --export-dir <ai-export>
//              --tts sapi|none は確かめ用（ずんだもんではない声・音なし）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPT_FORMAT = 2;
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
    scenes: scenes.map(strip),
    view_names: Object.fromEntries(ids.filter(v => tp.VIEW_NAMES[v]).map(v => [v, tp.VIEW_NAMES[v]])),
    knowledge: { views, spec, stage: stageRow(r.stage, r.rule), weapon: 'この記録には自分のブキが入っていない。ブキの話は、コマで確かめて get_reference（weapon_dict）で引いたときだけ' },
    note: '時刻はバトル開始からの秒。views・assess.basis の番号（K04 など）は資料の行を指す内部の印で、動画には出さない。look は録画のコマで確かめる時刻（get_frames）。facts の値だけが事実（seq は攻め合いの中のやられの順と、そのあとの人数。alive は「自チーム（自分を含む）v 相手」）。assess は資料の観点に当てはめた見立て（意見・次に試すこと・根拠の ID）で、knowledge にその観点の行（turning-points.md）・仕様の数値（splatoon3-spec.md）・ステージ辞書のこのルールの行がある。「最初」と言えるのは self_role が trigger_good／trigger_bad のときだけ（4 対 4 で始まった攻め合いの 1 人目）。has_downs=false の書き出しは味方・敵のやられ時刻が無く、自分のデス・キルと death_ctx の人数だけ。検出はずれることがある（reviewed=false は人が確認していない）。'
  };
}
/** 台本の決まり（Claude に見せる） */
export const SCRIPT_GUIDE = [
  '台本（script）の形: { "title": "20字以内のつかみ", "intro": ["文"]（1〜2文）, "scenes": [{ "id": "s1", "caption": "20字以内", "narration": ["文"]（1〜3文。何が起きたか）, "take": ["文"]（1〜3文。見立て）, "telop": "24字以内。見立ての一言", "basis": "40字以内。根拠" }], "summary": { "points": ["24字以内"]（1〜3個。次に試すこと）, "narration": ["文"]（1〜2文） } }',
  '話し手はずんだもん。語尾は「〜のだ」「〜なのだ」、視聴者は「キミ」。友だちとリプレイを見ながら話すくらいラフに。です・ます調や「振り返ります」「見ていきましょう」のような硬い言い方、教科書のような言い回しはしない。intro は前置きなしで、いちばん大きい場面を一言でつかむ。',
  '1 文は 60 字以内。読み上げるので、記号・英字・カッコを避ける。人数は「2対4」、時刻は「1分40秒」のように言う。',
  'narration は素材の facts の事実だけ（seq で人数の流れを言う）。「最初に落ちた／倒した」と言ってよいのは self_role が trigger_bad／trigger_good のときだけ。それ以外は「味方が2人落ちて2対4になったところで」のように人数で言う。',
  'take は問いかけで終わらせず、意見をはっきり言う。素材の assess と knowledge（観点の勝ち形・負け形、仕様の数値、ステージ辞書のこのルールの行）に照らして、なぜそう思うかまで言う。資料と facts に無いことは足さない。位置・塗り・ブキが要る話は、get_frames で録画のコマを見て確かめたときだけ言い、見ていなければ「どこで落ちたかは録画で見てほしいのだ」のように言う。',
  'telop は take の結論を短く（例「不利なら下がって待つ」）。basis は根拠の中身を短く（例「人数不利のときは下がってそろうのを待つ／4対2で戦力差は約4倍」）。観点の番号（K04 など）は見る人に通じないので、台本のどこにも書かない。summary.points は次の試合で試すこと。',
  '場面の facts.situation（kanmon＝カンモンの攻防、last_alive＝自分以外の味方が全員落ちた、big_adv＝2人差以上の人数有利）は「そのとき自分が何をしていたか」が見どころ。タイムラインに位置は無いので、言えるのは生きていたか・倒したか・落ちたかまで。どこで何をしていたかは、look の時刻を get_frames で見て確かめたときだけ言い、見ていなければ分からないと言う。',
  'scenes の id は素材の scenes と同じものを、同じ順で全部。全体で 1〜2 分（全部で 15〜20 文）に収める。ステージ名・ブキ名は get_reference の資料の表記に合わせる。'
].join('\n');
const clampStr = (s, n) => [...String(s ?? '').replace(/[\r\n]+/g, ' ').trim()].slice(0, n).join('');
const strList = (a, max, n) => (Array.isArray(a) ? a : []).map(x => clampStr(x, n)).filter(Boolean).slice(0, max);
/** 台本を確かめて整える。合わなければ Error（理由つき） */
export function normalizeScript(script, pkg) {
  if (!script || typeof script !== 'object') throw new Error('台本がオブジェクトではありません');
  const ids = pkg.scenes.map(s => s.id), got = Array.isArray(script.scenes) ? script.scenes : [];
  const scenes = ids.map(id => {
    const s = got.find(x => x && x.id === id);
    if (!s) throw new Error(`台本に場面 ${id} がありません（素材の場面: ${ids.join(', ')}）`);
    const narration = strList(s.narration, 4, 120);
    if (!narration.length) throw new Error(`場面 ${id} の narration が空です`);
    return { id, caption: clampStr(s.caption, 20), narration, take: strList(s.take, 3, 120), telop: clampStr(s.telop, 24), basis: clampStr(s.basis, 40) };
  });
  const extra = got.filter(x => x && !ids.includes(x.id)).map(x => x.id);
  if (extra.length) throw new Error(`素材に無い場面があります: ${extra.join(', ')}`);
  const sm = script.summary || {};
  return { format: SCRIPT_FORMAT, id: pkg.id, title: clampStr(script.title, 20), intro: strList(script.intro, 2, 120), scenes, summary: { points: strList(sm.points, 3, 24), narration: strList(sm.narration, 2, 120) } };
}

// 台本が無いときの台本（ずんだもんの口調。見立ては assess.key ごとの言い方）
const say = a => String(a || '').replace('v', '対');
const secJa = t => { const s = Math.max(0, Math.round(t)); return s >= 60 ? `${Math.floor(s / 60)}分${s % 60 ? `${s % 60}秒` : ''}` : `${s}秒`; };
const WHO_ZUN = { 'あなた': 'キミが落ちて', '味方': '味方が落ちて', '敵（あなたのキル）': 'キミが倒して', '敵': '敵が落ちて' };
const RULE_SHORT = { ガチエリア: 'エリア', ガチヤグラ: 'ヤグラ', ガチホコバトル: 'ホコ', ガチアサリ: 'アサリ', ナワバリバトル: 'ナワバリ' };
const zunMe = me => me.deaths.length ? `キミはその間の${secJa(me.deaths[0])}に落ちてるのだ。` : me.down_at_start ? 'キミはこのとき復活待ちだったのだ。'
  : me.kills.length ? `キミもその間に${me.kills.length}人倒してるのだ。` : 'キミは倒しも落ちもしてないから、どこで何をしてたかは録画で見てほしいのだ。';
const ZUN_TAKE = {
  big_adv_dakai_miss: s => [`打開の途中で${say(s.facts.situation.alive)}まで有利を作ったのに、カウントを取り返せてないのだ。2人差は戦力で約4倍だから、ここは一気に前に出て打開しきる場面なのだ。`, zunMe(s.facts.situation.me)],
  big_adv_miss: s => [`${say(s.facts.situation.alive)}の大きな有利があったのに、カウントにつながってないのだ。相手が戻る前に目標に向かいたかったのだ。`, zunMe(s.facts.situation.me)],
  big_adv_conv: s => [`${say(s.facts.situation.alive)}の有利を作って、そのままカウントを${s.facts.situation.gain}進めてるのだ。有利をちゃんと目標に変えられてるのだ！`],
  big_adv: s => [`${say(s.facts.situation.alive)}の大きな有利ができてるのだ。`, zunMe(s.facts.situation.me)],
  last_alive_down: s => [`味方が全員落ちて、キミ1人になったのだ。そのあとキミも落ちて全滅なのだ。`, '1人残ったら、倒しに行くより下がるか隠れて、味方の復活を待つ方が押し込まれずに済むのだ。どこにいたかは録画で見てほしいのだ。'],
  last_alive_ok: s => ['味方が全員落ちてキミ1人になったけど、ちゃんと生き残ってるのだ。全滅しなかったのは大きいのだ！'],
  kanmon_lost: s => [`相手のヤグラがカンモンに着いてから${Math.round(s.facts.situation.sec)}秒で突破されたのだ。カンモンで止まってる間が、乗ってる人を落とすいちばんのチャンスなのだ。`, zunMe(s.facts.situation.me)],
  kanmon_break: s => [`カンモンを${Math.round(s.facts.situation.sec)}秒で突破してるのだ！突破したカンモンではもう止まらないから、大きな前進なのだ。`],
  outnumbered_death: s => [`落ちる前から${say(s.self.deaths[0].alive)}で、もう不利だったのだ。`, '人数不利は1人差でも戦力差がかなり大きいから、ここは下がって味方がそろうのを待つのが正解なのだ。'],
  first_death_lead: () => ['カウントはリードしてたのだ。リード中は待って迎え撃てばいいから、ここで先に仕掛けて落ちるのはもったいないのだ。'],
  first_death_dakai: () => ['打開は味方とそろって入るのが基本なのだ。先に落ちると3対4からの打開になって、かなり苦しいのだ。'],
  wipe: s => [`短い間に味方が${s.facts.own_down}人落ちたのだ。`, 'まとめて落ちると押し込まれるから、誰か1人でも下がって生き残るのが大事なのだ。'],
  first_death: () => ['4対4の1人目は重いのだ。復活まで約8.5秒は3対4だから、確実に勝てる撃ち合いじゃなければ避けたいのだ。'],
  trade_up: s => [`${say(s.self.deaths[0].alive)}で有利だったのに相打ちなのだ。有利なときは1対1を受けずに、数で押せばよかったのだ。`],
  absent: () => ['このときキミは復活待ちで、3人で受けることになったのだ。その前のデスがここで響いてるのだ。'],
  heavy_death: s => [`落ちた直後にエリアを取られて、カウントを${s.facts.run.delta}進められたのだ。`, 'エリアの手前で落ちると重いのだ。どこで落ちたかは録画で見てほしいのだ。'],
  enemy_tower: s => [`ヤグラを${s.facts.run.delta}も進められたのだ。乗ってる人を早く落として止めたかったのだ。`],
  enemy_area: s => [`1回で${s.facts.run.delta}カウント取られたのだ。確保されたら、まずエリアを塗り返して止めるのが先なのだ。`],
  enemy_rain: s => [`1回の進軍で${s.facts.run.delta}進められたのだ。ホコを持ってる人を早く落とせば、ここまで進まないのだ。`],
  lost_number: () => ['ここで人数差をつけられて、流れが相手に行ったのだ。不利なときは下がって立て直すのだ。'],
  first_kill_conv: s => ['4対4から先に倒して人数有利を作って、そのままカウントを取り切ってるのだ。', `有利な約8.5秒をちゃんと目標に使えてる、いい形なのだ！`],
  first_kill: () => ['4対4から先に倒したのはナイスなのだ！', 'この有利をカウントにつなげられると、もっと強いのだ。'],
  trade_down: s => [`${say(s.self.deaths[0].alive)}の不利なところで相打ちにして、差を広げさせてないのだ。地味だけど大事なのだ。`],
  dakai_ok: s => [`押し込まれてたところから、敵を${s.facts.enemy_down}人落として取り返してるのだ。そろって入れた打開なのだ！`],
  kill_conv: s => [`倒して有利を広げて、カウントを${s.facts.run.delta}進めてるのだ。人数有利を目標に変えられてるのだ！`],
  enemy_wipe: s => [`短い間に敵を${s.facts.enemy_down}人まとめて落としてるのだ。まとめて倒すと長く有利でいられるのだ。`],
  gain_number: () => ['人数差をつけて流れを持ってきたのだ。有利になったら、すぐ目標に向かうのだ。']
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
  if (steps.length >= 2 && f.alive_before) out.push(`${secJa(s.t)}、${say(f.alive_before)}から、${steps.slice(0, 4).map(x => `${WHO_ZUN[x.who]}${say(x.after)}`).join('、')}になったのだ。`);
  else if (f.fight && f.net) out.push(`${secJa(s.t)}、${f.net > 0 ? `敵が${f.enemy_down}人` : `味方が${f.own_down}人`}落ちたのだ。`);
  if (f.run) out.push(f.run.side === 'own' ? `そこからカウントを${f.run.delta}進めたのだ！` : `そのあと相手にカウントを${f.run.delta}進められたのだ。`);
  const sit = f.situation;
  if (sit && sit.kind === 'kanmon') out.unshift(`${secJa(sit.reach_t)}、${sit.side === 'own' ? 'こっちの' : '相手の'}ヤグラがカンモン${sit.n}に着いたのだ。`);
  if (sit && (sit.kind === 'last_alive' || sit.kind === 'big_adv') && !out.some(x => x.includes(say(sit.alive)))) out.unshift(`${secJa(sit.focus)}、${say(sit.alive)}になったのだ。`);
  if (sit) return out.slice(0, 2);
  const me = s.self || { deaths: [], kills: [] };
  if (s.self_role === 'trigger_good') out.push('最初に倒したのはキミなのだ！');
  else if (s.self_role === 'trigger_bad') out.push('4対4から最初に落ちたのはキミなのだ。');
  else if (s.self_role === 'involved' && me.deaths.length) out.push(me.deaths[0].alive ? `キミは${say(me.deaths[0].alive)}のところで落ちてるのだ。` : 'キミもここで落ちてるのだ。');
  else if (s.self_role === 'involved') out.push('キミも倒してるのだ。');
  else if (s.self_role === 'absent') out.push('キミはこのとき復活待ちだったのだ。');
  if (!out.length) out.push(s.dir === 'good' ? `${secJa(s.t)}、流れがこっちに来たのだ。` : `${secJa(s.t)}、流れが相手に行ったのだ。`);
  return out.slice(0, 3);
}
export function defaultScript(pkg) {
  const m = pkg.match || {}, rs = RULE_SHORT[m.rule] || m.rule || '', n = pkg.scenes.length;
  const bad = pkg.scenes.filter(s => s.dir === 'bad').length;
  const scenes = pkg.scenes.map(s => {
    const a = s.assess || {}, vid = (a.basis || []).find(b => !b.startsWith('spec.')) || s.views[0];
    const vname = (pkg.view_names || {})[vid] || '', row = ((pkg.knowledge || {}).views || {})[vid];
    const spec = (a.basis || []).includes('spec.numbers') ? '／2人差で戦力は約4倍' : (a.basis || []).includes('spec.respawn') ? '／復活まで約8.5秒' : '';
    // 根拠: 観点の「勝ちにつながる形」を短く（番号は出さない）
    const form = row && row.good && row.good !== '—' ? row.good.split(/[。、]/)[0] : vname;
    return { id: s.id, caption: clampStr(vname || (s.dir === 'good' ? '流れをつかんだ' : '流れを手放した'), 20), narration: zunWhat(s),
      take: (ZUN_TAKE[a.key] || ZUN_TAKE[s.dir === 'good' ? 'gain_number' : 'lost_number'])(s), telop: ZUN_TELOP[a.key] || clampStr(a.next || '', 24), basis: clampStr(form ? `${form}${spec}` : '', 40) };
  });
  const pts = [...new Set(pkg.scenes.map(s => s.assess && (ZUN_TELOP[s.assess.key] || s.assess.next)).filter(Boolean))].slice(0, 3);
  return {
    format: SCRIPT_FORMAT, id: pkg.id, title: clampStr(bad ? 'ここで流れが変わったのだ' : 'ここで流れをつかんだのだ', 20),
    intro: [`${m.stage || ''}の${rs}、流れが動いたところを${n}つ見るのだ！`],
    scenes,
    summary: { points: pts.map(p => clampStr(p, 24)), narration: ['次の試合では、このどれかひとつだけ意識してみるのだ。じゃあまたなのだ！'] }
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
    st('Sub', 46, '&H00FFFFFF', G, '&H96000000', -1, 1, 5, 2, 2, 80, 80, 34),
    st('ChipGood', 30, '&H00FFFFFF', '&H00449E2E', '&H00449E2E', -1, 3, 10, 0, 7, 34, 34, 30),
    st('ChipBad', 30, '&H00FFFFFF', '&H003B3BD6', '&H003B3BD6', -1, 3, 10, 0, 7, 34, 34, 30),
    st('ChipDark', 26, '&H00FFFFFF', '&H64000000', '&H64000000', -1, 3, 8, 0, 9, 34, 34, 30),
    st('Here', 72, Y, K, '&H80000000', -1, 1, 6, 3, 5, 20, 20, 0),
    st('Pop', 84, '&H00FFFFFF', G, '&H80000000', -1, 1, 8, 4, 5, 40, 40, 0),
    st('Telop', 50, Y, K, '&H96000000', -1, 1, 5, 3, 8, 60, 60, 96),
    st('Point', 44, '&H00FFFFFF', G, '&H80000000', -1, 1, 5, 2, 5, 40, 40, 0),
    st('Basis', 28, '&H00F0F0F0', K, '&H80000000', -1, 1, 3, 1, 5, 34, 34, 0),
    st('Credit', 22, '&H00DCDCDC', K, '&H80000000', 0, 1, 2, 1, 3, 16, 16, 10),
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
 * mp4 を作る。pkg は buildPackage、script は normalizeScript 済み（無ければ defaultScript）。
 * 作り（D118。スライドの表紙は使わない）:
 *   つかみ … いちばん大きい場面の映像を暗くして、ひとこと（title）がポンと出る。試合の情報は左上に小さく
 *   場面 … 映像に「ナイス！／ここ痛い…」の札と「ここ！」の印、何が起きたか（narration）を読む
 *         → きっかけの前後を 0.5 倍のスローでもう一度、見立て（take）を読み、テロップ（telop）と根拠（basis）を出す
 *   まとめ … 最後の場面の映像をぼかして、次に試すこと（points）がポンと出る
 *   読み上げのクレジット「VOICEVOX:ずんだもん」は全部の区間の右下に出す（VOICEVOX・ずんだもんの利用規約）
 * 返り値: { out, engine, credit, duration, warnings }
 */
export async function render(r, pkg, script, opt = {}, log = () => {}) {
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opt).filter(([, v]) => v !== undefined)) }, warnings = [], warn = m => { warnings.push(m); log('注意: ' + m); };
  if (!hasVideo(r)) throw new Error('この試合の録画が見つかりません（録画のある PC で、録画を動かしていない状態で実行してください）');
  const wd = o.workDir || workDirOf(r.id, o.exportDir); fs.mkdirSync(wd, { recursive: true });
  const ff = o.ffmpeg || findFfmpeg(o.exportDir), caps = await ffmpegCaps(ff);
  if (!caps.subs) warn('この ffmpeg は字幕（libass）に対応していないので、字幕なしで作ります');
  const font = o.font || (process.platform === 'win32' ? 'Meiryo' : 'Noto Sans CJK JP');
  const W = o.width, H = o.height, FPS = o.fps;
  const vfit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}`;
  const AF = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
  const enc = [...caps.venc, '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];
  const LEAD = 0.5, dim = 'colorchannelmixer=rr=0.55:gg=0.55:bb=0.55';

  // 読み上げ（全部の文をまとめて合成）。並び: つかみ, 場面ごとに [起きたこと, 見立て], まとめ
  const blocks = [script.intro, ...script.scenes.flatMap(s => [s.narration, s.take || []]), script.summary.narration];
  const flat = blocks.flatMap(b => b.filter(Boolean));
  const syn = await synthesize(flat, wd, o, log); let k = 0;
  const voiced = blocks.map(b => joinWavs(b.filter(Boolean).map(() => syn.wavs[k++]), 0.25));
  const credit = syn.credit;
  if (syn.engine !== 'voicevox') warn(syn.engine === 'none' ? '読み上げなし（字幕だけ）で作りました' : 'ずんだもんではなく Windows の声で作りました（確かめ用）');

  const segs = [], audioIn = await hasAudio(ff, r.video.path), m = pkg.match, last = (o.gameVolume ?? 0.3);
  const result = m.result === 'WIN' ? '勝ち' : m.result === 'LOSE' ? '負け' : '';
  const chip = [m.rule, m.stage, result].filter(Boolean).join('・');
  const subsOf = (parts, texts, at = LEAD) => parts.map((p, i) => ({ s: at + p.start, e: at + p.start + p.dur + 0.2, style: 'Sub', text: wrapJa(texts[i], 22), fx: FADE }));
  const cred = D => (credit ? [{ s: 0, e: D, style: 'Credit', text: credit, layer: 2 }] : []);
  const sf = name => (caps.subs ? `,subtitles=f=${name}` : '');
  const at = t => Math.max(0, r.video.battle_start_pos + t);
  const gameA = vol => (audioIn ? `[0:a]${AF},volume=${vol},apad[ga]` : `anullsrc=r=48000:cl=stereo[ga]`);
  const mixA = `[1:a]${AF},adelay=${Math.round(LEAD * 1000)}:all=1,apad[na];[ga][na]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[a]`;
  const write = (name, v, ev) => { fs.writeFileSync(path.join(wd, `${name}.wav`), v.buf); fs.writeFileSync(path.join(wd, `${name}.ass`), ass(font, ev)); };
  // 録画の一部（src 秒から len 秒）を D 秒にする。足りない分は最後のコマで止める
  const clipSeg = async (name, src, len, D, vf, vol) => {
    const pad = Math.max(0, D - len) + 0.2;
    await ffmpeg(ff, ['-ss', src.toFixed(2), '-t', len.toFixed(2), '-i', r.video.path, '-i', `${name}.wav`,
      '-filter_complex', `[0:v]${vfit}${vf ? ',' + vf : ''},tpad=stop_mode=clone:stop_duration=${pad.toFixed(2)}${sf(`${name}.ass`)}[v];${gameA(vol)};${mixA}`,
      '-map', '[v]', '-map', '[a]', ...enc, '-t', D.toFixed(2), `${name}.mp4`], wd);
    segs.push({ file: `${name}.mp4`, dur: D });
  };
  const trigOf = ps => (ps.trigger ? ps.trigger.t : ps.t);

  // 1) つかみ: いちばん大きい場面の映像（暗く）＋ひとこと
  { const top = [...pkg.scenes].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0], v = voiced[0];
    const D = Math.max(3.2, LEAD + v.dur + 0.5), src = at(trigOf(top) - 1.5);
    write('seg0', v, [
      { s: 0.15, e: D, style: 'Pop', text: script.title || 'ここで流れが変わったのだ', pos: [W / 2, H / 2 - 70], fx: POP, layer: 1 },
      { s: 0, e: D, style: 'ChipDark', text: chip, pos: [34, 30], fx: '{\\an7}' },
      ...subsOf(v.parts, script.intro.filter(Boolean)), ...cred(D)]);
    await clipSeg('seg0', src, Math.min(D, 6), D, dim, last * 0.6); log(`つかみ ${D.toFixed(1)} 秒`); }

  // 2) 場面: 映像＋起きたこと → スローで見立て
  for (let i = 0; i < script.scenes.length; i++) {
    const sc = script.scenes[i], ps = pkg.scenes.find(s => s.id === sc.id), n = i + 1, N = script.scenes.length;
    const vA = voiced[1 + 2 * i], vB = voiced[2 + 2 * i], good = ps.dir === 'good';
    const clipLen = ps.clip[1] - ps.clip[0], D = Math.max(clipLen, LEAD + vA.dur + 0.6);
    const ev = [{ s: 0, e: D, style: good ? 'ChipGood' : 'ChipBad', text: `${good ? 'ナイス！' : 'ここ痛い…'}  ${n}/${N}  ${sc.caption}` }, ...subsOf(vA.parts, sc.narration), ...cred(D)];
    const tr = trigOf(ps) - ps.clip[0];
    if (ps.trigger && tr >= 0 && tr < clipLen) ev.push({ s: Math.max(0, tr - 0.3), e: tr + 2.2, style: 'Here', text: 'ここ！', pos: [W / 2, 190], fx: POP, layer: 1 });
    write(`seg${n}a`, vA, ev);
    await clipSeg(`seg${n}a`, at(ps.clip[0]), clipLen, D, null, last); log(`場面 ${n}（${sc.id}）${D.toFixed(1)} 秒`);
    if (!(sc.take && sc.take.length)) continue;
    // スロー: きっかけの 2.5 秒前〜1.5 秒後を 0.5 倍（8 秒）。ゲームの音は消す
    const s0 = Math.max(0, trigOf(ps) - 2.5), srcLen = 4, slow = srcLen * 2, DB = Math.max(slow, LEAD + vB.dur + 0.6);
    const evB = [{ s: 0, e: DB, style: 'ChipDark', text: 'スロー', fx: '{\\an9}' },
      ...(sc.telop ? [{ s: 0.3, e: DB, style: 'Telop', text: sc.telop, pos: [W / 2, 450], fx: '{\\an5}' + POP, layer: 1 }] : []),
      ...(sc.basis ? [{ s: 0.6, e: DB, style: 'Basis', text: `根拠: ${sc.basis}`, pos: [W / 2, 508], fx: '{\\an5\\fad(200,0)}' }] : []),
      ...subsOf(vB.parts, sc.take), ...cred(DB)];
    const trB = (trigOf(ps) - s0) * 2;
    if (ps.trigger) evB.push({ s: Math.max(0, trB - 0.4), e: trB + 2.0, style: 'Here', text: 'ここ！', pos: [W / 2, 250], fx: POP, layer: 1 });
    write(`seg${n}b`, vB, evB);
    await clipSeg(`seg${n}b`, at(s0), srcLen, DB, `setpts=2*PTS,fps=${FPS}`, 0); log(`場面 ${n} のスロー ${DB.toFixed(1)} 秒`);
  }

  // 3) まとめ: 最後の場面の映像をぼかして、次に試すことがポンと出る
  { const v = voiced[voiced.length - 1], ps = pkg.scenes.find(s => s.id === script.scenes[script.scenes.length - 1].id), pts = script.summary.points;
    const D = Math.max(4.5, LEAD + v.dur + 1.0, 1.2 + 0.6 * pts.length + 2);
    const ev = [{ s: 0.1, e: D, style: 'Pop', text: 'まとめなのだ！', pos: [W / 2, 130], fx: POP, layer: 1 },
      ...pts.map((p, i) => ({ s: 0.8 + 0.6 * i, e: D, style: 'Point', text: `${i + 1}. ${p}`, pos: [W / 2, 250 + 86 * i], fx: POP, layer: 1 })),
      ...subsOf(v.parts, script.summary.narration), ...cred(D)];
    write('segz', v, ev);
    await clipSeg('segz', at(Math.max(ps.clip[0], ps.clip[1] - 3)), 3, D, [caps.blur, dim].filter(Boolean).join(','), 0); log(`まとめ ${D.toFixed(1)} 秒`); }

  // つなぐ
  fs.writeFileSync(path.join(wd, 'list.txt'), segs.map(s => `file '${s.file}'`).join('\n') + '\n');
  const out = o.out || defaultOut(r);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await ffmpeg(ff, ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-movflags', '+faststart', out], wd);
  for (const f of fs.readdirSync(wd)) if (/^(seg\w+\.(mp4|ass|wav)|n\d+\.wav|tts_\d+\.wav|tts_jobs\.json|tts_sapi\.ps1|list\.txt)$/.test(f)) { try { fs.unlinkSync(path.join(wd, f)); } catch { /* ignore */ } }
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
  log(`試合 ${r.id}（${r.rule} ${r.stage}）、台本: ${sp || '見立てから作った台本'}`);
  writeStatus(r.id, dir, { state: 'rendering', started: new Date().toISOString(), pid: process.pid });
  try {
    const res = await render(r, pkg, script, { exportDir: dir, workDir: wd, out: a.out, tts: a.tts, voicevox: a.voicevox, voicevoxPath: a['voicevox-path'], font: a.font, ffmpeg: a.ffmpeg }, log);
    writeStatus(r.id, dir, { state: 'done', finished: new Date().toISOString(), ...res });
    console.log(JSON.stringify(res, null, 1));
  } catch (e) { writeStatus(r.id, dir, { state: 'failed', finished: new Date().toISOString(), error: e.message }); throw e; }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { process.stderr.write(`エラー: ${e.message}\n`); process.exit(1); });
