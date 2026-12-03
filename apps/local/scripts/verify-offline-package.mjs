import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cpus, networkInterfaces, totalmem } from "node:os";
import { createConnection } from "node:net";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { unzipSync, strFromU8 } from "fflate";
import { createUiGestureObserver } from "./ui-gesture-observer.mjs";
import { readPackageIdentity } from "./packaged-server.mjs";
import { preservePreviousReceipt } from "./receipt-history.mjs";

const executeFile = promisify(execFile);
const packageDirectory = resolve(process.env.MAGIC_CUT_PACKAGE_DIR ?? ".");
const output = resolve(
	process.env.MAGIC_CUT_OUTPUT_DIR ?? "offline-package-results",
);
const fixtures = resolve(
	process.env.MAGIC_CUT_FIXTURES ?? "examples/owned-sources",
);
const nodePath = resolve(
	packageDirectory,
	process.env.MAGIC_CUT_PACKAGE_NODE ?? "runtime/node",
);
const serverPath = resolve(
	packageDirectory,
	process.env.MAGIC_CUT_PACKAGE_SERVER ?? "scripts/serve.mjs",
);
const baseUrl = "http://127.0.0.1:4173";
const ticksPerSecond = 120000;
const receipt = {
	startedAt: new Date().toISOString(),
	description:
		"Production package, fresh browser storage, Docker network none. No browser request interception, source imports, editor hooks, cloud model access or paid services.",
	hardware: {
		platform: process.platform,
		architecture: process.arch,
		cpu: cpus()[0]?.model,
		hostLogicalCpus: cpus().length,
		reportedMemoryBytes: totalmem(),
		renderer: "Chromium headless ANGLE SwiftShader WebGL2",
		containerCpuLimit: 2,
		containerMemoryLimitBytes: 3 * 1024 ** 3,
	},
	containerImage: process.env.MAGIC_CUT_OFFLINE_IMAGE,
	namespace: {},
	checks: {},
	workflows: {},
	applicationRequests: {
		local: 0,
		modelAndWasm: [],
		outside: [],
		failedOutside: [],
		cspConnectionViolations: [],
	},
	pageErrors: [],
};
const gestureObserver = createUiGestureObserver(receipt);
await mkdir(output, { recursive: true });
receipt.previousReceipt = await preservePreviousReceipt(output);
let browser;
let context;
let page;
let server;
let serverOutput = "";

const record = (name, passed, detail) => {
	receipt.checks[name] = { status: passed ? "passed" : "failed", detail };
};
const writeReceipt = () =>
	writeFile(
		resolve(output, "offline-package-receipt.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
const hashFile = async (filename) => {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(filename)) hash.update(chunk);
	return hash.digest("hex");
};
const duration = (archive) =>
	Math.max(
		0,
		...archive.project.scenes.flatMap((scene) =>
			[
				...scene.tracks.overlay,
				scene.tracks.main,
				...scene.tracks.audio,
			].flatMap((track) =>
				track.elements.map(
					(element) => (element.startTime + element.duration) / ticksPerSecond,
				),
			),
		),
	);
const mainNames = (archive) =>
	[...archive.project.scenes[0].tracks.main.elements]
		.sort((first, second) => first.startTime - second.startTime)
		.map(
			(element) =>
				archive.media.find((asset) => asset.id === element.mediaId)?.filename,
		);

async function newPage() {
	context = await browser.newContext({
		viewport: { width: 1600, height: 1000 },
		acceptDownloads: true,
		serviceWorkers: "block",
		...(process.argv.includes("--recording")
			? {
					recordVideo: {
						dir: resolve(output, "browser-recording"),
						size: { width: 1600, height: 1000 },
					},
				}
			: {}),
	});
	context.on("request", (request) => {
		const url = new URL(request.url());
		if (["blob:", "data:"].includes(url.protocol)) return;
		if (url.origin === baseUrl) {
			receipt.applicationRequests.local += 1;
			if (
				url.pathname.startsWith("/models/") ||
				url.pathname.startsWith("/ort/")
			)
				receipt.applicationRequests.modelAndWasm.push(url.pathname);
		} else receipt.applicationRequests.outside.push(url.href);
	});
	context.on("requestfailed", (request) => {
		const url = new URL(request.url());
		if (url.origin !== baseUrl && !["blob:", "data:"].includes(url.protocol))
			receipt.applicationRequests.failedOutside.push({
				url: url.href,
				error: request.failure()?.errorText,
			});
	});
	page = await context.newPage();
	await gestureObserver.attach(page);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		const text = message.text();
		if (
			text.includes("Content Security Policy") &&
			(text.includes("connect-src") || text.includes("Connecting to"))
		)
			receipt.applicationRequests.cspConnectionViolations.push(text);
	});
	await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page
		.getByRole("button", { name: "New project", exact: true })
		.waitFor();
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	record("productionHasNoEditorTestHook", true, "window.__magicCut is absent.");
	return page;
}

