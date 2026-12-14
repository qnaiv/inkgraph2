// server_check.mjs: AI 連携の MCP サーバー（desktop/mcp/server.mjs）を子プロセスで起動し、JSON-RPC で確かめる。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

let fails = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.mjs');

const rec = (id, created, o = {}) => ({ id, created, owner: 'self', fix: 'none', match_type: 'bankara_challenge', rule: 'ガチヤグラ', stage: 'チョウザメ造船', result: 'WIN', battle_sec: 300, ka: 8, deaths_result: 3, deaths: [40, 90, 150], kills: [30, 60], special: { ready: 3, lost: 1, activated: 2 }, first_death: 40, ...o });
const now = Date.now(), iso = d => new Date(now - d * 60000).toISOString();
const RECORDS = [
  rec('m1', iso(300)),
  rec('m2', iso(200), { result: 'LOSE', rule: 'ガチアサリ', stage: 'ザトウマーケット', deaths: [20, 70], first_death: 20, ka: 4 }),
  rec('m3', iso(100), { result: 'LOSE', deaths: [25, 80, 120, 200], first_death: 25, ka: 5 })
];

function start(dir) {
  const p = spawn(process.execPath, [SERVER], { env: { ...process.env, INKGRAPH_AI_EXPORT_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters = new Map(); let buf = '', stderr = ''; const lines = [];
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; lines.push(l); let m; try { m = JSON.parse(l); } catch { continue; } const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } } });
  p.stderr.on('data', d => { stderr += d; });
  let seq = 0;
  const call = (method, params) => new Promise((res, rej) => { const id = ++seq; const t = setTimeout(() => { waiters.delete(id); rej(new Error('timeout ' + method)); }, 8000); waiters.set(id, m => { clearTimeout(t); res(m); }); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const notify = (method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  return { call, notify, lines, stderr: () => stderr, stop: () => { try { p.stdin.end(); p.kill(); } catch { /* ignore */ } } };
}
const toolText = m => (m.result && m.result.content && m.result.content[0] && m.result.content[0].text) || '';
const jsonOf = s => JSON.parse(s.slice(s.indexOf('{')));

console.log('--- AI export MCP server checks ---');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-ai-'));
fs.writeFileSync(path.join(dir, 'records.json'), JSON.stringify(RECORDS));
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ format: 1, generated_at: new Date(now).toISOString() }));

