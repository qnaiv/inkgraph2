// D143: 同梱 Scanner の試合中の読み取りが、デスクトップ版（app://）の中で動くかの確認。使い方: xvfb-run -a npx electron --no-sandbox tools/scanner_live_check.js
// 1) Worker（module）が app:// から起き、アイコン・文字・ステージの資料を欠けなく読める  2) キャプチャ相当の映像からコマを読み続ける（読んだコマ数・1 コマの時間）
// 3) 区間を指定して試合を組み立てる呼び出しが返る（映像は試合ではないので、試合は 0 件でよい）
const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inkgraph-scanner-live-'));
process.env.INKGRAPH_USER_DATA = path.join(tmp, 'ud'); process.env.INKGRAPH_VIDEO_DIR = path.join(tmp, 'videos');
const { app, BrowserWindow } = require('electron');
require('../main.js');
let fails = 0; const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  try {
    await sleep(4500); const w = BrowserWindow.getAllWindows()[0], js = c => w.webContents.executeJavaScript(c, true);
    check(await js(`location.protocol === 'app:' && !!window.inkgraph?.ScannerLive`), '(1) app:// で開き、ScannerLive がある');
    const r = await js(`(async () => {
      const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; const g = c.getContext('2d'); let n = 0;
      const draw = () => { g.fillStyle = 'hsl(' + (n++ * 7 % 360) + ',60%,40%)'; g.fillRect(0, 0, 1920, 1080); g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText('InkGraph ' + n, 200, 500); };
      draw(); setInterval(draw, 33);
      const v = document.createElement('video'); v.muted = true; v.srcObject = c.captureStream(30); await v.play();
      const t0 = performance.now(), status = [];
      const s = new window.inkgraph.ScannerLive(v, () => (performance.now() - t0) / 1000, { onStatus: x => status.push(x) });
      await s.start(); await new Promise(r => setTimeout(r, 10000));
      const stats = s.statsNow(); const out = await s.build(0, 60); await s.stop();
      return { status, stats, built: out && { output: out.output, event_version: out.event_version, sendou_commit: out.sendou_commit, matches: out.matches.length } };
    })()`);
    check(!r.status.some(x => x.level === 'error'), '(2) Worker が起き、資料が欠けていない', JSON.stringify(r.status));
    check(r.stats.read >= 5 && r.stats.errors === 0, '(3) 映像からコマを読み続ける', JSON.stringify(r.stats));
    check(r.built && r.built.output === 2 && /^[0-9a-f]{40}$/.test(r.built.sendou_commit || ''), '(4) 区間を指定して試合を組み立てられる', JSON.stringify(r.built));
  } catch (e) { check(false, '例外', e && e.stack || String(e)); }
  console.log(fails ? `${fails} 件の失敗` : 'すべて PASS');
  app.exit(fails ? 1 : 0);
});
