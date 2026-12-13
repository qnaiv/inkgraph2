// AI 連携: 試合 1 件を、AI に渡す「数値と時刻だけ」の record にする。画像・検出用の信号・録画の中身は含めない（録画は、この PC 上のパスと開始位置だけ。MCP の get_frames が必要なコマだけを取り出す）。DOM 非依存。
import { effective, resultOf, matchOwner, specialStats, finalCount } from './analysis.js';
import { fixState, diffOf, safeId } from './fix_pack.js';
import { aggregate } from './ai_summary.js';
import { matchTags } from './match_tags.js';
import { holderRuns } from './core/owner_track.js';

const r1 = v => Math.round(v * 10) / 10;
const norm = s => (typeof s === 'string' ? (/WIN/i.test(s) ? 'WIN' : /LOSE/i.test(s) ? 'LOSE' : null) : null);


const FIX_FIELDS = ['result', 'mode', 'match_type', 'stage', 'ka', 'deaths', 'specials', 'count'];
/** 人の訂正（ソフトの読み → 人の値）。結果画面の項目・見逃し・誤検出。MCP の get_corrections が「訂正前/訂正後」として返す */
function correctionsOf(m, b0) {
  const rs = m.result_screen || {}, own = rs.own || {}, f = (m.review && m.review.fix) || {};
  const soft = { result: rs.result, mode: rs.mode, match_type: m.match_type ?? rs.match_type, stage: rs.stage, ka: own.ka, deaths: own.deaths, specials: own.specials, count: finalCount(m) };
  const fields = FIX_FIELDS.filter(k => f[k] !== undefined && f[k] !== null && f[k] !== '').map(k => ({ field: k, software: soft[k] ?? null, human: f[k] }));
  const d = diffOf(m), rel = t => r1(t - b0);
  return { fields, false_positives: d.false_positives.map(x => ({ kind: x.kind, rel: rel(x.t) })), misses: d.misses.map(x => ({ kind: x.kind, rel: rel(x.t), from_candidate: x.from_candidate })), reviewed: !!m.review && (d.confirmed.length > 0 || d.false_positives.length > 0 || d.misses.length > 0 || fields.length > 0) };
}
/** 検出の根拠（ルール判定・タイマー位置・「のこり」が読めた割合など）。数値と短い文字だけ */
function diagOf(m) {
  const rs = m.result_screen || {};
  return { hud_layout: m.hud_layout || null, rule_software: rs.mode ?? null, rule_source: rs.mode_source ?? null, mode_guess: rs.mode_guess ?? null, yolo_disagree: rs.yolo_disagree ?? null, match_type_software: m.match_type ?? rs.match_type ?? null, match_type_source: m.match_type_source ?? null, count_evidence: m.count_evidence ?? null, count_check: m.count_check ?? null, confidence: m.confidence ?? rs.confidence ?? null };
}
/** カウントの推移（開始からの秒, 自, 相手[, 1=読めなかった区間をつないだ推定値（D123）]）。長い試合でも 300 行に収める */
function countSeries(m, b0) {
  const s = m.tower_series || [], step = Math.max(1, Math.ceil(s.length / 300)), out = [];
  for (let i = 0; i < s.length; i += step) out.push(s[i].est ? [r1(s[i].t - b0), s[i].own, s[i].enemy, 1] : [r1(s[i].t - b0), s[i].own, s[i].enemy]);
  return out;
}

/**
 * D133: ヤグラ・ホコ・エリアで、持っている・乗っている・取っているチームの区間 [開始秒, 終了秒, 'own'|'enemy'|'none']（バトル開始からの秒）。
 * ヤグラは乗っている印の色、ホコはトラック上のホコの印、エリアはパネルの色で決め、のこりが片方だけ減っていればそちらを信じる。ほかのルールは null
 */
const HOLDER_RULES = ['ガチヤグラ', 'ガチホコバトル', 'ガチエリア'];
function holderOf(m, rule, b0) {
  if (!HOLDER_RULES.includes(rule) || !(m.tower_series || []).length) return null;
  return holderRuns(m.tower_series).map(([a, b, o]) => [r1(a - b0), r1(b - b0), o]);
}
/** D133: イカランプでやられた時刻（味方 3 人と相手 4 人。自分は deaths）。[バトル開始からの秒, ランプの位置 1〜3 / 0〜3]。トリカラは人数の枠が違うので null */
function lampDeathsOf(m, b0) {
  const sd = m.squid_down; if (!sd || m.hud_layout === 'tricolor') return null;
  const pick = ks => ks.flatMap(k => (sd[k] || []).map(e => [r1(e.start - b0), +k.slice(1)])).sort((a, b) => a[0] - b[0]);
  return { ally: pick(['L1', 'L2', 'L3']), enemy: pick(['R0', 'R1', 'R2', 'R3']) };
}

