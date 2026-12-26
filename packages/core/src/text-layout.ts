/**
 * Text layout inspection for `motio check layout`: the renderer evaluates `TEXT_LAYOUT_SCRIPT` in
 * the page after capturing a frame. It adds a style sheet while it runs and removes it.
 */

/** A rectangle in the composition's own pixels (before `scale`). */
export interface LayoutRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** A block of text on a captured frame, as `RenderPage.textLayout()` reads it. */
export interface TextBlock {
	/** CSS selector of the element that holds the text. */
	selector: string;
	/** The text, white space collapsed. */
	text: string;
	/** Opacity of the block, its ancestors' included. */
	opacity: number;
	/** Bounding box of the glyphs, before anything clips them. */
	box: LayoutRect;
	/** What the ancestors that hide their overflow leave visible, and the one that cuts first. */
	clip: { selector: string; rect: LayoutRect } | null;
	/** An element with an opaque background drawn over part of the text. */
	coveredBy: { selector: string; fraction: number } | null;
}

/** Two blocks of text drawn over each other. */
export interface TextOverlap {
	/** Indexes in `blocks`. */
	blocks: [number, number];
	/** Shared area over the area of the smaller block, 0 to 1. */
	fraction: number;
}

/** Where the text of a captured frame is. */
export interface TextLayout {
	blocks: TextBlock[];
	overlaps: TextOverlap[];
}

/**
 * Reads the layout of the visible text. It is turned into a string with
 * `Function.prototype.toString` into `TEXT_LAYOUT_SCRIPT`, so it may not reference anything
 * outside itself. Text inside canvases and iframes is not seen, nor is rotated text.
 */
