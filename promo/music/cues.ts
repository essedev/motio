// The teaser's cue sheet: where its accents and cuts fall, in frames at its frame rate, for a
// soundtrack made with any tool to land on them. A generic format: fps, frames, and cues of
// { frame, kind, label }, where "accent" is a moment the music must hit and "cut" a change of
// scene. A frame may be fractional: a cut's moment is when the incoming field covers half the
// frame, 3.5 frames into its transition.
// Run: node promo/music/cues.ts (writes teaser-cues.json); promo.integration.test.ts checks the
// file against the timeline, so a scene that changes length cannot leave the cues behind.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CUT_FRAMES, FPS, TOTAL_FRAMES } from "./dsp.ts";

/** One point of the video a soundtrack can follow. */
export interface Cue {
	frame: number;
	kind: "accent" | "cut";
	label: string;
}

/** The cues of a composition, with its frame rate and length in frames. */
export interface CueSheet {
	fps: number;
	frames: number;
	cues: Cue[];
}

export const CUES_FILE = join(dirname(fileURLToPath(import.meta.url)), "teaser-cues.json");

// The cuts in the teaser's order, and the three the music accents (see README.md, Structure).
const CUTS = ["pitch", "code", "reasons", "speed", "install", "end"] as const;
const ACCENTED = new Set<string>(["speed", "end"]);

/** The teaser's cue sheet: the mark landing, then each cut at its half-cover moment. */
export const teaserCues = (): CueSheet => ({
	fps: FPS,
	frames: TOTAL_FRAMES,
	cues: [
		{ frame: 7, kind: "accent", label: "mark" },
		...CUTS.map((label, i) => ({
			frame: Math.round((CUT_FRAMES[i] as number) * 1000) / 1000,
			kind: ACCENTED.has(label) ? ("accent" as const) : ("cut" as const),
			label,
		})),
	],
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	writeFileSync(CUES_FILE, `${JSON.stringify(teaserCues(), null, "\t")}\n`);
	console.log(`wrote ${CUES_FILE}`);
}
