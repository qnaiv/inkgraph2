// InkGraph デスクトップ版（Electron）。Web 版（../web の dist）を app:// で読み込み、次の点だけ Web 版と違う:
//  - ウィンドウが最小化・他のウィンドウに隠れても、解析と録画が止まらない（バックグラウンドの間引きを切る）
//  - 試合ごとの録画を、保存先フォルダへ直接書く（メモリに溜めない・許可の確認なし）
const { app, BrowserWindow, protocol, net, ipcMain, dialog, session, powerSaveBlocker } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path'), fs = require('node:fs'), { pathToFileURL } = require('node:url'), { Readable } = require('node:stream');
const { writeZip } = require('./zip_store.js');
const { createUpdater } = require('./updater.js');
const { writeTruths } = require('./truth_store.js');

// バックグラウンドの間引きを切る（ウィンドウが隠れても setTimeout・映像の取り込みを止めない）
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

if (process.env.INKGRAPH_USER_DATA) app.setPath('userData', process.env.INKGRAPH_USER_DATA); // テスト用
const WEB = process.env.INKGRAPH_WEB || (app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'web', 'dist'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm' };
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'rec', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } } // 録画ファイルの再生（シーク用に Range を通す）
]);

let win = null;
const settingsPath = () => path.join(app.getPath('userData'), 'desktop-settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } };
const writeSettings = s => { try { fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 1)); } catch (e) { console.warn('settings write failed', e); } };
// 録画を保存したことのあるフォルダ（レビュー画面で録画を再生してよいフォルダ。ここに無いフォルダのファイルは配らない）
const knownDirs = () => new Set([...(readSettings().knownDirs || []), videoDir()].map(d => path.resolve(d)));
const addKnownDir = d => { const st = readSettings(), set = new Set((st.knownDirs || []).map(x => path.resolve(x))); set.add(path.resolve(d)); writeSettings({ ...st, knownDirs: [...set] }); };
const defaultDir = () => process.env.INKGRAPH_VIDEO_DIR || path.join(app.getPath('videos'), 'InkGraph');
const videoDir = () => readSettings().videoDir || defaultDir();

/** 同じ名前があれば (2) (3) を付けて、上書きしない */
function uniquePath(dir, name) {
  const ext = path.extname(name), base = path.basename(name, ext); let p = path.join(dir, name), i = 2;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}
const safeName = n => String(n).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 180);

// ---- 録画を、どのプレーヤーでもシークできる普通の MP4 にする（MediaRecorder の MP4 は断片化していて、シーク用の索引が無い）。ffmpeg（同梱）で、再エンコードせずに詰め替える ----
function ffmpegPath() { try { const p = process.env.INKGRAPH_FFMPEG || require('ffmpeg-static'); return p ? String(p).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep).replace('app.asar/', 'app.asar.unpacked/') : null; } catch { return null; } }
function remux(inp, out, ext, ss = 0) {
  return new Promise(res => {
    const ff = ffmpegPath(); if (!ff) return res(false);
    // ss > 0: 先頭を ss 秒だけ切る。入力側の -ss ＋ 再エンコードなし。直前のキーフレームから入れ、編集リストで、再生は ss 秒ちょうどから始まる（-avoid_negative_ts make_zero は、この切り出しを打ち消すので付けない）
    const args = ['-y', '-loglevel', 'error', '-fflags', '+genpts', ...(ss > 0 ? ['-ss', Number(ss).toFixed(3)] : []), '-i', inp, '-c', 'copy', ...(ss > 0 ? [] : ['-avoid_negative_ts', 'make_zero']), ...(ext === '.mp4' ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'webm']), out];
    let done = false; const fin = ok => { if (!done) { done = true; res(ok); } };
    try { const p = spawn(ff, args, { windowsHide: true, stdio: 'ignore' }); p.on('error', () => fin(false)); p.on('close', code => fin(code === 0 && fs.existsSync(out) && fs.statSync(out).size > 0)); } catch { fin(false); }
  });
}

