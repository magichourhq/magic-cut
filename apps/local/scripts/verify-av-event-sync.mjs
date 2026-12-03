import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { analyzeAvEvents } from "./av-sync-analysis.mjs";
import { startPackagedServer } from "./packaged-server.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const packagePath = resolve(
	process.argv[2] || resolve(repository, "releases/magic-cut-linux-arm64"),
);
const source = resolve(repository, "examples/owned-sources/av-sync-events.mp4");
const output = resolve(repository, "examples/verification/av-event-sync");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-av-event-sync-"));
let base;
const receipt = {
	startedAt: new Date().toISOString(),
	packagePath,
	source,
	kind: "Immutable production package, real UI import/add/export, no editor hooks or source imports. Original synthetic one-frame flashes and locally generated30ms1kHz sine clicks. Independent FFmpeg full decode, luminance-frame detection and1ms audio-RMS onset detection. Not speech-quality, human, real-phone, Apple Silicon or CapCut parity.",
	externalRequests: [],
	pageErrors: [],
	consoleErrors: [],
};
await mkdir(output, { recursive: true });
let ownedServer;
let context;
let page;

try {
	receipt.sourceIndependentAnalysis = await analyzeAvEvents(source);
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
	await page.goto(base);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	await page.getByLabel("New project name").fill("A-V event alignment");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	receipt.freshPreviewQuality = await page
		.getByLabel("Preview quality", { exact: true })
		.inputValue();
	const choosing = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await choosing).setFiles(source);
	const card = page.locator('[title="av-sync-events.mp4"]').locator("..");
	await card.waitFor();
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page
		.getByRole("region", { name: "Timeline", exact: true })
		.getByRole("button", { name: /av-sync-events\.mp4/ })
		.first()
		.waitFor();
	const backup = page.waitForEvent("download");
	backup.catch(() => {});
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const backupPath = resolve(output, "A-V-event-alignment.magiccut");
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
	assert.deepEqual(archive.project.settings.fps, {
		numerator: 30,
		denominator: 1,
	});
	assert.equal(
		archive.project.scenes[0].tracks.main.elements[0].duration,
		360000,
	);
	assert.equal(archive.media[0].hasAudio, true);
	receipt.uiProject = {
		backupPath,
		dimensions: archive.project.settings.canvasSize,
		fps: archive.project.settings.fps,
		durationTicks: archive.project.scenes[0].tracks.main.elements[0].duration,
		mediaHasAudio: archive.media[0].hasAudio,
	};
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Export", exact: true }).click();
	await page
		.getByRole("heading", { name: "Export project", exact: true })
		.waitFor();
	await page.getByRole("button", { name: "Format", exact: true }).click();
	assert.equal(
		await page
			.getByRole("radio", {
				name: "MP4 (H.264) - Better compatibility",
				exact: true,
			})
			.isChecked(),
		true,
	);
	await page.getByRole("button", { name: "Audio", exact: true }).click();
	assert.equal(
		await page
			.getByRole("checkbox", { name: "Include audio in export", exact: true })
			.isChecked(),
		true,
	);
	await page.screenshot({ path: resolve(output, "ui-export-with-audio.png") });
	const started = performance.now();
	const pending = page.waitForEvent("download", { timeout: 180000 });
	pending.catch(() => {});
	await page
		.getByRole("button", { name: "Export", exact: true })
		.last()
		.click();
	const videoPath = resolve(output, "A-V-event-alignment.mp4");
	await (await pending).saveAs(videoPath);
	receipt.exportSeconds = (performance.now() - started) / 1000;
	receipt.exportIndependentAnalysis = await analyzeAvEvents(videoPath);
	const actual = receipt.exportIndependentAnalysis;
	const original = receipt.sourceIndependentAnalysis;
	const video = actual.probe.streams.find(
		(stream) => stream.codec_type === "video",
	);
	const audio = actual.probe.streams.find(
		(stream) => stream.codec_type === "audio",
	);
	assert.equal(video.codec_name, "h264");
	assert.equal(audio.codec_name, "aac");
	assert.equal(video.width, 1080);
	assert.equal(video.height, 1920);
	assert.equal(video.r_frame_rate, "30/1");
	assert.equal(actual.decodedVideoFrames, 90);
	assert.equal(actual.whiteFrames.length, 3);
	assert.equal(actual.audioOnsets.length, 3);
	assert.ok(Math.abs(Number(actual.probe.format.duration) - 3) <= 1 / 30);
	const frameDuration = 1 / 30;
	receipt.alignment = actual.whiteFrames.map((frame, index) => ({
		event: index + 1,
		sourceFlashFrame: original.whiteFrames[index].index,
		exportedFlashFrame: frame.index,
		sourceAudioMinusVideoSeconds: original.audioMinusVideoSeconds[index],
		exportedAudioMinusVideoSeconds: actual.audioMinusVideoSeconds[index],
		addedOffsetSeconds:
			actual.audioMinusVideoSeconds[index] -
			original.audioMinusVideoSeconds[index],
	}));
	for (const event of receipt.alignment) {
		assert.ok(Math.abs(event.exportedFlashFrame - event.sourceFlashFrame) <= 1);
		assert.ok(Math.abs(event.sourceAudioMinusVideoSeconds) <= frameDuration);
		assert.ok(Math.abs(event.exportedAudioMinusVideoSeconds) <= frameDuration);
		assert.ok(Math.abs(event.addedOffsetSeconds) <= frameDuration);
	}
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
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
		resolve(output, "av-event-sync.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
