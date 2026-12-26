// End-to-end proof of @motiojs/rive: fixtures/rive, written against
// @remotion/rive, bundled with @motiojs/bundler (Remotion specifiers aliased to Motio) and
// rendered with @motiojs/renderer, matches the stills recorded from Remotion 4.0.545
// (fixtures/rive/__golden__/remotion). The Rive runtime's WebAssembly module comes from unpkg, as in
// Remotion (D-061); here the page loads the same file from the installed package, so the result does
// not depend on the network.
import { readFileSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBundle } from "@motiojs/bundler";
import {
	type HeadlessBrowser,
	openBrowser,
	renderStill,
	selectComposition,
} from "@motiojs/renderer";
import {
	type Comparison,
	compareImages,
	decodeImage,
	MAX_BLOCK_DIFFERENCE,
} from "@motiojs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, "../../../fixtures/rive");
const GOLDEN = join(FIXTURE, "__golden__/remotion");
const frames = JSON.parse(readFileSync(join(FIXTURE, "frames.json"), "utf8")) as Record<
	string,
	number[]
>;

// ROADMAP M1 thresholds.
const MEAN_SSIM = 0.99;
const MIN_PSNR_DB = 40;
const WORST_SSIM = 0.97;

const require = createRequire(import.meta.url);
const packageDir = (name: string) => dirname(require.resolve(`${name}/package.json`));

// The fixture declares no dependencies, so every module it imports is aliased from here.
const aliases: Record<string, string> = {
	remotion: require.resolve("@motiojs/motio"),
	"@remotion/rive": resolve(here, "../dist/index.js"),
};

/** Loads the runtime's module from the bundle instead of `RIVE_WASM_URL`. */
const localRuntime = {
	name: "rive-wasm-from-the-package",
	enforce: "pre" as const,
	transform(code: string, id: string) {
		if (!id.endsWith("packages/rive/dist/runtime.js")) return null;
		const local = code.replace(
			"=> RIVE_WASM_URL",
			'=> new URL("rive.wasm", document.baseURI).href',
		);
		if (local === code) throw new Error("runtime.js no longer passes RIVE_WASM_URL to the runtime");
		return { code: local, map: null };
	},
};

let outDir: string;
/** One browser for every still, each in a new page: starting one takes longer than a still. */
let browser: HeadlessBrowser;
let serveUrl: string;
const scores: Array<{ id: string; frame: number } & Comparison> = [];

beforeAll(async () => {
	outDir = await mkdtemp(join(tmpdir(), "motio-rive-golden-"));
	const bundle = await createBundle({
		entryPoint: "src/index.ts",
		rootDir: FIXTURE,
		outDir,
		compat: { aliases },
		viteOverride: (config) => ({
			...config,
			plugins: [...(config.plugins ?? []), localRuntime],
			resolve: {
				...config.resolve,
				alias: [
					{ find: /^react$/, replacement: require.resolve("react") },
					{ find: /^react\/(.*)$/, replacement: `${packageDir("react")}/$1` },
					{ find: /^react-dom$/, replacement: require.resolve("react-dom") },
					{ find: /^react-dom\/(.*)$/, replacement: `${packageDir("react-dom")}/$1` },
				],
			},
		}),
	});
	await copyFile(require.resolve("@rive-app/canvas-advanced/rive.wasm"), join(outDir, "rive.wasm"));
	serveUrl = bundle.serveUrl;
	browser = await openBrowser("chrome");
}, 120_000);

afterAll(async () => {
	await browser?.close({ silent: true });
	if (outDir) await rm(outDir, { recursive: true, force: true });
	if (scores.length > 0) {
		const lines = scores.map(
			(s) => `${s.id} ${s.frame}: SSIM ${s.ssim.toFixed(5)}, PSNR ${s.psnr.toFixed(2)} dB`,
		);
		console.log(`@motiojs/rive against Remotion 4.0.545:\n${lines.join("\n")}`);
	}
});

describe("RemotionRiveCanvas matches Remotion's reference stills", () => {
	it("every frame of frames.json", async () => {
		for (const [id, list] of Object.entries(frames)) {
			const composition = await selectComposition({
				serveUrl,
				id,
				inputProps: {},
				puppeteerInstance: browser,
			});
			for (const frame of list) {
				// Remotion draws canvases on the GPU, and so must the parity check (Motio's default draws
				// transparent canvases in software, 37 dB from Remotion's here).
				const { buffer } = await renderStill({
					serveUrl,
					composition,
					frame,
					imageFormat: "png",
					canvas: "gpu",
					puppeteerInstance: browser,
				});
				if (!buffer) throw new Error("renderStill returned no buffer");
				const ours = await decodeImage(buffer);
				const ref = await decodeImage(
					readFileSync(join(GOLDEN, id, `${String(frame).padStart(4, "0")}.png`)),
				);
				scores.push({ id, frame, ...compareImages("rive", id, frame, ours, ref) });
			}
		}
		const failing = scores.filter(
			(s) => s.ssim < WORST_SSIM || s.psnr < MIN_PSNR_DB || s.block.max > MAX_BLOCK_DIFFERENCE,
		);
		expect(
			failing,
			"frames under the worst-frame SSIM or the PSNR threshold, or with a block over the block threshold",
		).toEqual([]);
		const mean = scores.reduce((sum, s) => sum + s.ssim, 0) / scores.length;
		expect(mean).toBeGreaterThanOrEqual(MEAN_SSIM);
	}, 180_000);
});
