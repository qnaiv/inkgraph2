#!/usr/bin/env node
// read_video.mjs の読み取りと、InkGraph の記録（ai-export/records.json）を突き合わせ、食い違った時刻の一覧を出す。
// 使い方: node compare.mjs <作業フォルダ か reading.json> [--id InkGraph の試合 id] [--match 何試合目(1〜)] [--record 記録の json]
//   --id を省くと、録画のパスとバトル開始の位置が合う記録を records.json から探す。
// できるもの: 作業フォルダの compare.json と compare.md（食い違いと、確かめるコマの frames.mjs のコマンド）。
// 記録が「修正済み」（fix: done）なら InkGraph 側は人が直した後なので、食い違いはこのスキルの読み違いとみなしてよい。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportDir, r1, mmss, args as parseArgs } from './lib.mjs';

export const TOL = { own_death: 3.0, own_kill: 2.0, special: 3.0, lamp: 3.0, count: 6, count_step: 10 };
const ZOOM = { own_death: 'icons,dpad', own_kill: 'notice,icons', special: 'gauge', lamp: 'icons', count: 'count', result: 'full' };
const WHAT = { own_death: '自分のデス', own_kill: '自分のキル（通知）', special: '自分のスペシャル発動', lamp: 'ランプの×（落ちた）', count: 'カウントののこり', result: '結果画面の値' };

/** 2 つの時刻の並びを、tol 以内で近い順に組にする。残りはどちらか片方にだけあるもの */
export function pair(a, b, tol) {
  const cand = []; a.forEach((x, i) => b.forEach((y, j) => { const d = Math.abs(x - y); if (d <= tol) cand.push([d, i, j]); }));
  cand.sort((p, q) => p[0] - q[0]); const ua = new Set(), ub = new Set(), pairs = [];
  for (const [d, i, j] of cand) { if (ua.has(i) || ub.has(j)) continue; ua.add(i); ub.add(j); pairs.push([a[i], b[j]]); }
  return { pairs, onlyA: a.filter((_, i) => !ua.has(i)), onlyB: b.filter((_, j) => !ub.has(j)) };
}

/** 1 試合の突き合わせ。m = reading.json の試合、rec = records.json の 1 件 */
export function compareMatch(m, rec) {
  // 時刻をそろえる: 録画内の位置が分かれば、それで読み取りのバトル開始との差を出す
  const shift = rec.video && Number.isFinite(rec.video.battle_start_pos) ? r1(rec.video.battle_start_pos - m.battle.start_video) : 0;
  const R = t => r1(t + shift); // 記録の秒 → 読み取りの秒
  const items = [], agree = {};
  const add = (kind, side, t, extra = {}) => items.push({ kind, side, t: r1(t), ...extra });
  const cmp = (kind, mine, theirs, tol) => { const p = pair(mine, theirs.map(R), tol); agree[kind] = p.pairs.length;
    p.onlyA.forEach(t => add(kind, 'skill_only', t)); p.onlyB.forEach(t => add(kind, 'inkgraph_only', t)); };
  cmp('own_death', m.own_deaths.map(d => d.t), rec.deaths || [], TOL.own_death);
  cmp('own_kill', m.own_kills, rec.kills || [], TOL.own_kill);
  cmp('special', m.specials.filter(s => s.outcome === 'used').map(s => s.end), rec.specials || [], TOL.special);
  if (rec.downs) { agree.lamp = 0;
    for (const k of ['L1', 'L2', 'L3', 'R0', 'R1', 'R2', 'R3']) { const p = pair((m.lamps[k] || []).map(x => x[0]), (rec.downs[k] || []).map(x => R(x[0])), TOL.lamp); agree.lamp += p.pairs.length;
      p.onlyA.forEach(t => add('lamp', 'skill_only', t, { slot: k })); p.onlyB.forEach(t => add('lamp', 'inkgraph_only', t, { slot: k })); } }
  // カウント: 10 秒ごとに、のこり（100 から減る）を比べる。InkGraph の count_series は [秒, 自, 相手] の進んだ数（= 100 − のこり）
  const cs = (rec.count_series || []).map(([t, o, e]) => [R(t), 100 - o, 100 - e]);
  if (cs.length && m.count_stable.length) { agree.count = 0;
    for (let s = 0; s <= m.battle.sec; s += TOL.count_step) { const a = nearest(m.count_stable, s), b = nearest(cs, s); if (!a || !b || Math.abs(a[0] - s) > 3 || Math.abs(b[0] - s) > 3) continue;
      if (Math.abs(a[1] - b[1]) > TOL.count || Math.abs(a[2] - b[2]) > TOL.count) add('count', 'differ', s, { skill: [a[1], a[2]], inkgraph: [b[1], b[2]] }); else agree.count++; } }
  // 結果画面
  const res = m.result, rs = [['rule', res.rule, rec.rule], ['stage', res.stage, rec.stage], ['result', res.result, rec.result], ['ka', res.own && res.own.ka, rec.ka], ['deaths', res.own && res.own.deaths, rec.deaths_result]];
  for (const [f, a, b] of rs) if (a != null && b != null && a !== b) add('result', 'differ', m.battle.sec, { field: f, skill: a, inkgraph: b });
  items.sort((x, y) => x.t - y.t);
  return { id: rec.id, reviewed: rec.fix === 'done', shift, agree, items, holder: rec.holder || null, lamp_deaths: rec.lamp_deaths || null };
}
const nearest = (arr, s) => { let b = null; for (const x of arr) if (!b || Math.abs(x[0] - s) < Math.abs(b[0] - s)) b = x; return b; };

