import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	startPackagedServer,
	readPackageIdentity,
} from "./packaged-server.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
let base = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4186";
const label = process.env.MAGIC_CUT_TEST_LABEL || "dev";
assert.match(label, /^[a-z0-9-]+$/);
const packageDirectory = process.env.MAGIC_CUT_PACKAGE_DIR || process.argv[2];
if (label === "production" && !packageDirectory)
	throw new Error(
		"Production proof requires an explicit package directory and its own packaged server.",
	);
const output = resolve(
	repository,
	"examples/verification/project-delete",
	label,
);
const source = resolve(repository, "examples/owned-sources/clip-2.mp4");
const removedSource = resolve(repository, "examples/owned-sources/clip-1.mp4");
const hashFile = async (path) =>
	createHash("sha256")
		.update(await readFile(path))
		.digest("hex");
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-delete-"));
const receipt = {
	startedAt: new Date().toISOString(),
	base,
	label,
	source,
	kind: "Fresh-profile actual UI project creation/import/backup/confirmation/cancel/delete with native IndexedDB and OPFS byte hashes. Failure injects one owned OPFS removeEntry rejection; no editor implementation is replaced.",
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
	sourceSha256Before: await hashFile(source),
	removedSourceSha256Before: await hashFile(removedSource),
};
await mkdir(output, { recursive: true });
let context;
let page;
let ownedServer;

