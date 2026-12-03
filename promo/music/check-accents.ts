// Checks that a soundtrack lands the accents of a cue sheet: for each accent, the strongest onset
// (a 5 ms energy rise) within 60 ms of it, and its offset; every accent must fall within half a
// frame. The same onset measure as analyze.ts. Works on any audio FFmpeg reads (WAV, FLAC).
// Run: node promo/music/check-accents.ts <audio> [cues.json] (default: teaser-cues.json); the
// exit code is 1 when an accent misses.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CUES_FILE, type CueSheet } from "./cues.ts";

const SR = 48_000;

/** The audio as mono float samples at 48 kHz, decoded by FFmpeg. */
export const decode = (file: string): Float32Array => {
	const run = spawnSync(
		"ffmpeg",
		["-hide_banner", "-nostats", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"],
		{ maxBuffer: 1 << 30 },
	);
	if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr.toString()}`);
	const bytes = run.stdout as Buffer;
	return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
};

/** Each accent of the sheet with the time of its onset and the offset in ms (late is positive). */
export const accentOffsets = (samples: Float32Array, sheet: CueSheet) => {
	const energy = (from: number, to: number) => {
		let e = 1e-12;
		const a = Math.max(0, Math.round(from * SR));
		const b = Math.min(samples.length, Math.round(to * SR));
		for (let i = a; i < b; i++) e += (samples[i] as number) ** 2;
		return e / Math.max(1, (to - from) * SR);
	};
	return sheet.cues
		.filter((cue) => cue.kind === "accent")
		.map((cue) => {
			const t = cue.frame / sheet.fps;
			let best = t - 0.06;
			let bestRise = -Infinity;
			for (let x = t - 0.06; x <= t + 0.06; x += 0.001) {
				const rise = energy(x, x + 0.005) / energy(x - 0.02, x - 0.005);
				if (rise > bestRise) {
					bestRise = rise;
					best = x;
				}
			}
			return { label: cue.label, frame: cue.frame, onset: best, offsetMs: (best - t) * 1000 };
		});
};

/** Half a frame: the tolerance of an accent. */
export const toleranceMs = (sheet: CueSheet) => 500 / sheet.fps;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [audio, cuesFile = CUES_FILE] = process.argv.slice(2);
	if (!audio) {
		console.error("usage: node promo/music/check-accents.ts <audio> [cues.json]");
		process.exit(2);
	}
	const sheet = JSON.parse(readFileSync(cuesFile, "utf8")) as CueSheet;
	const tolerance = toleranceMs(sheet);
	let missed = 0;
	for (const a of accentOffsets(decode(audio), sheet)) {
		const ok = Math.abs(a.offsetMs) <= tolerance;
		if (!ok) missed++;
		console.log(
			`${a.label.padEnd(8)} frame ${a.frame.toFixed(2).padStart(7)}: onset ${a.offsetMs.toFixed(1).padStart(6)} ms ${ok ? "ok" : "MISSED"}`,
		);
	}
	console.log(`tolerance ${tolerance.toFixed(1)} ms (half a frame)`);
	process.exit(missed > 0 ? 1 : 0);
}
