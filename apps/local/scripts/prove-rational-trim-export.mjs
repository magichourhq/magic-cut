import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	statfs,
	writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { strFromU8, unzipSync } from "fflate";
import {
	readPackageIdentity,
	startPackagedServer,
} from "./packaged-server.mjs";

const executeFile = promisify(execFile);
const root = resolve(import.meta.dirname, "../../..");
const packagePath = resolve(
	process.argv[2] ||
		resolve(root, "releases/vfr-keyboard-clean-install/magic-cut-linux-arm64"),
);
const output = resolve(
	process.argv[3] ||
		resolve(root, "examples/verification/rational-short-trim-before-fix"),
);
const oneFrame23 = process.argv[4] === "--23fps-one-frame";
const sourceName = oneFrame23 ? "phone-vfr.mp4" : "phone-synthetic-7fps.mp4";
const frames = oneFrame23 ? 1 : 4;
const fps = oneFrame23 ? 23 : 7;
const prefix = oneFrame23 ? "one-frame" : "four-frame";
const sourcePath = resolve(root, "examples/owned-sources", sourceName);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const receipt = {
	startedAt: new Date().toISOString(),
	scope: `Actual frozen production UI creates a new project, imports the owned synthetic video, seeks${frames} frames at adopted${fps}fps and trims with W. No patched project, editor hooks or application state imports. Host browser profile and downloads use RAM-backed /dev/shm; retained host evidence is bounded under20MB. This targeted host proof does not claim a Docker network namespace.`,
	packagePath,
	sourcePath,
	minimumFreeBytes: 101 * 1024 ** 3,
	expectedFrames: frames,
	expectedDurationSeconds: frames / fps,
	actions: [],
	pageErrors: [],
	externalRequests: [],
};
let profile;
let browser;
let owned;
let page;
await mkdir(output, { recursive: true });
const saveReceipt = () =>
	writeFile(
		resolve(output, "receipt.json"),
		JSON.stringify(receipt, null, 2) + "\n",
	);
try {
	const filesystem = await statfs(output);
	receipt.availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
	assert.ok(
		receipt.availableBytes >= receipt.minimumFreeBytes,
		"Explicit101GiB admission floor hold.",
	);
	receipt.sourceSha256Before = digest(await readFile(sourcePath));
	assert.equal(
		receipt.sourceSha256Before,
		oneFrame23
			? "e0444e8c17c75755858027aad22740e380759e25e6a5e4b37d25eb65e55274ba"
			: "39cc67b3aad64aa131ea10cc686d1db8babfb9ba2c144eece72d8b3e2979cf37",
	);
	owned = await startPackagedServer(packagePath);
	receipt.packageIdentity = owned.identity;
	profile = await mkdtemp("/dev/shm/magic-cut-rational-trim-");
	browser = await chromium.launchPersistentContext(profile, {
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		acceptDownloads: true,
		downloadsPath: profile,
		viewport: { width: 1600, height: 1000 },
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
			"--autoplay-policy=no-user-gesture-required",
			"--num-raster-threads=1",
		],
	});
	browser.on("request", (request) => {
		const url = new URL(request.url());
		if (
			url.origin !== owned.baseUrl &&
			!["blob:", "data:"].includes(url.protocol)
		)
			receipt.externalRequests.push(url.href);
	});
	page = browser.pages()[0] || (await browser.newPage());
	page.setDefaultTimeout(20000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(owned.baseUrl);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	await page
		.getByLabel("New project name", { exact: true })
		.fill(`Rational${frames}-frame${fps}fps trim native proof`);
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(sourcePath);
	const card = page.locator(`[title="${sourceName}"]`).locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page
		.getByRole("region", { name: "Timeline", exact: true })
		.getByRole("button")
		.filter({ hasText: sourceName })
		.first()
		.click();
	const key = async (value) => {
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.focus();
		await page.keyboard.press(value);
		receipt.actions.push({
			key: value,
			time: new Date().toISOString(),
			visibleTimecode: await page
				.getByTitle("Click to edit time", { exact: true })
				.textContent(),
		});
	};
	await key("Home");
	for (let frame = 0; frame < frames; frame += 1) await key("ArrowRight");
	await key("w");
	await page.screenshot({ path: resolve(output, "trimmed-preview.png") });
	const pendingProject = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	await (
		await pendingProject
	).saveAs(resolve(output, `${prefix}-project.magiccut`));
	const entries = unzipSync(
		await readFile(resolve(output, `${prefix}-project.magiccut`)),
	);
	const archive = JSON.parse(strFromU8(entries["project.json"]));
	const elements = archive.project.scenes[0].tracks.main.elements;
	assert.equal(elements.length, 1);
	receipt.project = {
		settings: archive.project.settings,
		element: elements[0],
	};
	assert.deepEqual(archive.project.settings.fps, {
		numerator: fps,
		denominator: 1,
	});
	assert.equal(elements[0].duration, Math.round((frames * 120000) / fps));
	assert.equal(archive.media.length, 1);
	receipt.embeddedSourceSha256 = digest(
		entries[`media/${archive.media[0].id}`],
	);
	assert.equal(receipt.embeddedSourceSha256, receipt.sourceSha256Before);
	await saveReceipt();
	const started = performance.now();
	await page.getByRole("button", { name: "Export", exact: true }).click();
	const pendingVideo = page.waitForEvent("download", { timeout: 120000 });
	await page
		.getByRole("button", { name: "Export", exact: true })
		.last()
		.click();
	const video = resolve(output, `${prefix}-export.mp4`);
	await (await pendingVideo).saveAs(video);
	receipt.exportSeconds = (performance.now() - started) / 1000;
	receipt.exportSha256 = digest(await readFile(video));
	const { stdout } = await executeFile("ffprobe", [
		"-v",
		"error",
		"-count_frames",
		"-show_entries",
		"stream=codec_name,width,height,r_frame_rate,duration,nb_frames,nb_read_frames:format=duration",
		"-of",
		"json",
		video,
	]);
	receipt.probe = JSON.parse(stdout);
	await executeFile("ffmpeg", [
		"-v",
		"error",
		"-threads",
		"1",
		"-i",
		video,
		"-f",
		"null",
		"-",
	]);
	receipt.fullDecode = "passed";
	const videoStream = receipt.probe.streams.find(
		(stream) => stream.codec_name === "h264",
	);
	receipt.actualFrames = Number(videoStream.nb_read_frames);
	receipt.status =
		receipt.actualFrames === receipt.expectedFrames
			? "hypothesis-not-reproduced"
			: "confirmed-frame-loss";
	receipt.sourceSha256After = digest(await readFile(sourcePath));
	assert.equal(receipt.sourceSha256After, receipt.sourceSha256Before);
	receipt.packageIdentityAfter = await readPackageIdentity(packagePath);
	assert.deepEqual(receipt.packageIdentityAfter, receipt.packageIdentity);
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.failure = error.stack;
	receipt.status = "proof-failed";
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
	if (page)
		receipt.body = await page
			.locator("body")
			.innerText()
			.catch(() => "unavailable");
	process.exitCode = 1;
} finally {
	await browser?.close();
	await owned?.stop();
	if (profile) await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	await saveReceipt();
	console.log(JSON.stringify(receipt, null, 2));
}
