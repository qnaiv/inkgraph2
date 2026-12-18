// D142: sendou.ink の Scanner（別プログラム）が録画から読んだ試合（ScannerMatch）を、InkGraph の record と同じ形の「読み」に直す。
// 純粋なモジュール（import を足さないこと）。MCP サーバーとコマンドの両方から読み込む。Scanner のコードは含まない（対応表と変換だけ）。
// 時刻はすべて「バトル開始からの秒」。Scanner の t は録画の先頭からの秒なので、バトル開始の位置を引く。
// 表の名前は sendou.ink の日本語表記（locales/ja）。InkGraph の docs/knowledge と同じ表記であることを scanner_reading_check.mjs で確かめる。

export const READING_VERSION = 1;

/** Scanner のステージ id（0〜24）→ ステージ名 */
export const STAGE = ['ユノハナ大渓谷', 'ゴンズイ地区', 'ヤガラ市場', 'マテガイ放水路', 'ナメロウ金属', 'マサバ海峡大橋', 'キンメダイ美術館', 'マヒマヒリゾート＆スパ', '海女美術大学', 'チョウザメ造船', 'ザトウマーケット', 'スメーシーワールド', 'ヒラメが丘団地', 'クサヤ温泉', 'マンタマリア号', 'ナンプラー遺跡', 'コンブトラック', 'タラポートショッピングパーク', 'タカアシ経済特区', 'オヒョウ海運', 'ネギトロ炭鉱', 'バイガイ亭', 'カジキ空港', 'リュウグウターミナル', 'デカライン高架下'];
/** Scanner のルール → InkGraph のルール名 */
export const MODE = { SZ: 'ガチエリア', TC: 'ガチヤグラ', RM: 'ガチホコバトル', CB: 'ガチアサリ', TW: 'ナワバリバトル' };
/** Scanner のロビー → InkGraph の match_type。SERIES＝バンカラマッチ（チャレンジ）、CHALLENGE＝イベントマッチ（sendou の localized-entries で確認） */
export const LOBBY = { X: 'x', SERIES: 'bankara_challenge', OPEN: 'bankara_open', REGULAR: 'regular', PRIVATE: 'private', CHALLENGE: 'other', SPLATFEST_OPEN: 'fest_open', SPLATFEST_PRO: 'fest_challenge', TRICOLOR: 'fest_tricolor' };
/** 持っているチームを数えるルール（holder を出す） */
const HOLDER_MODES = ['SZ', 'TC', 'RM'];
/** ルールの試合時間（秒）。ナワバリは 3 分、ガチは 5 分 */
const DURATION = { TW: 180, SZ: 300, TC: 300, RM: 300, CB: 300 };

