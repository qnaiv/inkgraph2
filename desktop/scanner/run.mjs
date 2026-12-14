// D142: sendou.ink の Scanner を「別のプログラム」として動かし、録画 1 本の読みを JSON で受け取る。
// Scanner のコードはここに無い（AGPL-3.0 のコードを InkGraph に入れないため）。PC に置いた sendou.ink の checkout で、
//   1) pnpm scanner:scan-vod <録画> --tape <名前>   … 録画を読んでイベントを tape に書く
//   2) pnpm exec vite-node scripts/inkgraph/tape-to-matches.ts <tape>   … tape から試合（ScannerMatch）を組み立てる（scanner-bridge/）
// を順に動かし、2) の標準出力を返す。tape は sendou.ink の tests/tapes から InkGraph 側のフォルダへ移す（sendou.ink の中に残さない）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 開発中はリポジトリの scanner-bridge/、インストール版は resources/scanner-bridge/
const BRIDGE_SRC = [path.join(HERE, '..', '..', 'scanner-bridge', 'tape-to-matches.ts'), path.join(HERE, '..', 'scanner-bridge', 'tape-to-matches.ts')].find(p => fs.existsSync(p)) || path.join(HERE, '..', '..', 'scanner-bridge', 'tape-to-matches.ts');

/** pnpm の実行ファイル（Windows は pnpm.cmd） */
const pnpmCmd = () => (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');

/** sendou.ink の checkout か確かめる（scanner:scan-vod があること） */
export function checkSendou(dir) {
  const pj = path.join(dir || '', 'package.json');
  if (!dir || !fs.existsSync(pj)) return { ok: false, reason: `sendou.ink のフォルダが見つかりません: ${dir}` };
  let j; try { j = JSON.parse(fs.readFileSync(pj, 'utf8')); } catch (e) { return { ok: false, reason: `package.json を読めません: ${e.message}` }; }
  if (!j.scripts || !j.scripts['scanner:scan-vod']) return { ok: false, reason: 'このフォルダには scanner:scan-vod がありません（sendou.ink の checkout を指定してください）' };
  if (!fs.existsSync(path.join(dir, 'node_modules'))) return { ok: false, reason: 'sendou.ink の依存が入っていません（そのフォルダで pnpm install が要ります）' };
  let commit = null; try { commit = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(); } catch { /* git が無くても動かす */ }
  return { ok: true, commit };
}

/** 橋渡しのスクリプトを sendou.ink の scripts/inkgraph/ に置く（中身が同じなら何もしない） */
export function installBridge(dir) {
  const dst = path.join(dir, 'scripts', 'inkgraph', 'tape-to-matches.ts');
  const src = fs.readFileSync(BRIDGE_SRC);
  if (fs.existsSync(dst) && Buffer.compare(fs.readFileSync(dst), src) === 0) return dst;
  fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, src); return dst;
}

/** Windows では pnpm.cmd をシェル経由で起こすので、空白や日本語を含む引数を "" で囲む */
const quote = a => (process.platform === 'win32' && /[\s&()^%!"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
function run(cmd, args, { cwd, env, timeoutMs, onLine }) {
  args = args.map(quote);
  return new Promise(resolve => {
    let p, out = '', err = '', done = false;
    const fin = v => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    try { p = spawn(cmd, args, { cwd, env, windowsHide: true, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, out, err: e.message }); }
    const t = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } fin({ code: -1, out, err: err + '\n時間内に終わりませんでした' }); }, timeoutMs);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; if (onLine) for (const l of String(d).split(/\r?\n|\r/)) if (l.trim()) onLine(l.trim()); });
    p.on('error', e => fin({ code: -1, out, err: err + e.message }));
    p.on('close', code => fin({ code, out, err }));
  });
}

/**
 * 録画 1 本を Scanner で読む。
 * opts: sendou（checkout のフォルダ）, ffmpegDir（ffmpeg.exe のあるフォルダ。PATH の先頭に足す）, workDir（tape を置く InkGraph 側のフォルダ）,
 *       fps, start, duration（録画の一部だけ読むとき）, timeoutMs, onProgress
 * 返り値: { ok, bridge 出力, tape（workDir に移した tape のパス）, commit } または { ok:false, reason }
 */
export async function scanVideo(video, opts = {}) {
  const chk = checkSendou(opts.sendou); if (!chk.ok) return chk;
  if (!fs.existsSync(video)) return { ok: false, reason: `録画が見つかりません: ${video}` };
  installBridge(opts.sendou);
  const env = { ...process.env };
  if (opts.ffmpegDir) env.PATH = opts.ffmpegDir + path.delimiter + (env.PATH || '');
  // tape の名前は sendou の決まり（小文字・数字・ハイフン）。録画のパスから作る
  const name = 'inkgraph-' + crypto.createHash('sha1').update(path.resolve(video)).digest('hex').slice(0, 12);
  const tapeInSendou = path.join(opts.sendou, 'app', 'features', 'scanner', 'tests', 'tapes', `${name}.tape.jsonl`);
  const workDir = opts.workDir || path.join(path.dirname(video), '.scanner');
  fs.mkdirSync(workDir, { recursive: true });
  const csv = path.join(workDir, `${name}.csv`);
  const args = ['scanner:scan-vod', video, '--out', csv, '--tape', name];
  if (opts.fps) args.push('--fps', String(opts.fps));
  if (Number.isFinite(opts.start)) args.push('--start', String(opts.start));
  if (Number.isFinite(opts.duration)) args.push('--duration', String(opts.duration));
  const timeoutMs = opts.timeoutMs || 60 * 60 * 1000;
  const scan = await run(pnpmCmd(), args, { cwd: opts.sendou, env, timeoutMs, onLine: opts.onProgress });
  if (scan.code !== 0 || !fs.existsSync(tapeInSendou)) return { ok: false, reason: `Scanner の読み取りが失敗しました（終了コード ${scan.code}）: ${scan.err.trim().split('\n').slice(-3).join(' / ')}` };
  const tape = path.join(workDir, `${name}.tape.jsonl`);
  fs.copyFileSync(tapeInSendou, tape); fs.rmSync(tapeInSendou, { force: true });
  const b = await run(pnpmCmd(), ['exec', 'vite-node', 'scripts/inkgraph/tape-to-matches.ts', tape], { cwd: opts.sendou, env: { ...env, TZ: 'UTC' }, timeoutMs: 5 * 60 * 1000 });
  if (b.code !== 0) return { ok: false, reason: `試合の組み立てが失敗しました: ${b.err.trim().split('\n').slice(-3).join(' / ')}` };
  let out; try { out = JSON.parse(b.out.slice(b.out.indexOf('{'))); } catch (e) { return { ok: false, reason: `橋渡しの出力を読めません: ${e.message}` }; }
  return { ok: true, ...out, tape, csv, commit: chk.commit };
}