// ---- 録画ファイルの書き込み（録画中は一時ファイル、試合が確定したら名前を付けて移す） ----
const recs = new Map(); let recSeq = 0;
ipcMain.handle('rec:open', async () => {
  const dir = videoDir(); fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `録画中_${Date.now()}_${recSeq}.webm.part`), id = ++recSeq;
  recs.set(id, { tmp, dir, stream: fs.createWriteStream(tmp), bytes: 0 }); addKnownDir(dir);
  return id;
});
ipcMain.handle('rec:write', (_e, id, buf) => new Promise((res, rej) => { const r = recs.get(id); if (!r) return rej(new Error('録画が開かれていません')); const b = Buffer.from(buf); r.bytes += b.length; r.stream.write(b, err => err ? rej(err) : res(r.bytes)); }));
const endStream = r => new Promise(res => r.stream.end(res));
ipcMain.handle('rec:close', async (_e, id, finalName, opts) => {
  const r = recs.get(id); if (!r) throw new Error('録画が開かれていません'); recs.delete(id); await endStream(r);
  const name = safeName(finalName), ext = path.extname(name).toLowerCase(), dest = uniquePath(r.dir, name), conv = dest + '.converting';
  let remuxed = false;
  if (await remux(r.tmp, conv, ext, Math.max(0, Number(opts && opts.ss) || 0))) { try { fs.renameSync(conv, dest); fs.unlinkSync(r.tmp); remuxed = true; } catch { /* 下で元のファイルを使う */ } }
  if (!remuxed) { try { fs.unlinkSync(conv); } catch { /* ignore */ } fs.renameSync(r.tmp, dest); }
  return { path: dest, folder: path.basename(r.dir), filename: path.basename(dest), bytes: fs.statSync(dest).size, remuxed, trimmed: remuxed && Number(opts && opts.ss) > 0 };
});
// 以前の録画（断片化したまま）を、シークできる形式に直す。許可したフォルダの .mp4/.webm だけ
ipcMain.handle('rec:repair', async (_e, file) => {
  const f = path.resolve(String(file)), ext = path.extname(f).toLowerCase();
  if (!/\.(mp4|webm)$/i.test(f) || !knownDirs().has(path.dirname(f)) || !fs.existsSync(f)) return { ok: false, reason: 'not-found' };
  const out = f + '.converting';
  if (!(await remux(f, out, ext))) { try { fs.unlinkSync(out); } catch { /* ignore */ } return { ok: false, reason: ffmpegPath() ? 'ffmpeg-failed' : 'no-ffmpeg' }; }
  fs.renameSync(out, f); return { ok: true, bytes: fs.statSync(f).size };
});
ipcMain.handle('rec:discard', async (_e, id) => { const r = recs.get(id); if (!r) return; recs.delete(id); await endStream(r); try { fs.unlinkSync(r.tmp); } catch { /* ignore */ } });
ipcMain.handle('desktop:version', () => require('electron').app.getVersion());
ipcMain.handle('desktop:get-dir', () => ({ dir: videoDir(), custom: !!readSettings().videoDir }));
ipcMain.handle('desktop:pick-dir', async () => {
  const r = await dialog.showOpenDialog(win, { title: '録画の保存先フォルダ', defaultPath: videoDir(), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  writeSettings({ ...readSettings(), videoDir: r.filePaths[0] }); return r.filePaths[0];
});
ipcMain.handle('desktop:open-dir', () => { const d = videoDir(); fs.mkdirSync(d, { recursive: true }); return require('electron').shell.openPath(d); });
// ウィンドウ状態（テスト・診断用）
// 要修正パック（AI に渡す zip）。録画はそのまま（無圧縮で）入れる。保存先は、保存ダイアログで選ぶ（INKGRAPH_PACK_OUT があればそのフォルダへ直接。テスト用）
ipcMain.handle('pack:write', async (e, { filename, entries }) => {
  const zipName = String(filename || 'ink-graph.zip').replace(/[\\/:*?"<>|]/g, '_');
  let out = null;
  if (process.env.INKGRAPH_PACK_OUT) out = path.join(process.env.INKGRAPH_PACK_OUT, zipName);
  else { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), zipName), filters: [{ name: 'ZIP', extensions: ['zip'] }] }); if (r.canceled || !r.filePath) return { ok: false, canceled: true }; out = r.filePath; }
  const known = knownDirs(), list = [];
  for (const it of entries || []) {
    const name = String(it.name || ''); if (!name || name.split('/').includes('..')) continue;
    if (it.path) { const f = path.resolve(String(it.path)); if (!/\.(mp4|webm)$/i.test(f) || !known.has(path.dirname(f)) || !fs.existsSync(f)) return { ok: false, reason: 'video-not-found', file: f }; list.push({ name, path: f }); }
    else list.push({ name, data: ArrayBuffer.isView(it.data) ? Buffer.from(it.data.buffer, it.data.byteOffset, it.data.byteLength) : String(it.data ?? '') });
  }
  try { const r = await writeZip(out, list, { onProgress: p => { try { e.sender.send('pack:progress', p); } catch { /* ignore */ } } }); return { ok: true, ...r }; }
  catch (err) { return { ok: false, reason: String(err && err.message || err) }; }
});
// AI 連携: 試合の要約（数値と時刻だけ）を userData/ai-export/ に書く。MCP サーバー（desktop/mcp/server.mjs）がここを読む。
// 書くのは records.json（試合ごとの record）と summary.json（既定の窓の要約）。画像・録画・検出用の信号は渡らない（record がそもそも持たない）。
const aiDir = () => process.env.INKGRAPH_AI_EXPORT_DIR || path.join(app.getPath('userData'), 'ai-export');
const mcpServerPath = () => (app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'server.mjs') : path.join(__dirname, 'mcp', 'server.mjs'));
const writeAtomic = (file, text) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
ipcMain.handle('export:write', (_e, payload) => {
  try {
    const { records, summary, truths } = payload || {};
    if (!Array.isArray(records) || !summary || typeof summary !== 'object') return { ok: false, reason: 'bad-payload' };
    const dir = aiDir(); fs.mkdirSync(dir, { recursive: true });
    writeAtomic(path.join(dir, 'records.json'), JSON.stringify(records));
    writeAtomic(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
    writeAtomic(path.join(dir, 'config.json'), JSON.stringify({ ffmpeg: ffmpegPath(), app_version: app.getVersion() })); // MCP の get_frames が、同梱の ffmpeg を見つけるため
    // D116: 修正済みの試合の正解データ（cues と人が確かめた時刻）。要修正パック（ZIP）なしで、MCP と回帰テストが読む
    const tr = Array.isArray(truths) ? writeTruths(path.join(dir, 'truth'), truths) : null;
    return { ok: true, dir, at: new Date().toISOString(), count: records.length, truths: tr ? tr.count : null };
  } catch (err) { return { ok: false, reason: String(err && err.message || err) }; }
});
ipcMain.handle('export:info', () => {
  const dir = aiDir(); let at = null, count = null;
  try { at = fs.statSync(path.join(dir, 'summary.json')).mtime.toISOString(); } catch { /* まだ書かれていない */ }
  try { count = JSON.parse(fs.readFileSync(path.join(dir, 'records.json'), 'utf8')).length; } catch { /* ignore */ }
  return { dir, at, count, mcpPath: mcpServerPath(), execPath: process.execPath };
});
ipcMain.handle('export:open-dir', () => { const d = aiDir(); fs.mkdirSync(d, { recursive: true }); return require('electron').shell.openPath(d); });
// D147: 移動の記録（ai-export/track/<試合ID>.json）。MCP の save_track が書き、アプリの「移動」で見て、人が点を直す。地図画像はアプリに同梱（MCP は PNG にしたものを ai-export/maps/ に置く）
const TRACK_ID_RE = /^[0-9A-Za-z_]{1,120}$/, MAP_KEY_RE = /^(\d|1\d|2[0-4])-(SZ|TC|RM|CB|TW)$/;
const trackPath = id => { const s = String(id).replace(/[^0-9A-Za-z]/g, '_'); return TRACK_ID_RE.test(s) ? path.join(aiDir(), 'track', `${s}.json`) : null; };
ipcMain.handle('track:read', (_e, id) => {
  const f = trackPath(id); if (!f) return { ok: false, reason: 'bad-id' };
  try { return { ok: true, track: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch (err) { return { ok: false, reason: err.code === 'ENOENT' ? 'none' : String(err.message || err) }; }
});
ipcMain.handle('track:write', (_e, id, track) => {
  const f = trackPath(id); if (!f || !track || !Array.isArray(track.points)) return { ok: false, reason: 'bad-payload' };
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); writeAtomic(f, JSON.stringify(track)); return { ok: true }; } catch (err) { return { ok: false, reason: String(err.message || err) }; }
});
// 地図は全ステージ分をアプリに同梱している（assets/stage-maps の WebP。sendou-ink/assets の planner-maps から作った。ネットには取りに行かない）
const stageMapsDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'stage-maps') : path.join(__dirname, '..', 'assets', 'stage-maps'));
// 通れる床（D147）: 同梱の walk.json・links.json と、手元の直し（ai-export/walk/<鍵>.json）。アプリは web/src/walk.js の buildWalk で重ねる
let walkBundle;
function walkDataOf(key) {
  if (walkBundle === undefined) { try { walkBundle = { walk: JSON.parse(fs.readFileSync(path.join(stageMapsDir(), 'walk.json'), 'utf8')), links: (() => { try { return JSON.parse(fs.readFileSync(path.join(stageMapsDir(), 'links.json'), 'utf8')).links || {}; } catch { return {}; } })() }; } catch { walkBundle = null; } }
  if (!walkBundle || !walkBundle.walk.maps || !walkBundle.walk.maps[key]) return null;
  let fixes = []; try { fixes = JSON.parse(fs.readFileSync(path.join(aiDir(), 'walk', `${key}.json`), 'utf8')).fixes || []; } catch { /* 直しはまだ無い */ }
  return { rle: walkBundle.walk.maps[key], links: walkBundle.links[key] || [], fixes };
}
// 記録の確かな点から学んだこと（web/src/learn.js、MCP と同じ）も足す。学べなくても地図は出す
const learnModPath = name => (app.isPackaged ? path.join(process.resourcesPath, 'mcp', name) : path.join(__dirname, '..', 'web', 'src', name));
async function walkWithLearned(key) {
  const wd = walkDataOf(key); if (!wd) return null;
  try {
    const W = await import(pathToFileURL(learnModPath('walk.js')).href), L = await import(pathToFileURL(learnModPath('learn.js')).href);
    const dir = path.join(aiDir(), 'track'), tracks = [];
    for (const f of (fs.existsSync(dir) ? fs.readdirSync(dir) : [])) { if (!f.endsWith('.json')) continue; try { const tr = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (tr.stage_key === key) tracks.push(tr); } catch { /* 飛ばす */ } }
    const sup = new Set(wd.fixes.filter(f => f.kind === 'suppress' || (String(f.id).startsWith('L-') && f.status === 'removed')).map(f => f.id));
    const learned = L.learnFromTracks(tracks, W.buildWalk(wd.rle, wd.links, wd.fixes), sup);
    return { ...wd, fixes: [...wd.fixes, ...learned.fixes], learned: learned.counts };
  } catch { return wd; }
}
ipcMain.handle('track:map', async (_e, key) => {
  if (!MAP_KEY_RE.test(String(key))) return { ok: false, reason: 'bad-key' };
  try {
    const webp = path.join(stageMapsDir(), `${key}-MINI.webp`);
    if (fs.existsSync(webp)) return { ok: true, dataUrl: 'data:image/webp;base64,' + fs.readFileSync(webp).toString('base64'), walk: await walkWithLearned(key) };
    const png = path.join(aiDir(), 'maps', `${key}-MINI.png`); // 同梱が無いときだけ、MCP が作った PNG を使う
    if (fs.existsSync(png)) return { ok: true, dataUrl: 'data:image/png;base64,' + fs.readFileSync(png).toString('base64') };
    return { ok: false, reason: 'no-map' };
  } catch (err) { return { ok: false, reason: String(err.message || err) }; }
});
ipcMain.handle('desktop:window', (_e, cmd) => { if (!win) return null; if (cmd === 'hide') win.hide(); else if (cmd === 'minimize') win.minimize(); else if (cmd === 'show') win.show(); else if (cmd === 'restore') win.restore(); return { visible: win.isVisible(), minimized: win.isMinimized() }; });