const MAIN_WEAPON = { 0: "ボールドマーカー", 1: "ボールドマーカーネオ", 10: "わかばシューター", 11: "もみじシューター", 20: "シャープマーカー", 21: "シャープマーカーネオ", 22: "シャープマーカーGECK", 30: "プロモデラーMG", 31: "プロモデラーRG", 32: "プロモデラー彩", 40: "スプラシューター", 41: "スプラシューターコラボ", 42: "スプラシューター煌", 45: "ヒーローシューター レプリカ", 46: "オクタシューター レプリカ", 47: "オーダーシューター レプリカ", 48: "PETシューター レプリカ", 50: ".52ガロン", 51: ".52ガロンデコ", 60: "N-ZAP85", 61: "N-ZAP89", 70: "プライムシューター", 71: "プライムシューターコラボ", 72: "プライムシューターFRZN", 80: ".96ガロン", 81: ".96ガロンデコ", 82: ".96ガロン爪", 90: "ジェットスイーパー", 91: "ジェットスイーパーカスタム", 92: "ジェットスイーパーCOBR", 100: "スペースシューター", 101: "スペースシューターコラボ", 200: "ノヴァブラスター", 201: "ノヴァブラスターネオ", 205: "オーダーブラスター レプリカ", 210: "ホットブラスター", 211: "ホットブラスターカスタム", 212: "ホットブラスター艶", 220: "ロングブラスター", 221: "ロングブラスターカスタム", 230: "クラッシュブラスター", 231: "クラッシュブラスターネオ", 240: "ラピッドブラスター", 241: "ラピッドブラスターデコ", 250: "Rブラスターエリート", 251: "Rブラスターエリートデコ", 252: "Rブラスターエリート WNTR", 260: "S-BLAST92", 261: "S-BLAST91", 300: "L3リールガン", 301: "L3リールガンD", 302: "L3リールガン箔", 310: "H3リールガン", 311: "H3リールガンD", 312: "H3リールガンSNAK", 400: "ボトルガイザー", 401: "ボトルガイザーフォイル", 1000: "カーボンローラー", 1001: "カーボンローラーデコ", 1002: "カーボンローラーANGL", 1010: "スプラローラー", 1011: "スプラローラーコラボ", 1015: "オーダーローラー レプリカ", 1020: "ダイナモローラー", 1021: "ダイナモローラーテスラ", 1022: "ダイナモローラー冥", 1030: "ヴァリアブルローラー", 1031: "ヴァリアブルローラーフォイル", 1040: "ワイドローラー", 1041: "ワイドローラーコラボ", 1042: "ワイドローラー惑", 1100: "パブロ", 1101: "パブロ・ヒュー", 1110: "ホクサイ", 1111: "ホクサイ・ヒュー", 1112: "ホクサイ彗", 1115: "オーダーブラシ レプリカ", 1120: "フィンセント", 1121: "フィンセント・ヒュー", 1122: "フィンセントBRNZ", 2000: "スクイックリンα", 2001: "スクイックリンβ", 2010: "スプラチャージャー", 2011: "スプラチャージャーコラボ", 2012: "スプラチャージャーFRST", 2015: "オーダーチャージャー レプリカ", 2020: "スプラスコープ", 2021: "スプラスコープコラボ", 2022: "スプラスコープFRST", 2030: "リッター4K", 2031: "リッター4Kカスタム", 2040: "4Kスコープ", 2041: "4Kスコープカスタム", 2050: "14式竹筒銃・甲", 2051: "14式竹筒銃・乙", 2060: "ソイチューバー", 2061: "ソイチューバーカスタム", 2070: "R-PEN/5H", 2071: "R-PEN/5B", 3000: "バケットスロッシャー", 3001: "バケットスロッシャーデコ", 3005: "オーダースロッシャー レプリカ", 3010: "ヒッセン", 3011: "ヒッセン・ヒュー", 3012: "ヒッセンASH", 3020: "スクリュースロッシャー", 3021: "スクリュースロッシャーネオ", 3030: "オーバーフロッシャー", 3031: "オーバーフロッシャーデコ", 3040: "エクスプロッシャー", 3041: "エクスプロッシャーカスタム", 3050: "モップリン", 3051: "モップリンD", 3052: "モップリン角", 4000: "スプラスピナー", 4001: "スプラスピナーコラボ", 4002: "スプラスピナーPYTN", 4010: "バレルスピナー", 4011: "バレルスピナーデコ", 4015: "オーダースピナー レプリカ", 4020: "ハイドラント", 4021: "ハイドラントカスタム", 4022: "ハイドラント圧", 4030: "クーゲルシュライバー", 4031: "クーゲルシュライバー・ヒュー", 4040: "ノーチラス47", 4041: "ノーチラス79", 4050: "イグザミナー", 4051: "イグザミナー・ヒュー", 5000: "スパッタリー", 5001: "スパッタリー・ヒュー", 5002: "スパッタリーOWL", 5010: "スプラマニューバー", 5011: "スプラマニューバーコラボ", 5012: "スプラマニューバー耀", 5015: "オーダーマニューバー レプリカ", 5020: "ケルビン525", 5021: "ケルビン525デコ", 5030: "デュアルスイーパー", 5031: "デュアルスイーパーカスタム", 5032: "デュアルスイーパー蹄", 5040: "クアッドホッパーブラック", 5041: "クアッドホッパーホワイト", 5050: "ガエンFF", 5051: "ガエンFFカスタム", 6000: "パラシェルター", 6001: "パラシェルターソレーラ", 6005: "オーダーシェルター レプリカ", 6010: "キャンピングシェルター", 6011: "キャンピングシェルターソレーラ", 6012: "キャンピングシェルターCREM", 6020: "スパイガジェット", 6021: "スパイガジェットソレーラ", 6022: "スパイガジェット繚", 6030: "24式張替傘・甲", 6031: "24式張替傘・乙", 7010: "トライストリンガー", 7011: "トライストリンガーコラボ", 7012: "トライストリンガー燈", 7015: "オーダーストリンガー レプリカ", 7020: "LACT-450", 7021: "LACT-450デコ", 7022: "LACT-450MILK", 7030: "フルイドV", 7031: "フルイドVカスタム", 8000: "ジムワイパー", 8001: "ジムワイパー・ヒュー", 8002: "ジムワイパー封", 8005: "オーダーワイパー レプリカ", 8010: "ドライブワイパー", 8011: "ドライブワイパーデコ", 8012: "ドライブワイパーRUST", 8020: "デンタルワイパーミント", 8021: "デンタルワイパースミ" };
const REPLICA_IDS = [46, 47, 48, 205, 1015, 1115, 2015, 3005, 4015, 5015, 6005, 7015, 8005];
const SUB_WEAPON = { 0: "スプラッシュボム", 1: "キューバンボム", 2: "クイックボム", 3: "スプリンクラー", 4: "スプラッシュシールド", 5: "タンサンボム", 6: "カーリングボム", 7: "ロボットボム", 8: "ジャンプビーコン", 9: "ポイントセンサー", 10: "トラップ", 11: "ポイズンミスト", 12: "ラインマーカー", 13: "トーピード" };
const SPECIAL_WEAPON = { 1: "ウルトラショット", 2: "グレートバリア", 3: "ショクワンダー", 4: "マルチミサイル", 5: "アメフラシ", 6: "ナイスダマ", 7: "ホップソナー", 8: "キューインキ", 9: "メガホンレーザー5.1ch", 10: "ジェットパック", 11: "ウルトラハンコ", 12: "カニタンク", 13: "サメライド", 14: "トリプルトルネード", 15: "エナジースタンド", 16: "デコイチラシ", 17: "テイオウイカ", 18: "ウルトラチャクチ", 19: "スミナガシート" };

