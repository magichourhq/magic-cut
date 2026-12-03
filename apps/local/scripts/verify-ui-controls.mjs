import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const output = resolve(repository, "examples/verification/ui-controls");
const sources = resolve(repository, "examples/owned-sources");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-ui-controls-"));
const baseUrl = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4173";
const origin = new URL(baseUrl).origin;
const selectedCase = process.env.MAGIC_CUT_UI_CASE;
const receiptFilename = selectedCase
	? `${selectedCase}-verification.json`
	: "ui-controls-verification.json";
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Actual local editor pointer, keyboard and form interactions. Timings are automation timings, not human benchmarks. Synthetic owned assets; no CapCut comparison.",
	mutations:
		"UI only; window.__magicCut is read for assertions, never mutated by this harness.",
	checks: {},
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
};
await mkdir(output, { recursive: true });
let context;
let page;

const state = () =>
	page.evaluate(() => {
		const editor = window.__magicCut;
		return JSON.parse(
			JSON.stringify({
				tracks: editor.scenes.getActiveScene().tracks,
				selection: editor.selection.getSelectedElements(),
				currentTime: editor.playback.getCurrentTime(),
				settings: editor.project.getActive().settings,
				timelinePreferences: JSON.parse(
					localStorage.getItem("timeline-store") || "null",
				),
			}),
		);
	});
const mainElements = async () => (await state()).tracks.main.elements;
const timeline = () =>
	page.getByRole("region", { name: "Timeline", exact: true });
const clip = (name) =>
	timeline()
		.getByRole("button", {
			name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
		})
		.first();
const pause = () => page.waitForTimeout(180);
const drag = async (from, to) => {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(from.x + 8, from.y, { steps: 3 });
	await page.mouse.move(to.x, to.y, { steps: 24 });
	await page.waitForTimeout(150);
	await page.mouse.up();
	await pause();
};
const center = (box) => ({
	x: box.x + box.width / 2,
	y: box.y + box.height / 2,
});
const addMedia = async (name) => {
	const card = page.locator(`[title="${name}"]`).locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
};
const undo = async () => {
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.focus();
	await page.keyboard.press("Control+z");
	await pause();
};
const field = (label) =>
	page.getByRole("textbox", { name: label, exact: true });
