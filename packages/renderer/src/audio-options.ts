import { basename, extname } from "node:path";
import type { AudioCodec } from "@motiojs/audio";
import { isVideoCodec, VIDEO_CODEC_SPECS } from "./codecs.js";
import { MotioError } from "./errors.js";
import type { Codec } from "./options.js";

/** Values of Remotion's `audioCodec` option. */
export const AUDIO_CODECS = ["pcm-16", "aac", "mp3", "opus"] as const;

/** Codecs that produce an audio file only. */
export const AUDIO_ONLY_CODECS = ["mp3", "aac", "wav"] as const;

/** An audio-only `codec`. */
export type AudioOnlyCodec = (typeof AUDIO_ONLY_CODECS)[number];

/** Default `audioBitrate` for compressed audio, as in Remotion's server-side renders. */
export const DEFAULT_AUDIO_BITRATE = "320k";

/** Default output sample rate. */
export const DEFAULT_SAMPLE_RATE = 48_000;

/** Audio codecs of the audio-only outputs. */
const AUDIO_ONLY: Record<AudioOnlyCodec, readonly AudioCodec[]> = {
	aac: ["aac"],
	mp3: ["mp3"],
	wav: ["pcm-16"],
};

/**
 * Audio codecs an output codec can carry, the default first (D-030, D-037); empty for GIF,
 * undefined for codecs Motio does not render.
 */
export function supportedAudioCodecs(codec: Codec): readonly AudioCodec[] | undefined {
	if (isAudioOnlyCodec(codec)) return AUDIO_ONLY[codec];
	if (isVideoCodec(codec)) return VIDEO_CODEC_SPECS[codec].audioCodecs;
	return undefined;
}

/** Sample rates libopus encodes. */
export const OPUS_SAMPLE_RATES = [48_000, 24_000, 16_000, 12_000, 8_000] as const;

/** File extension of an audio-only output. */
export const AUDIO_EXTENSIONS: Record<AudioCodec, string> = {
	aac: ".aac",
	mp3: ".mp3",
	"pcm-16": ".wav",
	opus: ".opus",
};

/**
 * Extensions a file written by `separateAudioTo` may have, by audio codec, the codec's own first.
 * None is also a video extension, so the audio can never land on the video output.
 */
export const SEPARATE_AUDIO_EXTENSIONS: Record<AudioCodec, readonly string[]> = {
	aac: [".aac", ".m4a", ".m4b", ".3gp"],
	mp3: [".mp3"],
	"pcm-16": [".wav"],
	opus: [".opus", ".ogg"],
};

/** The audio codec a `separateAudioTo` file is written with, and its extension with the dot. */
export interface SeparateAudio {
	audioCodec: AudioCodec;
	extension: string;
}

/**
 * Resolves the audio codec of `separateAudioTo` from the file's extension, so `sound.mp3` holds
 * MP3: the video carries no audio, so any audio codec goes with any video codec. An explicit
 * `audioCodec` must fit the extension. Anything else fails with `E_INVALID_OPTION` before
 * anything renders (FFmpeg would otherwise write, say, AAC into a file called `.mp3`).
 */
export function resolveSeparateAudio(
	separateAudioTo: string,
	audioCodec: string | null | undefined,
): SeparateAudio {
	const extension = extname(separateAudioTo).toLowerCase();
	const name = basename(separateAudioTo);
	const details = { option: "separateAudioTo", audioCodec: audioCodec ?? null, separateAudioTo };
	const fromExtension = (Object.keys(SEPARATE_AUDIO_EXTENSIONS) as AudioCodec[]).find((c) =>
		SEPARATE_AUDIO_EXTENSIONS[c].includes(extension),
	);
	if (!fromExtension) {
		const known = Object.values(SEPARATE_AUDIO_EXTENSIONS).flat().join(" ");
		throw new MotioError(
			"E_INVALID_OPTION",
			`separateAudioTo "${name}" ${extension ? `has an extension no audio codec writes (${extension})` : "has no extension"}. The extension chooses the audio format: use one of ${known}.`,
			{ details },
		);
	}
	if (audioCodec !== null && audioCodec !== undefined) {
		assertAudioCodec(audioCodec);
		if (audioCodec !== fromExtension) {
			throw new MotioError(
				"E_INVALID_OPTION",
				`separateAudioTo "${name}" does not fit the audio codec ${audioCodec}, which is written to ${SEPARATE_AUDIO_EXTENSIONS[audioCodec].join(", ")}. Rename the file, or use the audio codec ${fromExtension}.`,
				{ details },
			);
		}
	}
	return { audioCodec: fromExtension, extension };
}

