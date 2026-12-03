import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startPackagedServer } from "./packaged-server.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const packageDirectory = resolve(process.argv[2]);
const output = resolve(repository, "examples/verification/media-rejection");
await mkdir(output, { recursive: true });
await writeFile(
	resolve(output, "corrupt.mp4"),
	"Owned invalid-container regression fixture.",
);
execFileSync(
	"ffmpeg",
	[
		"-v",
		"error",
		"-y",
		"-threads",
		"1",
		"-i",
		resolve(repository, "examples/owned-sources/clip-1.mp4"),
		"-t",
		"1",
		"-vf",
		"scale=180:320",
		"-an",
		"-c:v",
		"libx265",
		"-x265-params",
		"pools=1:frame-threads=1:log-level=error",
		"-tag:v",
		"hvc1",
		resolve(output, "unsupported-hevc.mp4"),
	],
	{ stdio: "pipe" },
);
const receipt = {
	startedAt: new Date().toISOString(),
	packageDirectory,
	fixtureOrigin:
		"Invalid container is original text; HEVC fixture is locally converted from the original CC0 clip-1.mp4, not real phone footage.",
	checks: {},
	pageErrors: [],
	outsideRequests: [],
};
let ownedServer;
let browser;
try {
	ownedServer = await startPackagedServer(packageDirectory);
	const base = ownedServer.baseUrl;
	receipt.packageIdentity = ownedServer.identity;
	receipt.ownedServer = { pid: ownedServer.server.pid, baseUrl: base };
	browser = await chromium.launch({
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
		],
	});
	const context = await browser.newContext({
		viewport: { width: 1600, height: 1000 },
	});
	context.on("request", (request) => {
		const url = new URL(request.url());
		if (url.origin !== base && !["blob:", "data:"].includes(url.protocol))
			receipt.outsideRequests.push(url.href);
	});
	const page = await context.newPage();
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(base);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const choosing = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (
		await choosing
	).setFiles([
		resolve(output, "corrupt.mp4"),
		resolve(output, "unsupported-hevc.mp4"),
		resolve(repository, "examples/owned-sources/clip-1.mp4"),
	]);
	await page.locator('[title="clip-1.mp4"]').waitFor({ timeout: 60000 });
	await page
		.getByText("Imported clip-1.mp4", { exact: true })
		.waitFor({ timeout: 60000 });
	receipt.checks.corruptRejected =
		(await page.locator('[title="corrupt.mp4"]').count()) === 0;
	receipt.checks.unsupportedRejected =
		(await page.locator('[title="unsupported-hevc.mp4"]').count()) === 0;
	receipt.checks.validNextFileImported =
		(await page.locator('[title="clip-1.mp4"]').count()) === 1;
	await page.screenshot({ path: resolve(output, "rejection-and-success.png") });
	assert.ok(receipt.checks.corruptRejected);
	assert.ok(receipt.checks.unsupportedRejected);
	assert.ok(receipt.checks.validNextFileImported);
	assert.deepEqual(receipt.pageErrors, []);
	assert.deepEqual(receipt.outsideRequests, []);
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
} finally {
	await browser?.close();
	await ownedServer?.stop();
	if (ownedServer) receipt.serverOutput = ownedServer.logs();
	receipt.completedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "receipt.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
