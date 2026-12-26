import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { MotioError } from "@motiojs/compat";
import { Flags, parseCommandArgs } from "../args.js";
import type { CommandContext, CommandResult } from "../context.js";
import { EXIT, usageError } from "../errors.js";
import { BASE_FLAGS } from "../flags.js";
import {
	agentNotes,
	BrokenMarkersError,
	projectPackageManager,
	updateAgentFiles,
} from "../init/agents.js";
import { PACKAGE_MANAGERS } from "../init/package-manager.js";
import { resolvePath } from "../options.js";

export const AGENTS_FLAGS = {
	...BASE_FLAGS,
	check: {
		type: "boolean",
		description: "Write nothing; exit with 3 when a file is missing or out of date.",
	},
	pm: {
		type: "string",
		description: `Package manager of the commands in the notes: ${PACKAGE_MANAGERS.join(", ")} (default: from the lockfile).`,
	},
} as const;

/** The project's entry file relative to it, or a placeholder when it is not at a usual path. */
function entryOf(ctx: CommandContext, dir: string): string {
	try {
		const { path } = ctx.bundler.resolveEntryPoint({ rootDir: dir });
		return relative(dir, path).split(sep).join("/");
	} catch (error) {
		if (error instanceof MotioError && error.code === "E_ENTRY_POINT_NOT_FOUND") {
			return "<entry-point>";
		}
		throw error;
	}
}

/**
 * `motio agents [dir]`: writes the notes for coding agents that `motio init` gives new projects
 * into an existing one, or brings them up to date after an upgrade. What the files already say
 * stays: the notes are a block between two marker lines.
 */
export async function agentsCommand(
	ctx: CommandContext,
	argv: readonly string[],
): Promise<CommandResult> {
	const { positionals, values } = parseCommandArgs(argv, AGENTS_FLAGS);
	const flags = new Flags(values);
	if (positionals.length > 1) {
		throw usageError(`Too many arguments: ${positionals.join(" ")}. Pass one directory.`, {
			positionals,
		});
	}
	const check = flags.boolean("check") ?? false;
	const dir = resolvePath(ctx.io.cwd, positionals[0] ?? ".");
	const manifest = join(dir, "package.json");
	if (!existsSync(manifest)) {
		throw usageError(
			`${dir} has no package.json. Run motio agents in the project that makes the videos, or pass its directory.`,
			{ path: dir },
		);
	}
	const { dependencies, devDependencies } = JSON.parse(await readFile(manifest, "utf8")) as {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	const installed = Object.keys({ ...dependencies, ...devDependencies });
	if (!installed.some((name) => name.startsWith("@motiojs/"))) {
		ctx.reporter.warn(
			`${manifest} does not depend on Motio: the commands in the notes need @motiojs/cli.`,
		);
	}
	const packageManager =
		flags.oneOf("pm", PACKAGE_MANAGERS) ?? projectPackageManager(dir, ctx.io.env);
	const notes = await agentNotes(packageManager, entryOf(ctx, dir));
	const files = await updateAgentFiles({ dir, notes, write: !check }).catch((error: unknown) => {
		if (!(error instanceof BrokenMarkersError)) throw error;
		throw new MotioError(
			"E_AGENTS_MARKERS",
			`Cannot update ${join(dir, "AGENTS.md")}: ${error.message}. Remove the one that is left with the notes beside it, then run motio agents again.`,
			{ path: join(dir, "AGENTS.md") },
		);
	});
	const current = files.every((f) => f.action === "unchanged");
	const wouldBe = { created: "missing", updated: "out of date", unchanged: "up to date" } as const;
	return {
		json: { dir, packageManager, written: !check, upToDate: current, files },
		human: [
			...files.map((f) => `${f.file}: ${check ? wouldBe[f.action] : f.action}`),
			...(check && !current ? ["Run motio agents to write them."] : []),
		],
		exitCode: check && !current ? EXIT.checkFailed : EXIT.ok,
	};
}
