// live_older_match_check.mjs: 次の試合が始まったあとで前の試合の保存が終わっても、ライブ画面の今の試合の数字を上書きしないことを確かめる。
// 解析は動かさず、Session.start を差し替えてライブ画面のコールバックを直接呼ぶ。ビルド済みの画面を使う（DIST で出力先、CHROME でブラウザを指定できる）。
import { chromium } from 'playwright-core';
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http';

let fails = 0; const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); if (!ok) fails++; };
const DIST = path.resolve(process.env.DIST || path.join(import.meta.dirname, '..', 'dist'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
const srv = http.createServer((req, res) => {
  const p = path.join(DIST, decodeURIComponent(req.url.split('?')[0]));
  const file = p.endsWith(path.sep) ? path.join(p, 'index.html') : p;
  if (!file.startsWith(DIST) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
try {
  const page = await browser.newPage();
  await page.route('https://fonts.**/**', route => route.abort());
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${srv.address().port}/#live`);
  await page.waitForFunction(() => window.inkgraph?.Session && document.querySelector('#start'));
  await page.evaluate(() => { window.inkgraph.Session.prototype.start = async function () { window.__cb = this.cb; }; document.querySelector('#start').click(); });
  await page.waitForFunction(() => window.__cb);

  const emit = (...types) => page.evaluate(ts => ts.forEach(type => window.__cb.event({ type, t: 10 })), types);
  const save = id => page.evaluate(id => window.__cb.match({ id, battle: [0, 200], squid_down: {}, own_deaths: [], own_kills: [], special: [], tower_series: [], result_screen: {} }), id);
  const view = () => page.evaluate(() => ({ k: document.querySelector('#k').textContent, d: document.querySelector('#d').textContent, badge: document.querySelector('#live-count-badge').textContent, state: document.querySelector('#state').textContent }));

  await emit('battle_start', 'own_kill', 'own_death', 'battle_end', 'battle_start', 'own_death');
  await save('first');
  let v = await view();
  check(v.k === '0' && v.d === '1' && v.badge === '速報' && v.state !== '保存しました', '(1) 2 試合目の途中で 1 試合目が保存されても、今の数字と状態はそのまま', JSON.stringify(v));
  await emit('own_death', 'own_kill');
  v = await view();
  check(v.k === '1' && v.d === '2', '(2) その後の検出は今の試合の数に足される', JSON.stringify(v));

  await emit('battle_end'); await save('second');
  v = await view();
  check(v.k === '0' && v.d === '0' && v.badge === '確定' && v.state === '保存しました', '(3) 今の試合の保存では確定値に直る', JSON.stringify(v));

  await emit('battle_start', 'own_kill'); await save('third'); // 停止すると battle_end なしで保存される
  v = await view();
  check(v.k === '0' && v.badge === '確定', '(4) 試合中に停止して保存した場合も確定値に直る', JSON.stringify(v));
  check(!errors.length, '(5) 画面のエラーなし', errors.join(' / '));
} finally {
  await browser.close(); srv.close();
}
process.exit(fails ? 1 : 0);
