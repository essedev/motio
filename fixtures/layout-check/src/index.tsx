import {
	AbsoluteFill,
	Composition,
	interpolate,
	registerRoot,
	Sequence,
	useCurrentFrame,
} from "@motiojs/motio";
import type { CSSProperties, ReactNode } from "react";

const base: CSSProperties = {
	position: "absolute",
	margin: 0,
	fontFamily: "sans-serif",
	fontSize: 32,
	lineHeight: 1.2,
	whiteSpace: "nowrap",
	color: "white",
};

const Text: React.FC<{ id?: string; style: CSSProperties; children: ReactNode }> = ({
	id,
	style,
	children,
}) => (
	<p id={id} style={{ ...base, ...style }}>
		{children}
	</p>
);

/** One of each problem, at frames that stand still. */
const Broken: React.FC = () => {
	const frame = useCurrentFrame();
	return (
		<AbsoluteFill style={{ backgroundColor: "#123" }}>
			{/* Slides in, then stops with its end past the right edge. */}
			<Text
				id="too-wide"
				style={{
					top: 20,
					left: interpolate(frame, [0, 10], [640, 420], { extrapolateRight: "clamp" }),
				}}
			>
				Quarterly revenue report
			</Text>
			{/* A card of fixed height whose text needs more lines than it has. */}
			<div
				id="card"
				style={{
					position: "absolute",
					left: 20,
					top: 80,
					width: 200,
					height: 60,
					overflow: "hidden",
				}}
			>
				<Text id="too-long" style={{ position: "static", whiteSpace: "normal" }}>
					A description that needs four lines of this card
				</Text>
			</div>
			{/* Two texts placed at almost the same point. */}
			<Text id="first" style={{ left: 300, top: 120 }}>
				Total users
			</Text>
			<Text id="second" style={{ left: 330, top: 130 }}>
				12,480
			</Text>
			{/* A badge over the end of a title. */}
			<Text id="under" style={{ left: 40, top: 260 }}>
				Behind the badge
			</Text>
			<div
				id="badge"
				style={{
					position: "absolute",
					left: 200,
					top: 250,
					width: 200,
					height: 60,
					background: "#c33",
				}}
			/>
		</AbsoluteFill>
	);
};

/** What videos do on purpose. None of it is a problem. */
const Fine: React.FC = () => {
	const frame = useCurrentFrame();
	return (
		<AbsoluteFill style={{ backgroundColor: "#123", overflow: "hidden" }}>
			{/* Moving through the edge of the frame. */}
			<Text style={{ top: 10, left: 700 - frame * 12 }}>A ticker that runs across the frame</Text>
			{/* Waiting outside. */}
			<Text style={{ top: 10, left: 900 }}>Not in the frame yet</Text>
			{/* Two titles that cross-fade in one place. */}
			<Text style={{ top: 60, left: 20, opacity: 1 - frame / 30 }}>Before the change</Text>
			<Text style={{ top: 60, left: 20, opacity: frame / 30 }}>After the change</Text>
			{/* A shadow: the same words, slightly moved. */}
			<Text style={{ top: 110, left: 23, color: "black" }}>Shadowed title</Text>
			<Text style={{ top: 107, left: 20 }}>Shadowed title</Text>
			{/* Tight lines whose boxes overlap, not their glyphs. */}
			<div style={{ position: "absolute", left: 20, top: 160 }}>
				<Text style={{ position: "static", lineHeight: 0.95 }}>Tight heading</Text>
				<Text style={{ position: "static", lineHeight: 0.95 }}>and its second line</Text>
			</div>
			{/* A line of text exactly as tall as the box that hides its overflow. */}
			<div style={{ position: "absolute", left: 20, top: 230, height: 32, overflow: "hidden" }}>
				<Text style={{ position: "static", lineHeight: 1 }}>Masked, Ágil and gypsy</Text>
			</div>
			{/* Letters in spans of their own, as in a split-text animation. */}
			<Text style={{ top: 280, left: 20, letterSpacing: -3 }}>
				{[..."Kerning"].map((letter, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the letters never move
					<span key={i} style={{ display: "inline-block" }}>
						{letter}
					</span>
				))}
			</Text>
			{/* A scene that covers the text of the one below it. */}
			<div style={{ position: "absolute", left: 400, top: 60, width: 220, height: 80 }}>
				<Text style={{ left: 10, top: 20 }}>Old scene</Text>
				<AbsoluteFill style={{ backgroundColor: "#345", pointerEvents: "none" }}>
					<Text style={{ left: 20, top: 24 }}>New scene</Text>
				</AbsoluteFill>
			</div>
			{/* Cut on purpose, and marked so. */}
			<div
				data-motio-layout="ignore"
				style={{
					position: "absolute",
					left: 400,
					top: 200,
					width: 100,
					height: 40,
					overflow: "hidden",
				}}
			>
				<Text style={{ position: "static" }}>A list that goes on below</Text>
			</div>
			<Sequence from={15}>
				<Text style={{ top: 300, left: 300 }}>Appears at once</Text>
			</Sequence>
		</AbsoluteFill>
	);
};

const size = { fps: 30, durationInFrames: 30, width: 640, height: 360 };

registerRoot(() => (
	<>
		<Composition id="broken" component={Broken} {...size} />
		<Composition id="fine" component={Fine} {...size} />
	</>
));