async function storageSnapshot() {
	return page.evaluate(async () => {
		const databases = [];
		for (const info of (await indexedDB.databases()).sort((first, second) =>
			first.name.localeCompare(second.name),
		)) {
			if (!info.name.startsWith("video-editor-")) continue;
			const database = await new Promise((resolve, reject) => {
				const request = indexedDB.open(info.name);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			try {
				for (const storeName of [...database.objectStoreNames].sort()) {
					const store = database
						.transaction(storeName, "readonly")
						.objectStore(storeName);
					const records = await new Promise((resolve, reject) => {
						const request = store.getAll();
						request.onsuccess = () => resolve(request.result);
						request.onerror = () => reject(request.error);
					});
					databases.push({ database: info.name, store: storeName, records });
				}
			} finally {
				database.close();
			}
		}
		const files = [];
		async function walk(directory, prefix = "") {
			for await (const [name, handle] of directory.entries()) {
				const path = `${prefix}${name}`;
				if (handle.kind === "directory") await walk(handle, `${path}/`);
				else {
					const file = await handle.getFile();
					const digest = await crypto.subtle.digest(
						"SHA-256",
						await file.arrayBuffer(),
					);
					files.push({
						path,
						bytes: file.size,
						sha256: [...new Uint8Array(digest)]
							.map((value) => value.toString(16).padStart(2, "0"))
							.join(""),
					});
				}
			}
		}
		await walk(await navigator.storage.getDirectory());
		return JSON.parse(
			JSON.stringify({
				databases,
				files: files.sort((first, second) =>
					first.path.localeCompare(second.path),
				),
			}),
		);
	});
}

const projectRecords = (snapshot) =>
	snapshot.databases.find(
		(entry) =>
			entry.database === "video-editor-projects" && entry.store === "projects",
	)?.records || [];
const projectId = (record) => record.metadata.id;
const mediaState = (snapshot, id) => ({
	databases: snapshot.databases.filter(
		(entry) => entry.database === `video-editor-media-${id}`,
	),
	files: snapshot.files.filter((entry) =>
		entry.path.startsWith(`media-files-${id}/`),
	),
});

async function createOwnedProject(name) {
	await page.getByLabel("New project name").fill(name);
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const id = new URL(page.url()).pathname.split("/").at(-1);
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await chooser).setFiles(source);
	await page.locator('[title="clip-2.mp4"]').waitFor();
	return id;
}

try {
	if (packageDirectory) {
		ownedServer = await startPackagedServer(packageDirectory);
		base = ownedServer.baseUrl;
		receipt.base = base;
		receipt.package = ownedServer.identity;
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
	page.setDefaultTimeout(20000);
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error" || message.text().includes("vite"))
			receipt.browserConsole.push(message.text());
	});
	await page.goto(base);
	const target = await createOwnedProject("Delete only this edit");
	const removedChooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await (await removedChooser).setFiles(removedSource);
	const removedCard = page.locator('[title="clip-1.mp4"]');
	await removedCard.waitFor();
	await removedCard.click({ button: "right" });
	await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
	await removedCard.waitFor({ state: "hidden" });
	const download = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const backup = resolve(output, "owned-backup.magiccut");
	await (await download).saveAs(backup);
	receipt.backup = backup;
	receipt.backupSha256Before = await hashFile(backup);
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	const keeper = await createOwnedProject("Keep this edit");
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page
		.getByRole("button", { name: "Delete Delete only this edit", exact: true })
		.waitFor();
	const before = await storageSnapshot();
	assert.equal(projectRecords(before).length, 2);
	assert.equal(mediaState(before, target).files.length, 2);
	assert.equal(mediaState(before, target).databases[0].records.length, 1);
	receipt.removedMediaBackingRetainedBeforeProjectDeletion = true;
	assert.equal(mediaState(before, keeper).files.length, 1);
	await page
		.getByRole("button", { name: "Delete Delete only this edit", exact: true })
		.click();
	const dialog = page.getByRole("alertdialog");
	await dialog
		.getByText(/Your original files and downloaded backups stay untouched/)
		.waitFor();
	await page.waitForTimeout(250);
	await page.screenshot({ path: resolve(output, "confirmation.png") });
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	assert.deepEqual(await storageSnapshot(), before);
	receipt.cancelPreservesAllRecordsAndPayloadBytes = true;
	await page
		.getByRole("button", { name: "Delete Delete only this edit", exact: true })
		.click();
	await dialog
		.getByRole("button", { name: "Delete browser copies", exact: true })
		.click();
	await dialog.waitFor({ state: "hidden" });
	await page.waitForTimeout(1400);
	const after = await storageSnapshot();
	assert.deepEqual(projectRecords(after).map(projectId), [keeper]);
	assert.deepEqual(mediaState(after, keeper), mediaState(before, keeper));
	assert.deepEqual(
		projectRecords(after)[0],
		projectRecords(before).find((record) => projectId(record) === keeper),
	);
	assert.deepEqual(mediaState(after, target).files, []);
	receipt.projectDeletionAlsoRemovesRetainedUndoBacking = true;
	assert.ok(
		mediaState(after, target).databases.every(
			(entry) => entry.records.length === 0,
		),
	);
	await page.reload();
	await page
		.getByRole("button", { name: "Open Keep this edit", exact: true })
		.waitFor();
	assert.equal(
		await page
			.getByRole("button", { name: "Open Delete only this edit", exact: true })
			.count(),
		0,
	);
	receipt.onlyTargetCopiesRemovedAndNoAutosaveResurrection = true;
	await page.screenshot({ path: resolve(output, "after-delete.png") });
	await page
		.getByText("Project browser copies deleted", { exact: true })
		.waitFor({ state: "hidden" });
	const failureTarget = await createOwnedProject("Retry storage failure");
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page.evaluate((id) => {
		const original = FileSystemDirectoryHandle.prototype.removeEntry;
		window.__restoreOwnedDelete = () => {
			FileSystemDirectoryHandle.prototype.removeEntry = original;
		};
		FileSystemDirectoryHandle.prototype.removeEntry = function (...args) {
			if (this.name === `media-files-${id}`)
				return Promise.reject(
					new DOMException(
						"Owned verification storage failure",
						"UnknownError",
					),
				);
			return original.apply(this, args);
		};
	}, failureTarget);
	await page
		.getByRole("button", { name: "Delete Retry storage failure", exact: true })
		.click();
	await dialog
		.getByRole("button", { name: "Delete browser copies", exact: true })
		.click();
	await dialog
		.getByRole("alert")
		.filter({ hasText: "Deletion did not finish" })
		.waitFor();
	assert.equal(await dialog.isVisible(), true);
	assert.equal(
		await page
			.getByText("Project browser copies deleted", { exact: true })
			.count(),
		0,
	);
	const failed = await storageSnapshot();
	assert.ok(
		projectRecords(failed).some(
			(record) => projectId(record) === failureTarget,
		),
	);
	assert.deepEqual(mediaState(failed, keeper), mediaState(before, keeper));
	await page.screenshot({ path: resolve(output, "storage-failure.png") });
	receipt.partialFailure = {
		surfaced: true,
		dialogRemainsOpen: true,
		projectRetained: true,
		keeperPreserved: true,
		remainingTargetMedia: mediaState(failed, failureTarget),
	};
	await page.evaluate(() => {
		window.__restoreOwnedDelete();
		delete window.__restoreOwnedDelete;
	});
	await dialog
		.getByRole("button", { name: "Delete browser copies", exact: true })
		.click();
	await dialog.waitFor({ state: "hidden" });
	const retried = await storageSnapshot();
	assert.deepEqual(projectRecords(retried).map(projectId), [keeper]);
	assert.deepEqual(mediaState(retried, failureTarget).files, []);
	assert.deepEqual(mediaState(retried, keeper), mediaState(before, keeper));
	receipt.retryCompletesRemainingCleanup = true;
	receipt.sourceSha256After = await hashFile(source);
	receipt.removedSourceSha256After = await hashFile(removedSource);
	receipt.backupSha256After = await hashFile(backup);
	assert.equal(receipt.sourceSha256After, receipt.sourceSha256Before);
	assert.equal(
		receipt.removedSourceSha256After,
		receipt.removedSourceSha256Before,
	);
	assert.equal(receipt.backupSha256After, receipt.backupSha256Before);
	assert.deepEqual(receipt.pageErrors, []);
	assert.deepEqual(receipt.externalRequests, []);
	assert.equal(
		receipt.browserConsole.some((entry) =>
			/hot updated|page reload/.test(entry),
		),
		false,
	);
	if (ownedServer) {
		receipt.packageAfter = await readPackageIdentity(packageDirectory);
		assert.deepEqual(receipt.packageAfter, ownedServer.identity);
	}
	receipt.snapshots = { before, after, failed, retried };
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
} finally {
	await context?.close();
	if (ownedServer) receipt.ownedServer.logs = ownedServer.logs();
	await ownedServer?.stop();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "project-delete.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
