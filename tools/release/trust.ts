// Makes the release workflow a trusted publisher of every public package on npm, so releases
// publish through OIDC without a token. npm accepts the setting only for a package that already
// exists, so this runs once, after the first publish (CONTRIBUTING.md, "Releases").
//
// Needs npm 11.15.0 or later (`npm trust`) and an `npm login` session of an account that owns the
// packages and has two-factor authentication on. Every `npm trust` request, reads included, needs
// two-factor authentication; npm's website offers to skip it for the next 5 minutes, which covers
// this script. The script asks for it interactively before the loop, and again if the window ends
// midway. A package that trusts something else is reported and left alone, since npm keeps one
// trusted publisher per package.
//
// npm drops a new trusted publisher that has not published within 2 days, without saying so when
// it is listed: publishing then fails with E404. --renew revokes this workflow's and creates it
// again; release within 2 days of it. The first publish makes it permanent.
//
// Usage: node tools/release/trust.ts [--renew] [--dry-run]
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GITHUB_REPOSITORY, publicPackages, publishOrder, RELEASE_WORKFLOW } from "./packages.ts";
import { atLeast } from "./publish.ts";

const MIN_NPM_FOR_TRUST = [11, 15, 0] as const;
// npm's docs ask for a pause between trust requests to stay under the rate limit.
const PAUSE_MS = 2000;
// Not the repository: its devEngines names pnpm, and npm refuses to run there (EBADDEVENGINES).
const WORKDIR = tmpdir();

export type TrustState =
	| { kind: "trusted"; ids: string[] }
	| { kind: "none" }
	| { kind: "conflict"; detail: string }
	| { kind: "otp" }
	| { kind: "error"; detail: string };

/** Reads the result of `npm trust list <name> --json`. */
export function trustState(code: number | null, stdout: string): TrustState {
	const text = stdout.trim();
	if (code !== 0) {
		if (npmErrorCode(text) === "EOTP") return { kind: "otp" };
		return { kind: "error", detail: text === "" ? `npm exited with ${code}` : text };
	}
	if (text === "" || text === "[]" || text === "{}") return { kind: "none" };
	if (text.includes(GITHUB_REPOSITORY) && text.includes(RELEASE_WORKFLOW))
		return {
			kind: "trusted",
			ids: [...text.matchAll(/"id":\s*"([^"]+)"/g)].map((m) => m[1] ?? ""),
		};
	return { kind: "conflict", detail: text };
}

function npmErrorCode(text: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		// Not npm's JSON error object: there is no code to read, the caller reports the text.
		return undefined;
	}
	const error = (parsed as { error?: { code?: unknown } } | null)?.error;
	return typeof error?.code === "string" ? error.code : undefined;
}

function npm(args: readonly string[], interactive = false) {
	return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, fail) => {
		const child = spawn("npm", args, {
			cwd: WORKDIR,
			stdio: interactive ? "inherit" : ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.on("error", fail);
		child.on("close", (code) => done({ code, stdout, stderr }));
	});
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
	const { values } = parseArgs({
		options: {
			"dry-run": { type: "boolean", default: false },
			renew: { type: "boolean", default: false },
		},
	});
	const version = (await npm(["--version"])).stdout.trim();
	if (!atLeast(version, MIN_NPM_FOR_TRUST)) {
		throw new Error(
			`npm trust needs npm 11.15.0 or later; this is npm ${version} (npm install -g npm@11).`,
		);
	}
	const packages = publishOrder(publicPackages());
	const first = packages[0]?.manifest.name;
	if (first === undefined) throw new Error("No public package found.");

	const authenticate = async () => {
		console.log(
			"npm asks for two-factor authentication now. In the browser, approve it and tick the option to skip it for the next 5 minutes.",
		);
		const login = await npm(["trust", "list", first], true);
		if (login.code !== 0) {
			throw new Error(
				`npm trust list ${first} failed. Run the script again: it goes on from what npm has.`,
			);
		}
	};
	/** Runs an npm command, asking for two-factor authentication again when the window has ended. */
	const authenticated = async (args: readonly string[]) => {
		await sleep(PAUSE_MS);
		const result = await npm(args);
		if (result.code === 0 || !`${result.stdout}${result.stderr}`.includes("EOTP")) return result;
		await authenticate();
		return npm(args);
	};
	await authenticate();

	const failed: string[] = [];
	const conflicting: string[] = [];
	for (const pkg of packages) {
		const name = pkg.manifest.name;
		const list = await authenticated(["trust", "list", name, "--json"]);
		const state = trustState(list.code, list.stdout);
		if (state.kind === "otp") {
			throw new Error(`npm still asks for two-factor authentication at ${name}. Run it again.`);
		}
		if (state.kind === "error") {
			console.log(`failed   ${name}: could not read its trusted publishers\n${state.detail}`);
			failed.push(name);
			continue;
		}
		if (state.kind === "trusted" && values.renew) {
			let revoked = true;
			for (const id of state.ids) {
				const args = ["trust", "revoke", name, `--id=${id}`];
				if (values["dry-run"]) args.push("--dry-run");
				const result = await authenticated(args);
				if (result.code === 0) continue;
				console.log(`failed   ${name}: could not revoke ${id}\n${result.stderr.trim()}`);
				revoked = false;
			}
			if (!revoked) {
				failed.push(name);
				continue;
			}
		} else if (state.kind === "trusted") {
			console.log(`skip     ${name} (already trusts ${GITHUB_REPOSITORY} ${RELEASE_WORKFLOW})`);
			continue;
		}
		if (state.kind === "conflict") {
			console.log(`conflict ${name}: another trusted publisher is set:\n${state.detail}`);
			conflicting.push(name);
			continue;
		}
		const args = [
			"trust",
			"github",
			name,
			"--repo",
			GITHUB_REPOSITORY,
			"--file",
			RELEASE_WORKFLOW,
			"--allow-publish",
			"--yes",
		];
		if (values["dry-run"]) args.push("--dry-run");
		const result = await authenticated(args);
		if (result.code === 0) {
			console.log(`trusted  ${name}${values["dry-run"] ? " (dry run)" : ""}`);
			continue;
		}
		console.log(`failed   ${name}\n${result.stderr.trim()}`);
		failed.push(name);
	}
	if (conflicting.length > 0) {
		console.log(
			`\nLeft alone (npm trust list <name>, then npm trust revoke --id <id> <name> to replace): ${conflicting.join(", ")}`,
		);
	}
	if (failed.length > 0)
		throw new Error(`npm trust failed for: ${failed.join(", ")}. Run again to retry them.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((err: unknown) => {
		console.error(err instanceof Error ? err.message : err);
		process.exit(1);
	});
}