const s = start(dir);
try {
  const init = await s.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'check', version: '0' } });
  check(init.result && init.result.protocolVersion === '2024-11-05' && init.result.serverInfo.name === 'inkgraph-ai' && init.result.capabilities.tools, '(1) initialize: クライアントの版を返し、tools を宣言する', JSON.stringify(init.result));
  const init2 = await s.call('initialize', { protocolVersion: '1999-01-01' });
  check(init2.result.protocolVersion === '2025-06-18', '(2) 知らない版には最新を返す');
  s.notify('notifications/initialized');
  const ping = await s.call('ping');
  check(ping.result && Object.keys(ping.result).length === 0, '(3) initialized の通知には応答せず、ping には空で答える');

  const list = await s.call('tools/list');
  const names = (list.result.tools || []).map(t => t.name).sort().join(',');
  check(names === 'get_analysis,get_corrections,get_explain_package,get_frames,get_match,get_reference,get_summary,get_truth,get_video,list_explain_candidates,list_matches,list_truth,make_explain_video,save_explain_script' && list.result.tools.every(t => t.inputSchema && t.inputSchema.type === 'object' && t.description.length > 20), '(4) tools/list: 14 個・説明と入力スキーマ付き', names);

  const sum = await s.call('tools/call', { name: 'get_summary', arguments: {} });
  const sj = jsonOf(toolText(sum));
  check(!sum.result.isError && toolText(sum).startsWith('注意:') && sj.windows.today && sj.windows.last20 && sj.windows.last30d && sj.windows.last20.n === 3, '(5) get_summary: 注意書きと 3 つの窓', Object.keys(sj.windows).join());
  check(sj.windows.last20.wins === 1 && sj.windows.last20.losses === 2 && sj.windows.last20.first_death.within_edge.n === 2 && sj.windows.last20.enough === false, '(6) get_summary: 勝敗・開幕のデス・enough=false が正しい', JSON.stringify(sj.windows.last20.first_death));
  const one = jsonOf(toolText(await s.call('tools/call', { name: 'get_summary', arguments: { window: 'all', rule: 'ガチアサリ' } })));
  check(Object.keys(one.windows).join() === 'all' && one.windows.all.n === 1 && one.filter.rule === 'ガチアサリ', '(7) get_summary: window と rule で絞れる');

  const lm = jsonOf(toolText(await s.call('tools/call', { name: 'list_matches', arguments: { result: 'LOSE' } })));
  check(lm.count === 2 && lm.matches[0].id === 'm3' && lm.matches[0].deaths === 4 && lm.matches[0].fix === 'none' && !('kills' in lm.matches[0]), '(8) list_matches: 勝敗で絞り、新しい順・件数だけの形', lm.matches.map(m => m.id).join());
  const lm2 = jsonOf(toolText(await s.call('tools/call', { name: 'list_matches', arguments: { limit: 1, stage: 'チョウザメ造船' } })));
  check(lm2.count === 1 && lm2.matches[0].id === 'm3', '(9) list_matches: limit とステージ');

  const gm = jsonOf(toolText(await s.call('tools/call', { name: 'get_match', arguments: { id: 'm2' } })));
  check(gm.id === 'm2' && gm.deaths.length === 2 && gm.special.lost === 1, '(10) get_match: record 1 件');
  const gm2 = await s.call('tools/call', { name: 'get_match', arguments: { id: 'nope' } });
  check(gm2.result.isError === true, '(11) get_match: 無い id は isError');

  const rf = await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'stages', name: 'チョウザメ造船' } });
  const rt = toolText(rf);
  check(!rf.result.isError && rt.includes('チョウザメ造船') && rt.includes('| ステージ') && !rt.includes('ユノハナ大渓谷'), '(R1) get_reference: name を含む行だけを表の頭つきで返す', rt.slice(0, 120));
  const rw = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'weapons', name: 'スプラシューター' } }));
  check(rw.includes('スプラシューター') && rw.includes('| ブキ'), '(R2) get_reference: ブキの行');
  const ra = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'index' } }));
  check(ra.includes('stages.md') && ra.includes('weapons.md'), '(R3) get_reference: name なしは全体');
  const rx = await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'nope' } });
  check(rx.result.isError === true, '(R4) get_reference: 知らない topic は isError');

  const wd = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'weapon_dict', name: 'ノーチラス79' } }));
  check(wd.includes('| ノーチラス79 |') && wd.includes('| ブキ | 射程') && !wd.includes('ハイドラント') && wd.includes('出典:'), '(R5) get_reference: ブキ辞書はそのブキの行と出典だけ', wd.slice(0, 120));
  const wc = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'weapon_dict', name: 'ストリンガー' } }));
  check(wc.startsWith('# ストリンガー（8）'), '(R6) get_reference: ブキ辞書は系統名でその系統のファイル全体', wc.slice(0, 40));
  const wl = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'weapon_dict' } }));
  check((wl.match(/^- weapons\//gm) || []).length === 11, '(R7) get_reference: ブキ辞書の name なしは 11 系統の一覧');
  const sd = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'stage_dict', name: 'チョウザメ造船' } }));
  check(sd.startsWith('# チョウザメ造船') && sd.includes('## ルールごとの考え方') && !sd.includes('ユノハナ'), '(R8) get_reference: ステージ辞書はそのステージのファイルだけ', sd.slice(0, 60));
  const sl = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'stage_dict' } }));
  check((sl.match(/^- stages\//gm) || []).length === 25, '(R9) get_reference: ステージ辞書の name なしは 25 ステージの一覧');
  const spd = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'special_dict', name: 'グレートバリア' } }));
  check(spd.startsWith('# グレートバリア') && spd.includes('## 相手に使われたとき') && !spd.includes('# ウルトラハンコ'), '(R10) get_reference: スペシャル辞書はそのスペシャルのファイルだけ', spd.slice(0, 60));
  const spw = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'special_dict', name: 'フルイドV' } }));
  check(spw.includes('フルイドV のスペシャルは ウルトラハンコ') && spw.includes('# ウルトラハンコ'), '(R11) get_reference: スペシャル辞書はブキ名でそのブキのスペシャルを返す', spw.slice(0, 80));
  const spl = toolText(await s.call('tools/call', { name: 'get_reference', arguments: { topic: 'special_dict' } }));
  check((spl.match(/^- specials\//gm) || []).length === 19, '(R12) get_reference: スペシャル辞書の name なしは 19 スペシャルの一覧');

  const unk = await s.call('resources/list');
  check(unk.error && unk.error.code === -32601, '(12) 未知のメソッドは -32601', JSON.stringify(unk.error));
  check(s.lines.every(l => { try { JSON.parse(l); return true; } catch { return false; } }), '(13) stdout は JSON-RPC だけ', `${s.lines.length} 行`);
} catch (e) { check(false, '(例外) ' + e.message, s.stderr()); }
finally { s.stop(); }

const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-ai-empty-'));
const s2 = start(empty);
try {
  await s2.call('initialize', { protocolVersion: '2025-06-18' });
  const r = await s2.call('tools/call', { name: 'get_summary', arguments: {} });
  check(r.result.isError === true && toolText(r).includes('書き出し先') && toolText(r).includes(empty), '(14) ファイルが無いとき: 書き出し先つきのエラー', toolText(r));
  fs.writeFileSync(path.join(empty, 'records.json'), JSON.stringify(RECORDS));
  const r2 = await s2.call('tools/call', { name: 'list_matches', arguments: {} });
  check(!r2.result.isError && jsonOf(toolText(r2)).count === 3, '(15) 呼び出しのたびに読み直す（あとから書き出されても拾う）');
} catch (e) { check(false, '(例外2) ' + e.message, s2.stderr()); }
finally { s2.stop(); }


// ---- b22: 録画・コマ・検出の根拠・訂正 ----
const ffmpegOk = (() => { try { return spawnSync(process.env.INKGRAPH_FFMPEG || 'ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } })();
const vdir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-vid-'));
const vfile = path.join(vdir, 'test.mp4');
let haveVideo = false;
if (ffmpegOk) haveVideo = spawnSync(process.env.INKGRAPH_FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=10:duration=12', '-pix_fmt', 'yuv420p', vfile]).status === 0 && fs.existsSync(vfile);
const REC2 = [
  ...RECORDS,
  rec('v1', iso(50), { video: { path: vfile, file: 'test.mp4', t0: 100, battle_start_pos: 3, bytes: 1 }, diag: { hud_layout: null, rule_software: 'ガチホコバトル', rule_source: 'yolo', mode_guess: null, yolo_disagree: { mode: { template: null, yolo: 'ガチホコバトル', reason: 'count_evidence' } }, match_type_software: null, count_evidence: { tower: { n: 100, ok: 0, share: 0 }, area: { n: 100, ok: 1, share: 0.01 }, hoko: { n: 100, ok: 2, share: 0.02 } }, count_check: null, confidence: null }, count_series: [[0, 100, 100], [5, 90, 100], [9, 80, 70]], corrections: { fields: [{ field: 'mode', software: 'ガチホコバトル', human: 'ナワバリバトル' }, { field: 'match_type', software: null, human: 'fest_open' }], false_positives: [{ kind: 'death', rel: 40 }], misses: [{ kind: 'kill', rel: 61.5, from_candidate: false }], reviewed: true } }),
  rec('v2', iso(40), { video: { path: path.join(vdir, 'gone.mp4'), file: 'gone.mp4', t0: 5, battle_start_pos: 1, bytes: 1 }, diag: {}, count_series: [], corrections: { fields: [], false_positives: [], misses: [], reviewed: false } })
];
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-ai3-'));
fs.writeFileSync(path.join(dir3, 'records.json'), JSON.stringify(REC2));
const s3 = start(dir3);
try {
  await s3.call('initialize', { protocolVersion: '2025-06-18' });
  const gv = await s3.call('tools/call', { name: 'get_video', arguments: { id: 'v1' } });
  const gvj = jsonOf(toolText(gv));
  check(!gv.result.isError && gvj.exists === haveVideo && gvj.battle_start_pos_sec === 3 && gvj.path === vfile, '(16) get_video: パス・存在・バトル開始の位置', toolText(gv).slice(0, 120));
  const gv2 = await s3.call('tools/call', { name: 'get_video', arguments: { id: 'v2' } });
  check(jsonOf(toolText(gv2)).exists === false && toolText(gv2).includes('見つかりません'), '(17) get_video: 録画ファイルが無いときは exists:false と理由');
  const gv3 = await s3.call('tools/call', { name: 'get_video', arguments: { id: 'm1' } });
  check(gv3.result.isError === true && toolText(gv3).includes('録画と結びついていません'), '(18) get_video: 録画の無い試合は分かりやすいエラー');
  const gf0 = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v2', times: [1] } });
  check(gf0.result.isError === true && toolText(gf0).includes('録画のある PC'), '(19) get_frames: 録画ファイルが無い PC では「録画のある PC 上でだけ」と返す', toolText(gf0).slice(0, 100));
  const gf1 = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [] } });
  check(gf1.result.isError === true, '(20) get_frames: times が空はエラー');
  const gfzx = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [1], zoom: 'face' } });
  check(gfzx.result.isError === true, '(21b) get_frames: zoom は決まった場所だけ');
  const gf2 = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [1, 2, 3, 4, 5, 6, 7, 8, 9] } });
  check(gf2.result.isError === true && toolText(gf2).includes('8 枚'), '(21) get_frames: 9 枚は上限でエラー');
  if (haveVideo) {
    const gf = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [0, 2.5], width: 320 } });
    const imgs = (gf.result.content || []).filter(c => c.type === 'image');
    const jpg = imgs[0] && Buffer.from(imgs[0].data, 'base64');
    check(!gf.result.isError && imgs.length === 2 && imgs.every(i => i.mimeType === 'image/jpeg') && jpg[0] === 0xFF && jpg[1] === 0xD8 && jpg.length < 350 * 1024, '(22) get_frames: バトル開始からの秒で JPEG が 2 枚返る（容量上限内）', `${imgs.length} 枚, ${jpg ? jpg.length : 0} B`);
    const t0 = (gf.result.content || [])[0];
    check(t0 && t0.type === 'text' && t0.text.includes('録画内 3.0 秒'), '(23) get_frames: バトル開始の位置 3 秒を足して録画内の位置にする', t0 && t0.text);
    const gfv = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [1], base: 'video' } });
    check(!gfv.result.isError && gfv.result.content[0].text.includes('録画内 1.0 秒'), '(24) get_frames: base:"video" は録画の先頭からの秒');
    const gfe = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [1, 500] } });
    check(!gfe.result.isError && gfe.result.content.filter(c => c.type === 'image').length === 1 && gfe.result.content.some(c => c.type === 'text' && c.text.includes('取れなかった')), '(25) get_frames: 録画の長さを超えた秒は取れなかったコマとして報告し、取れたコマは返す');
    const gfz = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [1], zoom: 'dpad', width: 400 } });
    check(!gfz.result.isError && gfz.result.content.some(c => c.type === 'image') && gfz.result.content[0].text.includes('拡大'), '(25b) get_frames: zoom でその場所だけを切り出して拡大（D122）', JSON.stringify(gfz.result.content.map(c => c.type === 'text' ? c.text : c.type)));
    const gfn = await s3.call('tools/call', { name: 'get_frames', arguments: { id: 'v1', times: [-5] } });
    check(gfn.result.isError === true && toolText(gfn).includes('開始より前'), '(26) get_frames: 録画の開始より前の秒はエラー');
  } else console.log('SKIP (22)-(26) get_frames の実コマ: ffmpeg が使えないので飛ばす');

  const ga = await s3.call('tools/call', { name: 'get_analysis', arguments: { id: 'v1', from: 4, to: 100 } });
  const gaj = jsonOf(toolText(ga));
  check(gaj.diag.rule_software === 'ガチホコバトル' && gaj.diag.yolo_disagree.mode.reason === 'count_evidence' && gaj.diag.count_evidence.hoko.share === 0.02, '(27) get_analysis: ルール判定の根拠（yolo_disagree・count_evidence）', JSON.stringify(gaj.diag).slice(0, 100));
  check(JSON.stringify(gaj.count_series) === '[[5,90,100],[9,80,70]]' && gaj.deaths.length === 2 && gaj.deaths[0].t === 40, '(28) get_analysis: from〜to で、カウントの推移とデスを絞る', JSON.stringify(gaj.count_series));
  const ga2 = await s3.call('tools/call', { name: 'get_analysis', arguments: { id: 'm1' } });
  check(ga2.result.isError === true && toolText(ga2).includes('古い書き出し'), '(29) get_analysis: 古い書き出し（diag 無し）は分かりやすいエラー');

  const gc = jsonOf(toolText(await s3.call('tools/call', { name: 'get_corrections', arguments: {} })));
  check(gc.count === 1 && gc.matches[0].id === 'v1' && gc.matches[0].corrections.fields[0].software === 'ガチホコバトル' && gc.matches[0].corrections.fields[0].human === 'ナワバリバトル' && gc.matches[0].corrections.misses[0].rel === 61.5, '(30) get_corrections: 訂正のある試合だけ、訂正前→後と見逃しの時刻', JSON.stringify(gc).slice(0, 120));
  const gc1 = jsonOf(toolText(await s3.call('tools/call', { name: 'get_corrections', arguments: { id: 'v2' } })));
  check(gc1.id === 'v2' && gc1.corrections.fields.length === 0, '(31) get_corrections: id 指定なら訂正が無くても返す');
  const gc2 = await s3.call('tools/call', { name: 'get_corrections', arguments: { id: 'nope' } });
  check(gc2.result.isError === true, '(32) get_corrections: 無い id は isError');
  check(s3.lines.every(l => { try { JSON.parse(l); return true; } catch { return false; } }), '(33) 画像を返しても stdout は JSON-RPC だけ');
} catch (e) { check(false, '(例外3) ' + e.message, s3.stderr()); }
finally { s3.stop(); fs.rmSync(dir3, { recursive: true, force: true }); fs.rmSync(vdir, { recursive: true, force: true }); }

