import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import type { Concurrency } from "@motiojs/compat/config";
import { Flags, parseCommandArgs } from "../args.js";
import type { CommandContext, CommandResult } from "../context.js";
import { EXIT, usageError } from "../errors.js";
import { commandFfmpeg } from "../ffmpeg.js";
import { CAPTURE_FLAGS, PROJECT_FLAGS } from "../flags.js";
import {
	blockFlicker,
	blockThresholdFor,
	compareRuns,
	type DeterminismMismatch,
	diagnoseMismatches,
	FLICKER_BLOCK_SIZE,
	type FlickerFrame,
	type FrameSize,
	formatFrameList,
	hashPixels,
	isFlicker,
	meanAbsoluteDifference,
	type PixelDifference,
	pixelDifference,
	pngSize,
	type Rect,
	unionRegion,
	withTimeModelHint,
} from "../frames/compare.js";
import { decodePngs } from "../frames/ffmpeg.js";
import {
	describeLayoutProblem,
	findLayoutProblems,
	formatCheckedFrames,
	type LayoutSample,
	layoutSamples,
} from "../frames/layout.js";
import { framesInRange, renderToFiles } from "../frames/render-to-files.js";
import { parseConcurrency, parseFrameRange } from "../options.js";
import { compositionJson, openProject, selectComposition } from "../project.js";
import type { TextLayout } from "../renderer-api.js";

const CHECK_FLAGS = {
	...PROJECT_FLAGS,
	scale: CAPTURE_FLAGS.scale,
	concurrency: CAPTURE_FLAGS.concurrency,
	frames: {
		type: "string",
		description: "Frames to check: 0-59, 100-, ... (default: up to 60 from the start).",
	},
} as const;

export const DETERMINISM_FLAGS = {
	...CHECK_FLAGS,
	reference: {
		type: "string",
		description:
			"Motio: what each run is compared with: runs (the first run, default) or fresh (every frame on a new page, which also catches pixels that depend on the frames a page rendered before).",
	},
} as const;

/** What `check determinism` compares every run with. */
export type DeterminismReference = "runs" | "fresh";

export const FLICKER_FLAGS = {
	...CHECK_FLAGS,
	threshold: {
		type: "string",
		description:
			"Minimum mean difference from both neighbours, 0 to 1 (default 0.02); each 16 px block is held to five times it, so a small element shown for one frame is caught.",
	},
} as const;

export const LAYOUT_FLAGS = {
	...PROJECT_FLAGS,
	concurrency: CAPTURE_FLAGS.concurrency,
	frames: {
		type: "string",
		description: "Frames to sample from: 0-59, 100-, ... (default: the whole composition).",
	},
	count: {
		type: "string",
		description:
			"Frames to look at, evenly spaced (default 24); each is rendered with the one beside it, to leave out what is moving.",
	},
} as const;

/** Frames `check layout` looks at by default. */
const DEFAULT_LAYOUT_COUNT = 24;

/** Default checked range: the whole composition up to 60 frames. */
const DEFAULT_MAX_FRAMES = 60;

function checkPositionals(positionals: readonly string[]): { entry?: string; id?: string } {
	if (positionals.length > 2) throw usageError(`Too many arguments: ${positionals.join(" ")}.`);
	if (positionals.length === 2)
		return { entry: positionals[0] as string, id: positionals[1] as string };
	return positionals[0] ? { id: positionals[0] } : {};
}

async function prepare(
	ctx: CommandContext,
	argv: readonly string[],
	specs: typeof CHECK_FLAGS | typeof DETERMINISM_FLAGS | typeof LAYOUT_FLAGS,
	/** Without `--frames`: the first 60 frames, or all of them. */
	defaultMax = DEFAULT_MAX_FRAMES,
) {
	const { positionals, values } = parseCommandArgs(argv, specs);
	const flags = new Flags(values);
	const { entry, id } = checkPositionals(positionals);
	const rangeFlag = flags.string("frames");
	const range = rangeFlag ? parseFrameRange(rangeFlag) : undefined;
	const concurrencyFlag = flags.string("concurrency");
	const scale = flags.number("scale", (n) => n > 0 && n <= 16, "a number above 0 and at most 16");
	const project = await openProject(ctx, flags, entry);
	const composition = await selectComposition(ctx, project, flags, id);
	let frames = framesInRange(range, composition.durationInFrames);
	if (!range) frames = frames.slice(0, defaultMax);
	if (frames.length === 0)
		throw usageError(`--frames ${rangeFlag} selects no frame of ${composition.id}.`);
	return {
		flags,
		project,
		composition,
		frames,
		scale,
		concurrency: concurrencyFlag ? parseConcurrency(concurrencyFlag) : undefined,
	};
}

