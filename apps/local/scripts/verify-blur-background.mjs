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
const output = resolve(repository, "examples/verification/blur-background");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-blur-background-"));
const base = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4186";
const origin = new URL(base).origin;
const expectBug = process.env.EXPECT_BLUR_CACHE_BUG === "1";
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Actual editor project settings, actual native compositor snapshots, one owned synthetic clip. Compare background-only border excluding the smaller foreground. At3.5s force a real color-background frame, then restore blur to independently invalidate the derived texture cache. No exports.",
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
		if (url.origin !== origin && !["blob:", "data:"].includes(url.protocol)) {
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
		.fill("Blur background mutable source regression");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (
		await chooser
	).setFiles(resolve(repository, "examples/owned-sources/clip-2.mp4"));
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 1,
	);
	const card = page.locator('[title="clip-2.mp4"]').locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page.evaluate(async () => {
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
							"transform.scaleX": 0.4,
							"transform.scaleY": 0.4,
						},
					},
				},
			],
		});
		await editor.project.updateSettings({
			settings: { background: { type: "blur", blurIntensity: 5 } },
		});
	});
	await page.waitForFunction(() =>
		window.__magicCut.renderer
			.getRenderTree()
			?.children.some((node) => node.constructor.name === "BlurBackgroundNode"),
	);
	const snapshot = async (label, time) => {
		await page.evaluate(
			(time) =>
				window.__magicCut.playback.seek({ time: Math.round(time * 120000) }),
			time,
		);
		await page.waitForTimeout(150);
		const pending = page.waitForEvent("download");
		const result = await page.evaluate(() =>
			window.__magicCut.renderer.saveSnapshot(),
		);
		assert.equal(result.success, true, result.error);
		const filename = resolve(
			output,
			`${expectBug ? "before" : "after"}-${label}.png`,
		);
		await (await pending).saveAs(filename);
		return {
			file: filename,
			sha256: createHash("sha256")
				.update(await readFile(filename))
				.digest("hex"),
		};
	};
	const first = await snapshot("background-0-5", 0.5);
	const cached = await snapshot("background-3-5-cached", 3.5);
	await page.evaluate(() =>
		window.__magicCut.project.updateSettings({
			settings: { background: { type: "color", color: "#000000" } },
		}),
	);
	await page.waitForFunction(
		() =>
			!window.__magicCut.renderer
				.getRenderTree()
				?.children.some(
					(node) => node.constructor.name === "BlurBackgroundNode",
				),
	);
	await snapshot("color-control-3-5", 3.5);
	await page.evaluate(() =>
		window.__magicCut.project.updateSettings({
			settings: { background: { type: "blur", blurIntensity: 5 } },
		}),
	);
	await page.waitForFunction(() =>
		window.__magicCut.renderer
			.getRenderTree()
			?.children.some((node) => node.constructor.name === "BlurBackgroundNode"),
	);
	const fresh = await snapshot("background-3-5-fresh-cache", 3.5);
	const similarity = async (left, right) => {
		const result = await execute("ffmpeg", [
			"-hide_banner",
			"-threads",
			"1",
			"-i",
			left.file,
			"-i",
			right.file,
			"-lavfi",
			"[0:v]crop=200:1920:0:0[left];[1:v]crop=200:1920:0:0[right];[left][right]ssim",
			"-f",
			"null",
			"-",
		]);
		return Number(result.stderr.match(/All:([\d.]+)/)?.[1]);
	};
	receipt.frames = { first, cached, fresh };
	receipt.backgroundOnlyCrop = {
		width: 200,
		height: 1920,
		left: 0,
		top: 0,
		excludesForeground:
			"Foreground starts atx324; no text or other overlays in this project.",
	};
	receipt.firstVsCachedSsim = await similarity(first, cached);
	receipt.cachedVsFreshSameTimeSsim = await similarity(cached, fresh);
	receipt.firstVsFreshSsim = await similarity(first, fresh);
	if (expectBug) {
		assert.equal(receipt.firstVsCachedSsim, 1);
		assert.ok(receipt.cachedVsFreshSameTimeSsim < 0.999);
		receipt.status = "reproduced-bug";
	} else {
		assert.ok(receipt.firstVsCachedSsim < 0.999);
		assert.ok(receipt.cachedVsFreshSameTimeSsim > 0.99999);
		receipt.status = "passed";
	}
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	assert.ok(
		!receipt.browserConsole.some((message) =>
			/hot updated|page reload/i.test(message),
		),
	);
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
		resolve(
			output,
			`blur-background-${expectBug ? "before-fix" : "after-fix"}.json`,
		),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
