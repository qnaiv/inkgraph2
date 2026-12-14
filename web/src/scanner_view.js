// D145: 同梱 Scanner が読んだ情報を画面に全部出す（試合一覧・試合の詳細・ライブの「この試合」で同じ部品を使う）。表示だけで、試合のデータは変えない。
import { DEATH_TAGS, mss } from './analysis.js';
import { scannerReadingOf, toRecord } from './ai_export.js';
import { reconcile } from './scanner_reading.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const v = x => (x === null || x === undefined ? '—' : esc(x));
const RES = { WIN: '勝ち', LOSE: '負け' };
const MATCH_TYPE = { x: 'Xマッチ', bankara_challenge: 'バンカラ（チャレンジ）', bankara_open: 'バンカラ（オープン）', regular: 'レギュラー', private: 'プライベート', other: 'イベント', fest_open: 'フェス（オープン）', fest_challenge: 'フェス（チャレンジ）', fest_tricolor: 'トリカラ' };
const OUTCOME = { activated: '発動', lost_on_death: '使う前にやられた', unused_at_end: '使わずに終了', unknown: '不明' };
const FROM = { both: '両方', inkgraph: 'InkGraph だけ', scanner: 'Scanner だけ' };
const OWNER = { own: '自チーム', enemy: '相手', none: 'なし' };

/** m.scanner → 読み（record と同じ形）。読みが無ければ null */
export function readingFor(m) {
  const side = scannerReadingOf(m, m && m.battle ? Math.round(m.battle[1] - m.battle[0]) : null);
  return side && side.reading ? side.reading : null;
}

const icon = (dir, name, title, size = 22) => (name === null || name === undefined ? '' : `<img src="scanner/assets/img/${dir}/${encodeURIComponent(name)}.png" alt="${esc(title)}" title="${esc(title)}" width="${size}" height="${size}" style="vertical-align:middle;object-fit:contain">`);
const table = (head, rows, empty = 'なし') => (rows.length ? `<table class="table" style="font-size:var(--fs-xs)"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td style="${String(c).length > 60 ? '' : 'white-space:nowrap'}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>` : `<div class="muted">${empty}</div>`);
const section = (title, body) => `<div style="margin-top:var(--sp-3)"><div style="font-weight:var(--fw-bold);margin-bottom:4px">${title}</div>${body}</div>`;
const spans = list => (list.length ? list.map(([a, b]) => `${mss(a)}〜${mss(b)}`).join('、') : '—');

/** 自チームと相手の進んだ量の折れ線と、持っていたチームの帯 */
function countChart(series, holder) {
  if (!series || !series.length) return '<div class="muted">読めませんでした</div>';
  const W = 600, H = 120, end = Math.max(series[series.length - 1][0], 1);
  const x = t => (Math.max(0, t) / end * W).toFixed(1), y = n => (H - n / 100 * H).toFixed(1);
  const line = (i, color) => `<polyline fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" points="${series.map(s => `${x(s[0])},${y(s[i])}`).join(' ')}"/>`;
  const bars = (holder || []).filter(h => h[2] !== 'none').map(([a, b, who]) => `<rect x="${x(a)}" y="${H + 4}" width="${Math.max(1, x(b) - x(a)).toFixed(1)}" height="6" fill="${who === 'own' ? '#4ade80' : '#f87171'}"/>`).join('');
  const last = series[series.length - 1];
  return `<svg viewBox="0 0 ${W} ${H + 12}" preserveAspectRatio="none" style="width:100%;height:132px;background:rgba(255,255,255,.04);border-radius:6px">${line(1, '#4ade80')}${line(2, '#f87171')}${bars}</svg>
    <div class="muted"><span style="color:#4ade80">■</span> 自チーム ${last[1]} ／ <span style="color:#f87171">■</span> 相手 ${last[2]}（進んだ量。下の帯は持っていたチーム）・0:00〜${mss(end)}</div>`;
}

// ノックアウトの試合は、結果画面の値が 100 対 0 になる（負けた側の進みは分からない）ので、数字ではなくノックアウトと出す
const finalText = f => (!f ? '' : Math.max(f.own, f.enemy) === 100 && Math.min(f.own, f.enemy) === 0 ? '・ノックアウト' : `・最終カウント ${v(f.own)} 対 ${v(f.enemy)}`);

