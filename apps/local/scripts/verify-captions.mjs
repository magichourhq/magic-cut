import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const repository = resolve(appRoot, "../..");
const destination = resolve(repository, "examples/verification");
await mkdir(destination, { recursive: true });
const baseUrl = process.env.MAGIC_CUT_TEST_URL ?? "http://127.0.0.1:4173";
const origin = new URL(baseUrl).origin;
const receipt = {
	startedAt: new Date().toISOString(),
	platform: process.platform,
	architecture: process.arch,
	renderer:
		"Upstream WebGL compatibility path in headless Chromium using ANGLE SwiftShader. Hardware acceleration and macOS remain untested.",
	networkPolicy:
		"Browser context denies every HTTP(S) request outside the local app origin.",
	outsideRequests: [],
	modelRequests: [],
	pageErrors: [],
	checks: {},
};
const browser = await chromium.launch({
	executablePath:
		process.env.MAGIC_CUT_CHROMIUM ??
		"/snap/chromium/current/usr/lib/chromium-browser/chrome",
	headless: true,
	args: [
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--disable-features=WebGPU",
		"--use-angle=swiftshader",
		"--enable-unsafe-swiftshader",
	],
});
let page;
try {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 1000 },
		acceptDownloads: true,
	});
	await context.addInitScript(() =>
		Object.defineProperty(navigator, "gpu", {
			value: undefined,
			configurable: true,
		}),
	);
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin && !["blob:", "data:"].includes(url.protocol)) {
			receipt.outsideRequests.push(url.href);
			await route.abort();
		} else {
			if (
				url.pathname.startsWith("/models/") ||
				url.pathname.startsWith("/ort/")
			)
				receipt.modelRequests.push(url.pathname);
			await route.continue();
		}
	});
	page = await context.newPage();
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page.getByRole("tab", { name: "Captions", exact: true }).waitFor();
	await page
		.getByRole("textbox", { name: "Project name", exact: true })
		.fill("Offline caption verification");
	await page
		.locator("input[type=file]")
		.last()
		.setInputFiles(resolve(repository, "examples/owned-sources/voiceover.wav"));
	const card = page.locator('[title="voiceover.wav"]').locator("..");
	await card.hover();
	await card.getByRole("button").click();
	await page.getByRole("tab", { name: "Captions", exact: true }).click();
	const panel = page.locator('div[aria-label="Captions"]');
	await panel
		.getByLabel("Manual caption", { exact: true })
		.fill("Manual captions work without a model.");
	await panel.getByRole("button", { name: "Add caption", exact: true }).click();
	assert.equal(await panel.locator("details").count(), 1);
	receipt.checks.manualCaption = "passed";
	const manualDownload = page.waitForEvent("download");
	await panel.getByRole("button", { name: "Export SRT", exact: true }).click();
	const manualSrtDownload = await manualDownload;
	const manualSrtPath = resolve(destination, "manual-captions.srt");
	await manualSrtDownload.saveAs(manualSrtPath);
	const manualSrt = await readFile(manualSrtPath, "utf8");
	assert.ok(manualSrt.includes("00:00:00,000 --> 00:00:03,000"));
	assert.ok(
		manualSrt
			.replace(/\s+/g, " ")
			.includes("Manual captions work without a model."),
	);
	receipt.checks.manualSrt = "passed";

	const missingManifestRoute = "**/models/whisper-tiny.en/manifest.json";
	await context.route(missingManifestRoute, (route) =>
		route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
	);
	await panel
		.getByRole("button", { name: "Generate English captions", exact: true })
		.click();
	await panel
		.getByRole("alert")
		.filter({ hasText: "Offline English caption pack is missing" })
		.waitFor({ timeout: 30000 });
	assert.equal(await panel.locator("details").count(), 1);
	receipt.checks.missingModelPreservesManualCaption = "passed";
	await context.unroute(missingManifestRoute);
	await page.keyboard.press("Control+z");
	await page.waitForFunction(
		() =>
			document.querySelectorAll('div[aria-label="Captions"] details').length ===
			0,
	);
	await panel.getByLabel("Caption track", { exact: true }).selectOption("new");
	const transcriptionStarted = performance.now();
	await panel
		.getByRole("button", { name: "Generate English captions", exact: true })
		.click();
	console.log(
		"Generating captions with local Tiny English WASM, one inference thread.",
	);
	await panel
		.getByRole("status")
		.filter({ hasText: /^Added \d+ editable captions/ })
		.waitFor({ timeout: 240000 });
	receipt.transcriptionElapsedSeconds = Number(
		((performance.now() - transcriptionStarted) / 1000).toFixed(3),
	);
	const rows = panel.locator("details");
	const cues = await rows.evaluateAll((elements) =>
		elements.map((element) => ({
			text: element.querySelector('textarea[name="text"]').value,
			start: Number(element.querySelector('input[name="start"]').value),
			end: Number(element.querySelector('input[name="end"]').value),
		})),
	);
	assert.ok(cues.length > 0);
	receipt.generatedCues = cues;
	assert.ok(
		cues.every(
			(cue) => cue.start >= 0 && cue.end > cue.start && cue.end <= 30.1,
		),
	);
	receipt.checks.localTranscription = "passed";
	receipt.checks.captionTimingBounds = "passed";
	const firstRow = rows.first();
	const originalText = cues[0].text;
	await firstRow.locator("summary").click();
	await firstRow
		.getByLabel("Text", { exact: true })
		.fill("Every good story starts with a moment.");
	await firstRow.getByLabel("Start (seconds)", { exact: true }).fill("0.4");
	await firstRow.getByLabel("End (seconds)", { exact: true }).fill("2.9");
	await firstRow.getByLabel("Size", { exact: true }).fill("6.5");
	await firstRow.getByLabel("Color", { exact: true }).fill("#ffe170");
	await firstRow.getByRole("button", { name: "Apply", exact: true }).click();
	await panel
		.getByRole("status")
		.filter({ hasText: "Caption updated" })
		.waitFor();
	assert.equal(
		await rows.first().getByLabel("Text", { exact: true }).inputValue(),
		"Every good story starts with a moment.",
	);
	assert.equal(
		await rows
			.first()
			.getByLabel("Start (seconds)", { exact: true })
			.inputValue(),
		"0.40",
	);
	assert.equal(
		await rows
			.first()
			.getByLabel("End (seconds)", { exact: true })
			.inputValue(),
		"2.90",
	);
	assert.equal(
		await rows.first().getByLabel("Color", { exact: true }).inputValue(),
		"#ffe170",
	);
	receipt.checks.captionTextTimingStyleEdit = "passed";
	await page.keyboard.press("Control+z");
	await page.waitForFunction(
		(expected) =>
			document.querySelector('div[aria-label="Captions"] details textarea')
				?.value === expected,
		originalText,
	);
	receipt.checks.captionEditUndo = "passed";
	const cueCountBeforeCancel = await rows.count();
	await panel
		.getByRole("button", { name: "Generate English captions", exact: true })
		.click();
	await panel
		.getByRole("status")
		.filter({ hasText: "Transcribing locally. You can cancel" })
		.waitFor({ timeout: 30000 });
	await panel.getByRole("button", { name: "Cancel", exact: true }).click();
	await panel
		.getByRole("status")
		.filter({ hasText: "Transcription canceled" })
		.waitFor();
	await page.waitForTimeout(300);
	assert.equal(await rows.count(), cueCountBeforeCancel);
	receipt.checks.cancelTranscriptionPreservesEdit = "passed";
	await rows.first().locator("summary").click();
	await rows
		.first()
		.getByRole("button", { name: "Show in preview", exact: true })
		.click();
	await page.waitForTimeout(300);
	await page.screenshot({
		path: resolve(destination, "offline-captions.png"),
		fullPage: true,
	});
	const downloadPromise = page.waitForEvent("download");
	await panel.getByRole("button", { name: "Export SRT", exact: true }).click();
	const download = await downloadPromise;
	await download.saveAs(resolve(destination, "generated-captions.srt"));
	const generatedSrt = await readFile(
		resolve(destination, "generated-captions.srt"),
		"utf8",
	);
	assert.ok(generatedSrt.includes(originalText));
	assert.equal((generatedSrt.match(/ --> /g) ?? []).length, cues.length);
	receipt.checks.generatedSrtExport = "passed";
	assert.deepEqual(receipt.outsideRequests, []);
	receipt.checks.noOutsideRequests = "passed";
	receipt.checks.noPageErrors =
		receipt.pageErrors.length === 0 ? "passed" : "failed";
	receipt.browserVersion = browser.version();
	receipt.completedAt = new Date().toISOString();
	console.log(
		JSON.stringify({
			checks: receipt.checks,
			elapsedSeconds: receipt.transcriptionElapsedSeconds,
			generatedCues: cues.length,
			outsideRequests: receipt.outsideRequests,
			pageErrors: receipt.pageErrors,
		}),
	);
} catch (error) {
	receipt.failure = error.stack ?? String(error);
	if (page) {
		receipt.failureBody = (await page.locator("body").innerText()).slice(
			0,
			15000,
		);
		await page
			.screenshot({
				path: resolve(destination, "offline-captions-failure.png"),
				fullPage: true,
			})
			.catch(() => {});
	}
	throw error;
} finally {
	await writeFile(
		resolve(destination, "offline-captions-receipt.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	await browser.close();
}
