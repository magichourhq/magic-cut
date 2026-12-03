import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
	arch,
	cpus,
	freemem,
	loadavg,
	platform,
	release,
	tmpdir,
	totalmem,
} from "node:os";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const sources = resolve(repository, "examples/owned-sources");
const output = resolve(repository, "examples/verification/preview-performance");
const profile = await mkdtemp(
	resolve(tmpdir(), "magic-cut-preview-performance-"),
);
const baseUrl = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4173";
const origin = new URL(baseUrl).origin;
const rendererModule = `/@fs${resolve(repository, "apps/web/src/services/renderer/canvas-renderer.ts")}`;
let cpuModel = cpus()[0]?.model;
if (!cpuModel || cpuModel === "unknown") {
	try {
		const cpuDetails = JSON.parse(
			execFileSync("lscpu", ["--json"], { encoding: "utf8", timeout: 5000 }),
		);
		cpuModel =
			cpuDetails.lscpu.find((entry) => entry.field === "Model name:")?.data ||
			cpuModel;
	} catch {}
}
const receipt = {
	startedAt: new Date().toISOString(),
	measurement:
		"Bounded local development-build instrumented preview on a fresh browser profile; Vite/server and OS caches not purged. Not a display-latency, human-time, Apple Silicon, real-phone or CapCut benchmark.",
	instrumentation:
		"Test-only wrapper around the existing CanvasRenderer.render promise records source-time, promise completion and following54x96 readback hash from the actual mounted compositor canvas. Promise duration excludes following readback/GPU synchronization. Seek-to-pixels includes scheduling, decode, render and readback; polling observation delay recorded separately. Neither is physical screen latency. No engine or application source changes.",
	hardware: {
		platform: platform(),
		architecture: arch(),
		kernel: release(),
		cpu: cpuModel,
		logicalCpus: cpus().length,
		totalMemoryBytes: totalmem(),
		freeMemoryBytesAtStart: freemem(),
		loadAverageAtStart: loadavg(),
	},
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
};
await mkdir(output, { recursive: true });
let context;
let page;

const distribution = (values) => {
	const ordered = [...values].sort((left, right) => left - right);
	const percentile = (quantile) =>
		ordered[
			Math.min(ordered.length - 1, Math.ceil(ordered.length * quantile) - 1)
		];
	return {
		count: ordered.length,
		mean: values.reduce((total, value) => total + value, 0) / values.length,
		min: ordered[0],
		p50: percentile(0.5),
		p95: percentile(0.95),
		max: ordered.at(-1),
	};
};