export function scannerPanelHTML(m) {
  const r = m && readingFor(m);
  if (!r) return '';
  const known = !!r.diag.pov_known, sideName = known ? { own: '自チーム', enemy: '相手' } : { own: 'チームA', enemy: 'チームB' };
  const head = [RES[r.result], r.rule, r.stage, MATCH_TYPE[r.match_type]].filter(Boolean).map(esc).join(' · ');
  const mine = known ? `${v(r.weapon)}・K+A ${v(r.ka)} / デス ${v(r.deaths_result)} / SP ${v(r.specials_result)}` : '';

  const players = ['own', 'enemy'].map(team => section(sideName[team], table(['名前', 'ブキ', '塗り', 'K+A', 'デス', 'SP', 'ギアパワー（アタマ／フク／クツ）'],
    (r.players || []).filter(p => p.team === team).map(p => [
      `${p.me ? '▶ ' : ''}${v(p.name)}`, `${icon('main-weapons', p.weapon_id, p.weapon || '')} ${v(p.weapon)}`, v(p.paint), v(p.ka), v(p.d), v(p.s),
      (p.abilities || []).map(gear => `<span style="display:inline-block;margin-right:8px;white-space:nowrap">${gear.map((a, i) => icon('abilities', a, a, i ? 16 : 22)).join('')}</span>`).join('') || '—'
    ]), '読めませんでした'))).join('');

  // D146: デス・キル・スペシャルは、InkGraph の検知と突き合わせて 1 本のタイムラインにする
  const mg = reconcile(toRecord(m), r);
  const check = (label, x, note) => {
    const ok = x.answer !== null && !x.missing && !x.over && !x.unsure;
    const ans = x.answer === null ? '答えなし' : `結果画面 ${x.answer}${note || ''}`;
    return `<div>${label}: ${ans} ／ InkGraph ${x.inkgraph}・Scanner ${x.scanner} → <b>${x.merged}</b> ${x.answer === null ? '' : ok || (note && !x.over) ? '✓' : `⚠${x.missing ? ` ${x.missing} 件はどちらも見つけていません` : x.unsure ? ' どれが正しいか決められません' : ' 多すぎます'}`}</div>`;
  };
  const checks = mg.summary.human_fixed
    ? '<div class="muted">人が直した試合なので、直した後の内容を使っています。</div>'
    : check('デス', mg.summary.deaths) + check('キル', mg.summary.kills, '（K+A。上限）') + check('スペシャル発動', mg.summary.specials);
  const rows = [];
  for (const d of mg.death_ctx) {
    const k = d.killed_by || {}, dir = { MAIN: 'main-weapons', SUB: 'sub-weapons', SPECIAL: 'special-weapons' }[k.weapon_type];
    const who = k.name || k.weapon ? `${v(k.name)} の ${dir ? icon(dir, k.weapon_id, k.weapon || '') : ''} ${v(k.weapon)}` : '';
    rows.push([d.t, '<b style="color:var(--death)">× デス</b>', [d.alive, d.phase, who, d.tags.map(t => esc(DEATH_TAGS[t] || t)).join('、')].filter(Boolean).join(' ・ '), d.from]);
  }
  for (const [t, name, from] of mg.kill_log) rows.push([t, '<b style="color:var(--kill)">★ キル</b>', name ? esc(name) : '', from]);
  for (const i of mg.special_intervals) rows.push([i.end, `<b style="color:var(--special)">${i.outcome === 'activated' ? '◆ スペシャル発動' : '◇ スペシャル'}</b>`, `${i.outcome === 'activated' ? '' : `${OUTCOME[i.outcome] || esc(i.outcome)} ・ `}${mss(i.ready)} に溜まった`, i.from]);
  rows.sort((a, b) => a[0] - b[0]);
  const timeline = `${checks}${table(['時刻', '出来事', 'くわしく', '検知'], rows.map(([t, what, detail, from]) => [mss(t), what, detail, FROM[from] || '']))}`;

  const teamKey = { own: 'ally', enemy: 'enemy' };
  const perPlayer = ['own', 'enemy'].map(team => {
    const sp = r.lamp_specials ? r.lamp_specials[teamKey[team]] : [], dead = r.lamp_deaths ? r.lamp_deaths[teamKey[team]] : [];
    return section(`${sideName[team]}：やられた時刻とスペシャルが溜まっていた区間`, table(['名前', 'やられた時刻', 'スペシャルが溜まっていた区間'], (sp || []).map(p => [v(p.name), dead.filter(x => x[1] === p.row).map(x => mss(x[0])).join('、') || '—', spans(p.intervals)]), '読めませんでした'));
  }).join('');

  // ペナルティは値が変わったところだけ
  let prev = '';
  const penalty = table(['時刻', '自チーム', '相手'], (r.penalty_series || []).filter(p => { const key = `${p[1]}/${p[2]}`, changed = key !== prev; prev = key; return changed; }).map(p => [mss(p[0]), v(p[1]), v(p[2])]));
  const holder = table(['開始', '終了', '持っていたチーム'], (r.holder || []).map(h => [mss(h[0]), mss(h[1]), OWNER[h[2]] || esc(h[2])]));

  return `<div class="scanner-panel" style="font-size:var(--fs-xs);overflow-x:auto">
    <div style="font-size:var(--fs-sm,14px);font-weight:var(--fw-bold)">🔎 ${head || 'Scanner の読み'}</div>
    ${mine ? `<div>${mine}${finalText(r.final_score)}</div>` : '<div class="muted">結果画面を読めなかったので、勝敗・成績と、どちらが自チームかは分かりません。下の「自分」の項目は限られます。</div>'}
    ${players}
    ${section('自分のタイムライン（結果画面と答え合わせ）', timeline)}
    ${section('カウントの推移', countChart(r.count_series, r.holder))}
    <details style="margin-top:var(--sp-3)"><summary>8 人の動き・持っていたチーム・ペナルティ</summary>
      ${perPlayer}
      ${r.holder ? section('持っていたチーム', holder) : ''}
      ${section('ペナルティ（値が変わったとき）', penalty)}
    </details>
    <div class="muted" style="margin-top:var(--sp-2)">時刻はバトル開始からの経過。sendou.ink の Scanner の読みで、間違うことがあります。</div>
  </div>`;
}
