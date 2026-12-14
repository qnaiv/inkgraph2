// D143: 録画 1 本を、InkGraph に取り込んだ sendou.ink の Scanner（scanner/dist/inkgraph-scanner.mjs）で読み直す。
// 試合中の読み取りは画面側（web/src/scanner_live.js）がしている。これは保存済みの録画を後から読み直すときだけ使う。
// 別の Node を入れなくてよいように、Electron 自身を Node として動かす（ELECTRON_RUN_AS_NODE=1）。node で直接動かしたときはその node を使う。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const first = list => list.find(p => fs.existsSync(p)) || null;
// 開発中はリポジトリの scanner/dist と web/public/scanner/assets、インストール版は resources/scanner と resources/web/scanner/assets
export const toolPath = () => first([path.join(HERE, 'inkgraph-scanner.mjs'), path.join(HERE, '..', '..', 'scanner', 'dist', 'inkgraph-scanner.mjs')]);
export const assetsDir = () => first([path.join(HERE, '..', 'web', 'scanner', 'assets'), path.join(HERE, '..', '..', 'web', 'public', 'scanner', 'assets'), path.join(HERE, '..', '..', 'web', 'dist', 'scanner', 'assets')]);

/** 読み取りの道具と資料がそろっているか */
export function checkScanner() {
  const tool = toolPath(), assets = assetsDir();
  if (!tool) return { ok: false, reason: 'Scanner の読み取りプログラムが見つかりません（開発中なら scanner で npm run build）' };
  if (!assets) return { ok: false, reason: 'Scanner のアイコン・文字の資料が見つかりません（web/public/scanner/assets）' };
  let source = null; try { source = JSON.parse(fs.readFileSync(path.join(assets, 'SOURCE.json'), 'utf8')); } catch { /* 無くても動く */ }
  return { ok: true, tool, assets, source };
}

/**
 * 録画 1 本を読む。
 * opts: ffmpeg（ffmpeg の実行ファイル）, fps, start, duration, timeoutMs, onProgress(秒)
 * 返り値: { ok, matches, deaths, stats, output, event_version } または { ok:false, reason }
 */
export function scanVideo(video, opts = {}) {
  const chk = checkScanner(); if (!chk.ok) return Promise.resolve(chk);
  if (!fs.existsSync(video)) return Promise.resolve({ ok: false, reason: `録画が見つかりません: ${video}` });
  const out = path.join(opts.workDir || path.dirname(video), `.inkgraph-scan-${process.pid}-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const args = [chk.tool, '--video', video, '--assets', chk.assets, '--out', out, '--ffmpeg', opts.ffmpeg || 'ffmpeg'];
  if (opts.fps) args.push('--fps', String(opts.fps));
  if (Number.isFinite(opts.start)) args.push('--start', String(opts.start));
  if (Number.isFinite(opts.duration)) args.push('--duration', String(opts.duration));
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  return new Promise(resolve => {
    let err = '', done = false, p;
    const fin = v => { if (done) return; done = true; clearTimeout(t); try { fs.rmSync(out, { force: true }); } catch { /* ignore */ } resolve(v); };
    try { p = spawn(process.execPath, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { return resolve({ ok: false, reason: e.message }); }
    const t = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } fin({ ok: false, reason: '時間内に終わりませんでした' }); }, opts.timeoutMs || 60 * 60 * 1000);
    p.stderr.on('data', d => {
      for (const l of String(d).split(/\r?\n/)) {
        if (!l.trim()) continue;
        try { const j = JSON.parse(l); if (Number.isFinite(j.progress)) { opts.onProgress?.(j.progress); continue; } } catch { /* 進み具合以外 */ }
        err += l + '\n';
      }
    });
    p.on('error', e => fin({ ok: false, reason: e.message }));
    p.on('close', code => {
      if (code !== 0) return fin({ ok: false, reason: `Scanner の読み取りが失敗しました（終了コード ${code}）: ${err.trim().split('\n').slice(-3).join(' / ')}` });
      try { fin({ ok: true, ...JSON.parse(fs.readFileSync(out, 'utf8')), source: chk.source }); } catch (e) { fin({ ok: false, reason: `読み取りの結果を読めません: ${e.message}` }); }
    });
  });
}
