#!/usr/bin/env node
// 録画から、試合ごとに「いつ・誰が落ちたか」「人数」「カウント」「自分のデス・キル・スペシャル」を機械的に読んで、時刻つきの記録にする。
// 使い方: node read_video.mjs <録画> [--fps 2] [--from 秒] [--to 秒] [--name 名前] [--out フォルダ]
// できるもの: <作業フォルダ>/reading.json（全部）と summary.md（Claude が読む短い要約）。
//
// InkGraph と同じ「画面のどこに何が出るか」（座標・テンプレート・数字の見本）は使うが、
// 落ちた・倒した・発動したの決め方（区間のまとめ方・しきい値）はこのスクリプトが別に持つ。InkGraph の記録と突き合わせて食い違いを見つけるため。
// カウントの数字だけは InkGraph と同じ読み方なので、数字読みそのものの誤りは突き合わせでは見つからない（reference/reading.md）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { frames, loadCore, workDir, r1, mmss, args as parseArgs } from './lib.mjs';

/** 判定のしきい値（全部このスクリプトの案。変えたら reference/reading.md に書く） */
export const Q = {
  hue_frames: 10,        // 両チームの色を決めるのに使う、HUD が見えているコマの数
  lamp_dead_sat: 55,     // ランプの中央の彩度の中央値がこれ未満なら「灰色」
  lamp_alive_team: 0.08, // ランプに自チーム色の画素がこの割合以上あれば「生きている」
  lamp_min: 1.5,         // ランプが灰色の区間を「落ちた」とみなす最短の秒
  lamp_gap: 2.0,         // これより短い切れ目はつなぐ
  dead_y: 0.5,           // 左下の「やられた」のテンプレートの一致度
  notice_gap: 3.0, notice_min: 0.5,
  kill_th: 0.6,          // 「たおした」の通知の一致度
  gauge_full: 0.2,       // 右上のゲージの白い割合（満タン）
  sp_min: 0.5, sp_gap: 2.0, sp_lost_win: 1.5,
  battle_gap: 25, battle_min: 60, result_max: 240,
  pair_win: 3.0          // 「やられた」とランプの×を同じデスとみなす時間差
};
export const DURATION = { 'ナワバリバトル': 180 }; // ほかのルール（ガチ）は 300 秒＋延長（docs/knowledge/splatoon3-spec.md）
const RULE_OF_READER = { tower: 'ガチヤグラ', area: 'ガチエリア', hoko: 'ガチホコバトル' };

function median(a) { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }

/** 真偽の並び（時刻 t つき）を [始め, 終わり] の区間にする。gap 以内の切れ目はつなぎ、min 秒未満は捨てる */
export function spans(ts, on, { gap = 0, min = 0 } = {}) {
  const out = []; let cur = null;
  for (let i = 0; i < ts.length; i++) { if (!on[i]) continue; const t = ts[i];
    if (cur && t - cur[1] <= gap + 1e-6) cur[1] = t; else { if (cur) out.push(cur); cur = [t, t]; } }
  if (cur) out.push(cur);
  return out.filter(([a, b]) => b - a >= min - 1e-6);
}

/** ランプ 1 つの状態: 'dead'（灰色）・'alive'（チーム色）・null（決めない） */
export function lampState(sat, team) { if (team >= Q.lamp_alive_team) return 'alive'; if (sat < Q.lamp_dead_sat) return 'dead'; return null; }

