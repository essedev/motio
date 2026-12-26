import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { timing } from "./commands/render.js";
import { pngSize } from "./frames/compare.js";
import { decodePngs } from "./frames/ffmpeg.js";
import { Reporter } from "./io.js";
import { runCli } from "./main.js";
import type { VideoConfig } from "./renderer-api.js";
import {
	COMPOSITION,
	fakeBundler,
	fakeRenderer,
	type TestIo,
	testDeps,
	testIo,
	validator,
} from "./test-support/fakes.js";

const validate = validator();
let cwd: string;
beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), "motio-cli-"));
});
afterEach(() => rm(cwd, { recursive: true, force: true }));

function parseJson(io: TestIo): Record<string, unknown> {
	expect(io.out).toHaveLength(1);
	return JSON.parse(io.out[0] as string);
}

async function run(argv: string[], setup: Parameters<typeof fakeRenderer>[0] = {}) {
	const io = testIo(cwd);
	const { renderer, calls, distributed } = fakeRenderer(setup);
	const { bundler, bundles } = fakeBundler();
	const code = await runCli(
		argv,
		io,
		testDeps(renderer, bundler, { distributed: async () => distributed }),
	);
	return { io, calls, bundles, code };
}

describe("render", () => {
	it("bundles, selects the composition and renders with the mapped options", async () => {
		const { io, calls, bundles, code } = await run([
			"render",
			"Main",
			"--json",
			'--props={"title":"x"}',
			"--frames=0-9",
			"--every-nth-frame=2",
			"--codec=h264",
			"--crf=20",
			"--image-format=png",
			"--concurrency=50%",
			"--scale=0.5",
			"--muted",
			"--pixel-format=yuv420p",
			"--color-space=bt709",
			"--timeout=5000",
			"--gl=swangle",
			"--overwrite=false",
		]);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("render", result)).toBeNull();
		expect(result).toMatchObject({
			ok: true,
			command: "render",
			codec: "h264",
			renderedFrames: 10,
		});
		expect(result.output).toBe(join(cwd, "out", "Main.mp4"));
		expect(result.warnings).toEqual(["Config.setRspack() has no effect."]);
		const options = calls.renderMedia?.[0] as Record<string, unknown>;
		expect(options).toMatchObject({
			inputProps: { title: "x" },
			envVariables: { REMOTION_X: "1" },
			frameRange: [0, 9],
			everyNthFrame: 2,
			crf: 20,
			imageFormat: "png",
			concurrency: "50%",
			scale: 0.5,
			muted: true,
			pixelFormat: "yuv420p",
			colorSpace: "bt709",
			timeoutInMilliseconds: 5000,
			chromiumOptions: expect.objectContaining({ gl: "swangle" }),
			overwrite: false,
			cancelSignal: { fake: true },
		});
		expect(bundles).toHaveLength(1);
		expect(existsSync(bundles[0] as string)).toBe(false);
	});

	it("passes the audio flags", async () => {
		const { calls, code } = await run([
			"render",
			"Main",
			"--json",
			"--audio-codec=mp3",
			"--audio-bitrate=128k",
			"--enforce-audio-track",
			"--sample-rate=44100",
			"--separate-audio-to=out/sound.mp3",
		]);
		expect(code).toBe(0);
		expect(calls.renderMedia?.[0]).toMatchObject({
			audioCodec: "mp3",
			audioBitrate: "128k",
			enforceAudioTrack: true,
			sampleRate: 44100,
			separateAudioTo: join(cwd, "out", "sound.mp3"),
		});
	});

	it("passes the ProRes and GIF flags", async () => {
		const prores = await run(["render", "Main", "out/a.mov", "--json", "--prores-profile=4444"]);
		expect(prores.code).toBe(0);
		expect(prores.calls.renderMedia?.[0]).toMatchObject({ codec: "prores", proResProfile: "4444" });
		const gif = await run(["render", "Main", "out/a.gif", "--json", "--number-of-gif-loops=0"]);
		expect(gif.code).toBe(0);
		expect(gif.calls.renderMedia?.[0]).toMatchObject({ codec: "gif", numberOfGifLoops: 0 });
		const bad = await run(["render", "Main", "--json", "--prores-profile=best"]);
		expect(bad.code).toBe(2);
	});

	it("renders in chunks with --frames-per-chunk or --chunks (Motio, D-039)", async () => {
		const { io, calls, code } = await run([
			"render",
			"Main",
			"out/a.mov",
			"--frames-per-chunk=5",
			"--concurrency=3",
			"--concurrency-per-chunk=2",
			"--prores-profile=4444",
			"--separate-audio-to=out/a.wav",
			"--json",
		]);
		expect(code).toBe(0);
		expect(validate("render", parseJson(io))).toBeNull();
		expect(calls.renderMedia).toBeUndefined();
		expect(calls.renderDistributed?.[0]).toMatchObject({
			codec: "prores",
			framesPerChunk: 5,
			concurrency: 3,
			concurrencyPerChunk: 2,
			proResProfile: "4444",
			outputLocation: join(cwd, "out", "a.mov"),
			separateAudioTo: join(cwd, "out", "a.wav"),
		});
		const both = await run(["render", "Main", "--chunks=2", "--frames-per-chunk=5", "--json"]);
		expect(both.code).toBe(2);
		const percent = await run(["render", "Main", "--chunks=2", "--concurrency=50%", "--json"]);
		expect(percent.code).toBe(2);
	});

	it("renders an image sequence into a folder with --sequence or a list of frames", async () => {
		const { io, calls, code } = await run([
			"render",
			"Main",
			"out/frames",
			"--sequence",
			"--image-format=png",
			"--image-sequence-pattern=f-[frame].[ext]",
			"--frames=0-4",
			"--json",
		]);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("render", result)).toBeNull();
		expect(result).toMatchObject({
			codec: null,
			sequence: true,
			imageFormat: "png",
			output: join(cwd, "out", "frames"),
		});
		expect(calls.renderMedia).toBeUndefined();
		expect(calls.renderFrames?.[0]).toMatchObject({
			outputDir: join(cwd, "out", "frames"),
			imageFormat: "png",
			imageSequencePattern: "f-[frame].[ext]",
			frameRange: [0, 4],
		});
		const list = await run(["render", "Main", "--frames=0,5,9", "--json"]);
		expect(parseJson(list.io)).toMatchObject({ sequence: true, output: join(cwd, "out", "Main") });
		expect(list.calls.renderFrames?.[0]).toMatchObject({
			frameRange: [
				[0, 0],
				[5, 5],
				[9, 9],
			],
			// Without flags or config: frame-0005.png, lossless for the tool that reads them.
			imageFormat: "png",
			imageSequencePattern: "frame-[frame].[ext]",
		});
	});

	it("takes the output positional and infers the codec from its extension", async () => {
		const { io, calls } = await run(["render", "src/index.ts", "Main", "out/video.webm", "--json"]);
		expect(parseJson(io)).toMatchObject({ codec: "vp8", output: join(cwd, "out", "video.webm") });
		expect(calls.renderMedia?.[0]?.codec).toBe("vp8");
	});

	it("applies composition overrides", async () => {
		const { calls } = await run(["render", "Main", "--width=100", "--duration=5", "--json"]);
		expect(calls.renderMedia?.[0]?.composition).toMatchObject({
			width: 100,
			durationInFrames: 5,
			height: 8,
		});
	});

	it("fails without a composition id and lists the available ones", async () => {
		const { io, code } = await run(["render", "--json"], {
			compositions: [COMPOSITION, { ...COMPOSITION, id: "Other" } as VideoConfig],
		});
		expect(code).toBe(2);
		const result = parseJson(io);
		expect(validate("render", result)).toBeNull();
		expect(result).toMatchObject({
			ok: false,
			command: "render",
			error: { code: "E_COMPOSITION_REQUIRED", context: { compositions: ["Main", "Other"] } },
		});
	});

	it("reports renderer errors with their code and context", async () => {
		const { io, code } = await run(["render", "Nope", "--json"]);
		expect(code).toBe(2);
		expect(parseJson(io)).toMatchObject({
			ok: false,
			error: { code: "E_COMPOSITION_NOT_FOUND", context: { composition: "Nope" } },
		});
	});

	it("opens the project at the package.json above the entry point, from any folder", async () => {
		const project = join(cwd, "p-basic");
		await mkdir(join(project, "src"), { recursive: true });
		await mkdir(join(project, "public"));
		await writeFile(join(project, "package.json"), "{}");
		await writeFile(join(project, "src", "index.ts"), "");
		const seen: Array<Record<string, unknown>> = [];
		const { bundler } = fakeBundler();
		const createBundle = bundler.createBundle;
		bundler.createBundle = (options) => {
			seen.push(options as unknown as Record<string, unknown>);
			return createBundle(options);
		};
		const loadConfig = vi.fn(bundler.loadRemotionConfig);
		bundler.loadRemotionConfig = loadConfig;
		const { renderer } = fakeRenderer();
		// From the parent folder, then from src/ with a path relative to it.
		for (const [dir, entry] of [
			[cwd, "p-basic/src/index.ts"],
			[join(project, "src"), "index.ts"],
		] as const) {
			const code = await runCli(
				["still", entry, "Main", "--json"],
				testIo(dir),
				testDeps(renderer, bundler),
			);
			expect(code).toBe(0);
		}
		for (const options of seen) {
			expect(options.rootDir).toBe(project);
			expect(options.entryPoint).toBe(join(project, "src", "index.ts"));
		}
		expect(loadConfig.mock.calls.map(([o]) => o.rootDir)).toEqual([project, project]);
	});

	it("hints at the project root when a file is missing and there is no public/", async () => {
		const { renderer } = fakeRenderer();
		renderer.renderStill = async () => {
			throw Object.assign(new Error('Could not load "/public/fonts/inter-400.woff2" (404).'), {
				code: "E_FONT_LOAD",
				details: { path: "fonts/inter-400.woff2" },
			});
		};
		const io = testIo(cwd);
		const code = await runCli(["still", "Main"], io, testDeps(renderer, fakeBundler().bundler));
		expect(code).toBe(1);
		expect(io.err.join("")).toContain(
			`  hint: No public/ in ${cwd}: run from the project root or pass --public-dir.`,
		);
	});

	it("prints the page warnings of a render and keeps them in --json", async () => {
		const warnings = [
			{
				code: "W_FONT_FALLBACK",
				message: '"Comic Neue Pro" is not loaded; a fallback font is drawn.',
				frame: 0,
			},
			{
				code: "W_MATH_RANDOM",
				message: "Math.random() was called; use random() from @motiojs/motio.",
			},
			{ bogus: true },
		];
		const { renderer } = fakeRenderer();
		renderer.renderMedia = async () => ({ warnings });
		const deps = testDeps(renderer, fakeBundler().bundler);
		const human = testIo(cwd);
		expect(await runCli(["render", "Main"], human, deps)).toBe(0);
		const stderr = human.err.join("");
		expect(stderr).toContain(
			'warning [W_FONT_FALLBACK]: "Comic Neue Pro" is not loaded; a fallback font is drawn. (frame 0)\n',
		);
		expect(stderr).toContain("warning [W_MATH_RANDOM]: Math.random() was called");
		const json = testIo(cwd);
		expect(await runCli(["render", "Main", "--json"], json, deps)).toBe(0);
		const result = parseJson(json);
		expect(validate("render", result)).toBeNull();
		expect(result.renderWarnings).toEqual(warnings.slice(0, 2));
		expect(result.warnings).toContain(
			'[W_FONT_FALLBACK] "Comic Neue Pro" is not loaded; a fallback font is drawn. (frame 0)',
		);
	});

	it("reports the warnings of every run of a check once", async () => {
		const { renderer } = fakeRenderer({ level: () => 50 });
		const renderFrames = renderer.renderFrames;
		renderer.renderFrames = async (o) => ({
			...(await renderFrames(o)),
			warnings: [{ code: "W_SLOW_READINESS", message: "delayRender took 4 s.", frame: 3 }],
		});
		const io = testIo(cwd);
		const code = await runCli(
			["check", "determinism", "Main", "--frames=0-4", "--json"],
			io,
			testDeps(renderer, fakeBundler().bundler),
		);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("check-determinism", result)).toBeNull();
		expect(result.renderWarnings).toEqual([
			{ code: "W_SLOW_READINESS", message: "delayRender took 4 s.", frame: 3 },
		]);
	});

	it("warns when FFmpeg falls back to PATH and records it in the result", async () => {
		const { renderer } = fakeRenderer();
		const io = testIo(cwd);
		const code = await runCli(
			["render", "Main", "--json"],
			io,
			testDeps(renderer, fakeBundler().bundler, {
				resolveFfmpeg: async () => ({
					ffmpeg: "ffmpeg",
					ffprobe: "ffprobe",
					source: "path",
					fallback: {
						reason: "unpublished",
						message: "The pinned FFmpeg is not published yet; using the FFmpeg on PATH.",
					},
				}),
			}),
		);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("render", result)).toBeNull();
		expect(result.ffmpeg).toMatchObject({ source: "path", fallback: { reason: "unpublished" } });
		expect(result.renderWarnings).toEqual([
			{
				code: "W_FFMPEG_FALLBACK",
				message: "The pinned FFmpeg is not published yet; using the FFmpeg on PATH.",
			},
		]);
	});

	it("prints a line while a delayRender() handle holds a frame, naming --timeout", async () => {
		const { renderer } = fakeRenderer();
		renderer.renderStill = async (o) => {
			o.onDelayRenderPending?.({
				label: "Waiting for the API",
				frame: 0,
				compositionId: "Main",
				elapsedMs: 10_000,
				timeoutMs: 30_000,
			});
			o.onDelayRenderPending?.({
				label: null,
				frame: null,
				compositionId: null,
				elapsedMs: 5_000,
				timeoutMs: 30_000,
			});
			return {};
		};
		const io = testIo(cwd);
		expect(await runCli(["still", "Main"], io, testDeps(renderer, fakeBundler().bundler))).toBe(0);
		const stderr = io.err.join("");
		expect(stderr).toContain(
			'Waiting on delayRender("Waiting for the API") at frame 0 of Main: 10/30 s (--timeout=<ms> raises the limit).\n',
		);
		expect(stderr).toContain(
			"Waiting on delayRender(): 5/30 s (--timeout=<ms> raises the limit).\n",
		);
		// Nothing but the JSON object on stdout with --json, and no waiting lines on stderr.
		const json = testIo(cwd);
		expect(
			await runCli(["still", "Main", "--json"], json, testDeps(renderer, fakeBundler().bundler)),
		).toBe(0);
		expect(json.err.join("")).not.toContain("Waiting on");
	});

	it("shows the browser download before the first render, unless another Chrome is given", async () => {
		const { io, calls, code } = await run(["still", "Main"]);
		expect(code).toBe(0);
		expect(calls.ensureBrowser).toHaveLength(1);
		const stderr = io.err.join("");
		expect(stderr).toContain("Downloading chrome-headless-shell (first run only)");
		expect(stderr).toContain("Downloaded chrome-headless-shell 159.0.8154.112 to /cache/chrome");
		const own = await run(["still", "Main", `--browser-executable=${process.execPath}`]);
		expect(own.code).toBe(0);
		expect(own.calls.ensureBrowser).toBeUndefined();
	});

	it("rejects invalid flags with exit code 2", async () => {
		for (const argv of [
			["render", "Main", "--crf=abc", "--json"],
			["render", "Main", "--unknown-flag", "--json"],
			["render", "Main", "--frames=9-1", "--json"],
			["render", "Main", "--props=[1]", "--json"],
			["render", "Main", "out/x.avi", "--json"],
			["render", "Main", "out/x", "--json"],
			["render", "Main", "--frames=200-300", "--json"],
		]) {
			const { io, code } = await run(argv);
			expect(code, argv.join(" ")).toBe(2);
			const result = parseJson(io);
			expect(validate("render", result)).toBeNull();
			expect(result).toMatchObject({ ok: false, error: { code: "E_INVALID_ARGUMENT" } });
		}
	});

	it("prints concise human output", async () => {
		const { io, code } = await run(["render", "Main"]);
		expect(code).toBe(0);
		expect(io.out.join("")).toMatch(/^Rendered Main to .*Main\.mp4 in \d+\.\ds\n$/);
		expect(io.err.join("")).toContain("warning: Config.setRspack() has no effect.");
	});
});

