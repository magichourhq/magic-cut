import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const repository = resolve(appRoot, "../..");
const output = resolve(repository, "examples/verification");
const baseUrl = process.env.MAGIC_CUT_TEST_URL ?? "http://127.0.0.1:4173";
const receipt = {
	startedAt: new Date().toISOString(),
	sourceUrl: baseUrl,
	checks: {},
	audioOnly: process.argv.includes("--audio-only"),
	outsideRequests: [],
	pageErrors: [],
};
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
	executablePath: "/snap/chromium/current/usr/lib/chromium-browser/chrome",
	headless: true,
	args: [
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--use-angle=swiftshader",
		"--enable-unsafe-swiftshader",
	],
});
let context;
let page;

async function makeProject(asset) {
	await context?.close();
	context = await browser.newContext({
		viewport: { width: 1440, height: 1000 },
		acceptDownloads: true,
	});
	context.on("request", (request) => {
		const url = new URL(request.url());
		if (
			url.origin !== new URL(baseUrl).origin &&
			!["data:", "blob:"].includes(url.protocol)
		)
			receipt.outsideRequests.push(url.href);
	});
	page = await context.newPage();
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	if (asset) {
		await page
			.locator('[aria-label="Media and editing tools"] input[type=file]')
			.setInputFiles(asset);
		const name =
			typeof asset === "string" ? asset.split("/").at(-1) : asset.name;
		const card = page.locator(`[title="${name}"]`).locator("..");
		await card.hover();
		await card
			.getByRole("button", { name: "Add to timeline", exact: true })
			.click();
	}
	await page.getByRole("tab", { name: "Captions", exact: true }).click();
	const panel = page.locator('div[aria-label="Captions"]');
	await panel
		.getByLabel("Manual caption", { exact: true })
		.fill("Keep this manual caption.");
	await panel.getByRole("button", { name: "Add caption", exact: true }).click();
	return panel;
}

async function runUntilIdle(panel) {
	await panel
		.getByRole("button", { name: "Generate English captions", exact: true })
		.click();
	await page.waitForTimeout(100);
	await page.waitForFunction(
		() => {
			const panel = document.querySelector('div[aria-label="Captions"]');
			if (!panel) return false;
			const button = [...panel.querySelectorAll("button")].find(
				(candidate) => candidate.textContent === "Generate English captions",
			);
			return (
				button &&
				!button.disabled &&
				(panel.querySelector('[role="alert"]')?.textContent ||
					panel
						.querySelector('[role="status"]')
						?.textContent?.startsWith("Added "))
			);
		},
		undefined,
		{ timeout: 120000 },
	);
	assert.ok(
		(
			await panel
				.locator("details textarea")
				.evaluateAll((fields) => fields.map((field) => field.value))
		).some((text) => text.replace(/\s+/g, " ") === "Keep this manual caption."),
	);
	return {
		error: (await panel.getByRole("alert").count())
			? await panel.getByRole("alert").textContent()
			: null,
		status: (await panel.getByRole("status").count())
			? await panel.getByRole("status").textContent()
			: null,
		text: (
			await panel
				.locator("details textarea")
				.evaluateAll((fields) => fields.map((field) => field.value))
		).filter(
			(text) => text.replace(/\s+/g, " ") !== "Keep this manual caption.",
		),
	};
}

