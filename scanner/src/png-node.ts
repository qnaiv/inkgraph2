/** Node side of ./png.ts. Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE). */
import { inflateSync } from "node:zlib";
import { type DecodedPng, parsePng, unfilterPng } from "./png";

export function decodePng(buf: Uint8Array): DecodedPng {
	const parts = parsePng(buf);
	return unfilterPng(parts, inflateSync(parts.zlib));
}
