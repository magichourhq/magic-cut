import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { startPackagedServer } from "./packaged-server.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const packageDirectory = process.argv[2];
let base = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4186";
const output = resolve(
	repository,
	"examples/verification/media-lifecycle",
	packageDirectory ? "production" : "dev-native",
);
const source = resolve(repository, "examples/owned-sources/clip-2.mp4");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-media-lifecycle-"));
const hash = async (path) =>
	createHash("sha256")
		.update(await readFile(path))
		.digest("hex");
const receipt = {
	startedAt: new Date().toISOString(),
	base,
	kind: "Native UI import, actual OPFS reopen, remove, immediate Undo, durable Save, source-byte hashes, fresh reopen, and confirmed project deletion of hidden Undo copies. Native IndexedDB/OPFS and downloaded backup assertions only, no editor hooks or application source imports.",
	sourceSha256: await hash(source),
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
	checks: {},
};
await mkdir(output, { recursive: true });
let context;
let page;
let ownedServer;
const sourceState = async () =>
	page.evaluate(async () => {
		const projectId = location.pathname.split("/").at(-1);
		const readRecords = async (name, storeName) => {
			const database = await new Promise((resume, reject) => {
				const request = indexedDB.open(name);
				request.onsuccess = () => resume(request.result);
				request.onerror = () => reject(request.error);
			});
			try {
				return await new Promise((resume, reject) => {
					const request = database
						.transaction(storeName, "readonly")
						.objectStore(storeName)
						.getAll();
					request.onsuccess = () => resume(request.result);
					request.onerror = () => reject(request.error);
				});
			} finally {
				database.close();
			}
		};
		const asset = (
			await readRecords(`video-editor-media-${projectId}`, "media-metadata")
		)[0];
		if (!asset) return null;
		const project = (
			await readRecords("video-editor-projects", "projects")
		).find((entry) => entry.metadata.id === projectId);
		const root = await navigator.storage.getDirectory();
		const directory = await root.getDirectoryHandle(`media-files-${projectId}`);
		const file = await (await directory.getFileHandle(asset.id)).getFile();
		const digest = await crypto.subtle.digest(
			"SHA-256",
			await file.arrayBuffer(),
		);
		return {
			id: asset.id,
			bytes: file.size,
			sha256: [...new Uint8Array(digest)]
				.map((value) => value.toString(16).padStart(2, "0"))
				.join(""),
			clips: project.scenes
				.find((scene) => scene.id === project.currentSceneId)
				.tracks.main.elements.map((element) => element.id),
			writes: window.__mediaLifecycleWrites || 0,
		};
	});
const save = async () => {
	await page.evaluate(() => {
		window.__mediaLifecycleSaved = false;
		window.__mediaLifecycleSaveObserver?.disconnect();
		window.__mediaLifecycleSaveObserver = new MutationObserver((records) => {
			for (const record of records)
				for (const node of record.addedNodes)
					if (node.textContent?.includes("Project saved on this machine"))
						window.__mediaLifecycleSaved = true;
		});
		window.__mediaLifecycleSaveObserver.observe(document.body, {
			childList: true,
			subtree: true,
		});
	});
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.waitForFunction(() => window.__mediaLifecycleSaved);
};
const removeAsset = async () => {
	await page.locator('[title="clip-2.mp4"]').click({ button: "right" });
	await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
	await page.locator('[title="clip-2.mp4"]').waitFor({ state: "hidden" });
};

