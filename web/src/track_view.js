// D147: 試合の詳細の「移動」。Claude がコマから読んだ移動の記録（ai-export/track/<試合ID>.json）を、ステージ地図の上に線で描く。
// 線の色は人数差（緑＝有利・赤＝不利・白＝同数）。× デス・★ キル・◆ スペシャル。点はドラッグで直せる（直した点は人の点になり、Claude が記録し直しても残る）。
// 時刻のつまみは録画と連動する（デスクトップ版で録画がある試合）。
// 2026-12-20: 録画と連動するときは「ここまで」表示が既定。再生に合わせて軌跡がのび、デス・キル・スペシャルの印がその場所に付く（直後の 3 秒は大きく名前つき）。
import { ZONES, normalizeTrack, posAt, manAt, xyToCell, zoneAt, viewBoxFor, markPos, spreadMarks } from './track.js';
import { mss } from './analysis.js';
import { findPath, alongPath, pathPrefix } from './walk.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MAN_COLOR = { up: '#4ade80', down: '#f87171', even: '#e5e7eb' };
const ZONE_COLOR = { 自陣奥: '#2563eb', 自陣: '#60a5fa', 中央: '#a3a3a3', 敵陣: '#fb923c', 敵陣奥: '#dc2626' };
const MAN_JA = { up: '人数有利', down: '人数不利', even: '同数' };

/** 記録が無い試合に出す案内（デスクトップ版だけ） */
export const trackHintHTML = () => '<div class="muted" style="font-size:var(--fs-xs)">この試合の移動の記録はまだありません。Claude（AI 連携）に「この試合の移動を記録して」と頼むと、録画のコマから自分の位置を読んでここに出します（1 試合で数万トークン）。</div>';

/**
 * el に「移動」を描く。opts: { track, mapUrl, battleSec, alive, deaths, kills, specials, save(track)→Promise<{ok}>, seek(秒), }
 * opts.walk: 通れる床（walk.js の buildWalk）。あれば点と点を床だけを通る道でつなぎ、現在地もその道の上を動く
 * 戻り値: { setTime(秒) } … 録画の再生位置に合わせて呼ぶ
 */