async function saveProject(filename) {
	const pending = page.waitForEvent("download", { timeout: 60000 });
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const download = await pending;
	const path = resolve(output, filename);
	await download.saveAs(path);
	const entries = unzipSync(new Uint8Array(await readFile(path)));
	const archive = JSON.parse(strFromU8(entries["project.json"]));
	assert.equal(archive.format, "magic-cut");
	for (const asset of archive.media) {
		const bytes = entries[`media/${asset.id}`];
		assert.ok(bytes, `Original media ${asset.filename} is embedded.`);
		assert.equal(bytes.length, asset.size);
		assert.ok(/^[a-zA-Z0-9._-]+$/.test(asset.name));
		const expected = await hashFile(resolve(fixtures, asset.name));
		assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
	}
	return { archive, path };
}

const timelineButton = (name) =>
	page
		.getByRole("region", { name: "Timeline", exact: true })
		.getByRole("button")
		.filter({ hasText: name })
		.first();
const addMedia = async (name) => {
	const card = page.locator(`[title="${name}"]`).locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
};

async function exportVideo(
	filename,
	audioExpected,
	expectedDuration = 30,
	onStarted,
) {
	const started = performance.now();
	await page.getByRole("button", { name: "Export", exact: true }).click();
	const pending = page.waitForEvent("download", { timeout: 900000 });
	await page
		.getByRole("button", { name: "Export", exact: true })
		.last()
		.click();
	await onStarted?.();
	const download = await pending;
	const path = resolve(output, filename);
	await download.saveAs(path);
	const downloadSeconds = Number(
		((performance.now() - started) / 1000).toFixed(3),
	);
	receipt.workflows.exportDownloads ??= [];
	receipt.workflows.exportDownloads.push({
		filename,
		elapsedSeconds: downloadSeconds,
		sha256: await hashFile(path),
		downloadedAt: new Date().toISOString(),
	});
	await writeReceipt();
	const { stdout } = await executeFile("ffprobe", [
		"-v",
		"error",
		"-show_entries",
		"stream=codec_name,width,height,r_frame_rate,sample_rate,channels,start_time,duration:format=duration",
		"-of",
		"json",
		path,
	]);
	const probe = JSON.parse(stdout);
	const video = probe.streams.find((stream) => stream.codec_name === "h264");
	const audio = probe.streams.find((stream) => stream.codec_name === "aac");
	assert.equal(video?.width, 1080);
	assert.equal(video?.height, 1920);
	assert.ok(
		Math.abs(Number(video.duration) - expectedDuration) <= 1 / 30 + 0.001,
	);
	if (audioExpected) {
		assert.ok(audio, "MP4 contains AAC audio.");
		assert.ok(Math.abs(Number(audio.duration) - Number(video.duration)) < 0.1);
		assert.ok(
			Math.abs(Number(audio.start_time) - Number(video.start_time)) < 0.05,
		);
	}
	await executeFile(
		"ffmpeg",
		["-v", "error", "-threads", "1", "-i", path, "-f", "null", "-"],
		{ maxBuffer: 1024 * 1024 },
	);
	return {
		filename,
		elapsedSeconds: downloadSeconds,
		validationSeconds: Number(
			((performance.now() - started) / 1000 - downloadSeconds).toFixed(3),
		),
		sha256: await hashFile(path),
		probe,
	};
}

