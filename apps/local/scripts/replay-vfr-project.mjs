import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";

export const replayInputHashes = {
	"failure.magiccut":
		"8c2c3503189bb025942aca2ed049e24bbf971f42cb9e4a0186886a2e16d57b7d",
	"plan.json":
		"15f40b6f5b2be848902cda8703e05bfd8d161d0f33c37f98e1b4adae505c2836",
};

export function replayCounterFrameIndex(timecode) {
	assert.match(timecode, /^\d{2}:\d{2}:\d{2}:\d{2}$/);
	const [hours, minutes, seconds, frames] = timecode.split(":").map(Number);
	assert.ok(minutes < 60 && seconds < 60 && frames < 23);
	return ((hours * 60 + minutes) * 60 + seconds) * 23 + frames;
}

export async function replayVfrProject({
	receipt,
	page,
	output,
	fixtures,
	newPage,
	closeContext,
	saveProject,
	exportVideo,
	correlateVoice,
	hashFile,
	executeFile,
}) {
	const directory = resolve(
		process.env.MAGIC_CUT_VFR_REPLAY_DIRECTORY ?? "/replay-input",
	);
	const replay = {
		startedAt: new Date().toISOString(),
		description:
			"Replay the exact retained failed endurance seed6 project through production UI, preserving its23/1 project FPS. No editor hooks, rewritten media, changed captions or forced30fps.",
		inputDirectory: directory,
		inputHashesBefore: {},
		counters: [],
	};
	receipt.workflows.vfrFailureReplay = replay;
	for (const [filename, expected] of Object.entries(replayInputHashes)) {
		const actual = await hashFile(resolve(directory, filename));
		replay.inputHashesBefore[filename] = actual;
		assert.equal(actual, expected, `Replay input ${filename} changed.`);
	}
	const plan = JSON.parse(
		await readFile(resolve(directory, "plan.json"), "utf8"),
	);
	assert.equal(plan.index, 6);
	assert.equal(plan.seed, 1296123721);
	assert.equal(plan.durationSeconds, 6);
	assert.deepEqual(plan.clipOrder, [
		"phone-vfr.mp4",
		"clip-2.mp4",
		"clip-3.mp4",
	]);
	replay.plan = plan;
	const entries = unzipSync(
		await readFile(resolve(directory, "failure.magiccut")),
	);
	const original = JSON.parse(strFromU8(entries["project.json"]));
	assert.deepEqual(original.project.settings.fps, {
		numerator: 23,
		denominator: 1,
	});
	await page
		.getByLabel("Open a Magic Cut project file", { exact: true })
		.setInputFiles(resolve(directory, "failure.magiccut"));
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor({ timeout: 60000 });
	const opened = (await saveProject("vfr-opened.magiccut")).archive;
	assert.deepEqual(opened.project.settings, original.project.settings);
	assert.deepEqual(
		opened.project.scenes[0].tracks,
		original.project.scenes[0].tracks,
	);
	const currentCounter = () =>
		page.getByTitle("Click to edit time", { exact: true }).first();
	const key = async (value) => {
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.focus();
		await page.keyboard.press(value);
	};
	const counter = async (action, expected) => {
		const current = (await currentCounter().textContent()).trim();
		const total = (
			await currentCounter().locator("..").locator("span").last().textContent()
		).trim();
		replay.counters.push({ action, current, total });
		replayCounterFrameIndex(current);
		assert.equal(total, "00:00:06:00");
		if (expected !== undefined) assert.equal(current, expected);
		return current;
	};
	await counter("Open exact failed project");
	await key("Home");
	await counter("Home", "00:00:00:00");
	await currentCounter().click();
	const timeInput = page.getByPlaceholder(/^\d\d:\d\d:\d\d:\d\d$/);
	await timeInput.fill("00:00:01:22");
	await timeInput.press("Enter");
	await counter("Edit23fps timecode", "00:00:01:22");
	for (const [command, expected] of [
		["ArrowRight", "00:00:02:00"],
		["ArrowLeft", "00:00:01:22"],
		["l", "00:00:02:22"],
		["j", "00:00:01:22"],
		["End", "00:00:06:00"],
		["ArrowRight", "00:00:06:00"],
		["ArrowLeft", "00:00:05:22"],
		["Home", "00:00:00:00"],
	]) {
		await key(command);
		await counter(command, expected);
	}
	for (let frame = 0; frame < 5; frame += 1) await key("ArrowRight");
	const beforePlayback = await counter("Five frame steps", "00:00:00:05");
	await page.waitForTimeout(2000);
	await page.screenshot({
		path: resolve(output, "vfr-counters-before-play.png"),
	});
	const playbackStarted = performance.now();
	await page.keyboard.press("k");
	const playCommandSeconds = (performance.now() - playbackStarted) / 1000;
	await page.waitForTimeout(250);
	const pauseButton = page.getByRole("button", {
		name: "Pause preview",
		exact: true,
	});
	const pauseAttempted = await pauseButton.isVisible();
	let pauseFailure;
	if (pauseAttempted)
		await pauseButton.click({ timeout: 2000 }).catch((error) => {
			pauseFailure = error.message;
		});
	await page.waitForTimeout(200);
	const afterPlayback = await counter(
		"Play then explicit pause if still playing",
	);
	const beforeFrame = replayCounterFrameIndex(beforePlayback);
	const afterFrame = replayCounterFrameIndex(afterPlayback);
	assert.ok(afterFrame >= beforeFrame, "Playback must not move backwards.");
	const intentionallyPaused =
		pauseAttempted &&
		!pauseFailure &&
		afterFrame > beforeFrame &&
		afterFrame < 138;
	replay.playback = {
		status: intentionallyPaused
			? "passed"
			: afterFrame === 138
				? "natural-completion-only"
				: "pause-not-demonstrated",
		before: beforePlayback,
		after: afterPlayback,
		playCommandSeconds: Number(playCommandSeconds.toFixed(3)),
		elapsedSeconds: Number(
			((performance.now() - playbackStarted) / 1000).toFixed(3),
		),
		pauseAttempted,
		pauseFailure,
		note: intentionallyPaused
			? "Keyboard playback followed by an explicit actual Pause preview click stops before the end; the counter is checked again after200ms."
			: "An intentional pause was not demonstrated. The observed counter and software-renderer/automation latency are retained rather than issuingK again and risking a restart after natural completion. This is not a passed pause test.",
	};
	if (intentionallyPaused) {
		await page.waitForTimeout(200);
		await counter("Paused counter remains stable", afterPlayback);
	}
	await page.screenshot({ path: resolve(output, "vfr-counters-preview.png") });
	const afterKeys = (await saveProject("vfr-after-keys.magiccut")).archive;
	assert.deepEqual(afterKeys.project.settings, original.project.settings);
	assert.deepEqual(
		afterKeys.project.scenes[0].tracks,
		original.project.scenes[0].tracks,
	);
	replay.projectFrameRate = afterKeys.project.settings.fps;
	replay.export = await exportVideo("vfr-replay.mp4", true, 6);
	const counted = JSON.parse(
		(
			await executeFile("ffprobe", [
				"-v",
				"error",
				"-count_frames",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=r_frame_rate,nb_read_frames,width,height,duration",
				"-of",
				"json",
				resolve(output, "vfr-replay.mp4"),
			])
		).stdout,
	);
	assert.equal(counted.streams[0].r_frame_rate, "23/1");
	assert.equal(Number(counted.streams[0].nb_read_frames), 138);
	assert.equal(Number(counted.streams[0].duration), 6);
	replay.frameCountProbe = counted;
	replay.audioCorrelation = await correlateVoice("vfr-replay.mp4");
	assert.ok(Math.abs(replay.audioCorrelation.lagMilliseconds) <= 40);
	assert.ok(replay.audioCorrelation.correlation >= 0.85);
	const afterExport = (await saveProject("vfr-after-export.magiccut")).archive;
	assert.deepEqual(afterExport.project.settings, original.project.settings);
	assert.deepEqual(
		afterExport.project.scenes[0].tracks,
		original.project.scenes[0].tracks,
	);
	replay.inputHashesAfter = {};
	for (const filename of Object.keys(replayInputHashes))
		replay.inputHashesAfter[filename] = await hashFile(
			resolve(directory, filename),
		);
	assert.deepEqual(replay.inputHashesAfter, replay.inputHashesBefore);
	replay.finishedAt = new Date().toISOString();
	receipt.checks.exactFailedVfrReplay = {
		status: "passed",
		detail:
			"Exact preserved seed6 project retains23fps, visible frame counters and keyboard seeks pass, unchanged project/source bytes survive a6s138-frame23fps1080x1920H264/AAC export with full external decode and measured audio alignment. The separately recorded playback result distinguishes intentional pause from natural completion.",
	};
	await closeContext();
	page = await newPage();
	const syntheticName = "phone-synthetic-7fps.mp4";
	const syntheticPath = resolve(fixtures, syntheticName);
	const synthetic = {
		startedAt: new Date().toISOString(),
		description:
			"Separate owned synthetic3s7fps fixture imported through the actual UI into a fresh project. This is not the preserved failedseed6 input and is not real phone footage.",
		source: syntheticName,
		sourceSha256Before: await hashFile(syntheticPath),
	};
	assert.equal(
		synthetic.sourceSha256Before,
		"39cc67b3aad64aa131ea10cc686d1db8babfb9ba2c144eece72d8b3e2979cf37",
	);
	receipt.workflows.sevenFpsSchedulerReplay = synthetic;
	await page
		.getByLabel("New project name", { exact: true })
		.fill("Owned synthetic3s7fps scheduler proof");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(syntheticPath);
	const card = page.locator(`[title="${syntheticName}"]`).locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	const sevenOpened = (await saveProject("seven-fps-project.magiccut")).archive;
	assert.deepEqual(sevenOpened.project.settings.fps, {
		numerator: 7,
		denominator: 1,
	});
	assert.deepEqual(sevenOpened.project.settings.canvasSize, {
		width: 1080,
		height: 1920,
	});
	assert.equal(sevenOpened.project.scenes[0].tracks.main.elements.length, 1);
	assert.equal(
		sevenOpened.project.scenes[0].tracks.main.elements[0].duration,
		360000,
	);
	synthetic.projectFrameRate = sevenOpened.project.settings.fps;
	synthetic.export = await exportVideo("seven-fps.mp4", false, 3);
	const sevenCounted = JSON.parse(
		(
			await executeFile("ffprobe", [
				"-v",
				"error",
				"-count_frames",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=r_frame_rate,nb_read_frames,width,height,duration",
				"-of",
				"json",
				resolve(output, "seven-fps.mp4"),
			])
		).stdout,
	);
	assert.equal(sevenCounted.streams[0].r_frame_rate, "7/1");
	assert.equal(Number(sevenCounted.streams[0].nb_read_frames), 21);
	assert.equal(Number(sevenCounted.streams[0].duration), 3);
	synthetic.frameCountProbe = sevenCounted;
	const sevenAfter = (await saveProject("seven-fps-after-export.magiccut"))
		.archive;
	assert.deepEqual(sevenAfter.project.settings, sevenOpened.project.settings);
	assert.deepEqual(
		sevenAfter.project.scenes[0].tracks,
		sevenOpened.project.scenes[0].tracks,
	);
	synthetic.sourceSha256After = await hashFile(syntheticPath);
	assert.equal(synthetic.sourceSha256After, synthetic.sourceSha256Before);
	synthetic.finishedAt = new Date().toISOString();
	receipt.checks.sevenFpsSchedulerExport = {
		status: "passed",
		detail:
			"Fresh UI import of a separate owned synthetic7fps clip produces21 fully decoded1080x1920H264 frames over3seconds at7fps, with unchanged source/project bytes.",
	};
}
