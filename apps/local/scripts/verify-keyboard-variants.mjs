import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, arch } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { startPackagedServer } from "./packaged-server.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const packagePath = resolve(
	process.argv[2] ||
		resolve(repository, "releases/final-clean-install/magic-cut-linux-arm64"),
);
const expectedPackageHash =
	process.env.MAGIC_CUT_EXPECTED_PACKAGE_HASH ||
	"91bd28694a7c9d77ce1d199cf4b57482cc11cbeeb39cdbc8492e690418103c27";
const output = resolve(
	repository,
	process.env.MAGIC_CUT_KEYBOARD_OUTPUT ||
		"examples/verification/keyboard-variants",
);
const source = resolve(repository, "examples/owned-sources/clip-1.mp4");
const profile = await mkdtemp(
	resolve(tmpdir(), "magic-cut-keyboard-variants-"),
);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Owned immutable production package and normal DOM/filechooser/keyboard automation only. No editor hooks, application source imports or navigator/platform spoofing. Portable project snapshots inspect actual committed edits and original source bytes. Automation events are not physical Mac keys or a CapCut comparison.",
	packagePath,
	expectedPackageHash,
	source,
	checks: {},
	archives: [],
	externalRequests: [],
	pageErrors: [],
	consoleErrors: [],
};
let ownedServer;
let context;
let page;
await mkdir(output, { recursive: true });

const timecode = () => page.getByTitle("Click to edit time", { exact: true });
const currentTime = async () => (await timecode().textContent()).trim();
const focusGlobal = () =>
	page.getByRole("button", { name: "Save project file", exact: true }).focus();
const key = async (value) => {
	await focusGlobal();
	await page.keyboard.press(value);
};
const expectTime = async (value) =>
	page.waitForFunction(
		(value) =>
			document
				.querySelector('button[title="Click to edit time"]')
				?.textContent?.trim() === value,
		value,
	);
const seek = async (value) => {
	const current = await currentTime();
	await timecode().click();
	const input = page.getByPlaceholder(current, { exact: true });
	await input.fill(value);
	await input.press("Enter");
	await expectTime(value);
};
const tracks = (archive) =>
	archive.project.scenes.find(
		(scene) => scene.id === archive.project.currentSceneId,
	).tracks;
const withoutElementIds = (value) => {
	const result = structuredClone(value);
	for (const track of [...result.overlay, result.main, ...result.audio])
		for (const element of track.elements) delete element.id;
	return result;
};
const inspector = async () => {
	const transform = page.getByRole("button", {
		name: "Transform",
		exact: true,
	});
	const transformAvailable = await transform.isVisible().catch(() => false);
	if (transformAvailable) await transform.click();
	const field = page.getByRole("textbox", { name: "Position X", exact: true });
	const positionAvailable = await field.isVisible().catch(() => false);
	return {
		transformAvailable,
		positionAvailable,
		positionValue: positionAvailable ? await field.inputValue() : null,
	};
};

