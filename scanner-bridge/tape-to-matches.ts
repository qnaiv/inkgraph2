/**
 * InkGraph ⇄ sendou.ink Scanner の橋渡し（D142）。
 *
 * This file is licensed under the GNU Affero General Public License v3.0
 * (see LICENSE in this folder), because it is run inside a sendou.ink checkout
 * and imports sendou.ink's Scanner code (AGPL-3.0). It is NOT part of the
 * InkGraph program: InkGraph only starts it as a separate process and reads
 * the JSON it prints. Nothing else in the inkgraph2 repository imports it.
 *
 * 使い方（desktop/scanner/run.mjs がやる）:
 *   1. このファイルを <sendou.ink>/scripts/inkgraph/tape-to-matches.ts に置く
 *   2. <sendou.ink> で: pnpm exec vite-node scripts/inkgraph/tape-to-matches.ts <tape.jsonl>
 * 出力（標準出力に JSON 1 つ）:
 *   { bridge, event_version, matches: [{ match, unbacked, sources }], deaths: [{ t, weaponId, weaponType, name }] }
 *   match は Scanner の ScannerMatch そのまま（時刻 t は録画の先頭からの秒）。
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { buildScannerMatches } from "../../app/features/scanner/core/match-builder";
import * as EventVersion from "../../app/features/scanner/core/event-version";
import * as Tape from "../../app/features/scanner/tests/tape";

const BRIDGE_VERSION = 1;

const file = process.argv[2];
if (!file) {
	process.stderr.write("usage: vite-node scripts/inkgraph/tape-to-matches.ts <tape.jsonl>\n");
	process.exit(2);
}
// Tape.parse は名前の形を問わない（ファイル名の決まりは保存するときだけ）
const name = basename(file).replace(/\.tape\.jsonl$/, "");
const tape = Tape.parse(name, readFileSync(file, "utf8"));

// 結果画面が無い試合（unbacked）も出す。InkGraph 側で、録画の中のバトルの区間に重なるものを選ぶ
const backed = new Set(buildScannerMatches(tape.events).map((b) => b.match.startsAt));
const built = buildScannerMatches(tape.events, undefined, { unbacked: true });

const matches = built.map((b) => ({
	match: b.match,
	unbacked: !backed.has(b.match.startsAt),
	sources: Array.isArray(b.sources) ? b.sources.length : null,
}));

// 自分がやられたときの「復活まで」の画面（Death）。倒した相手のブキ・名前が入る
const deaths = tape.events
	.filter((e) => e.type === "Death")
	.map((e) => {
		const d = e.data as { weaponId?: number; weaponType?: string; name?: string };
		return { t: e.t, weaponId: d.weaponId ?? null, weaponType: d.weaponType ?? null, name: d.name ?? null };
	});

process.stdout.write(
	JSON.stringify({
		bridge: BRIDGE_VERSION,
		event_version: EventVersion.CURRENT,
		matches,
		deaths,
	}),
);
