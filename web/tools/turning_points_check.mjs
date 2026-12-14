// turning_points_check.mjs: 解説動画の場面選び（web/src/turning_points.js、D117）。Node だけで動く。
import { turningPoints, pickVideoScenes, pickMatches, sceneText, mss, VIEW_NAMES, SPEC_BASIS } from '../src/turning_points.js';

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
  check(b.self_role === 'trigger_bad' && b.trigger.kind === 'own_death' && b.trigger.phase === '抑え' && b.swings.includes('S3') && b.views[0] === 'K09' && b.views[1] === 'Z03' && b.assess.key === 'first_death_lead', '(3) 悪い場面: 4 対 4 から最初の自分のデス（抑え）・先行の入れ替わり・観点 K09＋Z03', JSON.stringify([b.swings, b.views]));
  check(g.clip[0] === 32 && g.clip[1] - g.clip[0] <= 30 && b.clip[0] === 142, '(4) 切り出し: きっかけの 8 秒前から、最大 30 秒', JSON.stringify([g.clip, b.clip]));
  check(g.text.length === 6 && g.text[0].startsWith('0:40 良い流れ') && g.text[0].endsWith('先に人数差をつける（ピック）') && g.text[1].includes('あなたが倒して 4 対 3') && g.text[2].startsWith('4 対 4 から最初に敵を倒したのはあなたです') && g.text[3].includes('カウントを 30 進めて') && g.text[4].startsWith('次は:') && g.text[5].startsWith('※'), '(5) 文: 見出し・人数の流れ・関わり・見立て・次に試すこと・未確認の注記', JSON.stringify(g.text));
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


// 7. 味方が 2 人落ちたあとの自分のデスは「最初」と言わない。人数不利の K04 と、人数の流れで示す（D118）
{ const U = base({ rule: 'ガチヤグラ', deaths: [104], kills: [], death_ctx: [{ t: 104, alive: '2v4', man: 'down', phase: '打開', tags: [] }], count_series: series(250, null, [106, 125, 1]),
    downs: D({ L1: [[100, 108.5]], L2: [[102, 110.5]], L0: [[104, 112.5]] }) });
  const tp = turningPoints(U), b = tp.scenes.find(s => s.dir === 'bad');
  check(b && b.self_role === 'involved' && b.assess.key === 'outnumbered_death' && b.views[0] === 'K04' && b.facts.phase === '打開', '(14) 味方 2 落ちのあとの自分のデス: 関わり involved・見立て K04・局面 打開', JSON.stringify(b && [b.self_role, b.assess, b.views, b.facts.phase]));
  check(b && !b.text.join('').includes('最初') && b.text[1].startsWith('4 対 4 から、味方が落ちて 3 対 4、味方が落ちて 2 対 4、あなたが落ちて 1 対 4') && b.text[2].includes('2 対 4 の場面で落ち'), '(15) 「最初」と言わず、人数の流れを書く', JSON.stringify(b && b.text));
  const { downs, ...old } = U, o = turningPoints(old).scenes.find(s => s.dir === 'bad');
  check(o && o.self_role !== 'trigger_bad' && o.assess.key === 'outnumbered_death' && !o.text.join('').includes('最初'), '(16) downs 無し: death_ctx の人数で同じ見立て、「最初」と言わない', JSON.stringify(o && [o.self_role, o.assess.key, o.text])); }

// 8. 見立ての根拠は資料にある ID だけ
{ const all = [A, { ...A, downs: undefined }].flatMap(r => turningPoints(r).scenes);
  check(all.every(s => s.assess && s.assess.opinion && s.assess.next && s.assess.basis.length && s.assess.basis.every(id => VIEW_NAMES[id] || SPEC_BASIS[id])), '(17) 見立て: 意見・次に試すこと・根拠（turning-points.md の観点か splatoon3-spec.md の行）', JSON.stringify(all.map(s => s.assess.basis))); }

