// 解説動画の最小の流れ（D117）: 試合の記録（record。ai_export.js の toRecord が作る）から、
// 「流れが大きく変わった場面」を AI を使わずに選び、定型文と切り出し範囲を付ける。
// docs/knowledge/auto-rules.md の最小版（§3 検知・§4 観点の一部・§6 定型文・§7 出力の形）。しきい値はすべて案。
// DOM・ネットワーク・他モジュール非依存の純関数。MCP（desktop/mcp）が単体で読み込むので import を足さないこと。
//
// 使う record の項目: rule, result, battle_sec, fix, deaths, kills, death_ctx, count_series([t, own, enemy]。進んだ量),
//   downs（D117 で追加。{ L0:[[やられ始め, 終わり]], …, R3 }。古い書き出しには無い）, specials（D117。自分のスペシャル発動の秒）
// 時刻はすべて「バトル開始からの秒」（get_match・get_frames と同じ）。

export const FORMAT = 1;
export const FIGHT_GAP = 8;     // 1 つの攻め合い（波）とみなす、やられの間隔。8 秒だれも落ちなければ区切る（D118）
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
export const PRE = 8, POST = 3, CLIP_MAX = 20; // 切り出し: きっかけの 8 秒前〜場面の終わりの 3 秒後、最大 20 秒（D118 で 30 → 20。長いと退屈）
export const VIDEO_SCENES = 3;  // 解説動画に使う場面の数（2〜3）
export const MIN_SCORE = 0.25;  // これ未満の場面は動画に使わない
export const RUN_GAP = { ガチエリア: 2, ガチヤグラ: 6, ガチホコバトル: 4, ガチアサリ: 12 };
export const RUN_MIN = { ガチエリア: 10, ガチヤグラ: 8, ガチホコバトル: 10, ガチアサリ: 20 };
export const ADV_N = 2;         // 大きな人数有利（2 人差以上）
export const CONV_SEC = 20;     // 有利のあと、カウントにつながったかを見る秒数
export const CONV_MIN = 3;      // つながったとみなす自チームのカウントの進み
const NAWABARI = 'ナワバリバトル';
const OT_VIEW = { ガチエリア: 'Z06', ガチヤグラ: 'Y05', ガチホコバトル: 'H05', ガチアサリ: 'A05' };

// 観点の名前（docs/knowledge/turning-points.md と同じ表記）
export const VIEW_NAMES = {
  K01: '先に人数差をつける（ピック）', K02: '人数有利を目標に変える', K03: '壊滅（3 落ち以上・全滅）', K04: '人数不利ループを断つ', K05: '打開の足並み', K06: '打開の成功', K07: 'スペシャルの使い方',
  K08: '初動', K09: 'リード時の無理な前進', K10: '終盤の判断（残り 30 秒・延長）', K11: '相打ち', K14: '1 人だけ残ったとき', K15: '大きな人数有利の使い方',
  N01: '終盤の人数差', Z01: '確保の奪取', Z02: '確保の維持（長く持たせる）', Z03: '相手のカウントを止める', Z04: 'エリアの中・近くでのデス', Z06: '延長', Z08: 'デスの場所による重さ',
  Y02: 'カンモンの突破', Y04: '早めに止める（防衛）', Y06: 'カンモンの防衛', Y05: '延長', H03: '1 回の進軍で稼ぐ量', H04: '持ち主の撃破と反撃', H05: 'リード時の時間の使い方', A01: 'まとめて攻める', A04: 'チャンスタイム中の防衛', A05: '延長'
};
// 観点が付くかどうかの表（良い流れ／悪い流れ。null の向きには付けない）。解説の文は assessOf が作る（D118）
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
  Y02: ['カンモンを突破しています。', 'カンモンを突破できていません。'], Y06: [null, 'カンモンで止めきれず突破されています。'],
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

