// 解説動画の最小の流れ（D117）: 試合の記録（record。ai_export.js の toRecord が作る）から、
// 「流れが大きく変わった場面」を AI を使わずに選び、定型文と切り出し範囲を付ける。
// docs/knowledge/auto-rules.md の最小版（§3 検知・§4 観点の一部・§6 定型文・§7 出力の形）。しきい値はすべて案。
// DOM・ネットワーク・他モジュール非依存の純関数。MCP（desktop/mcp）が単体で読み込むので import を足さないこと。
//
// 使う record の項目: rule, result, battle_sec, fix, deaths, kills, death_ctx, count_series([t, own, enemy]。進んだ量),
//   downs（D117 で追加。{ L0:[[やられ始め, 終わり]], …, R3 }。古い書き出しには無い）, specials（D117。自分のスペシャル発動の秒）
// 時刻はすべて「バトル開始からの秒」（get_match・get_frames と同じ）。

export const FORMAT = 1;
export const FIGHT_GAP = 6;     // 1 つの交戦とみなす、やられの間隔
export const MERGE_SEC = 15;    // 近い振れは 1 つの場面にする
export const SCENE_MAX = 40;    // 1 つの場面の長さの上限（つなげすぎない）
export const LOOKBACK = 25;     // きっかけを遡る範囲
export const SP_LEAD = 5;       // きっかけの直前のスペシャル
export const WIPE_N = 3;        // 3 落ち以上を壊滅
export const EDGE_SEC = 30;     // 初動
export const LATE_SEC = 30;     // 終盤（ガチ。残り 30 秒）
export const N_LATE_SEC = 40;   // 終盤（ナワバリ）
export const LEAD_DEAD = 3;     // match_tags.js と同じ
export const LEAD_BIG = 10;
export const OT_MARGIN = 5;
export const DOWN_MIN = 5;      // やられ区間は最低 5 秒（analyzer.js aliveAt と同じ）
export const RESPAWN = 8.5;     // 復帰までのおよその秒（downs が無いときの「復帰待ち」の判定）
export const KEEP = 3;          // 良い・悪い それぞれ残す数
export const PRE = 8, POST = 3, CLIP_MAX = 30; // 切り出し: きっかけの 8 秒前〜場面の終わりの 3 秒後、最大 30 秒
export const VIDEO_SCENES = 3;  // 解説動画に使う場面の数（2〜3）
export const MIN_SCORE = 0.25;  // これ未満の場面は動画に使わない
export const RUN_GAP = { ガチエリア: 2, ガチヤグラ: 6, ガチホコバトル: 4, ガチアサリ: 12 };
export const RUN_MIN = { ガチエリア: 10, ガチヤグラ: 8, ガチホコバトル: 10, ガチアサリ: 20 };
const NAWABARI = 'ナワバリバトル';
const OT_VIEW = { ガチエリア: 'Z06', ガチヤグラ: 'Y05', ガチホコバトル: 'H05', ガチアサリ: 'A05' };

