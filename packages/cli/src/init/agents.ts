import { existsSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	detectPackageManager,
	type PackageManager,
	packageManagerCommands,
} from "./package-manager.js";
import { SHARED_DIR, STARTERS_DIR } from "./starters.js";

/** The lines around the notes Motio owns in an AGENTS.md; the text after `begin` may change. */
const BEGIN = "<!-- motio:begin";
const END = "<!-- motio:end -->";
const IMPORT = "@AGENTS.md";

const LOCKFILES: ReadonlyArray<[string, PackageManager]> = [
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
	["package-lock.json", "npm"],
];

/**
 * The package manager of the project in `dir`: the nearest lockfile, up to the repository's
 * root, else the one running this command, else npm, which every Node has.
 */
export function projectPackageManager(
	dir: string,
	env: Record<string, string | undefined>,
): PackageManager {
	for (let at = dir; ; at = dirname(at)) {
		for (const [file, pm] of LOCKFILES) if (existsSync(join(at, file))) return pm;
		if (existsSync(join(at, ".git")) || dirname(at) === at) break;
	}
	return detectPackageManager(env) ?? "npm";
}

/** The whole `AGENTS.md` of a new project: a title and the block Motio keeps up to date. */
export async function agentNotes(pm: PackageManager, entry: string): Promise<string> {
	const text = await readFile(join(STARTERS_DIR, SHARED_DIR, "AGENTS.md"), "utf8");
	return text
		.replaceAll("{{exec}}", packageManagerCommands(pm).exec)
		.replaceAll("{{entry}}", entry);
}

/** Thrown when an AGENTS.md has one of the two marker lines without the other. */
export class BrokenMarkersError extends Error {}

/**
 * Puts Motio's notes into an existing AGENTS.md: in place of the block it already has, else at
 * the end. Nothing outside the block changes. `null` is a file that does not exist.
 */
export function mergeAgentNotes(existing: string | null, notes: string): string {
	if (existing === null || existing.trim() === "") return notes;
	const block = notes.slice(notes.indexOf(BEGIN), notes.indexOf(END) + END.length);
	const begin = existing.indexOf(BEGIN);
	const end = existing.indexOf(END);
	if (begin < 0 && end < 0) return `${existing.trimEnd()}\n\n${block}\n`;
	if (begin < 0 || end < begin) {
		throw new BrokenMarkersError(
			`the lines "${BEGIN} ... -->" and "${END}" around Motio's notes are not both there, in this order`,
		);
	}
	return existing.slice(0, begin) + block + existing.slice(end + END.length);
}

/** Makes a CLAUDE.md read AGENTS.md: Claude Code reads the first, other agents the second. */
export function mergeClaudeFile(existing: string | null): string {
	if (existing === null || existing.trim() === "") return `${IMPORT}\n`;
	if (/(^|[\s(])@(\.\/)?AGENTS\.md\b/m.test(existing)) return existing;
	return `${existing.trimEnd()}\n\n${IMPORT}\n`;
}

/** What `motio agents` did to a file, or would do. */
export interface AgentFile {
	/** Name of the file, relative to the project. */
	file: string;
	action: "created" | "updated" | "unchanged";
}

async function readOrNull(path: string): Promise<string | null> {
	return existsSync(path) ? readFile(path, "utf8") : null;
}

/** Writes the notes into the project's AGENTS.md and CLAUDE.md; with `write` false only reports. */
export async function updateAgentFiles(options: {
	dir: string;
	notes: string;
	write: boolean;
}): Promise<AgentFile[]> {
	const { dir, notes, write } = options;
	const agents = join(dir, "AGENTS.md");
	const claude = join(dir, "CLAUDE.md");
	const plan: Array<{ path: string; file: string; before: string | null; after: string }> = [];
	const agentsBefore = await readOrNull(agents);
	plan.push({
		path: agents,
		file: "AGENTS.md",
		before: agentsBefore,
		after: mergeAgentNotes(agentsBefore, notes),
	});
	// A CLAUDE.md that is a link to AGENTS.md is the same file: importing itself makes no sense.
	const linked =
		existsSync(claude) &&
		existsSync(agents) &&
		(await realpath(claude)) === (await realpath(agents));
	if (!linked) {
		const before = await readOrNull(claude);
		plan.push({ path: claude, file: "CLAUDE.md", before, after: mergeClaudeFile(before) });
	}
	if (write) {
		for (const { path, before, after } of plan) if (after !== before) await writeFile(path, after);
	}
	return plan.map(({ file, before, after }) => ({
		file,
		action: before === null ? "created" : before === after ? "unchanged" : "updated",
	}));
}