const parseAlive = s => { const m = /^(\d)v(\d)$/.exec(s || ''); return m ? [+m[1], +m[2]] : null; };
/** 時刻 t の直前の生存人数（自チームは自分を含む）。downs が無ければ、自分のデスの death_ctx だけ */
function aliveStr(r, t, ctx) {
  const al = aliveAt(r, t - 0.5); if (al) return `${al[0]}v${al[1]}`;
  const d = ctx.find(c => Math.abs(c.t - t) < 1.5); return d && parseAlive(d.alive) ? d.alive : null;
}
/** 攻め合いが 4 対 4 で始まったか: true / false / null（分からない） */
function startOf(r, f, ctx) {
  const al = aliveAt(r, f.ts - 0.5); if (al) return al[0] === 4 && al[1] === 4;
  if (f.first.self) { const a = parseAlive(aliveStr(r, f.first.t, ctx)); return a ? a[0] === 4 && a[1] === 4 : null; }
  return null;
}
/** 攻め合いの中のやられの順と、そのあとの人数（最大 8 つ）。downs が無ければ自分のデスとキルだけ */
function seqOf(r, f, ctx, kills) {
  const out = [];
  for (const a of f.atoms.slice(0, 8)) {
    const who = a.self ? 'あなた' : a.side === 'own' ? '味方' : kills.some(k => Math.abs(k - a.t) <= 1.5) ? '敵（あなたのキル）' : '敵';
    const al = aliveAt(r, a.t + 0.05);
    let after = al ? `${al[0]}v${al[1]}` : null;
    if (!after && a.self) { const b = parseAlive(aliveStr(r, a.t, ctx)); if (b) after = `${b[0] - 1}v${b[1]}`; }
    out.push({ t: r1(a.t), who, after });
  }
  return out;
}
/** 局面: 抑え（リード中）／打開（追う側）／互角。death_ctx の局面があればそれを使う */
function phaseOf(trigger, lead, rule, ctx, fight) {
  if (trigger && trigger.phase) return trigger.phase;
  if (fight) { const d = ctx.find(c => c.t >= fight.ts - 1.5 && c.t <= fight.te + 1.5 && c.phase); if (d) return d.phase; }
  if (lead == null || rule === NAWABARI) return null;
  return lead >= LEAD_DEAD ? '抑え' : lead <= -LEAD_DEAD ? '打開' : '互角';
}
const vs = s => s ? s.replace('v', ' 対 ') : '';
/** 根拠に使う splatoon3-spec.md の行（解説パッケージに文で入れる） */
export const SPEC_BASIS = {
  'spec.respawn': 'やられてから行動できるまで約 8.5 秒（splatoon3-spec.md「復帰までの時間」）',
  'spec.numbers': '4 対 3 で戦力差は約 1.8 倍、4 対 2 で約 4 倍（目安。splatoon3-spec.md「人数差の重み」）'
};
/**
 * 見立て（D118）: 資料の観点に当てはめた意見と根拠、次に試すこと 1 つ。
 * 断定してよいのは、取れている値（人数・カウント・時刻）から言えることだけ。位置が要る観点は「録画で確かめる」と書く。
 * basis は根拠の ID。K/Z/Y/H/A/N は turning-points.md の観点、spec.* は splatoon3-spec.md の行（SPEC_BASIS）
 */
