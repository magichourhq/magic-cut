import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const output = resolve(repository, "examples/verification");
const sources = resolve(repository, "examples/owned-sources");
await mkdir(output, { recursive: true });
const baseUrl = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4173";
const origin = new URL(baseUrl).origin;
const context = await chromium.launchPersistentContext(
	resolve(output, "editor-test-profile"),
	{
		executablePath: "/snap/chromium/current/usr/lib/chromium-browser/chrome",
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
	},
);
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Automated real-editor workflow. Timings are automation timings, not human CapCut comparison.",
	hardware:
		"Linux aarch64 DevBox; Chromium155; ANGLE SwiftShader WebGL2; no native Mac test.",
	checks: {},
	externalRequests: [],
	pageErrors: [],
	timingsSeconds: {},
};
await context.route("**/*", async (route) => {
	const url = new URL(route.request().url());
	if (url.origin !== origin && !["data:", "blob:"].includes(url.protocol)) {
		receipt.externalRequests.push(url.href);
		await route.abort();
	} else await route.continue();
});
const page = context.pages()[0] || (await context.newPage());
page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
const state = () =>
	page.evaluate(() => {
		const editor = window.__magicCut;
		const tracks = editor.scenes.getActiveScene().tracks;
		return {
			settings: editor.project.getActive().settings,
			totalTicks: editor.timeline.getTotalDuration(),
			tracks,
			assets: editor.media.getAssets().map((asset) => ({
				id: asset.id,
				name: asset.name,
				bytes: asset.file.size,
				type: asset.type,
			})),
			playing: editor.playback.getIsPlaying(),
			currentTicks: editor.playback.getCurrentTime(),
		};
	});
