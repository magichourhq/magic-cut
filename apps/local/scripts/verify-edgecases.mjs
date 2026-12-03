import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const sources = resolve(repository, "examples/owned-sources");
const output = resolve(repository, "examples/verification/edgecases");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-edgecases-"));
const baseUrl = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4173";
const origin = new URL(baseUrl).origin;
const exportOnly = process.argv.includes("--export-only");
const receiptFilename = exportOnly
	? "edgecase-export-verification.json"
	: "edgecase-verification.json";
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Synthetic owned fixtures and actual local-editor operations. This does not establish real-phone, Apple Silicon or CapCut parity.",
	checks: {},
	externalRequests: [],
	pageErrors: [],
};
await mkdir(output, { recursive: true });
let context;
let page;
let downloads = 0;

const probe = async (path) =>
	JSON.parse(
		(
			await execute("ffprobe", [
				"-v",
				"error",
				"-show_entries",
				"stream=codec_name,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels:stream_side_data=rotation:format=duration",
				"-of",
				"json",
				path,
			])
		).stdout,
	);

const openBrowser = async (url = baseUrl) => {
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
		} else {
			await route.continue();
		}
	});
	page = context.pages()[0] || (await context.newPage());
	page.setDefaultTimeout(20000);
	page.on("download", () => (downloads += 1));
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	await page.goto(url, { waitUntil: "domcontentloaded" });
};

const runCase = async (name, action) => {
	const started = performance.now();
	try {
		const details = await action();
		receipt.checks[name] = {
			status: "passed",
			elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(3)),
			...details,
		};
	} catch (error) {
		receipt.checks[name] = {
			status: "failed",
			elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(3)),
			error: error.stack,
		};
		await page
			?.screenshot({ path: resolve(output, `${name}-failure.png`) })
			.catch(() => {});
		process.exitCode = 1;
	}
	await writeFile(
		resolve(output, receiptFilename),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(`${name}: ${receipt.checks[name].status}`);
};

const snapshot = () =>
	page.evaluate(() => {
		const editor = window.__magicCut;
		return {
			projectId: editor.project.getActive().metadata.id,
			settings: editor.project.getActive().settings,
			tracks: JSON.parse(JSON.stringify(editor.scenes.getActiveScene().tracks)),
			durationTicks: editor.timeline.getTotalDuration(),
			assets: editor.media.getAssets().map((asset) => ({
				id: asset.id,
				name: asset.name,
				width: asset.width,
				height: asset.height,
				duration: asset.duration,
				fps: asset.fps,
				hasAudio: asset.hasAudio,
				bytes: asset.file.size,
			})),
		};
	});

const createProject = async (name, files) => {
	await page.goto(new URL("/projects", baseUrl).href, {
		waitUntil: "domcontentloaded",
	});
	await page.getByLabel("New project name").fill(name);
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(files.map((name) => resolve(sources, name)));
	await page.waitForFunction(
		(count) => window.__magicCut.media.getAssets().length === count,
		files.length,
	);
};

const addFiveSeconds = async (name) => {
	await page.keyboard.press("Home");
	const card = page.locator(`[title="${name}"]`).locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page.evaluate(() => {
		const editor = window.__magicCut;
		const tracks = editor.scenes.getActiveScene().tracks;
		const updates = [...tracks.overlay, tracks.main, ...tracks.audio].flatMap(
			(track) =>
				track.elements.map((element) => ({
					trackId: track.id,
					elementId: element.id,
					patch: {
						duration: Math.min(600000, element.duration),
						trimEnd: Math.max(0, element.duration - 600000),
					},
				})),
		);
		editor.timeline.updateElements({ updates });
	});
};

const saveBackup = async (filename) => {
	const pending = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const download = await pending;
	const path = resolve(output, filename);
	await download.saveAs(path);
	return path;
};

