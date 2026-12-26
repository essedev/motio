// Whatever ends a command, its temporary files go: the bundle (with a copy of public/), the work
// folder of `motio dev` and the browser profiles. And the process ends when its work does.
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const project = fileURLToPath(new URL("../test-fixtures/cancel/", import.meta.url));

let temp: string;
beforeEach(async () => {
	temp = await mkdtemp(join(tmpdir(), "motio-shutdown-"));
});
afterEach(() => rm(temp, { recursive: true, force: true }));

/** Motio's entries of the command's temporary directory. */
const leftovers = async () => (await readdir(temp)).filter((name) => name.startsWith("motio-"));

function start(argv: string[]) {
	const child = spawn(process.execPath, [bin, ...argv], {
		cwd: project,
		env: { ...process.env, TMPDIR: temp },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let lastOutputAt = 0;
	child.stdout.on("data", (chunk: Buffer) => {
		stdout += chunk.toString();
		lastOutputAt = performance.now();
	});
	let stderr = "";
	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString();
	});
	const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
	return {
		child,
		exited,
		stdout: () => stdout,
		stderr: () => stderr,
		sinceLastOutput: () => performance.now() - lastOutputAt,
	};
}

async function waitFor(what: () => boolean | Promise<boolean>): Promise<void> {
	for (let i = 0; i < 600; i++) {
		if (await what()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("timed out");
}

it("exits as soon as the result is printed, and leaves nothing behind", async () => {
	const run = start(["still", "src/index.tsx", "hang", join(temp, "a.png"), "--frame=0", "--json"]);
	expect(await run.exited, run.stdout()).toBe(0);
	// A leftover 3 s timer used to keep the process open.
	expect(run.sinceLastOutput()).toBeLessThan(2_000);
	expect(await leftovers()).toEqual([]);
});

it("removes the bundle when stopped while bundling", async () => {
	const run = start(["still", "src/index.tsx", "hang", join(temp, "a.png")]);
	await waitFor(async () => (await leftovers()).length > 0);
	run.child.kill("SIGTERM");
	expect(await run.exited).not.toBe(0);
	expect(await leftovers()).toEqual([]);
});

it("cancels the render and removes the bundle and the browser profiles on SIGTERM", async () => {
	// From frame 5 a page holds a delayRender() that is never released: the render is running, and
	// says what it waits for, when it is stopped.
	const run = start(["render", "src/index.tsx", "hang", join(temp, "a.mp4"), "--frames=5-9"]);
	await waitFor(() => run.stderr().includes("Waiting on delayRender"));
	run.child.kill("SIGTERM");
	expect(await run.exited, run.stderr()).toBe(1);
	expect(await readdir(temp)).not.toContain("a.mp4");
	expect(await leftovers()).toEqual([]);
});

it("removes the work folder of motio dev on SIGTERM", async () => {
	const run = start(["dev", "src/index.tsx", "--json"]);
	await waitFor(() => run.stdout().includes("\n"));
	expect((await leftovers()).length).toBeGreaterThan(0);
	run.child.kill("SIGTERM");
	await run.exited;
	expect(await leftovers()).toEqual([]);
});