describe("still", () => {
	it("renders a frame counted from the end with the still format", async () => {
		const { io, calls, code } = await run([
			"still",
			"Main",
			"--frame=-1",
			"--image-format=jpeg",
			"--json",
		]);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("still", result)).toBeNull();
		expect(result).toMatchObject({
			frame: 19,
			imageFormat: "jpeg",
			output: join(cwd, "out", "Main.jpeg"),
		});
		expect(calls.renderStill?.[0]).toMatchObject({ frame: 19, imageFormat: "jpeg" });
	});

	it("rejects a frame outside the composition", async () => {
		const { io, code } = await run(["still", "Main", "--frame=20", "--json"]);
		expect(code).toBe(2);
		expect(parseJson(io)).toMatchObject({ error: { code: "E_INVALID_ARGUMENT" } });
	});
});

describe("compositions", () => {
	it("lists compositions in JSON and quietly as ids", async () => {
		const json = await run(["compositions", "--json"]);
		const result = parseJson(json.io);
		expect(validate("compositions", result)).toBeNull();
		expect(result.compositions).toEqual([
			{
				id: "Main",
				width: 16,
				height: 8,
				fps: 30,
				durationInFrames: 20,
				defaultProps: { title: "hello" },
			},
		]);
		const quiet = await run(["compositions", "-q"]);
		expect(quiet.io.out.join("")).toBe("Main\n");
	});
});

