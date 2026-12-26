import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { constants } from "node:os";

type Signal = "SIGINT" | "SIGTERM" | "SIGHUP";
const SIGNALS: readonly Signal[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * A second signal ends the process at once, unless it follows the first this closely: Ctrl+C under
 * `pnpm exec` can deliver the same signal twice, from the terminal and from the package manager.
 */
const REPEAT_MS = 500;

/**
 * What the CLI does when it is told to stop. A command that can cancel registers a handler and
 * ends by itself; with no handler (bundling, listing the compositions) the process exits with
 * 128 plus the signal's number. Temporary directories registered here are removed on every way
 * out but SIGKILL, including a `process.exit()` called by a dependency (Vite does on SIGTERM).
 */
export class Shutdown {
	private readonly handlers = new Map<Signal, Set<() => void>>(SIGNALS.map((s) => [s, new Set()]));
	private readonly directories = new Set<string>();
	private installed = false;
	private firstSignalAt: number | null = null;

	/** Runs `handler` on any of `signals`; returns the function that unregisters it. */
	on(signals: readonly Signal[], handler: () => void): () => void {
		for (const s of signals) this.handlers.get(s)?.add(handler);
		this.update();
		return () => {
			for (const s of signals) this.handlers.get(s)?.delete(handler);
			this.update();
		};
	}

	/**
	 * Removes `directory` when the process exits, however it exits. Returns the function that
	 * removes it now.
	 */
	removeOnExit(directory: string): () => Promise<void> {
		this.directories.add(directory);
		this.update();
		return async () => {
			await rm(directory, { recursive: true, force: true, maxRetries: 3 });
			this.directories.delete(directory);
			this.update();
		};
	}

	private readonly onSignal = (signal: Signal): void => {
		const now = Date.now();
		const handlers = [...(this.handlers.get(signal) ?? [])];
		const repeated = this.firstSignalAt !== null && now - this.firstSignalAt > REPEAT_MS;
		const duplicate = this.firstSignalAt !== null && !repeated;
		this.firstSignalAt ??= now;
		if (duplicate) return;
		if (handlers.length === 0 || repeated) process.exit(128 + constants.signals[signal]);
		for (const handler of handlers) handler();
	};

	private readonly onExit = (): void => {
		for (const directory of this.directories) {
			rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
		}
	};

	/** Listens only while there is something to do, so an idle host process keeps its defaults. */
	private update(): void {
		const needed = this.directories.size > 0 || [...this.handlers.values()].some((h) => h.size > 0);
		if (needed === this.installed) return;
		this.installed = needed;
		if (needed) {
			process.on("exit", this.onExit);
			for (const s of SIGNALS) process.on(s, this.onSignal);
		} else {
			process.off("exit", this.onExit);
			for (const s of SIGNALS) process.off(s, this.onSignal);
			this.firstSignalAt = null;
		}
	}
}