async function correlateVoice(filename) {
	const decode = async (path) => {
		const { stdout } = await executeFile(
			"ffmpeg",
			[
				"-v",
				"error",
				"-threads",
				"1",
				"-i",
				path,
				"-vn",
				"-ac",
				"1",
				"-ar",
				"8000",
				"-f",
				"f32le",
				"pipe:1",
			],
			{ encoding: "buffer", maxBuffer: 4 * 1024 * 1024 },
		);
		return new Float32Array(
			stdout.buffer.slice(
				stdout.byteOffset,
				stdout.byteOffset + stdout.byteLength,
			),
		);
	};
	const reference = await decode(resolve(fixtures, "voiceover.wav"));
	const exported = await decode(resolve(output, filename));
	let best = { lagSamples: 0, correlation: -1 };
	for (let lag = -800; lag <= 800; lag += 1) {
		let product = 0;
		let referenceEnergy = 0;
		let exportEnergy = 0;
		for (
			let index = 8000;
			index < Math.min(reference.length, exported.length) - 8000;
			index += 32
		) {
			const referenceValue = reference[index];
			const exportValue = exported[index + lag];
			product += referenceValue * exportValue;
			referenceEnergy += referenceValue * referenceValue;
			exportEnergy += exportValue * exportValue;
		}
		const correlation = product / Math.sqrt(referenceEnergy * exportEnergy);
		if (correlation > best.correlation) best = { lagSamples: lag, correlation };
	}
	return {
		lagMilliseconds: best.lagSamples / 8,
		correlation: Number(best.correlation.toFixed(6)),
		method:
			"Normalized waveform correlation against owned voiceover, 8kHz mono, lags within100ms, ignores first/last1second, samples every32points. This checks timeline audio offset, not human lip sync.",
	};
}