describe("frames", () => {
	it("renders evenly spaced frames into a contact sheet", async () => {
		const { io, calls, code } = await run([
			"frames",
			"Main",
			"--count=5",
			"--cell-width=32",
			"--json",
		]);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("frames", result)).toBeNull();
		expect(result.frames).toEqual([0, 5, 10, 14, 19]);
		expect(result.grid).toEqual({ columns: 3, rows: 2, cellWidth: 32, cellHeight: 16, padding: 4 });
		expect(calls.renderFrames?.[0]).toMatchObject({ frames: [0, 5, 10, 14, 19], outputDir: null });
		expect(existsSync(result.output as string)).toBe(true);
		// Each tile carries its frame number: white digits on a black box in its top-left corner.
		let sheet: Buffer | undefined;
		await decodePngs(process.env.MOTIO_FFMPEG ?? "ffmpeg", [result.output as string], (_, rgba) => {
			sheet = Buffer.from(rgba);
		});
		const { width } = pngSize(readFileSync(result.output as string));
		const pixel = (x: number, y: number) => sheet?.[(y * width + x) * 4];
		// The second tile (frame 5, grey 50) starts at x = 4 + 32 + 4; the font dot is 2 px.
		expect(pixel(40, 4)).toBe(0);
		expect(pixel(42, 6)).toBe(255);
		expect(pixel(60, 14)).toBe(50);
	});
});

