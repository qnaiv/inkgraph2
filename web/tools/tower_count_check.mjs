// tower_count_check.mjs: ヤグラの「のこり」の推移（D123）。ヤグラが進んでいる間も追えること、読めない区間を直線でつなぎ推定の印を付けること、読み違いを捨てること
import { remainingSeries, series, readBadge } from '../src/core/tower.js';
import zlib from 'node:zlib';
import { tagEvents, retag } from '../src/core/analyzer.js';
import { toRecord } from '../src/ai_export.js';
import fs from 'node:fs';

let fails = 0; const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const rowsOf = (own, enemy = own.map(() => null)) => own.map((o, t) => ({ t, own: o, enemy: enemy[t], grid: true }));
const isMono = a => a.every((x, i) => i === 0 || x <= a[i - 1]);

{ // (1) ヤグラが毎秒 1 ずつ進む。旧方式（同じ値 7 回中 3 回）では止まるまで更新できなかった
  const own = Array.from({ length: 60 }, (_, t) => t < 10 ? null : Math.max(60, 99 - (t - 10)));
  const { v, est } = remainingSeries(rowsOf(own), 'own'), bad = [];
  for (let t = 13; t < 60; t++) if (Math.abs(v[t] - own[t]) > 1) bad.push(`${t}:${v[t]}(正解${own[t]})`);
  check(bad.length === 0 && isMono(v) && !est.some(Boolean), '(1) 進んでいる間も毎秒追う（ずれ 1 以内、減る一方、推定なし）', bad.join(' ')); }

{ // (2) 海女美の例: 67 秒にカンモン到着・72 秒に突破、81 秒にやられて 89 秒まで読めない。その間に 56→48 まで進んでいた
  const truth = t => t < 20 ? null : t < 67 ? 99 - Math.floor((t - 20) * 0.75) : t < 72 ? 64 : t < 81 ? 64 - (t - 72) : Math.max(40, 56 - (t - 81));
  const own = Array.from({ length: 100 }, (_, t) => (t >= 81 && t < 89) ? null : truth(t));
  const { v, est } = remainingSeries(rowsOf(own), 'own');
  const plateau = [68, 69, 70, 71].every(t => v[t] === 64), gapEst = [82, 84, 86, 88].every(t => est[t]), jump = Math.max(...v.slice(78, 95).map((x, i, a) => i ? a[i - 1] - x : 0));
  const near = [82, 85, 88].every(t => Math.abs(v[t] - truth(t)) <= 3);
  check(plateau, '(2a) カンモンで止まっている 5 秒は同じ値（到着と突破が別の時刻になる）', v.slice(66, 74).join(','));
  check(gapEst && near && jump <= 3 && isMono(v), '(2b) 読めない 8 秒は前後をつないで推定の印、1 点で一気に減らない', `v=${v.slice(79, 92).join(',')} 最大の一度の減り=${jump}`);
  check(!est[75] && !est[92], '(2c) 読めている所には推定の印を付けない'); }

{ // (3) 読み違い（1 回だけの 5、2 回続く 9、地図を開いたときの 12）は捨てる
  const own = Array.from({ length: 40 }, (_, t) => t < 5 ? null : 80);
  own[10] = 5; own[20] = 9; own[21] = 9; own[30] = 12;
  const { v } = remainingSeries(rowsOf(own), 'own');
  check(v.slice(8).every(x => x === 80), '(3) 単発・2 連続の読み違いを捨てる', v.join(',')); }

{ // (4) 短い読み落とし（2 秒）はつながない（推定にしない）。減らないときもつながない
  const own = Array.from({ length: 30 }, (_, t) => t < 3 ? null : 90 - Math.floor(t / 3)); own[15] = null; own[16] = null;
  const r = remainingSeries(rowsOf(own), 'own');
  const flat = Array.from({ length: 30 }, (_, t) => (t >= 10 && t < 20) ? null : 70), r2 = remainingSeries(rowsOf(flat), 'own');
  check(!r.est.some(Boolean) && !r2.est.some(Boolean), '(4) 短い読み落とし・値が変わらない読み落としは推定にしない'); }

