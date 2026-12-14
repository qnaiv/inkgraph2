#!/usr/bin/env node
// 食い違いをコマで確かめた結果を 1 行ずつ残す（InkGraph の検出・このスキルの読み取りを直す材料）。
// 書き先: <InkGraph の書き出し先>/coach/misses.jsonl（リポジトリの外。録画のパスは入れない）
// 残す: node misses.mjs add --id 試合id --t 123.4 --kind own_kill --wrong inkgraph|skill|both --saw "画面の下に〈名前〉をたおした! が出ていた"
// 見る: node misses.mjs list     （種類・間違えた側ごとの数と、新しい 20 件）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportDir, args as parseArgs } from './lib.mjs';

export const KINDS = ['own_death', 'own_kill', 'special', 'lamp', 'count', 'holder', 'result'];
export const file = () => path.join(exportDir(), 'coach', 'misses.jsonl');
function main() {
  const a = parseArgs(), cmd = a._[0];
  if (cmd === 'add') {
    if (!KINDS.includes(a.kind) || !['inkgraph', 'skill', 'both'].includes(a.wrong) || !Number.isFinite(Number(a.t)) || !a.saw) { console.error(`--kind は ${KINDS.join('/')}、--wrong は inkgraph/skill/both、--t は秒、--saw は見たもの`); process.exit(2); }
    const row = { at: new Date().toISOString(), id: a.id || null, t: Number(a.t), kind: a.kind, slot: a.slot || null, wrong: a.wrong, saw: String(a.saw).slice(0, 300) };
    fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.appendFileSync(file(), JSON.stringify(row) + '\n'); console.log(JSON.stringify({ ok: true, file: file() }));
  } else if (cmd === 'list') {
    const rows = fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    const by = {}; for (const r of rows) { const k = `${r.kind}/${r.wrong}`; by[k] = (by[k] || 0) + 1; }
    console.log(JSON.stringify({ file: file(), total: rows.length, by, recent: rows.slice(-20) }, null, 1));
  } else { console.error('使い方: node misses.mjs add ... / node misses.mjs list'); process.exit(2); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