try {
	if (!receipt.audioOnly) {
		let panel = await makeProject(
			resolve(repository, "examples/owned-sources/voiceover.wav"),
		);
		const cases = [
			{
				name: "missingPackKeepsManualCue",
				route: "**/models/whisper-tiny.en/manifest.json",
				body: "{}",
				status: 404,
				message: /pack is missing/,
			},
			{
				name: "forgedManifestKeepsManualCue",
				route: "**/models/whisper-tiny.en/manifest.json",
				body: (
					await readFile(
						resolve(appRoot, "public/models/whisper-tiny.en/manifest.json"),
						"utf8",
					)
				).replace("Whisper Tiny English", "Whisper Tiny EnglisX"),
				status: 200,
				message: /pack is damaged: manifest.json/,
			},
			{
				name: "damagedConfigKeepsManualCue",
				route: "**/models/whisper-tiny.en/config.json",
				body: (
					await readFile(
						resolve(appRoot, "public/models/whisper-tiny.en/config.json"),
						"utf8",
					)
				).replace('"whisper"', '"whispeX"'),
				status: 200,
				message: /pack is damaged: config.json/,
			},
		];
		for (const entry of cases) {
			await context.route(entry.route, (route) =>
				route.fulfill({
					status: entry.status,
					contentType: "application/json",
					body: entry.body,
				}),
			);
			const result = await runUntilIdle(panel);
			assert.match(result.error ?? "", entry.message);
			assert.equal(result.text.length, 0);
			receipt.checks[entry.name] = { status: "passed", result };
			await context.unroute(entry.route);
		}
		let verificationRequested;
		const requested = new Promise((resolveRequest) => {
			verificationRequested = resolveRequest;
		});
		let resumeRequest;
		const resume = new Promise((resolveResume) => {
			resumeRequest = resolveResume;
		});
		const delayedFile = "**/models/whisper-tiny.en/config.json";
		await context.route(delayedFile, async (route) => {
			verificationRequested();
			await resume;
			await route.continue().catch(() => {});
		});
		await panel
			.getByRole("button", { name: "Generate English captions", exact: true })
			.click();
		await requested;
		await panel.getByRole("button", { name: "Cancel", exact: true }).click();
		resumeRequest();
		await context.unroute(delayedFile);
		assert.equal(await panel.locator("details").count(), 1);
		receipt.checks.cancelDuringVerificationKeepsManualCue = {
			status: "passed",
		};
		const retried = await runUntilIdle(panel);
		assert.equal(retried.error, null);
		assert.ok(retried.text.length > 5);
		receipt.checks.retryAfterCorruptionAndCancellation = {
			status: "passed",
			generatedCues: retried.text.length,
		};
	}
	const sampleRate = 16000;
	const sampleCount = sampleRate * 5;
	const silence = Buffer.alloc(44 + sampleCount * 2);
	silence.write("RIFF", 0);
	silence.writeUInt32LE(silence.length - 8, 4);
	silence.write("WAVEfmt ", 8);
	silence.writeUInt32LE(16, 16);
	silence.writeUInt16LE(1, 20);
	silence.writeUInt16LE(1, 22);
	silence.writeUInt32LE(sampleRate, 24);
	silence.writeUInt32LE(sampleRate * 2, 28);
	silence.writeUInt16LE(2, 32);
	silence.writeUInt16LE(16, 34);
	silence.write("data", 36);
	silence.writeUInt32LE(sampleCount * 2, 40);
	let panel = await makeProject({
		name: "owned-silence.wav",
		mimeType: "audio/wav",
		buffer: silence,
	});
	const silentResult = await runUntilIdle(panel);
	receipt.checks.silentInput = {
		status: silentResult.text.length === 0 ? "passed" : "failed",
		result: silentResult,
		scope:
			"Five seconds of digitally silent16kHz mono PCM, manual caption remains.",
	};
	panel = await makeProject(
		resolve(repository, "examples/owned-sources/music.wav"),
	);
	const musicResult = await runUntilIdle(panel);
	receipt.checks.musicWithoutSpeech = {
		status: "observed",
		result: musicResult,
		scope:
			"Original procedural instrumental tones with no spoken words. Whisper may produce a truthful closed-caption annotation such as [MUSIC PLAYING]. This does not establish speech detection or CapCut model parity.",
	};
	assert.deepEqual(receipt.outsideRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.failure = error.stack ?? String(error);
	if (page && !page.isClosed())
		receipt.failureBody = (await page.locator("body").innerText()).slice(
			0,
			10000,
		);
	process.exitCode = 1;
} finally {
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(
			output,
			receipt.audioOnly
				? "caption-no-speech-baseline.json"
				: "caption-negative-cases.json",
		),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	await context?.close();
	await browser.close();
	console.log(JSON.stringify(receipt, null, 2));
}
