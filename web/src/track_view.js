// D147: 試合の詳細の「移動」。Claude がコマから読んだ移動の記録（ai-export/track/<試合ID>.json）を、ステージ地図の上に線で描く。
// 線の色は人数差（緑＝有利・赤＝不利・白＝同数）。× デス・★ キル・◆ スペシャル。点はドラッグで直せる（直した点は人の点になり、Claude が記録し直しても残る）。
// 時刻のつまみは録画と連動する（デスクトップ版で録画がある試合）。
import { ZONES, normalizeTrack, posAt, manAt, xyToCell, zoneAt, viewBoxFor } from './track.js';
import { mss } from './analysis.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MAN_COLOR = { up: '#4ade80', down: '#f87171', even: '#e5e7eb' };
const ZONE_COLOR = { 自陣奥: '#2563eb', 自陣: '#60a5fa', 中央: '#a3a3a3', 敵陣: '#fb923c', 敵陣奥: '#dc2626' };
const MAN_JA = { up: '人数有利', down: '人数不利', even: '同数' };

/** 記録が無い試合に出す案内（デスクトップ版だけ） */
export const trackHintHTML = () => '<div class="muted" style="font-size:var(--fs-xs)">この試合の移動の記録はまだありません。Claude（AI 連携）に「この試合の移動を記録して」と頼むと、録画のコマから自分の位置を読んでここに出します（1 試合で数万トークン）。</div>';

/**
 * el に「移動」を描く。opts: { track, mapUrl, battleSec, alive, deaths, kills, specials, save(track)→Promise<{ok}>, seek(秒), }
 * 戻り値: { setTime(秒) } … 録画の再生位置に合わせて呼ぶ
 */
