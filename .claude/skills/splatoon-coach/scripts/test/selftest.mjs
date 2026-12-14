#!/usr/bin/env node
// スクリプトの自己テスト（実戦の録画は使わない）。画面の決まった場所に InkGraph の見本（タイマーのコロン・「やられた」・「たおした」）と
// ランプ・ゲージを描いた合成の録画を ffmpeg で作り、read_video.mjs が 録画→コマ→試合の区切り→デス・キル・スペシャル・人数 を読めるかを確かめる。
// 使い方: node test/selftest.mjs   （ffmpeg が要る。実戦の画面での精度は確かめない。それは compare.mjs で InkGraph の人が直した記録と比べる）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { findFfmpeg, loadCore, W, H } from '../lib.mjs';
import { readVideo, spans, stableCount, lampState, summaryText } from '../read_video.mjs';
import { compareMatch } from '../compare.mjs';

let fail = 0; const ok = (c, m) => { if (c) console.log('  ok', m); else { fail++; console.log('  NG', m); } };
const near = (a, b, tol = 1.5) => a != null && Math.abs(a - b) <= tol;

// --- 部品 ---
ok(JSON.stringify(spans([0, 0.5, 1, 3, 3.5], [1, 1, 1, 1, 1], { gap: 1 })) === '[[0,1],[3,3.5]]', 'spans: 切れ目で分ける');
ok(spans([0, 0.5, 1], [1, 0, 1], { gap: 1, min: 0.6 }).length === 1, 'spans: 短い切れ目はつなぐ');
ok(lampState(20, 0) === 'dead' && lampState(200, 0.5) === 'alive' && lampState(80, 0.01) === null, 'lampState');
ok(JSON.stringify(stableCount([[0, 100, 100], [1, 90, 100], [2, 90, 99], [3, 12, 99], [4, 89, 98], [5, 88, 98]]).map(r => r[1])) === '[100,90,90,90,89,88]', 'stableCount: 飛んだ読み（12）は捨てる');

// --- 合成の録画 ---
const { A, C } = await loadCore();
const FPS = 4, LEN = 165;
const hueRGB = { own: [255, 120, 0], enemy: [0, 90, 255] };
function paintTpl(buf, tpl, x0, y0) { for (let y = 0; y < tpl.h; y++) for (let x = 0; x < tpl.w; x++) { const v = tpl.bits[y * tpl.w + x] ? 255 : 0, i = ((y0 + y) * W + x0 + x) * 4; buf[i] = buf[i + 1] = buf[i + 2] = v; } }
function rect(buf, x0, y0, x1, y1, [r, g, b]) { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 4; buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; } }
function frameAt(t) {
  const buf = Buffer.alloc(W * H * 4); for (let i = 0; i < buf.length; i += 4) { buf[i] = buf[i + 1] = buf[i + 2] = 40; buf[i + 3] = 255; }
  const battle = t >= 5 && t < 130; if (!battle) return buf;
  paintTpl(buf, A.tpl.tpl_colon, 622, 36);
  C.SLOT_X.forEach((x, i) => { const dead = (i === 0 && t >= 40 && t < 48) || (i === 5 && t >= 60 && t < 68); rect(buf, x + 4, 18, x + 54, 72, dead ? [128, 128, 128] : i < 4 ? hueRGB.own : hueRGB.enemy); });
  if (t >= 40 && t < 45) { rect(buf, 15, 590, 100, 624, [0, 0, 0]); paintTpl(buf, A.tpl.tpl_signal_yarareta, 22, 594); }
  if (t >= 59 && t < 62) { rect(buf, 480, 650, 620, 690, [0, 0, 0]); paintTpl(buf, A.tpl.tpl_wotaoshita, 500, 660); }
  if (t >= 80 && t < 90) for (let y = 10; y < 150; y++) for (let x = 1115; x < 1260; x++) { const r = Math.hypot(x - 1115 - 75, y - 10 - 72); if (r > 42 && r < 60) { const i = (y * W + x) * 4; buf[i] = buf[i + 1] = buf[i + 2] = 250; } }
  return buf;
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-selftest-')), video = path.join(dir, 'synthetic.mp4');
await new Promise((res, rej) => { const p = spawn(findFfmpeg(), ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', video], { stdio: ['pipe', 'ignore', 'inherit'] });
  p.on('close', c => c === 0 ? res() : rej(new Error('ffmpeg で合成の録画を作れませんでした'))); p.on('error', rej);
  (async () => { for (let i = 0; i < LEN * FPS; i++) { if (!p.stdin.write(frameAt(i / FPS))) await new Promise(r => p.stdin.once('drain', r)); } p.stdin.end(); })(); });
console.log('合成の録画:', video);

const list = await readVideo(video, { fps: 2 });
ok(list.length === 1, `試合を 1 件に区切る（${list.length}）`);
const m = list[0] || {};
ok(m.battle && near(m.battle.start_video, 5, 0.6), `バトル開始 ≈5 秒（${m.battle && m.battle.start_video}）`);
ok(m.own_deaths && m.own_deaths.length === 1 && near(m.own_deaths[0].t, 35) && m.own_deaths[0].sure, `自分のデス 1 回・35 秒・2 つの印（${JSON.stringify(m.own_deaths)}）`);
ok(m.own_kills && m.own_kills.length === 1 && near(m.own_kills[0], 54), `自分のキル 1 回・54 秒（${JSON.stringify(m.own_kills)}）`);
ok(m.lamps && m.lamps.R1.length === 1 && near(m.lamps.R1[0][0], 55) && m.lamps.L1.length === 0, `相手 R1 が 55 秒に落ちる・味方 L1 は落ちない（${JSON.stringify(m.lamps && m.lamps.R1)}）`);
ok(m.specials && m.specials.length === 1 && near(m.specials[0].ready, 75) && m.specials[0].outcome === 'used', `スペシャル 75 秒に溜まり発動（${JSON.stringify(m.specials)}）`);
const al = (m.alive || []).find(x => near(x[0], 58, 1.1)); ok(al && al[1] === 4 && al[2] === 3, `58 秒の人数 4v3（${JSON.stringify(al)}）`);
const txt = summaryText(video, list); ok(/自分のデス 1/.test(txt) && txt.split('\n').length < 60, '要約は短い');

// --- 突き合わせ（InkGraph の記録の形を真似る。L0 のデスを 2 秒ずらし、キルを 1 つ余分に） ---
const rec = { id: 'synthetic', rule: null, video: { path: video, battle_start_pos: 5.2 }, deaths: [37.5], kills: [54.2, 100], specials: [85], downs: { L0: [[37.5, 43]], L1: [], L2: [], L3: [], R0: [], R1: [[55, 63]], R2: [], R3: [] }, count_series: [], fix: 'none' };
const cmp = compareMatch(m, rec);
ok(cmp.items.some(x => x.kind === 'own_kill' && x.side === 'inkgraph_only' && near(x.t, 100.2, 0.1)), 'InkGraph にだけあるキル（記録の 100 秒＝読み取りの 100.2 秒）を食い違いに出す');
ok(cmp.items.filter(x => x.kind === 'own_death').length === 0, '2 秒ずれのデスは一致として扱う');
ok(cmp.agree.own_death === 1 && cmp.agree.own_kill === 1, `一致の数（${JSON.stringify(cmp.agree)}）`);

if (process.env.COACH_KEEP) console.log('残した: ' + dir); else fs.rmSync(dir, { recursive: true, force: true });
console.log(fail ? `NG ${fail} 件` : 'すべて ok'); process.exit(fail ? 1 : 0);
