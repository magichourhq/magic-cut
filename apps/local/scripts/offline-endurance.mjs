import assert from "node:assert/strict";
import {
	mkdir,
	readFile,
	readdir,
	rename,
	rm,
	statfs,
	writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";

const permutations = [
	[0, 1, 2],
	[2, 0, 1],
	[1, 2, 0],
	[2, 1, 0],
	[0, 2, 1],
	[1, 0, 2],
];
const sourceProfiles = [
	["clip-1.mp4", "clip-2.mp4", "clip-3.mp4"],
	["phone-vfr.mp4", "clip-2.mp4", "clip-3.mp4"],
	["clip-1.mp4", "phone-rotated.mp4", "clip-3.mp4"],
	["clip-1.mp4", "clip-2.mp4", "phone-audio-48k.mp4"],
];

export function getEnduranceMinimumFreeBytes(value = 110) {
	const minimumGiB = Number(value);
	const bytes = minimumGiB * 1024 ** 3;
	assert.ok(
		Number.isInteger(minimumGiB) &&
			minimumGiB >= 100 &&
			Number.isSafeInteger(bytes),
		"The endurance disk reserve must be an integer of at least 100 GiB.",
	);
	return bytes;
}

export function createCasePlan(index, seed, smoke = false) {
	assert.ok(Number.isSafeInteger(index) && index >= 0);
	let state = (seed ^ Math.imul(index + 1, 2654435761)) >>> 0;
	const next = () => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return state >>> 0;
	};
	const fullLength = !smoke && (index + 1) % 12 === 0;
	const profileIndex = Math.floor(index / 6) % sourceProfiles.length;
	const profile = sourceProfiles[profileIndex].map((name) =>
		fullLength && name === "phone-audio-48k.mp4" ? "clip-3.mp4" : name,
	);
	const clipOrder = permutations[index % permutations.length].map(
		(position) => profile[position],
	);
	const clipSeconds = clipOrder.map(() => (fullLength ? 10 : 1 + (next() % 2)));
	return {
		index,
		seed: seed >>> 0,
		derivedSeed: (seed ^ Math.imul(index + 1, 2654435761)) >>> 0,
		fullLength,
		clipOrder,
		clipSeconds,
		durationSeconds: clipSeconds.reduce((sum, value) => sum + value, 0),
		frame: { width: 1080, height: 1920, seekFrame: 1 + (next() % 25) },
		crop: index % 2 ? "fill" : "fit",
		positionX: ((next() % 5) - 2) * 40,
		positionY: ((next() % 5) - 2) * 60,
		scale: [1, 1.15, 1.3, 1.5][next() % 4],
		captionText: [
			"Make the cut.",
			"Stay local.",
			"Small moment.",
			"Your story.",
		][index % 4],
		captionSize: [4.5, 5, 5.5, 6][next() % 4],
		captionColor: ["#ffffff", "#ffe170", "#a7f3d0", "#ddd6fe"][next() % 4],
		musicGainDb: [-12, -15, -18, -21, -24][next() % 5],
		fadeSeconds: [0.1, 0.2, 0.3, 0.4][next() % 4],
		undoRedoCycles: 1 + (next() % 4),
		autoCaption: index % 6 === 0 || fullLength,
		invariants: [
			"Original embedded source SHA256",
			"Exact vertical canvas and duration",
			"Three disjoint main clips",
			"Transform values",
			"Caption text/timing/style and dark backing",
			"Audio gain and volume animation",
			"Repeated undo/redo exact track restoration",
			"Fresh-storage portable reopen exact tracks",
			"External H264/AAC decode and timing",
			"No external application requests",
		],
	};
}

export function getResumeCaseIndex(receipts, seed, packageIdentity) {
	const cases = new Map();
	for (const receipt of receipts) {
		const index = receipt.plan?.index;
		assert.ok(
			Number.isSafeInteger(index) && index >= 0,
			"Invalid saved case index.",
		);
		assert.equal(
			receipt.plan.seed,
			seed,
			"Use a separate results directory for a different endurance seed.",
		);
		assert.deepEqual(
			receipt.packageIdentity,
			packageIdentity,
			"Use a separate results directory for a different immutable package.",
		);
		assert.ok(
			["passed", "failed"].includes(receipt.status),
			"Invalid saved case status.",
		);
		assert.ok(!cases.has(index), "Duplicate saved case index.");
		cases.set(index, receipt);
	}
	let index = 0;
	while (cases.get(index)?.status === "passed") index += 1;
	return index;
}

