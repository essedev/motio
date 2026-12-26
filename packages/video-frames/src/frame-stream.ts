import { type ChildProcess, spawn } from "node:child_process";
import { ImageSplitter } from "./image-splitter.js";
import { stripColourChunks } from "./png-colour.js";
import type { VideoInfo } from "./probe.js";
import { networkInputArgs } from "./run.js";

/** Options of `FrameStream`. */
export interface FrameStreamOptions {
	ffmpeg: string;
	src: string;
	info: VideoInfo;
	/** Index of the first frame to decode. */
	start: number;
	alpha: boolean;
	/** Frames decoded past the last one asked for before FFmpeg is held back. */
	readAhead: number;
	/** FFmpeg is killed when a request waits this long without any output from it. */
	timeoutMs: number;
	/** FFmpeg is killed when nobody has asked for a frame for this long. */
	idleMs: number;
	/** Running processes, so their owner can kill them all. */
	track: Set<ChildProcess>;
	/** Called with every decoded frame, in order. */
	onFrame: (index: number, image: Buffer) => void;
	/** Called once, when FFmpeg has exited. */
	onEnd: () => void;
}

interface Waiter {
	resolve: (image: Buffer) => void;
	reject: (error: Error) => void;
}

/** The last lines FFmpeg printed that are worth showing in an error. */
const MAX_ERROR_LINES = 20;

/**
 * FFmpeg's native VP8/VP9 decoders drop the alpha plane of transparent WebM; libvpx keeps it
 * (D-019). libvpx also decodes opaque VP8/VP9, so it is used for every such source.
 */
function decoderArgs(codec: string): string[] {
	if (codec === "vp9") return ["-c:v", "libvpx-vp9"];
	if (codec === "vp8") return ["-c:v", "libvpx"];
	return [];
}

/** Where to seek so that frame `index` is the first one decoded, in FFmpeg's `-ss` terms. */
function seekTime(info: VideoInfo, index: number): number {
	const t = info.timestamps[index] ?? 0;
	const previous = index > 0 ? (info.timestamps[index - 1] ?? 0) : t - 1;
	// Just before the frame's timestamp, never as far back as the previous frame.
	return Math.max(0, t - Math.min(0.0005, (t - previous) / 2) + info.seekOffset);
}

/**
 * One FFmpeg process that decodes a source forward from a frame, for as long as frames are asked
 * for. A render moves forward, so the process pays for its start and for the seek to the
 * previous keyframe once per clip. It is held back through its output pipe when it is
 * `readAhead` frames past the last request.
 *
 * Every frame is matched to its index by the presentation timestamp `showinfo` prints, not by
 * counting: a frame FFmpeg cannot decode then does not shift the ones after it. Such a frame
 * shows the one before it, as in a player.
 */
export class FrameStream {
	/** The next index to decode: every index from `start` up to here has been delivered. */
	cursor: number;
	readonly start: number;
	/** True once FFmpeg has exited or was killed: no more frames come. */
	ended = false;
	/** True when it was stopped by the time limit. */
	timedOut = false;
	private wanted: number;
	private last: Buffer | null = null;
	private readonly options: FrameStreamOptions;
	private readonly child: ChildProcess;
	private readonly waiters = new Map<number, Waiter[]>();
	private readonly splitter: ImageSplitter;
	private readonly images: Buffer[] = [];
	private readonly times: number[] = [];
	private timeBase: number | null = null;
	private stderrRest = "";
	private readonly errors: string[] = [];
	private failure: Error | null = null;
	private stall: NodeJS.Timeout | undefined;
	private idle: NodeJS.Timeout | undefined;

