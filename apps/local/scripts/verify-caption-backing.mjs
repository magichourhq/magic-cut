import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { unzipSync, strFromU8 } from "fflate";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const output = resolve(repository, "examples/verification/caption-backing");
const origin = process.env.MAGIC_CUT_TEST_URL ?? "http://127.0.0.1:4173";
const receipt = {
	startedAt: new Date().toISOString(),
	description:
		"Real caption UI over the bright owned coffee clip. ZIP readback assertions; no editor test hooks or production media.",
	checks: {},
	outsideRequests: [],
	pageErrors: [],
};
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
	executablePath:
		process.env.MAGIC_CUT_CHROMIUM ??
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
	acceptDownloads: true,
});
context.on("request", (request) => {
	const url = new URL(request.url());
	if (
		url.origin !== new URL(origin).origin &&
		!["blob:", "data:"].includes(url.protocol)
	)
		receipt.outsideRequests.push(url.href);
});
const page = await context.newPage();
page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
const save = async (filename) => {
	const pending = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const path = resolve(output, filename);
	await (await pending).saveAs(path);
	return JSON.parse(
		strFromU8(unzipSync(new Uint8Array(await readFile(path)))["project.json"]),
	);
};
const textTracks = (archive) =>
	archive.project.scenes[0].tracks.overlay.filter(
		(track) => track.type === "text",
	);
try {
	await page.goto(origin);
	await page
		.getByLabel("New project name", { exact: true })
		.fill("Legible captions on bright footage");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (
		await chooser
	).setFiles(resolve(repository, "examples/owned-sources/clip-3.mp4"));
	const card = page.locator('[title="clip-3.mp4"]').locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page.getByRole("tab", { name: "Captions", exact: true }).click();
	const panel = page.locator('div[aria-label="Captions"]');
	for (const text of [
		"Keep the words that matter.",
		"Readable on bright footage.",
	]) {
		await panel
			.locator("form")
			.first()
			.getByLabel("Start (seconds)", { exact: true })
			.fill(text.startsWith("Readable") ? "2" : "0");
		await panel
			.locator("form")
			.first()
			.getByLabel("Duration (seconds)", { exact: true })
			.fill("2");
		await panel.getByLabel("Manual caption", { exact: true }).fill(text);
		await panel
			.getByRole("button", { name: "Add caption", exact: true })
			.click();
	}
	const original = await save("manual-dark-backing.magiccut");
	assert.ok(
		textTracks(original)
			.flatMap((track) => track.elements)
			.every(
				(cue) =>
					cue.params["background.enabled"] &&
					cue.params["background.color"] === "rgba(17, 17, 17, 0.85)",
			),
	);
	let cue = panel.locator("details").first();
	await cue.locator("summary").click();
	await cue
		.getByRole("button", { name: "Show in preview", exact: true })
		.click();
	await page.waitForTimeout(250);
	await page.screenshot({
		path: resolve(output, "bright-footage-dark-backing.png"),
	});
	await panel.getByLabel("Dark caption backing", { exact: true }).uncheck();
	const disabled = await save("backing-disabled.magiccut");
	assert.ok(
		textTracks(disabled)
			.flatMap((track) => track.elements)
			.every((element) => element.params["background.enabled"] === false),
	);
	await page.screenshot({
		path: resolve(output, "bright-footage-without-backing.png"),
	});
	await page.keyboard.press("Control+z");
	const undone = await save("backing-undone.magiccut");
	assert.deepEqual(
		undone.project.scenes[0].tracks,
		original.project.scenes[0].tracks,
	);
	receipt.checks.manualDefaultsAndTrackUndo = {
		status: "passed",
		cueCount: 2,
		description:
			"One toggle changes both cues; one undo restores both complete parameter sets.",
	};
	await panel.getByLabel("Caption track", { exact: true }).selectOption("new");
	await panel
		.getByLabel("Import subtitle file", { exact: true })
		.setInputFiles({
			name: "owned.srt",
			mimeType: "application/x-subrip",
			buffer: Buffer.from(
				"1\n00:00:00,000 --> 00:00:02,000\nSRT has a legible default.\n",
			),
		});
	const importedSrt = await save("imported-srt-backing.magiccut");
	const srt = textTracks(importedSrt)
		.flatMap((track) => track.elements)
		.find((element) => element.params.content.includes("SRT has"));
	assert.equal(srt.params["background.enabled"], true);
	receipt.checks.srtDefault = { status: "passed" };
	await panel.getByLabel("Caption track", { exact: true }).selectOption("new");
	const ass =
		"[Script Info]\nPlayResX:1080\nPlayResY:1920\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, BackColour, BorderStyle, Alignment\nStyle: Clear,Arial,90,&H00FFFFFF,&HFF000000,3,2\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:00.00,0:00:02.00,Clear,Explicit ASS transparent backing\n";
	await panel
		.getByLabel("Import subtitle file", { exact: true })
		.setInputFiles({
			name: "owned.ass",
			mimeType: "text/plain",
			buffer: Buffer.from(ass),
		});
	const importedAss = await save("imported-ass-explicit-backing.magiccut");
	const assCue = textTracks(importedAss)
		.flatMap((track) => track.elements)
		.find((element) => element.params.content.includes("Explicit ASS"));
	assert.equal(assCue.params["background.enabled"], false);
	assert.equal(assCue.params["background.color"], "transparent");
	receipt.checks.explicitAssBackgroundPreserved = { status: "passed" };
	assert.deepEqual(receipt.outsideRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.failure = error.stack ?? String(error);
	await page
		.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
	process.exitCode = 1;
} finally {
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "receipt.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	await context.close();
	await browser.close();
	console.log(JSON.stringify(receipt, null, 2));
}