/** 録画のパスとバトル開始の位置で、読み取りの試合に合う記録を探す */
export function findRecord(records, video, m) {
  const norm = p => path.resolve(String(p || '')).replace(/\\/g, '/').toLowerCase();
  const v = norm(video);
  const c = records.filter(r => r.video && r.video.path && norm(r.video.path) === v && Number.isFinite(r.video.battle_start_pos))
    .map(r => [Math.abs(r.video.battle_start_pos - m.battle.start_video), r]).filter(([d]) => d <= 15).sort((a, b) => a[0] - b[0]);
  return c.length ? c[0][1] : null;
}

export function compareText(cmp, m, video, { dir = '.', zoomCmd = true } = {}) {
  const L = [`# 突き合わせ: 試合 ${cmp.id}`, '',
    cmp.reviewed ? '記録は人が「修正済み」にした試合。InkGraph 側を正として、食い違いはこのスキルの読み違いとみなす。' : '記録は人が確かめていない。どちらが正しいかはコマで決める。',
    `一致: ${Object.entries(cmp.agree).map(([k, v]) => `${WHAT[k] || k} ${v}`).join('・') || 'なし'}${cmp.shift ? `（時刻のずれ ${cmp.shift} 秒を直してから比べた）` : ''}`, ''];
  if (!cmp.items.length) L.push('食い違いはなかった。'); else {
    L.push(`食い違い ${cmp.items.length} 件（時刻はバトル開始から）:`, '');
    for (const x of cmp.items.slice(0, 40)) {
      const who = x.side === 'skill_only' ? 'スキルだけが読んだ' : x.side === 'inkgraph_only' ? 'InkGraph だけにある' : `値が違う（スキル ${JSON.stringify(x.skill)} / InkGraph ${JSON.stringify(x.inkgraph)}）`;
      L.push(`- ${mmss(x.t)}（${x.t} 秒）${WHAT[x.kind]}${x.slot ? ` ${x.slot}` : ''}${x.field ? ` ${x.field}` : ''}: ${who}`);
    }
    if (cmp.items.length > 40) L.push(`- ほか ${cmp.items.length - 40} 件（compare.json）`);
    if (zoomCmd) { const byZoom = {};
      for (const x of cmp.items) if (x.kind !== 'result') { const z = ZOOM[x.kind]; (byZoom[z] = byZoom[z] || new Set()).add(r1(x.t)); }
      L.push('', '確かめるコマ（バトル開始からの秒。前後 1〜2 秒も見る）:');
      for (const [z, ts] of Object.entries(byZoom)) L.push('```', `node .claude/skills/splatoon-coach/scripts/frames.mjs "${video}" --battle-start ${m.battle.start_video} --at ${[...ts].slice(0, 8).join(',')} --zoom ${z} --out "${dir}"`, '```');
    }
  }
  if (cmp.holder) L.push('', `InkGraph の持ち主の区間（holder）: ${cmp.holder.slice(0, 30).map(([a, b, o]) => `${mmss(a)}-${mmss(b)} ${o}`).join(', ')}`);
  return L.join('\n');
}

async function main() {
  const a = parseArgs(); const src = a._[0];
  if (!src) { console.error('使い方: node compare.mjs <作業フォルダ か reading.json> [--id 試合 id] [--match 1] [--record 記録.json]'); process.exit(2); }
  const file = fs.statSync(src).isDirectory() ? path.join(src, 'reading.json') : src, dir = path.dirname(file);
  const reading = JSON.parse(fs.readFileSync(file, 'utf8'));
  let records = [];
  if (a.record) { const j = JSON.parse(fs.readFileSync(a.record, 'utf8')); records = Array.isArray(j) ? j : [j]; }
  else { const rf = path.join(exportDir(), 'records.json'); if (!fs.existsSync(rf)) { console.log(JSON.stringify({ ok: false, reason: `InkGraph の記録がありません（${rf}）。突き合わせずに読み取りだけで進める` })); return; } records = JSON.parse(fs.readFileSync(rf, 'utf8')); }
  const targets = a.match ? [Number(a.match) - 1] : reading.matches.map((_, i) => i);
  const out = [], texts = [];
  for (const i of targets) { const m = reading.matches[i]; if (!m) continue;
    const rec = a.id ? records.find(r => r.id === a.id) : (records.length === 1 && a.record ? records[0] : findRecord(records, reading.video, m));
    if (!rec) { out.push({ match: i + 1, found: false }); texts.push(`# 試合 ${i + 1}: InkGraph の記録が見つからない（録画のパスかバトル開始の位置が合わない）。読み取りだけで進める。`); continue; }
    const c = compareMatch(m, rec); out.push({ match: i + 1, found: true, ...c }); texts.push(compareText(c, m, reading.video, { dir }));
  }
  fs.writeFileSync(path.join(dir, 'compare.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(dir, 'compare.md'), texts.join('\n\n'));
  console.log(JSON.stringify({ ok: true, compare: path.join(dir, 'compare.md'), matches: out.map(o => ({ match: o.match, found: o.found, id: o.id, reviewed: o.reviewed, items: o.items ? o.items.length : null })) }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exit(1); });