const setField = async (label, value) => {
	const input = field(label);
	await input.fill(String(value));
	await input.press("Tab");
	await pause();
};
const saveReceipt = () =>
	writeFile(
		resolve(output, receiptFilename),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
const runCase = async (name, action) => {
	if (selectedCase && selectedCase !== name) return;
	const started = performance.now();
	try {
		receipt.checks[name] = {
			status: "passed",
			...(await action()),
			elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(3)),
		};
	} catch (error) {
		receipt.checks[name] = {
			status: "failed",
			error: error.stack,
			state: await state().catch(() => null),
			elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(3)),
		};
		await page
			.screenshot({ path: resolve(output, `${name}-failure.png`) })
			.catch(() => {});
		process.exitCode = 1;
	}
	await saveReceipt();
	console.log(`${name}: ${receipt.checks[name].status}`);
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
	page.setDefaultTimeout(15000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error" || message.text().includes("vite"))
			receipt.browserConsole.push({
				time: new Date().toISOString(),
				type: message.type(),
				text: message.text(),
			});
	});
	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
	await page.getByLabel("New project name").fill("Everyday editing acceptance");
	await page.getByRole("button", { name: "New project", exact: true }).click();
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
			"phone-rotated.mp4",
			"music.wav",
		].map((name) => resolve(sources, name)),
	);
	await page.waitForFunction(
		() => window.__magicCut.media.getAssets().length === 5,
	);
	for (let index = 1; index <= 3; index += 1) {
		await addMedia(`clip-${index}.mp4`);
		const startTime = (index - 1) * 360000;
		await page.waitForFunction(
			(count) =>
				window.__magicCut.scenes.getActiveScene().tracks.main.elements
					.length === count,
			index,
		);
		for (let second = 0; second < 3; second += 1) {
			await page.keyboard.press("l");
			await page.waitForFunction(
				(expected) => window.__magicCut.playback.getCurrentTime() === expected,
				startTime + (second + 1) * 120000,
			);
		}
		await page.keyboard.press("w");
		await page.waitForFunction(
			(expected) => window.__magicCut.timeline.getTotalDuration() === expected,
			index * 360000,
		);
		await page.keyboard.press("End");
		await page.waitForFunction(
			(expected) => window.__magicCut.playback.getCurrentTime() === expected,
			index * 360000,
		);
	}
	await pause();
	assert.equal((await mainElements()).length, 3);
	for (let index = 0; index < 4; index += 1)
		await page
			.getByRole("button", { name: "Zoom timeline out", exact: true })
			.click();
	await pause();
	receipt.setup = {
		state: await state(),
		timelineButtons: await timeline().getByRole("button").allTextContents(),
		clickPath:
			"New project -> Import (native file chooser, 5 files) -> hover media card -> Add to timeline -> L three times -> W -> End, repeated for three clips -> Zoom timeline out four times",
	};
	await page.screenshot({
		path: resolve(output, "timeline-before-controls.png"),
	});
	await saveReceipt();

	await runCase("toolbarAccessibleNames", async () => {
		for (const name of [
			"Split element",
			"Split left",
			"Split right",
			"Duplicate element",
			"Delete element",
			"Auto snapping",
			"Ripple editing",
			"Manage scenes",
			"Zoom timeline out",
			"Zoom timeline in",
		]) {
			assert.equal(
				await timeline().getByRole("button", { name, exact: true }).count(),
				1,
				`${name} has an exact accessible button name.`,
			);
		}
		assert.equal(
			await timeline()
				.getByRole("button", { name: "Auto snapping", exact: true })
				.getAttribute("aria-pressed"),
			"true",
		);
		assert.equal(
			await timeline()
				.getByRole("button", { name: "Ripple editing", exact: true })
				.getAttribute("aria-pressed"),
			"false",
		);
		return {
			namedButtons: [
				"Split element",
				"Split left",
				"Split right",
				"Duplicate element",
				"Delete element",
				"Auto snapping",
				"Ripple editing",
				"Manage scenes",
				"Zoom timeline out",
				"Zoom timeline in",
			],
			defaultSnapping: true,
			defaultRipple: false,
		};
	});

	await runCase("pointerTrimAndUndo", async () => {
		await clip("clip-1.mp4").click();
		const before = (await mainElements())[0];
		const bounds = await clip("clip-1.mp4").boundingBox();
		const handle = await page
			.getByRole("button", { name: "Right resize handle", exact: true })
			.boundingBox();
		assert.ok(bounds && handle);
		const pixelsPerSecond = (bounds.width + 3) / (before.duration / 120000);
		await drag(center(handle), {
			x: center(handle).x - pixelsPerSecond * 0.5,
			y: center(handle).y,
		});
		const afterRight = (await mainElements()).find(
			(element) => element.id === before.id,
		);
		assert.ok(
			Math.abs(afterRight.duration - (before.duration - 60000)) <= 4000,
			"Right handle trims approximately half a second.",
		);
		assert.ok(afterRight.trimEnd > before.trimEnd);
		await undo();
		assert.deepEqual(
			(await mainElements()).find((element) => element.id === before.id),
			before,
		);
		await clip("clip-1.mp4").click();
		const left = await page
			.getByRole("button", { name: "Left resize handle", exact: true })
			.boundingBox();
		await drag(center(left), {
			x: center(left).x + pixelsPerSecond * 0.5,
			y: center(left).y,
		});
		const afterLeft = (await mainElements()).find(
			(element) => element.id === before.id,
		);
		assert.ok(afterLeft.trimStart > before.trimStart);
		assert.ok(afterLeft.duration < before.duration);
		await undo();
		assert.deepEqual(
			(await mainElements()).find((element) => element.id === before.id),
			before,
		);
		return {
			before,
			afterRight,
			afterLeft,
			pixelsPerSecond,
			clickPath:
				"Click clip -> drag Right resize handle left ~0.5s -> Ctrl+Z -> drag Left resize handle right ~0.5s -> Ctrl+Z",
			sourceNonDestructive: true,
		};
	});

	await runCase("pointerReorderAndUndo", async () => {
		const before = await mainElements();
		await clip("clip-3.mp4").click();
		const from = await clip("clip-3.mp4").boundingBox();
		const target = await clip("clip-1.mp4").boundingBox();
		await drag(center(from), {
			x: target.x + target.width * 0.25,
			y: center(target).y,
		});
		const after = await mainElements();
		receipt.checks.pointerReorderObservation = {
			status: "observed",
			before,
			after: await state(),
		};
		assert.deepEqual(
			[...after]
				.sort((left, right) => left.startTime - right.startTime)
				.map((element) => element.id),
			[before[2].id, before[0].id, before[1].id],
		);
		await page.screenshot({ path: resolve(output, "reordered-timeline.png") });
		await undo();
		assert.deepEqual(await mainElements(), before);
		await page.keyboard.press("Control+Shift+z");
		await pause();
		assert.deepEqual(await mainElements(), after);
		assert.equal((await state()).selection.length, 1);
		await undo();
		return {
			before,
			after,
			clickPath:
				"Drag middle of third main-track clip over first quarter of first main-track clip -> release -> Ctrl+Z -> Ctrl+Shift+Z -> Ctrl+Z",
		};
	});

	await runCase("reframePositionScaleAndUndo", async () => {
		await page.keyboard.press("End");
		await addMedia("phone-rotated.mp4");
		await clip("phone-rotated.mp4").click();
		const before = (await mainElements()).find(
			(element) => element.name === "phone-rotated.mp4",
		);
		assert.ok(before);
		await page
			.getByRole("button", { name: "Fill / crop", exact: true })
			.click();
		const filled = (await mainElements()).find(
			(element) => element.id === before.id,
		);
		assert.ok(filled.params["transform.scaleX"] > 1);
		assert.equal(
			filled.params["transform.scaleX"],
			filled.params["transform.scaleY"],
		);
		await undo();
		assert.deepEqual(
			(await mainElements()).find((element) => element.id === before.id),
			before,
		);
		await page.getByRole("button", { name: "Transform", exact: true }).click();
		for (const label of [
			"Position X",
			"Position Y",
			"Scale X",
			"Scale Y",
			"Rotate",
		])
			assert.equal(await field(label).count(), 1);
		await setField("Position X", 80);
		await setField("Position Y", -120);
		await setField("Scale X", 1.25);
		await setField("Scale Y", 1.25);
		const transformed = (await mainElements()).find(
			(element) => element.id === before.id,
		);
		assert.equal(transformed.params["transform.positionX"], 80);
		assert.equal(transformed.params["transform.positionY"], -120);
		assert.equal(transformed.params["transform.scaleX"], 1.25);
		assert.equal(transformed.params["transform.scaleY"], 1.25);
		await page.screenshot({ path: resolve(output, "transform-controls.png") });
		await page.getByRole("button", { name: "Fit frame", exact: true }).click();
		const fitted = (await mainElements()).find(
			(element) => element.id === before.id,
		);
		assert.equal(fitted.params["transform.scaleX"], 1);
		assert.equal(fitted.params["transform.positionX"], 0);
		await undo();
		assert.deepEqual(
			(await mainElements()).find((element) => element.id === before.id),
			transformed,
		);
		return {
			before,
			filled,
			transformed,
			fitted,
			clickPath:
				"Add landscape rotated source at End -> Fill / crop -> Ctrl+Z -> Transform -> Position X 80 / Y -120 / Scale X,Y 1.25 (blur each) -> Fit frame -> Ctrl+Z",
		};
	});

	await runCase("ordinaryTextAndUndo", async () => {
		await page.keyboard.press("Home");
		await page.getByRole("tab", { name: "Text", exact: true }).click();
		const textCard = page.getByText("Default text", { exact: true });
		await textCard.hover();
		await page
			.getByRole("tabpanel")
			.getByRole("button", { name: "Add to timeline", exact: true })
			.click();
		const textElement = (await state()).tracks.overlay
			.flatMap((track) => track.elements)
			.find((element) => element.type === "text");
		assert.ok(textElement);
		await clip(textElement.params.content).click();
		await page.getByRole("button", { name: "Text", exact: true }).click();
		for (const label of ["Content", "Font Family", "Font Size"])
			assert.equal(await field(label).count(), 1);
		await setField("Content", "Magic Cut. Your story, locally.");
		await setField("Font Size", 6);
		const edited = (await state()).tracks.overlay
			.flatMap((track) => track.elements)
			.find((element) => element.id === textElement.id);
		assert.equal(edited.params.content, "Magic Cut. Your story, locally.");
		assert.equal(edited.params.fontSize, 6);
		await page.screenshot({ path: resolve(output, "text-controls.png") });
		await undo();
		const undone = (await state()).tracks.overlay
			.flatMap((track) => track.elements)
			.find((element) => element.id === textElement.id);
		assert.equal(undone.params.fontSize, textElement.params.fontSize);
		assert.equal(undone.params.content, edited.params.content);
		return {
			before: textElement,
			edited,
			undone,
			clickPath:
				"Home -> Text asset tab -> hover Default text -> Add to timeline -> click text clip -> Text properties -> Content -> Font Size -> Ctrl+Z",
			controlsHaveProgrammaticNames: true,
		};
	});

	await runCase("audioVolumeFadesAndUndo", async () => {
		await page.getByRole("tab", { name: "Media", exact: true }).click();
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.focus();
		await page.keyboard.press("Home");
		await addMedia("music.wav");
		await clip("music.wav").click({ position: { x: 20, y: 7 } });
		const before = (await state()).tracks.audio
			.flatMap((track) => track.elements)
			.find((element) => element.name === "music.wav");
		await page.getByRole("button", { name: "Audio", exact: true }).click();
		assert.equal(await field("Volume").count(), 1);
		assert.equal(
			await page.getByRole("switch", { name: "Muted", exact: true }).count(),
			1,
		);
		await setField("Volume", -14);
		const withVolume = (await state()).tracks.audio
			.flatMap((track) => track.elements)
			.find((element) => element.id === before.id);
		assert.equal(withVolume.params.volume, -14);
		await page.getByLabel("Fade duration in seconds").fill("0.5");
		await page
			.getByRole("button", { name: "Sound in / out", exact: true })
			.click();
		const faded = (await state()).tracks.audio
			.flatMap((track) => track.elements)
			.find((element) => element.id === before.id);
		assert.ok(faded.animations?.volume);
		await page.screenshot({ path: resolve(output, "audio-controls.png") });
		await undo();
		assert.deepEqual(
			(await state()).tracks.audio
				.flatMap((track) => track.elements)
				.find((element) => element.id === before.id),
			withVolume,
		);
		await undo();
		assert.deepEqual(
			(await state()).tracks.audio
				.flatMap((track) => track.elements)
				.find((element) => element.id === before.id),
			before,
		);
		return {
			before,
			withVolume,
			faded,
			clickPath:
				"Home -> Media -> music Add to timeline -> click music clip -> Audio properties -> Volume -14dB -> Fade 0.5s -> Sound in / out -> Ctrl+Z twice",
		};
	});

	await runCase("pointerSnappingOnAndOff", async () => {
		await clip("music.wav").click({ position: { x: 20, y: 7 } });
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.focus();
		await page.keyboard.press("n");
		await pause();
		assert.equal(
			(await state()).timelinePreferences.state.snappingEnabled,
			false,
		);
		await page.keyboard.press("n");
		await pause();
		assert.equal(
			(await state()).timelinePreferences.state.snappingEnabled,
			true,
		);
		const before = (await state()).tracks.audio
			.flatMap((track) => track.elements)
			.find((element) => element.name === "music.wav");
		const destination = await clip("clip-2.mp4").boundingBox();
		const moveNearBoundary = async () => {
			const bounds = await clip("music.wav").boundingBox();
			await drag(
				{ x: bounds.x + 20, y: bounds.y + 7 },
				{ x: destination.x + 22, y: bounds.y + 7 },
			);
			return (await state()).tracks.audio
				.flatMap((track) => track.elements)
				.find((element) => element.id === before.id);
		};
		const snapped = await moveNearBoundary();
		const clipBoundary = (await mainElements())[1].startTime;
		assert.equal(
			snapped.startTime,
			clipBoundary,
			"With snapping on, nearby pointer drop lands exactly at video cut.",
		);
		await undo();
		await page.keyboard.press("n");
		await pause();
		const unsnapped = await moveNearBoundary();
		assert.notEqual(
			unsnapped.startTime,
			clipBoundary,
			"With snapping off, same nearby pointer location does not magnetize to cut.",
		);
		assert.ok(Math.abs(unsnapped.startTime - clipBoundary) < 24000);
		await undo();
		await page.keyboard.press("n");
		return {
			before,
			snapped,
			unsnapped,
			clipBoundary,
			clickPath:
				"N toggles default snapping off, N on -> drag audio header to two pixels after clip-2 boundary -> exact cut snap -> Ctrl+Z -> N off -> repeat identical pointer drop -> no exact snap -> Ctrl+Z -> N on",
		};
	});
	if (selectedCase === "pointerReorderWithRipple")
		await runCase("pointerReorderWithRipple", async () => {
			await page.keyboard.press("End");
			await addMedia("phone-rotated.mp4");
			await timeline()
				.getByRole("button", { name: "Ripple editing", exact: true })
				.click();
			assert.equal(
				await timeline()
					.getByRole("button", { name: "Ripple editing", exact: true })
					.getAttribute("aria-pressed"),
				"true",
			);
			await clip("clip-3.mp4").click();
			const before = await mainElements();
			const from = await clip("clip-3.mp4").boundingBox();
			const destination = await clip("clip-1.mp4").boundingBox();
			await drag(center(from), {
				x: destination.x + destination.width * 0.25,
				y: center(destination).y,
			});
			const after = await mainElements();
			receipt.checks.rippleReorderObservation = {
				status: "observed",
				before,
				after,
			};
			assert.deepEqual(
				[...after]
					.sort((left, right) => left.startTime - right.startTime)
					.map((element) => [element.id, element.startTime]),
				[
					[before[2].id, 0],
					[before[0].id, 360000],
					[before[1].id, 720000],
					[before[3].id, 1080000],
				],
			);
			await undo();
			assert.deepEqual(await mainElements(), before);
			await page.keyboard.press("Control+Shift+z");
			await pause();
			assert.deepEqual(await mainElements(), after);
			assert.equal((await state()).selection.length, 1);
			await undo();
			return {
				before,
				after,
				clickPath:
					"Add fourth clip at End -> Ripple editing on -> drag third clip before first -> all four remain contiguous -> Ctrl+Z -> Ctrl+Shift+Z -> Ctrl+Z",
			};
		});
	receipt.finishedAt = new Date().toISOString();
	receipt.finalState = await state();
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.fatal = error.stack;
	process.exitCode = 1;
	await page
		?.screenshot({ path: resolve(output, "fatal.png") })
		.catch(() => {});
} finally {
	await context?.close();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt ||= new Date().toISOString();
	await saveReceipt();
	console.log(JSON.stringify(receipt, null, 2));
}