{ // (5) series → tagEvents → retag → toRecord まで推定の印が届く
  const truth = t => t < 5 ? 100 : Math.max(30, 100 - (t - 5));
  const own = Array.from({ length: 60 }, (_, t) => (t >= 30 && t < 40) || t < 5 ? null : truth(t));
  const rows = rowsOf(own, own.map(() => 90));
  const S = series(rows);
  check(S.filter(s => s.est).length >= 8 && S.filter(s => s.est).every(s => s.t >= 30 && s.t < 40), '(5a) series の推定は読めない区間だけ', S.filter(s => s.est).map(s => s.t).join(','));
  const m = { id: 'tw1', battle: [0, 60], own_deaths: [], own_kills: [], special: [], squid_down: {}, alive: [] };
  tagEvents(m, S);
  check(m.tower_series.filter(s => s.est === 1).length === S.filter(s => s.est).length, '(5b) tower_series に est: 1 が残る');
  retag(m);
  check(m.tower_series.filter(s => s.est === 1).length === S.filter(s => s.est).length, '(5c) 直したあとの付け直し（retag）でも残る');
  const rec = toRecord({ ...m, created: '2026-12-12T00:00:00Z', match_type: 'bankara_open', result_screen: { result: 'WIN', mode: 'ガチヤグラ', stage: '海女美術大学', own: { ka: 3, deaths: 2, specials: 1 } } });
  const four = rec.count_series.filter(x => x.length === 4);
  check(four.length > 0 && four.every(x => x[3] === 1 && x[0] >= 30 && x[0] < 40) && rec.count_series.filter(x => x.length === 3).length > 0, '(5d) AI 用の count_series は推定の行だけ 4 つ目に 1', JSON.stringify(four.slice(0, 3))); }

{ // (6) 実際の録画（海女美術大学のガチヤグラ、1 秒おきの読み 304 行。fixtures/tower_count）
  const d = JSON.parse(fs.readFileSync(new URL('./fixtures/tower_count/amabi_20261107_0130.json', import.meta.url)));
  const O = remainingSeries(d.rows, 'own'), E = remainingSeries(d.rows, 'enemy'), at = (R, t) => R.v[d.rows.findIndex(r => r.t === t)];
  const drop = (R, a, b) => Math.max(...d.rows.map((r, i) => (i && r.t > a && r.t <= b) ? R.v[i - 1] - R.v[i] : 0));
  check(isMono(O.v) && isMono(E.v), '(6a) どちらも減る一方');
  check(drop(E, 212, 222) <= 5, '(6b) 敵が第 2 カンモンを突破して速く進む所（読み 50,43,38,35）を一気に減らさない', `最大の一度の減り=${drop(E, 212, 222)}（直す前は 19）`);
  check(drop(O, 280, 290) <= 5, '(6c) 自チームが最後に 42→30 と進む所も同じ', `最大の一度の減り=${drop(O, 280, 290)}（直す前は 12）`);
  const keep = [39, 45, 50, 57, 60, 66, 71].every(t => at(E, t) === 65);
  check(keep, '(6d) 65 と 55 が交互に読める所で、55 に下げない（先の読みの 3 割超が 65 なら読み違いとみる）', [39, 45, 50, 57, 60, 66, 71].map(t => `${t}:${at(E, t)}`).join(' '));
  check(at(O, 300) === 30 && at(E, 300) === 33, '(6e) 最後ののこりは 30 対 33', `${at(O, 300)} 対 ${at(E, 300)}`);
  const full = { o: 'own', e: 'enemy', n: 'neutral' }, S = series(d.rows.map(r => ({ t: r.t, own: r.own, enemy: r.enemy, grid: true, marker: r.o ? { owner: full[r.o] } : null })));
  const share = (a, b, who) => { const w = S.filter(s => s.t >= a && s.t <= b); return w.filter(s => s.owner === who).length / w.length; };
  const sh = [[15, 38, 'enemy'], [63, 88, 'own'], [199, 222, 'enemy'], [283, 290, 'own']].map(([a, b, who]) => [a, b, who, share(a, b, who)]);
  check(sh.every(x => x[3] >= 0.8), '(6f) 乗っているチーム: 敵の第 1 カンモン前後（印が読めない秒が多い）も敵と分かる（のこりが減っている側を優先）', sh.map(x => `${x[0]}-${x[1]}秒 ${x[2]} ${Math.round(x[3] * 100)}%`).join(' ')); }


// (7) D130: バッジの数字の読み。海女美 2 試合の録画から切り出したバッジ（人が読んだ値つき）で、読み違いが 0、読めた数が 8 割以上
{
  const B = JSON.parse(fs.readFileSync(new URL('./fixtures/tower_count/badge_crops.json', import.meta.url))), RAW = zlib.gunzipSync(fs.readFileSync(new URL('./fixtures/tower_count/badge_crops.raw.gz', import.meta.url)));
  let ok = 0, bad = []; for (const b of B) { const n = b.w * b.h, px = RAW.subarray(b.off, b.off + n * 3), r = new Uint8Array(n), g = new Uint8Array(n), bl = new Uint8Array(n);
    for (let j = 0; j < n; j++) { r[j] = px[j * 3]; g[j] = px[j * 3 + 1]; bl[j] = px[j * 3 + 2]; }
    const v = readBadge(null, { w: b.w, h: b.h, r, g, b: bl }); if (v === b.truth) ok++; else if (v !== null) bad.push(`${b.file} ${b.side} ${b.truth}→${v}`); }
  check(bad.length === 0, '(7a) バッジの数字の読み違いがない', bad.join(', '));
  check(ok >= B.length * 0.8, '(7b) バッジの 8 割以上を読める', `${ok}/${B.length}`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