export const weaponName = id => (Number.isInteger(id) && MAIN_WEAPON[id]) || null;
export const subName = id => (Number.isInteger(id) && SUB_WEAPON[id]) || null;
export const specialName = id => (Number.isInteger(id) && SPECIAL_WEAPON[id]) || null;
export const isReplica = id => REPLICA_IDS.includes(id);
export const TABLES = { MAIN_WEAPON, SUB_WEAPON, SPECIAL_WEAPON, REPLICA_IDS };

const r1 = v => Math.round(v * 10) / 10;
const GAP = 15;          // playerStatus はおよそ 1 秒に 1 つ。15 秒より空いたら、その間は分からない（Scanner の決まり）
const TAG_EDGE_SEC = 30, TAG_REDEATH_SEC = 15, TAG_TRADE_SEC = 2; // analysis.js と同じ値
const DEATH_TAG_ORDER = ['sp_lost', 'early', 'late', 'redeath', 'trade', 'down', 'up', 'osae', 'dakai'];

/** 試合時計（のこり時間）から、録画の中でバトルが始まった秒を求める（中央値）。読めなければ null */
export function clockStart(sm) {
  const dur = DURATION[sm && sm.mode]; if (!dur) return null;
  const xs = [];
  for (const s of [...((sm.objective && sm.objective.samples) || []), ...((sm.playerStatus && sm.playerStatus.samples) || [])])
    if (Number.isFinite(s.time) && s.time > 0 && s.time < dur && Number.isFinite(s.t)) xs.push(s.t - (dur - s.time));
  if (!xs.length) return null;
  xs.sort((a, b) => a - b); return r1(xs[Math.floor(xs.length / 2)]);
}

/** 録画から読めた試合（BuiltMatch の配列）から、InkGraph の試合（録画の中のバトルの区間）にいちばん重なるものを選ぶ */
export function pickMatch(built, { battle_start_pos = null, battle_sec = null } = {}) {
  const list = (Array.isArray(built) ? built : []).filter(b => b && b.match);
  if (!list.length) return null;
  if (!Number.isFinite(battle_start_pos)) return list.length === 1 ? list[0] : list.reduce((a, b) => (b.match.endsAt - b.match.startsAt > a.match.endsAt - a.match.startsAt ? b : a));
  const a0 = battle_start_pos, a1 = battle_start_pos + (Number.isFinite(battle_sec) ? battle_sec : 180);
  const ov = b => Math.max(0, Math.min(a1, b.match.endsAt) - Math.max(a0, b.match.startsAt));
  const best = list.reduce((a, b) => (ov(b) > ov(a) ? b : a));
  return ov(best) > 0 ? best : null;
}

function nearest(samples, t, within = 2) {
  let best = null, bd = Infinity;
  for (const s of samples) { const d = Math.abs(s.t - t); if (d < bd) { bd = d; best = s; } }
  return best && bd <= within ? best : null;
}
/** 1 人分の真偽の推移を [開始, 終了, 終わり方] の区間にする。15 秒より空いたところで切る（終わり方 'gap'） */
function runsOf(samples, get) {
  const out = []; let cur = null, prev = null;
  for (const s of samples) {
    const v = get(s);
    if (cur !== null && prev && s.t - prev.t > GAP) { out.push([cur, prev.t, 'gap']); cur = null; }
    if (v === true && cur === null) cur = s.t;
    else if (v === false && cur !== null) { out.push([cur, s.t, s.t - prev.t <= 3 ? 'off' : 'gap']); cur = null; }
    prev = s;
  }
  if (cur !== null && prev) out.push([cur, prev.t, 'end']);
  return out;
}

/**
 * ScannerMatch（BuiltMatch.match）→ record と同じ形の読み。
 * opts: battle_start_pos（InkGraph が録画の中で見たバトル開始の秒）, battle_sec（バトルの長さ）, deathEvents（Scanner の Death イベント [{t, weaponId, weaponType, name}]、録画の先頭からの秒）
 * 返り値の時刻はすべてバトル開始からの秒。読めなかった項目は null。
 */
