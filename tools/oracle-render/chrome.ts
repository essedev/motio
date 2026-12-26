// The pinned chrome-headless-shell the recorders launch: the renderer's version, from its cache.
import { homedir } from "node:os";
import { join } from "node:path";
import { CHROME_VERSION } from "../../packages/renderer/src/browser/pinned.ts";

export { CHROME_VERSION };

const [folder, archive] =
	process.platform === "darwin"
		? process.arch === "arm64"
			? ["mac_arm", "mac-arm64"]
			: ["mac", "mac-x64"]
		: process.arch === "arm64"
			? ["linux_arm", "linux-arm64"]
			: ["linux", "linux64"];

export const chrome =
	process.env.MOTIO_BROWSER_EXECUTABLE ??
	join(
		homedir(),
		`.cache/motio/browsers/chrome-headless-shell/${folder}-${CHROME_VERSION}/chrome-headless-shell-${archive}/chrome-headless-shell`,
	);