export function mountTrackView(el, opts) {
  let track = opts.track;
  const g = track.grid, end = Math.max(1, opts.battleSec || (track.points.length ? track.points[track.points.length - 1].t : 1));
  const vb = viewBoxFor(track); // D147: 升目の範囲＋両リスポーン＋全部の点
  const deaths = opts.deaths || [], kills = opts.kills || [], specials = opts.specials || [];
  let cur = 0, recentOnly = false, dragging = null;

  el.innerHTML = `
    <div class="muted" style="font-size:var(--fs-xs);margin-bottom:4px">線の色: <span style="color:${MAN_COLOR.up}">■</span> 人数有利・<span style="color:${MAN_COLOR.down}">■</span> 人数不利・<span style="color:${MAN_COLOR.even}">■</span> 同数（Scanner の読み）。● ＝地図で見た点・直した点、○ ＝コマから推定した点（薄いほど自信なし）。× デス・★ キル・◆ スペシャル。点はドラッグで直せます。</div>
    <svg class="track-map" viewBox="${vb.join(' ')}" style="width:100%;max-height:520px;background:#111;border-radius:6px;touch-action:none;user-select:none">
      ${opts.mapUrl ? `<image href="${esc(opts.mapUrl)}" x="0" y="0" width="1920" height="1080" preserveAspectRatio="none"/>` : ''}
      <g class="tv-spawn"></g><g class="tv-trail"></g><g class="tv-marks"></g><g class="tv-seen"></g><g class="tv-pts"></g><g class="tv-cur"></g>
    </svg>
    <div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">
      <input type="range" class="tv-slider" min="0" max="${end}" step="0.5" value="0" style="flex:1;min-width:200px">
      <span class="tv-now num" style="min-width:12em;font-size:var(--fs-xs)"></span>
      <label class="muted" style="font-size:var(--fs-xs);display:inline-flex;gap:4px;align-items:center"><input type="checkbox" class="tv-recent"> 直近15秒だけ</label>
    </div>
    <svg class="tv-bands" viewBox="0 0 1000 34" preserveAspectRatio="none" style="width:100%;height:34px;margin-top:4px;cursor:pointer"></svg>
    <div class="muted" style="font-size:var(--fs-xs)">上の帯＝いた場所（<span style="color:${ZONE_COLOR['自陣奥']}">■</span> 自陣奥 → <span style="color:${ZONE_COLOR['敵陣奥']}">■</span> 敵陣奥）・下の帯＝人数差</div>
    <div class="tv-msg muted" style="font-size:var(--fs-xs);min-height:1.2em"></div>`;
  const svg = el.querySelector('.track-map'), $g = c => svg.querySelector(c), slider = el.querySelector('.tv-slider'), now = el.querySelector('.tv-now'), msg = el.querySelector('.tv-msg');
  const R = g.cell * 0.22;

  const trailHTML = () => {
    const ps = track.points, out = [];
    for (let i = 1; i < ps.length; i++) {
      const a = ps[i - 1], b = ps[i];
      if (b.t - a.t > 8 || deaths.some(d => d > a.t && d < b.t)) continue;
      if (recentOnly && (b.t > cur || b.t < cur - 15)) continue;
      const m = manAt(opts.alive, (a.t + b.t) / 2), col = m ? MAN_COLOR[m.man] : '#9ca3af', op = 0.35 + 0.65 * Math.min(a.conf, b.conf);
      out.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${col}" stroke-opacity="${op.toFixed(2)}" stroke-width="${(g.cell * 0.14).toFixed(1)}" stroke-linecap="round"/>`);
    }
    return out.join('');
  };
  const markAt = (t, shape, color) => { const p = posAt(track, t - 1, { deaths }) || posAt(track, t, { deaths }); if (!p) return ''; const s = g.cell * 0.32;
    if (shape === 'x') return `<g stroke="${color}" stroke-width="${(s * 0.35).toFixed(1)}" stroke-linecap="round"><line x1="${p.x - s}" y1="${p.y - s}" x2="${p.x + s}" y2="${p.y + s}"/><line x1="${p.x - s}" y1="${p.y + s}" x2="${p.x + s}" y2="${p.y - s}"/></g>`;
    return `<text x="${p.x}" y="${p.y}" text-anchor="middle" dominant-baseline="central" font-size="${(s * 2.4).toFixed(0)}" fill="${color}" stroke="#000" stroke-width="${(s * 0.15).toFixed(1)}">${shape}</text>`; };
  const draw = () => {
    const sp = track.spawn || {};
    $g('.tv-spawn').innerHTML = [['own', '#22c55e'], ['enemy', '#ef4444']].map(([k, c]) => (sp[k] ? `<circle cx="${sp[k].x}" cy="${sp[k].y}" r="${g.cell * 0.6}" fill="none" stroke="${c}" stroke-width="${g.cell * 0.12}"/>` : '')).join('');
    $g('.tv-trail').innerHTML = trailHTML();
    const vis = t => !recentOnly || (t <= cur && t >= cur - 15);
    $g('.tv-marks').innerHTML = deaths.filter(vis).map(t => markAt(t, 'x', '#f87171')).join('') + kills.filter(vis).map(t => markAt(t, '★', '#facc15')).join('') + specials.filter(vis).map(t => markAt(t, '◆', '#c084fc')).join('');
    $g('.tv-pts').innerHTML = track.points.map((p, i) => {
      if (recentOnly && (p.t > cur || p.t < cur - 15)) return '';
      const solid = p.src === 'human' || p.src === 'map_open', op = (0.3 + 0.7 * p.conf).toFixed(2);
      return `<circle data-i="${i}" cx="${p.x}" cy="${p.y}" r="${R}" fill="${solid ? '#fff' : 'transparent'}" fill-opacity="${op}" stroke="#fff" stroke-opacity="${op}" stroke-width="${R * 0.35}" style="cursor:grab"><title>${mss(p.t)} ${esc(p.cell || '')} ${esc(p.zone || '')}（${p.src === 'human' ? '直した点' : p.src === 'map_open' ? '地図で見た点' : `推定・自信 ${p.conf}`}）</title></circle>`;
    }).join('');
    drawCur();
    drawBands();
  };
  // 地図を開いたときなどに見えた相手（赤）・味方（水色）。いまの時刻の前後 3 秒だけ
  const drawSeen = () => { $g('.tv-seen').innerHTML = (track.seen || []).filter(s => Math.abs(s.t - cur) <= 3).flatMap(s => s.cells.map(c => `<circle cx="${c.x}" cy="${c.y}" r="${R * 1.3}" fill="${s.who === 'ally' ? '#38bdf8' : '#f43f5e'}" fill-opacity="0.75"/>`)).join(''); };
  const drawCur = () => {
    drawSeen();
    const p = posAt(track, cur, { deaths }), m = manAt(opts.alive, cur);
    $g('.tv-cur').innerHTML = p ? `<circle cx="${p.x}" cy="${p.y}" r="${R * 1.6}" fill="#facc15" stroke="#000" stroke-width="${R * 0.3}"/>` : '';
    now.textContent = `${mss(cur)}　${p && p.zone ? p.zone : '位置不明'}${m ? `　${m.own}対${m.enemy}（${MAN_JA[m.man]}）` : ''}`;
  };
  const drawBands = () => {
    const bands = el.querySelector('.tv-bands'), x = t => (t / end * 1000).toFixed(1), parts = [];
    for (let t = 0; t < end; t += 1) {
      const p = posAt(track, t, { deaths }); if (p && p.zone) parts.push(`<rect x="${x(t)}" y="0" width="${(1000 / end + 0.3).toFixed(2)}" height="14" fill="${ZONE_COLOR[p.zone]}"/>`);
      const m = manAt(opts.alive, t); if (m) parts.push(`<rect x="${x(t)}" y="18" width="${(1000 / end + 0.3).toFixed(2)}" height="14" fill="${MAN_COLOR[m.man]}" fill-opacity="0.8"/>`);
    }
    parts.push(`<line x1="${x(cur)}" y1="0" x2="${x(cur)}" y2="34" stroke="#facc15" stroke-width="3"/>`);
    bands.innerHTML = parts.join('');
  };

  const setTime = (t, fromUser) => { cur = Math.max(0, Math.min(end, t)); slider.value = String(cur); if (recentOnly) draw(); else { drawCur(); drawBands(); } if (fromUser && opts.seek) opts.seek(cur); };
  slider.addEventListener('input', () => setTime(parseFloat(slider.value), true));
  el.querySelector('.tv-recent').addEventListener('change', e => { recentOnly = e.target.checked; draw(); });
  el.querySelector('.tv-bands').addEventListener('click', e => { const r = e.currentTarget.getBoundingClientRect(); setTime((e.clientX - r.left) / r.width * end, true); });

  // 点のドラッグ → 人の点として保存
  const toSvg = e => { const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  svg.addEventListener('pointerdown', e => { const c = e.target.closest('circle[data-i]'); if (!c) return; dragging = { i: Number(c.dataset.i), el: c }; svg.setPointerCapture(e.pointerId); setTime(track.points[dragging.i].t, true); e.preventDefault(); });
  svg.addEventListener('pointermove', e => { if (!dragging) return; const p = toSvg(e); dragging.el.setAttribute('cx', p.x); dragging.el.setAttribute('cy', p.y); });
  svg.addEventListener('pointerup', async e => {
    if (!dragging) return; const d = dragging; dragging = null;
    const p = toSvg(e), old = track.points[d.i];
    if (Math.hypot(p.x - old.x, p.y - old.y) < 3) return;
    const pts = track.points.slice(); pts[d.i] = { ...old, x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, src: 'human', conf: 1, cell: xyToCell(p.x, p.y, g), zone: zoneAt(p.x, p.y, track.spawn) };
    track = normalizeTrack({ ...track, points: pts, updated: new Date().toISOString() });
    draw();
    if (!opts.save) return;
    msg.textContent = '保存中…';
    const r = await opts.save(track).catch(err => ({ ok: false, reason: String(err && err.message || err) }));
    msg.textContent = r && r.ok ? `${mss(old.t)} の点を直して保存しました（次に Claude が記録し直しても残ります）` : `保存できませんでした: ${r && r.reason || ''}`;
  });

  draw();
  return { setTime: t => { if (!dragging) setTime(t, false); } };
}
export { ZONES };