export function readingOf(sm, opts = {}) {
  if (!sm) return null;
  const cs = clockStart(sm);
  const b0 = Number.isFinite(cs) ? cs : (Number.isFinite(opts.battle_start_pos) ? opts.battle_start_pos : sm.startsAt);
  const rel = t => r1(t - b0);
  const dur = DURATION[sm.mode] || null;
  const battle_sec = Number.isFinite(opts.battle_sec) ? opts.battle_sec : null;
  const endRel = battle_sec ?? (dur ? dur : r1(sm.endsAt - b0));
  const pov = sm.pov && Number.isInteger(sm.pov.team) ? sm.pov : null;
  const own = pov ? pov.team : 0;           // 結果画面が無い試合は Scanner の決まりで teams[0] が自チーム側
  const foe = 1 - own;
  const teams = Array.isArray(sm.teams) ? sm.teams : [];
  const me = pov && teams[own] && teams[own].players ? teams[own].players[pov.index] || null : null;

  // ---- 試合の基本 ----
  const rule = MODE[sm.mode] || null, stage = Number.isInteger(sm.stage) ? STAGE[sm.stage] || null : null, match_type = LOBBY[sm.lobby] || null;
  const result = pov && Number.isInteger(sm.winner) ? (sm.winner === own ? 'WIN' : 'LOSE') : null;

  // ---- 生存・スペシャル（イカランプ） ----
  const st = ((sm.playerStatus && sm.playerStatus.samples) || []).filter(s => Array.isArray(s.dead) && Array.isArray(s.special)).sort((a, b) => a.t - b.t);
  const flag = (s, k, team, row) => (s[k] && s[k][team] ? s[k][team][row] : undefined);
  const rowsOf = team => Math.max(0, ...st.map(s => (s.dead[team] || []).length));
  const deadRuns = (team, row) => runsOf(st, s => flag(s, 'dead', team, row));
  const aliveAt = t => { const s = nearest(st, t); if (!s) return null; const cnt = team => (s.dead[team] || []).filter(d => d === false).length; return [cnt(own), cnt(foe)]; };

  // 自分のデス: 自分の行がやられた状態になった時刻。行が分からない（結果画面が無い）ときは Death イベント（復活までの画面）の時刻
  const dEv = (Array.isArray(opts.deathEvents) ? opts.deathEvents : []).filter(e => Number.isFinite(e.t) && e.t >= Math.max(sm.startsAt, b0) - 5 && e.t <= Math.min(sm.endsAt, b0 + endRel) + 10).sort((a, b) => a.t - b.t); // この試合の区間の中だけ
  let deathTimes, deaths_source;
  if (pov && st.length) { deathTimes = deadRuns(own, pov.index).map(r => r[0]); deaths_source = 'lamp'; }
  else { deathTimes = dEv.map(e => e.t); deaths_source = dEv.length ? 'death_screen' : null; }
  const killedBy = t => { const e = dEv.find(x => x.t >= t - 2 && x.t <= t + 10); return e ? { weapon: e.weaponType === 'MAIN' ? weaponName(e.weaponId) : e.weaponType === 'SUB' ? subName(e.weaponId) : specialName(e.weaponId), weapon_type: e.weaponType || null, weapon_id: Number.isInteger(e.weaponId) ? e.weaponId : null, name: e.name || null } : null; };

  // 自分のキル（キルログに出た自分の「たおした!」）
  const killsAbs = ((sm.kills) || []).map(k => k.t).sort((a, b) => a - b);

  // 倒した相手の名前（キルログの表示）。kills と同じ順・同じ時刻
  const kill_log = ((sm.kills) || []).slice().sort((a, b) => a.t - b.t).map(k => [rel(k.t), k.name || null]);

  // スペシャル: 自分のランプが光っていた区間。終わりにやられていたら lost_on_death、試合の終わりまで光っていたら unused_at_end、それ以外は activated
  const spRuns = pov && st.length ? runsOf(st, s => flag(s, 'special', own, pov.index)) : [];
  const special_intervals = spRuns.map(([a, b, how]) => {
    let outcome;
    if (deathTimes.some(d => d >= b - 2 && d <= b + 1.5)) outcome = 'lost_on_death';
    else if (how === 'end' || b - b0 >= endRel - 2) outcome = 'unused_at_end';
    else if (how === 'gap') outcome = 'unknown';
    else outcome = 'activated';
    return { ready: rel(a), end: rel(b), outcome, activated_at: outcome === 'activated' ? rel(b) : null };
  });
  const special = { ready: special_intervals.length, lost: special_intervals.filter(i => i.outcome === 'lost_on_death').length, activated: special_intervals.filter(i => i.outcome === 'activated').length, unknown: special_intervals.filter(i => i.outcome === 'unknown').length };

  // ---- カウントと持っているチーム ----
  const ob = ((sm.objective && sm.objective.samples) || []).slice().sort((a, b) => a.t - b.t);
  const prog = (s, team) => (s.score && Number.isFinite(s.score[team]) ? 100 - s.score[team] : null);
  // 片方のカウントが読めなかった読みは、直前の値（まだ一度も読めていなければ 0＝進んでいない）でつなぎ、4 列目に 1 を付ける（D123 の推定と同じ書き方）
  let lastOwn = null, lastFoe = null;
  const series = ob.map(s => {
    const o = prog(s, own), e = prog(s, foe), est = (o === null || e === null) && (o !== null || e !== null);
    if (o !== null) lastOwn = o; if (e !== null) lastFoe = e;
    return { t: s.t, own: o ?? (e !== null ? lastOwn ?? 0 : null), enemy: e ?? (o !== null ? lastFoe ?? 0 : null), est, owner: s.control === own ? 'own' : s.control === foe ? 'enemy' : s.control === null ? 'none' : null };
  });
  const step = Math.max(1, Math.ceil(series.length / 300));
  const count_series = [];
  for (let i = 0; i < series.length; i += step) { const s = series[i]; if (s.own === null || s.enemy === null) continue; count_series.push(s.est ? [rel(s.t), s.own, s.enemy, 1] : [rel(s.t), s.own, s.enemy]); }
  let holder = null;
  if (HOLDER_MODES.includes(sm.mode) && series.length) {
    holder = [];
    for (let i = 0; i < series.length; i++) {
      const s = series[i], n = series[i + 1]; if (!s.owner) continue;
      const end = n && n.t - s.t <= GAP ? n.t : s.t + 1; // 次の読みまで同じ。15 秒より空いたら、そこは分からない
      const last = holder[holder.length - 1];
      if (last && last[2] === s.owner && Math.abs(last[1] - rel(s.t)) < 0.05) last[1] = rel(end); else holder.push([rel(s.t), rel(end), s.owner]);
    }
  }
  const phaseAt = t => { const s = nearest(series, t, GAP); if (!s || s.own === null || s.enemy === null) return null; const diff = s.own - s.enemy; return s.owner === 'enemy' || diff < 0 ? '打開' : (diff > 0 || s.owner === 'own' ? '抑え' : '互角'); };

  // ---- デスの状況とタグ（analysis.js の tagDeaths と同じ決まり） ----
  const killsRel = killsAbs.map(rel);
  let prev = null;
  const death_ctx = deathTimes.map(t => {
    const a = aliveAt(t - 0.5), man = a ? (a[0] > a[1] ? 'up' : a[0] < a[1] ? 'down' : 'even') : null, phase = rule === 'ナワバリバトル' ? null : phaseAt(t - 0.5), r = rel(t);
    const tags = new Set();
    if (special_intervals.some(i => i.outcome === 'lost_on_death' && r >= i.ready && r <= i.end + 2)) tags.add('sp_lost');
    if (r <= TAG_EDGE_SEC) tags.add('early');
    if (endRel - r <= TAG_EDGE_SEC) tags.add('late');
    if (prev !== null && r - prev <= TAG_REDEATH_SEC) tags.add('redeath');
    if (killsRel.some(k => Math.abs(k - r) <= TAG_TRADE_SEC)) tags.add('trade');
    if (man === 'down') tags.add('down'); else if (man === 'up') tags.add('up');
    if (phase === '抑え') tags.add('osae'); else if (phase === '打開') tags.add('dakai');
    prev = r;
    return { t: r, alive: a ? `${a[0]}v${a[1]}` : null, man, phase, tags: DEATH_TAG_ORDER.filter(k => tags.has(k)), killed_by: killedBy(t) };
  });

  // ---- 味方・相手がやられた時刻（ランプ）。位置は結果画面の並び（0 から）。名前も付ける ----
  const nameOf = (team, row) => (teams[team] && teams[team].players && teams[team].players[row] ? teams[team].players[row].name || null : null);
  let lamp_deaths = null;
  if (st.length) {
    const pick = (team, skip) => { const out = []; for (let row = 0; row < rowsOf(team); row++) { if (row === skip) continue; for (const [a] of deadRuns(team, row)) out.push([rel(a), row, nameOf(team, row)]); } return out.sort((x, y) => x[0] - y[0]); };
    lamp_deaths = { ally: pick(own, pov ? pov.index : -1), enemy: pick(foe, -1) };
  }

  // D147: 生きている人数の変わり目 [秒, 自チーム, 相手]（移動の記録と合わせて、人数有利・不利のときにどこにいたかを見る）
  const alive_series = [];
  for (const s of st) { const a = aliveAt(s.t); if (!a) continue; const last = alive_series[alive_series.length - 1]; if (!last || last[1] !== a[0] || last[2] !== a[1]) alive_series.push([rel(s.t), a[0], a[1]]); }

  // 8 人それぞれの、スペシャルが溜まっていた区間 [開始秒, 終了秒]
  const lamp_specials = st.length ? Object.fromEntries([['ally', own], ['enemy', foe]].map(([k, team]) => [k, Array.from({ length: rowsOf(team) }, (_, row) => ({ row, name: nameOf(team, row), intervals: runsOf(st, s => flag(s, 'special', team, row)).map(([a, b]) => [rel(a), rel(b)]) }))])) : null;

  // ペナルティ [秒, 自チーム, 相手]（どちらかが読めた時刻だけ。読めない側は null）
  const pen = (s, team) => (s.penalty && Number.isFinite(s.penalty[team]) ? s.penalty[team] : null);
  const penalty_series = ob.filter(s => pen(s, own) !== null || pen(s, foe) !== null).map(s => [rel(s.t), pen(s, own), pen(s, foe)]);
  // 結果画面の最終カウント（進んだ量）
  const final_score = pov && Array.isArray(sm.matchScores) && sm.matchScores.length === 2 ? { own: sm.matchScores[own] ?? null, enemy: sm.matchScores[foe] ?? null } : null;

  // ---- 結果画面の 8 人 ----
  const players = teams.map((tm, i) => (tm.players || []).map((p, row) => ({ team: i === own ? 'own' : 'enemy', row, me: !!(pov && i === own && row === pov.index), name: p.name || null, weapon: weaponName(p.weaponId), weapon_id: Number.isInteger(p.weaponId) ? p.weaponId : null, abilities: p.abilities || null, paint: p.paint ?? null, ka: p.ka ?? null, d: p.d ?? null, s: p.s ?? null }))).flat();

  const deaths = deathTimes.map(rel);
  const bsp = Number.isFinite(opts.battle_start_pos) ? opts.battle_start_pos : null;
  return {
    reading: 'scanner',
    rule, stage, match_type, result,
    ka: me && Number.isFinite(me.ka) ? me.ka : null, deaths_result: me && Number.isFinite(me.d) ? me.d : null, specials_result: me && Number.isFinite(me.s) ? me.s : null,
    weapon: me ? weaponName(me.weaponId) : null,
    deaths, death_ctx, kills: killsRel,
    // 発動の回数は結果画面の数（あれば）を使う。ランプで「光ったまま、やられた」に見えた区間の中には、使ってからやられたものも混じる（ランプだけでは分けきれない。未確認）
    special: { ready: special.ready, lost: special.lost, activated: me && Number.isFinite(me.s) ? me.s : special.activated, activated_lamp: special.activated, activated_from: me && Number.isFinite(me.s) ? 'scoreboard' : 'lamp' },
    special_intervals,
    first_death: deaths.length ? deaths[0] : null,
    count_series, holder, lamp_deaths, players,
    kill_log, lamp_specials, penalty_series, final_score, alive_series: st.length ? alive_series : null,
    diag: {
      source: 'scanner', reading_version: READING_VERSION,
      pov_known: !!pov, deaths_source, unknown_special_ends: special.unknown,
      // 結果画面の数とランプの数。食い違うときは、ランプの読み（時刻）のどこかが怪しい
      deaths_check: me && Number.isFinite(me.d) && deaths_source === 'lamp' ? { scoreboard: me.d, lamp: deathTimes.length } : null,
      specials_check: me && Number.isFinite(me.s) && spRuns.length ? { scoreboard: me.s, lamp_activated: special.activated, lamp_lost: special.lost, lamp_unused_at_end: special_intervals.filter(i => i.outcome === 'unused_at_end').length } : null,
      battle_start_in_video: r1(b0), battle_start_from: Number.isFinite(cs) ? 'clock' : (bsp !== null ? 'inkgraph' : 'scanner_match'),
      inkgraph_battle_start_diff: bsp !== null ? r1(b0 - bsp) : null,
      scanner_match: { startsAt: sm.startsAt, endsAt: sm.endsAt, lobby: sm.lobby ?? null, mode: sm.mode ?? null, stage: sm.stage ?? null, cast: !!sm.cast },
      status_samples: st.length, objective_samples: ob.length
    }
  };
}

