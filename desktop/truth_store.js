// D116: 正解データ（修正済みの試合の、検出をやり直す信号と人が確かめた時刻）を ai-export/truth/ に 1 試合 1 ファイルで書く。
// MCP（mcp/server.mjs の list_truth・get_truth）と、回帰テストの取り込み（web/tools/regress_import.mjs --from-export）がここを読む。
// 要修正パック（ZIP）を書き出さなくても、正解データが PC の中にそろう。書くのはこのフォルダの中だけ。electron に依存しない（テスト用）
const fs = require('fs');
const path = require('path');

const FILE_RE = /^[0-9A-Za-z_]{1,120}\.json$/;
const writeAtomic = (file, text) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };

/** 一覧（index.json）の 1 行。cues は入れない */
function indexEntry(t, file) {
  const res = (t.truth && t.truth.result) || {}, diff = t.diff || {};
  return {
    id: t.id, file, created: t.created ?? null, fixed_at: t.fixed_at ?? null,
    rule: res.mode ?? null, stage: res.stage ?? null, match_type: res.match_type ?? null,
    counts: t.counts || null,
    false_positives: (diff.false_positives || []).length, misses: (diff.misses || []).length,
    result_fixes: (diff.result_fixes || []).map(f => f.field)
  };
}

/**
 * truths（web/src/ai_export.js の truthOf の配列）を dir に書く。今の一覧に無い古いファイル（修正済みを外した試合など）は消す。
 * 返り値: { count, removed, skipped }
 */
function writeTruths(dir, truths) {
  fs.mkdirSync(dir, { recursive: true });
  const keep = new Set(), index = []; let skipped = 0;
  for (const t of Array.isArray(truths) ? truths : []) {
    const file = t && typeof t.file_id === 'string' ? `${t.file_id}.json` : '';
    if (!FILE_RE.test(file) || !t.software || !t.truth || !Array.isArray(t.truth.events) || keep.has(file)) { skipped++; continue; }
    writeAtomic(path.join(dir, file), JSON.stringify(t));
    keep.add(file); index.push(indexEntry(t, file));
  }
  let removed = 0;
  for (const f of fs.readdirSync(dir)) {
    if (f === 'index.json' || !FILE_RE.test(f) || keep.has(f)) continue;
    try { fs.unlinkSync(path.join(dir, f)); removed++; } catch { /* ignore */ }
  }
  index.sort((a, b) => String(b.fixed_at || b.created || '').localeCompare(String(a.fixed_at || a.created || '')));
  writeAtomic(path.join(dir, 'index.json'), JSON.stringify({ updated: new Date().toISOString(), count: index.length, matches: index }, null, 1));
  return { count: index.length, removed, skipped };
}

module.exports = { writeTruths, indexEntry, FILE_RE };