try {
	context = await chromium.launchPersistentContext(profile, {
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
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
			receipt.browserConsole.push({
				time: new Date().toISOString(),
				type: message.type(),
				text: message.text(),
			});
	});
	const navigationStarted = performance.now();
	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
	await page
		.getByLabel("New project name")
		.fill("Instrumented preview acceptance");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	await page.getByLabel("Preview quality", { exact: true }).selectOption("1");
	receipt.coldNavigationToEditorReadyMs = performance.now() - navigationStarted;
	await page.evaluate(async (rendererModule) => {
		const { CanvasRenderer } = await import(rendererModule);
		const original = CanvasRenderer.prototype.render;
		const probe = new OffscreenCanvas(54, 96);
		const probeContext = probe.getContext("2d", { willReadFrequently: true });
		const metrics = {
			records: [],
			phase: "initial",
			readbacks: [],
			installedAt: performance.now(),
		};
		window.__previewMetrics = metrics;
		metrics.sample = () => {
			const started = performance.now();
			const canvas = [...document.querySelectorAll("canvas")].find(
				(candidate) =>
					candidate.width === 1080 &&
					candidate.height === 1920 &&
					candidate.isConnected,
			);
			if (!canvas) return null;
			probeContext.drawImage(canvas, 0, 0, 54, 96);
			const pixels = probeContext.getImageData(0, 0, 54, 96).data;
			let hash = 2166136261;
			let nonBlackPixels = 0;
			for (let offset = 0; offset < pixels.length; offset += 4) {
				hash = Math.imul(hash ^ pixels[offset], 16777619);
				hash = Math.imul(hash ^ pixels[offset + 1], 16777619);
				hash = Math.imul(hash ^ pixels[offset + 2], 16777619);
				if (pixels[offset] + pixels[offset + 1] + pixels[offset + 2] > 20)
					nonBlackPixels += 1;
			}
			const result = {
				hash: (hash >>> 0).toString(16),
				nonBlackPixels,
				readbackMs: performance.now() - started,
			};
			return result;
		};
		CanvasRenderer.prototype.render = async function (params) {
			const startedAt = performance.now();
			const phase = metrics.phase;
			await original.call(this, params);
			const completedAt = performance.now();
			const sample = metrics.sample();
			metrics.records.push({
				phase,
				sourceTicks: params.time,
				startedAt,
				completedAt,
				pixelReadbackCompletedAt: performance.now(),
				renderMs: completedAt - startedAt,
				sample,
			});
		};
	}, rendererModule);
	await page.evaluate(
		() => (window.__previewMetrics.importStartedAt = performance.now()),
	);
	const importStarted = performance.now();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(resolve(sources, "clip-1.mp4"));
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 1,
	);
	receipt.coldImportToMediaReadyAutomationMs =
		performance.now() - importStarted;
	const card = page.locator('[title="clip-1.mp4"]').locator("..");
	await card.hover();
	await page.evaluate(() => {
		window.__previewMetrics.phase = "first-frame";
		window.__previewMetrics.addStartedAt = performance.now();
	});
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page.waitForFunction(() =>
		window.__previewMetrics.records.some(
			(record) =>
				record.phase === "first-frame" && record.sample?.nonBlackPixels > 100,
		),
	);
	receipt.coldFirstFrame = await page.evaluate(() => {
		const metrics = window.__previewMetrics;
		const frame = metrics.records.find(
			(record) =>
				record.phase === "first-frame" && record.sample?.nonBlackPixels > 100,
		);
		return {
			importToFirstReadbackFrameMs:
				frame.pixelReadbackCompletedAt - metrics.importStartedAt,
			addControlPreparationToFirstReadbackFrameMs:
				frame.pixelReadbackCompletedAt - metrics.addStartedAt,
			frame,
		};
	});
	receipt.browser = await page.evaluate(() => {
		const canvas = [...document.querySelectorAll("canvas")].find(
			(candidate) => candidate.width === 1080 && candidate.height === 1920,
		);
		const gl = canvas.getContext("webgl2");
		const extension = gl?.getExtension("WEBGL_debug_renderer_info");
		return {
			userAgent: navigator.userAgent,
			hardwareConcurrency: navigator.hardwareConcurrency,
			deviceMemoryGiB: navigator.deviceMemory,
			visibilityState: document.visibilityState,
			canvasWidth: canvas.width,
			canvasHeight: canvas.height,
			glVersion: gl?.getParameter(gl.VERSION),
			glVendor: extension
				? gl.getParameter(extension.UNMASKED_VENDOR_WEBGL)
				: null,
			glRenderer: extension
				? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)
				: null,
			contextAttributes: gl?.getContextAttributes(),
			project: window.__magicCut.project.getActive().settings,
		};
	});
	receipt.readbackBaseline = await page.evaluate(async () => {
		const samples = [];
		for (let index = 0; index < 10; index += 1) {
			samples.push(window.__previewMetrics.sample());
			await new Promise((resolve) => requestAnimationFrame(resolve));
		}
		return samples;
	});
	receipt.readbackBaselineMs = distribution(
		receipt.readbackBaseline.map((sample) => sample.readbackMs),
	);
	receipt.seeks = [];
	for (const seconds of [
		0.2, 5, 1.3, 9, 2.5, 8, 3.7, 10.3, 4.4, 6.8, 0.8, 11.2,
	]) {
		receipt.seeks.push(
			await page.evaluate(async (seconds) => {
				const metrics = window.__previewMetrics;
				const targetTicks = Math.round(seconds * 120000);
				const beforeHash = metrics.sample()?.hash;
				const startedAt = performance.now();
				metrics.phase = "seek";
				const count = metrics.records.length;
				window.__magicCut.playback.seek({ time: targetTicks });
				while (performance.now() - startedAt < 8000) {
					const completed = metrics.records
						.slice(count)
						.find(
							(record) =>
								record.sourceTicks === targetTicks &&
								record.sample?.nonBlackPixels > 100,
						);
					if (completed)
						return {
							seconds,
							targetTicks,
							seekToRenderCompleteMs: completed.completedAt - startedAt,
							seekToPixelsReadMs:
								completed.pixelReadbackCompletedAt - startedAt,
							pixelsReadToPollObservedMs:
								performance.now() - completed.pixelReadbackCompletedAt,
							changedPixels: completed.sample.hash !== beforeHash,
							record: completed,
						};
					await new Promise((resolve) => requestAnimationFrame(resolve));
				}
				throw new Error(
					`No completed actual-canvas seek frame at ${seconds}s within8s`,
				);
			}, seconds),
		);
	}
	assert.ok(receipt.seeks.every((seek) => seek.changedPixels));
	receipt.seekToRenderCompleteMs = distribution(
		receipt.seeks.map((seek) => seek.seekToRenderCompleteMs),
	);
	receipt.seekToPixelsReadMs = distribution(
		receipt.seeks.map((seek) => seek.seekToPixelsReadMs),
	);
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.focus();
	await page.keyboard.press("Home");
	await page.waitForFunction(
		() => window.__previewMetrics.records.at(-1)?.sourceTicks === 0,
	);
	await page.evaluate(() => {
		window.__previewMetrics.phase = "playback";
		window.__previewMetrics.playbackStartedAt = performance.now();
	});
	await page.keyboard.press("Space");
	await page.waitForFunction(
		() => window.__magicCut.playback.getCurrentTime() >= 5 * 120000,
		undefined,
		{ timeout: 12000 },
	);
	await page.keyboard.press("Space");
	await page.waitForTimeout(250);
	receipt.playback = await page.evaluate(() => ({
		wallMs: performance.now() - window.__previewMetrics.playbackStartedAt,
		currentTicks: window.__magicCut.playback.getCurrentTime(),
		playing: window.__magicCut.playback.getIsPlaying(),
		records: window.__previewMetrics.records.filter(
			(record) => record.phase === "playback",
		),
	}));
	assert.equal(receipt.playback.playing, false);
	assert.ok(receipt.playback.records.length > 1);
	const frameBudget = 1000 / 30;
	receipt.playback.summary = {
		targetFps: 30,
		completedRenderCount: receipt.playback.records.length,
		distinctReadbackHashes: new Set(
			receipt.playback.records.map((record) => record.sample?.hash),
		).size,
		renderDurationMs: distribution(
			receipt.playback.records.map((record) => record.renderMs),
		),
		readbackOverheadMs: distribution(
			receipt.playback.records.map((record) => record.sample?.readbackMs || 0),
		),
		rendersOverNominalFrameBudget: receipt.playback.records.filter(
			(record) => record.renderMs > frameBudget,
		).length,
		sourceFrameIndexesNotRenderedBetweenObservedRequests:
			receipt.playback.records
				.slice(1)
				.reduce(
					(total, record, index) =>
						total +
						Math.max(
							0,
							Math.round(
								(record.sourceTicks -
									receipt.playback.records[index].sourceTicks) /
									4000,
							) - 1,
						),
					0,
				),
		meaning:
			"Counts describe the instrumented headless software-WebGL preview requests/completions, not display-presented frames. Readback and shared-host load perturb throughput. Source-index jumps are not a browser/video dropped-frame API measurement.",
	};
	await page.screenshot({ path: resolve(output, "measured-preview.png") });
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	assert.ok(
		!receipt.browserConsole.some((entry) =>
			/hot updated|page reload/i.test(entry.text),
		),
		"Source changed during measurement.",
	);
} catch (error) {
	receipt.error = error.stack;
	process.exitCode = 1;
	await page
		?.screenshot({ path: resolve(output, "measurement-failure.png") })
		.catch(() => {});
} finally {
	await context?.close();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	receipt.hardware.freeMemoryBytesAtEnd = freemem();
	receipt.hardware.loadAverageAtEnd = loadavg();
	await writeFile(
		resolve(output, "preview-performance.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