function assessOf({ dir, rule, self_role, selfInfo, prior_death, facts, trade, wipe, fight, run, deaths }) {
  const good = dir === 'good', d = run ? run.delta : null;
  const sd = selfInfo && selfInfo.deaths[0], sda = sd ? parseAlive(sd.alive) : null, lead = facts.lead_before;
  const A = (key, views, opinion, next, basis) => ({ key, views, opinion, next, basis });
  if (!good) {
    if (sda && sda[0] < sda[1]) return A('outnumbered_death', ['K04'], `落ちる前の人数は ${vs(sd.alive)} で、すでに不利でした。人数不利は 1 人差でも戦力で大きく負けるので、下がって味方がそろうのを待つのが基本です。この場面は、そろう前に落ちて差を広げています。`, '人数が不利だと分かったら、まず下がって味方の復帰を待つ', ['K04', 'spec.numbers']);
    if (self_role === 'trigger_bad' && facts.phase === '抑え') return A('first_death_lead', ['K09'], `カウントでリードしている中、4 対 4 から最初に落ちています。リード中は守りやすい位置で相手を待つ場面で、先に仕掛ける必要は薄かったと考えます。`, 'リード中は先に仕掛けず、相手が来るのを待って迎え撃つ', ['K09', 'K01', 'spec.respawn']);
    if (self_role === 'trigger_bad' && facts.phase === '打開') return A('first_death_dakai', ['K05'], `打開の場面で、4 対 4 から最初に落ちています。打開はスペシャルを溜めて味方とそろって入るのが基本で、味方より先に落ちて 3 対 4 から始める形になっています。`, '打開はスペシャルが溜まってから、味方と同時に入る', ['K05', 'K01']);
    if (wipe && facts.own_down >= 3) return A('wipe', ['K03'], `短い間に味方が ${facts.own_down} 人落ちました${self_role === 'trigger_bad' ? '（4 対 4 から最初の 1 人はあなた）' : ''}。まとめて落ちると長く押し込まれるので、誰か 1 人でも下がって生き残ると立て直しが早くなります。`, '味方が 2 人落ちたら、自分は下がって生き残る', ['K03', 'K04']);
    if (self_role === 'trigger_bad') return A('first_death', ['K01'], `4 対 4 から最初に落ち、約 8.5 秒は 3 対 4 になりました。競っている場面の 1 人目は重いので、確実に勝てる撃ち合い以外は避けたい場面です。`, '撃ち合いは味方が近くにいるときに始める', ['K01', 'spec.respawn', 'spec.numbers']);
    if (trade && sda && sda[0] > sda[1]) return A('trade_up', ['K11'], `${vs(sd.alive)} で有利だったのに相打ちになり、有利を手放しています。有利なときは無理に撃ち合わず、数の差で押すのが基本です。`, '有利なときは 1 対 1 を受けず、味方と挟む', ['K11']);
    if (self_role === 'absent') return A('absent', ['K04'], `この攻め合いのとき、あなたは${prior_death != null ? ` ${mss(prior_death)} の` : ''}デスから復帰する前で、1 人欠けた状態で始まっています。その前のデスが、ここで響いています。`, '相手が攻めてきそうな時間の直前に落ちないよう、早めに下がる', ['K04', 'spec.respawn']);
    if (sd && run && run.side === 'enemy' && run.ts - sd.t <= 10 && run.ts >= sd.t - 2 && rule === 'ガチエリア') return A('heavy_death', ['Z04', 'Z08'], `落ちた直後に相手がエリアを取り、カウントを ${d} 進めています。エリアの手前で落ちると、そのまま塗り返されやすい重いデスになります。落ちた場所は録画で確かめてください。`, '落ちるなら、エリアより敵陣側で時間を稼いでから', ['Z04', 'Z08']);
    if (run && run.side === 'enemy' && rule === 'ガチヤグラ') return A('enemy_tower', ['Y04'], `相手のヤグラを ${d} カウント進められています。ヤグラは早く止めるほど取られる量が減るので、乗り手を早く落としたかった場面です。`, 'ヤグラが動き出したら、まず乗り手を狙う', ['Y04']);
    if (run && run.side === 'enemy' && rule === 'ガチエリア') return A('enemy_area', ['Z03'], `相手に 1 回で ${d} カウント取られています。確保されたらすぐ塗り返して止めるのが基本で、止めるまでが長かった場面です。`, '確保されたら、まずエリアを塗り返してカウントを止める', ['Z03']);
    if (run && run.side === 'enemy' && rule === 'ガチホコバトル') return A('enemy_rain', ['H03'], `相手に 1 回の進軍で ${d} カウント進められています。ホコ持ちを早く落とすほど進む量が減ります。`, 'ホコが動いたら、まずホコ持ちを狙う', ['H03', 'H04']);
    return A('lost_number', ['K01'], `人数差をつけられ、流れが相手に傾きました。`, '人数が不利なときは下がって立て直す', ['K01', 'K04']);
  }
  const sk = selfInfo && selfInfo.kills[0], ska = sk ? parseAlive(sk.alive) : null;
  if (self_role === 'trigger_good') return run && run.side === 'own'
    ? A('first_kill_conv', ['K01', 'K02'], `4 対 4 から最初に倒して 4 対 3 を作り、そのあとカウントを ${d} 進めています。先に人数差をつけて、それを目標に変えた良い形です。`, '先に倒したら、有利な約 8.5 秒のうちに目標へ向かう', ['K01', 'K02', 'spec.respawn'])
    : A('first_kill', ['K01'], `4 対 4 から最初に倒して、人数有利を作っています。この有利をカウントに変えられると、さらに大きくなります。`, '先に倒したら、有利な約 8.5 秒のうちに目標へ向かう', ['K01', 'K02', 'spec.respawn']);
  if (trade && sd && sda && sda[0] < sda[1]) return A('trade_down', ['K11'], `${vs(sd.alive)} で不利な場面で相打ちにして、差を広げさせていません。`, '不利なときは、相打ちでも差を広げないことを優先する', ['K11']);
  if (facts.phase === '打開' && facts.enemy_down >= 2) return A('dakai_ok', ['K06'], `押し込まれた打開の場面から、敵を ${facts.enemy_down} 人落として取り返しています。`, '打開はこの形のように、そろって入る', ['K06', 'K05']);
  if (sk && run && run.side === 'own') return A('kill_conv', ['K02'], `${ska ? `${vs(sk.alive)} の場面で` : 'この攻め合いで'}倒して有利を広げ、そのあとカウントを ${d} 進めています。人数有利を目標に変えられています。`, '有利になったら、すぐ目標へ向かう', ['K02']);
  if (wipe && facts.enemy_down >= 3) return A('enemy_wipe', ['K03'], `短い間に敵を ${facts.enemy_down} 人落としています。まとめて倒すと、長い有利時間ができます。`, 'まとめて倒したら、そのまま前へ出て目標を進める', ['K03', 'K02']);
  return A('gain_number', ['K02'], run && run.side === 'own' ? `人数差をつけて、カウントを ${d} 進めています。` : '人数差をつけて、流れをつかみました。', '有利になったら、すぐ目標へ向かう', ['K02']);
}

