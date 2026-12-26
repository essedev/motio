import { VideoFramesError } from "./errors.js";
import { networkInputArgs, type RunOptions, run } from "./run.js";

/** What frame selection needs to know about a video stream. */
export interface VideoInfo {
	width: number;
	height: number;
	/**
	 * Presentation timestamps of every frame in seconds, ascending, on the timeline a player shows:
	 * 0 is where the file starts, so in a file whose audio starts first the first one is above 0.
	 */
	timestamps: number[];
	/** The file's own timestamp at 0 of `timestamps`. */
	start: number;
	/** What to add to an entry of `timestamps` for FFmpeg's `-ss`, which counts from the container's start. */
	seekOffset: number;
	/** Codec name as FFmpeg reports it, for example "h264" or "vp9". */
	codec: string;
}

interface ProbeJson {
	format?: { start_time?: string };
	streams?: { width?: number; height?: number; start_time?: string; codec_name?: string }[];
	packets?: { pts_time?: string }[];
}

/**
 * Reads the frame timestamps of the first video stream from its packets (no decoding), so
 * selection works for variable frame rate sources too.
 */
export async function probeVideo(
	src: string,
	ffprobe = "ffprobe",
	options: RunOptions = {},
): Promise<VideoInfo> {
	let json: ProbeJson;
	try {
		const out = await run(
			ffprobe,
			[
				...networkInputArgs(src),
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=width,height,start_time,codec_name:packet=pts_time:format=start_time",
				"-of",
				"json",
				src,
			],
			options,
		);
		json = JSON.parse(out.toString()) as ProbeJson;
	} catch (e) {
		throw new VideoFramesError("E_VIDEO_PROBE", `could not probe ${src}: ${(e as Error).message}`, {
			src,
		});
	}
	const stream = json.streams?.[0];
	if (!stream?.width || !stream.height)
		throw new VideoFramesError("E_VIDEO_PROBE", `${src} has no video stream`, { src });
	const streamStart = Number(stream.start_time ?? 0) || 0;
	const formatStart = Number(json.format?.start_time ?? streamStart) || 0;
	// Audio that starts below zero is encoder padding, which players skip: it does not move the
	// start of the file.
	const start = Math.min(streamStart, Math.max(formatStart, 0));
	const timestamps = (json.packets ?? [])
		.map((p) => Number(p.pts_time))
		.filter((t) => Number.isFinite(t))
		.map((t) => t - start)
		.sort((a, b) => a - b);
	if (timestamps.length === 0)
		throw new VideoFramesError("E_VIDEO_NO_FRAMES", `${src} has no frames`, { src });
	return {
		width: stream.width,
		height: stream.height,
		timestamps,
		start,
		seekOffset: start - formatStart,
		codec: stream.codec_name ?? "",
	};
}