/** 試合 1 件 → record（ai_summary.js の先頭に形を書いてある） */
export function toRecord(m) {
  const r = resultOf(m), eff = effective(m), b0 = m.battle ? m.battle[0] : 0;
  const rel = t => r1(t - b0);
  const deathEv = eff.filter(e => e.kind === 'death').sort((a, b) => a.t - b.t);
  const deaths = deathEv.map(e => rel(e.t));
  // デスごとの状況: 直前の生存人数（自チームは自分を含む）と人数差、局面（カウントを読めたヤグラだけ）
  const death_ctx = deathEv.map(e => ({ t: rel(e.t), alive: e.alive, man: e.man, phase: e.phase || null, tags: e.tags || [] }));
  const kills = eff.filter(e => e.kind === 'kill').map(e => rel(e.t)).sort((a, b) => a - b);
  const sp = specialStats(m);
  const battle_sec = m.battle ? Math.round(m.battle[1] - m.battle[0]) : null;
  const series = (m.tower_series || []).map(s => ({ t: rel(s.t), own: s.own, enemy: s.enemy }));
  const tags = matchTags({ rule: r.mode, result: norm(r.result), battle_sec, ka: typeof r.ka === 'number' ? r.ka : null, deaths: typeof r.deaths === 'number' ? r.deaths : null, series });
  return {
    id: m.id, created: m.created || null, owner: matchOwner(m), fix: fixState(m), match_type: r.match_type || null,
    rule: r.mode || null, stage: r.stage || null, result: norm(r.result),
    battle_sec,
    ka: typeof r.ka === 'number' ? r.ka : null, deaths_result: typeof r.deaths === 'number' ? r.deaths : null,
    deaths, death_ctx, kills,
    special: { ready: sp.readyCount, lost: sp.lost, activated: sp.activated },
    first_death: deaths.length ? deaths[0] : null,
    tags,
    video: m.recording && m.recording.path ? { path: m.recording.path, file: m.recording.file || null, t0: Number.isFinite(m.recording.t0) ? m.recording.t0 : null, battle_start_pos: Number.isFinite(m.recording.t0) ? r1(b0 - m.recording.t0) : null, bytes: m.recording.bytes || null } : null,
    diag: diagOf(m), count_series: countSeries(m, b0), holder: holderOf(m, r.mode, b0), lamp_deaths: lampDeathsOf(m, b0), corrections: correctionsOf(m, b0)
  };
}

// D116: 正解データ（回帰テスト用）。要修正パック（ZIP）の software.json と同じ、検出をやり直すのに要る項目だけ。録画のパス・静止画・アイコンは入れない
export const TRUTH_SOFTWARE_KEYS = ['id', 'battle', 'cues', 'team_hue', 'result_screen', 'match_type', 'source'];
const TRUTH_RESULT_FIELDS = ['result', 'mode', 'stage', 'match_type', 'ka', 'deaths', 'specials'];
/**
 * D116: 「修正済み」で、未確認の検出が 0 の試合だけを、正解データにする（regress_import.mjs が要修正パックから作るものと同じ形）。
 *  software … 検出をやり直す材料（cues など）。truth.events … 人が確かめた後のデス・キル・スペシャルの時刻（解析時刻、✓ と見逃しの追加）。
 *  truth.result … 人が直した後の結果画面の値（ルール・ステージなど。ステージ・ルール判定の物差し）。条件に合わなければ null
 */
export function truthOf(m) {
  if (!m || !m.id || fixState(m) !== 'done' || !m.cues || !Array.isArray(m.battle)) return null;
  const d = diffOf(m); if (d.unreviewed > 0) return null;
  const software = {}; for (const k of TRUTH_SOFTWARE_KEYS) if (m[k] !== undefined) software[k] = m[k];
  if (software.source) software.source = { height: software.source.height };
  const events = [...d.confirmed, ...d.misses].map(e => ({ kind: e.kind, t: e.t })).sort((a, b) => a.t - b.t);
  const r = resultOf(m), result = {}; for (const k of TRUTH_RESULT_FIELDS) result[k] = r[k] ?? null;
  const count = k => events.filter(e => e.kind === k).length;
  return {
    id: m.id, file_id: safeId(m.id), created: m.created || null, fixed_at: (m.needs_fix && m.needs_fix.done && m.needs_fix.done.at) || null, battle_start: m.battle[0],
    counts: { death: count('death'), kill: count('kill'), special: count('special') },
    diff: { false_positives: d.false_positives.map(x => ({ kind: x.kind, t: x.t })), misses: d.misses.map(x => ({ kind: x.kind, t: x.t, from_candidate: x.from_candidate })), result_fixes: d.result_fixes.map(f => ({ field: f.field, software: f.software, human: f.human })) },
    software, truth: { events, result }
  };
}
/** 試合の一覧 → 書き出す物（records と summary、D116 から truths＝正解データも）。他人の試合は records には残すが、集計では除かれる（owner:'other'） */
export function buildExport(matches, now = Date.now()) {
  const records = [], truths = []; let skipped = 0;
  for (const m of Array.isArray(matches) ? matches : []) {
    if (!m || !m.id) continue;
    try { records.push(toRecord(m)); } catch { skipped++; } // 壊れた記録 1 件で書き出し全体を止めない
    try { const t = truthOf(m); if (t) truths.push(t); } catch { /* 正解データにできない記録は飛ばす */ }
  }
  const summary = aggregate(records, { now });
  summary.quality.skipped_unreadable = skipped;
  return { records, summary, truths };
}
