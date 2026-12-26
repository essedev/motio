import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	createBundle,
	loadConfig,
	loadEnvVariables,
	loadRemotionConfig,
	resolveEntryPoint,
	startDevServer,
} from "@motiojs/bundler";
import type { createCompatibilityReport } from "@motiojs/compat";
import type { CliIo, Reporter } from "./io.js";
import type {
	DistributedApi,
	RendererApi,
	ResolvedFfmpeg,
	ResolveFfmpegOptions,
} from "./renderer-api.js";

/** The bundler functions the CLI calls; injectable for tests. */
export interface BundlerApi {
	createBundle: typeof createBundle;
	loadRemotionConfig: typeof loadRemotionConfig;
	loadConfig: typeof loadConfig;
	loadEnvVariables: typeof loadEnvVariables;
	resolveEntryPoint: typeof resolveEntryPoint;
	startDevServer: typeof startDevServer;
}

/** Dependencies of every command. */
export interface CliDeps {
	/** Loaded on first use, so `--help` and argument errors never load the renderer. */
	renderer: () => Promise<RendererApi>;
	/** Chunked rendering (`motio render --chunks`), loaded on first use. */
	distributed?: () => Promise<DistributedApi>;
	bundler: BundlerApi;
	compatibilityReport: typeof createCompatibilityReport;
	/**
	 * Resolves FFmpeg as the renderer does (D-065): `MOTIO_FFMPEG`, else `@motiojs/ffmpeg` when it
	 * is installed, else `ffmpeg` on PATH. Resolves to null only with `download: false` for an
	 * installed package whose build is not downloaded yet.
	 */
	resolveFfmpeg: (options?: ResolveFfmpegOptions) => Promise<ResolvedFfmpeg | null>;
	/**
	 * Registers a handler for Ctrl+C and termination signals (SIGTERM, SIGHUP), with which a
	 * command cancels its work or shuts down; returns a function that unregisters it.
	 */
	onInterrupt: (handler: () => void) => () => void;
	/**
	 * Has a temporary directory removed when the process exits, also on a signal; returns the
	 * function that removes it now.
	 */
	removeOnExit?: (directory: string) => () => Promise<void>;
}

export interface CommandContext extends CliDeps {
	io: CliIo;
	reporter: Reporter;
	/** Removes temporary files when the command ends. */
	cleanup: Array<() => Promise<void>>;
	/**
	 * Hints about how the project was opened (no public/ folder, ...), printed under an error
	 * about a missing file.
	 */
	projectHints: string[];
}

/** Creates a temporary directory removed when the command ends or the process is stopped. */
export function temporaryDirectory(ctx: CommandContext, prefix: string): string {
	// Synchronous: a signal cannot arrive between creating the directory and registering it.
	const directory = mkdtempSync(join(tmpdir(), prefix));
	ctx.cleanup.push(
		ctx.removeOnExit?.(directory) ?? (() => rm(directory, { recursive: true, force: true })),
	);
	return directory;
}

/** What a command returns: the JSON result (without `ok`/`command`) and human lines. */
export interface CommandResult {
	json: Record<string, unknown>;
	human: string[];
	/** Defaults to 0. */
	exitCode?: number;
	/**
	 * The command already printed its JSON result (a long-running command reports as soon as
	 * it is ready), so nothing more goes to stdout in JSON mode.
	 */
	jsonPrinted?: boolean;
}
