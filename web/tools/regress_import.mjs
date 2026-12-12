// regress_import.mjs: 正解データを、回帰テスト（動画なし）の fixtures に取り込む
// 使い方:
//   node tools/regress_import.mjs --from-export [フォルダ]   … D115: デスクトップ版が自動で書き出す正解データ（ZIP 不要）
//       フォルダを省くと INKGRAPH_AI_EXPORT_DIR か %APPDATA%/InkGraph/ai-export の中の truth/ を読む（ai-export か truth のどちらを渡してもよい）
//   node tools/regress_import.mjs <展開したフォルダ>          … 要修正パック（ZIP を展開したもの）。例: node tools/regress_import.mjs D:/splatoonAI/extracted
//   --dry … 書かずに、何を取り込むかだけ表示する
//   - 人が全件確認した試合（未確認の検出が 0）だけを取り込む。確認していない試合は正解が無いので飛ばす（書き出し側も同じ条件）
//   - fixtures/regress/<試合ID>/software.json … 解析に要る信号（cues など）と結果画面だけ。録画のパス・静止画・アイコンは入れない
//   - fixtures/regress/<試合ID>/truth.json   … 人が直した後のデス・キル・スペシャルの時刻（confirmed + misses）。書き出しからなら result（直した後のルール・ステージなど）も付く
//   - 取り込み後に `node tools/regress_check.mjs --update` で baseline.json を作り直す（精度が上がったときだけ）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP = ['id', 'battle', 'cues', 'team_hue', 'result_screen', 'match_type', 'source'];
const ID_RE = /^[0-9A-Za-z_]{1,120}$/;
const rj = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const sortEv = evs => evs.map(e => ({ kind: e.kind, t: e.t })).sort((a, b) => a.t - b.t);
const pick = sw => { const m = {}; for (const k of KEEP) if (sw[k] !== undefined) m[k] = sw[k]; if (m.source) m.source = { height: m.source.height }; return m; };

export const defaultExportDir = () => process.env.INKGRAPH_AI_EXPORT_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkGraph', 'ai-export');
/** ai-export か、その中の truth を渡されても、truth フォルダを返す */
export const truthDirOf = d => (fs.existsSync(path.join(d, 'index.json')) && !fs.existsSync(path.join(d, 'truth')) ? d : path.join(d, 'truth'));

/** 書き出し（ai-export/truth）から: [{ id, software, truth } | { id, skip }] */
export function itemsFromExport(dir) {
  const tdir = truthDirOf(dir), idx = path.join(tdir, 'index.json');
  if (!fs.existsSync(idx)) throw new Error(`正解データの一覧がありません: ${idx}\nデスクトップ版で要修正の試合を「修正済み」にすると書き出されます。`);
  const out = [];
  for (const row of rj(idx).matches || []) {
    const file = String(row.file || ''), id = file.replace(/\.json$/, '');
    if (!ID_RE.test(id) || file !== `${id}.json`) { out.push({ id: String(row.id), skip: 'ファイル名が不正' }); continue; }
    const t = rj(path.join(tdir, file));
    if (!t.software || !t.software.cues || !t.truth || !Array.isArray(t.truth.events)) { out.push({ id, skip: '中身が足りない' }); continue; }
    out.push({ id, software: pick(t.software), truth: { events: sortEv(t.truth.events), ...(t.truth.result ? { result: t.truth.result } : {}) } });
  }
  return out;
}

/** 要修正パック（展開済み）から */
export function itemsFromPack(root) {
  const out = [];
  for (const d of fs.readdirSync(path.join(root, 'matches')).sort()) {
    const dir = path.join(root, 'matches', d), sw = rj(path.join(dir, 'software.json')), df = rj(path.join(dir, 'diff.json'));
    if (df.unreviewed > 0) { out.push({ id: d, skip: '未確認あり' }); continue; }
    out.push({ id: d, software: pick(sw), truth: { events: sortEv([...df.confirmed, ...df.misses]) } });
  }
  return out;
}

/** fixtures に書く。返り値 { n, skipped } */
export function writeFixtures(items, out, { dry = false, log = console.log } = {}) {
  let n = 0, skipped = 0;
  for (const it of items) {
    if (it.skip) { skipped++; log(`skip（${it.skip}）`, it.id); continue; }
    if (!dry) {
      const o = path.join(out, it.id); fs.mkdirSync(o, { recursive: true });
      fs.writeFileSync(path.join(o, 'software.json'), JSON.stringify(it.software));
      fs.writeFileSync(path.join(o, 'truth.json'), JSON.stringify(it.truth, null, 1));
    }
    n++; log(dry ? '取り込み予定' : '取り込み', it.id, `(${it.truth.events.length} 件)`);
  }
  return { n, skipped };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2), dry = args.includes('--dry'), rest = args.filter(a => a !== '--dry');
  const fromExport = rest[0] === '--from-export';
  const src = fromExport ? (rest[1] || defaultExportDir()) : rest[0];
  if (!src) { console.error('使い方: node tools/regress_import.mjs --from-export [ai-export のフォルダ]  または  node tools/regress_import.mjs <展開したフォルダ>'); process.exit(2); }
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'regress');
  try {
    const items = fromExport ? itemsFromExport(src) : itemsFromPack(src);
    const { n, skipped } = writeFixtures(items, out, { dry });
    console.log(`${n} 試合を${dry ? '取り込む予定（--dry なので書いていない）' : '取り込み'}、${skipped} 試合を飛ばした → ${out}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
