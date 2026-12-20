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
  check(names === 'add_walk_fix,get_analysis,get_corrections,get_frames,get_match,get_reference,get_stage_map,get_summary,get_trace_frames,get_track,get_truth,get_video,list_matches,list_truth,list_walk_fixes,remove_walk_fix,save_track' && list.result.tools.every(t => t.inputSchema && t.inputSchema.type === 'object' && t.description.length > 20), '(4) tools/list: 17 個・説明と入力スキーマ付き', names);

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

// ---- D147: ステージ地図と移動の記録 ----
{
  const { encodePNG, decodePNG } = await import('./png_grid.mjs');
  // 作り物の MINI: ぼけた灰色の背景に、くっきりした白い枠の地図（x 600〜1300, y 150〜950）と、左下に黄色・右上に青紫の輪
  const W = 1920, H = 1080, data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4, inMap = x >= 600 && x < 1300 && y >= 150 && y < 950, wall = inMap && ((x - 600) % 70 < 6 || (y - 150) % 80 < 6);
    let c = inMap ? (wall ? [240, 240, 240] : [90, 90, 95]) : [120 + Math.round(20 * Math.sin(x / 200)), 125, 110];
    const ring = (cx, cy) => { const d = Math.hypot(x - cx, y - cy); return d > 14 && d < 22; };
    if (ring(660, 890)) c = [230, 210, 40]; if (ring(1240, 210)) c = [70, 60, 220];
    data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
  }
  const dir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-ai5-'));
  fs.mkdirSync(path.join(dir5, 'maps'));
  const mini = encodePNG({ width: W, height: H, data });
  check(decodePNG(mini).width === 1920, '(D147-0) PNG を書いて読み直せる');
  fs.writeFileSync(path.join(dir5, 'maps', '3-RM-MINI.png'), mini); // マテガイ放水路 × ガチホコバトル（ネットに取りに行かない）
  const vdir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-vid5-')), vfile5 = path.join(vdir5, 't.mp4');
  const vid5 = ffmpegOk && spawnSync(process.env.INKGRAPH_FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=10:duration=12', '-pix_fmt', 'yuv420p', vfile5]).status === 0;
  const REC5 = [rec('t1', iso(20), { rule: 'ガチホコバトル', stage: 'マテガイ放水路', battle_sec: 8, deaths: [5], kills: [2], alive_series: [[0, 4, 4], [1, 4, 3], [6, 3, 4]], diag: {}, count_series: [], video: { path: vfile5, file: 't.mp4', t0: 0, battle_start_pos: 3, bytes: 1 } }), rec('t2', iso(10), { rule: 'ガチホコバトル', stage: '知らないステージ', diag: {} }), rec('t3', iso(5), { rule: 'ガチエリア', stage: 'タカアシ経済特区', diag: {} }), rec('t1b', iso(4), { rule: 'ガチホコバトル', stage: 'マテガイ放水路', battle_sec: 8, deaths: [], kills: [], diag: {}, video: { path: vfile5, file: 't.mp4', t0: 0, battle_start_pos: 3, bytes: 1 } })];
  fs.writeFileSync(path.join(dir5, 'records.json'), JSON.stringify(REC5));
  const s5 = start(dir5);
  try {
    await s5.call('initialize', { protocolVersion: '2025-06-18' });
    const sm = await s5.call('tools/call', { name: 'get_stage_map', arguments: { id: 't1' } });
    const smj = jsonOf(sm.result.content[0].text), smi = sm.result.content.find(c => c.type === 'image');
    check(!sm.result.isError && smj.key === '3-RM' && smj.grid.cell === 48 && smj.grid.x0 <= 600 && smj.grid.x0 + smj.grid.cols * 48 >= 1300 && smi && smi.data.length > 1000, '(D147-1) get_stage_map: ステージとルールから地図の鍵を決め、地図のある範囲に升目を当てた画像を返す', JSON.stringify(smj.grid));
    check(smj.spawn_cells.yellow && smj.spawn_cells.blue && fs.existsSync(path.join(dir5, 'maps', '3-RM.json')), '(D147-2) get_stage_map: 黄色と青紫のリスポーン地点の升目を見つけ、升目を残す', JSON.stringify(smj.spawn_cells));
    const sm2 = await s5.call('tools/call', { name: 'get_stage_map', arguments: { id: 't2' } });
    check(sm2.result.isError === true && toolText(sm2).includes('地図が見つかりません'), '(D147-3) get_stage_map: 知らないステージは分かりやすいエラー');
    const g = smj.grid, L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', cellAt = (x, y) => `${L[Math.floor((x - g.x0) / 48)]}${Math.floor((y - g.y0) / 48) + 1}`;
    const pts = [{ t: 0, cell: smj.spawn_cells.yellow, conf: 1, anchor: 'map_open' }, { t: 2, cell: cellAt(800, 700), conf: 0.7 }, { t: 4, cell: cellAt(1100, 300), conf: 0.6 }, { t: 7, cell: smj.spawn_cells.yellow, conf: 0.9, anchor: 'respawn' }, { t: 8, cell: 'ZZ99' }];
    const sv = await s5.call('tools/call', { name: 'save_track', arguments: { id: 't1', points: pts, interval: 2, seen: [{ t: 4, who: 'enemy', cells: [cellAt(1150, 250)] }] } });
    const svj = jsonOf(toolText(sv)), tf = path.join(dir5, 'track', 't1.json');
    check(!sv.result.isError && svj.points === 4 && svj.rejected.length === 1 && fs.existsSync(tf), '(D147-4) save_track: 升目を座標にして保存し、読めない升目ははじく', toolText(sv).slice(0, 160));
    const tj = JSON.parse(fs.readFileSync(tf, 'utf8'));
    check(tj.points[0].zone === '自陣奥' && tj.points[2].zone === '敵陣' && tj.points[0].src === 'map_open' && tj.seen.length === 1, '(D147-5) save_track: 自分のリスポーン（黄色）から相手（青紫）への線で場所を決める', JSON.stringify(tj.points.map(p => p.zone)));
    check(svj.summary.deaths[0].t === 5 && svj.summary.moments.some(m => m.kind === 'down_but_forward') === false && svj.summary.time_in_zone['自陣奥'] > 0, '(D147-6) save_track: 要約にデスの場所と場所ごとの時間', JSON.stringify(svj.summary.deaths));
    // 人が直した点は、記録し直しても残る
    tj.points[1] = { ...tj.points[1], x: 900, y: 600, src: 'human', conf: 1 }; fs.writeFileSync(tf, JSON.stringify(tj));
    await s5.call('tools/call', { name: 'save_track', arguments: { id: 't1', points: pts.slice(0, 4), own_spawn: 'yellow' } });
    const tj2 = JSON.parse(fs.readFileSync(tf, 'utf8')), hp = tj2.points.find(p => p.t === 2);
    check(hp && hp.src === 'human' && hp.x === 900, '(D147-7) save_track: 人が直した点は、Claude が記録し直しても残る', JSON.stringify(hp));
    const gt = jsonOf(toolText(await s5.call('tools/call', { name: 'get_track', arguments: { id: 't1', points: true } })));
    check(gt.summary.human_points === 1 && gt.points.length === 4 && gt.points[0].length === 5, '(D147-8) get_track: 要約と点', JSON.stringify(gt.summary).slice(0, 120));
    const ga = jsonOf(toolText(await s5.call('tools/call', { name: 'get_analysis', arguments: { id: 't1' } })));
    check(ga.track_summary && ga.track_summary.points === 4, '(D147-9) get_analysis: 移動の記録があれば track_summary を付ける');
    // append: 前の点に足す（近い時刻は今回の点、人の点は残る）
    await s5.call('tools/call', { name: 'save_track', arguments: { id: 't1', append: true, points: [{ t: 7.2, cell: cellAt(700, 650), conf: 0.5 }, { t: 9, cell: cellAt(750, 600), conf: 0.5 }] } });
    const tj3 = JSON.parse(fs.readFileSync(tf, 'utf8'));
    check(tj3.points.length === 5 && tj3.points.some(p => p.t === 0 && p.src === 'map_open') && tj3.points.some(p => p.t === 2 && p.src === 'human') && !tj3.points.some(p => p.t === 7) && tj3.points.some(p => p.t === 9), '(D147-13) save_track append: 前の点に足し、近い時刻は今回の点に置き換える', JSON.stringify(tj3.points.map(p => [p.t, p.src])));
    // D147（2026-12-20）: 地図は同梱の WebP を ffmpeg で PNG にして使い、升目とリスポーン地点は同梱の meta.json（元の PNG から求めたもの）を使う
    if (ffmpegOk) {
      const sm3 = await s5.call('tools/call', { name: 'get_stage_map', arguments: { id: 't3' } }), sm3j = sm3.result.isError ? null : jsonOf(sm3.result.content[0].text);
      const m3 = fs.existsSync(path.join(dir5, 'maps', '18-SZ.json')) ? JSON.parse(fs.readFileSync(path.join(dir5, 'maps', '18-SZ.json'), 'utf8')) : null;
      check(sm3j && sm3j.key === '18-SZ' && fs.existsSync(path.join(dir5, 'maps', '18-SZ-MINI.png')) && m3 && m3.from === 'bundled' && sm3j.spawn_cells.yellow && sm3j.spawn_cells.blue, '(D147-14) get_stage_map: 同梱の地図を PNG にして置き、同梱の升目とリスポーン地点を使う（ネットに取りに行かない）', sm3.result.isError ? toolText(sm3) : JSON.stringify(sm3j && sm3j.spawn_cells));
    } else console.log('SKIP (D147-14) ffmpeg が無い');
    // D147（2026-12-20）: 通れる床。保存のときに場外の推定点を床へ寄せ、Claude が根拠つきで通り道を書き足し・取り消しできる
    if (ffmpegOk) {
      const sv3 = await s5.call('tools/call', { name: 'save_track', arguments: { id: 't3', points: [{ t: 0, cell: 'D17', conf: 1, anchor: 'respawn' }, { t: 2, cell: 'A17', conf: 0.5 }, { t: 4, cell: 'E16', conf: 0.6 }] } });
      const sv3j = sv3.result.isError ? null : jsonOf(toolText(sv3)), t3 = sv3j ? JSON.parse(fs.readFileSync(path.join(dir5, 'track', 't3.json'), 'utf8')) : null;
      check(sv3j && sv3j.floor && sv3j.floor.snapped >= 1 && t3.points.find(p => p.t === 2).snapped && t3.points.find(p => p.t === 0).cell === 'D17', '(D147-15) save_track: 場外に置いた推定点は近くの床へ寄せ、リスポーンの点は動かさない', sv3.result.isError ? toolText(sv3) : JSON.stringify(sv3j.floor));
      const af = await s5.call('tools/call', { name: 'add_walk_fix', arguments: { id: 't3', t: 32, kind: 'rail', from: 'E16', to: 'K8', note: '0:32 のコマでインクレールに乗って中央へ' } });
      const afj = af.result.isError ? null : jsonOf(toolText(af)), wf = path.join(dir5, 'walk', '18-SZ.json');
      check(afj && afj.added.kind === 'rail' && afj.added.evidence.match === 't3' && afj.added.evidence.t === 32 && fs.existsSync(wf), '(D147-16) add_walk_fix: 根拠（試合・秒・メモ）つきで手元に書き足す', af.result.isError ? toolText(af) : '');
      const bad = await s5.call('tools/call', { name: 'add_walk_fix', arguments: { id: 't3', t: 1, kind: 'jump', note: 'x' } });
      check(bad.result.isError === true, '(D147-17) add_walk_fix: 升目が足りなければはじく');
      const rm = await s5.call('tools/call', { name: 'remove_walk_fix', arguments: { id: 't3', fix_id: afj ? afj.added.id : 'x', reason: '見直したら段差だった' } });
      const lw = jsonOf(toolText(await s5.call('tools/call', { name: 'list_walk_fixes', arguments: { id: 't3' } })));
      check(!rm.result.isError && lw.count === 1 && lw.active === 0 && lw.fixes[0].status === 'removed' && lw.fixes[0].removed_reason === '見直したら段差だった', '(D147-18) remove_walk_fix: 消さずに取り消しの印と理由を残す', JSON.stringify(lw).slice(0, 160));
    } else console.log('SKIP (D147-15〜18) ffmpeg が無い');
    // D147（自分で学ぶ）: ほかの記録の人の直しから読み違いの癖を学んで寄せ、確かな点のコマを景色の見本にして手がかりを出す
    if (ffmpegOk && vid5) {
      const wTrack = (id, pts) => fs.writeFileSync(path.join(dir5, 'track', `${id}.json`), JSON.stringify({ id, stage_key: '18-SZ', grid: smj3grid(), spawn: null, points: pts }));
      const smj3 = jsonOf((await s5.call('tools/call', { name: 'get_stage_map', arguments: { id: 't3' } })).result.content[0].text), smj3grid = () => smj3.grid;
      const at = c => { const L2 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', g3 = smj3.grid; return { x: g3.x0 + (L2.indexOf(c[0]) + 0.5) * 48, y: g3.y0 + (Number(c.slice(1)) - 0.5) * 48 }; };
      const o = at('H10'), q = at('K13');
      wTrack('h1', [{ t: 10, ...q, src: 'human', conf: 1, orig: { ...o, src: 'claude', conf: 0.5 } }]);
      wTrack('h2', [{ t: 30, ...q, src: 'human', conf: 1, orig: { ...o, src: 'claude', conf: 0.5 } }]);
      const sv4 = jsonOf(toolText(await s5.call('tools/call', { name: 'save_track', arguments: { id: 't3', points: [{ t: 0, cell: 'D17', conf: 1, anchor: 'respawn' }, { t: 6, cell: 'H10', conf: 0.6 }] } })));
      const t3b = JSON.parse(fs.readFileSync(path.join(dir5, 'track', 't3.json'), 'utf8')), p6 = t3b.points.find(p => p.t === 6);
      check(sv4.learned && sv4.learned.remap === 1 && sv4.learned.remapped_here === 1 && p6.remapped && p6.cell === 'K13', '(D147-19) save_track: ほかの記録で人が 2 回同じように直した升目の推定は、その場所へ寄せる', JSON.stringify(sv4.learned) + ' ' + JSON.stringify(p6));
      const lw2 = jsonOf(toolText(await s5.call('tools/call', { name: 'list_walk_fixes', arguments: { id: 't3' } })));
      const rid = lw2.learned && lw2.learned.remaps[0] && lw2.learned.remaps[0].id;
      await s5.call('tools/call', { name: 'remove_walk_fix', arguments: { id: 't3', fix_id: rid || 'L-x', reason: '試しに取り消す' } });
      const lw3 = jsonOf(toolText(await s5.call('tools/call', { name: 'list_walk_fixes', arguments: { id: 't3' } })));
      check(rid && lw2.learned.remaps[0].evidence.length === 2 && lw3.learned.remaps.length === 0, '(D147-20) list_walk_fixes: 学んだことを根拠つきで見せ、remove_walk_fix で取り消せる', JSON.stringify(lw2.learned && lw2.learned.remaps));
      const tf5 = await s5.call('tools/call', { name: 'get_trace_frames', arguments: { id: 't1b', from: 0, to: 8, interval: 2 } });
      const tf5j = jsonOf(tf5.result.content[tf5.result.content.length - 1].text);
      check(!tf5.result.isError && tf5j.samples >= 1 && tf5j.hints.some(h => h.from.match === 't1' && h.score > 0.9) && !tf5j.hints.some(h => h.from.match === 't1b'), '(D147-21) get_trace_frames: ほかの試合の確かな点のコマを見本にして、似た景色のコマに升目の手がかりを付ける', JSON.stringify(tf5j.hints).slice(0, 200));
    }
    const gt2 = await s5.call('tools/call', { name: 'get_track', arguments: { id: 't2' } });
    check(gt2.result.isError === true && toolText(gt2).includes('まだありません'), '(D147-10) get_track: 記録の無い試合は作り方を返す');
    if (vid5) {
      const tf1 = await s5.call('tools/call', { name: 'get_trace_frames', arguments: { id: 't1', interval: 1, width: 320 } });
      const imgs = tf1.result.content.filter(c => c.type === 'image'), info = jsonOf(tf1.result.content[tf1.result.content.length - 1].text);
      const j0 = imgs[0] && Buffer.from(imgs[0].data, 'base64');
      check(!tf1.result.isError && imgs.length === 2 && j0[0] === 0xFF && j0[1] === 0xD8 && info.frames === 8 && info.next_from === null && tf1.result.content[0].text.includes('左上 0 秒') && tf1.result.content[2].text.includes('右下 7 秒'), '(D147-11) get_trace_frames: 8 秒を 1 秒おきに、2x2 のまとめ画像 2 枚', JSON.stringify(info) + ' ' + imgs.length);
      const tf2 = await s5.call('tools/call', { name: 'get_trace_frames', arguments: { id: 't1', from: 9 } });
      check(tf2.result.isError === true && toolText(tf2).includes('以降'), '(D147-12) get_trace_frames: 試合の終わりより後はエラー');
    } else console.log('SKIP (D147-11)(D147-12) get_trace_frames: ffmpeg が使えないので飛ばす');
  } catch (e) { check(false, '(例外5) ' + e.message, s5.stderr()); }
  finally { s5.stop(); fs.rmSync(dir5, { recursive: true, force: true }); fs.rmSync(vdir5, { recursive: true, force: true }); }
}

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

fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true });
if (fails) { console.log(`\n${fails} check(s) FAILED`); process.exit(1); }
console.log('\nALL PASSED');
process.exit(0);
