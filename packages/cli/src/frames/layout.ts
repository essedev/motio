import type { LayoutRect, TextLayout } from "../renderer-api.js";

type Block = TextLayout["blocks"][number];

/** What `check layout` reports about a text. */
export type LayoutProblemKind = "out-of-frame" | "clipped" | "covered" | "overlap";

/** The text a problem is about. */
export interface LayoutText {
	selector: string;
	text: string;
	/** Bounding box of its glyphs, in the composition's pixels. */
	box: LayoutRect;
}

/** One problem, with every checked frame it was seen on. */
export interface LayoutProblem {
	kind: LayoutProblemKind;
	/** The checked frames that show it. */
	frames: number[];
	/** The text, as it is on `worstFrame`. */
	element: LayoutText;
	/** The frame where it is worst. */
	worstFrame: number;
	/** Pixels of the text past each edge: of the frame (out-of-frame) or of `by` (clipped). */
	overflow?: { left: number; top: number; right: number; bottom: number };
	/** Share of the text that is covered, or shared with the other text, 0 to 1. */
	fraction?: number;
	/** The element that clips or covers it, or the other text of an overlap. */
	by?: { selector: string; text?: string };
}

/** A sampled frame and the one beside it, which tells the texts that stand still. */
export interface LayoutSample {
	frame: number;
	layout: TextLayout;
	/** Layout of the neighbouring frame; null in a composition of one frame. */
	beside: TextLayout | null;
}

/** Movement between two frames, in pixels, below which a text is standing still. */
const STILL_PX = 0.5;
const STILL_OPACITY = 0.01;
/** Pixels a text may stick out: side bearings and rounding, not a cut a viewer sees. */
const TOLERANCE_PX = 2;
/** Shared area below which two texts only touch. */
const MIN_OVERLAP = 0.1;
const MAX_TEXT = 80;

/**
 * The frames to look at: `count` evenly spaced ones among `available`, the ends included, each
 * with the frame beside it (the next, or the previous for the last).
 */
export function layoutSamples(
	available: readonly number[],
	count: number,
	durationInFrames: number,
): Array<{ frame: number; beside: number | null }> {
	const picked = new Set<number>();
	const last = available.length - 1;
	const n = Math.min(count, available.length);
	for (let i = 0; i < n; i++) {
		picked.add(available[n === 1 ? 0 : Math.round((i * last) / (n - 1))] as number);
	}
	return [...picked].map((frame) => ({
		frame,
		beside: frame + 1 < durationInFrames ? frame + 1 : durationInFrames > 1 ? frame - 1 : null,
	}));
}

function standsStill(block: Block, beside: TextLayout | null): boolean {
	if (!beside) return true;
	const twin = beside.blocks.find((b) => b.selector === block.selector);
	return (
		twin !== undefined &&
		Math.abs(twin.opacity - block.opacity) <= STILL_OPACITY &&
		(["x", "y", "width", "height"] as const).every(
			(side) => Math.abs(twin.box[side] - block.box[side]) <= STILL_PX,
		)
	);
}

/** How far `box` goes past each edge of `area`, or null when it stays within the tolerance. */
function overflowOf(box: LayoutRect, area: LayoutRect): LayoutProblem["overflow"] | null {
	const past = (n: number) => (n > TOLERANCE_PX ? Math.round(n) : 0);
	const overflow = {
		left: past(area.x - box.x),
		top: past(area.y - box.y),
		right: past(box.x + box.width - (area.x + area.width)),
		bottom: past(box.y + box.height - (area.y + area.height)),
	};
	return Object.values(overflow).some((n) => n > 0) ? overflow : null;
}

const intersection = (a: LayoutRect, b: LayoutRect): LayoutRect => {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	return {
		x,
		y,
		width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
		height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
	};
};