// ---- 自動アップデート（b21）。パッケージ版（インストーラー）だけ動く。録画中は確認・通知・再起動をしない ----
// INKGRAPH_UPDATE_TEST_URL: 開発起動でも、この URL（latest.yml のある場所）を見に行く。動作確認用（INKGRAPH_UPDATE_TEST_VERSION: 今の版とみなす値）
let updater = null;
function setupUpdater() {
  const testUrl = process.env.INKGRAPH_UPDATE_TEST_URL, enabled = app.isPackaged || !!testUrl;
  let autoUpdater = null;
  if (enabled) {
    ({ autoUpdater } = require('electron-updater'));
    if (testUrl) { autoUpdater.forceDevUpdateConfig = true; autoUpdater.setFeedURL({ provider: 'generic', url: testUrl }); if (process.env.INKGRAPH_UPDATE_TEST_VERSION) autoUpdater.currentVersion = process.env.INKGRAPH_UPDATE_TEST_VERSION; }
  }
  updater = createUpdater({
    autoUpdater, enabled,
    isRecording: () => recs.size > 0,
    send: st => { if (win && !win.isDestroyed()) win.webContents.send('update:status', st); },
    ...(process.env.INKGRAPH_UPDATE_FAST ? { firstMs: 500, everyMs: 3000, tickMs: 500 } : {})
  });
  if (testUrl && autoUpdater) autoUpdater.autoInstallOnAppQuit = false; // 動作確認では、終了時に本物のインストーラーを走らせない
  updater.start();
}
ipcMain.handle('update:state', () => (updater ? updater.getState() : { status: 'disabled', recording: false }));
ipcMain.handle('update:check', () => (updater ? updater.check(true) : { ok: false, reason: 'disabled' }));
ipcMain.handle('update:install', () => (updater ? updater.install() : { ok: false, reason: 'disabled' }));

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, title: 'InkGraph', backgroundColor: '#0f1020',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  win.setMenuBarVisibility(false);
  win.loadURL('app://inkgraph/index.html');
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  protocol.handle('app', req => {
    const u = new URL(req.url); let rel = decodeURIComponent(u.pathname); if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WEB, rel));
    if (!file.startsWith(path.normalize(WEB)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString()).then(r => new Response(r.body, { status: r.status, headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } }));
  });
  // rec://local/<フルパス> … 録画ファイルの再生。許可したフォルダ内の .mp4/.webm だけ。シークのため Range（206）を自前で返す
  protocol.handle('rec', req => {
    try {
      const file = path.resolve(decodeURIComponent(new URL(req.url).pathname.slice(1)));
      if (!/\.(mp4|webm)$/i.test(file) || !knownDirs().has(path.dirname(file)) || !fs.existsSync(file)) return new Response('not found', { status: 404 });
      const size = fs.statSync(file).size, type = MIME[path.extname(file).toLowerCase()] || (/\.webm$/i.test(file) ? 'video/webm' : 'video/mp4');
      const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes' }, range = req.headers.get('range'), m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (m[1] === '' && m[2] === '')) return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...base, 'Content-Length': String(size) } });
      let start = m[1] === '' ? Math.max(0, size - parseInt(m[2], 10)) : parseInt(m[1], 10), end = m[1] !== '' && m[2] !== '' ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
      if (!(start < size) || start > end) return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } });
      return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status: 206, headers: { ...base, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` } });
    } catch { return new Response('bad request', { status: 400 }); }
  });
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'fullscreen'].includes(perm)));
  powerSaveBlocker.start('prevent-display-sleep'); // 解析・録画中に画面・システムがスリープしない
  createWindow();
  setupUpdater();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