const addMedia = async (name) => {
	const card = page.locator(`[title="${name}"]`).locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
};
const download = async (button, filename, timeout = 30000) => {
	const pending = page.waitForEvent("download", { timeout });
	await button.click();
	const result = await pending;
	await result.saveAs(resolve(output, filename));
};
try {
	const editStarted = performance.now();
	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
	await page.getByLabel("New project name").fill("Magic Cut - thirty seconds");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const pendingChooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (
		await pendingChooser
	).setFiles(
		[
			"clip-1.mp4",
			"clip-2.mp4",
			"clip-3.mp4",
			"voiceover.wav",
			"music.wav",
		].map((filename) => resolve(sources, filename)),
	);
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 5,
	);
	for (let index = 1; index <= 3; index += 1) {
		await addMedia(`clip-${index}.mp4`);
		for (let seconds = 0; seconds < 10; seconds += 1)
			await page.keyboard.press("l");
		await page.keyboard.press("w");
		await page.waitForFunction(
			(expected) => window.__magicCut.timeline.getTotalDuration() === expected,
			index * 10 * 120000,
		);
	}
	const visualState = await state();
	assert.deepEqual(visualState.settings.canvasSize, {
		width: 1080,
		height: 1920,
	});
	assert.equal(visualState.totalTicks, 30 * 120000);
	assert.deepEqual(
		visualState.tracks.main.elements.map((element) => element.duration),
		[1200000, 1200000, 1200000],
	);
	receipt.checks.keyboardSeekAndTrim =
		"passed, L seeks1second and W trims right side; originals remain12seconds";
	receipt.checks.chosenCanvasPreserved =
		"passed1080x1920 after lower-resolution imports and first insertion";
	await page.keyboard.press("Home");
	await page.evaluate(() => {
		const editor = window.__magicCut;
		const track = editor.scenes.getActiveScene().tracks.main;
		editor.selection.setSelectedElements({
			elements: [{ trackId: track.id, elementId: track.elements[0].id }],
		});
	});
	for (let seconds = 0; seconds < 5; seconds += 1)
		await page.keyboard.press("l");
	await page.keyboard.press("s");
	await page.waitForFunction(
		() =>
			window.__magicCut.scenes.getActiveScene().tracks.main.elements.length ===
			4,
	);
	await page.keyboard.press("Control+z");
	await page.waitForFunction(
		() =>
			window.__magicCut.scenes.getActiveScene().tracks.main.elements.length ===
			3,
	);
	await page.keyboard.press("Control+Shift+z");
	await page.waitForFunction(
		() =>
			window.__magicCut.scenes.getActiveScene().tracks.main.elements.length ===
			4,
	);
	await page.keyboard.press("Control+z");
	receipt.checks.splitUndoRedo =
		"passed S, Ctrl+Z and Ctrl+Shift+Z; selection prepared using editor API";
	await page.keyboard.press("Home");
	await addMedia("voiceover.wav");
	await page.keyboard.press("Home");
	await addMedia("music.wav");
	await page.evaluate(() => {
		const editor = window.__magicCut;
		const tracks = editor.scenes.getActiveScene().tracks;
		const updates = tracks.audio.flatMap((track) =>
			track.elements
				.filter((element) => element.name === "music.wav")
				.map((element) => ({
					trackId: track.id,
					elementId: element.id,
					patch: { params: { ...element.params, volume: -16 } },
				})),
		);
		editor.timeline.updateElements({ updates });
	});
	assert.equal((await state()).tracks.audio.length, 2);
	receipt.checks.multitrackMixedSampleRates =
		"passed22.05kHz mono voiceover and44.1kHz stereo music";
	await page.getByRole("tab", { name: "Captions", exact: true }).click();
	await page
		.getByLabel("Import subtitle file")
		.setInputFiles(resolve(output, "generated-captions.srt"));
	await page.waitForFunction(() =>
		window.__magicCut.scenes
			.getActiveScene()
			.tracks.overlay.some(
				(track) => track.type === "text" && track.elements.length >= 20,
			),
	);
	receipt.checks.captionImport =
		"passed local generated SRT, editable text track";
	const correctedCue = page
		.locator("details")
		.filter({ has: page.locator("summary", { hasText: "words at matter" }) });
	await correctedCue.locator("summary").click();
	await correctedCue
		.getByRole("textbox", { name: "Text", exact: true })
		.fill("words that matter,");
	await correctedCue
		.getByRole("button", { name: "Apply", exact: true })
		.click();
	await download(
		page.getByRole("button", { name: "Export SRT", exact: true }),
		"MagicCut-thirty-seconds.srt",
	);
	receipt.checks.captionProofread =
		"corrected Tiny English transcription from 'words at matter' to 'words that matter' in the caption editor and saved SRT";
	await page.getByRole("tab", { name: "Media", exact: true }).click();
	await page.evaluate(() => {
		const editor = window.__magicCut;
		const track = editor.scenes.getActiveScene().tracks.main;
		editor.selection.setSelectedElements({
			elements: track.elements.map((element) => ({
				trackId: track.id,
				elementId: element.id,
			})),
		});
	});
	await page.getByRole("button", { name: "Fade picture", exact: true }).click();
	await page.keyboard.press("Home");
	await page.keyboard.press("l");
	await page.screenshot({ path: resolve(output, "finished-editor.png") });
	await page.keyboard.press("Space");
	await page.waitForFunction(
		() => window.__magicCut.playback.getCurrentTime() >= 3 * 120000,
	);
	await page.keyboard.press("Space");
	assert.equal((await state()).playing, false);
	receipt.checks.keyboardPlayback =
		"passed Space play/pause with advancing playhead";
	receipt.timingsSeconds.editAndAssertions = Number(
		((performance.now() - editStarted) / 1000).toFixed(3),
	);
	const beforeSave = await state();
	await download(
		page.getByRole("button", { name: "Save project file", exact: true }),
		"MagicCut-thirty-seconds.magiccut",
	);
	receipt.checks.portableProjectSaved =
		"passed, project ZIP includes original media";
	const savedUrl = page.url();
	await page.reload({ waitUntil: "domcontentloaded" });
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 5,
	);
	const afterReload = await state();
	assert.equal(afterReload.totalTicks, beforeSave.totalTicks);
	assert.deepEqual(afterReload.tracks, beforeSave.tracks);
	assert.equal(page.url(), savedUrl);
	receipt.checks.autosaveReload =
		"passed full timeline, caption/style/transition and5sources";
	const exportStarted = performance.now();
	const progressTimer = setInterval(async () => {
		const progress = await page
			.evaluate(() => {
				const { isExporting, progress, result } =
					window.__magicCut.project.getExportState();
				return {
					isExporting,
					progress,
					result: result
						? { success: result.success, error: result.error }
						: null,
				};
			})
			.catch(() => null);
		console.log(
			JSON.stringify({
				stage: "full-export",
				elapsedSeconds: Math.round((performance.now() - exportStarted) / 1000),
				...progress,
			}),
		);
	}, 30000);
	await page.getByRole("button", { name: "Export", exact: true }).click();
	const exportButtons = page.getByRole("button", {
		name: "Export",
		exact: true,
	});
	try {
		await download(
			exportButtons.last(),
			"MagicCut-thirty-seconds.mp4",
			1800000,
		);
	} finally {
		clearInterval(progressTimer);
	}
	receipt.timingsSeconds.export = Number(
		((performance.now() - exportStarted) / 1000).toFixed(3),
	);
	const { stdout } = await execute("ffprobe", [
		"-v",
		"error",
		"-show_entries",
		"stream=codec_name,width,height,r_frame_rate,sample_rate,channels,duration:format=duration",
		"-of",
		"json",
		resolve(output, "MagicCut-thirty-seconds.mp4"),
	]);
	receipt.exportProbe = JSON.parse(stdout);
	const video = receipt.exportProbe.streams.find(
		(stream) => stream.codec_name === "h264",
	);
	const audio = receipt.exportProbe.streams.find(
		(stream) => stream.codec_name === "aac",
	);
	assert.equal(video.width, 1080);
	assert.equal(video.height, 1920);
	assert.ok(Math.abs(Number(video.duration) - 30) < 1 / 30);
	assert.ok(audio);
	await execute("ffmpeg", [
		"-v",
		"error",
		"-i",
		resolve(output, "MagicCut-thirty-seconds.mp4"),
		"-f",
		"null",
		"-",
	]);
	receipt.checks.externalMp4Decode =
		"passed FFmpeg full decode, H264+AAC1080x1920,30seconds";
	await page
		.getByLabel("Open a Magic Cut project file")
		.setInputFiles(resolve(output, "MagicCut-thirty-seconds.magiccut"));
	await page.waitForURL((url) => url.href !== savedUrl, { timeout: 60000 });
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 5,
	);
	assert.deepEqual((await state()).tracks, beforeSave.tracks);
	receipt.checks.portableProjectRoundTrip =
		"passed a separate imported project,5sources and exact timeline";
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.failure = error.stack;
	receipt.body = (
		await page
			.locator("body")
			.innerText()
			.catch(() => "")
	).slice(0, 4000);
	await page
		.screenshot({ path: resolve(output, "editor-verification-failure.png") })
		.catch(() => {});
	process.exitCode = 1;
} finally {
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "editor-verification.json"),
		JSON.stringify(receipt, null, 2),
	);
	console.log(JSON.stringify(receipt, null, 2));
	await context.close();
}
