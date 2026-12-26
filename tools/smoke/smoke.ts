// `make smoke`: what a new user does, with the packages a release would publish. It creates the
// `basic` starter from tarballs packed from this clone (tools/try/try.ts), then renders it, renders
// a composition with a video and sound, and makes the usual mistakes, checking the files with
// ffprobe and every `--json` result. CI runs it on Linux for every push; the release waits for it.
//
// Usage: node tools/smoke/smoke.ts [--keep]   (after pnpm build; needs FFmpeg on PATH)
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

interface Run {
	code: number | null;
	stdout: Buffer;
	stderr: string;
}

function run(command: string, args: readonly string[], cwd: string, env = process.env) {
	return new Promise<Run>((done, fail) => {
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		const stdout: Buffer[] = [];
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.on("error", fail);
		child.on("close", (code) => done({ code, stdout: Buffer.concat(stdout), stderr }));
	});
}

async function mustRun(command: string, args: readonly string[], cwd: string): Promise<Buffer> {
	const result = await run(command, args, cwd);
	if (result.code !== 0) {
		throw new Error(
			`${command} ${args.join(" ")} exited with ${result.code}\n${result.stdout}${result.stderr}`,
		);
	}
	return result.stdout;
}

function assert(condition: boolean, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

/** A second composition: a red video with a tone. */
const VIDEO_ENTRY = `import { AbsoluteFill, Composition, OffthreadVideo, registerRoot, staticFile } from "@motiojs/motio";

const Clip = ({ file }: { file: string }) => (
	<AbsoluteFill style={{ backgroundColor: "blue" }}>
		<OffthreadVideo src={staticFile(file)} />
	</AbsoluteFill>
);

registerRoot(() => (
	<Composition
		id="Clip"
		component={Clip}
		defaultProps={{ file: "red.mp4" }}
		width={320}
		height={180}
		fps={30}
		durationInFrames={30}
	/>
));
`;

type Json = Record<string, unknown> & {
	ok: boolean;
	error?: { code: string; message: string };
	renderWarnings?: Array<{ code: string }>;
};

async function main() {
	const { values } = parseArgs({ options: { keep: { type: "boolean", default: false } } });
	const work = await mkdtemp(join(tmpdir(), "motio-smoke-"));
	const project = join(work, "my-video");
	const temp = join(work, "tmp");
	await mkdir(temp);
	const failures: string[] = [];
	const step = async (name: string, check: () => Promise<void>) => {
		const started = Date.now();
		try {
			await check();
			console.log(`ok    ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
		} catch (error) {
			failures.push(name);
			console.log(`FAIL  ${name}\n${error instanceof Error ? error.message : String(error)}`);
		}
	};
	/** Runs the project's own `motio`, with its own temporary directory, and parses its JSON. */
	const motio = async (args: readonly string[], expectedCode = 0): Promise<Json> => {
		const result = await run(
			join(project, "node_modules", ".bin", "motio"),
			[...args, "--json"],
			project,
			{
				...process.env,
				TMPDIR: temp,
			},
		);
		assert(
			result.code === expectedCode,
			`motio ${args.join(" ")} exited with ${result.code}, expected ${expectedCode}\n${result.stdout}${result.stderr}`,
		);
		return JSON.parse(result.stdout.toString()) as Json;
	};
	const streams = async (file: string): Promise<string[]> =>
		(
			await mustRun(
				"ffprobe",
				[
					..."-v error -count_frames -show_entries".split(" "),
					"stream=codec_name,width,height,nb_read_frames",
					"-of",
					"csv=p=0",
					file,
				],
				project,
			)
		)
			.toString()
			.trim()
			.split("\n");

	try {
		console.log(`Creating a project from the packed packages in ${project}`);
		await mustRun(process.execPath, [join(REPO, "tools", "try", "try.ts"), project], REPO);

		await step("the project type-checks", async () => {
			await mustRun("pnpm", ["exec", "tsc", "--noEmit"], project);
		});

		await step("renders the starter", async () => {
			const result = await motio(["render", "src/index.ts", "Intro", "out/intro.mp4"]);
			assert(
				result.renderWarnings === undefined,
				`warnings: ${JSON.stringify(result.renderWarnings)}`,
			);
			const [video] = await streams("out/intro.mp4");
			assert(video === "h264,1280,720,120", `out/intro.mp4 holds ${video}`);
		});

		await step("renders the same pixels in any order", async () => {
			await motio(["check", "determinism", "src/index.ts", "Intro", "--frames=0-9"]);
		});

		await writeFile(join(project, "src", "clip.tsx"), VIDEO_ENTRY);
		const red = "color=c=red:s=320x180:r=30:d=1";
		await mustRun(
			"ffmpeg",
			[
				..."-v error -y -f lavfi -i".split(" "),
				red,
				..."-f lavfi -i sine=d=1 -pix_fmt yuv420p -shortest public/red.mp4".split(" "),
			],
			project,
		);
		await step("renders a video with its sound", async () => {
			await motio(["render", "src/clip.tsx", "Clip", "out/clip.mp4"]);
			const found = await streams("out/clip.mp4");
			assert(found[0] === "h264,320,180,30", `out/clip.mp4 holds ${found.join(" and ")}`);
			assert(found[1]?.startsWith("aac") === true, `out/clip.mp4 holds ${found.join(" and ")}`);
			const pixel = await mustRun(
				"ffmpeg",
				"-v error -ss 0.5 -i out/clip.mp4 -frames:v 1 -vf scale=1:1 -f rawvideo -pix_fmt rgb24 -".split(
					" ",
				),
				project,
			);
			const [r = 0, g = 0, b = 0] = pixel;
			assert(r > 200 && g < 60 && b < 60, `the video shows rgb(${r}, ${g}, ${b}), not red`);
		});

		await step("writes the audio apart, in the format of its extension", async () => {
			await motio([
				..."render src/clip.tsx Clip out/silent.mp4 --separate-audio-to=out/sound.mp3".split(" "),
			]);
			assert(
				(await streams("out/sound.mp3"))[0]?.startsWith("mp3") === true,
				"sound.mp3 is not MP3",
			);
			assert((await streams("out/silent.mp4")).length === 1, "silent.mp4 has an audio track");
		});

		await step("warns about a mistyped prop", async () => {
			const result = await motio([
				..."still src/index.ts Intro out/a.png --frame=60".split(" "),
				'--props={"titel":"x"}',
			]);
			assert(
				result.renderWarnings?.some((w) => w.code === "W_UNKNOWN_PROP") === true,
				`warnings: ${JSON.stringify(result.renderWarnings)}`,
			);
		});

		await step("reports an unknown composition and a video that cannot be decoded", async () => {
			const unknown = await motio(["render", "src/index.ts", "Intra", "out/b.mp4"], 2);
			assert(unknown.error?.code === "E_COMPOSITION_NOT_FOUND", JSON.stringify(unknown));
			const bytes = await readFile(join(project, "public", "red.mp4"));
			const start = bytes.indexOf("mdat") + 4;
			bytes.fill(0xff, start, start + bytes.readUInt32BE(start - 8) - 8);
			await writeFile(join(project, "public", "bad.mp4"), bytes);
			const broken = await motio(
				["render", "src/clip.tsx", "Clip", "out/c.mp4", '--props={"file":"bad.mp4"}'],
				1,
			);
			assert(!broken.ok && broken.error !== undefined, JSON.stringify(broken));
		});

		await step("leaves no temporary files", async () => {
			const left = (await readdir(temp)).filter((name) => name.startsWith("motio-"));
			assert(left.length === 0, `left in ${temp}: ${left.join(", ")}`);
		});
	} finally {
		if (values.keep) console.log(`Kept ${work}`);
		else await rm(work, { recursive: true, force: true, maxRetries: 3 });
	}
	if (failures.length > 0) throw new Error(`${failures.length} failed: ${failures.join("; ")}`);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