// 9. 状況の場面（D118）: 打開で大きな人数有利を作って攻めきれない・自分だけ残った・カンモン
{ const B = base({ rule: 'ガチエリア', deaths: [], kills: [], count_series: series(250, null, [20, 60, 1.67]),
    downs: D({ R0: [[120, 128.5]], R1: [[122, 130.5]] }) });
  const tp = turningPoints(B), s = tp.scenes.find(x => x.facts.situation && x.facts.situation.kind === 'big_adv');
  check(s && s.dir === 'bad' && s.assess.key === 'big_adv_dakai_miss' && s.facts.situation.alive === '4v2' && s.facts.situation.phase === '打開' && s.views[0] === 'K15' && s.assess.opinion.includes('録画で確かめる') && s.look.length === 2, '(18) 打開で 4 対 2 を作ったのにカウントが進まない場面: 悪い流れ・K15・自分の様子は録画で', JSON.stringify(s && [s.dir, s.assess, s.facts.situation, s.look]));
  check(pickVideoScenes(tp)[0] === s || pickVideoScenes(tp).includes(s), '(19) その場面は動画に使う場面に入る', JSON.stringify(tp.scenes.map(x => [x.t, x.dir, x.score]))); }
{ const L = base({ rule: 'ガチヤグラ', deaths: [205], kills: [], count_series: series(250, null, [200, 215, 1]),
    downs: D({ L1: [[198, 206.5]], L2: [[199, 207.5]], L3: [[201, 209.5]], L0: [[205, 213.5]] }) });
  const s = turningPoints(L).scenes.find(x => x.facts.situation && x.facts.situation.kind === 'last_alive');
  check(s && s.assess.key === 'last_alive_down' && s.facts.situation.died_at === 205 && s.views[0] === 'K14' && s.focus === 201, '(20) 自分以外が全員落ちたあと自分も落ちた: K14・見る時刻はそのとき', JSON.stringify(s && [s.assess.key, s.facts.situation, s.views, s.focus]));
  const S = { ...L, deaths: [], downs: D({ L1: [[198, 206.5]], L2: [[199, 207.5]], L3: [[201, 209.5]] }) };
  const t = turningPoints(S).scenes.find(x => x.facts.situation && x.facts.situation.kind === 'last_alive');
  check(t && t.assess.key === 'last_alive_ok' && t.facts.situation.survived, '(21) 1 人残って生き残った: 全滅を防いだ見立て', JSON.stringify(t && t.assess)); }
{ const ys = []; for (let t = 0; t <= 250; t++) { const e = t < 50 ? 0 : t < 59 ? t - 50 : t < 75 ? 9 + (t - 59) * 10 / 16 : Math.min(40, 19 + (t - 75)); ys.push([t, 0, Math.round(e)]); }
  const K = base({ rule: 'ガチヤグラ', stage: 'ナンプラー遺跡', deaths: [65], kills: [], count_series: ys });
  const s = turningPoints(K, { kanmon: [[91, 81], [40, 28]] }).scenes.find(x => x.facts.situation && x.facts.situation.kind === 'kanmon');
  check(s && s.dir === 'bad' && s.assess.key === 'kanmon_lost' && s.facts.situation.n === 1 && s.facts.situation.reach_t === 59 && s.facts.situation.break_t === 75 && s.facts.situation.me.deaths[0] === 65 && s.views.includes('Y06'), '(22) カンモン: 相手に突破された・その間の自分のデス', JSON.stringify(s && [s.assess, s.facts.situation, s.views]));
  check(!turningPoints(K).scenes.some(x => x.facts.situation && x.facts.situation.kind === 'kanmon'), '(23) カンモンの値を渡さなければ、カンモンの場面は作らない'); }
// 22b. カウントの読み取りが飛んで、カンモンの中の値が 1 つも無い（到達と突破が同じ読み取り）: 秒数を出さない・前後関係を決めない（D120）
{ const ys = []; for (let t = 0; t <= 250; t += 1) { if (t > 60 && t < 80) continue; const o = t <= 60 ? Math.min(8, Math.round(t / 7)) : Math.min(40, 20 + (t - 80)); ys.push([t, o, 0]); }
  const J = base({ rule: 'ガチヤグラ', stage: 'ナンプラー遺跡', deaths: [76], kills: [70, 72], count_series: ys });
  const s = turningPoints(J, { kanmon: [[91, 81], [40, 28]] }).scenes.find(x => x.facts.situation && x.facts.situation.kind === 'kanmon');
  const si = s && s.facts.situation;
  check(si && si.side === 'own' && si.timing === 'unknown' && si.sec === null && si.reach_t === null && si.break_between[0] === 60 && si.break_between[1] === 80 && si.me.kills.length === 2 && si.me.deaths[0] === 76, '(22b) 読み取りが飛んだカンモン: 秒数なし・突破は 1:00〜1:20 の間・前後のキル・デスを渡す', JSON.stringify(si));
  check(s && !/\d+ ?秒で突破/.test(s.assess.opinion) && !s.assess.opinion.includes('その間') && s.assess.opinion.includes('録画で確かめて'), '(22c) 読み取りが飛んだカンモンの見立ては、秒数も「その間に」も言わない', s && s.assess.opinion); }
{ const all = [A, base({ rule: 'ガチエリア', count_series: series(250, null, [20, 60, 1.67]), downs: D({ R0: [[120, 128.5]], R1: [[122, 130.5]] }) })].flatMap(r => turningPoints(r).scenes);
  check(all.every(s => !/\b[KNZYHA]\d\d\b/.test(s.text.join(''))), '(24) 文には観点の番号を出さない（番号は views・assess.basis だけ）', JSON.stringify(all.map(s => s.text[0]))); }

check(mss(134.6) === '2:15' && mss(-1) === '0:00', '(13) mss');
if (fails) { console.log(`\n${fails} check(s) FAILED`); process.exit(1); }
console.log('\nALL PASSED');
