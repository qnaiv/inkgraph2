/**
 * 8-bit RGBA PNG decoder (non-interlaced), node:zlib only.
 * scanner/tools/convert-assets.mjs writes every asset as this kind of PNG, so
 * the app needs no native image library (sharp / @napi-rs/canvas) at runtime.
 *
 * Part of InkGraph's bundled Scanner. License: AGPL-3.0-or-later (see /LICENSE).
 */
export interface DecodedPng {
	width: number;
	height: number;
	data: Uint8ClampedArray;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

interface PngParts {
	width: number;
	height: number;
	channels: number;
	/** the concatenated IDAT payload (zlib) */
	zlib: Uint8Array;
}

/** Reads the header and IDAT of an 8-bit non-interlaced PNG; inflate them with node:zlib or DecompressionStream("deflate"), then unfilterPng. */
export function parsePng(buf: Uint8Array): PngParts {
	for (let i = 0; i < 8; i++) {
		if (buf[i] !== SIGNATURE[i]) throw new Error("not a PNG");
	}
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	let pos = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let interlace = 0;
	const idat: Uint8Array[] = [];
	while (pos < buf.length) {
		const len = view.getUint32(pos);
		const type = String.fromCharCode(buf[pos + 4]!, buf[pos + 5]!, buf[pos + 6]!, buf[pos + 7]!);
		const body = buf.subarray(pos + 8, pos + 8 + len);
		if (type === "IHDR") {
			width = view.getUint32(pos + 8);
			height = view.getUint32(pos + 12);
			bitDepth = body[8]!;
			colorType = body[9]!;
			interlace = body[12]!;
		} else if (type === "IDAT") {
			idat.push(body);
		} else if (type === "IEND") {
			break;
		}
		pos += 12 + len;
	}
	if (bitDepth !== 8 || interlace !== 0) {
		throw new Error(`unsupported PNG (depth ${bitDepth}, interlace ${interlace})`);
	}
	const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
	if (channels === 0) throw new Error(`unsupported PNG color type ${colorType}`);
	let size = 0;
	for (const c of idat) size += c.length;
	const zlib = new Uint8Array(size);
	let at = 0;
	for (const c of idat) {
		zlib.set(c, at);
		at += c.length;
	}
	return { width, height, channels, zlib };
}

export function unfilterPng({ width, height, channels }: PngParts, raw: Uint8Array): DecodedPng {
	const stride = width * channels;
	const out = new Uint8ClampedArray(width * height * 4);
	let prev = new Uint8Array(stride);
	let cur = new Uint8Array(stride);
	let rp = 0;
	for (let y = 0; y < height; y++) {
		const filter = raw[rp++]!;
		for (let x = 0; x < stride; x++) {
			const v = raw[rp++]!;
			const a = x >= channels ? cur[x - channels]! : 0;
			const b = prev[x]!;
			const c = x >= channels ? prev[x - channels]! : 0;
			let r: number;
			switch (filter) {
				case 0: r = v; break;
				case 1: r = v + a; break;
				case 2: r = v + b; break;
				case 3: r = v + ((a + b) >> 1); break;
				case 4: {
					const p = a + b - c;
					const pa = Math.abs(p - a);
					const pb = Math.abs(p - b);
					const pc = Math.abs(p - c);
					r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
					break;
				}
				default: throw new Error(`bad PNG filter ${filter}`);
			}
			cur[x] = r & 0xff;
		}
		const o = y * width * 4;
		for (let x = 0; x < width; x++) {
			const s = x * channels;
			const d = o + x * 4;
			if (channels === 4) {
				out[d] = cur[s]!; out[d + 1] = cur[s + 1]!; out[d + 2] = cur[s + 2]!; out[d + 3] = cur[s + 3]!;
			} else if (channels === 3) {
				out[d] = cur[s]!; out[d + 1] = cur[s + 1]!; out[d + 2] = cur[s + 2]!; out[d + 3] = 255;
			} else if (channels === 2) {
				out[d] = out[d + 1] = out[d + 2] = cur[s]!; out[d + 3] = cur[s + 1]!;
			} else {
				out[d] = out[d + 1] = out[d + 2] = cur[s]!; out[d + 3] = 255;
			}
		}
		const t = prev; prev = cur; cur = t;
	}
	return { width, height, data: out };
}