/**
 * 状況の候補（D118）: 場面として拾う局面。位置は取れないので、そのときの自分の状態（生きていたか・倒したか・落ちたか）まで出し、
 * 何をしていたかは録画のコマ（look）で確かめる。
 *   kanmon     ヤグラがカンモンに着いてから突破するまで（opt.kanmon: stages.md §3 の [[到達時ののこり, 突破時ののこり], …]）
 *   last_alive 自分以外の味方が全員落ちた（downs が要る）
 *   big_adv    2 人差以上の人数有利ができた（downs が要る）。そのあと CONV_SEC 秒でカウントにつながったか
 */
const KANMON_MIN_SEC = 2, KANMON_GAP = 3, KANMON_AROUND = 8;
function situationsOf(r, opt, { rule, series, deaths, kills }) {
  const out = [];
  const selfDown = t => r.downs ? (r.downs.L0 || []).some(iv => iv[0] <= t && t <= Math.max(iv[1] ?? iv[0], iv[0] + DOWN_MIN)) : deaths.some(d => d <= t && t < d + RESPAWN);
  const meIn = (a, b) => ({ down_at_start: selfDown(a), kills: kills.filter(k => k >= a && k <= b).map(r1), deaths: deaths.filter(d => d >= a && d <= b).map(r1) });
  const lead = t => { const v = seriesAt(series, t); return v ? v[1] - v[2] : null; };
  const phaseAt = t => { const l = lead(t); return l == null || rule === NAWABARI ? null : l >= LEAD_DEAD ? '抑え' : l <= -LEAD_DEAD ? '打開' : '互角'; };
  // カンモン
  if (rule === 'ガチヤグラ' && Array.isArray(opt.kanmon) && series.length >= 5) {
    opt.kanmon.forEach((km, i) => {
      if (!Array.isArray(km) || !num(km[0]) || !num(km[1])) return;
      const reachP = 100 - km[0], breakP = 100 - km[1];
      for (const [side, col] of [['own', 1], ['enemy', 2]]) {
        const ri = series.findIndex(x => x[col] >= reachP), bi = series.findIndex(x => x[col] >= breakP);
        if (ri < 0 || bi < 0 || bi < ri) continue;
        const ta = series[ri][0], tb = series[bi][0];
        // カンモンは乗ってカンモンの数字を減らさないと突破できないので、0 秒や一瞬はありえない。
        // カンモンの中の値を 1 回も読めていない（読み取りが飛んだ）・短すぎる・前後の読み取りの間が空いているときは、時刻を出さない（D120）
        const prevR = ri > 0 ? series[ri - 1][0] : null, prevB = bi > 0 ? series[bi - 1][0] : null;
        const gapOk = (p, t) => p != null && t - p <= KANMON_GAP;
        const measured = bi > ri && tb - ta >= KANMON_MIN_SEC && gapOk(prevR, ta) && gapOk(prevB, tb);
        if (measured) {
          out.push({ sw: 'S5', t: ta, te: tb, dir: side === 'own' ? 'good' : 'bad', sit: { kind: 'kanmon', side, n: i + 1, timing: 'measured', reach_t: r1(ta), break_t: r1(tb), sec: r1(tb - ta), focus: r1(ta), me: meIn(ta, tb) } });
        } else {
          // 突破は「この読み取りまでのどこか」としか言えない。自分のキル・デスは前後を広めに渡し、突破の前か後かは録画で確かめる
          const after = prevB != null ? prevB : tb, a0 = Math.max(0, Math.min(after, ta) - KANMON_AROUND);
          out.push({ sw: 'S5', t: a0, te: tb, dir: side === 'own' ? 'good' : 'bad', sit: { kind: 'kanmon', side, n: i + 1, timing: 'unknown', reach_t: null, break_t: null, break_between: [r1(after), r1(tb)], sec: null, focus: r1(a0), me: meIn(a0, tb + KANMON_AROUND) } });
        }
      }
    });
  }
  if (!r.downs) return out;
  let lastAdv = -1e9, lastSolo = -1e9;
  for (const a of atomsOf(r)) {
    const al = aliveAt(r, a.t + 0.05); if (!al) continue;
    // 自分以外の味方が全員落ちた
    if (a.side === 'own' && !a.self && al[0] === 1 && !selfDown(a.t + 0.05) && a.t - lastSolo > 10) {
      lastSolo = a.t;
      const died = deaths.find(d => d > a.t && d <= a.t + RESPAWN);
      out.push({ sw: 'S6', t: a.t, te: a.t, dir: 'bad', sit: { kind: 'last_alive', focus: r1(a.t), alive: `${al[0]}v${al[1]}`, survived: died == null, died_at: died != null ? r1(died) : null, me: meIn(a.t, a.t + RESPAWN) } });
    }
    // 大きな人数有利
    if (a.side === 'enemy' && al[0] - al[1] >= ADV_N && a.t - lastAdv > 12) {
      lastAdv = a.t;
      const v0 = seriesAt(series, a.t), v1 = seriesAt(series, a.t + CONV_SEC);
      const gain = v0 && v1 ? v1[1] - v0[1] : null, enemyGain = v0 && v1 ? v1[2] - v0[2] : null;
      const conv = rule === NAWABARI || gain == null ? null : gain >= CONV_MIN;
      out.push({ sw: 'S7', t: a.t, te: a.t, dir: conv === false ? 'bad' : 'good', sit: { kind: 'big_adv', focus: r1(a.t), alive: `${al[0]}v${al[1]}`, phase: phaseAt(a.t - 1), converted: conv, gain, enemy_gain: enemyGain, me: meIn(a.t - 5, a.t + CONV_SEC) } });
    }
  }
  return out;
}
// 1 つの場面に状況が重なったとき、どれを主にするか（ユーザーの優先: 打開で有利を作って攻めきれない場面がいちばん）
const sitRank = c => c.sit.kind === 'big_adv' && c.sit.converted === false && c.sit.phase === '打開' ? 5 : c.sit.kind === 'last_alive' ? 4 : c.sit.kind === 'big_adv' && c.sit.converted === false ? 3 : c.sit.kind === 'kanmon' ? 2 : 1;
const SIT_IMPACT = [0, 0.6, 0.8, 1.0, 1.0, 1.4];