// ---- D116: 正解データ（list_truth・get_truth）。アプリと同じ truth_store.js で書いたものを読む ----
const { writeTruths } = createRequire(import.meta.url)('../truth_store.js');
const truthOfFixture = (id, fileId, fixedAt, o = {}) => ({
  id, file_id: fileId, created: iso(10), fixed_at: fixedAt, battle_start: 100,
  counts: { death: 2, kill: 1, special: 1 },
  diff: { false_positives: [{ kind: 'death', t: 150 }], misses: [{ kind: 'kill', t: 161.5, from_candidate: false }], result_fixes: [{ field: 'mode', software: 'ガチホコバトル', human: 'ガチヤグラ' }] },
  software: { id, battle: [100, 400], cues: { v: 2, big: 'x'.repeat(5000) }, match_type: 'bankara_open', source: { height: 1080 } },
  truth: { events: [{ kind: 'death', t: 140 }, { kind: 'kill', t: 161.5 }, { kind: 'special', t: 170 }, { kind: 'death', t: 220 }], result: { result: 'WIN', mode: 'ガチヤグラ', stage: 'チョウザメ造船', match_type: 'bankara_open', ka: 5, deaths: 2, specials: 1 } }, ...o
});
const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-ai4-'));
fs.writeFileSync(path.join(dir4, 'records.json'), JSON.stringify(RECORDS));
const s4 = start(dir4);
try {
  await s4.call('initialize', { protocolVersion: '2025-06-18' });
  const none = await s4.call('tools/call', { name: 'list_truth', arguments: {} });
  check(none.result.isError === true && toolText(none).includes('修正済み'), '(34) list_truth: 正解データがまだ無いときは、作り方つきのエラー', toolText(none).slice(0, 80));
  const tdir = path.join(dir4, 'truth'); fs.mkdirSync(tdir); fs.writeFileSync(path.join(tdir, 'old_gone.json'), '{}');
  const w = writeTruths(tdir, [truthOfFixture('2026-12-01T10:00:00.000Z#1', '2026_12_01T10_00_00_000Z_1', '2026-12-02T00:00:00.000Z'), truthOfFixture('m-new', 'm_new', '2026-12-03T00:00:00.000Z', { truth: { events: [], result: { mode: 'ガチアサリ' } } }), { id: 'bad', file_id: '../x', software: {}, truth: { events: [] } }]);
  check(w.count === 2 && w.skipped === 1 && w.removed === 1 && !fs.existsSync(path.join(tdir, 'old_gone.json')) && fs.existsSync(path.join(tdir, 'index.json')), '(35) writeTruths: 2 件を書き、不正なファイル名は飛ばし、一覧に無い古いファイルは消す', JSON.stringify(w));
  const lt = jsonOf(toolText(await s4.call('tools/call', { name: 'list_truth', arguments: {} })));
  check(lt.count === 2 && lt.matches[0].id === 'm-new' && lt.matches[1].counts.death === 2 && lt.matches[1].false_positives === 1 && lt.matches[1].result_fixes[0] === 'mode' && !('file' in lt.matches[0]) && !JSON.stringify(lt).includes('xxxx'), '(36) list_truth: 直した新しい順・回数と誤り数・cues は入れない', JSON.stringify(lt.matches.map(m => m.id)));
  const lt2 = jsonOf(toolText(await s4.call('tools/call', { name: 'list_truth', arguments: { rule: 'ガチヤグラ' } })));
  check(lt2.count === 1 && lt2.total === 2, '(37) list_truth: ルールで絞れる');
  const gt = jsonOf(toolText(await s4.call('tools/call', { name: 'get_truth', arguments: { id: '2026-12-01T10:00:00.000Z#1' } })));
  check(gt.events.length === 4 && gt.events[1].at === 61.5 && gt.events[1].t === 161.5 && gt.software_errors.false_positives[0].at === 50 && gt.truth_result.stage === 'チョウザメ造船' && gt.software_read.has_cues === true && !JSON.stringify(gt).includes('xxxx') && gt.file.endsWith('2026_12_01T10_00_00_000Z_1.json'), '(38) get_truth: バトル開始からの秒・正解の結果・誤り。cues は返さずファイルの場所', JSON.stringify(gt).slice(0, 160));
  const gt2 = await s4.call('tools/call', { name: 'get_truth', arguments: { id: 'nope' } });
  check(gt2.result.isError === true && toolText(gt2).includes('list_truth'), '(39) get_truth: 無い id は isError');
  fs.writeFileSync(path.join(tdir, 'index.json'), JSON.stringify({ matches: [{ id: 'evil', file: '../records.json' }] }));
  const gt3 = await s4.call('tools/call', { name: 'get_truth', arguments: { id: 'evil' } });
  check(gt3.result.isError === true && toolText(gt3).includes('不正'), '(40) get_truth: 一覧のファイル名が truth フォルダの外を指していたら読まない');
} catch (e) { check(false, '(例外4) ' + e.message, s4.stderr()); }
finally { s4.stop(); fs.rmSync(dir4, { recursive: true, force: true }); }

