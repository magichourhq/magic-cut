import assert from "node:assert/strict";
import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { startPackagedServer } from "./packaged-server.mjs";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const packagePath = resolve(
	process.argv[2] || resolve(repository, "releases/magic-cut-linux-arm64"),
);
const output = resolve(
	repository,
	"examples/verification/export-preview-guard",
);
const source = resolve(repository, "examples/owned-sources/phone-rotated.mp4");
const profile = await mkdtemp(
	resolve(tmpdir(), "magic-cut-export-preview-guard-"),
);
let base;
const receipt = {
	startedAt: new Date().toISOString(),
	packagePath,
	source,
	kind: "Immutable production package, UI-only operations and independent FFmpeg verification. No editor hooks, source imports or runtime renderer patches. Synthetic rotated fixture, headless SwiftShader; not Apple Silicon or CapCut parity.",
	checks: {},
	externalRequests: [],
	pageErrors: [],
	consoleErrors: [],
};
await mkdir(output, { recursive: true });
let ownedServer;
let context;
let page;
let downloadCount = 0;

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const timecode = () => page.getByTitle("Click to edit time", { exact: true });
const currentTimecode = () => timecode().textContent();
const seek = async (value) => {
	const current = (await currentTimecode()).trim();
	await timecode().click();
	const input = page.getByPlaceholder(current, { exact: true });
	await input.fill(value);
	await input.press("Enter");
	await page.waitForFunction(
		(value) =>
			document
				.querySelector('button[title="Click to edit time"]')
				?.textContent?.trim() === value,
		value,
	);
};
const canvas = () =>
	page
		.locator(
			'canvas[width="1080"][height="1920"], canvas[width="540"][height="960"]',
		)
		.filter({ visible: true })
		.first();
const capture = async (filename) => {
	const path = resolve(output, filename);
	await canvas().screenshot({ path });
	return { filename: path, sha256: hash(await readFile(path)) };
};
const restorePreview = async (value, expected, filename) => {
	await seek(value);
	const started = performance.now();
	let latest;
	for (let attempt = 0; attempt < 20; attempt += 1) {
		latest = await capture(filename);
		if (latest.sha256 === expected.sha256)
			return {
				...latest,
				elapsedMs: performance.now() - started,
				attempts: attempt + 1,
			};
		await page.waitForTimeout(300);
	}
	assert.equal(
		latest.sha256,
		expected.sha256,
		`Preview at ${value} does not return to its pre-export pixels.`,
	);
};
const exportPopup = async () => {
	await page.getByRole("button", { name: "Export", exact: true }).click();
	await page
		.getByRole("heading", { name: "Export project", exact: true })
		.waitFor();
};
const startExportWhilePlaying = async () => {
	await seek("00:00:00:00");
	await exportPopup();
	const activeBefore = await page.evaluate(async () => {
		const current = document.querySelector(
			'button[title="Click to edit time"]',
		);
		current.parentElement.parentElement.children[1].click();
		const started = performance.now();
		while (
			current.textContent.trim() === "00:00:00:00" &&
			performance.now() - started < 1000
		)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		const activeBefore = current.textContent.trim();
		[...document.querySelectorAll("button")]
			.filter((button) => button.textContent.trim() === "Export")
			.at(-1)
			.click();
		return activeBefore;
	});
	assert.notEqual(
		activeBefore,
		"00:00:00:00",
		"Synthetic UI play click must advance playback before export.",
	);
	assert.ok(
		!activeBefore.startsWith("00:00:03"),
		"Playback must still be active, not naturally ended, when starting export.",
	);
	await page
		.getByRole("heading", { name: "Exporting project", exact: true })
		.waitFor();
	const pausedAt = (await currentTimecode()).trim();
	await page.waitForTimeout(400);
	assert.equal(
		(await currentTimecode()).trim(),
		pausedAt,
		"Starting export must pause active playback before rendering.",
	);
	return {
		activeBefore,
		pausedAt,
		mechanism:
			"Existing play and Export UI handlers clicked within one browser task after observing a nonzero playback frame; synthetic UI stress avoids bridge delay/natural end on a3s clip.",
	};
};
const disturbPlayback = async () => {
	const beforeKeyboard = (await currentTimecode()).trim();
	await page.keyboard.press("Home");
	await page.keyboard.press("l");
	await page.waitForTimeout(100);
	assert.equal(
		(await currentTimecode()).trim(),
		beforeKeyboard,
		"The open export popover suppresses ordinary global seek shortcuts.",
	);
	const ruler = page.getByRole("slider", {
		name: "Timeline ruler",
		exact: true,
	});
	const rulerBounds = await ruler.boundingBox();
	const clipBounds = await page
		.getByRole("region", { name: "Timeline", exact: true })
		.getByRole("button", { name: /phone-rotated\.mp4/ })
		.first()
		.boundingBox();
	const syntheticSeek = async (seconds) => {
		const event = {
			bubbles: true,
			button: 0,
			clientX: clipBounds.x - 1.5 + ((clipBounds.width + 3) / 3) * seconds,
			clientY: rulerBounds.y + rulerBounds.height / 2,
		};
		await ruler.dispatchEvent("mousedown", event);
		await ruler.dispatchEvent("click", event);
	};
	const syntheticPlayClick = () =>
		page.evaluate(() => {
			const current = document.querySelector(
				'button[title="Click to edit time"]',
			);
			current.parentElement.parentElement.children[1].click();
		});
	await syntheticSeek(1);
	await page.waitForFunction(
		() =>
			document
				.querySelector('button[title="Click to edit time"]')
				?.textContent?.trim() === "00:00:01:00",
	);
	await syntheticPlayClick();
	await page.waitForFunction(
		() =>
			document
				.querySelector('button[title="Click to edit time"]')
				?.textContent?.trim() !== "00:00:01:00",
	);
	await syntheticPlayClick();
	const afterPlaying = (await currentTimecode()).trim();
	await syntheticSeek(2);
	const afterSeeking = (await currentTimecode()).trim();
	assert.equal(
		await page
			.getByRole("heading", { name: "Exporting project", exact: true })
			.count(),
		1,
		"Interactions must occur while export remains active.",
	);
	return {
		beforeKeyboard,
		globalSeekShortcutsSuppressed: true,
		afterPlaying,
		afterSeeking,
		stressMechanism:
			"Synthetic DOM MouseEvents on the existing ruler and click() on the existing play/pause UI button. This bypasses outside-pointer popover cancellation, not the application's event handlers. No editor hooks or internal commands; not a normal pointer workflow.",
	};
};