/** 状況（kanmon・last_alive・big_adv）の見立て。自分が何をしていたかは、取れている状態（生死・キル・デス）まで言い、位置は録画で確かめると書く */
const meLine = (me, span) => me.deaths.length ? `あなたはその間の ${mss(me.deaths[0])} に落ちています。`
  : me.down_at_start ? `あなたはこのとき復帰待ちでした。`
  : me.kills.length ? `あなたは${span} ${me.kills.length} 人倒しています。`
  : `あなたは${span}倒しも落ちもしていないので、どこで何をしていたかを録画で確かめる価値があります。`;
function sitAssess(sit, dir) {
  const A = (key, views, opinion, next, basis) => ({ key, views, opinion, next, basis }), me = sit.me;
  if (sit.kind === 'big_adv') {
    const a = vs(sit.alive);
    if (sit.converted) return A('big_adv_conv', ['K15'], `${a} の大きな人数有利を作って、そのあと ${CONV_SEC} 秒でカウントを ${sit.gain} 進めています。有利をそのまま目標に変えられています。${me.kills.length ? `あなたもその間に ${me.kills.length} 人倒しています。` : ''}`, '大きな有利ができたら、この形ですぐ目標へ向かう', ['K15', 'K02', 'spec.numbers']);
    if (sit.converted === false) {
      const head = sit.phase === '打開' ? `打開の途中で ${a} の大きな人数有利を作ったのに、そのあと ${CONV_SEC} 秒でカウントを取り返せず、打開しきれていません。` : `${a} の大きな人数有利を作ったのに、そのあと ${CONV_SEC} 秒でカウントにつながっていません。`;
      return A(sit.phase === '打開' ? 'big_adv_dakai_miss' : 'big_adv_miss', ['K15'], `${head}2 人差は戦力で約 4 倍あるので、一気に前へ出て目標を取る場面です。${meLine(me, 'その間に')}`, '大きな有利ができたら、相手が戻る前に目標へ向かう', ['K15', sit.phase === '打開' ? 'K06' : 'K02', 'spec.numbers', 'spec.respawn']);
    }
    return A('big_adv', ['K15'], `${a} の大きな人数有利を作っています。${meLine(me, 'その間に')}`, '大きな有利ができたら、すぐ前へ出る', ['K15', 'spec.numbers']);
  }
  if (sit.kind === 'last_alive') {
    if (sit.survived) return A('last_alive_ok', ['K14'], `味方が全員落ちて、あなた 1 人が残りました。そこで落ちずに生き残ったので、全滅による長い不利を防いでいます。${me.kills.length ? `しかも ${me.kills.length} 人倒しています。` : ''}`, '1 人残ったら、生き残って味方の復帰を待つ', ['K14', 'K03', 'K04']);
    return A('last_alive_down', ['K14'], `味方が全員落ちて、あなた 1 人が残りました。そのあと ${mss(sit.died_at)} に落ちて全滅しています。1 人で残ったときは、倒しに行くより、下がるか隠れて味方の復帰を待つ方が、全滅で押し込まれずに済みます。どこにいたかは録画で確かめる価値があります。`, '1 人残ったら、撃ち合わずに下がって味方を待つ', ['K14', 'K03', 'K04']);
  }
  if (sit.kind === 'kanmon') {
    if (sit.timing !== 'measured') {
      // 時刻が分からないときは秒数も「その間に」も言わない。記録のキル・デスは並べるだけで、突破の前か後かは録画で確かめる
      const rec = [...me.kills.map(t => `${mss(t)} にキル`), ...me.deaths.map(t => `${mss(t)} にデス`)].join('、');
      const tail = `${rec ? `前後の記録では、あなたは ${rec}（記録には漏れやずれがあります）。` : ''}突破の前か後か、どこで何をしていたかは録画で確かめてください。`;
      if (sit.side === 'enemy') return A('kanmon_lost', ['Y06'], `相手のヤグラがカンモン ${sit.n} を突破しました（${mss(sit.break_between[0])}〜${mss(sit.break_between[1])} の間。カウントの読み取りが飛んでいて、止まっていた時間は分かりません）。${tail}`, 'カンモンで止まったヤグラは、乗っている人を最優先で落とす', ['Y06', 'Y04']);
      return A('kanmon_break', ['Y02'], `カンモン ${sit.n} を突破しています（${mss(sit.break_between[0])}〜${mss(sit.break_between[1])} の間。止まっていた時間は分かりません）。突破したカンモンではもう止まらないので、大きな前進です。${tail}`, 'カンモンでは複数人で乗って押し切る', ['Y02']);
    }
    if (sit.side === 'enemy') return A('kanmon_lost', ['Y06'], `相手のヤグラがカンモン ${sit.n} に着いてから ${Math.round(sit.sec)} 秒で突破されました。カンモンで止まっている間が、乗っている人を落として止めるいちばんの機会です。${meLine(me, 'その間に')}`, 'カンモンで止まったヤグラは、乗っている人を最優先で落とす', ['Y06', 'Y04']);
    return A('kanmon_break', ['Y02'], `カンモン ${sit.n} に着いてから ${Math.round(sit.sec)} 秒で突破しています。突破したカンモンではもう止まらないので、大きな前進です。${me.kills.length ? `あなたはその間に ${me.kills.length} 人倒しています（記録の数。漏れがあります）。` : ''}${me.deaths.length ? `記録では ${mss(me.deaths[0])} にデスがあります。突破の前か後か、そのとき何をしていたかは録画で確かめてください。` : ''}`, 'カンモンでは複数人で乗って押し切る', ['Y02']);
  }
  return null;
}

