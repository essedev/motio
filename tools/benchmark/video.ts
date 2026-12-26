// The source video of the benchmark's `video` composition: 8 seconds of 1080p H.264 at 30 fps
// with motion and a little noise, so its frames cost as much to decode and compress as camera footage.
import { spawnSync } from "node:child_process";

/** Writes the video to `file` with the FFmpeg on PATH or in `MOTIO_FFMPEG`. */
export function makeBenchVideo(file: string): void {
	const ffmpeg = process.env.MOTIO_FFMPEG ?? "ffmpeg";
	const made = spawnSync(
		ffmpeg,
		[
			...["-y", "-loglevel", "error"],
			...["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=8"],
			...["-vf", "gblur=sigma=2,noise=alls=3:allf=t:all_seed=1,format=yuv420p"],
			...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "250"],
			...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"],
			file,
		],
		{ encoding: "utf8" },
	);
	if (made.status !== 0) {
		throw new Error(`${ffmpeg} could not make the benchmark video: ${made.stderr ?? made.error}`);
	}
}