/** InkGraph の record と Scanner の読みの食い違い（数と主な項目だけ）。MCP で並べて見せる */
export function compareWithRecord(rec, rd) {
  if (!rec || !rd) return null;
  const pick = k => ({ inkgraph: rec[k] ?? null, scanner: rd[k] ?? null });
  const out = {};
  for (const k of ['rule', 'stage', 'match_type', 'result', 'ka', 'deaths_result']) { const p = pick(k); if (p.inkgraph !== p.scanner) out[k] = p; }
  const n = (a) => (Array.isArray(a) ? a.length : null);
  if (n(rec.deaths) !== n(rd.deaths)) out.deaths_count = { inkgraph: n(rec.deaths), scanner: n(rd.deaths) };
  if (n(rec.kills) !== n(rd.kills)) out.kills_count = { inkgraph: n(rec.kills), scanner: n(rd.kills) };
  const sa = rec.special && rec.special.activated, sb = rd.special && rd.special.activated;
  if ((sa ?? null) !== (sb ?? null)) out.special_activated = { inkgraph: sa ?? null, scanner: sb ?? null };
  return out;
}

// ---- D146: InkGraph の検知と Scanner の読みの突き合わせ ----
// 結果画面の回数を答えにして、両方の出来事を時刻で突き合わせ、回数に合うほうを採る。時刻はバトル開始（試合時計）からの秒にそろえる。
const SAME_SEC = 4;          // これより近いデス・キルは同じ出来事
const SPECIAL_PAD_SEC = 5;   // スペシャルの区間がこれだけ離れていても同じとみなす