const renderSamples = async (name, fixture) => {
	const samples = [];
	for (const seconds of [0, 0.5, 1, 3, 4.9]) {
		await page.evaluate(
			(seconds) =>
				window.__magicCut.playback.seek({ time: Math.round(seconds * 120000) }),
			seconds,
		);
		await page.waitForTimeout(250);
		const pending = page.waitForEvent("download");
		const snapshotResult = await page.evaluate(() =>
			window.__magicCut.renderer.saveSnapshot(),
		);
		assert.equal(snapshotResult.success, true, snapshotResult.error);
		const download = await pending;
		const path = resolve(
			output,
			`${name}-${String(seconds).replace(".", "-")}.png`,
		);
		await download.saveAs(path);
		const bytes = await readFile(path);
		samples.push({
			seconds,
			file: path,
			sha256: createHash("sha256").update(bytes).digest("hex"),
		});
	}
	const distinctFrames = new Set(samples.map((sample) => sample.sha256)).size;
	const reference = resolve(output, `${name}-reference.png`);
	await execute("ffmpeg", [
		"-v",
		"error",
		"-y",
		"-ss",
		"3",
		"-i",
		fixture,
		"-vf",
		"scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black",
		"-frames:v",
		"1",
		reference,
	]);
	const comparison = await execute("ffmpeg", [
		"-hide_banner",
		"-i",
		samples[3].file,
		"-i",
		reference,
		"-lavfi",
		"ssim",
		"-f",
		"null",
		"-",
	]);
	const ssim = Number(comparison.stderr.match(/All:([\d.]+)/)?.[1]);
	await writeFile(
		resolve(output, `${name}-rendering.json`),
		`${JSON.stringify({ samples, reference, frameSsim: ssim, distinctFrames }, null, 2)}\n`,
	);
	assert.ok(
		distinctFrames > 1,
		"Sampled source motion should produce different rendered frames.",
	);
	assert.ok(
		ssim > 0.97,
		`Frame agreement with FFmpeg reference is ${ssim}, expected above0.97.`,
	);
	return { samples, reference, frameSsim: ssim };
};

