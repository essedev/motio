// How the extractor drives FFmpeg: one process per clip whatever the order of the requests, held
// back when nobody asks, within its memory budget, and frames matched by timestamp.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { decodeFrameStamp } from "../../testing/src/frame-stamp.js";
import { FrameExtractor, type FrameExtractorOptions } from "./extractor.js";

const media = resolve(import.meta.dirname, "../../../fixtures/media/public");
const src = join(media, "stamp-30.mp4");
const dir = mkdtempSync(join(tmpdir(), "motio-vf-stream-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// FFmpeg behind a script that logs every start.
const log = join(dir, "starts.log");
const counted = join(dir, "ffmpeg.sh");
writeFileSync(counted, `#!/bin/sh\necho start >> "${log}"\nexec ffmpeg "$@"\n`);
chmodSync(counted, 0o755);
beforeEach(() => rmSync(log, { force: true }));
const starts = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0);

function stampOf(image: Buffer): number | null {
	const r = spawnSync(
		"ffmpeg",
		["-loglevel", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
		{ input: image, maxBuffer: 1 << 26 },
	);
	const d = decodeFrameStamp(r.stdout, 480, 270, { x: 48, y: 127, blockSize: 16 });
	return d.ok ? d.frame : null;
}

async function withExtractor<T>(
	options: FrameExtractorOptions,
	use: (extractor: FrameExtractor) => Promise<T>,
): Promise<T> {
	const extractor = new FrameExtractor({ ffmpeg: counted, ...options });
	try {
		return await use(extractor);
	} finally {
		extractor.close();
	}
}

describe("FrameExtractor streams", () => {
	it("decodes a clip with one FFmpeg run, in whatever order parallel pages ask", async () => {
		await withExtractor({}, async (x) => {
			const order = [3, 0, 2, 1, 7, 5, 4, 6, 11, 10, 9, 8];
			const first = await Promise.all(order.map((i) => x.frame(src, i, { alpha: false })));
			expect(first.map(stampOf)).toEqual(order);
			for (let i = 12; i < 120; i++) await x.frame(src, i, { alpha: false });
			expect(stampOf(await x.frame(src, 119, { alpha: false }))).toBe(119);
		});
		expect(starts()).toBe(1);
	});

	it("starts again for a jump back past the cache or far ahead", async () => {
		// Room for a handful of 480x270 frames.
		await withExtractor({ cacheBytes: 480 * 270 * 3 * 8 }, async (x) => {
			for (const i of [0, 30, 100, 5, 6, 7, 60]) {
				expect(stampOf(await x.frame(src, i, { alpha: false }))).toBe(i);
			}
		});
		expect(starts()).toBeGreaterThan(2);
	});

	it("stops an FFmpeg nobody asks for and starts another when asked again", async () => {
		await withExtractor({ idleMs: 100 }, async (x) => {
			await x.frame(src, 0, { alpha: false });
			await new Promise((r) => setTimeout(r, 500));
			expect(stampOf(await x.frame(src, 60, { alpha: false }))).toBe(60);
		});
		expect(starts()).toBe(2);
	});

	it("keeps the frames after one that cannot be decoded at their place", async () => {
		// An FFmpeg that drops source frame 10, as a damaged packet would.
		const dropping = join(dir, "ffmpeg-dropping.mjs");
		writeFileSync(
			dropping,
			`#!${process.execPath}
import { spawn } from "node:child_process";
const args = process.argv.slice(2).map((a) => a.startsWith("showinfo") ? "select='not(eq(pts\\\\,5120))'," + a : a);
spawn("ffmpeg", args, { stdio: "inherit" }).on("close", (code) => process.exit(code ?? 1));
`,
		);
		chmodSync(dropping, 0o755);
		await withExtractor({ ffmpeg: dropping }, async (x) => {
			const got: (number | null)[] = [];
			for (let i = 8; i < 14; i++) got.push(stampOf(await x.frame(src, i, { alpha: false })));
			// Its place shows the frame before it.
			expect(got).toEqual([8, 9, 9, 11, 12, 13]);
		});
	});

	it("counts time from the start of the file when the audio starts first", async () => {
		const late = join(dir, "late.mp4");
		const made = spawnSync("ffmpeg", [
			...["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=d=3"],
			...["-itsoffset", "0.2", "-i", src, "-map", "0:a", "-map", "1:v"],
			...["-c:v", "copy", "-c:a", "aac", late],
		]);
		expect(made.status).toBe(0);
		await withExtractor({}, async (x) => {
			const { timestamps } = await x.info(late);
			expect(timestamps[0]).toBeCloseTo(0.2, 3);
			expect(timestamps[10]).toBeCloseTo(0.2 + 10 / 30, 3);
			for (const i of [0, 1, 10, 59]) {
				expect(stampOf(await x.frame(late, i, { alpha: false }))).toBe(i);
			}
		});
	});
});