/** 2 つの並びを、近い順に 1 対 1 で組にする。score が null の組は作らない */
function pairUp(a, b, score) {
  const cands = [];
  a.forEach((x, i) => b.forEach((y, j) => { const s = score(x, y); if (s !== null) cands.push([s, i, j]); }));
  cands.sort((p, q) => p[0] - q[0]);
  const ua = new Set(), ub = new Set(), pairs = [];
  for (const [, i, j] of cands) if (!ua.has(i) && !ub.has(j)) { ua.add(i); ub.add(j); pairs.push([a[i], b[j]]); }
  return { pairs, onlyA: a.filter((_, i) => !ua.has(i)), onlyB: b.filter((_, j) => !ub.has(j)) };
}

/** 時刻の並び（InkGraph・Scanner）と答えの回数 n（無ければ null）から、採る出来事を決める。atMost は n が上限（キルは K+A まで） */
function mergeTimes(ink, sc, n, atMost = false) {
  const { pairs, onlyA, onlyB } = pairUp(ink, sc, (x, y) => (Math.abs(x - y) <= SAME_SEC ? Math.abs(x - y) : null));
  const both = pairs.map(([x, y]) => ({ t: y, ink: x, from: 'both' }));
  const a = onlyA.map(t => ({ t, ink: t, from: 'inkgraph' })), b = onlyB.map(t => ({ t, from: 'scanner' }));
  let extra = a.concat(b), unsure = false;
  const need = n === null ? extra.length : Math.max(0, n - both.length);
  if (extra.length > need) {
    if (need === 0) extra = [];
    else if (ink.length === n) extra = a;
    else if (sc.length === n) extra = b;
    else { extra = b.concat(a).slice(0, need); unsure = true; } // どちらの回数も合わない。どれが正しいかは決められない
  }
  const events = both.concat(extra).sort((x, y) => x.t - y.t);
  return { events, summary: { answer: n, inkgraph: ink.length, scanner: sc.length, merged: events.length, missing: n === null || atMost ? 0 : Math.max(0, n - events.length), over: n === null ? 0 : Math.max(0, events.length - n), unsure } };
}

