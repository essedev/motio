import { describe, expect, it } from "vitest";
import type { LayoutRect, TextLayout } from "../renderer-api.js";
import {
	describeLayoutProblem,
	findLayoutProblems,
	formatCheckedFrames,
	type LayoutSample,
	layoutSamples,
} from "./layout.js";

type Block = TextLayout["blocks"][number];

const FRAME = { width: 640, height: 360 };
const rect = (x: number, y: number, width: number, height: number): LayoutRect => ({
	x,
	y,
	width,
	height,
});
const block = (selector: string, box: LayoutRect, more: Partial<Block> = {}): Block => ({
	selector,
	text: `text of ${selector}`,
	opacity: 1,
	box,
	clip: null,
	coveredBy: null,
	...more,
});
/** A frame whose neighbour shows the same layout: everything stands still. */
const still = (frame: number, layout: Partial<TextLayout>): LayoutSample => {
	const full = { blocks: [], overlaps: [], ...layout };
	return { frame, layout: full, beside: full };
};

describe("layoutSamples", () => {
	const all = Array.from({ length: 100 }, (_, i) => i);

	it("takes evenly spaced frames with both ends, each with the frame beside it", () => {
		expect(layoutSamples(all, 3, 100)).toEqual([
			{ frame: 0, beside: 1 },
			{ frame: 50, beside: 51 },
			{ frame: 99, beside: 98 },
		]);
	});

	it("takes every frame when there are fewer than asked", () => {
		expect(layoutSamples([4, 5], 24, 100).map((s) => s.frame)).toEqual([4, 5]);
		expect(layoutSamples([0], 24, 1)).toEqual([{ frame: 0, beside: null }]);
		expect(layoutSamples(all, 1, 100)).toEqual([{ frame: 0, beside: 1 }]);
	});
});

describe("findLayoutProblems", () => {
	it("reports how far a text goes past the frame, once for all its frames", () => {
		const problems = findLayoutProblems(
			[
				still(0, { blocks: [block("#a", rect(600, 20, 60, 20))] }),
				still(10, { blocks: [block("#a", rect(600, 20, 100.4, 20))] }),
				still(20, { blocks: [block("#a", rect(500, 20, 100, 20))] }),
			],
			FRAME,
		);
		expect(problems).toEqual([
			{
				kind: "out-of-frame",
				frames: [0, 10],
				worstFrame: 10,
				element: { selector: "#a", text: "text of #a", box: rect(600, 20, 100, 20) },
				overflow: { left: 0, top: 0, right: 60, bottom: 0 },
			},
		]);
	});

	it("leaves out what moves, fades or is cut to between two frames", () => {
		const at = (x: number, opacity = 1) => ({
			blocks: [block("#a", rect(x, 20, 100, 20), { opacity })],
			overlaps: [],
		});
		const samples: LayoutSample[] = [
			{ frame: 0, layout: at(600), beside: at(590) },
			{ frame: 1, layout: at(600, 0.5), beside: at(600, 0.6) },
			{ frame: 2, layout: at(600), beside: { blocks: [], overlaps: [] } },
		];
		expect(findLayoutProblems(samples, FRAME)).toEqual([]);
	});

	it("accepts a sliver past an edge", () => {
		expect(
			findLayoutProblems([still(0, { blocks: [block("#a", rect(-1.5, 20, 100, 20))] })], FRAME),
		).toEqual([]);
	});

	it("tells what a box cuts from what the frame cuts", () => {
		const cut = block("#a", rect(20, 20, 200, 20), {
			clip: { selector: "#card", rect: rect(20, 0, 150, 100) },
		});
		// The full-frame container of a scene hides its overflow too: nothing of its own to report.
		const scene = block("#b", rect(600, 60, 100, 20), {
			clip: { selector: "#scene", rect: rect(0, 0, 640, 360) },
		});
		const problems = findLayoutProblems([still(0, { blocks: [cut, scene] })], FRAME);
		expect(problems.map((p) => [p.kind, p.element.selector, p.by?.selector, p.overflow])).toEqual([
			["out-of-frame", "#b", undefined, { left: 0, top: 0, right: 60, bottom: 0 }],
			["clipped", "#a", "#card", { left: 0, top: 0, right: 50, bottom: 0 }],
		]);
	});

	it("reports covered and overlapping texts, not ones that touch", () => {
		const blocks = [
			block("#a", rect(20, 20, 100, 20), { coveredBy: { selector: "#badge", fraction: 1 / 3 } }),
			block("#b", rect(20, 100, 100, 20)),
			block("#c", rect(40, 105, 100, 20)),
		];
		const problems = findLayoutProblems(
			[
				still(0, {
					blocks,
					overlaps: [
						{ blocks: [1, 2], fraction: 0.6 },
						{ blocks: [0, 1], fraction: 0.05 },
					],
				}),
			],
			FRAME,
		);
		expect(problems.map((p) => [p.kind, p.fraction, p.by])).toEqual([
			["overlap", 0.6, { selector: "#c", text: "text of #c" }],
			["covered", 0.33, { selector: "#badge" }],
		]);
		expect(problems.map(describeLayoutProblem)).toEqual([
			'"text of #b" and "text of #c" are drawn over each other (60% of the smaller).',
			'"text of #a" is partly hidden (about 33%) behind #badge.',
		]);
	});

	it("takes the only frame of a still as it is", () => {
		const layout = { blocks: [block("#a", rect(600, 20, 100, 20))], overlaps: [] };
		expect(findLayoutProblems([{ frame: 0, layout, beside: null }], FRAME)).toHaveLength(1);
	});
});

describe("formatCheckedFrames", () => {
	it("joins frames that follow each other among the checked ones", () => {
		expect(formatCheckedFrames([10, 20, 50], [0, 10, 20, 30, 40, 50])).toBe("10-20, 50");
	});
});
