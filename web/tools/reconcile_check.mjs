// reconcile_check.mjs: D146 InkGraph の検知と Scanner の読みの突き合わせ。結果画面の回数に合わせて組み立てる。
import { reconcile } from '../src/scanner_reading.js';

let fails = 0; const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const act = (ready, end) => ({ ready, end, outcome: 'activated' }), lost = (ready, end) => ({ ready, end, outcome: 'lost_on_death' });
const rd = o => ({ deaths: [], death_ctx: [], kills: [], kill_log: [], special_intervals: [], diag: { inkgraph_battle_start_diff: 0 }, ...o });

// (1) InkGraph の時刻は、バトル開始の差（2.5 秒）だけずらして突き合わせる
let r = reconcile({ deaths: [30, 80], deaths_result: 2 }, rd({ deaths: [27, 78], diag: { inkgraph_battle_start_diff: 2.5 } }));
check(same(r.deaths, [27, 78]) && r.death_ctx.every(d => d.from === 'both'), '(1) 時刻をそろえて、同じ出来事は 1 つにする', JSON.stringify(r.deaths));
// (2) Scanner がスペシャルを 1 回落とした → InkGraph の区間で埋める
r = reconcile({ specials_result: 2, special_marks: [act(80, 84), act(110, 112)] }, rd({ special_intervals: [act(110, 112)] }));
check(r.special.activated === 2 && r.special_intervals[0].from === 'inkgraph', '(2) 片方しか見つけていない発動を、回数が足りないぶん採る', JSON.stringify(r.special_intervals));
// (3) 同じ区間で「発動」と「やられた」が割れた → 回数が足りなければ発動
r = reconcile({ specials_result: 2, special_marks: [act(10, 20), act(40, 50)] }, rd({ death_ctx: [{ t: 50, tags: ['sp_lost'] }], deaths: [50], special_intervals: [act(10, 20), lost(40, 50)] }));
check(r.special.activated === 2 && r.special.lost === 0 && !r.death_ctx[0].tags.includes('sp_lost'), '(3) 回数に合わせて発動にし、デスの「抱え落ち」も付け直す', JSON.stringify(r.death_ctx));
// (4) InkGraph の誤検知が 1 つ → 結果画面の回数に合う Scanner を採る
r = reconcile({ deaths: [10, 30, 50], deaths_result: 2 }, rd({ deaths: [10, 50] }));
check(same(r.deaths, [10, 50]) && !r.summary.deaths.over, '(4) 回数に合わない側だけの出来事は入れない', JSON.stringify(r.deaths));
// (5) 両方が落とした → 足りない数を出す
r = reconcile({ deaths: [10], deaths_result: 3 }, rd({ deaths: [10] }));
check(r.summary.deaths.missing === 2, '(5) どちらも見つけていない数を出す');
// (6) 結果画面が無い → 両方を合わせる
r = reconcile({ deaths: [10] }, rd({ deaths: [40] }));
check(same(r.deaths, [10, 40]) && r.summary.deaths.answer === null, '(6) 答えが無いときは両方を残す');
// (7) 回数が足りているのに片方だけ「発動」 → 誤検知として入れない
r = reconcile({ specials_result: 1, special_marks: [act(10, 20), act(100, 110)] }, rd({ special_intervals: [act(10, 20)] }));
check(r.special.activated === 1 && r.special_intervals.length === 1, '(7) 回数を超える発動は入れない');
// (8) キルは K+A が上限。下回るのはアシストなので、足りないとは言わない
r = reconcile({ kills: [10, 20], ka: 5 }, rd({ kills: [10] }));
check(same(r.kills, [10, 20]) && r.summary.kills.missing === 0, '(8) キルは K+A まで両方を残す');
// (9) 人が直し終えた試合は InkGraph が答え
r = reconcile({ fix: 'done', deaths: [10], deaths_result: 2 }, rd({ deaths: [10, 60] }));
check(same(r.deaths, [10]), '(9) 人が直した試合は、直した内容を使う');
process.exit(fails ? 1 : 0);