/** 1 試合ぶんの読み取り（コマごとの生の値）を集める */
class Battle {
  constructor(core, t) { this.core = core; this.start = t; this.lastTp = t; this.rows = []; this.pend = []; this.hist = [new Uint32Array(180), new Uint32Array(180)]; this.hueN = 0; this.th = null; this.layout = [0, 0]; this.counts = { tower: [], area: [], hoko: [] }; this.nextCount = t; this.RS = { celebration: [], personal: [], board: [] }; this.lastRes = null; this.end = null; }
  battleFrame(fr, t, tb) {
    const { A, C } = this.core, tp = tb >= 0; if (tp) { this.lastTp = t; this.layout[tb]++; }
    const sg = C.ownDeadSignal(A, fr), ksc = C.killNoticeSlotScores(A, fr), [gw] = C.gauge(fr);
    const row = { t, ok: tp, map: C.mapOpen(A, fr), y: r1(sg.y * 10) / 10, yd: sg.dead, kn: ksc.filter(s => s > Q.kill_th).length, gw: Math.round(gw * 100) / 100, sat: null, team: null };
    const crops = tp ? C.iconCrops(fr) : null;
    if (!this.th) {
      if (tp) { C.hueHist(crops, 0, this.hist[0]); C.hueHist(crops, 1, this.hist[1]); this.hueN++; }
      this.pend.push([row, crops, tp ? fr : null]);
      if (this.hueN >= Q.hue_frames) this.fixHue();
    } else this.step(row, crops, tp ? fr : null);
    this.rows.push(row);
  }
  fixHue() { this.th = this.hist.map(h => { let bi = 0; for (let i = 1; i < 180; i++) if (h[i] > h[bi]) bi = i; return bi; });
    for (const [row, crops, fr] of this.pend) this.step(row, crops, fr); this.pend = []; }
  step(row, crops, fr) {
    const { C, I, T, AC, HC, A } = this.core; if (!crops) return;
    row.sat = crops.map(c => Math.round(C.iconSat(c)));
    row.team = crops.map((c, i) => { const h = I.hsv(c), hue = this.th[i >> 2]; let n = 0; for (let k = 0; k < h.H.length; k++) if (I.hueDist(h.H[k], hue) < 12 && h.S[k] > 100 && h.V[k] > 90) n++; return Math.round(n / h.H.length * 100) / 100; });
    if (fr && row.t >= this.nextCount - 1e-6) { this.nextCount = row.t + 1; const t = row.t;
      const tw = T.towerRow(A, fr, this.th, t); this.counts.tower.push({ t, own: tw.own, enemy: tw.enemy, mk: tw.marker ? tw.marker.owner : null });
      const ar = AC.areaRow(fr, t); this.counts.area.push({ t, own: ar.own, enemy: ar.enemy });
      const hk = HC.hokoRow(fr, t, this.th); this.counts.hoko.push({ t, own: hk.own, enemy: hk.enemy }); }
  }
  resultFrame(fr, t) {
    const { A, R } = this.core, c = R.classify(A, fr); if (!c) return; this.lastRes = t;
    if (c.kind === 'celebration') { this.RS.celebration.push({ t, value: c.value }); return; }
    const [dx, dy] = c.off, header = R.readHeader(A, fr, dx, dy, undefined, c.panel), e = { t, header };
    if (c.kind === 'board') { e.board = R.readBoard(A, fr, dx, dy); if (R.boardReadable(e.board)) { this.RS.board.push(e); return; } delete e.board; }
    e.personal = R.readPersonal(A, fr, dx, dy); this.RS.personal.push(e);
  }
}

