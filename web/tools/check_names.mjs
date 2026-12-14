// check_names.mjs: スプラ3 のステージ名・ブキ名が、資料とコードで全件そろっているかを確かめる（依存ゼロ。node だけで動く）。
// 正: docs/SPLATOON3_REFERENCE.md（ゲーム内テキストの一覧）。
// 確かめること:
//   1) docs/knowledge/stages.md の一覧に、REFERENCE の 25 ステージが全部ある（余計なものも無い）
//   2) docs/knowledge/weapons.md の表に、REFERENCE の 160 ブキが全部ある（余計なものも無い）
//   3) web/src/stage_lib.js の STAGES に、25 ステージが全部ある
//   4) web/src/core/weapons.js の WEAPONS に、160 ブキが全部あり、種類も REFERENCE と同じ
//   5) ブキ辞書 docs/knowledge/weapons/*.md に、160 ブキが系統どおりに 1 回ずつあり、射程・塗りが決めた値になっている
//   6) ステージ辞書 docs/knowledge/stages/*.md に、25 ステージが 1 ファイルずつあり、5 ルールの行と出典がある
//   7) スペシャル辞書 docs/knowledge/specials/*.md に、weapons.md に出てくるスペシャルが 1 ファイルずつあり、概要・使い方・相手に使われたとき・出典がある（D139）
//   コードにだけある名前（スプラ2 の名前など）は WARN として出す（観測済みの見本に使われている名前があるため、消すかは人が決める）。
// 使い方: node web/tools/check_names.mjs   （失敗があると終了コード 1）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const norm = s => s.normalize('NFKC').replace(/\s+/g, '');
let fails = 0, warns = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const warn = (name, extra) => { console.log(`WARN ${name} - ${extra}`); warns++; };
const diff = (want, have) => { const h = new Set(have.map(norm)), w = new Set(want.map(norm)); return { missing: want.filter(x => !h.has(norm(x))), extra: have.filter(x => !w.has(norm(x))) }; };
const show = a => a.length ? a.join('、') : 'なし';

