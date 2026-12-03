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
		resolve(
			repository,
			"releases/reliability-clean-install/magic-cut-linux-arm64",
		),
);
const expectedPackageHash =
	process.env.MAGIC_CUT_EXPECTED_PACKAGE_HASH ||
	"2e0717bc1f1d55fdcd9ac4789a09578e239c045e7e93686a1dbccc085d0fb9db";
const output = resolve(
	repository,
	process.env.MAGIC_CUT_CLONE_OUTPUT ||
		"examples/verification/clone-history-before-fix",
);
const source = resolve(repository, "examples/owned-sources/clip-1.mp4");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-clone-history-"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const receipt = {
	startedAt: new Date().toISOString(),
	kind: "Immutable production package, actual DOM filechooser and keyboard automation only. No editor hooks, source imports, platform spoofing or external media. Automation is not a human timing or native Mac/CapCut comparison.",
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
const sceneTracks = (archive) =>
	archive.project.scenes.find(
		(scene) => scene.id === archive.project.currentSceneId,
	).tracks;
const allTracks = (tracks) => [...tracks.overlay, tracks.main, ...tracks.audio];
const key = async (value) => {
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.focus();
	await page.keyboard.press(value);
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
	receipt.originalSourceSha256 = sourceHash;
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
		window.__cloneHistoryKeys = [];
		document.addEventListener("keydown", (event) =>
			window.__cloneHistoryKeys.push({
				key: event.key,
				ctrl: event.ctrlKey,
				shift: event.shiftKey,
				meta: event.metaKey,
				trustedBrowserAutomationEvent: event.isTrusted,
				target: event.target?.tagName,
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
	for (const operation of ["duplicate", "paste"]) {
		const check = {
			startedAt: new Date().toISOString(),
			clickpath:
				operation === "duplicate"
					? "New project → Import owned clip → Add to timeline → select clip → Ctrl+D → Transform / Position X80 → Ctrl+Z twice → Ctrl+Shift+Z twice"
					: "New project → Import owned clip → Add to timeline → select clip → Ctrl+C → Ctrl+V → Transform / Position X80 → Ctrl+Z twice → Ctrl+Shift+Z twice",
		};
		receipt.checks[operation] = check;
		try {
			if (operation !== "duplicate") await page.goto(ownedServer.baseUrl);
			await page
				.getByLabel("New project name")
				.fill(`Production ${operation} history`);
			await page
				.getByRole("button", { name: "New project", exact: true })
				.click();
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
				.click();
			const portable = async (label) => {
				const pending = page.waitForEvent("download");
				pending.catch(() => {});
				await page
					.getByRole("button", { name: "Save project file", exact: true })
					.click();
				const filename = resolve(output, `${operation}-${label}.magiccut`);
				await (await pending).saveAs(filename);
				const bytes = await readFile(filename);
				const entries = unzipSync(new Uint8Array(bytes));
				const archive = JSON.parse(strFromU8(entries["project.json"]));
				assert.equal(archive.media.length, 1);
				const mediaHash = hash(entries[`media/${archive.media[0].id}`]);
				assert.equal(mediaHash, sourceHash);
				receipt.archives.push({
					operation,
					label,
					filename,
					sha256: hash(bytes),
					originalSourceSha256: mediaHash,
					project: archive.project,
				});
				return archive;
			};
			const baseline = await portable("00-baseline");
			if (operation === "duplicate") await key("Control+d");
			else {
				await key("Control+c");
				await key("Control+v");
			}
			const cloned = await portable("01-cloned");
			const originals = new Set(
				allTracks(sceneTracks(baseline)).flatMap((track) =>
					track.elements.map((element) => element.id),
				),
			);
			const generated = allTracks(sceneTracks(cloned)).flatMap((track) =>
				track.elements
					.filter((element) => !originals.has(element.id))
					.map((element) => ({ trackId: track.id, element })),
			);
			assert.equal(generated.length, 1);
			check.initialGenerated = generated[0];
			check.inspectorAfterClone = await inspector();
			assert.equal(check.inspectorAfterClone.positionAvailable, true);
			const position = page.getByRole("textbox", {
				name: "Position X",
				exact: true,
			});
			await position.fill("80");
			await position.press("Tab");
			const positioned = await portable("02-position");
			const positionedElement = allTracks(sceneTracks(positioned))
				.flatMap((track) => track.elements)
				.find((element) => element.id === generated[0].element.id);
			assert.equal(positionedElement.params["transform.positionX"], 80);
			await key("Control+z");
			const undoProperty = await portable("03-undo-position");
			assert.deepEqual(sceneTracks(undoProperty), sceneTracks(cloned));
			await key("Control+z");
			const undoBoth = await portable("04-undo-clone");
			assert.deepEqual(sceneTracks(undoBoth), sceneTracks(baseline));
			await key("Control+Shift+z");
			const redoClone = await portable("05-redo-clone");
			check.redoGenerated = allTracks(sceneTracks(redoClone)).flatMap((track) =>
				track.elements
					.filter((element) => !originals.has(element.id))
					.map((element) => ({ trackId: track.id, element })),
			);
			check.exactCloneRedo =
				JSON.stringify(sceneTracks(redoClone)) ===
				JSON.stringify(sceneTracks(cloned));
			await key("Control+Shift+z");
			const redoProperty = await portable("06-redo-position");
			check.exactPropertyRedo =
				JSON.stringify(sceneTracks(redoProperty)) ===
				JSON.stringify(sceneTracks(positioned));
			check.inspectorAfterDependentRedo = await inspector();
			await page.screenshot({
				path: resolve(output, `${operation}-history.png`),
			});
			assert.equal(check.exactPropertyRedo, true);
			assert.equal(
				check.inspectorAfterDependentRedo.positionAvailable,
				true,
				`${operation} → Position X → Undo twice → Redo twice leaves no selected-clip inspector.`,
			);
			await position.fill("96");
			await position.press("Tab");
			const editedAgain = await portable("07-edit-without-reselection");
			assert.equal(
				allTracks(sceneTracks(editedAgain))
					.flatMap((track) => track.elements)
					.find((element) => element.id === generated[0].element.id).params[
					"transform.positionX"
				],
				96,
			);
			check.editWithoutReselection = true;
			assert.equal(
				check.exactCloneRedo,
				true,
				"Redo must retain generated element, track and keyframe identities.",
			);
			check.status = "passed";
		} catch (error) {
			check.status = "failed";
			check.error = error.stack;
			await page
				.screenshot({ path: resolve(output, `${operation}-failure.png`) })
				.catch(() => {});
		} finally {
			check.keyboardEvents = await page
				.evaluate(() => window.__cloneHistoryKeys)
				.catch(() => []);
			check.finishedAt = new Date().toISOString();
		}
	}
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	assert.deepEqual(receipt.consoleErrors, []);
	assert.ok(
		Object.values(receipt.checks).every((check) => check.status === "passed"),
	);
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
} finally {
	await context?.close();
	await ownedServer?.stop();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	receipt.serverOutput = ownedServer?.logs();
	await writeFile(
		resolve(output, "clone-history.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