export function captionTextForCase(plan) {
	return `#${plan.index}\n${plan.captionText}`;
}

export function captionPositionYForCase(plan) {
	return plan.autoCaption ? -650 : 734;
}

export function getKeyboardPreviewStatus({
	events,
	beforePlay,
	afterPlay,
	afterStability,
	paused,
}) {
	const [start, pause] = events;
	if (
		events.length === 2 &&
		events.every((event) => event.trusted && !event.repeat) &&
		start.before.playback === "paused" &&
		pause.before.playback === "playing" &&
		pause.before.timecode > beforePlay &&
		pause.before.timecode < pause.before.total &&
		afterPlay > beforePlay &&
		afterPlay < pause.before.total &&
		afterPlay === afterStability &&
		paused
	)
		return "passed";
	if (
		pause?.before.playback === "paused" &&
		pause.before.timecode === pause.before.total
	)
		return "natural-completion-only";
	return "pause-not-demonstrated";
}

export function observeKeyboardPreview(marker) {
	let observed = 0;
	const observe = (event) => {
		if (event.key.toLowerCase() !== "k") return;
		const counter = document.querySelector(
			'button[title="Click to edit time"]',
		);
		console.debug(
			marker,
			JSON.stringify({
				captureTime: performance.now(),
				eventTimeStamp: event.timeStamp,
				capturedAt: new Date().toISOString(),
				trusted: event.isTrusted,
				repeat: event.repeat,
				before: {
					timecode: counter?.textContent?.trim(),
					total: counter?.parentElement
						?.querySelector("span:last-child")
						?.textContent?.trim(),
					playback: document.querySelector('button[aria-label="Pause preview"]')
						? "playing"
						: document.querySelector('button[aria-label="Play preview"]')
							? "paused"
							: "unavailable",
				},
			}),
		);
		observed += 1;
		if (observed === 2) window.removeEventListener("keydown", observe, true);
	};
	window.addEventListener("keydown", observe, true);
}

