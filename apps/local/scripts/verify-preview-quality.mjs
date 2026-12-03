import assert from "node:assert/strict";
import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, loadavg, arch, cpus, totalmem } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const output = resolve(repository, "examples/verification/preview-quality");
const sources = resolve(repository, "examples/owned-sources");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-preview-quality-"));
const base = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4186";
const origin = new URL(base).origin;
const rendererModule = `/@fs${resolve(repository, "apps/web/src/services/renderer/canvas-renderer.ts")}`;
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Actual mounted preview canvas full/half comparison and UI quality selector, owned synthetic clips, existing editor commands for fixture arrangement. Instrumented seek and readback times are not human, display-present latency, realtime, CapCut or Apple Silicon benchmarks. No exports.",
	loadAverageAtStart: loadavg(),
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
	navigations: [],
	hardware: {
		architecture: arch(),
		logicalCpus: cpus().length,
		totalMemoryBytes: totalmem(),
	},
};
let context;
let page;
await mkdir(output, { recursive: true });

const distribution = (values) => {
	const sorted = [...values].sort((left, right) => left - right);
	return {
		count: values.length,
		min: sorted[0],
		p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
		p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
		max: sorted.at(-1),
	};
};
const ssim = async (left, right, crop) => {
	const filter = crop
		? `[0:v]crop=${crop}[left];[1:v]crop=${crop}[right];[left][right]ssim`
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
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame())
			receipt.navigations.push({
				time: new Date().toISOString(),
				url: frame.url(),
			});
	});
	await context.addInitScript(() => {
		window.addEventListener("submit", (event) =>
			console.warn(
				"quality-submit",
				event.target?.outerHTML?.slice(0, 400),
				event.defaultPrevented,
			),
		);
	});
	page.on("console", (message) => {
		if (
			message.type() === "error" ||
			message.text().includes("vite") ||
			message.text().includes("quality-submit")
		)
			receipt.browserConsole.push(message.text());
	});
	await page.goto(base);
	await page
		.getByLabel("New project name")
		.fill("Preview output quality acceptance");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	await page.waitForTimeout(1000);
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (
		await chooser
	).setFiles(
		["clip-2.mp4", "phone-rotated.mp4", "phone-vfr.mp4"].map((name) =>
			resolve(sources, name),
		),
	);
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 3,
	);
	const card = page.locator('[title="clip-2.mp4"]').locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page.getByRole("tab", { name: "Text", exact: true }).click();
	await page.getByText("Default text", { exact: true }).hover();
	await page
		.getByRole("tabpanel")
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page.evaluate(() => {
		const editor = window.__magicCut;
		const tracks = editor.scenes.getActiveScene().tracks;
		const textTrack = tracks.overlay.find((track) =>
			track.elements.some((element) => element.type === "text"),
		);
		const text = textTrack.elements.find((element) => element.type === "text");
		editor.timeline.updateElements({
			updates: [
				{
					trackId: textTrack.id,
					elementId: text.id,
					patch: {
						startTime: 0,
						duration: 600000,
						params: {
							...text.params,
							content: "Magic Cut. Locally.",
							fontSize: 6,
							"transform.positionX": 70,
							"transform.positionY": 420,
							"transform.rotate": -8,
						},
					},
				},
			],
		});
	});
	await page.getByRole("tab", { name: "Captions", exact: true }).click();
	await page.getByPlaceholder("Type a caption").fill("Keep the words aligned.");
	await page.getByRole("button", { name: "Add caption", exact: true }).click();
	const quality = page.getByLabel("Preview quality", { exact: true });
	assert.equal(await quality.count(), 1);
	receipt.freshProfileDefaultQuality = await quality.inputValue();
	await quality.selectOption("1");
	await page.waitForFunction(() =>
		[...document.querySelectorAll("canvas")].some(
			(canvas) => canvas.isConnected && canvas.width === 1080,
		),
	);
	receipt.hardware.browser = await page.evaluate(() => {
		const canvas = [...document.querySelectorAll("canvas")].find(
			(canvas) => canvas.isConnected && canvas.width === 1080,
		);
		const gl = canvas.getContext("webgl2");
		const extension = gl.getExtension("WEBGL_debug_renderer_info");
		return {
			userAgent: navigator.userAgent,
			renderer: extension
				? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)
				: null,
			version: gl.getParameter(gl.VERSION),
		};
	});
	await page.evaluate(async (rendererModule) => {
		const { CanvasRenderer } = await import(rendererModule);
		const original = CanvasRenderer.prototype.render;
		window.__qualityMetrics = { renders: [] };
		CanvasRenderer.prototype.render = async function (params) {
			const startedAt = performance.now();
			await original.call(this, params);
			const completedAt = performance.now();
			const scale = this.getAppliedOutputScale();
			const source = [...document.querySelectorAll("canvas")].find(
				(canvas) =>
					canvas.isConnected &&
					canvas.width === Math.round(this.width * scale) &&
					canvas.height === Math.round(this.height * scale),
			);
			if (!source) return;
			const canvas = new OffscreenCanvas(540, 960);
			canvas.getContext("2d").drawImage(source, 0, 0, 540, 960);
			const probe = new OffscreenCanvas(54, 96);
			const context = probe.getContext("2d", { willReadFrequently: true });
			context.drawImage(canvas, 0, 0, 54, 96);
			const pixels = context.getImageData(0, 0, 54, 96).data;
			let hash = 2166136261;
			let nonBlackPixels = 0;
			for (let index = 0; index < pixels.length; index += 4) {
				for (let channel = 0; channel < 3; channel += 1)
					hash = Math.imul(hash ^ pixels[index + channel], 16777619);
				if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 20)
					nonBlackPixels += 1;
			}
			const record = {
				time: params.time,
				startedAt,
				completedAt,
				scale,
				pixelReadAt: performance.now(),
				readbackMs: performance.now() - completedAt,
				hash: hash >>> 0,
				nonBlackPixels,
			};
			window.__qualityMetrics.renders.push(record);
			window.__qualityMetrics.lastFrame = {
				canvas,
				record,
				width: source.width,
				height: source.height,
				viewport: source.getBoundingClientRect().toJSON(),
			};
		};
	}, rendererModule);

	const setSource = async (name, transformed = false) =>
		page.evaluate(
			({ name, transformed }) => {
				const editor = window.__magicCut;
				const main = editor.scenes.getActiveScene().tracks.main;
				const element = main.elements[0];
				const asset = editor.media
					.getAssets()
					.find((asset) => asset.name === name);
				editor.timeline.updateElements({
					updates: [
						{
							trackId: main.id,
							elementId: element.id,
							patch: {
								mediaId: asset.id,
								name,
								duration: 600000,
								trimStart: 0,
								trimEnd: Math.max(
									0,
									Math.round(asset.duration * 120000) - 600000,
								),
								sourceDuration: Math.round(asset.duration * 120000),
								params: {
									...element.params,
									"transform.positionX": transformed ? 80 : 0,
									"transform.positionY": transformed ? -120 : 0,
									"transform.scaleX": transformed ? 1.25 : 1,
									"transform.scaleY": transformed ? 1.25 : 1,
									"transform.rotate": transformed ? 12 : 0,
								},
							},
						},
					],
				});
				return {
					source: name,
					asset: {
						width: asset.width,
						height: asset.height,
						duration: asset.duration,
						fps: asset.fps,
					},
					project: editor.project.getActive().settings,
				};
			},
			{ name, transformed },
		);

	const seek = async (seconds, scale) =>
		page.evaluate(
			async ({ seconds, scale }) => {
				const target = Math.round(seconds * 120000);
				const metrics = window.__qualityMetrics;
				const count = metrics.renders.length;
				const startedAt = performance.now();
				window.__magicCut.playback.seek({ time: target });
				let rendered;
				while (performance.now() - startedAt < 12000) {
					rendered = metrics.renders
						.slice(count)
						.find((record) => record.time === target && record.scale === scale);
					if (rendered) break;
					await new Promise((resolve) => requestAnimationFrame(resolve));
				}
				if (!rendered)
					throw new Error(`No actual ${scale} render at ${seconds}s`);
				if (rendered.nonBlackPixels < 100)
					throw new Error("Actual preview readback is blank");
				return {
					seconds,
					scale,
					renderPromiseMs: rendered.completedAt - startedAt,
					seekToReadbackMs: rendered.pixelReadAt - startedAt,
					readbackMs: rendered.readbackMs,
					hash: rendered.hash,
				};
			},
			{ seconds, scale },
		);

	const capture = async (name) => {
		const data = await page.evaluate(async () => {
			const frame = window.__qualityMetrics.lastFrame;
			if (frame.record.nonBlackPixels < 100)
				throw new Error("Blank preview cannot pass comparison");
			const blob = await frame.canvas.convertToBlob({ type: "image/png" });
			return {
				bytes: [...new Uint8Array(await blob.arrayBuffer())],
				width: frame.width,
				height: frame.height,
				viewport: frame.viewport,
				nonBlackPixels: frame.record.nonBlackPixels,
			};
		});
		const filename = resolve(output, `${name}.png`);
		await writeFile(filename, Buffer.from(data.bytes));
		return {
			file: filename,
			sha256: createHash("sha256")
				.update(await readFile(filename))
				.digest("hex"),
			width: data.width,
			height: data.height,
			viewport: data.viewport,
			nonBlackPixels: data.nonBlackPixels,
		};
	};

	receipt.scenarios = [];
	for (const [name, source, time, transformed] of [
		["transformed-text-and-caption", "clip-2.mp4", 0.5, true],
		["rotated", "phone-rotated.mp4", 1.1, false],
		["synthetic-vfr", "phone-vfr.mp4", 1.3, false],
	]) {
		const metadata = await setSource(source, transformed);
		await quality.selectOption("1");
		await seek(time + 0.1, 1);
		await seek(time, 1);
		const full = await capture(`${name}-full-downsampled`);
		await quality.selectOption("0.5");
		await seek(time + 0.1, 0.5);
		await seek(time, 0.5);
		const half = await capture(`${name}-half`);
		const similarity = await ssim(full.file, half.file);
		receipt.scenarios.push({
			name,
			metadata,
			full,
			half,
			fullVsHalfSsim: similarity,
		});
		assert.equal(full.width, 1080);
		assert.equal(half.width, 540);
		assert.deepEqual(full.viewport, half.viewport);
		assert.ok(similarity > 0.99, `${name} full/half SSIM ${similarity}`);
	}

	await setSource("clip-2.mp4");
	await quality.selectOption("0.5");
	await seek(0.5, 0.5);
	const pendingSnapshot = page.waitForEvent("download");
	const snapshotResult = await page.evaluate(() =>
		window.__magicCut.renderer.saveSnapshot(),
	);
	assert.equal(snapshotResult.success, true, snapshotResult.error);
	const snapshot = resolve(output, "native-snapshot-while-preview-half.png");
	await (await pendingSnapshot).saveAs(snapshot);
	await page.waitForFunction(
		() =>
			window.__qualityMetrics.lastFrame.width === 540 &&
			[...document.querySelectorAll("canvas")].some(
				(canvas) =>
					canvas.isConnected && canvas.width === 540 && canvas.height === 960,
			),
	);
	const probe = await execute("ffprobe", [
		"-v",
		"error",
		"-show_entries",
		"stream=width,height",
		"-of",
		"json",
		snapshot,
	]);
	receipt.snapshotRestoration = {
		nativeSnapshot: JSON.parse(probe.stdout),
		restored: await capture("half-restored-after-native-snapshot"),
	};
	assert.equal(
		receipt.snapshotRestoration.nativeSnapshot.streams[0].width,
		1080,
	);
	assert.equal(
		receipt.snapshotRestoration.nativeSnapshot.streams[0].height,
		1920,
	);

	receipt.seekBenchmark = [];
	for (const scale of [1, 0.5, 1]) {
		await quality.selectOption(String(scale));
		await seek(0.1, scale);
		const measurements = [];
		for (const seconds of [0.2, 4, 1.3, 3, 2.5, 0.8, 4.4, 1.8])
			measurements.push(await seek(seconds, scale));
		receipt.seekBenchmark.push({
			scale,
			measurements,
			promiseMs: distribution(
				measurements.map((measurement) => measurement.renderPromiseMs),
			),
			pixelsMs: distribution(
				measurements.map((measurement) => measurement.seekToReadbackMs),
			),
		});
	}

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
	await quality.selectOption("0.5");
	await seek(0.5, 1);
	const backdropId = () =>
		page.evaluate(() => {
			window.__backdropIds ||= new WeakMap();
			window.__backdropNext ||= 0;
			const source = window.__magicCut.renderer
				.getRenderTree()
				.children.find((node) => node.constructor.name === "BlurBackgroundNode")
				.resolved.backdropSource.source;
			if (!window.__backdropIds.has(source))
				window.__backdropIds.set(source, ++window.__backdropNext);
			return window.__backdropIds.get(source);
		});
	const firstIdentity = await backdropId();
	const firstBackdrop = await capture("blur-background-0-5");
	await seek(3.5, 1);
	const secondIdentity = await backdropId();
	const secondBackdrop = await capture("blur-background-3-5");
	receipt.blurBackground = {
		firstIdentity,
		secondIdentity,
		first: firstBackdrop,
		second: secondBackdrop,
		backgroundOnlySsim: await ssim(
			firstBackdrop.file,
			secondBackdrop.file,
			"100:700:0:0",
		),
		hint: await page.getByRole("status").allTextContents(),
	};
	assert.equal(firstBackdrop.width, 1080);
	assert.equal(secondBackdrop.width, 1080);
	assert.ok(
		receipt.blurBackground.hint.some((hint) =>
			hint.includes("Effects use full-resolution"),
		),
	);
	await page.screenshot({
		path: resolve(output, "preview-quality-editor.png"),
	});
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	assert.ok(
		!receipt.browserConsole.some((message) =>
			/hot updated|page reload/i.test(message),
		),
	);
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
	receipt.loadAverageAtEnd = loadavg();
	await writeFile(
		resolve(output, "preview-quality.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