export function readTextLayout(): TextLayout {
	const MAX_BLOCKS = 400;
	/** Glyphs fill about the middle two thirds of a line's box; the rest is ascent and descent. */
	const LINE_SLACK = 0.18;
	const MIN_OPACITY = 0.1;
	interface Box {
		left: number;
		top: number;
		right: number;
		bottom: number;
	}
	interface Block extends TextBlock {
		element: Element;
		lines: Box[];
	}
	const frame: Box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
	const intersect = (a: Box, b: Box): Box => ({
		left: Math.max(a.left, b.left),
		top: Math.max(a.top, b.top),
		right: Math.min(a.right, b.right),
		bottom: Math.min(a.bottom, b.bottom),
	});
	const area = (b: Box) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
	const toRect = (b: Box): LayoutRect => ({
		x: b.left,
		y: b.top,
		width: Math.max(0, b.right - b.left),
		height: Math.max(0, b.bottom - b.top),
	});
	const alphaOf = (color: string): number => {
		if (color === "transparent") return 0;
		const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
		if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
		const rgba = /^rgba\(.*,\s*([\d.]+)\)$/.exec(color);
		return rgba ? Number(rgba[1]) : 1;
	};
	const selectorOf = (element: Element): string => {
		const parts: string[] = [];
		for (let e: Element | null = element; e && e !== document.body; e = e.parentElement) {
			if (e.id && document.querySelectorAll(`#${CSS.escape(e.id)}`).length === 1) {
				parts.unshift(`#${CSS.escape(e.id)}`);
				break;
			}
			const tag = e.localName;
			const twins = [...(e.parentElement?.children ?? [])].filter((c) => c.localName === tag);
			parts.unshift(twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(e) + 1})` : tag);
		}
		return parts.join(" > ");
	};
	const opacities = new Map<Element, number>();
	const opacityOf = (element: Element): number => {
		const known = opacities.get(element);
		if (known !== undefined) return known;
		const own = Number(getComputedStyle(element).opacity);
		const value = own * (element.parentElement ? opacityOf(element.parentElement) : 1);
		opacities.set(element, value);
		return value;
	};
	/** The element whose box lays the text out: spans of one line count as one text. */
	const ownerOf = (element: Element): Element => {
		let e = element;
		while (e.parentElement && e.parentElement !== document.body) {
			if (e instanceof SVGElement ? e.localName === "text" : !isInline(e)) break;
			e = e.parentElement;
		}
		return e;
	};
	const isInline = (element: Element) => {
		const { display, position } = getComputedStyle(element);
		return (
			(display.startsWith("inline") || display === "contents") &&
			position !== "absolute" &&
			position !== "fixed"
		);
	};
	const isRotated = (element: Element): boolean => {
		for (let e: Element | null = element; e; e = e.parentElement) {
			const { transform, rotate } = getComputedStyle(e);
			if (rotate !== "none") return true;
			if (transform === "none") continue;
			const m = new DOMMatrixReadOnly(transform);
			if (Math.abs(m.b) > 0.01 || Math.abs(m.c) > 0.01 || !m.is2D) return true;
		}
		return false;
	};
	/** The visible area the clipping ancestors leave, and the one that cuts `box` the most. */
	const clipOf = (element: Element, box: Box): { by: Element; rect: Box } | null => {
		let rect: Box = {
			left: Number.NEGATIVE_INFINITY,
			top: Number.NEGATIVE_INFINITY,
			right: Number.POSITIVE_INFINITY,
			bottom: Number.POSITIVE_INFINITY,
		};
		let by: Element | null = null;
		let least = area(box);
		/** Position of the box looked at: an absolute one skips static ancestors. */
		let position = "static";
		for (let e: Element | null = element; e && e !== document.body; e = e.parentElement) {
			const style = getComputedStyle(e);
			const contains = style.position !== "static" || style.transform !== "none";
			const applies =
				e === element ||
				position === "static" ||
				position === "relative" ||
				position === "sticky" ||
				contains;
			if (!applies) continue;
			position = style.position;
			if (position === "fixed") break;
			if (style.overflowX === "visible" && style.overflowY === "visible") continue;
			const r = e.getBoundingClientRect();
			const own: Box = {
				left: style.overflowX === "visible" ? Number.NEGATIVE_INFINITY : r.left,
				right: style.overflowX === "visible" ? Number.POSITIVE_INFINITY : r.right,
				top: style.overflowY === "visible" ? Number.NEGATIVE_INFINITY : r.top,
				bottom: style.overflowY === "visible" ? Number.POSITIVE_INFINITY : r.bottom,
			};
			rect = intersect(rect, own);
			const left = area(intersect(box, own));
			if (left < least - 0.5) {
				least = left;
				by = e;
			}
		}
		return by ? { by, rect: intersect(rect, frame) } : null;
	};
	/** Whether the element hides what is under it, for certain or (a picture) probably. */
	const opaque = (element: Element, pictures: boolean): boolean => {
		if (opacityOf(element) < 0.95) return false;
		const style = getComputedStyle(element);
		if (alphaOf(style.backgroundColor) >= 0.95) return true;
		if (style.backgroundImage.includes("gradient")) {
			const colors = style.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^)]*\)/g) ?? [];
			if (colors.length > 0 && colors.every((c) => alphaOf(c) >= 0.95)) return true;
		}
		return pictures && ["img", "video", "canvas"].includes(element.localName);
	};

	// Hit testing says what is drawn over what; it skips elements without pointer events.
	const sheet = new CSSStyleSheet();
	sheet.replaceSync("*, *::before, *::after { pointer-events: auto !important; }");
	document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
	try {
		const byOwner = new Map<Element, { lines: Box[]; text: string }>();
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			if (!parent || !node.nodeValue?.trim()) continue;
			if (parent.closest('script, style, noscript, title, [data-motio-layout="ignore"]')) continue;
			const style = getComputedStyle(parent);
			if (style.visibility !== "visible" || opacityOf(parent) < MIN_OPACITY) continue;
			const paintsGlyphs =
				alphaOf(style.webkitTextFillColor) > 0.05 ||
				style.backgroundClip.includes("text") ||
				Number.parseFloat(style.webkitTextStrokeWidth) > 0 ||
				parent instanceof SVGElement;
			if (!paintsGlyphs) continue;
			range.selectNodeContents(node);
			const lines = [...range.getClientRects()]
				.filter((r) => r.width > 0.5 && r.height > 0.5)
				.map((r) => ({
					left: r.left,
					right: r.right,
					top: r.top + r.height * LINE_SLACK,
					bottom: r.bottom - r.height * LINE_SLACK,
				}));
			if (lines.length === 0) continue;
			const owner = ownerOf(parent);
			const known = byOwner.get(owner);
			if (known) {
				known.lines.push(...lines);
				known.text += node.nodeValue;
			} else byOwner.set(owner, { lines, text: node.nodeValue });
		}

		const blocks: Block[] = [];
		for (const [element, { lines, text }] of byOwner) {
			if (blocks.length >= MAX_BLOCKS) break;
			if (isRotated(element)) continue;
			const box = lines.reduce((a, b) => ({
				left: Math.min(a.left, b.left),
				top: Math.min(a.top, b.top),
				right: Math.max(a.right, b.right),
				bottom: Math.max(a.bottom, b.bottom),
			}));
			const clip = clipOf(element, box);
			const shown = clip ? intersect(clip.rect, frame) : frame;
			if (area(intersect(box, shown)) < 1) continue;
			// Three points per line: is something opaque drawn over them?
			let points = 0;
			let hidden = 0;
			const covers = new Map<Element, number>();
			for (const line of lines) {
				const seen = intersect(line, shown);
				if (area(seen) < 1) continue;
				for (const at of [0.1, 0.5, 0.9]) {
					points++;
					const x = seen.left + (seen.right - seen.left) * at;
					const y = (seen.top + seen.bottom) / 2;
					const stack = document.elementsFromPoint(x, y);
					const own = stack.findIndex((e) => e === element || element.contains(e));
					const above = (own < 0 ? [] : stack.slice(0, own)).filter((e) => !e.contains(element));
					if (above.some((e) => opaque(e, true))) hidden++;
					const cover = above.find((e) => opaque(e, false));
					if (cover) covers.set(cover, (covers.get(cover) ?? 0) + 1);
				}
			}
			if (points === 0 || hidden === points) continue;
			const [cover] = [...covers].sort((a, b) => b[1] - a[1]);
			blocks.push({
				element,
				lines,
				selector: selectorOf(element),
				text: text.replace(/\s+/g, " ").trim(),
				opacity: opacityOf(element),
				box: toRect(box),
				clip: clip ? { selector: selectorOf(clip.by), rect: toRect(clip.rect) } : null,
				coveredBy: cover ? { selector: selectorOf(cover[0]), fraction: cover[1] / points } : null,
			});
		}

		const overlaps: TextOverlap[] = [];
		const visibleLines = blocks.map((b) => {
			const r = b.clip?.rect;
			const shown = r
				? { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height }
				: frame;
			return b.lines.map((line) => intersect(line, shown)).filter((line) => area(line) > 0);
		});
		for (let i = 0; i < blocks.length; i++) {
			for (let j = i + 1; j < blocks.length; j++) {
				const a = blocks[i] as Block;
				const b = blocks[j] as Block;
				// The same text twice is a shadow, an outline or a glitch effect.
				if (a.text === b.text) continue;
				let shared = 0;
				let largest: Box | null = null;
				for (const la of visibleLines[i] as Box[]) {
					for (const lb of visibleLines[j] as Box[]) {
						const common = intersect(la, lb);
						const size = area(common);
						if (size <= 0) continue;
						shared += size;
						if (!largest || size > area(largest)) largest = common;
					}
				}
				if (!largest) continue;
				const total = (lines: Box[]) => lines.reduce((sum, line) => sum + area(line), 0);
				const smaller = Math.min(total(visibleLines[i] as Box[]), total(visibleLines[j] as Box[]));
				const stack = document.elementsFromPoint(
					(largest.left + largest.right) / 2,
					(largest.top + largest.bottom) / 2,
				);
				const at = (block: Block) =>
					stack.findIndex((e) => e === block.element || block.element.contains(e));
				const [first, second] = [at(a), at(b)].sort((x, y) => x - y) as [number, number];
				// Something opaque between them, or above both: they are not seen together.
				if (first >= 0) {
					const lower = (second === at(a) ? a : b).element;
					const between = stack.slice(0, second);
					if (between.some((e) => !e.contains(lower) && opaque(e, true))) continue;
				}
				overlaps.push({ blocks: [i, j], fraction: Math.min(1, shared / smaller) });
			}
		}
		return {
			blocks: blocks.map(({ element: _element, lines: _lines, ...block }) => block),
			overlaps,
		};
	} finally {
		document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
	}
}

/** The reader as an expression that returns a `TextLayout`. */
export const TEXT_LAYOUT_SCRIPT = `(${readTextLayout.toString()})()`;