// 観点の名前（docs/knowledge/turning-points.md と同じ表記）
export const VIEW_NAMES = {
  K01: '先に人数差をつける（ピック）', K02: '人数有利を目標に変える', K03: '壊滅（3 落ち以上・全滅）', K06: '打開の成功', K07: 'スペシャルの使い方',
  K08: '初動', K09: 'リード時の無理な前進', K10: '終盤の判断（残り 30 秒・延長）', K11: '相打ち',
  N01: '終盤の人数差', Z01: '確保の奪取', Z02: '確保の維持（長く持たせる）', Z03: '相手のカウントを止める', Z06: '延長',
  Y04: '早めに止める（防衛）', Y05: '延長', H03: '1 回の進軍で稼ぐ量', H05: 'リード時の時間の使い方', A01: 'まとめて攻める', A04: 'チャンスタイム中の防衛', A05: '延長'
};
// auto-rules.md §6 ④ の定型文（良い流れ／悪い流れ。null は付けない）
const VIEW_TEXT = {
  K01: ['先に落とすと、約 8.5 秒は人数有利で戦えます。この有利を何に使いましたか。', '撃ち合いの最初に落ちると、約 8.5 秒は人数不利になります。この撃ち合いは、先に仕掛ける必要がありましたか。'],
  K02: ['人数有利のうちにカウントを進められています。', '人数有利だったのに、カウントにつながりませんでした。有利の間に目標へ向かえていましたか。'],
  K03: ['まとめて倒すと、長い有利時間ができます。', 'まとめてやられると、ゴール前まで押し込まれます。誰かが下がって生き残れる場面はありましたか。'],
  K06: ['押し込まれた状態から、まとめて倒して打開できています。', null],
  K07: ['スペシャルが撃ち合いのきっかけになっています。', 'スペシャルを溜めたままやられています。使える時間はありましたか。'],
  K08: ['初動の撃ち合いに勝って、先に有利を作れています。', '初動でやられて、最初の有利を相手に渡しています。'],
  K09: [null, 'カウントでリードしていました。前に出て戦う必要はありましたか。'],
  K10: ['終盤の撃ち合いに勝っています。', '終盤でやられ、相手に延長や逆転の機会を渡しています。'],
  K11: ['不利な場面で相打ちにして、差を広げさせていません。', '有利な場面での相打ちで、有利を手放しています。'],
  N01: ['終盤に人数有利を作っています。', '終盤にやられて、最後の塗り合いに参加できていません。'],
  Z01: ['人数有利からすぐにエリアを取れています。', null],
  Z02: ['1 回の確保で {d} カウント進めています。', '確保してもすぐ奪われています。'],
  Z03: ['相手の確保を止めています。', '相手に 1 回で {d} カウント取られています。もっと早く止める手はありましたか。'],
  Y04: ['相手のヤグラを早めに止めています。', '相手のヤグラを {d} カウント進められています。'],
  H03: ['1 回の進軍で {d} カウント稼いでいます。', '相手に 1 回で {d} カウント進められています。'],
  A01: ['まとめて攻めて、1 回で {d} 点入れています。', null],
  A04: [null, '相手のチャンスタイムで {d} 点入れられています。'],
  Z06: ['延長に入れました。', '延長を許しています。'], Y05: ['延長に入れました。', '延長を許しています。'],
  H05: ['延長に入れました。', '延長を許しています。'], A05: ['延長に入れました。', '延長を許しています。']
};