try {
	if (packageDirectory) {
		ownedServer = await startPackagedServer(packageDirectory);
		base = ownedServer.baseUrl;
		receipt.base = base;
		receipt.packageIdentity = ownedServer.identity;
		receipt.ownedServer = { pid: ownedServer.server.pid, baseUrl: base };
	}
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
		],
	});
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (
			url.origin !== new URL(base).origin &&
			!["blob:", "data:"].includes(url.protocol)
		) {
			receipt.externalRequests.push(url.href);
			await route.abort();
		} else await route.continue();
	});
	page = context.pages()[0] || (await context.newPage());
	page.setDefaultTimeout(25000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error" || message.text().includes("vite"))
			receipt.browserConsole.push(message.text());
	});
	await page.goto(base);
	if (packageDirectory)
		assert.equal(await page.evaluate(() => "__magicCut" in window), false);
	await page.getByLabel("New project name").fill("Media lifecycle proof");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	receipt.projectId = projectId;
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(source);
	const card = page.locator('[title="clip-2.mp4"]').locator("..");
	await card.hover();
	await card
		.getByRole("button", { name: "Add to timeline", exact: true })
		.click();
	await save();
	await page.reload();
	await page.locator('[title="clip-2.mp4"]').waitFor();
	const before = await sourceState();
	assert.equal(before.sha256, receipt.sourceSha256);
	assert.equal(before.clips.length, 1);
	await page.evaluate(() => {
		const original = FileSystemFileHandle.prototype.createWritable;
		window.__mediaLifecycleWrites = 0;
		FileSystemFileHandle.prototype.createWritable = function (...arguments_) {
			window.__mediaLifecycleWrites += 1;
			return original.apply(this, arguments_);
		};
	});
	for (let iteration = 0; iteration < 3; iteration += 1) {
		await removeAsset();
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.focus();
		await page.keyboard.press("Control+z");
		await page.locator('[title="clip-2.mp4"]').waitFor();
		await save();
		const after = await sourceState();
		assert.equal(after.sha256, before.sha256);
		assert.deepEqual(after.clips, before.clips);
		assert.equal(
			after.writes,
			0,
			"Undo must not rewrite its OPFS-backed source File",
		);
	}
	const backup = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const backupPath = resolve(output, "Undo-restored.magiccut");
	await (await backup).saveAs(backupPath);
	const entries = unzipSync(new Uint8Array(await readFile(backupPath)));
	assert.equal(
		createHash("sha256").update(entries[`media/${before.id}`]).digest("hex"),
		before.sha256,
	);
	receipt.checks.restoredInMemoryFileReadableThroughBackup = true;
	receipt.checks.immediateUndoPreservesReadableImmutableBytes = true;
	await page.screenshot({ path: resolve(output, "undo-restored.png") });
	await page.reload();
	await page.locator('[title="clip-2.mp4"]').waitFor();
	const reopened = await sourceState();
	assert.equal(reopened.sha256, before.sha256);
	assert.deepEqual(reopened.clips, before.clips);
	receipt.checks.freshReopenPreservesRestoredSourceAndClip = true;
	await removeAsset();
	await save();
	await page.reload();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	assert.equal(await page.locator('[title="clip-2.mp4"]').count(), 0);
	const hidden = await page.evaluate(
		async ({ projectId, assetId }) => {
			const root = await navigator.storage.getDirectory();
			const directory = await root.getDirectoryHandle(
				`media-files-${projectId}`,
			);
			return (await (await directory.getFileHandle(assetId)).getFile()).size;
		},
		{ projectId, assetId: before.id },
	);
	assert.equal(hidden, before.bytes);
	receipt.checks.hiddenUndoCopyRetainedWithoutVisibleAsset = true;
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page
		.getByRole("button", { name: "Delete Media lifecycle proof", exact: true })
		.click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Delete browser copies", exact: true })
		.click();
	await page.getByRole("alertdialog").waitFor({ state: "hidden" });
	const remaining = await page.evaluate(async (projectId) => {
		const root = await navigator.storage.getDirectory();
		try {
			const directory = await root.getDirectoryHandle(
				`media-files-${projectId}`,
			);
			const names = [];
			for await (const name of directory.keys()) names.push(name);
			return names;
		} catch (error) {
			if (error.name === "NotFoundError") return [];
			throw error;
		}
	}, projectId);
	assert.deepEqual(remaining, []);
	receipt.checks.confirmedProjectDeletionReclaimsHiddenBytes = true;
	assert.equal(await hash(source), receipt.sourceSha256);
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	assert.ok(
		!receipt.browserConsole.some((entry) =>
			/hot updated|page reload/i.test(entry),
		),
	);
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack || String(error);
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
	throw error;
} finally {
	receipt.completedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "receipt.json"),
		JSON.stringify(receipt, null, 2),
	);
	await context?.close();
	await ownedServer?.stop();
	await rm(profile, { recursive: true, force: true });
	console.log(JSON.stringify(receipt, null, 2));
}
