import assert from "node:assert/strict";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const filename = resolve(process.argv[2]);
const output = resolve(process.argv[3] ?? dirname(filename));
await mkdir(output, { recursive: true });
const hashFile = async () => {
	const digest = createHash("sha256");
	for await (const bytes of createReadStream(filename)) digest.update(bytes);
	return digest.digest("hex");
};
const receipt = {
	startedAt: new Date().toISOString(),
	file: filename,
	fileBytes: (await stat(filename)).size,
	fileSha256: await hashFile(),
	description:
		"Actual standalone Chromium file player, outside Magic Cut. No editor page, application source or test hooks are loaded.",
	pageErrors: [],
};
let browser;
try {
	browser = await chromium.launch({
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--autoplay-policy=no-user-gesture-required",
		],
	});
	const page = await browser.newPage({
		viewport: { width: 900, height: 1100 },
	});
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(pathToFileURL(filename).href);
	await page.locator("video").waitFor();
	await page.waitForFunction(
		() => document.querySelector("video")?.readyState >= 2,
	);
	receipt.metadata = await page.locator("video").evaluate((video) => ({
		width: video.videoWidth,
		height: video.videoHeight,
		duration: video.duration,
	}));
	await page.locator("video").evaluate(async (video) => {
		video.currentTime = 15;
		await video.play();
	});
	await page.waitForFunction(
		() => document.querySelector("video").currentTime >= 17,
		null,
		{ timeout: 30000 },
	);
	receipt.playback = await page.locator("video").evaluate((video) => {
		video.pause();
		return {
			currentTime: video.currentTime,
			decodedFrames: video.getVideoPlaybackQuality().totalVideoFrames,
			droppedFrames: video.getVideoPlaybackQuality().droppedVideoFrames,
			decodedAudioBytes: video.webkitAudioDecodedByteCount,
			error: video.error?.message ?? null,
		};
	});
	assert.equal(receipt.metadata.width, 1080);
	assert.equal(receipt.metadata.height, 1920);
	assert.ok(Math.abs(receipt.metadata.duration - 30) < 0.1);
	assert.ok(receipt.playback.decodedFrames > 10);
	assert.ok(receipt.playback.decodedAudioBytes > 0);
	assert.equal(receipt.playback.error, null);
	assert.deepEqual(receipt.pageErrors, []);
	assert.equal(
		await hashFile(),
		receipt.fileSha256,
		"The played file changed during verification.",
	);
	await page.screenshot({ path: resolve(output, "external-player.png") });
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
} finally {
	await browser?.close();
	receipt.completedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "external-playback.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
