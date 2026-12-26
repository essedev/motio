import { describe, expect, it, vi } from "vitest";
import { firstFrameSettled, seekVideo } from "./render-frame.js";

/**
 * A <video> as Chrome's behaves in a render: it presents its first frame by itself (D-099).
 */
class FakeVideo extends EventTarget {
	readyState = 1;
	error: { message: string; code: number } | null = null;
	seeking = false;
	seeks: number[] = [];
	private time = 0;
	private callbacks: (() => void)[] = [];

	get currentTime(): number {
		return this.time;
	}
	set currentTime(time: number) {
		this.time = time;
		this.seeking = true;
		this.seeks.push(time);
	}
	requestVideoFrameCallback(cb: () => void): number {
		return this.callbacks.push(cb);
	}
	load(): void {
		this.readyState = 4;
		this.dispatchEvent(new Event("loadeddata"));
	}
	finishSeek(): void {
		this.seeking = false;
		this.dispatchEvent(new Event("seeked"));
	}
	present(): void {
		for (const cb of this.callbacks.splice(0)) cb();
	}
}

const asVideo = (v: FakeVideo) => v as unknown as HTMLVideoElement;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("seekVideo", () => {
	it("does not seek before the first frame has been on screen for a while", async () => {
		const video = new FakeVideo();
		void firstFrameSettled(asVideo(video), "a.mp4");
		const done = seekVideo(asVideo(video), "a.mp4", 0.0625);
		video.load();
		await wait(5);
		video.present();
		const presented = performance.now();
		await vi.waitFor(() => expect(video.seeks).toEqual([0.0625]), 3000);
		expect(performance.now() - presented).toBeGreaterThan(250);
		video.finishSeek();
		await done;
	});

	it("waits once per source: the next seeks start at once", async () => {
		const video = new FakeVideo();
		video.load();
		video.present();
		await firstFrameSettled(asVideo(video), "a.mp4");
		for (const time of [1, 2]) {
			const done = seekVideo(asVideo(video), "a.mp4", time);
			await wait(0);
			expect(video.seeks.at(-1)).toBe(time);
			video.finishSeek();
			await done;
		}
		video.readyState = 0;
		const other = seekVideo(asVideo(video), "b.mp4", 3);
		await wait(20);
		expect(video.seeks).toEqual([1, 2]);
		video.load();
		video.present();
		await vi.waitFor(() => expect(video.seeks).toEqual([1, 2, 3]), 3000);
		video.finishSeek();
		await other;
	});

	it("goes on when Chrome reports no frame, as for an element that is not displayed", async () => {
		const video = new FakeVideo();
		video.load();
		const done = seekVideo(asVideo(video), "a.mp4", 1);
		await vi.waitFor(() => expect(video.seeks).toEqual([1]), 3000);
		video.finishSeek();
		await done;
	});

	it("leaves the element alone when the position is no longer wanted", async () => {
		const video = new FakeVideo();
		void firstFrameSettled(asVideo(video), "a.mp4");
		video.load();
		video.present();
		await seekVideo(asVideo(video), "a.mp4", 1, () => false);
		expect(video.seeks).toEqual([]);
	});

	it("rejects when the media fails to load", async () => {
		const video = new FakeVideo();
		void firstFrameSettled(asVideo(video), "a.mp4");
		const done = seekVideo(asVideo(video), "a.mp4", 1);
		await wait(5);
		video.error = { message: "bad data", code: 3 };
		video.dispatchEvent(new Event("error"));
		await expect(done).rejects.toThrow(/bad data/);
	});
});