/** 集めた生の値から、試合の記録（バトル開始からの秒）を作る */
export function summarize(b, core) {
  if (!b.th && b.pend.length) b.fixHue();
  const t0 = b.start, rel = t => r1(t - t0), rows = b.rows.filter(r => r.t <= b.end + 1e-6);
  const rs = core ? core.R.finalizeResult(b.RS) : { result: null, mode: null, stage: null, own: null };
  const tricolor = b.layout[1] > b.layout[0];
  const okRows = rows.filter(r => r.ok && r.sat);
  // --- ランプ（L0〜L3＝左＝自チーム、L0 が左端。R0〜R3＝相手） ---
  const slots = [...Array(8)].map((_, i) => (i < 4 ? 'L' : 'R') + (i % 4));
  const lamp = {};
  slots.forEach((k, i) => { const st = okRows.map(r => lampState(r.sat[i], r.team[i]));
    lamp[k] = spans(okRows.map(r => r.t), st.map(s => s === 'dead'), { gap: Q.lamp_gap, min: Q.lamp_min }).map(([a, e]) => [rel(a), rel(e)]); });
  const deadAt = (k, t) => lamp[k].some(([a, e]) => t >= a - 0.25 && t <= e + 0.25);
  // --- 自分のデス: 左下の「やられた」と、自分のランプ（L0）の灰色 ---
  const notice = spans(rows.map(r => r.t), rows.map(r => r.yd), { gap: Q.notice_gap, min: Q.notice_min }).map(([a, e]) => [rel(a), rel(e)]);
  const deaths = notice.map(([a, e]) => ({ t: a, end: e, by: ['やられた'] }));
  for (const [a, e] of lamp.L0) { const d = deaths.find(x => Math.abs(x.t - a) <= Q.pair_win || (a >= x.t && a <= x.end));
    if (d) d.by.push('ランプL0'); else deaths.push({ t: a, end: e, by: ['ランプL0'] }); }
  deaths.sort((x, y) => x.t - y.t);
  for (const d of deaths) d.sure = d.by.length >= 2; // 2 つの印がそろったものだけ「確か」
  // --- 自分のキル: 「〈名前〉をたおした!」の通知の数が増えた瞬間 ---
  const kills = []; let prevK = 0;
  for (const r of rows) { if (r.kn > prevK) for (let j = 0; j < r.kn - prevK; j++) kills.push(rel(r.t)); prevK = r.kn; }
  // --- 自分のスペシャル: 右上のゲージが満タン（生きていて HUD が見えている間）→ 減った ---
  const ownDead = t => deaths.some(d => t - t0 >= d.t - 0.25 && t - t0 <= d.end + 0.25);
  const full = rows.map(r => r.ok && !r.map && r.gw > Q.gauge_full && !ownDead(r.t));
  const lastOk = okRows.length ? rel(okRows[okRows.length - 1].t) : 0;
  const specials = spans(rows.map(r => r.t), full, { gap: Q.sp_gap, min: Q.sp_min }).map(([a, e]) => { const ra = rel(a), re = rel(e);
    const lost = deaths.some(d => d.t >= re - Q.sp_lost_win && d.t <= re + Q.sp_lost_win), unused = re >= lastOk - 1.0;
    return { ready: ra, end: re, outcome: lost ? 'lost_on_death' : unused ? 'unused_at_end' : 'used' }; });
  // --- 人数（HUD が見えているコマごと。トリカラは並びが違うので読まない） ---
  const alive = tricolor ? [] : okRows.filter((_, i) => i % 2 === 0).map(r => { const tt = rel(r.t); let a = 4, e = 4; for (let i = 0; i < 4; i++) { if (deadAt('L' + i, tt)) a--; if (deadAt('R' + i, tt)) e--; } return [tt, a, e]; });
  // --- カウント: ルールは結果画面の見出し→読めた割合の順で決める ---
  const share = k => { const c = b.counts[k]; return c.length ? c.filter(x => x.own != null && x.enemy != null).length / c.length : 0; };
  const shares = { tower: share('tower'), area: share('area'), hoko: share('hoko') };
  let rule = rs.mode || null, ruleFrom = rule ? '結果画面' : null;
  if (!rule) { const best = Object.entries(shares).sort((x, y) => y[1] - x[1])[0]; if (best && best[1] >= 0.3) { rule = RULE_OF_READER[best[0]]; ruleFrom = `カウントが読めた割合（${Math.round(best[1] * 100)}%）`; } }
  const reader = rule === 'ガチヤグラ' ? 'tower' : rule === 'ガチホコバトル' ? 'hoko' : (rule === 'ガチエリア' || rule === 'ガチアサリ') ? 'area' : null;
  const raw = reader ? b.counts[reader].filter(c => c.t <= b.end + 1e-6) : [];
  const count = raw.map(c => [rel(c.t), c.own, c.enemy].concat(reader === 'tower' ? [c.mk ? c.mk[0] : null] : []));
  const stable = stableCount(count);
  const dur = DURATION[rule] || 300, len = rel(b.end);
  return {
    battle: { start_video: r1(t0), end_video: r1(b.end), sec: len, layout: tricolor ? 'tricolor' : 'normal', overtime: rule && rule !== 'ナワバリバトル' && len > dur + 2 ? r1(len - dur) : 0 },
    result: { result: rs.result || null, rule, rule_from: ruleFrom, stage: rs.stage || null, own: rs.own || null, count_read_share: Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, Math.round(v * 100) / 100])) },
    team_hue: b.th, own_deaths: deaths, own_kills: kills, specials, lamps: lamp, alive, count, count_stable: stable,
    hidden: { map: spans(rows.map(r => r.t), rows.map(r => r.map), { gap: 1, min: 0.5 }).map(([a, e]) => [rel(a), rel(e)]), hud: spans(rows.map(r => r.t), rows.map(r => !r.ok), { gap: 1, min: 1 }).map(([a, e]) => [rel(a), rel(e)]) },
    samples: rows.length
  };
}