try {
	await openBrowser();
	if (exportOnly) {
		await runCase("rotatedShortExport", async () => {
			await createProject("Synthetic rotated MP4 export", [
				"phone-rotated.mp4",
			]);
			await addFiveSeconds("phone-rotated.mp4");
			await page.evaluate(() => {
				const editor = window.__magicCut;
				const track = editor.scenes.getActiveScene().tracks.main;
				editor.timeline.updateElements({
					updates: track.elements.map((element) => ({
						trackId: track.id,
						elementId: element.id,
						patch: { duration: 240000, trimEnd: 1200000 },
					})),
				});
			});
			const started = performance.now();
			const result = await page.evaluate(async () => {
				const result = await window.__magicCut.renderer.exportProject({
					options: {
						format: "mp4",
						quality: "medium",
						includeAudio: false,
						fps: { numerator: 30, denominator: 1 },
					},
				});
				if (!result.success) return { success: false, error: result.error };
				const bytes = new Uint8Array(result.buffer);
				let binary = "";
				for (let offset = 0; offset < bytes.length; offset += 32768)
					binary += String.fromCharCode(
						...bytes.subarray(offset, offset + 32768),
					);
				return { success: true, mp4: btoa(binary) };
			});
			const exportSeconds = (performance.now() - started) / 1000;
			assert.equal(result.success, true, result.error);
			const bytes = Buffer.from(result.mp4, "base64");
			const filename = resolve(output, "rotated-short.mp4");
			await writeFile(filename, bytes);
			const exportedProbe = await probe(filename);
			assert.equal(exportedProbe.streams[0].width, 1080);
			assert.equal(exportedProbe.streams[0].height, 1920);
			assert.equal(exportedProbe.streams[0].codec_name, "h264");
			assert.ok(Math.abs(Number(exportedProbe.format.duration) - 2) < 1 / 30);
			await execute("ffmpeg", [
				"-v",
				"error",
				"-i",
				filename,
				"-f",
				"null",
				"-",
			]);
			const decoded = resolve(output, "rotated-export-1-5.png");
			const reference = resolve(output, "rotated-export-reference.png");
			await execute("ffmpeg", [
				"-v",
				"error",
				"-y",
				"-ss",
				"1.5",
				"-i",
				filename,
				"-frames:v",
				"1",
				decoded,
			]);
			await execute("ffmpeg", [
				"-v",
				"error",
				"-y",
				"-ss",
				"1.5",
				"-i",
				resolve(sources, "phone-rotated.mp4"),
				"-vf",
				"scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black",
				"-frames:v",
				"1",
				reference,
			]);
			const comparison = await execute("ffmpeg", [
				"-hide_banner",
				"-i",
				decoded,
				"-i",
				reference,
				"-lavfi",
				"ssim",
				"-f",
				"null",
				"-",
			]);
			const frameSsim = Number(comparison.stderr.match(/All:([\d.]+)/)?.[1]);
			assert.ok(
				frameSsim > 0.97,
				`Exported rotated frame agreement is ${frameSsim}.`,
			);
			const frames = await execute("ffmpeg", [
				"-v",
				"error",
				"-i",
				filename,
				"-vf",
				"select='eq(n,0)+eq(n,45)'",
				"-fps_mode",
				"vfr",
				"-f",
				"framemd5",
				"-",
			]);
			const frameHashes = frames.stdout
				.split("\n")
				.filter((line) => line.startsWith("0,"))
				.map((line) => line.split(",").at(-1).trim());
			assert.equal(frameHashes.length, 2);
			assert.notEqual(
				frameHashes[0],
				frameHashes[1],
				"Exported motion must not freeze on one texture.",
			);
			return {
				filename,
				bytes: bytes.length,
				sha256: createHash("sha256").update(bytes).digest("hex"),
				exportedProbe,
				exportSeconds,
				decoded,
				reference,
				frameSsim,
				frameHashes,
			};
		});
	} else {
		await runCase("syntheticVfr", async () => {
			const filename = resolve(sources, "phone-vfr.mp4");
			const sourceProbe = await probe(filename);
			const packets = JSON.parse(
				(
					await execute("ffprobe", [
						"-v",
						"error",
						"-select_streams",
						"v:0",
						"-show_entries",
						"packet=pts_time",
						"-of",
						"json",
						filename,
					])
				).stdout,
			).packets;
			const times = packets
				.map((packet) => Number(packet.pts_time))
				.sort((first, second) => first - second);
			const intervals = [
				...new Set(
					times
						.slice(1)
						.map((time, index) => Number((time - times[index]).toFixed(5))),
				),
			];
			assert.ok(
				intervals.length >= 2,
				"Fixture must have variable frame intervals.",
			);
			await createProject("Synthetic VFR verification", ["phone-vfr.mp4"]);
			const imported = (await snapshot()).assets[0];
			assert.equal(imported.width, 720);
			assert.equal(imported.height, 1280);
			assert.ok(
				Math.abs(imported.duration - Number(sourceProbe.format.duration)) <
					0.05,
			);
			await addFiveSeconds("phone-vfr.mp4");
			const rendering = await renderSamples("vfr", filename);
			return {
				sourceProbe,
				distinctFrameIntervals: intervals,
				imported,
				...rendering,
			};
		});

		await runCase("syntheticRotated", async () => {
			const filename = resolve(sources, "phone-rotated.mp4");
			const sourceProbe = await probe(filename);
			assert.equal(sourceProbe.streams[0].side_data_list[0].rotation, 90);
			await createProject("Synthetic rotated verification", [
				"phone-rotated.mp4",
			]);
			const imported = (await snapshot()).assets[0];
			assert.equal(imported.width, 1280);
			assert.equal(imported.height, 720);
			await addFiveSeconds("phone-rotated.mp4");
			const rendering = await renderSamples("rotated", filename);
			return { sourceProbe, imported, ...rendering };
		});

		await runCase("cancelledExport", async () => {
			const beforeDownloads = downloads;
			await page.getByRole("button", { name: "Export", exact: true }).click();
			await page
				.getByRole("button", { name: "Export", exact: true })
				.last()
				.click();
			await page.getByRole("button", { name: "Cancel", exact: true }).waitFor();
			await page.waitForFunction(
				() => window.__magicCut.project.getExportState().progress > 0.05,
			);
			const progressBeforeCancel = await page.evaluate(
				() => window.__magicCut.project.getExportState().progress,
			);
			await page.getByRole("button", { name: "Cancel", exact: true }).click();
			await page.waitForFunction(
				() => !window.__magicCut.project.getExportState().isExporting,
			);
			await page.waitForTimeout(300);
			assert.equal(
				downloads,
				beforeDownloads,
				"Cancelled export must not download a completed file.",
			);
			await page.keyboard.press("Escape");
			return {
				progressBeforeCancel,
				completedFileDownloads: downloads - beforeDownloads,
			};
		});

		await createProject("Synthetic mixed-audio recovery", [
			"phone-audio-48k.mp4",
			"voiceover.wav",
			"music.wav",
		]);
		await addFiveSeconds("phone-audio-48k.mp4");
		await addFiveSeconds("voiceover.wav");
		await addFiveSeconds("music.wav");
		await runCase("mixedAudioSampleRates", async () => {
			const result = await page.evaluate(
				async (modulePath) => {
					const editor = window.__magicCut;
					const { createTimelineAudioBuffer } = await import(modulePath);
					const audioContext = new AudioContext({ sampleRate: 44100 });
					const tracks = editor.scenes.getActiveScene().tracks;
					const mediaAssets = editor.media.getAssets();
					const summarize = (buffer) =>
						buffer
							? {
									sampleRate: buffer.sampleRate,
									channels: buffer.numberOfChannels,
									duration: buffer.duration,
									channelRms: Array.from(
										{ length: buffer.numberOfChannels },
										(_, channel) => {
											const samples = buffer.getChannelData(channel);
											let squares = 0;
											for (const sample of samples) squares += sample * sample;
											return Math.sqrt(squares / samples.length);
										},
									),
								}
							: null;
					try {
						const separate = [];
						for (const asset of mediaAssets) {
							const filterTrack = (track) => ({
								...track,
								elements: track.elements.filter(
									(element) => element.mediaId === asset.id,
								),
							});
							const sourceTracks = {
								main: filterTrack(tracks.main),
								overlay: tracks.overlay.map(filterTrack),
								audio: tracks.audio.map(filterTrack),
							};
							const buffer = await createTimelineAudioBuffer({
								tracks: sourceTracks,
								mediaAssets,
								duration: 600000,
								audioContext,
							});
							separate.push({ name: asset.name, buffer: summarize(buffer) });
						}
						const mixed = await createTimelineAudioBuffer({
							tracks,
							mediaAssets,
							duration: 600000,
							audioContext,
						});
						return { separate, mixed: summarize(mixed) };
					} finally {
						await audioContext.close();
					}
				},
				`/@fs${resolve(repository, "apps/web/src/media/audio.ts")}`,
			);
			for (const source of result.separate) {
				assert.ok(source.buffer, `${source.name} must be audible.`);
				assert.ok(
					source.buffer.channelRms.every((value) => value > 0.001),
					`${source.name} must contain decoded audio.`,
				);
				assert.equal(source.buffer.sampleRate, 44100);
			}
			assert.equal(result.mixed.channels, 2);
			assert.equal(result.mixed.duration, 5);
			assert.ok(result.mixed.channelRms.every((value) => value > 0.001));
			return { fixtureSampleRates: [22050, 44100, 48000], ...result };
		});

		await runCase("missingSourceAndBackupRestore", async () => {
			await page.evaluate(() => window.__magicCut.save.flush());
			const before = await snapshot();
			const backup = await saveBackup("edgecase-recovery.magiccut");
			const missing = before.assets.find(
				(asset) => asset.name === "phone-audio-48k.mp4",
			);
			await page.evaluate(
				async ({ projectId, mediaId }) => {
					const root = await navigator.storage.getDirectory();
					const directory = await root.getDirectoryHandle(
						`media-files-${projectId}`,
					);
					await directory.removeEntry(mediaId);
				},
				{ projectId: before.projectId, mediaId: missing.id },
			);
			await page.reload({ waitUntil: "domcontentloaded" });
			await page
				.getByRole("alert")
				.filter({ hasText: "Source media is missing." })
				.waitFor();
			const beforeDownloads = downloads;
			const result = await page.evaluate(() =>
				window.__magicCut.renderer.exportProject({
					options: { format: "mp4", quality: "medium", includeAudio: true },
				}),
			);
			assert.equal(result.success, false);
			assert.match(result.error, /phone-audio-48k/);
			assert.equal(downloads, beforeDownloads);
			const previousUrl = page.url();
			await page
				.getByLabel("Open a Magic Cut project file")
				.setInputFiles(backup);
			await page.waitForURL((url) => url.href !== previousUrl, {
				timeout: 60000,
			});
			await page.waitForFunction(
				() => window.__magicCut.media.getAssets().length === 3,
			);
			const restored = await snapshot();
			assert.deepEqual(restored.tracks, before.tracks);
			assert.equal(
				await page
					.getByRole("alert")
					.filter({ hasText: "Source media is missing." })
					.count(),
				0,
			);
			return {
				missingName: missing.name,
				exportError: result.error,
				completedFileDownloads: 0,
				portableBackup: backup,
				restoredAssets: restored.assets,
			};
		});

		await runCase("mediaMetadataAfterReload", async () => {
			const before = await snapshot();
			await page.evaluate(() => window.__magicCut.save.flush());
			await page.reload({ waitUntil: "domcontentloaded" });
			await page.waitForFunction(
				() => window.__magicCut.media.getAssets().length === 3,
			);
			const after = await snapshot();
			const video = after.assets.find(
				(asset) => asset.name === "phone-audio-48k.mp4",
			);
			assert.equal(
				video.hasAudio,
				true,
				"Video source audio metadata must survive reload.",
			);
			assert.equal(
				video.fps,
				30,
				"Video frame-rate metadata must survive reload.",
			);
			assert.deepEqual(after.tracks, before.tracks);
			return { before: before.assets, after: after.assets };
		});

		await runCase("interruptedRendererRecovery", async () => {
			await page.evaluate(() => window.__magicCut.save.flush());
			const committed = await snapshot();
			const savedUrl = page.url();
			const session = await context.newCDPSession(page);
			const crashed = page.waitForEvent("crash");
			void session.send("Page.crash").catch(() => {});
			await crashed;
			await context.close();
			await openBrowser(savedUrl);
			await page.waitForFunction(
				() => window.__magicCut?.media.getAssets().length === 3,
			);
			const restored = await snapshot();
			assert.deepEqual(restored.tracks, committed.tracks);
			assert.equal(restored.durationTicks, committed.durationTicks);
			assert.equal(restored.projectId, committed.projectId);
			return {
				interruption:
					"Renderer process crashed via Chrome DevTools, browser restarted with the same isolated profile.",
				durationTicks: restored.durationTicks,
				sources: restored.assets.length,
			};
		});
	}
} catch (error) {
	receipt.failure = error.stack;
	process.exitCode = 1;
} finally {
	receipt.finishedAt = new Date().toISOString();
	if (receipt.externalRequests.length > 0 || receipt.pageErrors.length > 0)
		process.exitCode = 1;
	await writeFile(
		resolve(output, receiptFilename),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
	await context?.close();
	await rm(profile, { recursive: true, force: true });
}