function assertAudioCodec(value: string): asserts value is AudioCodec {
	if ((AUDIO_CODECS as readonly string[]).includes(value)) return;
	throw new MotioError(
		"E_INVALID_OPTION",
		`audioCodec must be one of ${AUDIO_CODECS.join(", ")}, got ${JSON.stringify(value)}.`,
	);
}

/** True for `mp3`, `aac` and `wav`, which render audio only. */
export function isAudioOnlyCodec(codec: Codec): codec is AudioOnlyCodec {
	return (AUDIO_ONLY_CODECS as readonly string[]).includes(codec);
}

/**
 * Resolves `audioCodec` for `codec`: the explicit value when the container supports it, else
 * the codec's default; `preferLossless` picks a lossless codec where one is supported.
 */
export function resolveAudioCodec(
	codec: Codec,
	audioCodec: string | null | undefined,
	preferLossless: boolean,
): AudioCodec {
	const supported = supportedAudioCodecs(codec);
	if (!supported) {
		throw new MotioError("E_UNSUPPORTED_CODEC", `Codec "${codec}" is not supported yet.`);
	}
	if (supported.length === 0) {
		throw new MotioError("E_INVALID_OPTION", `The codec "${codec}" cannot carry audio.`);
	}
	if (audioCodec !== null && audioCodec !== undefined) {
		assertAudioCodec(audioCodec);
		if (!supported.includes(audioCodec)) {
			throw new MotioError(
				"E_INVALID_OPTION",
				`audioCodec "${audioCodec}" cannot be used with codec "${codec}"; supported: ${supported.join(", ")}.`,
			);
		}
		return audioCodec;
	}
	if (preferLossless && supported.includes("pcm-16")) return "pcm-16";
	return supported[0] as AudioCodec;
}

/** Validates `audioBitrate` (FFmpeg `-b:a` syntax such as `"128k"` or `"1M"`). */
export function resolveAudioBitrate(value: string | null | undefined): string {
	if (value === null || value === undefined) return DEFAULT_AUDIO_BITRATE;
	if (typeof value !== "string" || !/^\d+(\.\d+)?[kKmM]?$/.test(value)) {
		throw new MotioError(
			"E_INVALID_OPTION",
			`audioBitrate must be an FFmpeg bitrate such as "128k" or "1M", got ${JSON.stringify(value)}.`,
		);
	}
	return value;
}

/** Throws unless the audio codec can encode at `sampleRate` (Opus takes five rates). */
export function assertSampleRateFits(audioCodec: AudioCodec, sampleRate: number): void {
	if (audioCodec === "opus" && !(OPUS_SAMPLE_RATES as readonly number[]).includes(sampleRate)) {
		throw new MotioError(
			"E_INVALID_OPTION",
			`The audio codec "opus" encodes at ${OPUS_SAMPLE_RATES.join(", ")} Hz, not at ${sampleRate} Hz. Change sampleRate.`,
		);
	}
}

/** Validates `sampleRate`. */
export function resolveSampleRate(value: number | null | undefined): number {
	if (value === null || value === undefined) return DEFAULT_SAMPLE_RATE;
	if (!Number.isInteger(value) || value < 8000 || value > 192_000) {
		throw new MotioError(
			"E_INVALID_OPTION",
			`sampleRate must be an integer from 8000 to 192000, got ${String(value)}.`,
		);
	}
	return value;
}
