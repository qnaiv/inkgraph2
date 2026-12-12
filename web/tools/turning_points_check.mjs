// turning_points_check.mjs: 解説動画の場面選び（web/src/turning_points.js、D117）。Node だけで動く。
import { turningPoints, pickVideoScenes, pickMatches, sceneText, mss } from '../src/turning_points.js';

let fails = 0; const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const series = (T, own, en) => { const out = []; let o = 0, e = 0; for (let t = 0; t <= T; t++) { if (own && t > own[0] && t <= own[1]) o += own[2]; if (en && t > en[0] && t <= en[1]) e += en[2]; out.push([t, Math.round(o), Math.round(e)]); } return out; };
const D = (o = {}) => ({ L0: [], L1: [], L2: [], L3: [], R0: [], R1: [], R2: [], R3: [], ...o });
const base = o => ({ id: 'a', created: '2026-12-12T10:00:00Z', owner: 'self', rule: 'ガチエリア', stage: 'ユノハナ大渓谷', result: 'WIN', battle_sec: 250, fix: 'none', deaths: [], kills: [], death_ctx: [], specials: [], ...o });

// 1. エリア: 自分のキルから敵 3 落ち→確保（良い）、自分のデスから味方 3 落ち→相手の確保（悪い）
const A = base({ deaths: [150], kills: [40.2], specials: [38], death_ctx: [{ t: 150, alive: '4v4', man: 'even', phase: '抑え', tags: [] }], count_series: series(250, [45, 63, 1.67], [155, 176, 1.67]),
  downs: D({ L0: [[150, 158.5]], L1: [[152, 160]], L2: [[154, 162]], R0: [[40, 48]], R1: [[42, 50]], R2: [[44, 52]] }) });
{ const tp = turningPoints(A), [g, b] = tp.scenes;
  check(tp.scenes.length === 2 && g.dir === 'good' && b.dir === 'bad', '(1) 良い場面と悪い場面を 1 つずつ', JSON.stringify(tp.scenes.map(s => [s.t, s.dir])));
  check(g.self_role === 'trigger_good' && g.trigger.kind === 'own_kill' && g.trigger.special === 38 && g.facts.alive_after === '4v1' && g.facts.run.delta === 30, '(2) 良い場面: 自分のキルがきっかけ・直前のスペシャル・4 対 1・カウント 30', JSON.stringify([g.trigger, g.facts]));
  check(b.self_role === 'trigger_bad' && b.trigger.kind === 'own_death' && b.trigger.phase === '抑え' && b.swings.includes('S3') && b.views[0] === 'K03' && b.views[1] === 'Z03', '(3) 悪い場面: 自分のデスがきっかけ・先行の入れ替わり・観点 K03＋Z03', JSON.stringify([b.swings, b.views]));
  check(g.clip[0] === 32 && g.clip[1] - g.clip[0] <= 30 && b.clip[0] === 142, '(4) 切り出し: きっかけの 8 秒前から、最大 30 秒', JSON.stringify([g.clip, b.clip]));
  check(g.text.length === 5 && g.text[0] === '0:40 良い流れ：確保の維持（長く持たせる）' && g.text[2].startsWith('最初に敵を倒したのはあなたです') && g.text[4].startsWith('※'), '(5) 定型文: 見出し・起きたこと・きっかけ・観点・未確認の注記', JSON.stringify(g.text));
  check(tp.teach_score > 2 && pickVideoScenes(tp).map(s => s.id).join() === 's1,s2', '(6) teach_score と、動画に使う場面（時刻順）', String(tp.teach_score)); }

// 2. downs の無い古い書き出し: 自分のデス・キルとカウントだけで選べる
{ const { downs, ...old } = A, tp = turningPoints(old);
  check(!tp.has_downs && tp.scenes.length === 2 && tp.scenes[1].self_role === 'trigger_bad' && tp.scenes[0].self_role === 'trigger_good', '(7) downs 無し: カウントの進みと自分のデス・キルで場面ときっかけ', JSON.stringify(tp.scenes.map(s => [s.t, s.dir, s.self_role]))); }

// 3. 人が確認した試合は ※ が付かず、要修正の試合は teach_score が下がる
{ const done = turningPoints({ ...A, fix: 'done' }), todo = turningPoints({ ...A, fix: 'todo' });
  check(done.scenes.every(s => !s.text.some(l => l.startsWith('※'))) && todo.teach_score < turningPoints(A).teach_score - 0.9, '(8) 修正済みは注記なし、要修正は teach_score を下げる', `${done.teach_score} / ${todo.teach_score}`); }

// 4. ナワバリ: カウントが無くても、終盤の人数の振れで N01
{ const N = base({ rule: 'ナワバリバトル', battle_sec: 180, deaths: [150], kills: [], downs: D({ L0: [[150, 158]], L1: [[151, 159]], L2: [[153, 161]] }) });
  const tp = turningPoints(N);
  check(tp.scenes.length === 1 && tp.scenes[0].dir === 'bad' && tp.scenes[0].swings.includes('S4') && tp.scenes[0].views.includes('N01') && tp.scenes[0].views[0] === 'K03', '(9) ナワバリ: 終盤の壊滅は K03＋N01', JSON.stringify(tp.scenes.map(s => [s.swings, s.views]))); }

// 5. 延長: 最後の場面にルールの延長の観点
{ const O = base({ battle_sec: 330, deaths: [310], kills: [], count_series: series(330, null, [312, 325, 1.67]), downs: D({ L0: [[310, 318]], L1: [[311, 319]] }) });
  const tp = turningPoints(O), last = tp.scenes[tp.scenes.length - 1];
  check(tp.overtime && last.views.includes('Z06'), '(10) 延長: 最後の場面に Z06', JSON.stringify(tp.scenes.map(s => s.views))); }

// 6. 試合の候補: 場面が 2 つ未満の試合は外し、teach_score の高い順
{ const quiet = base({ id: 'q', count_series: series(250, [10, 13, 1], null) });
  const rows = pickMatches([quiet, A, { ...A, id: 'b', fix: 'todo' }, { ...A, id: 'o', owner: 'other' }]);
  check(rows.map(r => r.id).join() === 'a,b' && rows[0].scenes.length === 2, '(11) pickMatches: 場面の無い試合・他人の試合を外し、teach_score の順', JSON.stringify(rows.map(r => [r.id, r.teach_score])));
  check(pickMatches([A], { filter: () => false }).length === 0, '(12) pickMatches: filter（録画のある試合だけ など）で絞れる'); }

check(mss(134.6) === '2:15' && mss(-1) === '0:00', '(13) mss');
if (fails) { console.log(`\n${fails} check(s) FAILED`); process.exit(1); }
console.log('\nALL PASSED');