describe("check determinism", () => {
	it("passes when every run gives the same pixels", async () => {
		const { io, calls, code } = await run([
			"check",
			"determinism",
			"Main",
			"--frames=0-5",
			"--concurrency=2",
			"--json",
		]);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("check-determinism", result)).toBeNull();
		expect(result).toMatchObject({
			deterministic: true,
			mismatches: [],
			frames: [0, 1, 2, 3, 4, 5],
		});
		expect(
			calls.renderFrames?.map((c) => [
				c.concurrency,
				(c.frameOrder as (f: number[]) => number[])([1, 2]),
			]),
		).toEqual([
			[1, [1, 2]],
			[1, [2, 1]],
			[2, [1, 2]],
			[2, [2, 1]],
		]);
	});

	it("compares every run with a new page per frame with --reference fresh", async () => {
		const { io, calls, code } = await run(
			["check", "determinism", "Main", "--frames=0-5", "--reference=fresh", "--json"],
			// The reference (run 0) differs on frame 2 from runs that agree with each other.
			{ level: (frame, run) => (frame === 2 && run === 0 ? 77 : frame * 10) },
		);
		expect(code).toBe(3);
		const result = parseJson(io);
		expect(validate("check-determinism", result)).toBeNull();
		expect(result.reference).toBe("fresh");
		expect((result.runs as unknown[])[0]).toEqual({
			order: "ascending",
			concurrency: 1,
			freshPage: true,
		});
		expect(result.runs).toHaveLength(5);
		expect((result.mismatches as Array<{ frame: number }>).map((m) => m.frame)).toEqual([2]);
		expect(calls.renderFrames?.map((c) => c.recycleEveryNFrames)).toEqual([
			1,
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	it("keeps the default reference and refuses an unknown one", async () => {
		const ok = await run(["check", "determinism", "Main", "--frames=0-1", "--json"]);
		expect(parseJson(ok.io)).toMatchObject({ reference: "runs" });
		expect(ok.calls.renderFrames).toHaveLength(4);
		const bad = await run(["check", "determinism", "Main", "--reference=page", "--json"]);
		expect(bad.code).toBe(2);
	});

	it("reports frames whose pixels differ between runs, with exit code 3", async () => {
		const { io, code } = await run(["check", "determinism", "Main", "--frames=0-5", "--json"], {
			level: (frame, run) => (frame === 3 && run === 2 ? 99 : frame * 10),
		});
		expect(code).toBe(3);
		const result = parseJson(io);
		expect(validate("check-determinism", result)).toBeNull();
		expect(result.deterministic).toBe(false);
		const mismatches = result.mismatches as Array<{ frame: number; hashes: string[] }>;
		expect(mismatches.map((m) => m.frame)).toEqual([3]);
		expect(new Set(mismatches[0]?.hashes).size).toBe(2);
		expect(result.diagnosis).toMatchObject({ cause: "race" });
	});

	it("reads differences confined to one column of pixels as rasterisation", async () => {
		// Every run draws the seam column at x 5 of frame 2 a little differently, as Chrome did
		// with stale tile memory under two sliding scenes; the rest of the frame is identical.
		const { io, code } = await run(["check", "determinism", "Main", "--frames=0-3", "--json"], {
			pixel: (frame, run, x) => (frame === 2 && x === 5 ? 100 + run : frame * 10),
		});
		expect(code).toBe(3);
		const result = parseJson(io);
		expect(validate("check-determinism", result)).toBeNull();
		expect(result.mismatches).toEqual([
			expect.objectContaining({
				frame: 2,
				differingPixels: 8,
				region: { x: 5, y: 0, width: 1, height: 8 },
			}),
		]);
		expect(result.diagnosis).toMatchObject({ cause: "raster", pattern: "random" });
		expect((result.diagnosis as { message: string }).message).toMatch(/at most 8 pixels/);
	});

	it("suggests --canvas=software when the differences lie inside a canvas drawn on the GPU", async () => {
		const setup = {
			// Frame 2 differs in every run across a canvas covering the frame.
			pixel: (frame: number, run: number) => (frame === 2 ? 100 + run : frame * 10),
			canvases: () => [{ x: 0, y: 0, width: 16, height: 8 }],
		};
		const gpu = await run(
			["check", "determinism", "Main", "--frames=0-3", "--canvas=gpu", "--json"],
			setup,
		);
		expect(gpu.code).toBe(3);
		const result = parseJson(gpu.io);
		expect(validate("check-determinism", result)).toBeNull();
		expect(result.diagnosis).toMatchObject({ cause: "canvas", pattern: "random" });
		expect((result.diagnosis as { message: string }).message).toMatch(/--canvas=software/);
		// Only the first run reads where the canvases are.
		const asked = (gpu.calls.renderFrames ?? []).map((o) => typeof o.onCanvasRegions);
		expect(asked).toEqual(["function", "undefined", "undefined", "undefined"]);
		// Canvases drawn in software (the default) are not the suspect.
		const software = await run(["check", "determinism", "Main", "--frames=0-3", "--json"], setup);
		expect(parseJson(software.io).diagnosis).toMatchObject({ cause: "random" });
		expect(software.calls.renderFrames?.[0]?.onCanvasRegions).toBeUndefined();
	});

	it("prints the differing frames as ranges with the likely cause", async () => {
		// Every run draws every frame differently, as with Math.random().
		const { io, code } = await run(["check", "determinism", "Main", "--frames=0-9"], {
			level: (frame, run) => frame + run * 20,
		});
		expect(code).toBe(3);
		expect(io.out.join("")).toBe(
			[
				"Not deterministic: 10 of 10 frames differ between runs.",
				"Frames: 0-9",
				"Every run drew these frames differently: the pixels probably depend on something random or on the clock (Math.random(), Date.now(), performance.now(), an animation running on real time). Use random(seed) and derive motion from useCurrentFrame().",
				"",
			].join("\n"),
		);
	});
});

describe("check flicker", () => {
	it("flags a one-frame glitch but not steady motion", async () => {
		const { io, code } = await run(["check", "flicker", "Main", "--json"], {
			level: (frame) => (frame === 7 ? 250 : frame * 5),
		});
		expect(code).toBe(3);
		const result = parseJson(io);
		expect(validate("check-flicker", result)).toBeNull();
		expect((result.flagged as Array<{ frame: number }>).map((f) => f.frame)).toEqual([7]);
	});

	it("passes on smooth frames", async () => {
		const { io, code } = await run(["check", "flicker", "Main", "--threshold=0.01", "--json"]);
		expect(code).toBe(0);
		expect(parseJson(io)).toMatchObject({ clean: true, flagged: [], frames: 20, threshold: 0.01 });
	});
});

describe("check layout", () => {
	const title = (width: number) => ({
		blocks: [
			{
				selector: "#title",
				text: "Title",
				opacity: 1,
				box: { x: 2, y: 2, width, height: 3 },
				clip: null,
				coveredBy: null,
			},
		],
		overlaps: [],
	});

	it("exits with 3 and says where the text is cut", async () => {
		// Too wide for the 16 px composition from frame 10 on.
		const text = (frame: number) => title(frame >= 10 ? 30 : 8);
		const json = await run(["check", "layout", "Main", "--count=4", "--json"], { text });
		expect(json.code).toBe(3);
		const result = parseJson(json.io);
		expect(validate("check-layout", result)).toBeNull();
		expect(result).toMatchObject({
			frames: [0, 6, 13, 19],
			texts: 1,
			clean: false,
			problems: [{ kind: "out-of-frame", frames: [13, 19], overflow: { right: 16 } }],
		});
		// Each frame with the one beside it, rendered once.
		expect(json.calls.renderFrames?.[0]?.frames).toEqual([0, 1, 6, 7, 13, 14, 18, 19]);

		const human = await run(["check", "layout", "Main", "--count=4"], { text });
		const lines = human.io.out.join("");
		expect(lines).toContain('"Title" is cut by the frame: 16 px past the right edge.');
		expect(lines).toContain("frames 13-19, #title");
	});

	it("passes when every text fits", async () => {
		const { io, code } = await run(["check", "layout", "Main", "--json"], {
			text: () => title(8),
		});
		expect(code).toBe(0);
		expect(parseJson(io)).toMatchObject({ clean: true, problems: [], texts: 1 });
	});
});

describe("browser ensure", () => {
	it("downloads through the renderer", async () => {
		const { io, code } = await run(["browser", "ensure", "--json"]);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("browser-ensure", result)).toBeNull();
		expect(result).toMatchObject({
			executablePath: "/cache/chrome",
			downloaded: true,
			source: "pinned",
		});
	});

	it("checks a user browser without downloading", async () => {
		const { io, code, calls } = await run([
			"browser",
			"ensure",
			"--browser-executable",
			process.execPath,
			"--json",
		]);
		expect(code).toBe(0);
		expect(parseJson(io)).toMatchObject({ executablePath: process.execPath, source: "user" });
		expect(calls.ensureBrowser).toBeUndefined();
	});
});

describe("FFmpeg resolution (D-065)", () => {
	const pinned = {
		ffmpeg: "/cache/ffmpeg/8.1.3-1/linux-x64/bin/ffmpeg",
		ffprobe: "/cache/ffmpeg/8.1.3-1/linux-x64/bin/ffprobe",
		source: "package" as const,
		pinned: { version: "8.1.3", build: 1 },
	};

	async function runWith(
		argv: string[],
		overrides: Partial<Parameters<typeof testDeps>[2]>,
		rendererOverrides: Partial<ReturnType<typeof fakeRenderer>["renderer"]> = {},
	) {
		const io = testIo(cwd);
		const { renderer, calls } = fakeRenderer();
		const { bundler } = fakeBundler();
		const code = await runCli(
			argv,
			io,
			testDeps({ ...renderer, ...rendererOverrides }, bundler, overrides),
		);
		return { io, calls, code };
	}

	it("render passes the resolved FFmpeg to the renderer and records it in the result", async () => {
		const { io, calls, code } = await runWith(
			["render", "Main", "--json"],
			{ resolveFfmpeg: async () => pinned },
			{
				probeFfmpeg: async (path) => ({
					path,
					version: "8.1.3",
					encoders: new Set(),
					decoders: new Set(),
				}),
			},
		);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("render", result)).toBeNull();
		expect(result.ffmpeg).toEqual({
			path: pinned.ffmpeg,
			version: "8.1.3",
			source: "package",
			build: 1,
		});
		expect(calls.renderMedia?.[0]).toMatchObject({
			ffmpegExecutable: pinned.ffmpeg,
			ffprobeExecutable: pinned.ffprobe,
		});
	});

	it("ffmpeg ensure fails with a stable code when @motiojs/ffmpeg is not installed", async () => {
		const { io, code } = await runWith(
			["ffmpeg", "ensure", "--json"],
			{},
			{
				loadFfmpegPackage: async () => null,
			},
		);
		expect(code).toBe(1);
		const result = parseJson(io);
		expect(validate("ffmpeg-ensure", result)).toBeNull();
		expect(result.error).toMatchObject({ code: "E_FFMPEG_PACKAGE_MISSING" });
	});

	it("ffmpeg ensure installs through the package and reports the build", async () => {
		const progress: number[] = [];
		const { io, code } = await runWith(
			["ffmpeg", "ensure", "--json"],
			{},
			{
				loadFfmpegPackage: async () => ({
					ensureFfmpeg: async (o) => {
						o?.onProgress?.({ downloadedBytes: 1, totalBytes: 2 });
						progress.push(1);
						return {
							ffmpeg: pinned.ffmpeg,
							ffprobe: pinned.ffprobe,
							version: "8.1.3",
							build: 1,
							platform: "linux-x64",
							directory: "/cache/ffmpeg/8.1.3-1/linux-x64",
							downloaded: true,
						};
					},
				}),
			},
		);
		expect(code).toBe(0);
		const result = parseJson(io);
		expect(validate("ffmpeg-ensure", result)).toBeNull();
		expect(result).toMatchObject({ ffmpeg: pinned.ffmpeg, downloaded: true, build: 1 });
		expect(progress).toEqual([1]);
	});

	it("doctor reports a resolution error as a failed check", async () => {
		const { io, code } = await runWith(["doctor", "--json"], {
			resolveFfmpeg: async () => {
				throw Object.assign(new Error("no build for win32-arm64"), {
					code: "E_FFMPEG_UNSUPPORTED_PLATFORM",
				});
			},
		});
		expect(code).toBe(3);
		const result = parseJson(io);
		expect(validate("doctor", result)).toBeNull();
		expect((result.checks as Array<Record<string, unknown>>)[1]).toMatchObject({
			name: "ffmpeg",
			status: "fail",
			details: { code: "E_FFMPEG_UNSUPPORTED_PLATFORM" },
		});
	});

	it("doctor fails, with the fix, when the pinned archives are not published", async () => {
		const { io, code } = await runWith(
			["doctor", "--json"],
			{ resolveFfmpeg: async () => null },
			{
				loadFfmpegPackage: async () => ({
					archivesPublished: () => false,
					FFMPEG_VERSION: "8.1.3",
					FFMPEG_BUILD: 1,
					ensureFfmpeg: async () => {
						throw new Error("must not download");
					},
				}),
			},
		);
		expect(code).toBe(3);
		const result = parseJson(io);
		expect(validate("doctor", result)).toBeNull();
		const ffmpeg = (result.checks as Array<{ name: string; status: string; message: string }>)[1];
		expect(ffmpeg).toMatchObject({ name: "ffmpeg", status: "fail" });
		expect(ffmpeg?.message).toContain(
			"the archives of its pinned FFmpeg 8.1.3-1 are not published yet",
		);
		expect(ffmpeg?.message).toContain(
			"Fix: remove @motiojs/ffmpeg from the project's dependencies",
		);
		// The same check after the renderer fell back to PATH.
		const fallback = await runWith(["doctor", "--json"], {
			resolveFfmpeg: async () => ({
				ffmpeg: process.env.MOTIO_FFMPEG ?? "ffmpeg",
				ffprobe: "ffprobe",
				source: "path",
				fallback: { reason: "unpublished", message: "not published" },
			}),
		});
		const check = (parseJson(fallback.io).checks as Array<{ status: string; message: string }>)[1];
		expect(check?.status).toBe("fail");
		expect(check?.message).toMatch(/Renders use FFmpeg \S+ from PATH meanwhile/);
	});

	it("doctor reports a pinned build that is not downloaded yet, without downloading", async () => {
		const asked: unknown[] = [];
		const { io } = await runWith(["doctor", "--json"], {
			resolveFfmpeg: async (options) => {
				asked.push(options);
				return null;
			},
		});
		const result = parseJson(io);
		expect(validate("doctor", result)).toBeNull();
		const ffmpeg = (result.checks as Array<{ name: string; status: string; message: string }>)[1];
		expect(ffmpeg).toMatchObject({ name: "ffmpeg", status: "warn" });
		expect(ffmpeg?.message).toContain("motio ffmpeg ensure");
		expect(asked).toEqual([{ download: false }]);
	});
});

describe("doctor", () => {
	it("runs every check and validates against the schema", async () => {
		const { io } = await run(["doctor", "--json"]);
		const result = parseJson(io);
		expect(validate("doctor", result)).toBeNull();
		const checks = result.checks as Array<{ name: string; message: string }>;
		const names = checks.map((c) => c.name);
		// A project without a config file is told so in Motio's words.
		expect(checks.find((c) => c.name === "config")?.message).toBe(
			"No config file; defaults apply.",
		);
		expect(names).toEqual([
			"node",
			"ffmpeg",
			"ffprobe",
			"browser",
			"config",
			"entry-point",
			"compatibility",
		]);
	});

	it("explains what ffprobe is for when it is missing", async () => {
		const io = testIo(cwd);
		const { renderer } = fakeRenderer();
		await runCli(
			["doctor", "--json"],
			io,
			testDeps(renderer, fakeBundler().bundler, {
				resolveFfmpeg: async () => ({
					ffmpeg: process.env.MOTIO_FFMPEG ?? "ffmpeg",
					ffprobe: join(cwd, "no-ffprobe"),
					source: "path",
				}),
			}),
		);
		const checks = parseJson(io).checks as Array<{ name: string; message: string }>;
		const ffprobe = checks.find((c) => c.name === "ffprobe")?.message;
		expect(ffprobe).toContain(
			"it reads media files (durations, audio tracks) and comes with FFmpeg",
		);
		expect(ffprobe).not.toContain("M3");
	});
});

describe("human output", () => {
	it("aligns the columns of the composition list", async () => {
		const { io } = await run(["compositions"], {
			compositions: [
				{ ...COMPOSITION, id: "Intro", width: 1920, height: 1080, durationInFrames: 150 },
				{
					...COMPOSITION,
					id: "Vertical",
					width: 1080,
					height: 1920,
					fps: 60,
					durationInFrames: 90,
				},
			],
		});
		expect(io.out.join("")).toBe(
			[
				"Intro     1920x1080  30 fps  150 frames  (5.00s)",
				"Vertical  1080x1920  60 fps   90 frames  (1.50s)",
				"",
			].join("\n"),
		);
		expect(io.err.join("")).not.toContain("Entry point");
	});

	it("reports the time the command took, with the rendering share", () => {
		expect(timing(6300, 1000)).toBe("6.3s (rendering 1.0s)");
		expect(timing(1050, 1000)).toBe("1.1s");
	});

	it("prints no progress for a short render outside a terminal", async () => {
		const { renderer } = fakeRenderer();
		renderer.renderMedia = async (o) => {
			for (let i = 0; i <= 20; i++) {
				o.onProgress?.({ renderedFrames: i, encodedFrames: 0, progress: i / 20 });
			}
			return {};
		};
		const io = testIo(cwd);
		expect(await runCli(["render", "Main"], io, testDeps(renderer, fakeBundler().bundler))).toBe(0);
		expect(io.err.join("")).not.toContain("Rendering ");
		expect(io.out.join("")).toMatch(/^Rendered Main to .*Main\.mp4 in \d+\.\ds/);
	});

	it("logs progress at most every 5 s outside a terminal", () => {
		const io = testIo(cwd);
		let now = 0;
		const reporter = new Reporter(io, false, "info", () => now);
		for (let second = 0; second <= 12; second++) {
			now = second * 1000;
			reporter.progress("Rendering", second / 12, `(${second} rendered)`);
		}
		expect(io.err).toEqual(["Rendering 42% (5 rendered)\n", "Rendering 83% (10 rendered)\n"]);
	});
});

describe("general", () => {
	it("prints help and rejects unknown commands", async () => {
		const help = await run(["--help"]);
		expect(help.io.out.join("")).toContain("check determinism");
		const helpJson = await run(["--json"]);
		expect(validate("help", parseJson(helpJson.io))).toBeNull();
		const unknown = await run(["paint", "--json"]);
		expect(unknown.code).toBe(2);
		expect(validate("render", parseJson(unknown.io))).toBeNull();
		const commandHelp = await run(["check", "flicker", "--help"]);
		expect(commandHelp.io.out.join("")).toContain("--threshold");
	});

	it("suggests the closest command and lists the commands of a group", async () => {
		const typo = await run(["rendr", "src/index.ts", "Main"]);
		expect(typo.code).toBe(2);
		expect(typo.io.err.join("")).toBe(
			'error: Unknown command "rendr". Did you mean motio render? Run motio --help for the commands.\n',
		);
		expect((await run(["chek", "flicker"])).io.err.join("")).toContain(
			"Did you mean motio check flicker?",
		);
		const group = await run(["check"]);
		expect(group.io.err.join("")).toContain(
			'"check" needs a subcommand: motio check determinism, motio check flicker or motio check layout.',
		);
		const flag = await run(["render", "Main", "--codex=h265"]);
		expect(flag.code).toBe(2);
		expect(flag.io.err.join("")).toContain("Unknown flag --codex. Did you mean --codec?");
		const still = await run(["still", "Main", "--frames=3"]);
		expect(still.io.err.join("")).toContain("Did you mean --frame?");
	});

	it("prints the version with --version and -v", async () => {
		const { version } = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { version: string };
		for (const flag of ["--version", "-v"]) {
			const result = await run([flag]);
			expect(result.code).toBe(0);
			expect(result.io.out.join("")).toBe(`${version}\n`);
		}
		const json = await run(["--version", "--json"]);
		const payload = parseJson(json.io);
		expect(validate("version", payload)).toBeNull();
		expect(payload).toEqual({ ok: true, command: "version", version, warnings: [] });
	});
});
