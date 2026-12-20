// D143: 試合中のリアルタイム読み取り（同梱の sendou.ink Scanner）。
// キャプチャの <video> から、Scanner の検出器が欲しがるコマだけを ImageBitmap にして Worker（public/scanner/worker.js）へ渡す。
// 時刻はセッションの秒（Session.now()、試合の battle と同じ物差し）。試合を保存したら、その区間の ScannerMatch を記録（m.scanner）に付ける。
// InkGraph のこれまでの検出（worker.js）は、録画の開始・終了と試合の区切りのために、そのまま並べて動かす。
// License: AGPL-3.0-or-later（リポジトリの LICENSE）。
import { pickMatch } from './scanner_reading.js';

export const SCANNER_KEY = 'inkgraph.scanner';
const TICK_MS = 40;
/** これより短い間隔では、予定が来ていなくてもコマを渡さない（Scanner の最短の間隔 0.15 秒より少し短い） */
const MIN_GAP_S = 0.12;
/** 試合の保存のあと、結果画面の読みを待つ時間 */
const ATTACH_WAIT_MS = 45000;
const ATTACH_POLL_MS = 3000;

/** 設定: 既定はデスクトップ版でオン、ブラウザ版でオフ。localStorage に 'on' / 'off' */
export function scannerEnabled(isDesktop) {
  try { const v = localStorage.getItem(SCANNER_KEY); if (v === 'on') return true; if (v === 'off') return false; } catch { /* ignore */ }
  return !!isDesktop;
}
export function setScannerEnabled(on) { try { localStorage.setItem(SCANNER_KEY, on ? 'on' : 'off'); } catch { /* ignore */ } }

export class ScannerLive {
  /** @param {HTMLVideoElement} video  @param {() => number} now セッションの秒 */
  constructor(video, now, { assetsBase, onStatus } = {}) {
    this.video = video; this.now = now; this.onStatus = onStatus || (() => {});
    this.assetsBase = assetsBase || new URL('scanner/assets/', document.baseURI).href;
    this.workerUrl = new URL('scanner/worker.js', document.baseURI).href;
    this.busy = false; this.nextDue = 0; this.lastSent = -1; this.running = false; this.seq = 0; this.waits = new Map();
    this.stats = { sent: 0, read: 0, skipped: 0, ms: 0, events: 0, errors: 0, started: null, lastError: null };
  }
  async start() {
    this.worker = new Worker(this.workerUrl, { type: 'module', name: 'inkgraph-scanner' });
    this.worker.onmessage = e => this.onMsg(e.data);
    this.worker.onerror = e => { this.stats.errors++; this.stats.lastError = String(e.message || e); this.onStatus({ level: 'error', msg: `Scanner: 読み取りが止まりました（${this.stats.lastError}）` }); };
    const ready = new Promise((res, rej) => { this.readyWait = { res, rej }; });
    this.worker.postMessage({ type: 'init', assetsBase: this.assetsBase });
    const r = await ready;
    if (r.missingIcons?.length || r.missingAtlases?.length) this.onStatus({ level: 'error', msg: `Scanner: 足りない部品があります（${[...(r.missingIcons || []), ...(r.missingAtlases || [])].slice(0, 5).join(', ')}）` });
    this.running = true; this.stats.started = this.now(); this.loop();
    this.onStatus({ level: 'info', msg: 'Scanner: 試合中のリアルタイム読み取りを始めました' });
  }
  loop() {
    const gen = this.gen = (this.gen || 0) + 1;
    const tick = async () => {
      if (!this.running || this.gen !== gen) return;
      try { await this.maybeSend(); } catch (e) { this.stats.errors++; this.stats.lastError = String(e?.message || e); this.busy = false; }
      setTimeout(tick, TICK_MS);
    };
    tick();
  }
  async maybeSend() {
    if (this.busy || !this.worker) return;
    const t = this.now();
    if (t < this.nextDue || t - this.lastSent < MIN_GAP_S) return;
    const v = this.video; if (!v || v.readyState < 2 || !v.videoWidth) return;
    this.busy = true; this.lastSent = t;
    const bitmap = await createImageBitmap(v);
    this.stats.sent++;
    this.worker.postMessage({ type: 'frame', t, bitmap }, [bitmap]);
  }
  onMsg(m) {
    if (m.type === 'ready') { this.readyWait?.res(m); this.readyWait = null; }
    else if (m.type === 'ack') {
      this.busy = false; this.nextDue = Number.isFinite(m.nextDue) ? m.nextDue : this.now();
      if (m.read) { this.stats.read++; this.stats.ms += m.ms; } else this.stats.skipped++;
      this.stats.events = m.events;
    } else if (m.type === 'built') { const w = this.waits.get(m.id); if (w) { this.waits.delete(m.id); w(m.out); } }
    else if (m.type === 'error') {
      this.stats.errors++; this.stats.lastError = m.error;
      if (m.of === 'init') { this.readyWait?.rej(new Error(m.error)); this.readyWait = null; }
      if (m.of === 'frame') this.busy = false;
      if (m.of === 'build') { const w = this.waits.get(m.id); if (w) { this.waits.delete(m.id); w(null); } }
      console.warn('scanner worker error', m.error);
    }
  }
  build(from, to) {
    if (!this.worker) return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise(res => { this.waits.set(id, res); this.worker.postMessage({ type: 'build', id, from, to }); });
  }
  /** 区間（セッションの秒）に重なる試合を選ぶ。結果画面まで読めた試合が見つかるまで少し待つ */
  async matchFor(battle, { waitMs = ATTACH_WAIT_MS } = {}) {
    if (!Array.isArray(battle)) return null;
    const [b0, b1] = battle, from = b0 - 60, to = b1 + 120, deadline = Date.now() + waitMs;
    let out = null, pick = null;
    for (;;) {
      out = await this.build(from, to);
      pick = out ? pickMatch(out.matches, { battle_start_pos: b0, battle_sec: b1 - b0 }) : null;
      if ((pick && !pick.unbacked) || Date.now() >= deadline || !this.running || this.noWait) break;
      await new Promise(r => setTimeout(r, ATTACH_POLL_MS));
    }
    if (!out) return null;
    return {
      v: 1, read_by: 'live', at: new Date().toISOString(), output: out.output, event_version: out.event_version, sendou_commit: out.sendou_commit || null,
      battle_start: b0, match: pick ? pick.match : null, unbacked: pick ? pick.unbacked : null, other_matches: out.matches.length - (pick ? 1 : 0),
      deaths: out.deaths.filter(d => d.t >= b0 - 5 && d.t <= b1 + 10),
      stats: this.statsNow()
    };
  }
  statsNow() {
    const s = this.stats, up = s.started == null ? 0 : Math.max(1, this.now() - s.started);
    return { read: s.read, skipped: s.skipped, avg_ms: s.read ? Math.round(s.ms / s.read) : null, reads_per_s: Math.round((s.read / up) * 10) / 10, busy_share: Math.round((s.ms / 1000 / up) * 100) / 100, events: s.events, errors: s.errors };
  }
  /** 待っている試合の組み立てを、今ある読みで打ち切る（セッションを止めるとき） */
  cutWaits() { this.noWait = true; }
  async stop() {
    this.running = false; this.gen++;
    for (const w of this.waits.values()) w(null); this.waits.clear();
    this.worker?.terminate(); this.worker = null;
  }
}