const r1 = v => Math.round(v * 10) / 10;
const num = v => typeof v === 'number' && Number.isFinite(v);
export const mss = t => { const s = Math.max(0, Math.round(t)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const SLOTS = ['L0', 'L1', 'L2', 'L3', 'R0', 'R1', 'R2', 'R3'];

/** やられの出来事（atoms）。downs があれば味方・敵 8 人分、無ければ自分のデス（L0）とキル（敵 1 人）だけ */
function atomsOf(r) {
  const out = [];
  if (r.downs && typeof r.downs === 'object') {
    for (const k of SLOTS) for (const iv of (r.downs[k] || [])) if (Array.isArray(iv) && num(iv[0])) out.push({ t: iv[0], end: num(iv[1]) ? iv[1] : iv[0], side: k[0] === 'L' ? 'own' : 'enemy', self: k === 'L0' });
  } else {
    for (const t of (r.deaths || [])) if (num(t)) out.push({ t, end: t, side: 'own', self: true });
    for (const t of (r.kills || [])) if (num(t)) out.push({ t, end: t, side: 'enemy', self: false });
  }
  return out.sort((a, b) => a.t - b.t);
}
function aliveAt(r, t) {
  if (!r.downs) return null;
  const dead = k => (r.downs[k] || []).some(iv => iv[0] <= t && t <= Math.max(iv[1] ?? iv[0], iv[0] + DOWN_MIN));
  let a = 0, b = 0; for (const k of SLOTS) if (!dead(k)) { if (k[0] === 'L') a++; else b++; }
  return [a, b];
}
function fightsOf(atoms) {
  const out = []; let cur = null;
  for (const a of atoms) {
    if (cur && a.t - cur.te <= FIGHT_GAP) { cur.atoms.push(a); cur.te = a.t; continue; }
    cur = { ts: a.t, te: a.t, atoms: [a] }; out.push(cur);
  }
  for (const f of out) {
    f.own_n = f.atoms.filter(a => a.side === 'own').length; f.enemy_n = f.atoms.length - f.own_n;
    f.net = f.enemy_n - f.own_n; f.first = f.atoms[0];
  }
  return out;
}
/** カウントの進み（run）。series は [t, own, enemy]（進んだ量） */
function runsOf(series, rule) {
  const S = (series || []).filter(s => Array.isArray(s) && num(s[0]) && num(s[1]) && num(s[2]));
  if (S.length < 5 || !RUN_GAP[rule]) return [];
  const dts = []; for (let i = 1; i < S.length; i++) dts.push(S[i][0] - S[i - 1][0]);
  dts.sort((a, b) => a - b);
  const gap = Math.max(RUN_GAP[rule], 2 * (dts[Math.floor(dts.length / 2)] || 0));
  const out = [];
  for (const [side, col] of [['own', 1], ['enemy', 2]]) {
    let run = null;
    for (let i = 1; i < S.length; i++) {
      if (S[i][col] > S[i - 1][col]) {
        if (run && S[i][0] - run.last <= gap) { run.te = S[i][0]; run.last = S[i][0]; run.to = S[i][col]; }
        else { if (run) out.push(run); run = { side, ts: S[i - 1][0], te: S[i][0], last: S[i][0], from: S[i - 1][col], to: S[i][col] }; }
      }
    }
    if (run) out.push(run);
  }
  for (const r of out) { r.delta = r.to - r.from; delete r.last; }
  return out;
}
/** 時刻 t の値（前の値で埋める） */
function seriesAt(series, t) {
  let v = null; for (const s of series || []) { if (s[0] > t) break; v = s; }
  return v;
}

/** 試合 1 件 → { format, teach_score, scenes[] }。scenes は時刻順 */
export function turningPoints(r) {
  const rule = r.rule || null, T = num(r.battle_sec) ? r.battle_sec : null, nawabari = rule === NAWABARI;
  const atoms = atomsOf(r), fights = fightsOf(atoms), runs = runsOf(r.count_series, rule);
  const series = (r.count_series || []).filter(s => Array.isArray(s) && num(s[0]));
  const deaths = (r.deaths || []).filter(num), kills = (r.kills || []).filter(num), sps = (r.specials || []).filter(num);
  const ctx = Array.isArray(r.death_ctx) ? r.death_ctx : [];
  const lateFrom = nawabari ? 180 - N_LATE_SEC : 300 - LATE_SEC;
  const overtime = !nawabari && T != null && T > 300 + OT_MARGIN;
  const conf = r.fix === 'done' ? 1.0 : r.fix === 'todo' ? 0.5 : 0.8;

  // 3.1 振れの候補
  const cands = [];
  for (const run of runs) if (run.delta >= RUN_MIN[rule]) cands.push({ sw: 'S1', t: run.ts, te: run.te, dir: run.side === 'own' ? 'good' : 'bad', run });
  for (const f of fights) {
    let wipe = f.own_n >= WIPE_N || f.enemy_n >= WIPE_N;
    if (r.downs) { for (const a of f.atoms) { const al = aliveAt(r, a.t + 0.05); if (al && (al[0] <= 1 || al[1] <= 1)) wipe = true; } }
    if (Math.abs(f.net) >= 2 || (wipe && f.net !== 0)) cands.push({ sw: 'S2', t: f.ts, te: f.te, dir: f.net > 0 ? 'good' : 'bad', fight: f, wipe });
  }
  if (series.length >= 5) {
    let last = null;
    for (const s of series) {
      const d = s[1] - s[2], st = d >= LEAD_DEAD ? 'own' : d <= -LEAD_DEAD ? 'enemy' : null;
      if (!st) continue;
      if (last && st !== last) cands.push({ sw: 'S3', t: s[0], te: s[0], dir: st === 'own' ? 'good' : 'bad' });
      last = st;
    }
  }
  cands.sort((a, b) => a.t - b.t);

  // 近い候補をまとめる
  const groups = [];
  for (const c of cands) {
    const g = groups[groups.length - 1];
    if (g && c.t - g.te <= MERGE_SEC && Math.max(g.te, c.te) - g.t <= SCENE_MAX) { g.items.push(c); g.te = Math.max(g.te, c.te); }
    else groups.push({ t: c.t, te: c.te, items: [c] });
  }

  const scenes = [];
  for (const g of groups) {
    const s1 = g.items.filter(c => c.sw === 'S1').sort((a, b) => b.run.delta - a.run.delta)[0];
    const s2 = g.items.filter(c => c.sw === 'S2');
    const s3 = g.items.find(c => c.sw === 'S3');
    // 3.3 向き: カウントを優先（ナワバリは人数）
    const dir = s1 ? s1.dir : s2.length ? (s2.reduce((n, c) => n + c.fight.net, 0) >= 0 ? 'good' : 'bad') : s3.dir;
    const swings = [...new Set(g.items.map(c => c.sw))];
    const late = g.t >= lateFrom;
    if (late) swings.push('S4');
    // 3.2 きっかけ: 場面の始まりから LOOKBACK 前までの交戦のうち、向きが同じで最後に始まったもの
    const want = dir === 'good' ? 1 : -1;
    const fight = fights.filter(f => f.ts >= g.t - LOOKBACK && f.ts <= g.t + 1 && Math.sign(f.net) === want).pop()
      || (s2.length ? s2[0].fight : null);
    const spT = fight ? sps.filter(t => t <= fight.first.t && t >= fight.first.t - SP_LEAD).pop() : undefined;
    let trigger = null;
    if (fight) {
      const a = fight.first, al = aliveAt(r, a.t - 0.5), dc = a.self ? ctx.find(d => Math.abs(d.t - a.t) < 1.5) : null;
      trigger = { t: r1(a.t), kind: a.self ? 'own_death' : a.side === 'own' ? 'ally_down' : 'enemy_down', alive: al ? `${al[0]}v${al[1]}` : (dc && dc.alive) || null, phase: (dc && dc.phase) || null, special: num(spT) ? r1(spT) : null };
      if (trigger.kind === 'enemy_down' && kills.some(k => Math.abs(k - a.t) <= 1.5)) trigger.kind = 'own_kill';
    }
    // 3.4 自分の関わり方
    let self_role = 'none', prior_death = null;
    if (fight) {
      const firstEnemy = fight.atoms.find(a => a.side === 'enemy');
      const inF = t => t >= fight.ts - 1.5 && t <= fight.te + 1.5;
      if ((firstEnemy && kills.some(k => Math.abs(k - firstEnemy.t) <= 1.5) && dir === 'good') || (trigger.special != null && dir === 'good')) self_role = 'trigger_good';
      else if (fight.first.self && dir === 'bad') self_role = 'trigger_bad';
      else if (kills.some(inF) || deaths.some(inF)) self_role = 'involved';
      else {
        const pd = deaths.filter(d => d < fight.ts).pop();
        const downSelf = r.downs ? (r.downs.L0 || []).some(iv => iv[0] < fight.ts && fight.ts <= Math.max(iv[1] ?? iv[0], iv[0] + DOWN_MIN)) : (pd != null && fight.ts - pd < RESPAWN);
        if (downSelf) { self_role = 'absent'; prior_death = pd != null ? r1(pd) : null; }
      }
    }
    // 事実
    const lead = t => { const v = seriesAt(series, t); return v ? v[1] - v[2] : null; };
    const leadBefore = series.length >= 5 ? lead((trigger ? trigger.t : g.t) - 1) : null, leadAfter = series.length >= 5 ? lead(g.te + 5) : null;
    const facts = {};
    if (fight) { facts.net = fight.net; facts.own_down = fight.own_n; facts.enemy_down = fight.enemy_n; facts.fight = [r1(fight.ts), r1(fight.te)]; const b = aliveAt(r, fight.ts - 0.5), a = aliveAt(r, fight.te + 0.5); if (b) facts.alive_before = `${b[0]}v${b[1]}`; if (a) facts.alive_after = `${a[0]}v${a[1]}`; }
    if (s1) facts.run = { side: s1.run.side, delta: s1.run.delta, from: s1.run.from, to: s1.run.to, sec: r1(s1.run.te - s1.run.ts) };
    if (leadBefore != null) facts.lead_before = leadBefore;
    if (leadAfter != null) facts.lead_after = leadAfter;
    // 3.5 大きさ
    const sideCol = dir === 'good' ? 1 : 2;
    const v0 = seriesAt(series, g.t), v1 = seriesAt(series, g.t + 30);
    const d30 = v0 && v1 ? v1[sideCol] - v0[sideCol] : 0;
    const impact = (RUN_MIN[rule] ? 1.0 * Math.min(1, Math.max(0, d30) / RUN_MIN[rule]) : 0)
      + 0.6 * Math.min(1, Math.abs(fight ? fight.net : 0) / 3) + 0.8 * (s3 ? 1 : 0) + 0.5 * (late ? 1 : 0);
    const relevance = { trigger_good: 1.0, trigger_bad: 1.0, involved: 0.8, absent: 0.6, none: 0.3 }[self_role];
    const score = Math.round(impact * relevance * conf * 100) / 100;
    // 4. 観点（共通 1 つ＋ルール 1 つ）
    const views = [], good = dir === 'good', wipe = s2.some(c => c.wipe) || (fight && (fight.own_n >= WIPE_N || fight.enemy_n >= WIPE_N));
    const trade = fight && fight.atoms.some(a => a.self) && kills.some(k => fight.atoms.some(a => a.self && Math.abs(a.t - k) <= 2));
    const spLost = ctx.some(d => d.t >= g.t - LOOKBACK && d.t <= g.te && (d.tags || []).includes('sp_lost'));
    const k = wipe && fight ? 'K03'
      : fight && fight.ts <= EDGE_SEC ? 'K08'
      : late ? 'K10'
      : !good && leadBefore != null && leadBefore >= LEAD_BIG && fight ? 'K09'
      : good && trigger && trigger.phase === '打開' ? 'K06'
      : trade ? 'K11'
      : (good && trigger && trigger.special != null) || (!good && spLost) ? 'K07'
      : fight ? 'K01' : null;
    if (k && VIEW_TEXT[k][good ? 0 : 1]) views.push(k);
    let rv = null;
    const run = s1 ? s1.run : null;
    if (overtime && g === groups[groups.length - 1] && OT_VIEW[rule]) rv = OT_VIEW[rule];
    else if (nawabari && late && s2.length) rv = 'N01';
    else if (run && rule === 'ガチエリア') rv = good ? (run.delta >= 30 ? 'Z02' : 'Z01') : 'Z03';
    else if (run && rule === 'ガチヤグラ' && !good) rv = 'Y04';
    else if (run && rule === 'ガチホコバトル' && run.delta >= 25) rv = 'H03';
    else if (run && rule === 'ガチアサリ' && run.delta >= 40) rv = good ? 'A01' : 'A04';
    if (rv && VIEW_TEXT[rv][good ? 0 : 1]) views.push(rv);

    const sc = { id: '', dir, t: r1(g.t), t_end: r1(g.te), swings, trigger, self_role, prior_death, views, facts, score, conf, reviewed: r.fix === 'done' };
    const c0 = Math.max(0, (trigger ? Math.min(trigger.t, g.t) : g.t) - PRE);
    sc.clip = [r1(c0), r1(Math.min(c0 + CLIP_MAX, (T != null ? Math.min(T, g.te + POST) : g.te + POST)))];
    if (sc.clip[1] - sc.clip[0] < 8) sc.clip[1] = r1(sc.clip[0] + 8);
    sc.text = sceneText(sc, rule);
    scenes.push(sc);
  }
  // 残す数: 良い・悪い それぞれ score の高い順に KEEP 件
  const keep = new Set();
  for (const d of ['good', 'bad']) scenes.filter(s => s.dir === d).sort((a, b) => b.score - a.score).slice(0, KEEP).forEach(s => keep.add(s));
  const kept = scenes.filter(s => keep.has(s));
  kept.forEach((s, i) => { s.id = `s${i + 1}`; });
  // 3.6 解説に向く試合
  const top2 = kept.map(s => s.score).sort((a, b) => b - a).slice(0, 2).reduce((a, b) => a + b, 0);
  const flow = r.tags && r.tags.count ? r.tags.count.flow : null;
  const teach_score = Math.round((top2 + (flow === 'comeback_win' || flow === 'comeback_lose' ? 0.5 : 0) + (overtime ? 0.3 : 0) - (r.fix === 'todo' ? 1.0 : 0)) * 100) / 100;
  return { format: FORMAT, teach_score, has_downs: !!r.downs, overtime, flow, scenes: kept };
}

const roleLine = (s) => {
  const tr = s.trigger, sp = tr && tr.special != null ? `直前の ${mss(tr.special)} にスペシャルを使っています。` : '';
  switch (s.self_role) {
    case 'trigger_good': return `最初に敵を倒したのはあなたです（${mss(tr.t)}${tr.alive ? `、${tr.alive.replace('v', ' 対 ')} の場面` : ''}）。${sp}`;
    case 'trigger_bad': return `最初にやられたのはあなたでした（${mss(tr.t)}${tr.alive ? `、${tr.alive.replace('v', ' 対 ')}` : ''}${tr.phase ? `・${tr.phase}` : ''}）。`;
    case 'involved': return 'この交戦に、あなたのキルかデスが入っています。';
    case 'absent': return s.prior_death != null ? `この交戦のとき、あなたは ${mss(s.prior_death)} のデスから復帰する前でした。` : 'この交戦のとき、あなたは復帰する前でした。';
    default: return tr ? 'この交戦にあなたのキル・デスはありません。' : `誰もやられずにカウントが${s.dir === 'good' ? '進み' : '進められ'}ました。`;
  }
};
/** auto-rules.md §6 の 4 行（見出し・起きたこと・きっかけ・観点）。※ は人が確認していない試合だけ */
export function sceneText(s, rule) {
  const f = s.facts, lines = [];
  const vName = s.views.length ? VIEW_NAMES[s.views[s.views.length - 1]] || VIEW_NAMES[s.views[0]] : (s.dir === 'good' ? '流れをつかんだ場面' : '流れを手放した場面');
  lines.push(`${mss(s.t)} ${s.dir === 'good' ? '良い流れ' : '悪い流れ'}：${vName}`);
  const what = [];
  if (f.fight && (Math.abs(f.net) >= 2 || s.swings.includes('S2'))) {
    const who = f.net > 0 ? `敵が ${f.enemy_down} 人` : `味方が ${f.own_down} 人`;
    what.push(`${Math.max(1, Math.round(f.fight[1] - f.fight[0]))} 秒のうちに${who}やられ${f.alive_before && f.alive_after ? `、人数が ${f.alive_before.replace('v', ' 対 ')} から ${f.alive_after.replace('v', ' 対 ')} になりました` : 'ました'}。`);
  }
  if (f.run) {
    const left = rule !== 'ガチアサリ' ? `（${f.run.side === 'own' ? '' : '相手の'}のこり ${100 - f.run.from} → ${100 - f.run.to}）` : '';
    what.push(`ここから${f.run.side === 'own' ? '自チーム' : '相手'}のカウントが ${f.run.delta} 進みました${left}。`);
  }
  if (s.swings.includes('S3')) what.push(`カウントの先行が${s.dir === 'good' ? 'こちらに' : '相手に'}入れ替わりました。`);
  if (!what.length) what.push(s.dir === 'good' ? '流れがこちらに傾きました。' : '流れが相手に傾きました。');
  lines.push(what.join(''));
  lines.push(roleLine(s));
  const d = f.run ? f.run.delta : '';
  lines.push(s.views.map(v => (VIEW_TEXT[v][s.dir === 'good' ? 0 : 1] || '').replace('{d}', d)).filter(Boolean).join('') || '');
  if (!s.reviewed) lines.push('※検出を人が確認していない試合です。');
  return lines;
}

/** 解説動画に使う場面（2〜3）: 悪い流れの最上位・良い流れの最上位・残りの最上位。時刻順に並べ直す */
export function pickVideoScenes(tp, n = VIDEO_SCENES) {
  const ok = tp.scenes.filter(s => s.score >= MIN_SCORE);
  const by = d => ok.filter(s => s.dir === d).sort((a, b) => b.score - a.score);
  const out = [];
  for (const s of [by('bad')[0], by('good')[0]]) if (s) out.push(s);
  for (const s of [...ok].sort((a, b) => b.score - a.score)) { if (out.length >= n) break; if (!out.includes(s)) out.push(s); }
  return out.slice(0, n).sort((a, b) => a.t - b.t);
}

/** 解説に向く試合を選ぶ: 自分の試合を新しい順に limit 件見て、teach_score の高い順。filter(r) で録画のある試合などに絞る */
export function pickMatches(records, { limit = 20, top = 5, filter = null } = {}) {
  const ms = r => { const t = Date.parse(r.created || ''); return Number.isFinite(t) ? t : 0; };
  const list = (Array.isArray(records) ? records : []).filter(r => r && r.owner !== 'other' && (!filter || filter(r))).sort((a, b) => ms(b) - ms(a)).slice(0, limit);
  const rows = [];
  for (const r of list) {
    let tp; try { tp = turningPoints(r); } catch { continue; }
    const pick = pickVideoScenes(tp);
    if (pick.length < 2) continue;
    rows.push({ id: r.id, created: r.created, rule: r.rule, stage: r.stage, result: r.result, fix: r.fix, teach_score: tp.teach_score, scenes: pick.map(s => s.text[0]) });
  }
  return rows.sort((a, b) => b.teach_score - a.teach_score).slice(0, top);
}
