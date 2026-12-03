import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, arch } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { startPackagedServer } from "./packaged-server.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const packagePath = resolve(process.argv[2] || resolve(root, "releases/vfr-keyboard-clean-install/magic-cut-linux-arm64"));
const output = resolve(root, "examples/verification/vfr-direct-k");
const input = resolve(root, "examples/verification/offline-endurance/endurance/failures/case-000006-1796222186925/final.magiccut");
const expectedSums = "289f54f2d27c0525059a868f2d8252422ea85ef4a42cdd0cedefd14f2c6bccd1";
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-direct-k-"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const receipt = { startedAt: new Date().toISOString(), kind: "Actual immutable Linux browser UI, direct Playwright keyboard down/up events. No editor hooks, application source imports, synthetic DOM dispatch, refocus or locator/RAF-stability waits between the K pair. DOM-only event/MutationObserver measurements include browser input/dispatch timing, not internal action function profiling or native Mac proof.", packagePath, expectedSums, input, trials: [], externalRequests: [], pageErrors: [], consoleErrors: [] };
let owned;
let context;
let page;
await mkdir(output, { recursive: true });
const readArchive = (bytes) => {
	const entries = unzipSync(new Uint8Array(bytes));
	const archive = JSON.parse(strFromU8(entries["project.json"]));
	return { archive, mediaHashes: archive.media.map((asset) => hash(entries[`media/${asset.id}`])).sort() };
};
const observed = () => page.evaluate(() => window.__directK.read());
const directK = async () => {
	const started = performance.now();
	await page.keyboard.down("k");
	await page.keyboard.up("k");
	return { startedHostMs: started, completedHostMs: performance.now(), awaitedInputMs: performance.now() - started };
};
try {
	const inputBytes = await readFile(input);
	receipt.inputSha256 = hash(inputBytes);
	const original = readArchive(inputBytes);
	assert.deepEqual(original.archive.project.settings.fps, { numerator: 23, denominator: 1 });
	owned = await startPackagedServer(packagePath);
	receipt.packageIdentity = owned.identity;
	receipt.ownedServer = { pid: owned.server.pid, baseUrl: owned.baseUrl };
	assert.equal(owned.identity.sha256SumsSha256, expectedSums);
	context = await chromium.launchPersistentContext(profile, {
		executablePath: process.env.MAGIC_CUT_CHROMIUM || "/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true, acceptDownloads: true, viewport: { width: 1600, height: 1000 },
		args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required", "--num-raster-threads=1"],
	});
	await context.addInitScript(() => {
		const read = () => ({ timecode: document.querySelector('button[title="Click to edit time"]')?.textContent?.trim() || null, playback: document.querySelector('button[aria-label="Pause preview"]') ? "playing" : document.querySelector('button[aria-label="Play preview"]') ? "paused" : "unavailable", focusTag: document.activeElement?.tagName || null });
		const proof = window.__directK = { read, events: [], mutations: [] };
		let sequence = 0;
		let current;
		for (const type of ["keydown", "keyup"]) document.addEventListener(type, (event) => {
			if (event.key.toLowerCase() !== "k") return;
			current = { sequence: ++sequence, type, eventTimeStamp: event.timeStamp, captureTime: performance.now(), capturedAt: new Date().toISOString(), trustedBrowserAutomationEvent: event.isTrusted, repeat: event.repeat, ctrl: event.ctrlKey, meta: event.metaKey, target: event.target?.tagName, before: read() };
			proof.events.push(current);
		}, true);
		for (const type of ["keydown", "keyup"]) window.addEventListener(type, (event) => {
			if (event.key.toLowerCase() !== "k" || current?.type !== type) return;
			current.observedDispatchMs = performance.now() - current.captureTime;
			current.afterDispatch = read();
			const entry = current;
			queueMicrotask(() => { entry.afterMicrotask = read(); entry.microtaskObservedAt = performance.now(); });
		});
		let previous = "";
		new MutationObserver(() => {
			const state = read();
			const signature = JSON.stringify(state);
			if (signature !== previous) { proof.mutations.push({ observedAt: performance.now(), ...state }); previous = signature; }
		}).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-label"] });
	});
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== owned.baseUrl && !["data:", "blob:"].includes(url.protocol)) { receipt.externalRequests.push(url.href); await route.abort(); }
		else await route.continue();
	});
	page = context.pages()[0] || await context.newPage();
	page.setDefaultTimeout(30000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => { if (message.type() === "error") receipt.consoleErrors.push(message.text()); });
	await page.goto(owned.baseUrl);
	assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	receipt.platform = { hostArchitecture: arch(), ...await page.evaluate(() => ({ browserPlatform: navigator.platform, userAgent: navigator.userAgent })) };
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Open project", exact: true }).click();
	await (await chooser).setFiles(input);
	await page.getByRole("button", { name: "Save project file", exact: true }).waitFor();
	const pending = page.waitForEvent("download");
	pending.catch(() => {});
	await page.getByRole("button", { name: "Save project file", exact: true }).click();
	const backup = resolve(output, "opened-project.magiccut");
	await (await pending).saveAs(backup);
	const openedBytes = await readFile(backup);
	const opened = readArchive(openedBytes);
	assert.deepEqual(opened.archive.project.settings.fps, { numerator: 23, denominator: 1 });
	assert.deepEqual(opened.mediaHashes, original.mediaHashes);
	receipt.openedProject = { filename: backup, sha256: hash(openedBytes), fps: opened.archive.project.settings.fps, durationTicks: opened.archive.project.scenes.find((scene) => scene.id === opened.archive.project.currentSceneId).tracks.main.elements.reduce((end, element) => Math.max(end, element.startTime + element.duration), 0), originalMediaSha256: opened.mediaHashes };
	assert.equal(receipt.openedProject.durationTicks, 720000);
	await page.getByRole("button", { name: "Save project file", exact: true }).focus();
	await page.keyboard.press("Home");
	await page.waitForFunction(() => window.__directK.read().timecode === "00:00:00:00", undefined, { polling: 100 });
	await page.waitForTimeout(2500);
	await page.screenshot({ path: resolve(output, "warmed-project.png") });
	for (let index = 0; index < 5; index += 1) {
		const trial = { index, startedAt: new Date().toISOString(), requestedPairWaitMs: 500 };
		receipt.trials.push(trial);
		try {
			if ((await observed()).playback === "playing") await directK();
			await page.keyboard.press("Home");
			await page.waitForFunction(() => window.__directK.read().timecode === "00:00:00:00" && window.__directK.read().playback === "paused", undefined, { polling: 100 });
			trial.before = await observed();
			trial.firstEventIndex = await page.evaluate(() => window.__directK.events.length);
			trial.startInput = await directK();
			await new Promise((resume) => setTimeout(resume, 500));
			trial.pauseInput = await directK();
			await page.waitForFunction(() => window.__directK.read().playback === "paused", undefined, { polling: 100, timeout: 12000 });
			trial.afterPause = await observed();
			await new Promise((resume) => setTimeout(resume, 500));
			trial.afterStability = await observed();
			trial.events = await page.evaluate((first) => window.__directK.events.slice(first), trial.firstEventIndex);
			const downs = trial.events.filter((event) => event.type === "keydown");
			assert.equal(downs.length, 2);
			trial.actualKeydownGapMs = downs[1].captureTime - downs[0].captureTime;
			trial.observedDispatchMs = downs.map((event) => event.observedDispatchMs);
			assert.ok(downs.every((event) => event.trustedBrowserAutomationEvent && !event.ctrl && !event.meta && !event.repeat));
			assert.equal(downs[0].before.playback, "paused");
			assert.equal(downs[1].before.playback, "playing", "The second K must pause active playback, not restart after natural end.");
			assert.ok(downs[1].before.timecode > "00:00:00:00" && downs[1].before.timecode < "00:00:06:00", "Observable preview must advance before the direct pause K, without naturally ending.");
			assert.equal(trial.afterPause.playback, "paused");
			assert.equal(trial.afterStability.playback, "paused");
			assert.equal(trial.afterPause.timecode, trial.afterStability.timecode);
			assert.ok(trial.afterPause.timecode < "00:00:06:00");
			trial.status = "passed";
		} catch (error) {
			trial.status = "failed";
			trial.error = error.stack;
			trial.observedOnFailure = await observed().catch(() => null);
			trial.events ||= await page.evaluate((first) => window.__directK.events.slice(first), trial.firstEventIndex || 0).catch(() => []);
			await page.screenshot({ path: resolve(output, `trial-${index}-failure.png`) }).catch(() => {});
		}
		trial.finishedAt = new Date().toISOString();
	}
	await page.screenshot({ path: resolve(output, "final-paused.png") });
	assert.ok(receipt.trials.every((trial) => trial.status === "passed"), "One or more actual direct-K trials did not demonstrate pause before natural end.");
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	assert.deepEqual(receipt.consoleErrors, []);
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
} finally {
	if (page) receipt.domObservations = await page.evaluate(() => ({ events: window.__directK.events, mutations: window.__directK.mutations })).catch(() => null);
	await context?.close();
	await owned?.stop();
	await rm(profile, { recursive: true, force: true });
	receipt.originalArchiveAfterSha256 = hash(await readFile(input));
	receipt.packageSumsAfterSha256 = hash(await readFile(resolve(packagePath, "SHA256SUMS")));
	receipt.originalAndPackageChecksumsUnchanged = receipt.originalArchiveAfterSha256 === receipt.inputSha256 && receipt.packageSumsAfterSha256 === expectedSums;
	receipt.finishedAt = new Date().toISOString();
	receipt.serverLogs = owned?.logs();
	await writeFile(resolve(output, "direct-k.json"), `${JSON.stringify(receipt, null, 2)}\n`);
	console.log(JSON.stringify(receipt, null, 2));
}