	constructor(options: FrameStreamOptions) {
		this.options = options;
		this.start = options.start;
		this.cursor = options.start;
		this.wanted = options.start;
		const { src, info, alpha, ffmpeg } = options;
		this.splitter = new ImageSplitter(alpha ? "png" : "bmp");
		this.child = spawn(
			ffmpeg,
			[
				"-hide_banner",
				"-nostats",
				"-loglevel",
				"level+info",
				"-nostdin",
				...(alpha ? decoderArgs(info.codec) : []),
				...networkInputArgs(src),
				"-copyts",
				"-ss",
				seekTime(info, options.start).toFixed(6),
				"-i",
				src,
				"-map",
				"0:v:0",
				"-vf",
				"showinfo=checksum=0",
				"-fps_mode",
				"passthrough",
				"-f",
				"image2pipe",
				// An opaque frame travels uncompressed: compressing it costs more than decoding it, and
				// the browser reads it back on the same machine.
				...(alpha
					? ["-c:v", "png", "-compression_level", "1"]
					: ["-c:v", "bmp", "-pix_fmt", "bgr24"]),
				"-",
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		options.track.add(this.child);
		this.child.stdout?.on("data", (data: Buffer) => this.onOutput(data));
		this.child.stderr?.on("data", (data: Buffer) => this.onLog(data.toString()));
		this.child.on("error", (error) => this.finish(error));
		this.child.on("close", (code, signal) => {
			if (code === 0) this.finish(null);
			else if (this.timedOut) {
				this.finish(new Error(`${ffmpeg} ran longer than ${options.timeoutMs} ms without a frame`));
			} else if (signal) this.finish(new Error(`${ffmpeg} was stopped (${signal})`));
			else this.finish(new Error(`${ffmpeg} exited with ${code}: ${this.errors.join("\n")}`));
		});
		this.watch();
	}

	/** Resolves with frame `index`, which must not have been delivered yet. */
	wait(index: number): Promise<Buffer> {
		return new Promise((resolve, reject) => {
			if (this.ended) {
				reject(this.failure ?? new Error(`the video ends before frame ${index}`));
				return;
			}
			const waiters = this.waiters.get(index);
			if (waiters) waiters.push({ resolve, reject });
			else this.waiters.set(index, [{ resolve, reject }]);
			this.want(index);
		});
	}

	/** Says that frame `index` was asked for, so the frames after it are decoded in advance. */
	want(index: number): void {
		this.wanted = Math.max(this.wanted, index);
		this.regulate();
		this.watch();
	}

	kill(): void {
		this.child.kill("SIGKILL");
	}

	private onOutput(data: Buffer): void {
		try {
			this.images.push(...this.splitter.push(data));
		} catch (error) {
			this.failure = error as Error;
			this.kill();
			return;
		}
		this.pair();
		this.watch();
	}

	private onLog(text: string): void {
		const lines = (this.stderrRest + text).split("\n");
		this.stderrRest = lines.pop() ?? "";
		for (const line of lines) this.onLogLine(line);
		this.pair();
	}

	private onLogLine(line: string): void {
		if (line.includes("showinfo")) {
			const base = /config in time_base: (\d+)\/(\d+)/.exec(line);
			if (base) this.timeBase = Number(base[1]) / Number(base[2]);
			const frame = /\bn: *\d+ pts: *(-?\d+|NOPTS)/.exec(line);
			if (frame) this.times.push(frame[1] === "NOPTS" ? Number.NaN : Number(frame[1]));
			return;
		}
		if (line.trim() === "" || /\[(info|warning|verbose)\]/.test(line)) return;
		this.errors.push(line.trim());
		if (this.errors.length > MAX_ERROR_LINES) this.errors.shift();
	}

	/** Delivers the images whose timestamp has arrived; the two come through separate pipes. */
	private pair(): void {
		while (this.images.length > 0 && this.times.length > 0) {
			const image = this.images.shift() as Buffer;
			const time = (this.times.shift() as number) * (this.timeBase ?? Number.NaN);
			const index = this.indexOf(time - this.options.info.start);
			if (index < this.cursor) continue;
			const clean = this.options.alpha ? stripColourChunks(image) : image;
			while (this.cursor < index) this.deliver(this.last ?? clean);
			this.deliver(clean);
			this.last = clean;
		}
		this.regulate();
	}

	/** Index of the timestamp closest to `t` from the cursor on; -1 for a frame already delivered. */
	private indexOf(t: number): number {
		const { timestamps } = this.options.info;
		if (Number.isNaN(t)) return this.cursor;
		const distance = (i: number) => Math.abs((timestamps[i] ?? Number.POSITIVE_INFINITY) - t);
		let index = this.cursor;
		if (index > this.start && distance(index - 1) < distance(index)) return -1;
		while (index + 1 < timestamps.length && distance(index + 1) < distance(index)) index++;
		return index;
	}

	private deliver(image: Buffer): void {
		const index = this.cursor++;
		this.options.onFrame(index, image);
		const waiters = this.waiters.get(index);
		if (!waiters) return;
		this.waiters.delete(index);
		for (const waiter of waiters) waiter.resolve(image);
	}

	/** Reads on while a request waits or the read-ahead is not full; otherwise holds FFmpeg back. */
	private regulate(): void {
		if (this.ended) return;
		const ahead = this.cursor + this.images.length - this.wanted;
		if (this.waiters.size > 0 || ahead <= this.options.readAhead) this.child.stdout?.resume();
		else this.child.stdout?.pause();
	}

	/** Restarts the time limits: on a stalled FFmpeg while a request waits, on an idle one if not. */
	private watch(): void {
		clearTimeout(this.stall);
		clearTimeout(this.idle);
		if (this.ended) return;
		if (this.waiters.size > 0) {
			this.stall = setTimeout(() => {
				this.timedOut = true;
				this.kill();
			}, this.options.timeoutMs);
		} else {
			this.idle = setTimeout(() => this.kill(), this.options.idleMs);
			this.idle.unref();
		}
	}

	private finish(error: Error | null): void {
		if (this.ended) return;
		if (this.stderrRest !== "") this.onLogLine(this.stderrRest);
		this.pair();
		// The last packets of a source may hold no picture: they show the last frame, as in a player.
		if (error === null && this.failure === null && this.last !== null) {
			const { timestamps } = this.options.info;
			const end = Math.min(timestamps.length, this.wanted + this.options.readAhead + 1);
			while (this.cursor < end) this.deliver(this.last);
		}
		this.ended = true;
		clearTimeout(this.stall);
		clearTimeout(this.idle);
		this.options.track.delete(this.child);
		this.failure ??= error;
		const waiting = [...this.waiters.values()].flat();
		this.waiters.clear();
		const reason = this.failure ?? new Error("the video ends before this frame");
		for (const waiter of waiting) waiter.reject(reason);
		this.options.onEnd();
	}
}
