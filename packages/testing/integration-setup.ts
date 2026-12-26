/**
 * Global setup of the `integration` Vitest project: downloads the pinned browser once, before any
 * test file runs, and leaves its path to `testChrome()` for the tests that launch it themselves.
 */
import { ensureBrowser } from "../renderer/src/browser/ensure.js";

export default async function setup(): Promise<void> {
	process.env.MOTIO_TEST_CHROME =
		process.env.MOTIO_BROWSER_EXECUTABLE ?? (await ensureBrowser()).executablePath;
}