const shorten = (text: string) =>
	text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 3)}...` : text;

const roundRect = ({ x, y, width, height }: LayoutRect): LayoutRect => ({
	x: Math.round(x),
	y: Math.round(y),
	width: Math.round(width),
	height: Math.round(height),
});

const severity = (p: LayoutProblem): number =>
	p.overflow
		? p.overflow.left + p.overflow.top + p.overflow.right + p.overflow.bottom
		: (p.fraction ?? 0);

/**
 * The problems of the sampled frames, one entry per text and kind. Only texts that stand still
 * count: a title that slides in is out of the frame, and over others, on purpose.
 */
export function findLayoutProblems(
	samples: readonly LayoutSample[],
	size: { width: number; height: number },
): LayoutProblem[] {
	const frameRect: LayoutRect = { x: 0, y: 0, ...size };
	const found = new Map<string, LayoutProblem>();
	const add = (problem: Omit<LayoutProblem, "frames" | "worstFrame">, frame: number) => {
		const key = [problem.kind, problem.element.selector, problem.by?.selector].join("|");
		const known = found.get(key);
		const next: LayoutProblem = {
			...problem,
			frames: [...(known?.frames ?? []), frame],
			worstFrame: frame,
		};
		if (!known) found.set(key, next);
		else if (severity(next) > severity(known)) found.set(key, next);
		else known.frames.push(frame);
	};
	const textOf = (block: Block): LayoutText => ({
		selector: block.selector,
		text: shorten(block.text),
		box: roundRect(block.box),
	});
	for (const { frame, layout, beside } of samples) {
		const still = layout.blocks.map((block) => standsStill(block, beside));
		for (const [index, block] of layout.blocks.entries()) {
			if (!still[index]) continue;
			const element = textOf(block);
			const outside = overflowOf(block.box, frameRect);
			if (outside) add({ kind: "out-of-frame", element, overflow: outside }, frame);
			// A box as large as the frame cuts what the frame cuts: that is reported once, above.
			const inFrame = intersection(block.box, frameRect);
			const cut = block.clip && overflowOf(inFrame, block.clip.rect);
			if (block.clip && cut) {
				add(
					{ kind: "clipped", element, overflow: cut, by: { selector: block.clip.selector } },
					frame,
				);
			}
			if (block.coveredBy) {
				const { selector, fraction } = block.coveredBy;
				add({ kind: "covered", element, fraction: round2(fraction), by: { selector } }, frame);
			}
		}
		for (const { blocks, fraction } of layout.overlaps) {
			const [i, j] = blocks;
			if (!still[i] || !still[j] || fraction < MIN_OVERLAP) continue;
			const other = textOf(layout.blocks[j] as Block);
			add(
				{
					kind: "overlap",
					element: textOf(layout.blocks[i] as Block),
					fraction: round2(fraction),
					by: { selector: other.selector, text: other.text },
				},
				frame,
			);
		}
	}
	return [...found.values()].sort(
		(a, b) => (a.frames[0] as number) - (b.frames[0] as number) || severity(b) - severity(a),
	);
}

/** `10-29, 45`: runs of frames that follow each other among the checked ones. */
export function formatCheckedFrames(frames: readonly number[], checked: readonly number[]): string {
	const shown = new Set(frames);
	const runs: Array<[number, number]> = [];
	let open = false;
	for (const frame of [...checked].sort((a, b) => a - b)) {
		const run = runs.at(-1);
		if (!shown.has(frame)) open = false;
		else if (open && run) run[1] = frame;
		else {
			runs.push([frame, frame]);
			open = true;
		}
	}
	return runs.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(", ");
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** One line that says what is wrong, for people. */
export function describeLayoutProblem(problem: LayoutProblem): string {
	const text = `"${problem.element.text}"`;
	const by = problem.by?.selector;
	const edges = Object.entries(problem.overflow ?? {})
		.filter(([, n]) => n > 0)
		.map(([edge, n]) => `${n} px past the ${edge} edge`)
		.join(", ");
	const percent = `${Math.round((problem.fraction ?? 0) * 100)}%`;
	switch (problem.kind) {
		case "out-of-frame":
			return `${text} is cut by the frame: ${edges}.`;
		case "clipped":
			return `${text} is cut by a box that hides its overflow: ${edges} of ${by}.`;
		case "covered":
			return `${text} is partly hidden (about ${percent}) behind ${by}.`;
		case "overlap":
			return `${text} and "${problem.by?.text}" are drawn over each other (${percent} of the smaller).`;
	}
}
