import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { unzipSync, strFromU8 } from "fflate";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const packagePath = resolve(
	process.argv[2] || resolve(repository, "releases/magic-cut-linux-arm64"),
);
const projectPath = resolve(
	process.argv[3] ||
		resolve(
			repository,
			"examples/verification/MagicCut-thirty-seconds.magiccut",
		),
);
const output = resolve(repository, "examples/finished");
await mkdir(output, { recursive: true });
const base = "http://127.0.0.1:4180";
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Immutable production package, real UI project import and MP4 export; no editor test hooks.",
	packagePath,
	projectPath,
	checks: {},
	outsideRequests: [],
	pageErrors: [],
	progress: [],
};
const server = spawn(
	resolve(packagePath, "runtime/node"),
	[resolve(packagePath, "scripts/serve.mjs")],
	{
		env: { ...process.env, MAGIC_CUT_PORT: "4180" },
		stdio: ["ignore", "pipe", "pipe"],
	},
);
let browser;
let timer;
try {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		if (server.exitCode !== null)
			throw new Error("The packaged server could not start.");
		if (
			await fetch(base).then(
				(result) => result.ok,
				() => false,
			)
		)
			break;
		await new Promise((resume) => setTimeout(resume, 100));
	}
	browser = await chromium.launch({
		executablePath: "/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
			"--autoplay-policy=no-user-gesture-required",
		],
	});
	const context = await browser.newContext({
		viewport: { width: 1600, height: 1000 },
		acceptDownloads: true,
	});
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin === base || ["blob:", "data:"].includes(url.protocol))
			await route.continue();
		else {
			receipt.outsideRequests.push(url.href);
			await route.abort();
		}
	});
	const page = await context.newPage();
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(base);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	await page
		.getByLabel("Open a Magic Cut project file", { exact: true })
		.setInputFiles(projectPath);
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor({ timeout: 60000 });
	await page.keyboard.press("Home");
	await page.keyboard.press("l");
	await page.screenshot({ path: resolve(output, "MagicCut-editor.png") });
	const backup = page.waitForEvent("download", { timeout: 60000 });
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const savedPath = resolve(output, "MagicCut-thirty-seconds.magiccut");
	await (await backup).saveAs(savedPath);
	const archive = JSON.parse(
		strFromU8(
			unzipSync(new Uint8Array(await readFile(savedPath)))["project.json"],
		),
	);
	assert.deepEqual(archive.project.settings.canvasSize, {
		width: 1080,
		height: 1920,
	});
	assert.equal(archive.media.length, 5);
	const content = archive.project.scenes[0].tracks.overlay
		.flatMap((track) => track.elements.map((element) => element.params.content))
		.join(" ");
	assert.ok(content.includes("words that matter"));
	receipt.checks.portableProject =
		"Fresh production browser imported5original media files and retained the proofread caption track.";
	const started = performance.now();
	timer = setInterval(async () => {
		const percentages = await page
			.getByText(/^\d+%$/)
			.allTextContents()
			.catch(() => []);
		const item = {
			elapsedSeconds: Math.round((performance.now() - started) / 1000),
			percentages,
		};
		receipt.progress.push(item);
		console.log(JSON.stringify(item));
	}, 30000);
	await page.getByRole("button", { name: "Export", exact: true }).click();
	const downloading = page.waitForEvent("download", { timeout: 1800000 });
	await page
		.getByRole("button", { name: "Export", exact: true })
		.last()
		.click();
	const videoPath = resolve(output, "MagicCut-thirty-seconds.mp4");
	await (await downloading).saveAs(videoPath);
	clearInterval(timer);
	receipt.exportSeconds = Number(
		((performance.now() - started) / 1000).toFixed(3),
	);
	receipt.probe = JSON.parse(
		(
			await execute("ffprobe", [
				"-v",
				"error",
				"-show_entries",
				"stream=codec_name,width,height,r_frame_rate,sample_rate,channels,start_time,duration,nb_frames:format=duration",
				"-of",
				"json",
				videoPath,
			])
		).stdout,
	);
	const video = receipt.probe.streams.find(
		(stream) => stream.codec_name === "h264",
	);
	const audio = receipt.probe.streams.find(
		(stream) => stream.codec_name === "aac",
	);
	assert.equal(video.width, 1080);
	assert.equal(video.height, 1920);
	assert.equal(video.nb_frames, "900");
	assert.equal(Number(video.duration), 30);
	assert.ok(audio);
	assert.ok(Math.abs(Number(audio.duration) - Number(video.duration)) < 0.1);
	assert.ok(
		Math.abs(Number(audio.start_time) - Number(video.start_time)) < 0.05,
	);
	await execute("ffmpeg", [
		"-v",
		"error",
		"-threads",
		"1",
		"-i",
		videoPath,
		"-f",
		"null",
		"-",
	]);
	receipt.checks.externalDecode =
		"Full independent FFmpeg decode succeeds:1080x1920,H264900frames/30seconds plus AAC with stream start/duration within50/100ms.";
	for (const seconds of [1, 6, 10.5, 15, 20.5, 25.5])
		await execute("ffmpeg", [
			"-v",
			"error",
			"-threads",
			"1",
			"-ss",
			String(seconds),
			"-i",
			videoPath,
			"-frames:v",
			"1",
			"-y",
			resolve(output, `frame-${seconds}.png`),
		]);
	const decodeAudio = async (path) => {
		const { stdout } = await execute(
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
	const reference = await decodeAudio(
		resolve(repository, "examples/owned-sources/voiceover.wav"),
	);
	const exported = await decodeAudio(videoPath);
	let best = { lagSamples: 0, correlation: -1 };
	for (let lag = -800; lag <= 800; lag += 1) {
		let product = 0;
		let referenceEnergy = 0;
		let exportedEnergy = 0;
		for (
			let index = 8000;
			index < Math.min(reference.length, exported.length) - 8000;
			index += 32
		) {
			const referenceValue = reference[index];
			const exportedValue = exported[index + lag];
			product += referenceValue * exportedValue;
			referenceEnergy += referenceValue * referenceValue;
			exportedEnergy += exportedValue * exportedValue;
		}
		const correlation = product / Math.sqrt(referenceEnergy * exportedEnergy);
		if (correlation > best.correlation) best = { lagSamples: lag, correlation };
	}
	receipt.audioAlignment = {
		lagMilliseconds: best.lagSamples / 8,
		correlation: Number(best.correlation.toFixed(6)),
		method:
			"8kHz mono normalized waveform correlation against owned narration, middle samples,100ms search. This is timeline audio offset, not lip-sync evidence.",
	};
	assert.ok(
		Math.abs(receipt.audioAlignment.lagMilliseconds) <= 40 &&
			best.correlation >= 0.85,
	);
	receipt.videoSha256 = createHash("sha256")
		.update(await readFile(videoPath))
		.digest("hex");
	assert.deepEqual(receipt.outsideRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.failure = error.stack;
	process.exitCode = 1;
} finally {
	clearInterval(timer);
	await browser?.close();
	if (server.exitCode === null) server.kill("SIGTERM");
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "export-verification.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
