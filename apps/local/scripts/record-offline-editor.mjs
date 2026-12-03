import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

export async function recordOfflineEditor({
	receipt,
	page,
	output,
	packageDirectory,
	closeContext,
	saveProject,
	hashFile,
	executeFile,
}) {
	const directory = resolve(output, "magic-cut-recording");
	await mkdir(directory, { recursive: true });
	const actions = [];
	const capture = {
		description:
			"Continuous real Magic Cut production UI in an OS-network-none container. Project preparation is outside the retained contiguous60second excerpt; raw capture and preparation timings are retained. No speedups, cuts inside the excerpt, slides or fake UI. Silent browser capture, not application audio. Magic Cut only; CapCut comparison remains blocked on desktop access.",
		actions,
	};
	receipt.workflows.screenRecording = capture;
	const video = page.video();
	assert.ok(
		video,
		"Browser video capture must be enabled before opening the page.",
	);
	let started = performance.now();
	const at = async (seconds, description, action) => {
		const delay = seconds * 1000 - (performance.now() - started);
		if (delay > 0) await page.waitForTimeout(delay);
		const actionStarted = performance.now();
		const timing = {
			description,
			scheduledSecond: seconds,
			actualStartSecond: Number(((actionStarted - started) / 1000).toFixed(3)),
		};
		actions.push(timing);
		try {
			await action();
		} catch (error) {
			timing.failure = error.stack ?? String(error);
			throw error;
		} finally {
			timing.actualEndSecond = Number(
				((performance.now() - started) / 1000).toFixed(3),
			);
		}
	};
	const key = async (value) => {
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.focus();
		await page.keyboard.press(value);
	};
	const clip = (name) =>
		page
			.getByRole("region", { name: "Timeline", exact: true })
			.getByRole("button")
			.filter({ hasText: name })
			.first();
	const seek = async (timecode) => {
		await page
			.getByTitle("Click to edit time", { exact: true })
			.first()
			.click();
		const input = page.getByPlaceholder(/^\d\d:\d\d:\d\d:\d\d$/);
		await input.fill(timecode);
		await input.press("Enter");
	};
	const timecode = (seconds) => {
		const frames = Math.round(seconds * 30);
		return `${String(Math.floor(frames / 108000)).padStart(2, "0")}:${String(Math.floor(frames / 1800) % 60).padStart(2, "0")}:${String(Math.floor(frames / 30) % 60).padStart(2, "0")}:${String(frames % 30).padStart(2, "0")}`;
	};
	let initial;
	let panel;
	const editedCaption = "Every good\nstory.";
	await at(
		0,
		"Open the actual packaged30second sample project from fresh browser storage",
		async () => {
			await page
				.getByLabel("Open a Magic Cut project file", { exact: true })
				.setInputFiles(
					resolve(packageDirectory, "example/MagicCut-thirty-seconds.magiccut"),
				);
			await page
				.getByRole("button", { name: "Save project file", exact: true })
				.waitFor({ timeout: 60000 });
			initial = (
				await saveProject(resolve(directory, "opened-sample.magiccut"))
			).archive;
			assert.equal(initial.project.scenes[0].tracks.main.elements.length, 3);
			await page
				.locator('[aria-label="Timeline zoom"]')
				.getByRole("slider")
				.focus();
			await page.keyboard.press("Home");
			const first = [...initial.project.scenes[0].tracks.main.elements].sort(
				(left, right) => left.startTime - right.startTime,
			)[0];
			await clip(first.name).click();
			await seek("00:00:00:24");
			await page.waitForTimeout(1500);
			await page.screenshot({
				path: resolve(directory, "prepared-editor.png"),
			});
		},
	);
	capture.preparation = actions.splice(0);
	capture.preparationSeconds = Number(
		((performance.now() - started) / 1000).toFixed(3),
	);
	started = performance.now();
	await at(
		3,
		"Seek and split an owned clip at5seconds, show four timeline clips, then undo",
		async () => {
			const first = [...initial.project.scenes[0].tracks.main.elements].sort(
				(left, right) => left.startTime - right.startTime,
			)[0];
			await clip(first.name).click();
			await seek(timecode((first.startTime + first.duration / 2) / 120000));
			await key("s");
			const timelineClips = page
				.getByRole("region", { name: "Timeline", exact: true })
				.getByRole("button")
				.filter({ hasText: /clip-[123]\.mp4/ });
			await timelineClips.nth(3).waitFor();
			assert.equal(await timelineClips.count(), 4);
			await key("Control+z");
			await timelineClips.nth(3).waitFor({ state: "detached" });
			assert.equal(await timelineClips.count(), 3);
		},
	);
	await at(
		10,
		"Edit actual caption text, timing, size and color, and enable legible track backing",
		async () => {
			await page.getByRole("tab", { name: "Captions", exact: true }).click();
			panel = page.locator('div[aria-label="Captions"]');
			await panel.getByLabel("Dark caption backing", { exact: true }).check();
			const cue = panel.locator("details").first();
			await cue.locator("summary").click();
			const text = cue.getByLabel("Text", { exact: true });
			await text.fill("");
			await text.pressSequentially(editedCaption, {
				delay: 20,
			});
			await cue.getByLabel("Start (seconds)", { exact: true }).fill("0.3");
			await cue.getByLabel("End (seconds)", { exact: true }).fill("1.6");
			await cue.getByLabel("Size", { exact: true }).fill("5.0");
			await cue.getByLabel("Color", { exact: true }).fill("#a7f3d0");
			assert.ok(
				await cue.locator("form").evaluate((form) => form.checkValidity()),
			);
			await cue.getByRole("button", { name: "Apply", exact: true }).click();
		},
	);
	await at(20, "Show the edited caption in the actual preview", async () => {
		const cue = panel.locator("details").first();
		if ((await cue.getAttribute("open")) === null)
			await cue.locator("summary").click();
		await cue
			.getByRole("button", { name: "Show in preview", exact: true })
			.click();
		await page.waitForTimeout(300);
		await page.screenshot({ path: resolve(directory, "edited-caption.png") });
	});
	await at(
		28,
		"Trim the final clip at27seconds and undo without altering sources",
		async () => {
			const last = [...initial.project.scenes[0].tracks.main.elements]
				.sort((left, right) => left.startTime - right.startTime)
				.at(-1);
			await clip(last.name).click();
			await seek(timecode((last.startTime + last.duration) / 120000 - 3));
			await key("w");
			const trimmed = (
				await saveProject(resolve(directory, "trimmed.magiccut"))
			).archive;
			assert.equal(
				trimmed.project.scenes[0].tracks.main.elements.find(
					(element) => element.id === last.id,
				).duration,
				last.duration - 3 * 120000,
			);
			await key("Control+z");
		},
	);
	await at(
		40,
		"Save a portable edited project and real SRT through their UI buttons",
		async () => {
			const saved = (
				await saveProject(
					resolve(directory, "recording-edited-project.magiccut"),
				)
			).archive;
			const cues = saved.project.scenes[0].tracks.overlay.flatMap(
				(track) => track.elements,
			);
			const editedCue = cues.find(
				(cue) => cue.params.content === editedCaption,
			);
			assert.ok(editedCue);
			assert.equal(editedCue.params.fontSize, 5);
			assert.equal(editedCue.params.color, "#a7f3d0");
			assert.equal(editedCue.startTime, 36000);
			assert.equal(editedCue.duration, 156000);
			assert.ok(cues.every((cue) => cue.params["background.enabled"] === true));
			assert.deepEqual(
				saved.project.scenes[0].tracks.main,
				initial.project.scenes[0].tracks.main,
			);
			assert.deepEqual(
				saved.project.scenes[0].tracks.audio,
				initial.project.scenes[0].tracks.audio,
			);
			const pending = page.waitForEvent("download");
			await panel
				.getByRole("button", { name: "Export SRT", exact: true })
				.click();
			await (
				await pending
			).saveAs(resolve(directory, "recording-captions.srt"));
		},
	);
	await at(
		50,
		"Finish with actual keyboard playback; capture remains continuous",
		async () => {
			await key("Home");
			await key("k");
		},
	);
	await page.waitForTimeout(Math.max(0, 64000 - (performance.now() - started)));
	await closeContext();
	const rawPath = resolve(directory, "continuous-browser-capture.webm");
	await video.saveAs(rawPath);
	const rawProbe = JSON.parse(
		(
			await executeFile("ffprobe", [
				"-v",
				"error",
				"-show_entries",
				"format=duration",
				"-of",
				"json",
				rawPath,
			])
		).stdout,
	);
	capture.rawDurationSeconds = Number(rawProbe.format.duration);
	capture.retainedStartSecond = Number(
		Math.max(0, capture.rawDurationSeconds - 64).toFixed(3),
	);
	assert.ok(capture.rawDurationSeconds >= 64);
	const finishedPath = resolve(directory, "Magic-Cut-one-minute.mp4");
	await executeFile("ffmpeg", [
		"-v",
		"error",
		"-nostdin",
		"-threads",
		"1",
		"-ss",
		String(capture.retainedStartSecond),
		"-i",
		rawPath,
		"-t",
		"60",
		"-an",
		"-r",
		"30",
		"-c:v",
		"libx264",
		"-preset",
		"veryfast",
		"-crf",
		"20",
		"-threads",
		"1",
		"-pix_fmt",
		"yuv420p",
		"-movflags",
		"+faststart",
		"-y",
		finishedPath,
	]);
	const { stdout } = await executeFile("ffprobe", [
		"-v",
		"error",
		"-show_entries",
		"stream=codec_name,width,height,duration:format=duration",
		"-of",
		"json",
		finishedPath,
	]);
	const probe = JSON.parse(stdout);
	assert.equal(probe.streams[0].codec_name, "h264");
	assert.ok(Math.abs(Number(probe.format.duration) - 60) <= 1 / 30 + 0.001);
	assert.ok(
		actions.find((action) => action.scheduledSecond === 40).actualEndSecond <
			56,
		"Critical actions must complete inside the retained minute.",
	);
	Object.assign(capture, {
		probe,
		output: "magic-cut-recording/Magic-Cut-one-minute.mp4",
		sha256: await hashFile(finishedPath),
		rawSha256: await hashFile(rawPath),
	});
	receipt.checks.continuousActualUiRecording = {
		status: "passed",
		detail:
			"Actual UI split/undo, caption edits/backing, preview playback, trim/undo, portable save and SRT recorded in a60secondH264 screen recording.",
	};
}