/** One render of `check determinism`. */
export interface DeterminismRun {
	order: "ascending" | "descending";
	concurrency: Concurrency;
	frameOrder: (frames: number[]) => number[];
	/** Every frame on a new page: the reference without any history. */
	freshPage?: true;
}

/**
 * The runs of `check determinism`: two orders at concurrency 1 and at a higher concurrency. With
 * the `fresh` reference a first run renders every frame on a new page, and every other run is
 * compared with it: two runs whose pages carry the same history agree with each other even when
 * both are wrong (a transform change below Blink's raster tolerance, D-072), a new page has none.
 */
export function determinismRuns(
	highConcurrency: Concurrency,
	reference: DeterminismReference = "runs",
): DeterminismRun[] {
	const ascending = (frames: number[]) => [...frames].sort((a, b) => a - b);
	const descending = (frames: number[]) => [...frames].sort((a, b) => b - a);
	const runs: DeterminismRun[] = [
		{ order: "ascending", concurrency: 1 as Concurrency, frameOrder: ascending },
		{ order: "descending", concurrency: 1 as Concurrency, frameOrder: descending },
		{ order: "ascending", concurrency: highConcurrency, frameOrder: ascending },
		{ order: "descending", concurrency: highConcurrency, frameOrder: descending },
	];
	if (reference === "fresh") {
		runs.unshift({
			order: "ascending",
			concurrency: 1 as Concurrency,
			frameOrder: ascending,
			freshPage: true,
		});
	}
	return runs;
}

/**
 * Fills in how many pixels of each differing frame changed against the first run, and where:
 * differences confined to a few lines of pixels point to rasterisation rather than content
 * (`diagnoseMismatches`). Decodes only the differing frames, one at a time.
 */
async function measureMismatches(
	ffmpeg: string,
	mismatches: DeterminismMismatch[],
	runFiles: ReadonlyArray<ReadonlyMap<number, string>>,
	imageRegions: ReadonlyMap<number, readonly Rect[]>,
): Promise<FrameSize | undefined> {
	let size: FrameSize | undefined;
	for (const mismatch of mismatches) {
		const runIndexes = mismatch.hashes
			.map((hash, i) => (i === 0 || hash !== mismatch.hashes[0] ? i : -1))
			.filter((i) => i >= 0);
		const files = runIndexes.map((i) => runFiles[i]?.get(mismatch.frame) as string);
		size ??= pngSize(await readFile(files[0] as string));
		const width = size.width;
		let first: Uint8Array | undefined;
		let most: PixelDifference | undefined;
		let region: Rect | undefined;
		const images = imageRegions.get(mismatch.frame);
		await decodePngs(ffmpeg, files, (i, rgba) => {
			if (i === 0) {
				first = Uint8Array.from(rgba);
				return;
			}
			const difference = pixelDifference(first as Uint8Array, rgba, width, images ?? []);
			if (!difference) return;
			if (!most || difference.pixels > most.pixels) most = difference;
			region = unionRegion(region, difference.region);
		});
		mismatch.differingPixels = most?.pixels ?? 0;
		if (region) mismatch.region = region;
		if (most) {
			mismatch.faintPixels = most.faint;
			if (images) mismatch.imagePixels = most.inside;
		}
	}
	return size;
}

/**
 * `motio check determinism [entry] <composition-id>`: renders the frames in two orders at two
 * concurrencies and compares the hashes of the decoded pixels.
 */
