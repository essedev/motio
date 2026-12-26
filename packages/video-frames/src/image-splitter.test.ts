import { describe, expect, it } from "vitest";
import { ImageSplitter } from "./image-splitter.js";

/** A BMP-shaped file: the magic, its size, then `fill`. */
function bmp(size: number, fill: number): Buffer {
	const file = Buffer.alloc(size, fill);
	file.write("BM", 0, "latin1");
	file.writeUInt32LE(size, 2);
	return file;
}

/** A PNG-shaped file with one IDAT chunk of `size` bytes (CRCs are not checked). */
function png(size: number, fill: number): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const head = Buffer.alloc(8);
		head.writeUInt32BE(data.length, 0);
		head.write(type, 4, "latin1");
		return Buffer.concat([head, data, Buffer.alloc(4)]);
	};
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", Buffer.alloc(13)),
		chunk("IDAT", Buffer.alloc(size, fill)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

/** Pushes `stream` in pieces of `step` bytes and returns every image. */
function split(splitter: ImageSplitter, stream: Buffer, step: number): Buffer[] {
	const out: Buffer[] = [];
	for (let i = 0; i < stream.length; i += step) {
		out.push(...splitter.push(stream.subarray(i, i + step)));
	}
	return out;
}

describe("ImageSplitter", () => {
	const files = {
		// Past the initial capacity, and small ones that arrive several to a piece.
		bmp: [bmp(3_000_000, 1), bmp(3_000_000, 2), bmp(60, 3), bmp(60, 4)],
		png: [png(2_500_000, 1), png(10, 2), png(10, 3)],
	};
	for (const kind of ["bmp", "png"] as const) {
		for (const step of [7, 65_536, 10_000_000]) {
			it(`cuts ${kind} files out of pieces of ${step} bytes`, () => {
				// Byte by byte is only affordable on the small files.
				const wanted = step === 7 ? files[kind].filter((f) => f.length < 1000) : files[kind];
				const splitter = new ImageSplitter(kind);
				const got = split(splitter, Buffer.concat(wanted), step);
				expect(got.length).toBe(wanted.length);
				expect(got.every((f, i) => f.equals(wanted[i] as Buffer))).toBe(true);
				expect(splitter.pending).toBe(0);
			});
		}
	}

	it("keeps an incomplete image back", () => {
		const splitter = new ImageSplitter("png");
		const file = png(100, 1);
		expect(splitter.push(file.subarray(0, -1))).toEqual([]);
		expect(splitter.pending).toBe(file.length - 1);
		expect(splitter.push(file.subarray(-1))).toHaveLength(1);
	});

	it("refuses output that is not the image it expects", () => {
		expect(() => new ImageSplitter("bmp").push(png(10, 1))).toThrow(/not a BMP/);
		expect(() => new ImageSplitter("png").push(bmp(60, 1))).toThrow(/not a PNG/);
	});
});
