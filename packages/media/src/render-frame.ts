import { continueRender, delayRender } from "@motiojs/core";
import { realTimers } from "@motiojs/core/internals";
import { useLayoutEffect, useRef } from "react";
import { frameUrl, locateFrame, serviceError } from "./media-service.js";
import { toError } from "./render-errors.js";

/** Options shared by the render-mode hooks. */
export interface RenderFrameOptions {
	enabled: boolean;
	src: string;
	/** Source time of the frame, in seconds. */
	time: number;
	component: string;
	delay: { timeoutInMilliseconds?: number; retries?: number };
	onError: (error: Error) => void;
}

/**
 * The `<img>` path of `<OffthreadVideo>` in a render: the image of the source frame the host
 * extracted (`floor` rule, D-015), with a readiness handle held until it is loaded and decoded.
 * Returns the URL to show and the load and error handlers for the `<img>`.
 */
export function useExtractedImage(
	options: RenderFrameOptions & {
		transparent: boolean;
		onLoaded?: ((img: HTMLImageElement) => void) | undefined;
	},
): {
	url: string | null;
	onLoad: (img: HTMLImageElement) => void;
	onError: () => void;
} {
	const { enabled, src, time, component } = options;
	const url = enabled ? frameUrl(src, time, "floor", options.transparent) : null;
	const handle = useRef<number | null>(null);
	const latest = useRef(options);
	latest.current = options;

	// One handle per frame URL; `time`, `src` and `component` only label it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useLayoutEffect(() => {
		if (url === null) return;
		const h = delayRender(
			`Loading the frame at ${time}s of <${component}> src=${src}`,
			latest.current.delay,
		);
		handle.current = h;
		return () => {
			if (handle.current === h) handle.current = null;
			continueRender(h);
		};
	}, [url]);

	const release = () => {
		if (handle.current !== null) continueRender(handle.current);
		handle.current = null;
	};
	return {
		url,
		onLoad: (img) => {
			const shownUrl = url;
			const done = () => {
				if (shownUrl !== url) return;
				latest.current.onLoaded?.(img);
				release();
			};
			img.decode().then(done, done);
		},
		onError: () => {
			if (url === null) return;
			const failedUrl = url;
			fetch(failedUrl)
				.then(async (res) =>
					res.ok
						? new Error(`The frame image of ${src} at ${time}s could not be decoded`)
						: serviceError(res, `<${component}> could not show ${src} at ${time}s`),
				)
				.catch(toError)
				.then((err) => {
					latest.current.onError(err);
					release();
				});
		},
	};
}

function waitForEvent(el: HTMLMediaElement, event: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const onEvent = () => {
			cleanup();
			resolve();
		};
		const onError = () => {
			cleanup();
			reject(
				new Error(
					`The media element failed (${el.error?.message || `code ${el.error?.code ?? "unknown"}`})`,
				),
			);
		};
		const cleanup = () => {
			el.removeEventListener(event, onEvent);
			el.removeEventListener("error", onError);
		};
		el.addEventListener(event, onEvent);
		el.addEventListener("error", onError);
	});
}

/**
 * How long, and for how many animation frames, the first frame of a source stays before the
 * element is sought (D-099). The count keeps the wait long enough on a machine under load.
 */
const FIRST_FRAME_MS = 300;
const FIRST_FRAME_COUNT = 10;
/** How long Chrome may take to report that frame, which it may not do for a hidden element. */
const PRESENTED_TIMEOUT_MS = 300;

function firstPresented(video: HTMLVideoElement): Promise<void> {
	return new Promise((resolve) => {
		if (typeof video.requestVideoFrameCallback !== "function") resolve();
		else video.requestVideoFrameCallback(() => resolve());
	});
}

function pause(ms: number): Promise<void> {
	return new Promise((resolve) => {
		realTimers().setTimeout(resolve, ms);
	});
}

async function animationFrames(count: number): Promise<void> {
	const { requestAnimationFrame } = realTimers();
	for (let i = 0; i < count; i++) {
		await new Promise<void>((resolve) => {
			requestAnimationFrame(() => resolve());
		});
	}
}

/** The source an element was last given, and when its first frame has settled on screen. */
const firstFrames = new WeakMap<HTMLVideoElement, { src: string; settled: Promise<void> }>();

/**
 * Resolves once the first frame of `src`, which Chrome shows by itself while it loads, has
 * settled on screen. Chrome draws a video on a surface of its own; while that surface is new, a
 * frame can reach the screen hundreds of milliseconds after `seeked` and
 * `requestVideoFrameCallback` report it, and a capture shows the source's first frame instead
 * (D-099). Call it as soon as the element has the source: the first frame is reported once.
 */
