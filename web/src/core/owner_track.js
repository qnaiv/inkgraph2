// D131/D132: 毎秒の「持っている・取っているチーム」の印（row.marker.owner = 'own'|'enemy'|'neutral'）から、秒ごとの owner を決める（ホコ・エリア用。ヤグラは tower.js の series）。
// - 前後 win 秒の印の多数決（同数なら、その秒の印）
// - 印が見えない秒（地図を開いた、やられた画面 など）は、hold 秒までは前の値を保ち、それより長ければ 'neutral'
// - のこりが減るのは持っている・取っている側だけ。片方だけが前後 2 秒で減っていれば、印よりそちらを信じる（減らないことは持っていない証拠にはならない。splatoon3-spec.md §7）
export function ownerTrack(grid, ro, re, { win = 1, hold = 2 } = {}) {
  const owners = grid.map(r => r.marker ? r.marker.owner : null); let prev = 'neutral', lastSeen = -Infinity;
  const moved = (v, i) => { for (let j = i; j >= 1 && grid[i].t - grid[j].t <= 2; j--) if (v[j] < v[j - 1]) return true; for (let j = i + 1; j < v.length && grid[j].t - grid[i].t <= 2; j++) if (v[j] < v[j - 1]) return true; return false; };
  return grid.map((r, i) => {
    const c = {}; for (let j = 0; j < grid.length; j++) if (owners[j] && Math.abs(grid[j].t - r.t) <= win + 1e-9) c[owners[j]] = (c[owners[j]] || 0) + 1;
    let o; const ks = Object.keys(c);
    if (ks.length) { const mx = Math.max(...Object.values(c)); o = owners[i] && c[owners[i]] === mx ? owners[i] : ks.find(k => c[k] === mx); lastSeen = r.t; }
    else o = r.t - lastSeen <= hold ? prev : 'neutral';
    const dO = moved(ro, i), dE = moved(re, i); if (dO !== dE) o = dO ? 'own' : 'enemy';
    return (prev = o);
  });
}
/** 秒ごとの owner → [[開始秒, 終了秒, 'own'|'enemy'|'none'], ...]（同じ値が続く区間。t は series の t をそのまま使う） */
export function holderRuns(S) {
  const out = []; for (const s of S) { const o = s.owner === 'own' || s.owner === 'enemy' ? s.owner : 'none', l = out[out.length - 1];
    if (l && l[2] === o) l[1] = s.t; else { if (l) l[1] = s.t; out.push([s.t, s.t, o]); } }
  return out;
}