// ---- D117: 解説動画（候補・素材・台本・作成）
const dir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-ex-'));
const hasFf = spawnSync('ffmpeg', ['-version']).status === 0;
const vid = path.join(dir5, '20261212_ガチエリア_テスト_WIN.mp4');
if (hasFf) spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=15:d=200', '-f', 'lavfi', '-i', 'sine=d=200', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', vid]);
else fs.writeFileSync(vid, 'x');
const areaSeries = []; { let o = 0, e = 0; for (let t = 0; t <= 180; t++) { if (t > 45 && t <= 63) o += 1.67; if (t > 125 && t <= 146) e += 1.67; areaSeries.push([t, Math.round(o), Math.round(e)]); } }
const EX = { ...rec('x1', iso(10), { rule: 'ガチエリア', stage: 'ユノハナ大渓谷', battle_sec: 180, deaths: [120], kills: [40.2], death_ctx: [{ t: 120, alive: '4v4', man: 'even', phase: '抑え', tags: [] }], specials: [38], count_series: areaSeries,
  downs: { L0: [[120, 128.5]], L1: [[122, 130]], L2: [[124, 132]], L3: [], R0: [[40, 48]], R1: [[42, 50]], R2: [[44, 52]], R3: [] } }), video: { path: vid, battle_start_pos: 5 } };