/** カウントの生の読み → 減る一方の推移（前後 2 回の読みの中央値から 3 以上離れた読みは捨てる）。[t, 自, 相手]（のこり。100 から減る） */
export function stableCount(count) {
  const out = []; const cur = [100, 100];
  for (let i = 0; i < count.length; i++) { for (const k of [1, 2]) { const w = count.slice(Math.max(0, i - 2), i + 3).map(c => c[k]).filter(v => v != null); const v = count[i][k];
      if (v != null && w.length >= 2 && Math.abs(v - median(w)) <= 2 && v < cur[k - 1]) cur[k - 1] = v; }
    out.push([count[i][0], cur[0], cur[1]]); }
  return out;
}

/** 短い要約（Claude が最初に読むもの。数十行） */
export function summaryText(video, list) {
  const L = [`# 録画の読み取り: ${path.basename(video)}`, '', `試合 ${list.length} 件。時刻は「バトル開始からの秒（m:ss）」、残りは 5 分（ナワバリ 3 分）からの見込み。人数は「自チーム（自分を含む）v 相手」。`, ''];
  list.forEach((m, n) => {
    const res = m.result, dur = DURATION[res.rule] || 300;
    L.push(`## 試合 ${n + 1}（録画の ${mmss(m.battle.start_video)}〜${mmss(m.battle.end_video)}）`);
    L.push(`- ルール: ${res.rule || '不明'}${res.rule_from ? `（${res.rule_from}）` : ''} / ステージ: ${res.stage || '不明'} / 勝敗: ${res.result || '不明'} / 結果画面の自分: ${res.own ? `K+A ${res.own.ka}・デス ${res.own.deaths}・スペシャル ${res.own.specials}` : '読めず'}`);
    L.push(`- バトル ${Math.round(m.battle.sec)} 秒${m.battle.overtime ? `（延長 約 ${Math.round(m.battle.overtime)} 秒）` : ''}${m.battle.layout === 'tricolor' ? '・トリカラ（人数は読まない）' : ''}`);
    L.push(`- 自分のデス ${m.own_deaths.length}: ${m.own_deaths.map(d => `${mmss(d.t)}${d.sure ? '' : `（${d.by[0]}だけ）`}`).join(', ') || 'なし'}`);
    L.push(`- 自分のキル（通知）${m.own_kills.length}: ${m.own_kills.map(mmss).join(', ') || 'なし'}`);
    L.push(`- スペシャル: ${m.specials.map(s => `${mmss(s.ready)}溜まる→${mmss(s.end)}${s.outcome === 'used' ? '発動' : s.outcome === 'lost_on_death' ? '溜めたまま落ちた' : '使わず終了'}`).join(', ') || 'なし'}`);
    // 10 秒ごとの流れ
    L.push('', '| 時刻 | 残り | 人数 | のこり（自-相手） | 出来事 |', '|---|---|---|---|---|');
    for (let s = 0; s <= m.battle.sec; s += 10) {
      const near = (arr, f) => { let b = null; for (const x of arr) if (Math.abs(f(x) - s) <= 5 && (!b || Math.abs(f(x) - s) < Math.abs(f(b) - s))) b = x; return b; };
      const al = near(m.alive, x => x[0]), ct = near(m.count_stable, x => x[0]);
      const ev = [...m.own_deaths.filter(d => d.t >= s && d.t < s + 10).map(d => `自分デス${mmss(d.t)}`), ...m.own_kills.filter(k => k >= s && k < s + 10).map(k => `キル${mmss(k)}`),
        ...Object.entries(m.lamps).filter(([k]) => k !== 'L0').flatMap(([k, v]) => v.filter(([a]) => a >= s && a < s + 10).map(([a]) => `${k[0] === 'L' ? '味方' : '相手'}${k}落${mmss(a)}`))];
      L.push(`| ${mmss(s)} | ${s <= dur ? mmss(dur - s) : `延長+${mmss(s - dur)}`} | ${al ? `${al[1]}v${al[2]}` : '-'} | ${ct && m.count.length ? `${ct[1]}-${ct[2]}` : '-'} | ${ev.join(' ')} |`);
    }
    L.push('');
  });
  L.push('この表は機械の読み取り。言い切る前にコマで確かめる（frames.mjs）。InkGraph の記録があれば compare.mjs で突き合わせる。');
  return L.join('\n');
}

