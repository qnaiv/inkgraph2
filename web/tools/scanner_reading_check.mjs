// scanner_reading_check.mjs: D142・D143 の Scanner の読み（web/src/scanner_reading.js）と、MCP サーバーの差し替えを確かめる（依存ゼロ）。
// 1) 対応表: Scanner のステージ 25・ブキ（メイン・サブ・スペシャル）の名前が、InkGraph の資料（REFERENCE・weapons.md）と同じ表記
// 2) 手で作った ScannerMatch（下の FIX。sendou.ink のテープはこのリポジトリに入れない）を読みに直し、時刻・デス・キル・スペシャル・カウント・持っているチーム・ランプ・タグを確かめる
// 3) pickMatch・overlayRecord・compareWithRecord
// 4) MCP サーバーを子プロセスで起動し、ai-export/scanner/<id>.json がある試合だけ get_analysis・get_match・list_matches が Scanner の読みになる
// 使い方: node web/tools/scanner_reading_check.mjs   （失敗があると終了コード 1）
// 任意: SENDOU_TAPES=<sendou.ink>/app/features/scanner/tests/tapes を付けると、sendou.ink の見本（*.matches.json）でも、結果画面のデス数とランプのデス数が合うかを見る（参考表示のみ）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as R from '../src/scanner_reading.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const norm = s => String(s).normalize('NFKC').replace(/\s+/g, '');
let fails = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log('--- 1) 対応表 ---');
const ref = read('docs/SPLATOON3_REFERENCE.md');
const sec = t => { const i = ref.indexOf(t); const rest = ref.slice(i + t.length); const j = rest.search(/\n## /); return j < 0 ? rest : rest.slice(0, j); };
const items = txt => [...txt.matchAll(/^- (.+?)(?:\s+←.*)?$/gm)].map(m => norm(m[1].trim()));
const refStages = items(sec('## 対戦ステージ'));
check(R.STAGE.length === 25 && R.STAGE.every(s => refStages.includes(norm(s))), 'ステージ 25 がすべて REFERENCE の表記', R.STAGE.filter(s => !refStages.includes(norm(s))).join('、') || '');
const wmd = norm(read('docs/knowledge/weapons.md'));
const mains = Object.values(R.TABLES.MAIN_WEAPON), subs = Object.values(R.TABLES.SUB_WEAPON), sps = Object.values(R.TABLES.SPECIAL_WEAPON);
const notIn = a => a.filter(n => !wmd.includes(norm(n)));
// サイド・オーダーの「オーダー〇〇 レプリカ」11 種は weapons.md に名前ごとの行が無い（「オーダー〇〇 レプリカ」とまとめて書いてある）。Scanner の表記のまま出し、ここでは知らせるだけ
const ORDER_REPLICA = /^オーダー.+レプリカ$/;
const missMain = notIn(mains);
check(mains.length === 174 && missMain.every(n => ORDER_REPLICA.test(n)), 'メインブキ 174 種（160 種＋レプリカ）が weapons.md にある（オーダー〇〇 レプリカ以外）', missMain.filter(n => !ORDER_REPLICA.test(n)).join('、'));
if (missMain.length) console.log(`WARN weapons.md に名前ごとの行が無い（Scanner の表記のまま出す）: ${missMain.join('、')}`);
check(subs.length === 14 && notIn(subs).length === 0, 'サブ 14 種が weapons.md にある', notIn(subs).join('、'));
check(sps.length === 19 && notIn(sps).length === 0, 'スペシャル 19 種が weapons.md にある', notIn(sps).join('、'));
const refWeapons = []; for (const m of sec('## 対戦で選べるメインブキ').matchAll(/### (\S+?)\((\d+)\)\n([\s\S]*?)(?=\n### |$)/g)) refWeapons.push(...items(m[3]));
const mainNorm = new Set(mains.map(norm));
check(refWeapons.length === 160 && refWeapons.every(n => mainNorm.has(n)), 'REFERENCE の 160 ブキがすべて Scanner の表にある', refWeapons.filter(n => !mainNorm.has(n)).join('、'));
check(R.LOBBY.SERIES === 'bankara_challenge' && R.LOBBY.OPEN === 'bankara_open' && R.LOBBY.X === 'x' && R.LOBBY.CHALLENGE === 'other', 'ロビー: SERIES＝チャレンジ、OPEN＝オープン、CHALLENGE＝イベントマッチ');

console.log('--- 2) 手で作った試合 ---');
// 録画の 20 秒目にバトル開始（時計 300 秒）。ヤグラ、チョウザメ造船、バンカラ（チャレンジ）。自分は teams[1] の 2 行目（勝ったのは teams[0] なので負け）
const B = 20;
const F = f => [false, false, false, false].map((_, i) => f(i));
const status = [];
for (let s = 0; s <= 120; s++) {
  const t = B + s;
  // 自分（team1,row1）: 30〜37 秒と 80〜87 秒にやられている。スペシャルは 20〜29 秒（やられて失う）、50〜60 秒（発動）
  const meDead = (s >= 30 && s < 38) || (s >= 80 && s < 88), meSp = (s >= 20 && s < 30) || (s >= 50 && s < 61);
  status.push({ t, time: 300 - s, special: [F(() => false), F(i => i === 1 && meSp)], dead: [F(i => i === 0 && s >= 29 && s < 37), F(i => (i === 1 && meDead) || (i === 3 && s >= 78 && s < 86))] });
}
const objective = [
  { t: B + 0, time: 300, score: [100, 100], penalty: [null, null], control: null },
  { t: B + 10, time: 290, score: [100, 100], penalty: [null, null], control: 1 },
  { t: B + 15, time: 285, score: [100, 90], penalty: [null, null], control: 1 },
  { t: B + 25, time: 275, score: [null, 80], penalty: [null, null], control: 1 },
  { t: B + 40, time: 260, score: [95, 80], penalty: [null, null], control: 0 },
  { t: B + 50, time: 250, score: [95, 80], penalty: [null, null], control: 0 }, // 変わらなくても約 10 秒ごとに読み直す（Scanner の決まり）
  { t: B + 60, time: 240, score: [95, 80], penalty: [null, null], control: 0 },
  { t: B + 70, time: 230, score: [80, 80], penalty: [null, null], control: 0 },
  { t: B + 75, time: 225, score: [70, 80], penalty: [null, null], control: 0 }
];
const FIX = {
  startsAt: 10, endsAt: 150, playedAt: null, lobby: 'SERIES', mode: 'TC', stage: 9, matchScores: [30, 20], replayCode: null, cast: false,
  objective: { mode: 'TC', samples: objective }, playerStatus: { samples: status },
  kills: [{ t: B + 29, time: 271, name: 'A0' }, { t: B + 95, time: 205, name: 'A2' }],
  teams: [{ players: ['A0', 'A1', 'A2', 'A3'].map((n, i) => ({ name: n, weaponId: [40, 2030, 8020, 400][i], paint: 1000, ka: 5, d: 3, s: 2 })) },
    { players: ['B0', 'ME', 'B2', 'B3'].map((n, i) => ({ name: n, weaponId: [10, 4010, 5015, 1010][i], paint: 900, ka: i === 1 ? 7 : 4, d: i === 1 ? 2 : 3, s: i === 1 ? 1 : 2 })) }],
  winner: 0, pov: { team: 1, index: 1 }
};
const deathEvents = [{ t: B + 31.5, weaponId: 2030, weaponType: 'MAIN', name: 'A1' }, { t: B + 82, weaponId: 11, weaponType: 'SPECIAL', name: 'A3' }];
const rd = R.readingOf(FIX, { battle_start_pos: 19.4, battle_sec: 300, deathEvents });
check(rd.rule === 'ガチヤグラ' && rd.stage === 'チョウザメ造船' && rd.match_type === 'bankara_challenge' && rd.result === 'LOSE', 'ルール・ステージ・マッチタイプ・勝敗', `${rd.rule} ${rd.stage} ${rd.match_type} ${rd.result}`);
check(rd.ka === 7 && rd.deaths_result === 2 && rd.specials_result === 1 && rd.weapon === R.weaponName(4010) && !!rd.weapon, '結果画面の自分の行（K+A・デス・スペシャル・ブキ）', `${rd.ka} ${rd.deaths_result} ${rd.specials_result} ${rd.weapon}`);
check(rd.diag.battle_start_in_video === 20 && rd.diag.battle_start_from === 'clock' && rd.diag.inkgraph_battle_start_diff === 0.6, 'バトル開始は試合時計から（InkGraph との差も出す）', JSON.stringify(rd.diag.battle_start_in_video));
check(eq(rd.deaths, [30, 80]) && rd.diag.deaths_source === 'lamp', '自分のデスは自分のランプから', JSON.stringify(rd.deaths));
check(eq(rd.kills, [29, 95]), '自分のキルはキルログから', JSON.stringify(rd.kills));
check(eq(rd.special_intervals.map(i => i.outcome), ['lost_on_death', 'activated']) && rd.special.activated === 1 && rd.special.activated_from === 'scoreboard' && rd.special.activated_lamp === 1 && rd.special.lost === 1 && rd.special.ready === 2, 'スペシャル: やられて失った・発動（回数は結果画面から）', JSON.stringify(rd.special_intervals));
check(rd.death_ctx[0].killed_by && rd.death_ctx[0].killed_by.weapon === 'リッター4K' && rd.death_ctx[1].killed_by.weapon === 'ウルトラハンコ', '倒した相手のブキ（復活までの画面）', JSON.stringify(rd.death_ctx.map(d => d.killed_by && d.killed_by.weapon)));
// 30 秒のデス: 直前 29.5 秒は 自 4 人・相手は A0 がやられて 3 人 → 有利。いちばん近い 25 秒の読みは相手のカウントが読めず推定、自チームが乗っている（control 1＝teams[1]＝自チーム）→ 抑え
check(rd.death_ctx[0].alive === '4v3' && rd.death_ctx[0].man === 'up' && rd.death_ctx[0].phase === '抑え', 'デスの直前の人数と局面', JSON.stringify(rd.death_ctx[0]));
check(eq(rd.death_ctx[0].tags, ['sp_lost', 'early', 'trade', 'up', 'osae']), 'デスのタグ（analysis.js と同じ決まり）', JSON.stringify(rd.death_ctx[0].tags));
check(rd.death_ctx[1].alive === '3v4' && rd.death_ctx[1].man === 'down' && rd.death_ctx[1].phase === '打開', '2 回目のデス: 味方もやられて不利・相手が乗っている', JSON.stringify(rd.death_ctx[1]));
check(eq(rd.count_series[0], [0, 0, 0]) && eq(rd.count_series[2], [15, 10, 0]) && eq(rd.count_series[3], [25, 20, 0, 1]) && eq(rd.count_series[4], [40, 20, 5]), 'カウント: 進んだ量（100−のこり）、読めない側はつないで 4 列目に 1', JSON.stringify(rd.count_series));
check(eq(rd.holder.map(h => h[2]), ['none', 'own', 'enemy']) && rd.holder[1][0] === 10 && rd.holder[2][0] === 40, '持っているチームの区間（自チーム側＝teams[1]）', JSON.stringify(rd.holder));
check(rd.holder[2][1] === 76, '最後の読みから先は分からない（1 秒だけ）', JSON.stringify(rd.holder[2]));
check(eq(rd.lamp_deaths.ally, [[78, 3, 'B3']]) && eq(rd.lamp_deaths.enemy, [[29, 0, 'A0']]), 'ランプ: 味方（自分以外）と相手がやられた時刻・位置・名前', JSON.stringify(rd.lamp_deaths));
check(rd.players.length === 8 && rd.players.filter(p => p.me).length === 1 && rd.players.find(p => p.me).name === 'ME' && rd.players.filter(p => p.team === 'own').length === 4, '8 人（自チーム・相手・自分の印）');
// 結果画面が無い試合（pov なし）: デスは復活までの画面から、自チームは teams[0]
const noPov = R.readingOf({ ...FIX, pov: null, winner: null }, { deathEvents });
check(noPov.result === null && eq(noPov.deaths, [31.5, 82]) && noPov.diag.deaths_source === 'death_screen' && noPov.special.ready === 0 && noPov.special.activated_from === 'lamp', '結果画面が無い試合: デスは復活までの画面、勝敗とスペシャルは分からない', JSON.stringify(noPov.deaths));

console.log('--- 3) 試合の選び方と重ね方 ---');
const other = { ...FIX, startsAt: 400, endsAt: 700 };
check(R.pickMatch([{ match: other }, { match: FIX }], { battle_start_pos: 20, battle_sec: 300 }).match === FIX, 'バトルの区間にいちばん重なる試合を選ぶ');
check(R.pickMatch([{ match: other }], { battle_start_pos: 20, battle_sec: 100 }) === null, '重ならなければ選ばない');
const rec = { id: 'm1', rule: 'ガチエリア', stage: 'チョウザメ造船', result: 'LOSE', ka: 6, deaths_result: 2, deaths: [30], kills: [29, 95], special: { ready: 1, lost: 0, activated: 1 }, diag: { hud_layout: 'normal' }, video: { path: 'x.mkv', battle_start_pos: 19.4 }, corrections: { fields: [] } };
const ov = R.overlayRecord(rec, { id: 'm1', reading: rd, scanned_at: 'T', sendou_commit: 'abc' });
check(ov.reading === 'scanner' && ov.rule === 'ガチヤグラ' && eq(ov.deaths, [30, 80]) && ov.video === rec.video && ov.corrections === rec.corrections && ov.diag.hud_layout === 'normal' && ov.diag.scanner.source === 'scanner', '重ねる: 読みの項目だけ差し替え、録画・訂正・元の diag は残す');
check(ov.inkgraph_reading.rule === 'ガチエリア' && ov.inkgraph_reading.differs.rule && ov.inkgraph_reading.differs.deaths_count && !ov.inkgraph_reading.differs.kills_count, '元の読みと違いを残す', JSON.stringify(ov.inkgraph_reading.differs));

console.log('--- 4) MCP サーバー ---');
const SERVER = path.join(ROOT, 'desktop', 'mcp', 'server.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-scanner-'));
// D143: 試合中に読んだ試合（records.json の scanner_reading）。添え書きより先に使う
const { toRecord } = await import(pathToFileURL(path.join(ROOT, 'web', 'src', 'ai_export.js')).href);
const live = toRecord({ id: 'm3', battle: [19.4, 319.4], created: '2026-12-14T00:00:00Z', scanner: { v: 1, read_by: 'live', at: 'L', output: 2, sendou_commit: 'c0ffee', battle_start: 19.4, match: FIX, deaths: deathEvents } });
check(live.scanner_reading && live.scanner_reading.read_by === 'live' && live.scanner_reading.reading.rule === 'ガチヤグラ' && eq(live.scanner_reading.reading.deaths, rd.deaths), 'toRecord: 試合中の読み（m.scanner）を scanner_reading にする');
check(toRecord({ id: 'm4', battle: [0, 300] }).scanner_reading === null, 'toRecord: 読みが無ければ null');
fs.writeFileSync(path.join(dir, 'records.json'), JSON.stringify([rec, { ...rec, id: 'm2:x' }, { ...rec, id: 'm3', scanner_reading: live.scanner_reading }]));
fs.mkdirSync(path.join(dir, 'scanner'));
fs.writeFileSync(path.join(dir, 'scanner', 'm1.json'), JSON.stringify({ id: 'm1', reading: rd, scanned_at: 'T' }));
fs.writeFileSync(path.join(dir, 'scanner', 'm2_x.json'), JSON.stringify({ id: 'other', reading: rd })); // id が合わない添え書きは使わない
const rpc = (env, calls) => new Promise(resolve => {
  const p = spawn(process.execPath, [SERVER], { env: { ...process.env, INKGRAPH_AI_EXPORT_DIR: dir, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = ''; const out = {};
  const t = setTimeout(() => { p.kill(); resolve(out); }, 8000);
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); out[m.id] = m; if (Object.keys(out).length === calls.length) { clearTimeout(t); p.kill(); resolve(out); } } catch { /* ignore */ } } });
  calls.forEach((c, i) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: c }) + '\n'));
});
const txt = m => JSON.parse(m.result.content[0].text);
const o = await rpc({}, [{ name: 'get_analysis', arguments: { id: 'm1' } }, { name: 'get_analysis', arguments: { id: 'm1', reading: 'inkgraph' } }, { name: 'list_matches', arguments: {} }, { name: 'get_match', arguments: { id: 'm2:x' } }, { name: 'get_analysis', arguments: { id: 'm1', from: 50, to: 90 } }]);
const a1 = txt(o[1]), a2 = txt(o[2]), lm = txt(o[3]), g2 = txt(o[4]), a5 = txt(o[5]);
check(a1.reading === 'scanner' && a1.rule === 'ガチヤグラ' && a1.holder.length === 3 && a1.lamp_deaths.ally.length === 1 && a1.players.length === 8 && a1.deaths[0].killed_by.weapon === 'リッター4K' && a1.inkgraph_differs.rule, 'get_analysis は Scanner の読み（holder・lamp_deaths・8 人・倒した相手・違い）');
check(a2.reading === 'inkgraph' && a2.rule === 'ガチエリア' && a2.holder === undefined, 'reading:"inkgraph" で元の読み');
check(lm.matches.find(m => m.id === 'm1').reading === 'scanner' && lm.matches.find(m => m.id === 'm2:x').reading === 'inkgraph', 'list_matches に読みの出どころ');
check(g2.rule === 'ガチエリア' && !g2.reading, 'id が合わない添え書きは使わない');
check(eq(a5.deaths.map(d => d.t), [80]) && a5.special_intervals.length === 1 && a5.lamp_deaths.ally.length === 1 && a5.lamp_deaths.enemy.length === 0, 'from〜to で絞れる');
const o3 = await rpc({}, [{ name: 'get_analysis', arguments: { id: 'm3' } }, { name: 'get_match', arguments: { id: 'm3' } }, { name: 'get_analysis', arguments: { id: 'm3', reading: 'inkgraph' } }]);
const l1 = txt(o3[1]), l2 = txt(o3[2]), l3 = txt(o3[3]);
check(l1.reading === 'scanner' && l1.rule === 'ガチヤグラ' && l1.players.length === 8, '試合中の読み（添え書きなし）で差し替える');
check(JSON.stringify(l2).indexOf('scanner_reading') < 0 && l3.reading === 'inkgraph' && l3.rule === 'ガチエリア' && JSON.stringify(l3).indexOf('scanner_reading') < 0, '生の scanner_reading は返さない（どちらの読みでも）');
const off = await rpc({ INKGRAPH_READING: 'inkgraph' }, [{ name: 'get_analysis', arguments: { id: 'm1' } }]);
check(txt(off[1]).reading === 'inkgraph', 'INKGRAPH_READING=inkgraph で差し替えをやめる');
fs.rmSync(dir, { recursive: true, force: true });