try {
	receipt.packageIdentity = await readPackageIdentity(packageDirectory);
	const addresses = JSON.parse(
		(await executeFile("ip", ["-json", "address", "show"])).stdout,
	);
	const routes = JSON.parse(
		(await executeFile("ip", ["-json", "route", "show"])).stdout,
	);
	receipt.namespace = {
		addresses,
		routes,
		interfaces: networkInterfaces(),
		procRoutes: await readFile("/proc/net/route", "utf8"),
	};
	assert.deepEqual(
		addresses.map((entry) => entry.ifname),
		["lo"],
	);
	assert.deepEqual(routes, []);
	receipt.namespace.outsideConnectivityProbe = await new Promise(
		(resolveProbe) => {
			const socket = createConnection({ host: "1.1.1.1", port: 443 });
			socket.setTimeout(3000);
			socket.once("error", (error) => {
				socket.destroy();
				resolveProbe(error.code);
			});
			socket.once("connect", () => {
				socket.destroy();
				resolveProbe("UNEXPECTED_CONNECTION");
			});
			socket.once("timeout", () => {
				socket.destroy();
				resolveProbe("TIMEOUT");
			});
		},
	);
	assert.equal(receipt.namespace.outsideConnectivityProbe, "ENETUNREACH");
	record(
		"osNetworkDisabled",
		true,
		"Docker network none exposes only loopback, no routes; outside TCP probe fails ENETUNREACH.",
	);
	receipt.validationTools = {};
	for (const command of ["ffprobe", "ffmpeg"]) {
		const { stdout } = await executeFile(command, ["-version"]);
		receipt.validationTools[command] = stdout.split("\n")[0];
	}
	record(
		"validationToolsCanLoad",
		true,
		"FFprobe and FFmpeg load their dynamic libraries before any expensive application export starts.",
	);
	server = spawn(nodePath, [serverPath], {
		cwd: packageDirectory,
		env: { ...process.env, MAGIC_CUT_PORT: "4173" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	server.stdout.on("data", (bytes) => {
		serverOutput = (serverOutput + bytes.toString()).slice(-6000);
	});
	server.stderr.on("data", (bytes) => {
		serverOutput = (serverOutput + bytes.toString()).slice(-6000);
	});
	for (let attempt = 0; attempt < 100; attempt += 1) {
		if (server.exitCode !== null)
			throw new Error(`Packaged server stopped: ${serverOutput}`);
		if (
			await fetch(baseUrl).then(
				(response) => response.ok,
				() => false,
			)
		)
			break;
		await new Promise((resume) => setTimeout(resume, 100));
	}
	assert.ok((await fetch(baseUrl)).ok);
	browser = await chromium.launch({
		executablePath: process.env.MAGIC_CUT_CHROMIUM ?? "/browser/chrome",
		headless: true,
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
			"--autoplay-policy=no-user-gesture-required",
		],
	});
	receipt.browserVersion = browser.version();
	await newPage();
	record(
		"freshProfileCanLaunchPackage",
		true,
		"Fresh browser context loads only packaged assets through packaged Node loopback server.",
	);
	if (process.argv.includes("--vfr-replay")) {
		gestureObserver.boundary("exact-failed-vfr-replay");
		receipt.mode = "exact-failed-vfr-production-replay";
		const { replayVfrProject } = await import("./replay-vfr-project.mjs");
		await replayVfrProject({
			receipt,
			page,
			output,
			fixtures,
			newPage,
			closeContext: () => context.close(),
			saveProject,
			exportVideo,
			correlateVoice,
			hashFile,
			executeFile,
		});
	} else if (process.argv.includes("--recording")) {
		gestureObserver.boundary("continuous-screen-recording");
		receipt.mode = "continuous-magic-cut-only-screen-recording";
		const { recordOfflineEditor } = await import("./record-offline-editor.mjs");
		await recordOfflineEditor({
			receipt,
			page,
			output,
			packageDirectory,
			closeContext: () => context.close(),
			saveProject,
			hashFile,
			executeFile,
		});
	} else if (
		process.argv.includes("--endurance") ||
		process.argv.includes("--endurance-smoke")
	) {
		gestureObserver.boundary("varied-endurance");
		receipt.mode = process.argv.includes("--endurance-smoke")
			? "endurance-harness-smoke"
			: "varied-offline-endurance";
		const { runEndurance } = await import("./offline-endurance.mjs");
		await runEndurance({
			receipt,
			output,
			fixtures,
			newPage,
			closeContext: () => context.close(),
			getPage: () => page,
			saveProject,
			exportVideo,
			duration,
			mainNames,
			hashFile,
			smoke: process.argv.includes("--endurance-smoke"),
		});
	} else if (process.argv.includes("--smoke")) {
		gestureObserver.boundary("offline-caption-smoke");
		receipt.mode = "namespace-production-launch-and-captions-smoke";
		await page
			.getByLabel("New project name", { exact: true })
			.fill("OS-offline caption smoke");
		await page
			.getByRole("button", { name: "New project", exact: true })
			.click();
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.waitFor();
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Import", exact: true }).click();
		await (await chooser).setFiles(resolve(fixtures, "voiceover.wav"));
		await page.locator('[title="voiceover.wav"]').waitFor();
		await addMedia("voiceover.wav");
		await page.getByRole("tab", { name: "Captions", exact: true }).click();
		const panel = page.locator('div[aria-label="Captions"]');
		const transcriptionStarted = performance.now();
		await panel
			.getByRole("button", { name: "Generate English captions", exact: true })
			.click();
		await panel
			.getByRole("status")
			.filter({ hasText: /^Added \d+ editable captions/ })
			.waitFor({ timeout: 240000 });
		const cueCount = await panel.locator("details").count();
		assert.ok(cueCount > 5);
		receipt.workflows.captionSmoke = {
			cueCount,
			elapsedSeconds: Number(
				((performance.now() - transcriptionStarted) / 1000).toFixed(3),
			),
		};
		const downloadPending = page.waitForEvent("download");
		await panel
			.getByRole("button", { name: "Export SRT", exact: true })
			.click();
		await (
			await downloadPending
		).saveAs(resolve(output, "production-offline-captions.srt"));
		const saved = await saveProject("production-offline-captions.magiccut");
		assert.ok(
			saved.archive.project.scenes[0].tracks.overlay.some(
				(track) => track.type === "text" && track.elements.length === cueCount,
			),
		);
		record(
			"productionLocalCaptionSmoke",
			true,
			`${cueCount} captions generated with packaged model and local WASM; SRT and portable project saved without network access.`,
		);
		await page.screenshot({
			path: resolve(output, "production-offline-captions.png"),
		});
	} else {
		receipt.mode = "three-workflows";
		gestureObserver.boundary("workflow1-import-trim-split-reorder-export");
		const firstStarted = performance.now();
		await page
			.getByLabel("New project name", { exact: true })
			.fill("Magic Cut offline workflow");
		await page
			.getByRole("button", { name: "New project", exact: true })
			.click();
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.waitFor();
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Import", exact: true }).click();
		await (
			await chooser
		).setFiles(
			[
				"clip-1.mp4",
				"clip-2.mp4",
				"clip-3.mp4",
				"voiceover.wav",
				"music.wav",
			].map((name) => resolve(fixtures, name)),
		);
		for (const name of [
			"clip-1.mp4",
			"clip-2.mp4",
			"clip-3.mp4",
			"voiceover.wav",
			"music.wav",
		])
			await page.locator(`[title="${name}"]`).waitFor();
		for (let index = 1; index <= 3; index += 1) {
			await addMedia(`clip-${index}.mp4`);
			for (let second = 0; second < 10; second += 1)
				await page.keyboard.press("l");
			await page.keyboard.press("w");
		}
		let saved = await saveProject("workflow1-trimmed.magiccut");
		assert.equal(duration(saved.archive), 30);
		assert.deepEqual(saved.archive.project.settings.canvasSize, {
			width: 1080,
			height: 1920,
		});
		assert.deepEqual(
			saved.archive.project.scenes[0].tracks.main.elements.map(
				(element) => element.duration / ticksPerSecond,
			),
			[10, 10, 10],
		);
		record(
			"importTrimNonDestructive",
			true,
			"Three12second owned clips trimmed to10seconds each by L and W; embedded original media hashes match fixtures.",
		);
		const zoom = page
			.locator('[aria-label="Timeline zoom"]')
			.getByRole("slider");
		await zoom.focus();
		await zoom.press("Home");
		await timelineButton("clip-1.mp4").click();
		await page.keyboard.press("Home");
		for (let second = 0; second < 5; second += 1)
			await page.keyboard.press("l");
		await page.keyboard.press("s");
		const split = await saveProject("workflow1-split.magiccut");
		assert.equal(
			split.archive.project.scenes[0].tracks.main.elements.length,
			4,
		);
		await page.keyboard.press("Control+z");
		await page.keyboard.press("Control+Shift+z");
		const redone = await saveProject("workflow1-redone.magiccut");
		assert.equal(
			redone.archive.project.scenes[0].tracks.main.elements.length,
			4,
		);
		await page.keyboard.press("Control+z");
		record(
			"splitUndoRedo",
			true,
			"UI selection, Home/L seek, S split, Ctrl+Z undo and Ctrl+Shift+Z redo; ZIP snapshots confirm4elements.",
		);
		const beforeReorder = (
			await saveProject("workflow1-before-reorder.magiccut")
		).archive;
		await timelineButton("clip-3.mp4").click();
		const draggedClip = await timelineButton("clip-3.mp4").boundingBox();
		const targetClip = await timelineButton("clip-1.mp4").boundingBox();
		assert.ok(draggedClip && targetClip);
		await page.mouse.move(
			draggedClip.x + draggedClip.width / 2,
			draggedClip.y + draggedClip.height / 2,
		);
		await page.mouse.down();
		await page.mouse.move(
			draggedClip.x + draggedClip.width / 2 + 8,
			draggedClip.y + draggedClip.height / 2,
			{ steps: 3 },
		);
		await page.mouse.move(
			targetClip.x + targetClip.width / 4,
			targetClip.y + targetClip.height / 2,
			{ steps: 24 },
		);
		await page.waitForTimeout(150);
		await page.mouse.up();
		await page.waitForTimeout(150);
		saved = await saveProject("workflow1-project.magiccut");
		const reordered =
			JSON.stringify(mainNames(saved.archive)) ===
				JSON.stringify(["clip-3.mp4", "clip-1.mp4", "clip-2.mp4"]) &&
			duration(saved.archive) === 30;
		record(
			"reorder",
			reordered,
			`UI drag clip3 over first quarter of clip1. Observed chronological main track: ${mainNames(saved.archive).join(", ")}; duration${duration(saved.archive)}s.`,
		);
		assert.ok(
			reordered,
			"Pointer reorder must preserve the30second vertical edit.",
		);
		for (const element of saved.archive.project.scenes[0].tracks.main
			.elements) {
			const original =
				beforeReorder.project.scenes[0].tracks.main.elements.find(
					(candidate) => candidate.id === element.id,
				);
			assert.ok(original);
			assert.deepEqual({ ...element, startTime: original.startTime }, original);
		}
		const reorderedTracks = saved.archive.project.scenes[0].tracks;
		await page.keyboard.press("Control+z");
		assert.deepEqual(
			(await saveProject("workflow1-reorder-undone.magiccut")).archive.project
				.scenes[0].tracks,
			beforeReorder.project.scenes[0].tracks,
		);
		await page.keyboard.press("Control+Shift+z");
		saved = await saveProject("workflow1-project.magiccut");
		assert.deepEqual(saved.archive.project.scenes[0].tracks, reorderedTracks);
		record(
			"reorderUndoRedo",
			true,
			"ZIP snapshots confirm pointer reorder preserves source edits; undo restores original tracks and redo restores reordered tracks.",
		);
		receipt.workflows.importTrimSplitReorderExport = {
			elapsedSecondsBeforeExport: Number(
				((performance.now() - firstStarted) / 1000).toFixed(3),
			),
			export: await exportVideo("workflow1.mp4", false),
		};
		await writeReceipt();
		console.log(
			"Offline workflow1 completed. Starting voiceover, music and local captions.",
		);

		gestureObserver.boundary("workflow2-voice-music-captions-export");
		const secondStarted = performance.now();
		await page.keyboard.press("Home");
		await addMedia("voiceover.wav");
		await page.keyboard.press("Home");
		await addMedia("music.wav");
		await timelineButton("music.wav").click();
		const volumeField = page
			.getByText("Volume", { exact: true })
			.locator("../..")
			.locator("input")
			.first();
		await volumeField.fill("-18");
		await volumeField.press("Enter");
		await page
			.getByRole("button", { name: "Sound in / out", exact: true })
			.click();
		for (const name of ["clip-1.mp4", "clip-2.mp4", "clip-3.mp4"]) {
			await timelineButton(name).click();
			await page
				.getByRole("button", { name: "Fade picture", exact: true })
				.click();
		}
		saved = await saveProject("workflow2-audio.magiccut");
		const sceneTracks = saved.archive.project.scenes[0].tracks;
		assert.equal(sceneTracks.audio.length, 2);
		assert.ok(
			sceneTracks.audio.every((track) =>
				track.elements.every((element) => element.startTime === 0),
			),
		);
		const music = sceneTracks.audio
			.flatMap((track) => track.elements)
			.find((element) => element.name === "music.wav");
		assert.equal(music.params.volume, -18);
		assert.ok(music.animations?.volume);
		assert.ok(
			sceneTracks.main.elements.every((element) => element.animations?.opacity),
		);
		record(
			"voiceMusicSyncVolumeFades",
			true,
			"22.05kHz mono voiceover and44.1kHz stereo music inserted atzero; music-18dB; audio and picture fades saved in project.",
		);
		await page.getByRole("tab", { name: "Captions", exact: true }).click();
		const panel = page.locator('div[aria-label="Captions"]');
		const voiceTrack = sceneTracks.audio.find((track) =>
			track.elements.some((element) => element.name === "voiceover.wav"),
		);
		await panel
			.getByLabel("Transcribe audio from", { exact: true })
			.selectOption(voiceTrack.id);
		const transcriptionStarted = performance.now();
		await panel
			.getByRole("button", { name: "Generate English captions", exact: true })
			.click();
		await panel
			.getByRole("status")
			.filter({ hasText: /^Added \d+ editable captions/ })
			.waitFor({ timeout: 240000 });
		receipt.workflows.localTranscriptionSeconds = Number(
			((performance.now() - transcriptionStarted) / 1000).toFixed(3),
		);
		const generatedSrtPending = page.waitForEvent("download");
		await panel
			.getByRole("button", { name: "Export SRT", exact: true })
			.click();
		await (
			await generatedSrtPending
		).saveAs(resolve(output, "workflow2-generated-original.srt"));
		const originalGeneratedSrt = await readFile(
			resolve(output, "workflow2-generated-original.srt"),
			"utf8",
		);
		receipt.workflows.captionProofreading = {
			originalGeneratedSrt: "workflow2-generated-original.srt",
			corrections: [],
		};
		let firstCue = panel.locator("details").first();
		await firstCue.locator("summary").click();
		await firstCue.getByLabel("Text", { exact: true }).fill("Every good story");
		await firstCue.getByLabel("Start (seconds)", { exact: true }).fill("0.4");
		await firstCue.getByLabel("End (seconds)", { exact: true }).fill("1.25");
		await firstCue.getByLabel("Size", { exact: true }).fill("5.5");
		await firstCue.getByLabel("Color", { exact: true }).fill("#ffe170");
		await firstCue.getByRole("button", { name: "Apply", exact: true }).click();
		const inaccurateCue = panel
			.locator("details")
			.filter({ hasText: /words\s+at\s+matter/i });
		if (await inaccurateCue.count()) {
			await inaccurateCue.locator("summary").click();
			const before = await inaccurateCue
				.getByLabel("Text", { exact: true })
				.inputValue();
			const after = before.replace(/words\s+at\s+matter/i, "words that matter");
			await inaccurateCue.getByLabel("Text", { exact: true }).fill(after);
			await inaccurateCue
				.getByRole("button", { name: "Apply", exact: true })
				.click();
			receipt.workflows.captionProofreading.corrections.push({
				before,
				after,
				method:
					"Edited the actual generated cue through the caption text UI to match the owned narration.",
			});
		} else {
			assert.ok(
				/words\s+that\s+matter/i.test(originalGeneratedSrt),
				"The generated phrase differs from the known narration and needs review.",
			);
		}
		const srtPending = page.waitForEvent("download");
		await panel
			.getByRole("button", { name: "Export SRT", exact: true })
			.click();
		await (await srtPending).saveAs(resolve(output, "workflow2-captions.srt"));
		const srt = await readFile(
			resolve(output, "workflow2-captions.srt"),
			"utf8",
		);
		assert.ok(srt.includes("00:00:00,400 --> 00:00:01,250"));
		assert.ok(/words\s+that\s+matter/i.test(srt));
		assert.ok(!/words\s+at\s+matter/i.test(srt));
		saved = await saveProject("workflow2-project.magiccut");
		const textTrack = saved.archive.project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		assert.ok(textTrack.elements.length > 5);
		assert.ok(
			textTrack.elements.every(
				(element) =>
					element.params["background.enabled"] === true &&
					element.params["background.color"] === "rgba(17, 17, 17, 0.85)",
			),
		);
		assert.equal(textTrack.elements[0].params.color, "#ffe170");
		assert.equal(textTrack.elements[0].params.fontSize, 5.5);
		assert.equal(textTrack.elements[0].startTime, 0.4 * ticksPerSecond);
		record(
			"localCaptionEditAndSrt",
			true,
			"Packaged Whisper Tiny English generated captions, first cue text/timing/size/color revised; SRT timing matches saved project.",
		);
		receipt.workflows.voiceMusicCaptionsExport = {
			elapsedSecondsBeforeExport: Number(
				((performance.now() - secondStarted) / 1000).toFixed(3),
			),
			export: await exportVideo("workflow2.mp4", true),
		};
		const audioCorrelation = await correlateVoice("workflow2.mp4");
		receipt.workflows.voiceMusicCaptionsExport.audioCorrelation =
			audioCorrelation;
		record(
			"audioTimelineAlignment",
			Math.abs(audioCorrelation.lagMilliseconds) <= 40 &&
				audioCorrelation.correlation >= 0.85,
			audioCorrelation,
		);
		await writeReceipt();
		console.log(
			"Offline workflow2 completed. Reopening portable project in another fresh browser context.",
		);

		const savedTracks = saved.archive.project.scenes[0].tracks;
		const portableProjectPath = saved.path;
		gestureObserver.boundary("workflow3-reopen-revise-export");
		await context.close();
		await newPage();
		const thirdStarted = performance.now();
		await page
			.getByLabel("Open a Magic Cut project file", { exact: true })
			.setInputFiles(portableProjectPath);
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.waitFor({ timeout: 60000 });
		const reopened = await saveProject("workflow3-reopened.magiccut");
		assert.deepEqual(reopened.archive.project.scenes[0].tracks, savedTracks);
		record(
			"portableProjectReopensFromFreshStorage",
			true,
			"Second fresh context imported project and all5original source files; tracks exactly match saved archive.",
		);
		await page.getByRole("tab", { name: "Captions", exact: true }).click();
		firstCue = page.locator('div[aria-label="Captions"] details').first();
		await firstCue.locator("summary").click();
		const revisedCueText = "Every good story\nstarts here.";
		await firstCue.getByLabel("Text", { exact: true }).fill(revisedCueText);
		await firstCue.getByRole("button", { name: "Apply", exact: true }).click();
		saved = await saveProject("workflow3-revised.magiccut");
		assert.ok(
			saved.archive.project.scenes[0].tracks.overlay.some(
				(track) =>
					track.type === "text" &&
					track.elements.some(
						(element) => element.params.content === revisedCueText,
					),
			),
		);
		receipt.workflows.revisedCaptionWrapping = {
			text: revisedCueText,
			method:
				"An explicit line break keeps the lengthened cue inside the frame. Manual caption edits do not automatically reflow long lines.",
		};
		firstCue = page.locator('div[aria-label="Captions"] details').first();
		await firstCue.locator("summary").click();
		await firstCue
			.getByRole("button", { name: "Show in preview", exact: true })
			.click();
		await page.waitForTimeout(300);
		await page.screenshot({ path: resolve(output, "workflow3-revised.png") });
		receipt.workflows.reopenReviseExport = {
			elapsedSecondsBeforeExport: Number(
				((performance.now() - thirdStarted) / 1000).toFixed(3),
			),
			export: await exportVideo("workflow3.mp4", true),
		};
		record(
			"reopenReviseExport",
			true,
			"Portable project revised through caption UI and exported again as30second1080x1920H264/AAC MP4.",
		);
	}
	record(
		"allModelRequestsLocal",
		receipt.applicationRequests.modelAndWasm.length > 0 ||
			receipt.mode !== "three-workflows",
		`${receipt.applicationRequests.modelAndWasm.length} local model/runtime requests.`,
	);
	record(
		"noApplicationOutsideRequestAttempts",
		receipt.applicationRequests.outside.length === 0 &&
			receipt.applicationRequests.cspConnectionViolations.length === 0,
		receipt.applicationRequests,
	);
	record("noPageErrors", receipt.pageErrors.length === 0, receipt.pageErrors);
	receipt.packageAfter = await readPackageIdentity(packageDirectory);
	assert.deepEqual(receipt.packageAfter, receipt.packageIdentity);
	record(
		"immutablePackageIdentity",
		true,
		"Package marker and SHA256SUMS identities match before all jobs and after successful completion.",
	);
	receipt.finishedAt = new Date().toISOString();
	assert.ok(
		Object.values(receipt.checks).every((check) => check.status === "passed"),
		"Some workflow checks failed. See offline-package-receipt.json.",
	);
} catch (error) {
	receipt.failure = error.stack ?? String(error);
	if (page && !page.isClosed()) {
		receipt.failureBody = (
			await page
				.locator("body")
				.innerText()
				.catch(() => "")
		).slice(0, 15000);
		await page
			.screenshot({ path: resolve(output, "offline-package-failure.png") })
			.catch(() => {});
	}
	process.exitCode = 1;
} finally {
	gestureObserver.finish();
	receipt.serverOutput = serverOutput;
	await context?.close().catch(() => {});
	await browser?.close().catch(() => {});
	if (server && server.exitCode === null) server.kill("SIGTERM");
	await writeReceipt();
	console.log(
		JSON.stringify(
			{
				mode: receipt.mode,
				checks: receipt.checks,
				failure: receipt.failure,
				output,
			},
			null,
			2,
		),
	);
}