try {
	const sourceHash = hash(await readFile(source));
	ownedServer = await startPackagedServer(packagePath);
	receipt.packageIdentity = ownedServer.identity;
	receipt.ownedServer = {
		pid: ownedServer.server.pid,
		baseUrl: ownedServer.baseUrl,
	};
	assert.equal(ownedServer.identity.sha256SumsSha256, expectedPackageHash);
	context = await chromium.launchPersistentContext(profile, {
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		acceptDownloads: true,
		viewport: { width: 1600, height: 1000 },
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
			"--autoplay-policy=no-user-gesture-required",
		],
	});
	await context.addInitScript(() => {
		window.__keyboardProof = [];
		document.addEventListener("keydown", (event) =>
			window.__keyboardProof.push({
				key: event.key,
				code: event.code,
				ctrl: event.ctrlKey,
				meta: event.metaKey,
				shift: event.shiftKey,
				trustedBrowserAutomationEvent: event.isTrusted,
				defaultPrevented: event.defaultPrevented,
				target: event.target?.tagName,
				time: performance.now(),
			}),
		);
	});
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (
			url.origin !== ownedServer.baseUrl &&
			!["data:", "blob:"].includes(url.protocol)
		) {
			receipt.externalRequests.push(url.href);
			await route.abort();
		} else await route.continue();
	});
	page = context.pages()[0] || (await context.newPage());
	page.setDefaultTimeout(20000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") receipt.consoleErrors.push(message.text());
	});
	await page.goto(ownedServer.baseUrl);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	receipt.platform = {
		hostArchitecture: arch(),
		...(await page.evaluate(() => ({
			browserPlatform: navigator.platform,
			userAgent: navigator.userAgent,
		}))),
	};
	receipt.commandEquivalents = {
		status: "untested",
		reason:
			"Native macOS control is unavailable. The actual browser reports a Linux platform, so no navigator spoofing or Linux Meta events are promoted to Command-key proof.",
	};
	await page
		.getByLabel("New project name")
		.fill("Production keyboard variants");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(source);
	const card = page.locator('[title="clip-1.mp4"]').locator("..");
	await card.waitFor();
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await page
		.getByRole("region", { name: "Timeline", exact: true })
		.getByRole("button", { name: /clip-1\.mp4/ })
		.first()
		.waitFor();
	const portable = async (label) => {
		const pending = page.waitForEvent("download");
		pending.catch(() => {});
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.click();
		const filename = resolve(output, `${label}.magiccut`);
		await (await pending).saveAs(filename);
		const bytes = await readFile(filename);
		const entries = unzipSync(new Uint8Array(bytes));
		const archive = JSON.parse(strFromU8(entries["project.json"]));
		assert.equal(archive.media.length, 1);
		const mediaHash = hash(entries[`media/${archive.media[0].id}`]);
		assert.equal(mediaHash, sourceHash);
		receipt.archives.push({
			label,
			filename,
			sha256: hash(bytes),
			originalSourceSha256: mediaHash,
			project: archive.project,
		});
		return archive;
	};
	const baseline = await portable("00-baseline");
	assert.deepEqual(baseline.project.settings.fps, {
		numerator: 30,
		denominator: 1,
	});
	assert.equal(tracks(baseline).main.elements[0].duration, 1440000);
	await seek("00:00:02:00");
	await key("j");
	await expectTime("00:00:01:00");
	receipt.checks.j = {
		status: "passed",
		before: "00:00:02:00",
		after: await currentTime(),
		observation: "One-second backward seek, not reverse shuttle playback.",
	};
	await key("k");
	await page
		.getByRole("button", { name: "Pause preview", exact: true })
		.waitFor();
	await page.waitForFunction(
		() =>
			document
				.querySelector('button[title="Click to edit time"]')
				?.textContent?.trim() !== "00:00:01:00",
	);
	const playingAt = await currentTime();
	await key("k");
	await page
		.getByRole("button", { name: "Play preview", exact: true })
		.waitFor();
	const pausedAt = await currentTime();
	await page.waitForTimeout(400);
	assert.equal(await currentTime(), pausedAt);
	assert.ok(!pausedAt.startsWith("00:00:12"));
	receipt.checks.k = {
		status: "passed",
		playingAt,
		pausedAt,
		stableForMilliseconds: 400,
		observation:
			"K starts and pauses actual playback before the clip naturally ends.",
	};
	await seek("00:00:02:00");
	await key("ArrowRight");
	await expectTime("00:00:02:01");
	await key("ArrowLeft");
	await expectTime("00:00:02:00");
	await key("ArrowLeft");
	await expectTime("00:00:01:29");
	receipt.checks.frameSeeks = {
		status: "passed",
		fps: 30,
		sequence: [
			"00:00:02:00",
			"Right→00:00:02:01",
			"Left→00:00:02:00",
			"Left→00:00:01:29",
		],
		ticksPerFrame: 4000,
	};
	await seek("00:00:02:00");
	await key("q");
	const trimmed = await portable("01-q-trim");
	const right = tracks(trimmed).main.elements[0];
	assert.equal(tracks(trimmed).main.elements.length, 1);
	assert.equal(right.startTime, 240000);
	assert.equal(right.duration, 1200000);
	assert.equal(right.trimStart, 240000);
	assert.equal(right.sourceDuration, 1440000);
	assert.equal(right.mediaId, tracks(baseline).main.elements[0].mediaId);
	receipt.checks.q = {
		status: "passed",
		rippleEditing:
			"Off, fresh profile default; Q retains a two-second timeline gap rather than rippling.",
		element: right,
		originalSourceSha256: sourceHash,
	};
	await key("Control+z");
	const undone = await portable("02-undo-q");
	assert.deepEqual(tracks(undone), tracks(baseline));
	await key("Control+Shift+z");
	const redone = await portable("03-redo-q");
	const exactRedo =
		JSON.stringify(tracks(redone)) === JSON.stringify(tracks(trimmed));
	assert.deepEqual(
		withoutElementIds(tracks(redone)),
		withoutElementIds(tracks(trimmed)),
	);
	receipt.checks.qHistory = {
		undoExactTracks: true,
		redoExactTracks: exactRedo,
		redoEqualExceptElementIds: true,
		originalTrimmedId: right.id,
		redoneId: tracks(redone).main.elements[0].id,
	};
	receipt.checks.inspectorAfterSimpleQRedo = await inspector();
	assert.equal(
		receipt.checks.inspectorAfterSimpleQRedo.positionAvailable,
		true,
		"Q redo must keep the selected clip inspectable without pointer reselection.",
	);
	const position = page.getByRole("textbox", {
		name: "Position X",
		exact: true,
	});
	await position.fill("80");
	await position.press("Tab");
	const positioned = await portable("04-position-after-q");
	assert.equal(
		tracks(positioned).main.elements[0].params["transform.positionX"],
		80,
	);
	await key("Control+z");
	const undoPosition = await portable("05-undo-position");
	assert.deepEqual(tracks(undoPosition), tracks(redone));
	await key("Control+z");
	const undoTwice = await portable("06-undo-q-again");
	assert.deepEqual(tracks(undoTwice), tracks(baseline));
	await key("Control+Shift+z");
	const redoTrimAgain = await portable("07-redo-q-again");
	await key("Control+Shift+z");
	const redoPosition = await portable("08-redo-position");
	receipt.checks.dependentHistory = {
		initialPosition:
			tracks(positioned).main.elements[0].params["transform.positionX"],
		finalPosition:
			tracks(redoPosition).main.elements[0].params["transform.positionX"],
		originalPositionedId: tracks(positioned).main.elements[0].id,
		redoneTrimId: tracks(redoTrimAgain).main.elements[0].id,
		finalElementId: tracks(redoPosition).main.elements[0].id,
	};
	receipt.checks.inspectorAfterDependentRedo = await inspector();
	await page.screenshot({
		path: resolve(output, "keyboard-variants-final.png"),
	});
	assert.equal(
		receipt.checks.dependentHistory.finalPosition,
		80,
		"Redo of the transform after undoing/replaying Q must preserve the user's committed position.",
	);
	assert.equal(
		receipt.checks.inspectorAfterDependentRedo.positionAvailable,
		true,
		"Q then transform, undo twice, redo twice leaves no editable selected-clip inspector.",
	);
	await page
		.getByRole("textbox", { name: "Position X", exact: true })
		.fill("96");
	await page
		.getByRole("textbox", { name: "Position X", exact: true })
		.press("Tab");
	const editedAgain = await portable("09-edit-after-dependent-redo");
	assert.equal(
		tracks(editedAgain).main.elements[0].params["transform.positionX"],
		96,
	);
	receipt.checks.editAfterDependentRedo = { status: "passed", positionX: 96 };
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
} finally {
	if (page)
		receipt.keyboardEvents = await page
			.evaluate(() => window.__keyboardProof)
			.catch(() => []);
	await context?.close();
	await ownedServer?.stop();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	receipt.serverOutput = ownedServer?.logs();
	await writeFile(
		resolve(output, "keyboard-variants.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