export function firstFrameSettled(video: HTMLVideoElement, src: string): Promise<void> {
	const known = firstFrames.get(video);
	if (known?.src === src) return known.settled;
	const presented = firstPresented(video);
	const settled = (async () => {
		if (video.readyState < 2) await waitForEvent(video, "loadeddata");
		await Promise.race([presented, pause(PRESENTED_TIMEOUT_MS)]);
		await Promise.all([pause(FIRST_FRAME_MS), animationFrames(FIRST_FRAME_COUNT)]);
	})();
	// Whoever seeks the element awaits it and reports the failure.
	settled.catch(() => {});
	firstFrames.set(video, { src, settled });
	return settled;
}

/**
 * Seeks a video and resolves once it shows the new position (`seeked`, D-016), after the first
 * frame of its source has settled. `isCurrent` says whether the position is still wanted then.
 */
export async function seekVideo(
	video: HTMLVideoElement,
	src: string,
	time: number,
	isCurrent: () => boolean = () => true,
): Promise<void> {
	if (video.error) {
		throw new Error(`The media element failed (${video.error.message || video.error.code})`);
	}
	await firstFrameSettled(video, src);
	if (!isCurrent()) return;
	if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 1e-9) return;
	const seeked = waitForEvent(video, "seeked");
	video.currentTime = time;
	await seeked;
}

/**
 * The native path of the HTML5 `<Video>` in a render (D-016): the element is seeked to the
 * middle of the source frame the `nearest` rule picks, from timestamps the host reads, and the
 * frame waits until it is shown (`seekVideo`).
 */
export function useSeekedVideo(
	element: HTMLVideoElement | null,
	options: RenderFrameOptions & { onShown?: ((video: HTMLVideoElement) => void) | undefined },
): void {
	const { enabled, src, time, component } = options;
	const latest = useRef(options);
	latest.current = options;

	useLayoutEffect(() => {
		if (!enabled || !element) return;
		const h = delayRender(`Seeking <${component}> src=${src} to ${time}s`, latest.current.delay);
		let active = true;
		// Before the lookup, so the first frame is not missed; `seekVideo` reports its failure.
		void firstFrameSettled(element, src);
		locateFrame(src, time, "nearest")
			.then((loc) => (active ? seekVideo(element, src, loc.seekTime, () => active) : undefined))
			.then(
				() => {
					if (!active) return;
					latest.current.onShown?.(element);
					continueRender(h);
				},
				(err: unknown) => {
					if (!active) return;
					latest.current.onError(
						new Error(`<${component}> could not show ${src} at ${time}s: ${toError(err).message}`),
					);
					continueRender(h);
				},
			);
		return () => {
			active = false;
			continueRender(h);
		};
	}, [enabled, element, src, time, component]);
}

/** How a frame is fitted into the `<canvas>` of the `@remotion/media` `<Video>`. */
export type ObjectFit = "contain" | "cover" | "fill" | "none" | "scale-down";

/**
 * The `<canvas>` path of the `@remotion/media` `<Video>` in a render: the host's extracted frame
 * (`floor` rule) drawn into the canvas at the source's size, the readiness handle held until it is
 * drawn. `onFrame` receives the frame as an `ImageBitmap`.
 */
export function useCanvasFrame(
	canvas: HTMLCanvasElement | null,
	options: RenderFrameOptions & {
		headless: boolean;
		onFrame?: ((frame: ImageBitmap) => void) | undefined;
	},
): void {
	const { enabled, src, time, component, headless } = options;
	const latest = useRef(options);
	latest.current = options;

	useLayoutEffect(() => {
		if (!enabled || (!canvas && !headless)) return;
		const h = delayRender(
			`Loading the frame at ${time}s of <${component}> src=${src}`,
			latest.current.delay,
		);
		let active = true;
		const url = frameUrl(src, time, "floor", true);
		(async () => {
			const res = await fetch(url);
			if (!res.ok)
				throw await serviceError(res, `<${component}> could not show ${src} at ${time}s`);
			const bitmap = await createImageBitmap(await res.blob());
			if (!active) {
				bitmap.close();
				return;
			}
			if (canvas) {
				if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
				if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
				const ctx = canvas.getContext("2d");
				if (!ctx) throw new Error(`<${component}>: no 2D context for its <canvas>`);
				ctx.clearRect(0, 0, canvas.width, canvas.height);
				ctx.drawImage(bitmap, 0, 0);
			}
			latest.current.onFrame?.(bitmap);
		})().then(
			() => {
				if (active) continueRender(h);
			},
			(err: unknown) => {
				if (!active) return;
				latest.current.onError(toError(err));
				continueRender(h);
			},
		);
		return () => {
			active = false;
			continueRender(h);
		};
	}, [enabled, canvas, headless, src, time, component]);
}