/** 試合 1 件 → { format, teach_score, scenes[] }。scenes は時刻順 */
export function turningPoints(r, opt = {}) {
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
  for (const c of situationsOf(r, opt, { rule, series, deaths, kills })) cands.push(c);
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
    const sitC = g.items.filter(c => c.sit).sort((a, b) => sitRank(b) - sitRank(a))[0], sit = sitC ? sitC.sit : null;
    const dir = sitC && (sit.kind !== 'last_alive' || !(s1 || s2.length)) ? sitC.dir
      : s1 ? s1.dir : s2.length ? (s2.reduce((n, c) => n + c.fight.net, 0) >= 0 ? 'good' : 'bad') : s3 ? s3.dir : 'bad';
    const swings = [...new Set(g.items.map(c => c.sw))].filter(w => !/^S[567]$/.test(w));
    if (sit) swings.push({ kanmon: 'kanmon', last_alive: 'last_alive', big_adv: 'big_adv' }[sit.kind]);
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
    // 3.4 自分の関わり方（D118: 「最初」と言うのは 4 対 4 で始まった攻め合いの 1 人目だと確かなときだけ）
    let self_role = 'none', prior_death = null, selfInfo = null;
    if (fight) {
      const st = startOf(r, fight, ctx), firstEnemy = fight.atoms.find(a => a.side === 'enemy');
      const inF = t => t >= fight.ts - 1.5 && t <= fight.te + 1.5;
      const myKillFirst = fight.first.side === 'enemy' && kills.some(k => Math.abs(k - fight.first.t) <= 1.5);
      const sd = deaths.filter(inF), sk = kills.filter(inF);
      selfInfo = { deaths: sd.map(t => ({ t: r1(t), alive: aliveStr(r, t, ctx) })), kills: sk.map(t => ({ t: r1(t), alive: r.downs ? aliveStr(r, t - 1.0, ctx) : null })), start: st };
      if (dir === 'good' && st === true && myKillFirst) self_role = 'trigger_good';
      else if (dir === 'bad' && st === true && fight.first.self) self_role = 'trigger_bad';
      else if (dir === 'good' && trigger && trigger.special != null && firstEnemy && kills.some(k => Math.abs(k - firstEnemy.t) <= 1.5)) self_role = 'trigger_good';
      else if (sd.length || sk.length) self_role = 'involved';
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
    if (fight) { const sq = seqOf(r, fight, ctx, kills); if (sq.length) facts.seq = sq; }
    const ph = phaseOf(trigger, leadBefore, rule, ctx, fight); if (ph) facts.phase = ph;
    if (s1) facts.run = { side: s1.run.side, delta: s1.run.delta, from: s1.run.from, to: s1.run.to, sec: r1(s1.run.te - s1.run.ts) };
    if (sit) facts.situation = sit;
    if (leadBefore != null) facts.lead_before = leadBefore;
    if (leadAfter != null) facts.lead_after = leadAfter;
    // 3.5 大きさ
    const sideCol = dir === 'good' ? 1 : 2;
    const v0 = seriesAt(series, g.t), v1 = seriesAt(series, g.t + 30);
    const d30 = v0 && v1 ? v1[sideCol] - v0[sideCol] : 0;
    const impact = (RUN_MIN[rule] ? 1.0 * Math.min(1, Math.max(0, d30) / RUN_MIN[rule]) : 0)
      + 0.6 * Math.min(1, Math.abs(fight ? fight.net : 0) / 3) + 0.8 * (s3 ? 1 : 0) + 0.5 * (late ? 1 : 0) + (sitC ? SIT_IMPACT[sitRank(sitC)] : 0);
    const relevance = sit ? 1.0 : { trigger_good: 1.0, trigger_bad: 1.0, involved: 0.8, absent: 0.6, none: 0.3 }[self_role];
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
    else if (sit && sit.kind === 'kanmon') rv = sit.side === 'own' ? 'Y02' : 'Y06';
    else if (run && rule === 'ガチヤグラ' && !good) rv = 'Y04';
    else if (run && rule === 'ガチホコバトル' && run.delta >= 25) rv = 'H03';
    else if (run && rule === 'ガチアサリ' && run.delta >= 40) rv = good ? 'A01' : 'A04';
    if (rv && VIEW_TEXT[rv][good ? 0 : 1]) views.push(rv);

    const assess = (sit && !(sit.kind === 'big_adv' && sit.converted && self_role === 'trigger_good') && sitAssess(sit, dir)) || assessOf({ dir, rule, self_role, selfInfo, prior_death, facts, trade, wipe, fight, run, deaths, series, kills });
    // 観点は 2 つまで: 見立ての観点（共通）＋ルールの観点（無ければ上の共通の観点）
    const common = views.length && views[0] !== rv ? views[0] : null;
    views.length = 0;
    for (const v of [assess.views[0], rv && VIEW_TEXT[rv][good ? 0 : 1] ? rv : common]) if (v && !views.includes(v)) views.push(v);
    const focus = sit ? sit.focus : trigger ? trigger.t : r1(g.t);
    // look: 録画のコマで確かめる時刻（位置・何をしていたか）。get_frames に渡す
    const look = sit ? (sit.kind === 'kanmon' && sit.timing !== 'measured' ? [sit.focus, ...sit.break_between] : [sit.focus, r1(sit.focus + (sit.kind === 'kanmon' ? Math.min(sit.sec, 8) : 3))]) : [focus];
    const sc = { id: '', dir, t: r1(g.t), t_end: r1(g.te), swings, trigger, focus, look, self_role, prior_death, self: selfInfo, views, facts, assess, score, conf, reviewed: r.fix === 'done' };
    const c0 = Math.max(0, Math.min(focus, trigger ? trigger.t : focus, g.t) - PRE);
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

const WHO_STEP = { 'あなた': 'あなたが落ちて', '味方': '味方が落ちて', '敵（あなたのキル）': 'あなたが倒して', '敵': '敵が落ちて' };
/** 自分の関わり方。「最初」と言うのは 4 対 4 で始まった攻め合いの 1 人目と確かなときだけ（D118） */
const roleLine = (s) => {
  const tr = s.trigger, me = s.self || { deaths: [], kills: [] };
  const sp = tr && tr.special != null ? `直前の ${mss(tr.special)} にスペシャルを使っています。` : '';
  switch (s.self_role) {
    case 'trigger_good': return `4 対 4 から最初に敵を倒したのはあなたです（${mss(tr.t)}）。${sp}`;
    case 'trigger_bad': return `4 対 4 から最初に落ちたのはあなたでした（${mss(tr.t)}）。`;
    case 'involved': {
      const p = [...me.deaths.map(d => `${mss(d.t)} に${d.alive ? ` ${vs(d.alive)} の場面で` : ''}落ち`), ...me.kills.map(k => `${mss(k.t)} に${k.alive ? ` ${vs(k.alive)} の場面で` : ''}倒し`)];
      return `あなたは ${p.join('、')}ています。`;
    }
    case 'absent': return s.prior_death != null ? `この攻め合いのとき、あなたは ${mss(s.prior_death)} のデスから復帰する前でした。` : 'この攻め合いのとき、あなたは復帰する前でした。';
    default: return tr ? 'この攻め合いに、あなたのキル・デスはありません。' : `誰もやられずにカウントが${s.dir === 'good' ? '進み' : '進められ'}ました。`;
  }
};
/** 場面の文（台本の元）: [見出し, 起きたこと, 自分の関わり, 見立て, 次に試すこと, ※]。見立ては資料の観点に照らした意見（D118） */
export function sceneText(s, rule) {
  const f = s.facts, lines = [];
  const vName = s.views.length ? VIEW_NAMES[s.views[0]] : (s.dir === 'good' ? '流れをつかんだ場面' : '流れを手放した場面');
  lines.push(`${mss(s.t)} ${s.dir === 'good' ? '良い流れ' : '悪い流れ'}${f.phase ? `（${f.phase}）` : ''}：${vName}`);
  const what = [];
  const steps = (f.seq || []).filter(x => x.after);
  if (steps.length >= 2 && f.alive_before) what.push(`${vs(f.alive_before)} から、${steps.slice(0, 5).map(x => `${WHO_STEP[x.who]} ${vs(x.after)}`).join('、')}${steps.length > 5 ? '…' : ''}。`);
  else if (f.fight && (Math.abs(f.net) >= 2 || s.swings.includes('S2'))) {
    const who = f.net > 0 ? `敵が ${f.enemy_down} 人` : `味方が ${f.own_down} 人`;
    what.push(`${Math.max(1, Math.round(f.fight[1] - f.fight[0]))} 秒のうちに${who}やられ${f.alive_before && f.alive_after ? `、人数が ${vs(f.alive_before)} から ${vs(f.alive_after)} になりました` : 'ました'}。`);
  }
  if (f.run) {
    const left = rule !== 'ガチアサリ' ? `（${f.run.side === 'own' ? '' : '相手の'}のこり ${100 - f.run.from} → ${100 - f.run.to}）` : '';
    what.push(`ここから${f.run.side === 'own' ? '自チーム' : '相手'}のカウントが ${f.run.delta} 進みました${left}。`);
  }
  if (s.swings.includes('S3')) what.push(`カウントの先行が${s.dir === 'good' ? 'こちらに' : '相手に'}入れ替わりました。`);
  if (!what.length) what.push(s.dir === 'good' ? '流れがこちらに傾きました。' : '流れが相手に傾きました。');
  lines.push(what.join(''));
  lines.push(roleLine(s));
  lines.push(s.assess ? s.assess.opinion : '');
  lines.push(s.assess ? `次は: ${s.assess.next}` : '');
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
export function pickMatches(records, { limit = 20, top = 5, filter = null, optOf = null } = {}) {
  const ms = r => { const t = Date.parse(r.created || ''); return Number.isFinite(t) ? t : 0; };
  const list = (Array.isArray(records) ? records : []).filter(r => r && r.owner !== 'other' && (!filter || filter(r))).sort((a, b) => ms(b) - ms(a)).slice(0, limit);
  const rows = [];
  for (const r of list) {
    let tp; try { tp = turningPoints(r, optOf ? optOf(r) : {}); } catch { continue; }
    const pick = pickVideoScenes(tp);
    if (pick.length < 2) continue;
    rows.push({ id: r.id, created: r.created, rule: r.rule, stage: r.stage, result: r.result, fix: r.fix, teach_score: tp.teach_score, scenes: pick.map(s => s.text[0]) });
  }
  return rows.sort((a, b) => b.teach_score - a.teach_score).slice(0, top);
}