fs.writeFileSync(path.join(dir5, 'records.json'), JSON.stringify([EX, rec('x0', iso(20), { video: { path: path.join(dir5, 'nothing.mp4'), battle_start_pos: 5 } })]));
const s5 = start(dir5);
try {
  await s5.call('initialize', { protocolVersion: '2024-11-05' });
  const lc = jsonOf(toolText(await s5.call('tools/call', { name: 'list_explain_candidates', arguments: {} })));
  check(lc.count === 1 && lc.candidates[0].id === 'x1' && lc.candidates[0].scenes.length === 2, '(41) list_explain_candidates: 録画のある試合だけ、場面 2 つ', JSON.stringify(lc).slice(0, 160));
  const pkRes = await s5.call('tools/call', { name: 'get_explain_package', arguments: { id: 'x1' } }), pk = jsonOf(toolText(pkRes));
  if (hasFf) check(pkRes.result.content.filter(c => c.type === 'image').length === 2 && pk.scenes.every(s => s.sheet && s.sheet.times.length === 12), '(42b) get_explain_package: 場面ごとのコマの一覧（画像）を返す', JSON.stringify(pkRes.result.content.map(c => c.type)));
  check(pk.scenes.length === 2 && pk.scenes[0].dir === 'good' && pk.scenes[0].self_role === 'trigger_good' && pk.scenes[1].dir === 'bad' && pk.scenes[1].self_role === 'trigger_bad' && pk.scenes[1].views.includes('Z03') && pk.script_guide.includes('narration') && pk.video === null && pk.view_names.Z03, '(42) get_explain_package: 良い・悪いの場面、きっかけ、観点、台本の書き方', JSON.stringify(pk.scenes.map(x => [x.id, x.dir, x.self_role, x.views])));
  // D137 より前の形（seen・narration・intro が文字列）の台本を、時刻つきの形にする（at は場面の確かめた時刻）
  const secOf = str => { const m = String(str).match(/^(?:(\d+)分)?(?:(\d+)秒)?/); return m && (m[1] || m[2]) ? (+(m[1] || 0)) * 60 + (+(m[2] || 0)) : null; };
  const up = sc => {
    if (!sc || !Array.isArray(sc.scenes)) return sc;
    const anchor = x => { const c = (Array.isArray(x.checks) ? x.checks : []).find(y => Number.isFinite(y && y.t)); if (c) return c.t; const s0 = (x.seen || [])[0]; return s0 && typeof s0 === 'object' ? s0.t : secOf(s0); };
    const scenes = sc.scenes.map(x => {
      if (!x) return x;
      const seen = Array.isArray(x.seen) ? x.seen.map(y => typeof y === 'string' ? { t: secOf(y), text: y } : y) : x.seen, a = anchor({ ...x, seen });
      const narration = Array.isArray(x.narration) ? x.narration.map(y => typeof y === 'string' ? { text: y, at: a } : y) : x.narration;
      return { ...x, ...(seen ? { seen } : {}), ...(narration ? { narration } : {}), ...(x.take && x.take.length && x.focus === undefined ? { focus: a } : {}) };
    });
    const first = scenes.map(x => x && anchor(x)).find(t => Number.isFinite(t));
    const intro = Array.isArray(sc.intro) ? sc.intro.map(y => typeof y === 'string' ? { text: y, at: first } : y) : sc.intro;
    return { ...sc, scenes, ...(intro ? { intro } : {}) };
  };
  const bad = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ scenes: [{ id: 's1', narration: ['a'] }] }) } });
  check(bad.result.isError === true && toolText(bad).includes('s2'), '(43) save_explain_script: 場面が足りない台本は保存しない', toolText(bad));
  const noScript = await s5.call('tools/call', { name: 'make_explain_video', arguments: { id: 'x1', tts: 'none' } });
  check(noScript.result.isError === true && toolText(noScript).includes('台本がありません'), '(43b) make_explain_video: 映像を見て書いた台本が無ければ作らない', toolText(noScript).slice(0, 60));
  const unseen = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ intro: ['はじめ。'], scenes: [{ id: 's1', narration: ['a'] }, { id: 's2', narration: ['b'] }], summary: {} }) } });
  check(unseen.result.isError === true && toolText(unseen).includes('seen'), '(43c) save_explain_script: 映像で確かめたこと（seen）が無い台本は保存しない', toolText(unseen));
  const noda = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ intro: ['見るのだ。'], scenes: [{ id: 's1', seen: ['40秒 敵を倒す'], narration: ['a'] }, { id: 's2', seen: ['2分 落ちる'], narration: ['b'] }], summary: {} }) } });
  check(noda.result.isError === true && toolText(noda).includes('のだ'), '(43d) save_explain_script: 語尾の「のだ」は保存しない', toolText(noda));
  const zero = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ intro: ['いくよ。'], scenes: [{ id: 's1', seen: ['40秒 敵を倒す'], narration: ['カンモンを0秒で突破されたね。'] }, { id: 's2', seen: ['2分 落ちる'], narration: ['b'] }], summary: {} }) } });
  check(zero.result.isError === true && toolText(zero).includes('0秒'), '(43e) save_explain_script: カンモンを 0 秒で突破、のような仕様に合わない言い方は保存しない', toolText(zero));
  // D122: 自分のデス・キル・スペシャルは、自動判定の記録と映像の決め手を照らし合わせた checks があるときだけ言える
  check(pk.scenes[1].auto && pk.scenes[1].auto.self_deaths.includes(120) && pk.scenes[0].auto.self_kills.includes(40.2) && pk.auto_totals.record.deaths === 1 && pk.knowledge.self_cues && pk.knowledge.self_cues.self_death.includes('復活') && pk.knowledge.lessons.length >= 3 && pk.knowledge.priority.length === 5 && pk.knowledge.priority[0].includes("段1") && pk.script_guide.includes('checks'), '(43f) get_explain_package: 場面ごとの自動判定の記録・結果画面との比べ・見分け方・これまでの間違いを渡す', JSON.stringify({ auto: pk.scenes.map(x => x.auto), tot: pk.auto_totals, les: (pk.knowledge.lessons || []).length }));
  check(String(pk.auto_totals.note).includes('K+A') && pk.knowledge.self_cues.self_kill.includes('アシスト') && pk.knowledge.self_cues.count_hidden && pk.knowledge.lessons.some(l => l.includes('通知')) && pk.script_guide.includes('倒すのに絡んだ'), '(43m) get_explain_package: K+A と記録のキルの差・キルとアシストの見分け・カウントが読めない間を渡す (D123)', JSON.stringify({ note: pk.auto_totals.note, kill: pk.knowledge.self_cues.self_kill }));
  const MACRO = { decided_by: '2分前後に人数不利のまま取りに行って落ち続け、カウント差がついた', evidence: ['1分50秒〜2分20秒 3対4で2回続けて落ちる'], point: '不利なら下がって4人で戻る', tier: 1 };
  const WEAPON = { name: 'わかばシューター', from: '試合開始の画面と結果画面の自分の行' };
  const NOVELTY = { repeats: [], new: '待つ間に塗っておく', new_from: '2分10秒 復活待ちの味方を待つ間、自陣が塗られていない' };
  const sc22 = (s2) => ({ intro: ['いくよ。'], scenes: [{ id: 's1', seen: ['40秒 敵を倒す'], narration: ['a'] }, { id: 's2', seen: ['2分 落ちる'], ...s2 }], summary: {}, macro: MACRO, weapon: WEAPON, novelty: NOVELTY });
  const noChk = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ narration: ['キミがここで落ちちゃったね。'] })) } });
  check(noChk.result.isError === true && toolText(noChk).includes('checks'), '(43g) save_explain_script: 自分のデスを言うのに確かめ（checks）が無ければ保存しない', toolText(noChk));
  const advice = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ narration: ['キミが落ちないように下がろう。'] })) } });
  check(!advice.result.isError, '(43h) save_explain_script: 「落ちないように」のような助言は自分のデスの話として扱わない', toolText(advice));
  const wrongRec = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 120, kind: 'self_death', record: false, saw: '2分 下に小さくやられた', cue: '', verdict: '一致' }], narration: ['キミがここで落ちたね。'] })) } });
  check(wrongRec.result.isError === true && toolText(wrongRec).includes('記録にあります'), '(43i) save_explain_script: checks の record が自動判定の記録と合わなければ保存しない（記録を見ずに書かせない）', toolText(wrongRec));
  const weak = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 100, kind: 'self_death', record: false, saw: '1分40秒 画面の下に小さくやられた!', cue: '左下のやられた', verdict: '映像で訂正' }], narration: ['キミがここで落ちたね。'] })) } });
  check(weak.result.isError === true && toolText(weak).includes('決め手'), '(43j) save_explain_script: 記録に無い自分のデスを、決め手（相手つきの「やられた!」・復活までの表示）なしに映像で訂正しない', toolText(weak));
  const unclear = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 100, kind: 'self_death', record: false, saw: '1分40秒 小さくやられた!。誰かは分からない', cue: '', verdict: '不明' }], narration: ['キミがここで落ちたね。'] })) } });
  check(unclear.result.isError === true && toolText(unclear).includes('checks'), '(43k) save_explain_script: 判定が「不明」の出来事は台本で言わない', toolText(unclear));
  const good = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 120, kind: 'self_death', record: true, saw: '2分 相手のブキ名つきのやられた!のあと復活まであと何秒', cue: 'やられた相手の表示', verdict: '一致' }], narration: ['キミがここで落ちたね。'] })) } });
  check(!good.result.isError && JSON.parse(fs.readFileSync(path.join(dir5, 'explain', 'x1', 'script.json'), 'utf8')).scenes[1].checks[0].verdict === '一致', '(43l) save_explain_script: 記録と決め手が一致した自分のデスは言えて、checks も保存する', toolText(good));
  const weakOk = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 120, kind: 'self_death', record: true, saw: '2分 視点が切り替わってやられた!', cue: 'やられた!の表示', verdict: '一致' }], narration: ['キミがここで落ちたね。'] })) } });
  check(weakOk.result.isError === true && toolText(weakOk).includes('記録のみ'), '(43n) save_explain_script: 決め手（cue）が決まったもので無ければ「一致」にしない (D124)', toolText(weakOk));
  const lamp = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 120, kind: 'self_death', record: true, saw: '2分 上のイカランプの自分のところが×', cue: 'イカランプの×', verdict: '一致' }], narration: ['キミがここで落ちたね。'] })) } });
  check(!lamp.result.isError, '(43o) save_explain_script: 自分のイカランプの×を決め手にした自分のデスは「一致」で言える (D126)', toolText(lamp));
  const carryNo = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ narration: ['キミがホコを持って前に出ちゃったね。'] })) } });
  check(carryNo.result.isError === true && toolText(carryNo).includes('ホコ'), '(43p) save_explain_script: 自分がホコを持っていると言うのに、イカランプのホコ印の確かめが無ければ保存しない (D126)', toolText(carryNo));
  const carryOk = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 110, kind: 'self_carry', record: false, saw: '1分50秒 上のイカランプの自分のところにホコ印', cue: 'イカランプのホコ印', verdict: '一致' }], narration: ['キミがホコを持って前に出たね。'] })) } });
  check(!carryOk.result.isError, '(43q) save_explain_script: イカランプのホコ印を見た「一致」なら、自分がホコを持っていたと言える (D126)', toolText(carryOk));
  const enemyNo = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ narration: ['相手にホコを進められてるね。'] })) } });
  check(enemyNo.result.isError === true && toolText(enemyNo).includes('相手チーム'), '(43r) save_explain_script: 相手がホコを進めていると言うのに、どちらのチームかの確かめが無ければ保存しない (D127)', toolText(enemyNo));
  const yaguraNo = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ narration: ['ヤグラに乗られてカウントが減っちゃった。'] })) } });
  check(yaguraNo.result.isError === true && toolText(yaguraNo).includes('相手チーム'), '(43s) save_explain_script: ヤグラも同じく、相手に乗られたと言うには確かめが要る (D127)', toolText(yaguraNo));
  const wrongTeam = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 110, kind: 'obj_own', record: false, saw: '1分50秒 エリアの塗りが自分のインクと同じ色', cue: '目標の色', verdict: '一致' }], narration: ['相手にホコを進められてるね。'] })) } });
  check(wrongTeam.result.isError === true && toolText(wrongTeam).includes('相手チーム'), '(43t) save_explain_script: 確かめたのが自分のチームなのに「相手が進めている」とは言えない (D127)', toolText(wrongTeam));
  const teamWeak = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 110, kind: 'obj_enemy', record: false, saw: '1分50秒 ガチホコをうばった!の表示', cue: 'うばった表示', verdict: '一致' }], narration: ['相手にホコを進められてるね。'] })) } });
  check(teamWeak.result.isError === true && toolText(teamWeak).includes('決め手'), '(43u) save_explain_script: 「うばった!」の文字だけではどちらのチームか決めない (D127)', toolText(teamWeak));
  const teamOk = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 110, kind: 'obj_enemy', record: false, saw: '1分50秒 上のカウントで相手の側の数字が 50 から 42 に減った', cue: 'カウントの数字の動き', verdict: '一致' }], narration: ['相手にホコを進められてるね。'] })) } });
  check(!teamOk.result.isError, '(43v) save_explain_script: カウントの動きで相手チームと確かめたら「相手が進めている」と言える (D127)', toolText(teamOk));
  check(pk.scenes.every(x => x.auto && 'count' in x.auto) && pk.scenes[1].auto.count && ['enemy', 'both'].includes(pk.scenes[1].auto.count.moved), '(43x) get_explain_package: 場面の初めと終わりのカウントと、どちらのチームが進めたか（auto.count）を渡す (D128)', JSON.stringify(pk.scenes.map(x => x.auto && x.auto.count)));
  const countWrong = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 110, kind: 'obj_own', record: false, saw: '1分50秒 上のカウントで自分の側の数字が減った', cue: 'カウントの数字の動き', verdict: '一致' }], narration: ['こっちがエリアを確保して進めたね。'] })) } });
  check(countWrong.result.isError === true && toolText(countWrong).includes('auto.count'), '(43y) save_explain_script: カウントの記録では相手が進めた場面で、カウントの動きを決め手に「こっちが進めた」とは言えない (D128)', toolText(countWrong));
  const byText = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ checks: [{ t: 110, kind: 'obj_own', record: false, saw: '1分50秒 画面中央にガチホコを うばった!', cue: '確保の文字', verdict: '一致' }], narration: ['味方がホコを持って前に出たね。'] })) } });
  check(!byText.result.isError, '(43z) save_explain_script: カウントが減っていなくても、「ガチホコを うばった!」の文字で味方が持っていたと言える (D129)', toolText(byText));
  const teamAdvice = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(sc22({ narration: ['相手にホコを持たせないように前で止めよう。'] })) } });
  check(!teamAdvice.result.isError, '(43w) save_explain_script: 「持たせないように」のような助言はどちらのチームかの話として扱わない (D127)', toolText(teamAdvice));
  const script = { intro: ['いくよ。'], scenes: [{ id: 's1', seen: ['40秒 自分が敵を倒す'], narration: ['先に敵を倒した。'], telop: '倒したら目標へ' }, { id: 's2', seen: ['2分 自分が落ちる'], narration: ['先に落ちた。'] }], summary: { points: ['倒したら目標へ'], narration: ['おわり。'] }, macro: MACRO, weapon: WEAPON, novelty: NOVELTY };
  script.scenes[0].followup = { t: 40, to: 50, saw: '40〜50秒 倒したあと、エリアには行かず敵陣の奥へ進む', did: 'していない', doable: 'できた', doable_saw: '40秒 周りに敵はおらず、4対3でエリアまで道が空いていた' };
  const noMacro = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, macro: undefined }) } });
  check(noMacro.result.isError === true && toolText(noMacro).includes('macro'), '(43aa) save_explain_script: 試合の勝敗を分けた前提（macro）が無い台本は保存しない (D130)', toolText(noMacro));
  const noFollow = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, scenes: [{ ...script.scenes[0], followup: undefined }, script.scenes[1]] }) } });
  check(noFollow.result.isError === true && toolText(noFollow).includes('followup'), '(43ab) save_explain_script: 指摘のある場面で、その後の動きの確かめ（followup）が無ければ保存しない (D130)', toolText(noFollow));
  const already = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, scenes: [{ ...script.scenes[0], followup: { t: 40, to: 50, saw: '40〜48秒 倒したあとすぐエリアを塗りに行く', did: 'した' } }, script.scenes[1]] }) } });
  check(already.result.isError === true && toolText(already).includes('すでに'), '(43ac) save_explain_script: その後すでにしていた行動は指摘にしない (D130)', toolText(already));
  // D138: 指摘した行動が、その瞬間に取れる状況だったか。後衛は手前の敵から処理する
  const F0 = script.scenes[0].followup, withF = (f, extra = {}) => up({ ...script, ...extra, scenes: [{ ...script.scenes[0], ...(extra.s0 || {}), followup: f }, script.scenes[1]] });
  const noDoable = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: withF({ ...F0, doable: undefined }) } });
  check(noDoable.result.isError === true && toolText(noDoable).includes('doable'), '(43ax) save_explain_script: 指摘する行動がその瞬間に取れたかを書いていない台本は保存しない (D138)', toolText(noDoable));
  const cantDo = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: withF({ ...F0, doable: 'できなかった', doable_saw: '40秒 周りに敵が3人いて、目標に行けばすぐやられる' }) } });
  check(cantDo.result.isError === true && toolText(cantDo).includes('前の原因'), '(43ay) save_explain_script: その瞬間に取れない行動の指摘（浅い指摘）は保存せず、前の原因を探させる (D138)', toolText(cantDo));
  const BACK = { name: 'フルイドV', from: '結果画面の自分の行' }, RIDER = { s0: { telop: '乗り手を真っ先に狙おう' }, weapon: BACK, summary: { points: ['乗り手を真っ先に狙おう'], narration: ['おわり。'] } };
  const noNear = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: withF(F0, RIDER) } });
  check(noNear.result.isError === true && toolText(noNear).includes('followup.near'), '(43az) save_explain_script: 後衛のブキなら、キミに近づいていた敵（near）を書く (D138)', toolText(noNear));
  const roller = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: withF({ ...F0, near: '40秒 手前にバリアを張ったローラーが入ってきていた' }, RIDER) } });
  check(roller.result.isError === true && toolText(roller).includes('K19'), '(43ba) save_explain_script: 手前に敵が来ている後衛に「乗り手を狙おう」とは言わない（手前の処理が先） (D138)', toolText(roller));
  const why = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: withF({ ...F0, near: '40秒 手前にローラー', near_first: 'カンモン突破まであと1カウントで、乗り手を止めないと突破される' }, RIDER) } });
  check(!why.result.isError, '(43bb) save_explain_script: それでも乗り手を狙う理由（near_first）があれば言える (D138)', toolText(why));
  const clear = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: withF({ ...F0, near: 'いない' }, RIDER) } });
  check(!clear.result.isError, '(43bc) save_explain_script: 手前に敵がいなければ後衛にも「乗り手を狙おう」と言える (D138)', toolText(clear));
  const loose = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, summary: { points: ['もっと塗ろう'], narration: ['おわり。'] } }) } });
  check(loose.result.isError === true && toolText(loose).includes('summary.points'), '(43ad) save_explain_script: 確かめていない指摘はまとめに出さない (D130)', toolText(loose));
  const tier3 = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, macro: { ...MACRO, tier: 3, skipped: ['人数と目標の扱いはできていた'] } }) } });
  check(tier3.result.isError === true && toolText(tier3).includes('skipped'), '(43ae) save_explain_script: 下の段を指摘するなら、上の段ごとにできていた理由が要る（優先順に確かめる） (D131)', toolText(tier3));
  const noWeapon = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, weapon: undefined }) } });
  check(noWeapon.result.isError === true && toolText(noWeapon).includes('weapon'), '(43af) save_explain_script: 自分のブキを確かめていない台本は保存しない (D131)', toolText(noWeapon));
  const badWeapon = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, weapon: { name: 'スプラシューター改', from: '結果画面' } }) } });
  check(badWeapon.result.isError === true && toolText(badWeapon).includes('ブキ辞書にありません'), '(43ag) save_explain_script: ブキ辞書に無いブキ名は保存しない (D131)', toolText(badWeapon));
  const paintTelop = '倒したら塗りに回ろう';
  const weakPaint = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, weapon: { name: 'ノヴァブラスターネオ', from: '結果画面' }, scenes: [{ ...script.scenes[0], telop: paintTelop }, script.scenes[1]], summary: { points: [paintTelop], narration: ['おわり。'] } }) } });
  check(weakPaint.result.isError === true && toolText(weakPaint).includes('的外れ'), '(43ah) save_explain_script: 塗りの弱いブキに「塗りに回ろう」は言わない (D131)', toolText(weakPaint));
  const strongPaint = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, scenes: [{ ...script.scenes[0], telop: paintTelop }, script.scenes[1]], summary: { points: [paintTelop], narration: ['おわり。'] } }) } });
  check(!strongPaint.result.isError, '(43ai) save_explain_script: 塗りの強いブキなら「塗りに回ろう」と言える (D131)', toolText(strongPaint));
  // D136: これまでの解説で言ったこと（別の試合の台本）と比べる
  const noNov = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, novelty: undefined }) } });
  check(noNov.result.isError === true && toolText(noNov).includes('novelty'), '(43aj) save_explain_script: 新しい気づき（novelty）が無い台本は保存しない (D136)', toolText(noNov));
  const pastDir = path.join(dir5, 'explain', 'past_1'); fs.mkdirSync(pastDir, { recursive: true });
  fs.writeFileSync(path.join(pastDir, 'script.json'), JSON.stringify({ id: 'past#1', summary: { points: [MACRO.point] }, macro: { point: MACRO.point, tier: 1 }, novelty: { new: '前で吐かない' } }));
  const pk2 = jsonOf(toolText(await s5.call('tools/call', { name: 'get_explain_package', arguments: { id: 'x1' } })));
  check(pk2.knowledge.history.length === 1 && pk2.knowledge.history[0].point === MACRO.point && pk2.script_guide.includes('D136'), '(43ak) get_explain_package: これまでの解説で言ったこと（history）を渡す。いま作る試合は除く (D136)', JSON.stringify(pk2.knowledge.history));
  const notRep = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, novelty: { ...NOVELTY, improved_none: '待てた場面は無い' } }) } });
  check(notRep.result.isError === true && toolText(notRep).includes('前の解説でも言っています'), '(43al) save_explain_script: 前にも言った指摘は repeats に入れる (D136)', toolText(notRep));
  const sameNew = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, novelty: { repeats: [MACRO.point], new: '前で吐かない', new_from: '2分', improved_none: '無い' } }) } });
  check(sameNew.result.isError === true && toolText(sameNew).includes('まだ言ったことのない'), '(43am) save_explain_script: 新しい気づきは前に言っていないものにする (D136)', toolText(sameNew));
  const noImp = await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, novelty: { ...NOVELTY, repeats: [MACRO.point] } }) } });
  check(noImp.result.isError === true && toolText(noImp).includes('improved'), '(43an) save_explain_script: 前に言ったことができていたかを見る (D136)', toolText(noImp));
  const repOk = jsonOf(toolText(await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up({ ...script, novelty: { ...NOVELTY, repeats: [MACRO.point], improved: '1分 下がって味方を待てた' } }) } })));
  const savedRep = JSON.parse(fs.readFileSync(repOk.saved, 'utf8'));
  check(savedRep.summary.points[0] === MACRO.point && savedRep.summary.points[1] === NOVELTY.new && savedRep.novelty.improved, '(43ao) save_explain_script: くり返しの指摘のあとに新しい気づきがまとめに入る (D136)', JSON.stringify(savedRep.summary.points));
  fs.rmSync(pastDir, { recursive: true, force: true });
  const ok = jsonOf(toolText(await s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: up(script) } })));
  check(ok.scenes === 2 && ok.sentences === 4 && fs.existsSync(ok.saved), '(44) save_explain_script: 保存して文の数を返す', JSON.stringify(ok));
  const saved44 = JSON.parse(fs.readFileSync(ok.saved, 'utf8'));
  check(saved44.summary.points[0] === MACRO.point && saved44.macro && saved44.scenes[0].followup.did === 'していない' && saved44.weapon.paint === '強' && saved44.macro.tier === 1, '(44b) save_explain_script: 前提の指摘（macro.point）がまとめの先頭に入り、確かめが残る (D130)', JSON.stringify({ p: saved44.summary.points, m: saved44.macro }));
  // D137: セリフに「何秒の出来事か」を持たせ、映す範囲をそこから決める
  const saveRaw = sc => s5.call('tools/call', { name: 'save_explain_script', arguments: { id: 'x1', script: sc } });
  const U = up(script), S1 = U.scenes[0], S2 = U.scenes[1], KILL = { t: 40.2, kind: 'self_kill', record: true, saw: '40秒 中央に「たおした!」', cue: 'たおした通知', verdict: '一致' };
  const noAt = await saveRaw({ ...U, scenes: [{ ...S1, narration: ['先に敵を倒した。'] }, S2] });
  check(noAt.result.isError === true && toolText(noAt).includes('at') && toolText(noAt).includes('D137'), '(43ap) save_explain_script: 何秒の出来事かが無い文は保存しない (D137)', toolText(noAt));
  const offAt = await saveRaw({ ...U, scenes: [{ ...S1, narration: [{ text: '先に敵を倒した。', at: 47 }] }, S2] });
  check(offAt.result.isError === true && toolText(offAt).includes('確かめた時刻'), '(43aq) save_explain_script: 映像で確かめていない時刻の文は保存しない (D137)', toolText(offAt));
  const farKill = await saveRaw({ ...U, scenes: [{ ...S1, seen: [...S1.seen, { t: 50, text: 'エリアの横に戻る' }], checks: [KILL], narration: [{ text: 'キミが敵を倒したね。', at: 50 }] }, S2] });
  check(farKill.result.isError === true && toolText(farKill).includes('at の範囲'), '(43ar) save_explain_script: 倒したと言う文の時刻に、倒した確かめが無ければ保存しない（映らないところの話をしない） (D137)', toolText(farKill));
  const spanKill = await saveRaw({ ...U, scenes: [{ ...S1, seen: [{ t: 30, text: '自分が前に出る' }, ...S1.seen], checks: [KILL], narration: [{ text: '前に出てから、キミが敵を倒したね。', at: [30, 40] }] }, S2] });
  check(!spanKill.result.isError, '(43as) save_explain_script: 出来事までを [始め, 終わり] で言えば、その範囲の確かめで保存できる (D137)', toolText(spanKill));
  const longSpan = await saveRaw({ ...U, scenes: [{ ...S1, seen: [{ t: 10, text: '自分が前に出る' }, ...S1.seen], narration: [{ text: '前に出てから戦った。', at: [10, 40] }] }, S2] });
  check(longSpan.result.isError === true && toolText(longSpan).includes('秒以内'), '(43at) save_explain_script: 長すぎる範囲の文は分けさせる (D137)', toolText(longSpan));
  const noFocus = await saveRaw({ ...U, scenes: [S1, { ...S2, take: ['ここは下がるべきだった。'], focus: undefined }] });
  check(noFocus.result.isError === true && toolText(noFocus).includes('focus'), '(43au) save_explain_script: 見立て（take）を話す出来事の時刻（focus）が無ければ保存しない (D137)', toolText(noFocus));
  const ivNo = await saveRaw({ ...U, intro: [{ text: 'いくよ。' }] });
  check(ivNo.result.isError === true && toolText(ivNo).includes('intro'), '(43av) save_explain_script: つかみの文にも時刻が要る (D137)', toolText(ivNo));
  const ex7 = await import('./explain_video.mjs'), sh7 = ex7.shotsOf([[40, 40], [45, 50], [70, 70]]);
  check(sh7.length === 2 && sh7[0].from === 37 && sh7[0].to === 52 && sh7[0].idx.join() === '0,1' && sh7[1].from === 67 && sh7[1].idx.join() === '2', '(43aw) shotsOf: 近い文は同じ範囲でつなぎ、離れた文は切る。範囲は最初の出来事の少し前から最後の出来事の少し後まで (D137)', JSON.stringify(sh7));
  const nv = await s5.call('tools/call', { name: 'make_explain_video', arguments: { id: 'x0' } });
  check(nv.result.isError === true && toolText(nv).includes('見つかりません'), '(45) make_explain_video: 録画が無い試合は作らない', toolText(nv).slice(0, 60));
  if (hasFf) {
    const mk = jsonOf(toolText(await s5.call('tools/call', { name: 'make_explain_video', arguments: { id: 'x1', tts: 'none' } })));
    let st = null; for (let i = 0; i < 120; i++) { await new Promise(r => setTimeout(r, 500)); st = jsonOf(toolText(await s5.call('tools/call', { name: 'get_explain_package', arguments: { id: 'x1' } }))).video; if (st && st.state !== 'rendering') break; }
    check(mk.state === 'started' && st && st.state === 'done' && fs.existsSync(st.out) && st.out.includes('解説') && st.engine === 'none', '(46) make_explain_video: 裏で mp4 を作り、状態が done になる', JSON.stringify(st));
    const left = fs.readdirSync(path.dirname(ok.saved)).filter(f => !/^(script|status|package)\.json$|^render\.log$|^frames$/.test(f));
    check(left.length === 0, '(46b) make_explain_video: 作業用のファイル（字幕・音声・一覧）を残さない', JSON.stringify(left));
    const vf = st.verify || {}, cur = JSON.parse(fs.readFileSync(ok.saved, 'utf8')), nSay = cur.intro.length + cur.scenes.reduce((a, x) => a + x.narration.length + (x.take.length ? 1 : 0), 0);
    check(vf.sheets && vf.sheets.length >= 1 && vf.sheets.every(f => fs.existsSync(f)) && vf.items.length === nSay && vf.items.every(it => it.video_t.every(t => t >= 0 && t <= st.duration) && it.frames.length === it.video_t.length), '(46c) make_explain_video: 文ごとに、話す出来事の瞬間のコマを並べた照らし合わせの一覧を作る (D137)', JSON.stringify(vf.items));
    const s1Item = vf.items.find(it => it.where.includes('s1') && !it.where.includes('見立て'));
    check(s1Item && Math.abs(s1Item.say_t - s1Item.video_t[0]) < 1.5, '(46d) make_explain_video: 文は、その出来事が映る瞬間に合わせて流れる (D137)', JSON.stringify(s1Item));
  } else console.log('SKIP (46) ffmpeg が無いので動画は作らない');
} catch (e) { check(false, '(例外5) ' + e.message, s5.stderr()); }
finally { s5.stop(); fs.rmSync(dir5, { recursive: true, force: true }); }

fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true });
if (fails) { console.log(`\n${fails} check(s) FAILED`); process.exit(1); }
console.log('\nALL PASSED');
process.exit(0);
