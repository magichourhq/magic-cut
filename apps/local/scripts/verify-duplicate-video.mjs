import assert from "node:assert/strict";
import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const output = resolve(repository, "examples/verification/duplicate-video");
const source = resolve(repository, "examples/owned-sources/clip-2.mp4");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-duplicate-video-"));
const base = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4173";
const origin = new URL(base).origin;
const receipt = {
	startedAt: new Date().toISOString(),
	source,
	kind: "Actual existing editor import/duplicate/update commands and actual compositor snapshot, compared with independent FFmpeg-owned-source reference. One media asset, simultaneous left source0.5s/right source3.5s. No engine changes or implementation mirrors.",
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
};
await mkdir(output, { recursive: true });
let context;
let page;

try {
	context = await chromium.launchPersistentContext(profile, {
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		acceptDownloads: true,
		viewport: { width: 1440, height: 1000 },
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
		if (url.origin !== origin && !["data:", "blob:"].includes(url.protocol)) {
			receipt.externalRequests.push(url.href);
			await route.abort();
		} else await route.continue();
	});
	page = context.pages()[0] || (await context.newPage());
	page.setDefaultTimeout(20000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error" || message.text().includes("vite"))
			receipt.browserConsole.push(message.text());
	});
	await page.goto(base);
	await page
		.getByLabel("New project name")
		.fill("Overlapping same-source fidelity");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(source);
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 1,
	);
	const card = page.locator('[title="clip-2.mp4"]').locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	receipt.editState = await page.evaluate(() => {
		const editor = window.__magicCut;
		const main = editor.scenes.getActiveScene().tracks.main;
		const element = main.elements[0];
		editor.timeline.updateElements({
			updates: [
				{
					trackId: main.id,
					elementId: element.id,
					patch: {
						duration: 600000,
						trimEnd: 840000,
						params: {
							...element.params,
							"transform.scaleX": 0.5,
							"transform.scaleY": 0.5,
							"transform.positionX": -270,
							"transform.positionY": 0,
						},
					},
				},
			],
		});
		editor.timeline.duplicateElements({
			elements: [{ trackId: main.id, elementId: element.id }],
		});
		const selected = editor.selection.getSelectedElements()[0];
		const duplicate = editor.timeline.getElementsWithTracks({
			elements: [selected],
		})[0].element;
		editor.timeline.updateElements({
			updates: [
				{
					trackId: selected.trackId,
					elementId: duplicate.id,
					patch: {
						trimStart: 360000,
						trimEnd: 480000,
						params: { ...duplicate.params, "transform.positionX": 270 },
					},
				},
			],
		});
		return JSON.parse(
			JSON.stringify({
				assetCount: editor.media.getAssets().length,
				tracks: editor.scenes.getActiveScene().tracks,
				settings: editor.project.getActive().settings,
			}),
		);
	});
	assert.equal(receipt.editState.assetCount, 1);
	const elements = [
		...receipt.editState.tracks.main.elements,
		...receipt.editState.tracks.overlay.flatMap((track) => track.elements),
	];
	assert.equal(elements.length, 2);
	assert.equal(elements[0].mediaId, elements[1].mediaId);
	await page.evaluate(() => window.__magicCut.playback.seek({ time: 60000 }));
	await page.waitForTimeout(1000);
	const pending = page.waitForEvent("download");
	const snapshot = await page.evaluate(() =>
		window.__magicCut.renderer.saveSnapshot(),
	);
	assert.equal(snapshot.success, true, snapshot.error);
	const filename = resolve(output, "same-source-actual-0-5.png");
	await (await pending).saveAs(filename);
	const referenceLeft = resolve(output, "source-left-0-5.png");
	const referenceRight = resolve(output, "source-right-3-5.png");
	const reference = resolve(output, "same-source-reference.png");
	for (const [seconds, path] of [
		[0.5, referenceLeft],
		[3.5, referenceRight],
	]) {
		await execute("ffmpeg", [
			"-v",
			"error",
			"-y",
			"-threads",
			"1",
			"-ss",
			String(seconds),
			"-i",
			source,
			"-vf",
			"scale=540:960:flags=bilinear",
			"-frames:v",
			"1",
			path,
		]);
	}
	await execute("ffmpeg", [
		"-v",
		"error",
		"-y",
		"-threads",
		"1",
		"-i",
		referenceLeft,
		"-i",
		referenceRight,
		"-filter_complex",
		"hstack=inputs=2,pad=1080:1920:0:480:black",
		"-frames:v",
		"1",
		reference,
	]);
	const compare = async (left, right, crop) => {
		const filter = crop
			? `[0:v]crop=${crop}[actual];[actual][1:v]ssim`
			: "ssim";
		const result = await execute("ffmpeg", [
			"-hide_banner",
			"-threads",
			"1",
			"-i",
			left,
			"-i",
			right,
			"-lavfi",
			filter,
			"-f",
			"null",
			"-",
		]);
		return Number(result.stderr.match(/All:([\d.]+)/)?.[1]);
	};
	receipt.frame = {
		actual: filename,
		actualSha256: createHash("sha256")
			.update(await readFile(filename))
			.digest("hex"),
		reference,
		referenceLeft,
		referenceRight,
		fullSsim: await compare(filename, reference),
		leftSsim: await compare(filename, referenceLeft, "540:960:0:480"),
		rightSsim: await compare(filename, referenceRight, "540:960:540:480"),
		leftWrongTimeSsim: await compare(filename, referenceRight, "540:960:0:480"),
		rightWrongTimeSsim: await compare(
			filename,
			referenceLeft,
			"540:960:540:480",
		),
		referenceTimeDifferenceSsim: await compare(referenceLeft, referenceRight),
		referenceInterpolation:
			"FFmpeg bilinear scale matches the compositor's linear source-texture sampling; no SSIM threshold reduction.",
	};
	await page.screenshot({ path: resolve(output, "same-source-editor.png") });
	receipt.resolvedNodes = await page.evaluate(() =>
		window.__magicCut.renderer.getRenderTree()?.children.map((node) => ({
			kind: node.constructor.name,
			mediaId: node.params.mediaId,
			trimStart: node.params.trimStart,
			resolved: Boolean(node.resolved),
			sourceWidth: node.resolved?.sourceWidth,
			sourceHeight: node.resolved?.sourceHeight,
		})),
	);
	assert.ok(
		receipt.frame.leftSsim > 0.995,
		`Left pane/source0.5s SSIM is ${receipt.frame.leftSsim}`,
	);
	assert.ok(
		receipt.frame.rightSsim > 0.995,
		`Right pane/source3.5s SSIM is ${receipt.frame.rightSsim}`,
	);
	assert.ok(receipt.frame.leftSsim - receipt.frame.leftWrongTimeSsim > 0.1);
	assert.ok(receipt.frame.rightSsim - receipt.frame.rightWrongTimeSsim > 0.1);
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
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "duplicate-video.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
