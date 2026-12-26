const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Room for the start of the next image, which FFmpeg's 64 KiB pipe reads can already carry. */
const FIRST_CAPACITY = 1 << 20;

/** The image files FFmpeg writes back to back with `image2pipe`. */
export type PipedImage = "bmp" | "png";

/**
 * Cuts FFmpeg's `image2pipe` output into image files as it arrives. Bytes are copied once into a
 * buffer that grows to the size of the image, so a frame of tens of megabytes costs no repeated
 * concatenation.
 */
export class ImageSplitter {
	private buffer: Buffer = Buffer.allocUnsafe(FIRST_CAPACITY);
	private length = 0;
	/** Where the next PNG chunk starts, in `buffer`. */
	private chunk = PNG_SIGNATURE.length;
	private readonly kind: PipedImage;

	constructor(kind: PipedImage) {
		this.kind = kind;
	}

	/** Bytes of an image that is not complete yet. */
	get pending(): number {
		return this.length;
	}

	/** Adds output and returns the images it completes. */
	push(data: Buffer): Buffer[] {
		this.reserve(this.length + data.length);
		data.copy(this.buffer, this.length);
		this.length += data.length;
		const images: Buffer[] = [];
		for (let end = this.end(); end !== null; end = this.end()) {
			images.push(this.take(end));
		}
		return images;
	}

	/** Length of the image at the start of the buffer, or null while it is incomplete. */
	private end(): number | null {
		return this.kind === "bmp" ? this.bmpEnd() : this.pngEnd();
	}

	private bmpEnd(): number | null {
		if (this.length < 6) return null;
		if (this.buffer.toString("latin1", 0, 2) !== "BM") {
			throw new Error("FFmpeg's output is not a BMP image");
		}
		const size = this.buffer.readUInt32LE(2);
		this.reserve(size);
		return this.length >= size ? size : null;
	}

	private pngEnd(): number | null {
		if (this.length < PNG_SIGNATURE.length) return null;
		if (!this.buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
			throw new Error("FFmpeg's output is not a PNG image");
		}
		while (this.chunk + 8 <= this.length) {
			const next = this.chunk + 12 + this.buffer.readUInt32BE(this.chunk);
			if (next > this.length) return null;
			const last = this.buffer.toString("latin1", this.chunk + 4, this.chunk + 8) === "IEND";
			this.chunk = next;
			if (last) return next;
		}
		return null;
	}

	/** Hands over the first `end` bytes and keeps the rest for the next image. */
	private take(end: number): Buffer {
		const full = this.buffer;
		const rest = this.length - end;
		// Frames of one video have one size as BMP: the next one gets its room at once.
		const next = this.kind === "bmp" ? end : FIRST_CAPACITY;
		this.buffer = Buffer.allocUnsafe(Math.max(next, rest));
		full.copy(this.buffer, 0, end, this.length);
		this.length = rest;
		this.chunk = PNG_SIGNATURE.length;
		// The image keeps the whole allocation alive: copy it out when much of that is slack.
		return full.length > end * 1.25 ? Buffer.from(full.subarray(0, end)) : full.subarray(0, end);
	}

	private reserve(capacity: number): void {
		if (capacity <= this.buffer.length) return;
		// A BMP announces its size, so it gets exactly that; a PNG grows by doubling.
		const grown = Buffer.allocUnsafe(
			this.kind === "bmp" ? capacity : Math.max(capacity, this.buffer.length * 2),
		);
		this.buffer.copy(grown, 0, 0, this.length);
		this.buffer = grown;
	}
}