export async function checkDeterminismCommand(
	ctx: CommandContext,
	argv: readonly string[],
): Promise<CommandResult> {
	const { flags, project, composition, frames, scale, concurrency } = await prepare(
		ctx,
		argv,
		DETERMINISM_FLAGS,
	);
	const reference: DeterminismReference = flags.oneOf("reference", ["runs", "fresh"]) ?? "runs";
	// Never above the CPU threads: the renderer rejects that (1-thread CI containers).
	const high: Concurrency =
		concurrency ??
		Math.min(
			availableParallelism(),
			Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2))),
		);
	const runs = determinismRuns(high, reference);
	// The captures are transparent, so Chrome composites on the GPU and the canvas mode decides
	// how canvases are drawn: on the GPU with canvas "gpu", or when hardware GL is left to Chrome.
	const session = project.session;
	const gl = session.chromiumOptions?.gl;
	const canvasOnGpu =
		session.canvas === "gpu" ||
		(session.canvas === undefined &&
			gl !== undefined &&
			gl !== null &&
			gl !== "swangle" &&
			gl !== "swiftshader");
	const canvasRegions = new Map<number, Rect[]>();
	// Where the first run's downscaled images are: differences confined to them, by a level or two,
	// come from Chrome's image decode cache (D-091).
	const imageRegions = new Map<number, Rect[]>();
	const warningCodes = new Set<string>();
	const timeModel = session.timeModel ?? composition.timeModel ?? "frame";
	const hashes: Array<Map<number, string>> = [];
	const runFiles: Array<Map<number, string>> = [];
	const { ffmpeg } = await commandFfmpeg(ctx, project.settings);
	for (const [index, run] of runs.entries()) {
		const files = await renderToFiles(ctx, project, composition, {
			frames,
			imageFormat: "png",
			concurrency: run.concurrency,
			scale,
			frameOrder: run.frameOrder,
			...(run.freshPage ? { recycleEveryNFrames: 1 } : {}),
			...(canvasOnGpu && index === 0
				? { onCanvasRegions: (regions: Rect[], frame: number) => canvasRegions.set(frame, regions) }
				: {}),
			...(index === 0
				? { onImageRegions: (regions: Rect[], frame: number) => imageRegions.set(frame, regions) }
				: {}),
			onWarnings: (warnings) => {
				for (const w of warnings) warningCodes.add(w.code);
			},
			label: run.freshPage
				? `Run ${index + 1}/${runs.length} (a new page per frame)`
				: `Run ${index + 1}/${runs.length} (${run.order}, concurrency ${run.concurrency})`,
		});
		const runHashes = new Map<number, string>();
		await decodePngs(
			ffmpeg,
			frames.map((frame) => files.get(frame) as string),
			(i, rgba) => void runHashes.set(frames[i] as number, hashPixels(rgba)),
		);
		hashes.push(runHashes);
		runFiles.push(files);
	}
	const mismatches = compareRuns(hashes);
	const deterministic = mismatches.length === 0;
	const size = deterministic
		? undefined
		: await measureMismatches(ffmpeg, mismatches, runFiles, imageRegions);
	const diagnosis = deterministic
		? null
		: withTimeModelHint(
				diagnoseMismatches(
					mismatches,
					runs,
					size,
					canvasOnGpu ? { regions: canvasRegions } : undefined,
				),
				timeModel,
				warningCodes,
			);
	return {
		json: {
			composition: compositionJson(composition),
			frames,
			reference,
			runs: runs.map(({ order, concurrency: c, freshPage }) => ({
				order,
				concurrency: c,
				...(freshPage ? { freshPage } : {}),
			})),
			deterministic,
			mismatches,
			...(diagnosis ? { diagnosis } : {}),
		},
		human: deterministic
			? [
					reference === "fresh"
						? `Deterministic: ${frames.length} frames identical to a new page per frame across ${runs.length - 1} runs (2 orders, concurrency 1 and ${high}).`
						: `Deterministic: ${frames.length} frames identical across ${runs.length} runs (2 orders, concurrency 1 and ${high}).`,
				]
			: [
					reference === "fresh"
						? `Not deterministic: ${mismatches.length} of ${frames.length} frames differ from a new page per frame in at least one run.`
						: `Not deterministic: ${mismatches.length} of ${frames.length} frames differ between runs.`,
					`Frames: ${formatFrameList(mismatches.map((m) => m.frame))}`,
					...(diagnosis ? [diagnosis.message] : []),
				],
		exitCode: deterministic ? EXIT.ok : EXIT.checkFailed,
	};
}

/**
 * `motio check flicker [entry] <composition-id>`: flags frames that differ from both
 * neighbours by more than the threshold while the neighbours resemble each other.
 */