if (process.env.SENDOU_TAPES) {
  console.log('--- 参考: sendou.ink の見本 ---');
  const td = process.env.SENDOU_TAPES;
  for (const f of fs.readdirSync(td).filter(f => f.endsWith('.matches.json'))) {
    const name = f.replace('.matches.json', ''), tape = fs.readFileSync(path.join(td, name + '.tape.jsonl'), 'utf8').trim().split('\n').slice(1).map(l => JSON.parse(l));
    const dEv = tape.filter(e => e.type === 'Death').map(e => ({ t: e.t, ...e.data }));
    for (const b of JSON.parse(fs.readFileSync(path.join(td, f), 'utf8')).matches) {
      const r = R.readingOf(b.match, { deathEvents: dEv });
      console.log(`  ${name}: ${r.rule || '?'} ${r.stage || '?'} 結果画面のデス ${r.deaths_result ?? '-'} / ランプ ${r.deaths.length}（${r.diag.deaths_source}）  スペシャル 結果画面 ${r.specials_result ?? '-'} / ランプで発動 ${r.special.activated_lamp}・やられて失う ${r.special.lost}  キル ${r.kills.length}`);
    }
  }
}

console.log(fails ? `\n${fails} 件の失敗` : '\nすべて PASS');
process.exit(fails ? 1 : 0);