export async function runEndurance({
	receipt,
	output,
	fixtures,
	newPage,
	closeContext,
	getPage,
	saveProject,
	exportVideo,
	duration,
	mainNames,
	hashFile,
	smoke,
}) {
	const root = resolve(output, "endurance");
	const casesDirectory = resolve(root, "cases");
	const current = resolve(root, "current-case");
	const latest = resolve(root, "latest-success");
	const failures = resolve(root, "failures");
	for (const directory of [root, casesDirectory, failures])
		await mkdir(directory, { recursive: true });
	const files = await readdir(casesDirectory);
	const seed = Number(process.env.MAGIC_CUT_ENDURANCE_SEED ?? 1296123721);
	assert.ok(
		receipt.packageIdentity?.sha256SumsSha256,
		"Endurance requires an explicit immutable package identity.",
	);
	const previousReceipts = await Promise.all(
		files
			.filter((name) => /^case-\d+\.json$/.test(name))
			.map(async (name) =>
				JSON.parse(await readFile(resolve(casesDirectory, name), "utf8")),
			),
	);
	const firstIndex = getResumeCaseIndex(
		previousReceipts,
		seed,
		receipt.packageIdentity,
	);
	const maximumCases = smoke
		? 1
		: Number(process.env.MAGIC_CUT_ENDURANCE_MAX_CASES ?? 600);
	const deadline = Date.parse(
		process.env.MAGIC_CUT_ENDURANCE_DEADLINE ?? "2026-12-02T20:24:00Z",
	);
	assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 4294967295);
	assert.ok(Number.isSafeInteger(maximumCases) && maximumCases > 0);
	assert.ok(Number.isFinite(deadline));
	const minimumFreeBytes = getEnduranceMinimumFreeBytes(
		process.env.MAGIC_CUT_ENDURANCE_MIN_FREE_GIB,
	);
	const summary = {
		startedAt: new Date().toISOString(),
		deadline: new Date(deadline).toISOString(),
		baseSeed: seed,
		packageIdentity: receipt.packageIdentity,
		firstIndex,
		maximumCases,
		minimumFreeBytes,
		smoke,
		completed: 0,
		completedFullLength: 0,
		stopReason: null,
		cases: [],
		retention:
			"Per-case JSON receipts and hashes retained. Only latest successful generated exports/project backups/screenshots retained; first failing case artifacts retained and run stops. Canonical finished-video deliverables are outside this directory and never touched.",
	};
	const interrupted = await readdir(current).then(
		() => true,
		(error) => {
			if (error.code === "ENOENT") return false;
			throw error;
		},
	);
	if (interrupted) {
		const retained = `interrupted-${Date.now()}`;
		await rename(current, resolve(failures, retained));
		summary.interruptedArtifactsRetained = `failures/${retained}`;
	}
	receipt.workflows.endurance = summary;
	const writeSummary = () =>
		writeFile(
			resolve(root, "endurance-summary.json"),
			`${JSON.stringify(summary, null, 2)}\n`,
		);
	for (let offset = 0; offset < maximumCases; offset += 1) {
		const plan = createCasePlan(firstIndex + offset, seed, smoke);
		const styledCaptionText = captionTextForCase(plan);
		if (Date.now() + 16 * 60 * 1000 >= deadline) {
			summary.stopReason =
				"Deadline reserve: no new case starts within16minutes of the user's12hour deadline.";
			break;
		}
		const filesystem = await statfs(root);
		const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
		if (availableBytes < minimumFreeBytes) {
			summary.stopReason = `Disk reserve hold: ${availableBytes} bytes available, below the recorded ${minimumFreeBytes / 1024 ** 3} GiB test threshold.`;
			break;
		}
		await mkdir(current);
		const caseId = `case-${String(plan.index).padStart(6, "0")}`;
		const caseReceipt = {
			caseId,
			packageIdentity: receipt.packageIdentity,
			startedAt: new Date().toISOString(),
			plan,
			availableBytes,
			minimumFreeBytes,
			checks: {},
			pageErrorsBefore: receipt.pageErrors.length,
			outsideAttemptsBefore: receipt.applicationRequests.outside.length,
			cspViolationsBefore:
				receipt.applicationRequests.cspConnectionViolations.length,
		};
		const path = (name) => resolve(current, name);
		await writeFile(path("plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
		let page;
		try {
			await closeContext();
			page = await newPage();
			page.setDefaultTimeout(30000);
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
			const addMedia = async (name) => {
				const card = page.locator(`[title="${name}"]`).locator("..");
				await card.hover();
				await card
					.getByRole("button", { name: "Add to timeline", exact: true })
					.click();
			};
			const save = async (name) => (await saveProject(path(name))).archive;
			const field = (label) =>
				page
					.locator("label")
					.filter({ hasText: new RegExp(`^${label}$`) })
					.locator("..")
					.locator("..")
					.locator("input, textarea");
			const setField = async (label, value) => {
				const input = field(label);
				await input.fill(String(value));
				await input.press("Tab");
			};
			await page
				.getByLabel("New project name", { exact: true })
				.fill(`Offline endurance ${plan.index} seed${plan.derivedSeed}`);
			await page
				.getByRole("button", { name: "New project", exact: true })
				.click();
			await page
				.getByRole("button", { name: "Save project file", exact: true })
				.waitFor();
			const chooser = page.waitForEvent("filechooser");
			await page.getByRole("button", { name: "Import", exact: true }).click();
			const sourceNames = [
				...new Set([...plan.clipOrder, "voiceover.wav", "music.wav"]),
			];
			await (
				await chooser
			).setFiles(sourceNames.map((name) => resolve(fixtures, name)));
			for (const name of sourceNames)
				await page.locator(`[title="${name}"]`).waitFor();
			for (let index = 0; index < plan.clipOrder.length; index += 1) {
				await addMedia(plan.clipOrder[index]);
				for (let second = 0; second < plan.clipSeconds[index]; second += 1)
					await key("l");
				await key("w");
				await key("End");
			}
			let archive = await save("initial.magiccut");
			caseReceipt.actualFrameRates = {
				project: archive.project.settings.fps,
			};
			assert.deepEqual(mainNames(archive), plan.clipOrder);
			assert.equal(duration(archive), plan.durationSeconds);
			assert.deepEqual(archive.project.settings.canvasSize, {
				width: 1080,
				height: 1920,
			});
			let expectedStart = 0;
			for (const element of [
				...archive.project.scenes[0].tracks.main.elements,
			].sort((left, right) => left.startTime - right.startTime)) {
				assert.equal(element.startTime, expectedStart);
				expectedStart += element.duration;
			}
			caseReceipt.checks.importTrimAndOrder = "passed";
			await clip(plan.clipOrder[0]).click();
			await page
				.getByRole("button", {
					name: plan.crop === "fill" ? "Fill / crop" : "Fit frame",
					exact: true,
				})
				.click();
			const cropped = (
				await save("crop.magiccut")
			).project.scenes[0].tracks.main.elements.find((element) =>
				element.name.startsWith(plan.clipOrder[0]),
			);
			assert.equal(cropped.params["transform.positionX"], 0);
			assert.equal(cropped.params["transform.positionY"], 0);
			if (plan.crop === "fit")
				assert.equal(cropped.params["transform.scaleX"], 1);
			else assert.ok(cropped.params["transform.scaleX"] >= 1);
			caseReceipt.checks.cropControl = {
				status: "passed",
				mode: plan.crop,
				scale: cropped.params["transform.scaleX"],
			};
			await page
				.getByRole("button", { name: "Transform", exact: true })
				.click();
			for (const [label, value] of [
				["Position X", plan.positionX],
				["Position Y", plan.positionY],
				["Scale X", plan.scale],
				["Scale Y", plan.scale],
			])
				await setField(label, value);
			await page
				.getByLabel("Fade duration in seconds", { exact: true })
				.fill(String(plan.fadeSeconds));
			await page
				.getByRole("button", { name: "Fade picture", exact: true })
				.click();
			for (const name of ["voiceover.wav", "music.wav"]) {
				await key("Home");
				await addMedia(name);
				if (plan.durationSeconds < 30) {
					for (let second = 0; second < plan.durationSeconds; second += 1)
						await key("l");
					await key("w");
				}
			}
			await clip("music.wav").click({ position: { x: 20, y: 7 } });
			await page.getByRole("button", { name: "Audio", exact: true }).click();
			await setField("Volume", plan.musicGainDb);
			await page
				.getByLabel("Fade duration in seconds", { exact: true })
				.fill(String(plan.fadeSeconds));
			await page
				.getByRole("button", { name: "Sound in / out", exact: true })
				.click();
			await key("Home");
			await page.getByRole("tab", { name: "Captions", exact: true }).click();
			const panel = page.locator('div[aria-label="Captions"]');
			await panel
				.getByLabel("Manual caption", { exact: true })
				.fill(`#${plan.index} draft\n${plan.captionText}`);
			await panel
				.locator("form")
				.first()
				.getByLabel("Start (seconds)", { exact: true })
				.fill("0.2");
			await panel
				.locator("form")
				.first()
				.getByLabel("Duration (seconds)", { exact: true })
				.fill(String(Math.min(2, plan.durationSeconds - 0.4)));
			await panel
				.getByRole("button", { name: "Add caption", exact: true })
				.click();
			let cue = panel.locator("details").first();
			await cue.locator("summary").click();
			const beforeStyle = (await save("before-style.magiccut")).project
				.scenes[0].tracks;
			await cue.getByLabel("Text", { exact: true }).fill(styledCaptionText);
			await cue
				.getByLabel("Size", { exact: true })
				.fill(String(plan.captionSize));
			await cue.getByLabel("Color", { exact: true }).fill(plan.captionColor);
			await cue.getByRole("button", { name: "Apply", exact: true }).click();
			const styledTracks = (await save("styled.magiccut")).project.scenes[0]
				.tracks;
			for (let cycle = 0; cycle < plan.undoRedoCycles; cycle += 1) {
				await key("Control+z");
				assert.deepEqual(
					(await save("undo.magiccut")).project.scenes[0].tracks,
					beforeStyle,
				);
				await key("Control+Shift+z");
				assert.deepEqual(
					(await save("redo.magiccut")).project.scenes[0].tracks,
					styledTracks,
				);
			}
			caseReceipt.checks.repeatedUndoRedo = {
				status: "passed",
				cycles: plan.undoRedoCycles,
			};
			if (plan.autoCaption) {
				await panel
					.getByLabel("Caption track", { exact: true })
					.selectOption("new");
				archive = await save("before-auto.magiccut");
				const voiceSource = archive.media.find(
					(asset) => asset.name === "voiceover.wav",
				);
				assert.ok(voiceSource);
				const voiceTrack = archive.project.scenes[0].tracks.audio.find(
					(track) =>
						track.elements.some(
							(element) => element.mediaId === voiceSource.id,
						),
				);
				assert.ok(voiceTrack);
				await panel
					.getByLabel("Transcribe audio from", { exact: true })
					.selectOption(voiceTrack.id);
				const started = performance.now();
				await panel
					.getByRole("button", {
						name: "Generate English captions",
						exact: true,
					})
					.click();
				await panel
					.getByRole("status")
					.filter({ hasText: /^Added \d+ editable captions/ })
					.waitFor({ timeout: 240000 });
				const count = await panel.locator("details").count();
				assert.ok(count > 0);
				caseReceipt.checks.autoCaption = {
					status: "passed",
					cueCount: count,
					elapsedSeconds: Number(
						((performance.now() - started) / 1000).toFixed(3),
					),
					note: "Model text is retained unmodified; this checks local generation/timing persistence, not speech recognition parity.",
				};
				const pending = page.waitForEvent("download");
				await panel
					.getByRole("button", { name: "Export SRT", exact: true })
					.click();
				await (await pending).saveAs(path("generated.srt"));
				const generated = await save("generated.magiccut");
				const manualTrack = styledTracks.overlay.find((track) =>
					track.elements.some(
						(element) => element.params.content === styledCaptionText,
					),
				);
				assert.ok(manualTrack);
				const generatedTracks =
					generated.project.scenes[0].tracks.overlay.filter(
						(track) => track.id !== manualTrack.id,
					);
				await clip(`#${plan.index}`).click({ position: { x: 20, y: 7 } });
				await page
					.getByRole("button", { name: "Transform", exact: true })
					.click();
				await setField("Position Y", captionPositionYForCase(plan));
				const separated = await save("separated-caption.magiccut");
				assert.deepEqual(
					separated.project.scenes[0].tracks.overlay.filter(
						(track) => track.id !== manualTrack.id,
					),
					generatedTracks,
				);
			}
			archive = await save("final.magiccut");
			const tracks = archive.project.scenes[0].tracks;
			assert.equal(duration(archive), plan.durationSeconds);
			const transformed = tracks.main.elements.find((element) =>
				element.name.startsWith(plan.clipOrder[0]),
			);
			assert.equal(transformed.params["transform.positionX"], plan.positionX);
			assert.equal(transformed.params["transform.positionY"], plan.positionY);
			assert.equal(transformed.params["transform.scaleX"], plan.scale);
			const manualCue = tracks.overlay
				.flatMap((track) => track.elements)
				.find((element) => element.params.content === styledCaptionText);
			assert.ok(manualCue);
			assert.equal(manualCue.params.content, styledCaptionText);
			assert.equal(manualCue.params.fontSize, plan.captionSize);
			assert.equal(manualCue.params.color, plan.captionColor);
			assert.equal(manualCue.params["background.enabled"], true);
			assert.equal(manualCue.startTime, 24000);
			assert.equal(
				manualCue.params["transform.positionY"],
				captionPositionYForCase(plan),
			);
			caseReceipt.checks.captionTextAndStyle = {
				status: "passed",
				text: styledCaptionText,
				fontSize: plan.captionSize,
				color: plan.captionColor,
				background: true,
				positionY: manualCue.params["transform.positionY"],
				placement: plan.autoCaption
					? "Only the manual stress label moves to an upper inset through the actual Transform UI; generated caption tracks remain byte-for-byte unchanged."
					: "Manual caption retains its default lower inset; no generated caption overlaps it.",
				wrapping:
					"Two short explicit lines keep varied captions legible; manual edits do not automatically reflow. Generated Whisper text is not rewritten.",
			};
			const musicSource = archive.media.find(
				(asset) => asset.name === "music.wav",
			);
			assert.ok(musicSource);
			const music = tracks.audio
				.flatMap((track) => track.elements)
				.find((element) => element.mediaId === musicSource.id);
			assert.ok(music);
			assert.equal(music.params.volume, plan.musicGainDb);
			assert.ok(music.animations?.volume);
			caseReceipt.checks.persistedEditInvariants = "passed";
			await key("Home");
			for (let frame = 0; frame < plan.frame.seekFrame; frame += 1)
				await key("ArrowRight");
			const timecode = page
				.getByRole("button", { name: /^\d\d:\d\d:\d\d:\d\d$/ })
				.first();
			const beforePlay = await timecode.textContent();
			const keyboardEvents = [];
			const marker = `MAGIC_CUT_ENDURANCE_KEYS:${caseId}`;
			const observeKeyboard = (message) => {
				const text = message.text();
				if (text.startsWith(`${marker} `))
					keyboardEvents.push(JSON.parse(text.slice(marker.length + 1)));
			};
			page.on("console", observeKeyboard);
			await page.evaluate(observeKeyboardPreview, marker);
			const inputs = [];
			const directK = async () => {
				const started = performance.now();
				await page.keyboard.down("k");
				await page.keyboard.up("k");
				inputs.push({
					awaitedInputMilliseconds: Number(
						(performance.now() - started).toFixed(3),
					),
				});
			};
			try {
				await page.waitForTimeout(1500);
				await directK();
				await new Promise((resume) => setTimeout(resume, 350));
				await directK();
				await page.waitForTimeout(250);
				const afterPlay = await timecode.textContent();
				const paused = await page
					.getByRole("button", { name: "Play preview", exact: true })
					.isVisible();
				await page.waitForTimeout(250);
				const afterStability = await timecode.textContent();
				const status = getKeyboardPreviewStatus({
					events: keyboardEvents,
					beforePlay,
					afterPlay,
					afterStability,
					paused,
				});
				caseReceipt.checks.keyboardPreview = {
					status,
					beforePlay,
					afterPlay,
					afterStability,
					paused,
					seekFrames: plan.frame.seekFrame,
					requestedPairWaitMilliseconds: 350,
					actualKeydownGapMilliseconds:
						keyboardEvents.length === 2
							? Number(
									(
										keyboardEvents[1].captureTime -
										keyboardEvents[0].captureTime
									).toFixed(3),
								)
							: null,
					inputs,
					events: keyboardEvents,
					method:
						"Actual direct keyboard down/up pairs without refocus or UI/RAF queries during the interval. Capturing DOM key events read only visible counters and Play/Pause labels. Requested wait is not actual latency; natural completion or an unproven pause cannot pass.",
				};
				assert.equal(
					status,
					"passed",
					"Direct keyboard playback did not demonstrate an intentional stable pause before natural completion; inspect actual gesture timings.",
				);
			} finally {
				page.off("console", observeKeyboard);
			}
			await closeContext();
			page = await newPage();
			await page
				.getByLabel("Open a Magic Cut project file", { exact: true })
				.setInputFiles(path("final.magiccut"));
			await page
				.getByRole("button", { name: "Save project file", exact: true })
				.waitFor({ timeout: 60000 });
			const reopened = await save("reopened.magiccut");
			assert.deepEqual(reopened.project.scenes[0].tracks, tracks);
			assert.deepEqual(reopened.project.settings, archive.project.settings);
			caseReceipt.checks.freshStorageReopen = "passed";
			await page
				.getByRole("button", { name: "Save project file", exact: true })
				.focus();
			await page.keyboard.press("Home");
			for (let frame = 0; frame < plan.frame.seekFrame; frame += 1)
				await page.keyboard.press("ArrowRight");
			await page.screenshot({ path: path("preview.png") });
			await page
				.getByRole("button", { name: "Save project file", exact: true })
				.focus();
			await page.keyboard.press("k");
			await page.waitForTimeout(150);
			caseReceipt.export = await exportVideo(
				path("export.mp4"),
				true,
				plan.durationSeconds,
				async () => {
					for (let frame = 0; frame < 7; frame += 1)
						await page.keyboard.press("ArrowRight");
					await page.keyboard.press("k");
					await page.waitForTimeout(100);
					await page.keyboard.press("k");
					caseReceipt.checks.exportPreviewStress = {
						status: "exercised",
						actions:
							"Export started during keyboard playback; seven frame seeks and two playback toggles requested while export active. External decode/dimensions/duration/audio checks must still pass.",
					};
				},
			);
			caseReceipt.actualFrameRates.export =
				caseReceipt.export.probe.streams.find(
					(stream) => stream.codec_name === "h264",
				).r_frame_rate;
			assert.equal(receipt.pageErrors.length, caseReceipt.pageErrorsBefore);
			assert.equal(
				receipt.applicationRequests.outside.length,
				caseReceipt.outsideAttemptsBefore,
			);
			assert.equal(
				receipt.applicationRequests.cspConnectionViolations.length,
				caseReceipt.cspViolationsBefore,
			);
			caseReceipt.artifactHashes = {};
			for (const filename of await readdir(current))
				caseReceipt.artifactHashes[filename] = await hashFile(path(filename));
			caseReceipt.status = "passed";
			caseReceipt.finishedAt = new Date().toISOString();
			await writeFile(
				resolve(casesDirectory, `${caseId}.json`),
				`${JSON.stringify(caseReceipt, null, 2)}\n`,
			);
			await closeContext();
			await rm(latest, { recursive: true, force: true });
			await rename(current, latest);
			summary.completed += 1;
			if (plan.fullLength) summary.completedFullLength += 1;
			summary.cases.push({
				caseId,
				status: "passed",
				fullLength: plan.fullLength,
				durationSeconds: plan.durationSeconds,
				exportSeconds: caseReceipt.export.elapsedSeconds,
				exportSha256: caseReceipt.export.sha256,
				receipt: `cases/${caseId}.json`,
			});
			await writeSummary();
			console.log(
				`${caseId} passed: ${plan.durationSeconds}s ${plan.clipOrder.join(" -> ")}, export${caseReceipt.export.elapsedSeconds}s.`,
			);
		} catch (error) {
			caseReceipt.status = "failed";
			caseReceipt.failure = error.stack ?? String(error);
			caseReceipt.finishedAt = new Date().toISOString();
			page = getPage();
			if (page && !page.isClosed()) {
				caseReceipt.body = (
					await page
						.locator("body")
						.innerText()
						.catch(() => "")
				).slice(0, 12000);
				await page.screenshot({ path: path("failure.png") }).catch(() => {});
				await saveProject(path("failure.magiccut")).catch(() => {});
			}
			await writeFile(
				resolve(casesDirectory, `${caseId}.json`),
				`${JSON.stringify(caseReceipt, null, 2)}\n`,
			);
			const failureAttempt = `${caseId}-${Date.now()}`;
			await writeFile(
				path("case-receipt.json"),
				`${JSON.stringify(caseReceipt, null, 2)}\n`,
			);
			await rename(current, resolve(failures, failureAttempt));
			summary.cases.push({
				caseId,
				status: "failed",
				receipt: `cases/${caseId}.json`,
				artifacts: `failures/${failureAttempt}`,
			});
			summary.stopReason =
				"Stops on the first failing varied case; artifacts retained for diagnosis.";
			await writeSummary();
			throw error;
		}
	}
	summary.stopReason ??= smoke
		? "One bounded short smoke case completed; long run was not started."
		: "Configured maximum case count reached.";
	summary.finishedAt = new Date().toISOString();
	await writeSummary();
	assert.ok(summary.completed > 0, summary.stopReason);
	receipt.checks.variedEndurance = {
		status: "passed",
		detail: `${summary.completed} varied cases completed, including${summary.completedFullLength} full30second cases. ${summary.stopReason}`,
	};
}
