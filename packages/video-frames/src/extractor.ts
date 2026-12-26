import type { ChildProcess } from "node:child_process";
import { totalmem } from "node:os";
import { VideoFramesError } from "./errors.js";
import { FrameStream } from "./frame-stream.js";
import { probeVideo, type VideoInfo } from "./probe.js";

export interface FrameExtractorOptions {
	ffmpeg?: string;
	ffprobe?: string;
	/**
	 * Bytes of decoded frames kept in memory, across all sources. Default: an eighth of the
	 * memory available to the process, between 256 MiB and 1 GiB.
	 */
	cacheBytes?: number;
	/**
	 * Frames decoded in advance per source. Default 16, fewer when they would fill more than an
	 * eighth of the cache.
	 */
	readAhead?: number;
	/** FFprobe, and FFmpeg while it gives no frame, are killed after this long. Default 120000. */
	timeoutMs?: number;
	/** The FFmpeg process of a source nobody asks for is killed after this long. Default 10000. */
	idleMs?: number;
}

const MIB = 1 << 20;
const DEFAULT_READ_AHEAD = 16;
/**
 * Frames decoded before the one a clip is first asked for: the pages of a parallel render ask
 * for the first frames of a clip in any order.
 */
const START_MARGIN = 8;
/** A frame this far past a running decoder is reached by decoding on instead of seeking. */
const MAX_SKIP = 32;

function defaultCacheBytes(): number {
	const constrained = process.constrainedMemory?.() ?? 0;
	const memory = constrained > 0 ? Math.min(constrained, totalmem()) : totalmem();
	return Math.min(1024 * MIB, Math.max(256 * MIB, Math.floor(memory / 8)));
}

/**
 * Extracts exact source frames, outside the browser. Each source is decoded forward by one
 * FFmpeg process that stays a few frames ahead of the requests (`FrameStream`); recent frames
 * are kept in an LRU cache limited in bytes.
 */
export class FrameExtractor {
	private readonly ffmpeg: string;
	private readonly ffprobe: string;
	private readonly cacheBytes: number;
	private readonly readAhead: number;
	private readonly timeoutMs: number;
	private readonly idleMs: number;
	private readonly cache = new Map<string, Buffer>();
	private cachedBytes = 0;
	private readonly infos = new Map<string, Promise<VideoInfo>>();
	private readonly streams = new Map<string, Set<FrameStream>>();
	/** FFmpeg and FFprobe processes running for this extractor. */
	private readonly children = new Set<ChildProcess>();
	private closed = false;

	constructor(options: FrameExtractorOptions = {}) {
		this.ffmpeg = options.ffmpeg ?? "ffmpeg";
		this.ffprobe = options.ffprobe ?? "ffprobe";
		this.cacheBytes = options.cacheBytes ?? defaultCacheBytes();
		this.readAhead = options.readAhead ?? DEFAULT_READ_AHEAD;
		this.timeoutMs = options.timeoutMs ?? 120_000;
		this.idleMs = options.idleMs ?? 10_000;
	}

	/**
	 * Kills every FFmpeg and FFprobe process still running (their requests reject) and refuses
	 * new requests. Call it when the render session ends.
	 */
	close(): void {
		this.closed = true;
		for (const child of this.children) child.kill("SIGKILL");
		this.children.clear();
		this.cache.clear();
		this.cachedBytes = 0;
	}

	private assertOpen(src: string): void {
		if (this.closed) {
			throw new VideoFramesError("E_VIDEO_EXTRACT", `the frame extractor is closed (${src})`, {
				src,
			});
		}
	}

	/** Stream information, probed once per source. */
	info(src: string): Promise<VideoInfo> {
		let p = this.infos.get(src);
		if (!p) {
			if (this.closed) {
				return Promise.reject(
					new VideoFramesError("E_VIDEO_PROBE", `the frame extractor is closed (${src})`, { src }),
				);
			}
			p = probeVideo(src, this.ffprobe, { timeoutMs: this.timeoutMs, track: this.children });
			p.catch(() => this.infos.delete(src));
			this.infos.set(src, p);
		}
		return p;
	}

