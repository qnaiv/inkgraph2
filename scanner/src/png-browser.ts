/** Browser/worker side of ./png.ts (DecompressionStream). Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE). */
import { type DecodedPng, parsePng, unfilterPng } from "./png";

export async function decodePngAsync(buf: Uint8Array): Promise<DecodedPng> {
	const parts = parsePng(buf);
	const stream = new Blob([parts.zlib]).stream().pipeThrough(new DecompressionStream("deflate"));
	const raw = new Uint8Array(await new Response(stream).arrayBuffer());
	return unfilterPng(parts, raw);
}
