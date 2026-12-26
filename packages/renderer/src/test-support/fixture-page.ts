import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const FIXTURE = resolve(import.meta.dirname, "../../../../fixtures/protocol-page");
const DIST = join(FIXTURE, "dist");

function newest(path: string): number {
	const s = statSync(path);
	if (!s.isDirectory()) return s.mtimeMs;
	let m = s.mtimeMs;
	for (const e of readdirSync(path)) {
		if (e === "node_modules" || e === "dist") continue;
		m = Math.max(m, newest(join(path, e)));
	}
	return m;
}

/** Builds the protocol fixture page if its sources are newer than its build; returns the bundle dir. */
export function fixturePageDir(): string {
	let built = 0;
	try {
		built = statSync(join(DIST, "index.html")).mtimeMs;
	} catch {
		built = 0;
	}
	const sources = Math.max(
		newest(FIXTURE),
		statSync(resolve(FIXTURE, "../../packages/testing/src/frame-stamp.ts")).mtimeMs,
		statSync(resolve(FIXTURE, "../../packages/core/src/protocol.ts")).mtimeMs,
	);
	if (sources > built) {
		const r = spawnSync("pnpm", ["--filter", "@motiojs/fixture-protocol-page", "build"], {
			encoding: "utf8",
		});
		if (r.status !== 0) throw new Error(`fixture build failed:\n${r.stdout}\n${r.stderr}`);
	}
	return DIST;
}

/** Deterministic Fisher-Yates shuffle. */
export function shuffle<T>(items: readonly T[], seed: number): T[] {
	const a = [...items];
	let s = seed;
	for (let i = a.length - 1; i > 0; i--) {
		s = (s * 1103515245 + 12345) & 0x7fffffff;
		const j = s % (i + 1);
		[a[i], a[j]] = [a[j] as T, a[i] as T];
	}
	return a;
}

/** A running process, from one reading of the process table. */
export interface ProcessRow {
	pid: number;
	ppid: number;
	/** The command line, not `comm`: Linux truncates `comm` to 15 characters. */
	args: string;
}

/**
 * Every running process. One `ps` for the whole table: asking per process (`pgrep -P`, 20 ms each
 * on a busy machine) on every frame of a render took longer than the render.
 */
export function processTable(): ProcessRow[] {
	const r = spawnSync("ps", ["-ww", "-A", "-o", "pid=,ppid=,args="], {
		encoding: "utf8",
		maxBuffer: 1 << 26,
	});
	return r.stdout.split("\n").flatMap((line) => {
		const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
		if (!m || Number(m[1]) === r.pid) return [];
		// Dead or not started yet, so without arguments: "(name)" on macOS, "<defunct>" on Linux.
		// On a busy machine the forks of earlier reads of this very table show up like that.
		if (/^\(.*\)$|<defunct>/.test(m[3] as string)) return [];
		return [{ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] as string }];
	});
}

/** The direct children of this process. */
export function childProcesses(table = processTable()): ProcessRow[] {
	return table.filter((p) => p.ppid === process.pid);
}

/** Process ids of the direct children of this process. */
export function childPids(): number[] {
	return childProcesses().map((p) => p.pid);
}

/** Every descendant of `pid`, parents first. */
export function descendantProcesses(pid: number, table = processTable()): ProcessRow[] {
	const out: ProcessRow[] = [];
	const queue = [pid];
	for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
		for (const row of table) {
			if (row.ppid !== p) continue;
			out.push(row);
			queue.push(row.pid);
		}
	}
	return out;
}