export function mountTrackView(el, opts) {
  let track = opts.track;
  const g = track.grid, end = Math.max(1, opts.battleSec || (track.points.length ? track.points[track.points.length - 1].t : 1));
  const vb = viewBoxFor(track); // D147: 升目の範囲＋両リスポーン＋全部の点
  const deaths = opts.deaths || [], kills = opts.kills || [], specials = opts.specials || [];
  // 表示: upto＝いまの時刻まで（先の軌跡は薄く）／all＝試合全体／recent＝直近 15 秒
  let cur = 0, mode = opts.seek ? 'upto' : 'all', dragging = null, lastKey = '';

  el.innerHTML = `
    <div class="muted" style="font-size:var(--fs-xs);margin-bottom:4px">線の色: <span style="color:${MAN_COLOR.up}">■</span> 人数有利・<span style="color:${MAN_COLOR.down}">■</span> 人数不利・<span style="color:${MAN_COLOR.even}">■</span> 同数（Scanner の読み）。● ＝地図で見た点・直した点、○ ＝コマから推定した点（薄いほど自信なし）。赤い× デス・黄色い★ キル・紫の◆ スペシャル（起きた場所に付きます）。点はドラッグで直せます。</div>
    <svg class="track-map" viewBox="${vb.join(' ')}" style="width:100%;max-height:520px;background:#111;border-radius:6px;touch-action:none;user-select:none">
      ${opts.mapUrl ? `<image href="${esc(opts.mapUrl)}" x="0" y="0" width="1920" height="1080" preserveAspectRatio="none"/>` : ''}
      <g class="tv-spawn"></g><g class="tv-trail"></g><g class="tv-pts"></g><g class="tv-cur"></g><g class="tv-seen"></g><g class="tv-marks"></g>
    </svg>
    <div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">
      <input type="range" class="tv-slider" min="0" max="${end}" step="0.5" value="0" style="flex:1;min-width:200px">
      <span class="tv-now num" style="min-width:12em;font-size:var(--fs-xs)"></span>
      <select class="tv-mode input-sm" title="地図に出す範囲" style="font-size:var(--fs-xs)"><option value="upto">いまの時刻まで</option><option value="all">試合全体</option><option value="recent">直近15秒</option></select>
    </div>
    <svg class="tv-bands" viewBox="0 0 1000 34" preserveAspectRatio="none" style="width:100%;height:34px;margin-top:4px;cursor:pointer"><g class="tv-bands-bg"></g><line class="tv-play" x1="0" y1="0" x2="0" y2="34" stroke="#facc15" stroke-width="3"/></svg>
    <div class="muted" style="font-size:var(--fs-xs)">上の帯＝いた場所（<span style="color:${ZONE_COLOR['自陣奥']}">■</span> 自陣奥 → <span style="color:${ZONE_COLOR['敵陣奥']}">■</span> 敵陣奥）・下の帯＝人数差</div>
    <div class="tv-msg muted" style="font-size:var(--fs-xs);min-height:1.2em"></div>`;
  const svg = el.querySelector('.track-map'), $g = c => svg.querySelector(c), slider = el.querySelector('.tv-slider'), now = el.querySelector('.tv-now'), msg = el.querySelector('.tv-msg');
  const R = g.cell * 0.22;

  // 点と点の間の道（床だけを通る。床が無い・見つからないときは直線）
  const pathCache = new Map();
  const segPath = (a, b) => { if (!opts.walk) return null; const k = `${a.t}|${a.x},${a.y}|${b.x},${b.y}`; if (!pathCache.has(k)) pathCache.set(k, findPath(opts.walk, a, b)); return pathCache.get(k); };
  const linked = (a, b) => b.t - a.t <= 8 && !deaths.some(d => d > a.t && d < b.t);
  const polyAttr = (a, b) => { const p = segPath(a, b); return p ? p.map(q => `${q[0]},${q[1]}`).join(' ') : `${a.x},${a.y} ${b.x},${b.y}`; };
  /** 時刻 t の現在地（床の道の上）。道が無ければ posAt と同じ直線 */
  const curPos = t => {
    const ps = track.points, i = ps.findIndex(p => p.t >= t);
    if (i > 0 && opts.walk) { const a = ps[i - 1], b = ps[i]; if (linked(a, b) && b.t > a.t) { const p = segPath(a, b); if (p) { const q = alongPath(p, (t - a.t) / (b.t - a.t)); return { ...posAt(track, t, { deaths }), x: q.x, y: q.y }; } } }
    return posAt(track, t, { deaths });
  };
  // その時刻の出来事・点を出すか、薄く出すか（upto では先のものは出さない／薄くする）
  const shown = t => mode === 'all' || (mode === 'upto' ? t <= cur : (t <= cur && t >= cur - 15));
  const trailHTML = () => {
    const ps = track.points, out = [];
    for (let i = 1; i < ps.length; i++) {
      const a = ps[i - 1], b = ps[i];
      if (!linked(a, b)) continue;
      const future = !shown(b.t);
      if (future && mode !== 'upto') continue;
      const m = manAt(opts.alive, (a.t + b.t) / 2), col = m ? MAN_COLOR[m.man] : '#9ca3af', op = future ? 0.12 : 0.35 + 0.65 * Math.min(a.conf, b.conf);
      out.push(`<polyline points="${polyAttr(a, b)}" fill="none" stroke="${col}" stroke-opacity="${op.toFixed(2)}" stroke-width="${(g.cell * 0.14).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    return out.join('');
  };
  // 印: 丸い札に記号。直後 3 秒は大きく、名前つき
  const MARK = { death: { sym: '×', col: '#ef4444', ja: 'デス' }, kill: { sym: '★', col: '#eab308', ja: 'キル' }, special: { sym: '◆', col: '#a855f7', ja: 'スペシャル' } };
  // 印の場所は、全部の出来事についてはじめに一度だけ決める（重なる印は少しずらす。表示を切り替えても印が跳ねないように）
  let marks = [];
  const layoutMarks = () => {
    const raw = [['death', deaths], ['kill', kills], ['special', specials]].flatMap(([kind, ts]) => ts.map(t => ({ t, kind, ...(markPos(track, t, kind, deaths) || {}) })))
      .filter(m => Number.isFinite(m.x)).sort((a, b) => a.t - b.t);
    marks = spreadMarks(raw, g.cell * 0.9);
  };
  const markHTML = m => {
    const k = MARK[m.kind], fresh = cur >= m.t && cur - m.t <= 3, r = g.cell * (fresh ? 0.75 : 0.45);
    return `<g><title>${mss(m.t)} ${k.ja}</title><circle cx="${m.x}" cy="${m.y}" r="${r.toFixed(1)}" fill="${k.col}" stroke="#000" stroke-width="${(r * 0.15).toFixed(1)}"/>`
      + `<text x="${m.x}" y="${m.y}" text-anchor="middle" dominant-baseline="central" font-size="${(r * 1.3).toFixed(0)}" font-weight="700" fill="#fff">${k.sym}</text>`
      + (fresh ? `<text x="${m.x}" y="${(m.y - r * 1.5).toFixed(1)}" text-anchor="middle" font-size="${(g.cell * 0.6).toFixed(0)}" font-weight="700" fill="#fff" stroke="#000" stroke-width="${(g.cell * 0.1).toFixed(1)}" paint-order="stroke">${k.ja}</text>` : '') + '</g>';
  };
  // 起きたばかりの印（大きく名前つき）は最後に描いて、ほかの印より上に出す
  const marksHTML = () => { const vis = marks.filter(m => shown(m.t)), fresh = m => cur >= m.t && cur - m.t <= 3; return [...vis.filter(m => !fresh(m)), ...vis.filter(fresh)].map(markHTML).join(''); };
  // 時刻が動くたびに全部を描き直さないよう、見えるものが変わったときだけ描き直す
  const visKey = () => { if (mode === 'all') return 'all'; const c = ts => ts.filter(shown).length, fr = ts => ts.filter(t => cur >= t && cur - t <= 3).length;
    return [mode, track.points.filter(p => shown(p.t)).length, c(deaths), c(kills), c(specials), fr(deaths), fr(kills), fr(specials)].join(','); };
  const draw = () => {
    lastKey = visKey();
    const sp = track.spawn || {};
    $g('.tv-spawn').innerHTML = [['own', '#22c55e'], ['enemy', '#ef4444']].map(([k, c]) => (sp[k] ? `<circle cx="${sp[k].x}" cy="${sp[k].y}" r="${g.cell * 0.6}" fill="none" stroke="${c}" stroke-width="${g.cell * 0.12}"/>` : '')).join('');
    $g('.tv-trail').innerHTML = trailHTML();
    $g('.tv-marks').innerHTML = marksHTML();
    $g('.tv-pts').innerHTML = track.points.map((p, i) => {
      const future = !shown(p.t);
      if (future && mode !== 'upto') return '';
      const solid = p.src === 'human' || p.src === 'map_open', op = (future ? 0.12 : 0.3 + 0.7 * p.conf).toFixed(2);
      return `<circle data-i="${i}" cx="${p.x}" cy="${p.y}" r="${R}" fill="${solid ? '#fff' : 'transparent'}" fill-opacity="${op}" stroke="#fff" stroke-opacity="${op}" stroke-width="${R * 0.35}" style="cursor:grab"><title>${mss(p.t)} ${esc(p.cell || '')} ${esc(p.zone || '')}（${p.src === 'human' ? '直した点' : p.src === 'map_open' ? '地図で見た点' : `推定・自信 ${p.conf}`}）</title></circle>`;
    }).join('');
    drawCur();
  };
  // 地図を開いたときなどに見えた相手（赤）・味方（水色）。いまの時刻の前後 3 秒だけ
  const drawSeen = () => { $g('.tv-seen').innerHTML = (track.seen || []).filter(s => Math.abs(s.t - cur) <= 3).flatMap(s => s.cells.map(c => `<circle cx="${c.x}" cy="${c.y}" r="${R * 1.3}" fill="${s.who === 'ally' ? '#38bdf8' : '#f43f5e'}" fill-opacity="0.75"/>`)).join(''); };
  const drawCur = () => {
    drawSeen();
    const p = curPos(cur), m = manAt(opts.alive, cur);
    let tail = '';
    if (p && mode === 'upto') { // 最後の点から、いまの位置までの線（再生に合わせて床の道の上をのびる）
      const ps = track.points, i = ps.findIndex(q => q.t > cur), last = i > 0 ? ps[i - 1] : (i < 0 ? ps[ps.length - 1] : null), next = i > 0 ? ps[i] : null;
      if (last && cur - last.t <= 8 && !deaths.some(d => d > last.t && d < cur)) {
        const m2 = manAt(opts.alive, cur), sp = next && linked(last, next) ? segPath(last, next) : null;
        const pts = sp ? pathPrefix(sp, (cur - last.t) / (next.t - last.t)) : [[last.x, last.y], [p.x, p.y]];
        tail = `<polyline points="${pts.map(q => `${q[0]},${q[1]}`).join(' ')}" fill="none" stroke="${m2 ? MAN_COLOR[m2.man] : '#9ca3af'}" stroke-width="${(g.cell * 0.14).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
    $g('.tv-cur').innerHTML = tail + (p ? `<circle cx="${p.x}" cy="${p.y}" r="${R * 1.6}" fill="#facc15" stroke="#000" stroke-width="${R * 0.3}"/>` : '');
    now.textContent = `${mss(cur)}　${p && p.zone ? p.zone : '位置不明'}${m ? `　${m.own}対${m.enemy}（${MAN_JA[m.man]}）` : ''}`;
  };
  const drawBands = () => {
    const bands = el.querySelector('.tv-bands-bg'), x = t => (t / end * 1000).toFixed(1), parts = [];
    for (let t = 0; t < end; t += 1) {
      const p = posAt(track, t, { deaths }); if (p && p.zone) parts.push(`<rect x="${x(t)}" y="0" width="${(1000 / end + 0.3).toFixed(2)}" height="14" fill="${ZONE_COLOR[p.zone]}"/>`);
      const m = manAt(opts.alive, t); if (m) parts.push(`<rect x="${x(t)}" y="18" width="${(1000 / end + 0.3).toFixed(2)}" height="14" fill="${MAN_COLOR[m.man]}" fill-opacity="0.8"/>`);
    }
    bands.innerHTML = parts.join('');
  };
  const drawPlay = () => { const l = el.querySelector('.tv-play'), xx = (cur / end * 1000).toFixed(1); l.setAttribute('x1', xx); l.setAttribute('x2', xx); };

  const setTime = (t, fromUser) => { cur = Math.max(0, Math.min(end, t)); slider.value = String(cur); if (visKey() !== lastKey) draw(); else drawCur(); drawPlay(); if (fromUser && opts.seek) opts.seek(cur); };
  slider.addEventListener('input', () => setTime(parseFloat(slider.value), true));
  const modeSel = el.querySelector('.tv-mode'); modeSel.value = mode;
  modeSel.addEventListener('change', e => { mode = e.target.value; draw(); });
  el.querySelector('.tv-bands').addEventListener('click', e => { const r = e.currentTarget.getBoundingClientRect(); setTime((e.clientX - r.left) / r.width * end, true); });

  // 点のドラッグ → 人の点として保存
  const toSvg = e => { const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  svg.addEventListener('pointerdown', e => { const c = e.target.closest('circle[data-i]'); if (!c) return; dragging = { i: Number(c.dataset.i), el: c }; svg.setPointerCapture(e.pointerId); setTime(track.points[dragging.i].t, true); e.preventDefault(); });
  svg.addEventListener('pointermove', e => { if (!dragging) return; const p = toSvg(e); dragging.el.setAttribute('cx', p.x); dragging.el.setAttribute('cy', p.y); });
  svg.addEventListener('pointerup', async e => {
    if (!dragging) return; const d = dragging; dragging = null;
    const p = toSvg(e), old = track.points[d.i];
    if (Math.hypot(p.x - old.x, p.y - old.y) < 3) return;
    const pts = track.points.slice(); pts[d.i] = { ...old, orig: old.orig || (old.src !== 'human' ? { x: old.x, y: old.y, src: old.src, conf: old.conf } : undefined), x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, src: 'human', conf: 1, cell: xyToCell(p.x, p.y, g), zone: zoneAt(p.x, p.y, track.spawn) };
    track = normalizeTrack({ ...track, points: pts, updated: new Date().toISOString() });
    layoutMarks(); draw(); drawBands();
    if (!opts.save) return;
    msg.textContent = '保存中…';
    const r = await opts.save(track).catch(err => ({ ok: false, reason: String(err && err.message || err) }));
    msg.textContent = r && r.ok ? `${mss(old.t)} の点を直して保存しました（次に Claude が記録し直しても残ります）` : `保存できませんでした: ${r && r.reason || ''}`;
  });

  layoutMarks(); draw(); drawBands(); drawPlay();
  return { setTime: t => { if (!dragging) setTime(t, false); } };
}
export { ZONES };