// --- REFERENCE（正）を読む ---
const ref = read('docs/SPLATOON3_REFERENCE.md');
const section = (title) => { const i = ref.indexOf(title); if (i < 0) throw new Error(`REFERENCE に「${title}」が無い`); const rest = ref.slice(i + title.length); const j = rest.search(/\n## /); return j < 0 ? rest : rest.slice(0, j); };
const items = (txt) => [...txt.matchAll(/^- (.+?)(?:\s+←.*)?$/gm)].map(m => m[1].trim());
const REF_STAGES = items(section('## 対戦ステージ'));
const REF_WEAPONS = {}; // 種類 → 名前
for (const m of section('## 対戦で選べるメインブキ').matchAll(/### (\S+?)\((\d+)\)\n([\s\S]*?)(?=\n### |$)/g)) {
  const names = items(m[3]); REF_WEAPONS[m[1]] = names;
  check(names.length === +m[2], `REFERENCE: ${m[1]} の数が見出しの (${m[2]}) と合う`, `${names.length}`);
}
const REF_ALL = Object.values(REF_WEAPONS).flat();
check(REF_STAGES.length === 25, 'REFERENCE: ステージが 25', `${REF_STAGES.length}`);
check(REF_ALL.length === 160, 'REFERENCE: メインブキが 160', `${REF_ALL.length}`);

// --- 1) stages.md ---
const stagesMd = read('docs/knowledge/stages.md');
const sec1 = stagesMd.slice(stagesMd.indexOf('## 1.'), stagesMd.indexOf('## 2.'));
const MD_STAGES = [...sec1.matchAll(/^\| \d+ \| ([^|]+?) \|/gm)].map(m => m[1].trim());
{ const d = diff(REF_STAGES, MD_STAGES); check(!d.missing.length && !d.extra.length, 'stages.md の一覧が REFERENCE の 25 ステージと一致', `足りない: ${show(d.missing)} / 余計: ${show(d.extra)}`); }
for (const [h, title] of [['## 2.', 'ガチエリア'], ['## 3.', 'ガチヤグラ'], ['## 4.', 'ガチホコ'], ['## 5.', 'ガチアサリ']]) {
  const i = stagesMd.indexOf(h); const body = stagesMd.slice(i, stagesMd.indexOf('\n## ', i + 3));
  const names = [...body.matchAll(/^\| ([^|]+?) \|/gm)].map(m => m[1].trim()).filter(n => n !== 'ステージ' && !/^-+$/.test(n));
  const d = diff(REF_STAGES, names);
  check(!d.missing.length && !d.extra.length, `stages.md の${title}の表に 25 ステージが全部ある`, `足りない: ${show(d.missing)} / 余計: ${show(d.extra)}`);
}

// --- 2) weapons.md ---
const wMd = read('docs/knowledge/weapons.md');
const MD_WEAPONS = {};
for (const m of wMd.matchAll(/^## (\S+?)（(\d+)）\n([\s\S]*?)(?=\n## |(?![\s\S]))/gm)) {
  if (!(m[1] in REF_WEAPONS)) continue;
  MD_WEAPONS[m[1]] = [...m[3].matchAll(/^\| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \|/gm)].map(x => x[1].trim()).filter(n => n !== 'ブキ' && !/^-+$/.test(n));
}
for (const t of Object.keys(REF_WEAPONS)) {
  const d = diff(REF_WEAPONS[t], MD_WEAPONS[t] || []);
  check(!d.missing.length && !d.extra.length, `weapons.md の${t}が REFERENCE と一致`, `足りない: ${show(d.missing)} / 余計: ${show(d.extra)}`);
}
{ const rows = [...wMd.matchAll(/^\| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \|/gm)].filter(x => REF_ALL.map(norm).includes(norm(x[1].trim())));
  const blank = rows.filter(x => !x[2].trim() || !x[3].trim() || /未確認/.test(x[2] + x[3])).map(x => x[1].trim());
  check(!blank.length, 'weapons.md: 全ブキにサブとスペシャルが書いてある', `空き: ${show(blank)}`); }

// --- 3) stage_lib.js の STAGES（ブラウザ用の import を含むので、配列の文字だけ読む） ---
const libSrc = read('web/src/stage_lib.js');
const sm = libSrc.match(/export const STAGES = \[([^\]]*)\]/);
const CODE_STAGES = sm ? [...sm[1].matchAll(/'([^']+)'/g)].map(m => m[1]) : [];
{ const d = diff(REF_STAGES, CODE_STAGES); check(sm && !d.missing.length, 'stage_lib.js の STAGES に 25 ステージが全部ある', `足りない: ${show(d.missing)}`); if (d.extra.length) warn('stage_lib.js にだけあるステージ名', show(d.extra)); }

// --- 4) weapons.js の WEAPONS ---
const { WEAPONS } = await import(pathToFileURL(path.join(ROOT, 'web/src/core/weapons.js')).href);
for (const t of Object.keys(REF_WEAPONS)) {
  const d = diff(REF_WEAPONS[t], WEAPONS[t] || []);
  check(!d.missing.length, `weapons.js の${t}に REFERENCE のブキが全部ある`, `足りない: ${show(d.missing)}`);
  const known = new Set(['ヒーローシューター レプリカ', 'オクタシューター レプリカ', 'PETシューター レプリカ'].map(norm));
  const extra = d.extra.filter(n => !known.has(norm(n)));
  if (extra.length) warn(`weapons.js の${t}にだけある名前（スプラ3 のデータに無い。消す前に観測済みの見本で使っていないか確かめる）`, show(extra));
}

// --- 5) ブキ辞書 ---
const dictDir = sub => path.join(ROOT, 'docs/knowledge', sub);
const dictFiles = sub => fs.existsSync(dictDir(sub)) ? fs.readdirSync(dictDir(sub)).filter(f => f.endsWith('.md')).sort() : [];
{
  const files = dictFiles('weapons');
  check(files.length === Object.keys(REF_WEAPONS).length, `ブキ辞書: 系統ごとに 1 ファイル（${Object.keys(REF_WEAPONS).length}）`, `${files.length}`);
  const seen = {}; const bad = [];
  for (const f of files) {
    const md = fs.readFileSync(path.join(dictDir('weapons'), f), 'utf8');
    const h = md.match(/^# (\S+?)（(\d+)）/m);
    if (!h || !(h[1] in REF_WEAPONS)) { check(false, `ブキ辞書 ${f}: 見出しが「# 系統名（数）」`, h ? h[1] : 'なし'); continue; }
    const rows = [...md.matchAll(/^\| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \|$/gm)].filter(r => r[1] !== 'ブキ' && !/^-+$/.test(r[1]));
    const names = rows.map(r => r[1].trim());
    const d = diff(REF_WEAPONS[h[1]], names);
    check(!d.missing.length && !d.extra.length && names.length === REF_WEAPONS[h[1]].length && +h[2] === names.length, `ブキ辞書 ${f}: ${h[1]}の ${REF_WEAPONS[h[1]].length} 種が 1 行ずつある`, `行数 ${names.length} / 足りない: ${show(d.missing)} / 余計: ${show(d.extra)}`);
    for (const r of rows) {
      if (!['短', '中', '長', '超長', '未確定'].includes(r[2].trim()) || !['強', '中', '弱', '未確定'].includes(r[3].trim()) || !/\[\d+\]/.test(r[6])) bad.push(`${r[1].trim()}（${r[2].trim()}/${r[3].trim()}）`);
    }
    for (const n of names) seen[norm(n)] = (seen[norm(n)] || 0) + 1;
  }
  check(!bad.length, 'ブキ辞書: 射程は 短/中/長/超長/未確定、塗りは 強/中/弱/未確定、出典の番号がある', `外れ: ${show(bad)}`);
  const dup = Object.entries(seen).filter(([, c]) => c > 1).map(([n]) => n);
  check(!dup.length && REF_ALL.every(n => seen[norm(n)] === 1), 'ブキ辞書: 160 ブキが全部 1 回ずつ', `重複: ${show(dup)}`);
}

// --- 6) ステージ辞書 ---
{
  const files = dictFiles('stages');
  const got = []; const bad = [];
  for (const f of files) {
    const md = fs.readFileSync(path.join(dictDir('stages'), f), 'utf8');
    const h = md.match(/^# (.+?)（/m);
    const name = h ? h[1].trim() : `(${f} の見出しなし)`; got.push(name);
    const rules = ['ナワバリバトル', 'ガチエリア', 'ガチヤグラ', 'ガチホコバトル', 'ガチアサリ'].filter(r => !new RegExp(`^\\| ${r} \\|`, 'm').test(md));
    if (rules.length || !/## 地形の特徴/.test(md) || !/## よく使う場所/.test(md) || !/## 出典\n[\s\S]*?^- \[1\]/m.test(md)) bad.push(`${f}（${rules.length ? '無いルール: ' + rules.join('・') : '見出しか出典が足りない'}）`);
  }
  const d = diff(REF_STAGES, got);
  check(files.length === 25 && !d.missing.length && !d.extra.length, 'ステージ辞書: 25 ステージが 1 ファイルずつある', `${files.length} ファイル / 足りない: ${show(d.missing)} / 余計: ${show(d.extra)}`);
  check(!bad.length, 'ステージ辞書: 各ファイルに 地形の特徴・5 ルールの考え方・よく使う場所・出典 がある', show(bad));
}

// --- 7) スペシャル辞書（D139）。スペシャルの一覧は weapons.md の 160 ブキの行から作る ---
{
  const firstRow = new Map(); // ブキ名 → 最初の表の行のスペシャル（後ろの表は別の中身のため）
  for (const x of wMd.matchAll(/^\| ([^|]+?) \| ([^|]+?) \| ([^|]+?) \|/gm)) { const w = norm(x[1].trim()); if (REF_ALL.map(norm).includes(w) && !firstRow.has(w)) firstRow.set(w, x[3].replace(/\s*※\d+/, '').trim()); }
  const wantSp = [...new Set(firstRow.values())];
  const files = dictFiles('specials');
  const got = []; const bad = [];
  for (const f of files) {
    const md = fs.readFileSync(path.join(dictDir('specials'), f), 'utf8');
    const h = md.match(/^# (.+?)（/m);
    got.push(h ? h[1].trim() : `(${f} の見出しなし)`);
    const miss = ['## 概要', '## 使い方', '## 相手に使われたとき', '## プレイヤー本人の経験則'].filter(x => !md.includes(x));
    if (miss.length || !/## 出典\n[\s\S]*?^- \[1\]/m.test(md)) bad.push(`${f}（${miss.length ? '無い見出し: ' + miss.join('・') : '出典が無い'}）`);
  }
  const d = diff(wantSp, got);
  check(files.length === wantSp.length && !d.missing.length && !d.extra.length, `スペシャル辞書: weapons.md の ${wantSp.length} スペシャルが 1 ファイルずつある`, `${files.length} ファイル / 足りない: ${show(d.missing)} / 余計: ${show(d.extra)}`);
  check(!bad.length, 'スペシャル辞書: 各ファイルに 概要・使い方・相手に使われたとき・プレイヤー本人の経験則・出典 がある', show(bad));
}

console.log(`--- ${fails ? 'FAIL' : 'OK'}: 失敗 ${fails} / 注意 ${warns} ---`);
process.exit(fails ? 1 : 0);