/** 録画全体を読んで、試合の一覧を返す */
export async function readVideo(file, { fps = 2, from = 0, to = null, core = null, onProgress = null } = {}) {
  core = core || await loadCore(); const { A, C } = core;
  const out = []; let b = null, state = 'idle', n = 0;
  const close = () => { if (b && b.end != null && b.end - b.start >= Q.battle_min) out.push(summarize(b, core)); b = null; state = 'idle'; };
  for await (const { t, fr } of frames(file, { fps, from, to })) {
    n++; if (onProgress && n % (fps * 60) === 0) onProgress(t);
    const tb = C.timerBox(A, fr), tp = tb >= 0;
    if (state !== 'battle' && tp) { if (state === 'result') close(); b = new Battle(core, t); state = 'battle'; }
    if (state === 'battle') {
      if (t - b.lastTp > Q.battle_gap) { b.end = b.lastTp; if (b.end - b.start < Q.battle_min) { b = null; state = 'idle'; } else state = 'result'; }
      else { b.battleFrame(fr, t, tb); if (!tp && t - b.lastTp > 2) b.resultFrame(fr, t); }
    }
    if (state === 'result') { b.resultFrame(fr, t); const got = b.RS.personal.length + b.RS.board.length > 0;
      if (t - b.end > Q.result_max || (got && b.lastRes !== null && t - b.lastRes > 20)) close(); }
  }
  if (state === 'battle' && b) { b.end = b.lastTp; } if (b) close();
  return out;
}

async function main() {
  const a = parseArgs(); const video = a._[0];
  if (!video) { console.error('使い方: node read_video.mjs <録画> [--fps 2] [--from 秒] [--to 秒] [--name 名前] [--out フォルダ]'); process.exit(2); }
  const fps = Number(a.fps || 2), from = Number(a.from || 0), to = a.to != null ? Number(a.to) : null;
  const dir = workDir(a.name || path.basename(video).replace(/\.[^.]+$/, ''), a.out || null);
  const t0 = Date.now();
  const list = await readVideo(video, { fps, from, to, onProgress: t => process.stderr.write(`  ${mmss(t)} まで読んだ\n`) });
  const reading = { format: 1, video: path.resolve(video), fps, from, to, q: Q, read_at: new Date().toISOString(), matches: list };
  fs.writeFileSync(path.join(dir, 'reading.json'), JSON.stringify(reading));
  fs.writeFileSync(path.join(dir, 'summary.md'), summaryText(video, list));
  console.log(JSON.stringify({ ok: true, matches: list.length, dir, reading: path.join(dir, 'reading.json'), summary: path.join(dir, 'summary.md'), sec: Math.round((Date.now() - t0) / 1000) }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exit(1); });