/** スペシャルの区間。答え n は結果画面の発動回数。どちらかが「発動」と言う区間を、回数が足りないぶんだけ発動にする */
function mergeSpecials(ink, sc, n) {
  const { pairs, onlyA, onlyB } = pairUp(ink, sc, (x, y) => (x.ready - SPECIAL_PAD_SEC <= y.end && y.ready - SPECIAL_PAD_SEC <= x.end ? Math.abs(x.end - y.end) : null));
  const act = i => i.outcome === 'activated';
  const item = (i, from, outcome) => ({ ready: i.ready, end: i.end, outcome, activated_at: outcome === 'activated' ? i.end : null, from });
  const out = [], disputed = [];
  for (const [x, y] of pairs) {
    if (act(x) === act(y)) out.push(item(y, 'both', y.outcome));
    else disputed.push([x, y]);
  }
  let count = out.filter(act).length;
  for (const [x, y] of disputed) {
    const yes = act(x) ? x : y, no = act(x) ? y : x;
    if (n === null || count < n) { out.push(item(yes, act(x) ? 'inkgraph' : 'scanner', 'activated')); count++; }
    else out.push(item(no, act(x) ? 'scanner' : 'inkgraph', no.outcome));
  }
  const singles = onlyA.map(i => [i, 'inkgraph']).concat(onlyB.map(i => [i, 'scanner']));
  const inkFits = ink.filter(act).length === n;
  singles.sort((p, q) => (inkFits ? (p[1] === 'inkgraph' ? 0 : 1) - (q[1] === 'inkgraph' ? 0 : 1) : (p[1] === 'scanner' ? 0 : 1) - (q[1] === 'scanner' ? 0 : 1)));
  for (const [i, from] of singles) {
    if (!act(i)) out.push(item(i, from, i.outcome));
    else if (n === null || count < n) { out.push(item(i, from, 'activated')); count++; } // 回数が足りていれば、片方だけの「発動」は誤検知とみなして入れない
  }
  out.sort((a, b) => a.ready - b.ready);
  return { intervals: out, summary: { answer: n, inkgraph: ink.filter(act).length, scanner: sc.filter(act).length, merged: count, missing: n === null ? 0 : Math.max(0, n - count), over: n === null ? 0 : Math.max(0, count - n), unsure: false } };
}