export async function checkFlickerCommand(
	ctx: CommandContext,
	argv: readonly string[],
): Promise<CommandResult> {
	const { flags, project, composition, frames, scale, concurrency } = await prepare(
		ctx,
		argv,
		FLICKER_FLAGS,
	);
	const threshold =
		flags.number("threshold", (n) => n > 0 && n < 1, "a number between 0 and 1") ?? 0.02;
	const files = await renderToFiles(ctx, project, composition, {
		frames,
		imageFormat: "png",
		concurrency: concurrency ?? project.config.concurrency ?? undefined,
		scale,
		label: "Rendering",
	});
	const flagged: FlickerFrame[] = [];
	const { width, height } = pngSize(await readFile(files.get(frames[0] as number) as string));
	const blockOptions = { threshold: blockThresholdFor(threshold) };
	// Sliding window of the last three decoded frames; only consecutive frames are compared.
	const window: Array<{ frame: number; rgba: Buffer }> = [];
	await decodePngs(
		(await commandFfmpeg(ctx, project.settings)).ffmpeg,
		frames.map((frame) => files.get(frame) as string),
		(index, rgba) => {
			window.push({ frame: frames[index] as number, rgba: Buffer.from(rgba) });
			if (window.length > 3) window.shift();
			const [previous, current, next] = window;
			if (!previous || !current || !next) return;
			if (current.frame !== previous.frame + 1 || next.frame !== current.frame + 1) return;
			const diffPrevious = meanAbsoluteDifference(previous.rgba, current.rgba);
			const diffNext = meanAbsoluteDifference(current.rgba, next.rgba);
			const diffNeighbours = meanAbsoluteDifference(previous.rgba, next.rgba);
			const blocks = blockFlicker(
				previous.rgba,
				current.rgba,
				next.rgba,
				width,
				height,
				blockOptions,
			);
			if (isFlicker(diffPrevious, diffNext, diffNeighbours, { threshold }) || blocks) {
				flagged.push({
					frame: current.frame,
					diffPrevious,
					diffNext,
					diffNeighbours,
					...(blocks ? { blocks } : {}),
				});
			}
		},
	);
	const clean = flagged.length === 0;
	return {
		json: {
			composition: compositionJson(composition),
			frames: frames.length,
			threshold,
			clean,
			flagged,
		},
		human: clean
			? [`No flicker in ${frames.length} frames (threshold ${threshold}).`]
			: [
					`Flicker on ${flagged.length} frame(s):`,
					...flagged.map((f) =>
						f.blocks && !isFlicker(f.diffPrevious, f.diffNext, f.diffNeighbours, { threshold })
							? `  frame ${f.frame}: ${f.blocks.blocks} block(s) of ${FLICKER_BLOCK_SIZE} px shown for this frame only, up to ${(f.blocks.maxDiff * 100).toFixed(0)}% different, in ${f.blocks.region.width}x${f.blocks.region.height} at ${f.blocks.region.x},${f.blocks.region.y}`
							: `  frame ${f.frame}: ${(f.diffPrevious * 100).toFixed(1)}% from the previous, ${(f.diffNext * 100).toFixed(1)}% from the next, neighbours ${(f.diffNeighbours * 100).toFixed(1)}% apart`,
					),
				],
		exitCode: clean ? EXIT.ok : EXIT.checkFailed,
	};
}

/**
 * `motio check layout [entry] <composition-id>`: finds text that is cut by the frame or by a box,
 * hidden behind something, or drawn over other text, on evenly spaced frames.
 */
export async function checkLayoutCommand(
	ctx: CommandContext,
	argv: readonly string[],
): Promise<CommandResult> {
	const { flags, project, composition, frames, concurrency } = await prepare(
		ctx,
		argv,
		LAYOUT_FLAGS,
		Number.POSITIVE_INFINITY,
	);
	const count = flags.integer("count", { min: 1, max: 2000 }) ?? DEFAULT_LAYOUT_COUNT;
	const samples = layoutSamples(frames, count, composition.durationInFrames);
	const wanted = [...new Set(samples.flatMap((s) => [s.frame, s.beside ?? s.frame]))];
	const layouts = new Map<number, TextLayout>();
	await renderToFiles(ctx, project, composition, {
		frames: wanted.sort((a, b) => a - b),
		imageFormat: "jpeg",
		concurrency: concurrency ?? project.config.concurrency ?? undefined,
		onTextLayout: (layout, frame) => layouts.set(frame, layout),
		label: "Reading the layout",
	});
	const layoutOf = (frame: number): TextLayout => {
		const layout = layouts.get(frame);
		if (!layout) throw new Error(`The renderer did not report the layout of frame ${frame}.`);
		return layout;
	};
	const problems = findLayoutProblems(
		samples.map(
			({ frame, beside }): LayoutSample => ({
				frame,
				layout: layoutOf(frame),
				beside: beside === null ? null : layoutOf(beside),
			}),
		),
		composition,
	);
	const clean = problems.length === 0;
	const checked = samples.map((s) => s.frame);
	const texts = new Set(checked.flatMap((f) => layoutOf(f).blocks.map((b) => b.selector))).size;
	return {
		json: { composition: compositionJson(composition), frames: checked, texts, clean, problems },
		human: clean
			? [`No layout problem in ${texts} text(s) on ${checked.length} frames.`]
			: [
					`${problems.length} layout problem(s) on ${checked.length} frames:`,
					...problems.flatMap((p) => [
						`  ${describeLayoutProblem(p)}`,
						`    frames ${formatCheckedFrames(p.frames, checked)}, ${p.element.selector}`,
					]),
					'Mark a text that is meant to look like this with data-motio-layout="ignore".',
				],
		exitCode: clean ? EXIT.ok : EXIT.checkFailed,
	};
}
