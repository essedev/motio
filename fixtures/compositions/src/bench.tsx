// Entry of the throughput benchmark (tools/benchmark): the golden compositions plus one that
// plays an embedded 1080p video, which the benchmark generates (bench-video.mp4 is not kept in
// the repository, and nothing else may reference it).
import {
	AbsoluteFill,
	Composition,
	interpolate,
	OffthreadVideo,
	registerRoot,
	staticFile,
	useCurrentFrame,
} from "remotion";
import { Root } from "./Root";

const EmbeddedVideo: React.FC = () => {
	const frame = useCurrentFrame();
	return (
		<AbsoluteFill style={{ backgroundColor: "black" }}>
			<OffthreadVideo
				muted
				src={staticFile("bench-video.mp4")}
				style={{ width: "100%", height: "100%" }}
			/>
			<div
				style={{
					position: "absolute",
					left: 24,
					bottom: 24,
					width: interpolate(frame, [0, 60], [40, 400], { extrapolateRight: "clamp" }),
					height: 12,
					backgroundColor: "white",
				}}
			/>
		</AbsoluteFill>
	);
};

const BenchRoot: React.FC = () => (
	<>
		<Root />
		<Composition
			id="video"
			component={EmbeddedVideo}
			durationInFrames={240}
			fps={30}
			width={640}
			height={360}
		/>
	</>
);

registerRoot(BenchRoot);
