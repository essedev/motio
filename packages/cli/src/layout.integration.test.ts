// `motio check layout` in the real browser, on fixtures/layout-check: every kind of problem is
// found on its text, and none of the things videos do on purpose is taken for one.
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { defaultDeps, runCli } from "./main.js";
import { testIo, validator } from "./test-support/fakes.js";

const project = fileURLToPath(new URL("../../../fixtures/layout-check/", import.meta.url));

interface Result {
	clean: boolean;
	texts: number;
	problems: Array<{
		kind: string;
		frames: number[];
		element: { selector: string };
		by?: { selector: string };
		overflow?: Record<string, number>;
		fraction?: number;
	}>;
}

async function check(id: string, ...flags: string[]): Promise<{ code: number; result: Result }> {
	const io = testIo(project);
	const code = await runCli(["check", "layout", id, "--json", ...flags], io, defaultDeps({}));
	const result = JSON.parse(io.out.join("")) as Result;
	expect(validator()("check-layout", result)).toBeNull();
	return { code, result };
}

it("finds each problem on its text", async () => {
	const { code, result } = await check("broken", "--count=30");
	expect(code).toBe(3);
	const found = Object.fromEntries(
		result.problems.map((p) => [`${p.kind} ${p.element.selector}`, p]),
	);
	expect(Object.keys(found).sort()).toEqual([
		"clipped #too-long",
		"covered #under",
		"out-of-frame #too-wide",
		"overlap #first",
	]);
	expect(found["clipped #too-long"]).toMatchObject({ by: { selector: "#card" } });
	expect(found["clipped #too-long"]?.overflow?.bottom).toBeGreaterThan(30);
	expect(found["covered #under"]).toMatchObject({ by: { selector: "#badge" } });
	expect(found["overlap #first"]).toMatchObject({ by: { selector: "#second" } });
	// Only once it stopped: it slides in until frame 10.
	expect(found["out-of-frame #too-wide"]?.frames[0]).toBe(10);
	expect(found["out-of-frame #too-wide"]?.overflow?.right).toBeGreaterThan(20);
}, 120_000);

it("reports nothing on motion, fades, shadows, tight lines, covered scenes and marked texts", async () => {
	const { code, result } = await check("fine", "--count=30");
	expect(result.problems).toEqual([]);
	expect(code).toBe(0);
	expect(result.texts).toBeGreaterThan(8);
}, 120_000);