	/**
	 * Source frame `index` (0-based, presentation order) as an image file: a PNG with its alpha
	 * channel or, with `alpha: false`, an uncompressed opaque BMP, which is several times faster
	 * to make.
	 */
	async frame(src: string, index: number, options: { alpha?: boolean } = {}): Promise<Buffer> {
		this.assertOpen(src);
		const alpha = options.alpha ?? true;
		const info = await this.info(src);
		this.assertOpen(src);
		if (index < 0 || index >= info.timestamps.length) {
			throw new VideoFramesError(
				"E_VIDEO_EXTRACT",
				`frame ${index} is outside ${src} (${info.timestamps.length} frames)`,
				{ src, index },
			);
		}
		const key = `${alpha ? "png" : "bmp"}:${src}`;
		const hit = this.cache.get(`${key}#${index}`);
		if (hit) {
			this.cache.delete(`${key}#${index}`);
			this.cache.set(`${key}#${index}`, hit);
			this.streamPast(key, index)?.want(index);
			return hit;
		}
		const stream = this.streamBefore(key, index) ?? this.open(key, src, info, index, alpha);
		try {
			return await stream.wait(index);
		} catch (error) {
			// A decoder that worked and then failed may have lost a connection it had kept open.
			if (!this.closed && !stream.timedOut && stream.cursor > stream.start) {
				try {
					return await this.open(key, src, info, index, alpha).wait(index);
				} catch {
					// The first failure is the one to report.
				}
			}
			throw new VideoFramesError(
				"E_VIDEO_EXTRACT",
				`could not decode ${src} at frame ${index}: ${(error as Error).message}`,
				{ src, index },
			);
		}
	}

	/** The decoder that delivered frame `index`: the closest one past it. */
	private streamPast(key: string, index: number): FrameStream | undefined {
		let best: FrameStream | undefined;
		for (const stream of this.streams.get(key) ?? []) {
			if (stream.ended || stream.start > index || stream.cursor <= index) continue;
			if (!best || stream.cursor < best.cursor) best = stream;
		}
		return best;
	}

	/** The closest decoder that will reach frame `index` soon. */
	private streamBefore(key: string, index: number): FrameStream | undefined {
		let best: FrameStream | undefined;
		for (const stream of this.streams.get(key) ?? []) {
			if (stream.ended || stream.cursor > index || index - stream.cursor > MAX_SKIP) continue;
			if (!best || stream.cursor > best.cursor) best = stream;
		}
		return best;
	}

	private open(
		key: string,
		src: string,
		info: VideoInfo,
		index: number,
		alpha: boolean,
	): FrameStream {
		const streams = this.streams.get(key) ?? new Set<FrameStream>();
		this.streams.set(key, streams);
		// Three bytes per pixel is the size of a BMP and the most an opaque PNG takes.
		const frameBytes = info.width * info.height * 3;
		const affordable = Math.max(1, Math.floor(this.cacheBytes / 8 / frameBytes));
		const readAhead = Math.min(this.readAhead, affordable);
		const stream: FrameStream = new FrameStream({
			ffmpeg: this.ffmpeg,
			src,
			info,
			start: Math.max(0, index - Math.min(START_MARGIN, readAhead)),
			alpha,
			readAhead,
			timeoutMs: this.timeoutMs,
			idleMs: this.idleMs,
			track: this.children,
			onFrame: (i, image) => this.store(`${key}#${i}`, image),
			onEnd: () => {
				streams.delete(stream);
				if (streams.size === 0 && this.streams.get(key) === streams) this.streams.delete(key);
			},
		});
		streams.add(stream);
		return stream;
	}

	private store(key: string, image: Buffer) {
		if (this.closed) return;
		this.cachedBytes += image.length - (this.cache.get(key)?.length ?? 0);
		this.cache.delete(key);
		this.cache.set(key, image);
		for (const [oldest, { length }] of this.cache) {
			if (this.cachedBytes <= this.cacheBytes || oldest === key) break;
			this.cache.delete(oldest);
			this.cachedBytes -= length;
		}
	}
}