try {
	ownedServer = await startPackagedServer(packagePath);
	base = ownedServer.baseUrl;
	receipt.packageIdentity = ownedServer.identity;
	receipt.ownedServer = { pid: ownedServer.server.pid, baseUrl: base };
	context = await chromium.launchPersistentContext(profile, {
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		acceptDownloads: true,
		viewport: { width: 1600, height: 1000 },
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
			"--autoplay-policy=no-user-gesture-required",
		],
	});
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== base && !["blob:", "data:"].includes(url.protocol)) {
			receipt.externalRequests.push(url.href);
			await route.abort();
		} else await route.continue();
	});
	page = context.pages()[0] || (await context.newPage());
	page.setDefaultTimeout(20000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") receipt.consoleErrors.push(message.text());
	});
	page.on("download", () => (downloadCount += 1));
	await page.goto(base);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	await page
		.getByLabel("New project name")
		.fill("Rotated export preview guard");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const choosing = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await choosing).setFiles(source);
	const card = page.locator('[title="phone-rotated.mp4"]').locator("..");
	await card.waitFor();
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	for (let second = 1; second <= 3; second += 1) {
		await page.keyboard.press("l");
		await page.waitForFunction(
			(second) =>
				document
					.querySelector('button[title="Click to edit time"]')
					?.textContent?.trim() === `00:00:0${second}:00`,
			second,
		);
	}
	await page.keyboard.press("w");
	await page.waitForTimeout(500);
	const backup = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const backupPath = resolve(output, "Rotated-preview-guard.magiccut");
	await (await backup).saveAs(backupPath);
	const archive = JSON.parse(
		strFromU8(
			unzipSync(new Uint8Array(await readFile(backupPath)))["project.json"],
		),
	);
	assert.deepEqual(archive.project.settings.canvasSize, {
		width: 1080,
		height: 1920,
	});
	assert.equal(
		archive.project.scenes[0].tracks.main.elements[0].duration,
		360000,
	);
	receipt.checks.uiImportTrim = {
		status: "passed",
		backupPath,
		durationSeconds: 3,
		canvas: archive.project.settings.canvasSize,
	};
	await page.keyboard.press("Escape");
	await seek("00:00:00:15");
	await page.waitForTimeout(3000);
	const beforeHalf = await capture("preview-before-0-5.png");
	await seek("00:00:02:00");
	await page.waitForTimeout(1500);
	const beforeTwo = await capture("preview-before-2.png");
	assert.notEqual(beforeHalf.sha256, beforeTwo.sha256);
	receipt.previewBaselines = { beforeHalf, beforeTwo };

	const exportStarted = performance.now();
	const videoDownload = page.waitForEvent("download", { timeout: 180000 });
	videoDownload.catch(() => {});
	const pausedAt = await startExportWhilePlaying();
	const disturbance = await disturbPlayback();
	await (
		await videoDownload
	).saveAs(resolve(output, "Rotated-preview-guard.mp4"));
	receipt.exportSeconds = (performance.now() - exportStarted) / 1000;
	receipt.checks.pausedAtExportStart = {
		status: "passed",
		pausedAt,
		disturbance,
	};
	await page
		.getByRole("heading", { name: "Exporting project", exact: true })
		.waitFor({ state: "hidden" });
	await page.keyboard.press("Escape");
	const restoredTwo = await restorePreview(
		"00:00:02:00",
		beforeTwo,
		"preview-after-export-2.png",
	);
	const restoredHalf = await restorePreview(
		"00:00:00:15",
		beforeHalf,
		"preview-after-export-0-5.png",
	);
	receipt.checks.previewAfterExport = {
		status: "passed",
		restoredTwo,
		restoredHalf,
	};

	const downloadsBeforeCancel = downloadCount;
	const cancelPausedAt = await startExportWhilePlaying();
	const cancelDisturbance = await disturbPlayback();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await page
		.getByRole("heading", { name: "Exporting project", exact: true })
		.waitFor({ state: "hidden", timeout: 60000 });
	await page.keyboard.press("Escape");
	await page.waitForTimeout(500);
	assert.equal(
		downloadCount,
		downloadsBeforeCancel,
		"Cancel must not produce a final MP4 download.",
	);
	const restoredCancel = await restorePreview(
		"00:00:00:15",
		beforeHalf,
		"preview-after-cancel-0-5.png",
	);
	receipt.checks.previewAfterCancel = {
		status: "passed",
		cancelPausedAt,
		cancelDisturbance,
		restoredCancel,
		noFinalDownload: true,
	};

	const videoPath = resolve(output, "Rotated-preview-guard.mp4");
	const probe = JSON.parse(
		(
			await execute("ffprobe", [
				"-v",
				"error",
				"-show_entries",
				"stream=codec_name,width,height,r_frame_rate,duration,nb_frames:format=duration",
				"-of",
				"json",
				videoPath,
			])
		).stdout,
	);
	const video = probe.streams.find((stream) => stream.codec_name === "h264");
	assert.equal(video.width, 1080);
	assert.equal(video.height, 1920);
	assert.equal(video.nb_frames, "90");
	assert.equal(Number(video.duration), 3);
	await execute("ffmpeg", [
		"-v",
		"error",
		"-threads",
		"1",
		"-i",
		videoPath,
		"-f",
		"null",
		"-",
	]);
	const decoded = resolve(output, "export-frame-1-5.png");
	const reference = resolve(output, "source-reference-1-5.png");
	await execute("ffmpeg", [
		"-v",
		"error",
		"-y",
		"-threads",
		"1",
		"-ss",
		"1.5",
		"-i",
		videoPath,
		"-frames:v",
		"1",
		decoded,
	]);
	await execute("ffmpeg", [
		"-v",
		"error",
		"-y",
		"-threads",
		"1",
		"-ss",
		"1.5",
		"-i",
		source,
		"-vf",
		"scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black",
		"-frames:v",
		"1",
		reference,
	]);
	const comparison = await execute("ffmpeg", [
		"-hide_banner",
		"-threads",
		"1",
		"-i",
		decoded,
		"-i",
		reference,
		"-lavfi",
		"ssim",
		"-f",
		"null",
		"-",
	]);
	const ssim = Number(comparison.stderr.match(/All:([\d.]+)/)?.[1]);
	assert.ok(
		ssim > 0.995,
		`Export/source1.5s frame SSIM is ${ssim}, expected above0.995.`,
	);
	const frames = await execute("ffmpeg", [
		"-v",
		"error",
		"-threads",
		"1",
		"-i",
		videoPath,
		"-vf",
		"select='eq(n,0)+eq(n,45)'",
		"-fps_mode",
		"vfr",
		"-f",
		"framemd5",
		"-",
	]);
	const frameHashes = frames.stdout
		.split("\n")
		.filter((line) => line.startsWith("0,"))
		.map((line) => line.split(",").at(-1).trim());
	assert.equal(frameHashes.length, 2);
	assert.notEqual(frameHashes[0], frameHashes[1]);
	receipt.checks.independentMp4 = {
		status: "passed",
		probe,
		videoPath,
		bytes: (await readFile(videoPath)).length,
		sha256: hash(await readFile(videoPath)),
		decoded,
		reference,
		ssim,
		frameHashes,
		fullDecode: true,
	};
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.error = error.stack;
	process.exitCode = 1;
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
} finally {
	await context?.close();
	await ownedServer?.stop();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	receipt.serverOutput = ownedServer?.logs() ?? "";
	await writeFile(
		resolve(output, "export-preview-guard.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