/** record（InkGraph の検知）と Scanner の読みから、組み立てたタイムラインを返す。元のデータは変えない */
export function reconcile(rec, rd) {
  const diff = rd.diag && Number.isFinite(rd.diag.inkgraph_battle_start_diff) ? rd.diag.inkgraph_battle_start_diff : 0;
  const shift = t => r1(t - diff); // InkGraph の秒 → 試合時計の秒
  const list = a => (Array.isArray(a) ? a : []);
  const human = rec.fix === 'done'; // 人が直し終えた試合は、InkGraph（直した後）をそのまま答えにする
  const answer = (a, b) => (Number.isInteger(a) ? a : Number.isInteger(b) ? b : null);
  const inkDeaths = list(rec.deaths).map(shift), inkKills = list(rec.kills).map(shift);

  const d = mergeTimes(inkDeaths, human ? inkDeaths : list(rd.deaths), human ? null : answer(rec.deaths_result, rd.deaths_result));
  const k = mergeTimes(inkKills, human ? inkKills : list(rd.kills), human ? null : answer(rec.ka, rd.ka), true);
  const inkSp = list(rec.special_marks).map(i => ({ ready: shift(i.ready), end: shift(i.end), outcome: i.outcome }));
  const s = mergeSpecials(inkSp, list(rd.special_intervals), answer(rec.specials_result, rd.specials_result));

  const lost = s.intervals.filter(i => i.outcome === 'lost_on_death');
  const death_ctx = d.events.map(e => {
    const fromSc = list(rd.death_ctx).find(c => c.t === e.t);
    const fromInk = e.ink === undefined ? null : list(rec.death_ctx).find(c => shift(c.t) === e.ink);
    const c = fromSc || fromInk || {};
    const tags = list(c.tags).filter(t => t !== 'sp_lost');
    if (lost.some(i => e.t >= i.ready && e.t <= i.end + 2)) tags.unshift('sp_lost'); // 抱え落ちは、組み立てた区間で付け直す
    return { t: e.t, alive: c.alive ?? null, man: c.man ?? null, phase: c.phase ?? null, tags, killed_by: fromSc ? fromSc.killed_by || null : null, from: e.from };
  });
  const kill_log = k.events.map(e => { const x = list(rd.kill_log).find(l => l[0] === e.t); return [e.t, x ? x[1] : null, e.from]; });
  return {
    deaths: d.events.map(e => e.t), death_ctx, kills: k.events.map(e => e.t), kill_log,
    special_intervals: s.intervals,
    special: { ready: s.intervals.length, lost: lost.length, activated: s.summary.merged },
    summary: { deaths: d.summary, kills: k.summary, specials: s.summary, human_fixed: human }
  };
}

/** record に Scanner の読みを重ねる（読み取りに当たる項目だけを置き換える。id・録画・訂正などはそのまま）。元の値は inkgraph_reading に残す */
export const OVERLAY_KEYS = ['rule', 'stage', 'match_type', 'result', 'ka', 'deaths_result', 'deaths', 'death_ctx', 'kills', 'special', 'first_death', 'count_series', 'holder', 'lamp_deaths'];
export function overlayRecord(rec, side) {
  if (!rec || !side || !side.reading) return rec;
  const rd = side.reading, out = { ...rec }, before = {};
  for (const k of OVERLAY_KEYS) { if (rd[k] === undefined || rd[k] === null) continue; before[k] = rec[k] ?? null; out[k] = rd[k]; }
  out.reading = 'scanner';
  out.players = rd.players || null; out.special_intervals = rd.special_intervals || null; out.weapon = rd.weapon || null; out.specials_result = rd.specials_result ?? null;
  for (const k of ['kill_log', 'lamp_specials', 'penalty_series', 'final_score', 'alive_series']) out[k] = rd[k] ?? null;
  out.diag = { ...(rec.diag || {}), scanner: rd.diag, scanner_scanned_at: side.scanned_at || null, scanner_read_by: side.read_by || 'recording', scanner_commit: side.sendou_commit || null };
  // D146: デス・キル・スペシャルは、両方を突き合わせて組み立てたものにする
  const mg = reconcile(rec, rd);
  Object.assign(out, { deaths: mg.deaths, death_ctx: mg.death_ctx, kills: mg.kills, kill_log: mg.kill_log, special_intervals: mg.special_intervals, special: mg.special, first_death: mg.deaths.length ? mg.deaths[0] : null, reconciliation: mg.summary });
  out.inkgraph_reading = { ...before, differs: compareWithRecord(rec, rd) };
  return out;
}
