import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeAgentNotes, mergeClaudeFile, projectPackageManager } from "../init/agents.js";
import { runCli } from "../main.js";
import { fakeBundler, fakeRenderer, testDeps, testIo, validator } from "../test-support/fakes.js";

const validate = validator();
let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "motio-agents-"));
	await writeFile(
		join(dir, "package.json"),
		JSON.stringify({ devDependencies: { "@motiojs/cli": "^0.1.0" } }),
	);
	await writeFile(join(dir, "pnpm-lock.yaml"), "");
	await mkdir(join(dir, "src"));
	await writeFile(join(dir, "src/index.ts"), "");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function agents(...args: string[]) {
	const io = testIo(dir);
	const { bundler } = fakeBundler({
		resolveEntryPoint: ({ rootDir }) => ({
			path: join(rootDir, "src/index.ts"),
			reason: "common paths",
		}),
	});
	const code = await runCli(
		["agents", ...args, "--json"],
		io,
		testDeps(fakeRenderer().renderer, bundler),
	);
	const result = JSON.parse(io.out.join("")) as Record<string, unknown>;
	expect(validate("agents", result)).toBeNull();
	return { code, result };
}
const read = (file: string) => readFile(join(dir, file), "utf8");
const actions = (result: Record<string, unknown>) =>
	Object.fromEntries(
		(result.files as Array<{ file: string; action: string }>).map((f) => [f.file, f.action]),
	);

describe("motio agents", () => {
	it("writes both files, with the project's own commands", async () => {
		const { code, result } = await agents();
		expect(code).toBe(0);
		expect(result).toMatchObject({ packageManager: "pnpm", written: true, upToDate: false });
		expect(actions(result)).toEqual({ "AGENTS.md": "created", "CLAUDE.md": "created" });
		const notes = await read("AGENTS.md");
		expect(notes).toContain("`pnpm exec motio check layout src/index.ts <id>`");
		expect(notes).not.toMatch(/\{\{\w+\}\}/);
		expect(await read("CLAUDE.md")).toBe("@AGENTS.md\n");
	});

	it("keeps what the files say and is up to date the second time", async () => {
		await writeFile(join(dir, "AGENTS.md"), "# House rules\n\nTabs, not spaces.\n");
		await writeFile(join(dir, "CLAUDE.md"), "Ask before you push.\n");
		expect(actions((await agents()).result)).toEqual({
			"AGENTS.md": "updated",
			"CLAUDE.md": "updated",
		});
		const notes = await read("AGENTS.md");
		expect(notes.startsWith("# House rules\n\nTabs, not spaces.\n\n<!-- motio:begin")).toBe(true);
		expect(await read("CLAUDE.md")).toBe("Ask before you push.\n\n@AGENTS.md\n");

		const again = await agents();
		expect(again.result).toMatchObject({ upToDate: true });
		expect(await read("AGENTS.md")).toBe(notes);
	});

	it("replaces an old block in place", async () => {
		await writeFile(
			join(dir, "AGENTS.md"),
			"before\n<!-- motio:begin -->\nold notes\n<!-- motio:end -->\nafter\n",
		);
		await agents();
		const notes = await read("AGENTS.md");
		expect(notes).toMatch(/^before\n<!-- motio:begin/);
		expect(notes).toMatch(/<!-- motio:end -->\nafter\n$/);
		expect(notes).not.toContain("old notes");
	});

	it("--check writes nothing and exits with 3 until the files are current", async () => {
		const before = await agents("--check");
		expect(before.code).toBe(3);
		expect(before.result).toMatchObject({ written: false, upToDate: false });
		expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
		await agents();
		expect((await agents("--check")).code).toBe(0);
	});

	it("leaves a CLAUDE.md that links to AGENTS.md alone", async () => {
		await writeFile(join(dir, "AGENTS.md"), "# Notes\n");
		await symlink("AGENTS.md", join(dir, "CLAUDE.md"));
		expect(actions((await agents()).result)).toEqual({ "AGENTS.md": "updated" });
		expect(await read("AGENTS.md")).not.toContain("@AGENTS.md");
	});

	it("refuses a block with one marker and a directory that is not a project", async () => {
		await writeFile(join(dir, "AGENTS.md"), "<!-- motio:begin -->\nno end\n");
		const broken = await agents();
		expect(broken.code).toBe(1);
		expect(broken.result).toMatchObject({ error: { code: "E_AGENTS_MARKERS" } });
		expect(await read("AGENTS.md")).toBe("<!-- motio:begin -->\nno end\n");
		expect((await agents("src")).code).toBe(2);
	});

	it("warns in a project without Motio", async () => {
		await writeFile(join(dir, "package.json"), "{}");
		expect((await agents()).result.warnings).toEqual([
			expect.stringContaining("does not depend on Motio"),
		]);
	});
});

describe("agent files", () => {
	it("finds the package manager from the nearest lockfile, up to the repository", async () => {
		const inner = join(dir, "apps/video");
		await mkdir(join(inner, ".git"), { recursive: true });
		expect(projectPackageManager(join(dir, "apps"), {})).toBe("pnpm");
		expect(projectPackageManager(inner, {})).toBe("npm");
		expect(projectPackageManager(inner, { npm_config_user_agent: "bun/1.2" })).toBe("bun");
		await writeFile(join(inner, "yarn.lock"), "");
		expect(projectPackageManager(inner, {})).toBe("yarn");
	});

	it("treats an empty file as a missing one", () => {
		expect(mergeAgentNotes("\n", "notes")).toBe("notes");
		expect(mergeClaudeFile("")).toBe("@AGENTS.md\n");
		expect(mergeClaudeFile("See @./AGENTS.md first.\n")).toBe("See @./AGENTS.md first.\n");
	});
});
