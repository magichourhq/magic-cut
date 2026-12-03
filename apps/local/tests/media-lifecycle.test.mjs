import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test } from "node:test";
import ts from "typescript";

const root = new URL("../../web/src/", import.meta.url);
const audited = [];

async function loadSource(relative, modules) {
	const path = new URL(relative, root);
	const source = await readFile(path, "utf8");
	audited.push({
		path: path.pathname,
		sha256: createHash("sha256").update(source).digest("hex"),
	});
	const javascript = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
		},
	}).outputText;
	const exports = {};
	new Function("require", "exports", "console", javascript)(
		(name) => {
			assert.ok(name in modules, `Unexpected dependency ${name}`);
			return modules[name];
		},
		exports,
		{ error() {}, warn() {} },
	);
	return exports;
}

function deferred() {
	let resolve;
	const promise = new Promise((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

async function storageHarness() {
	const files = new Map();
	const metadata = new Map();
	let failure = null;
	let beforeWrite = null;
	class IndexedDBAdapter {
		constructor({ dbName }) {
			this.dbName = dbName;
		}
		async set({ key, value }) {
			metadata.set(`${this.dbName}:${key}`, value);
		}
		async remove(key) {
			metadata.delete(`${this.dbName}:${key}`);
		}
		async get(key) {
			return metadata.get(`${this.dbName}:${key}`);
		}
		async clear() {
			for (const key of metadata.keys())
				if (key.startsWith(`${this.dbName}:`)) metadata.delete(key);
		}
	}
	class OPFSAdapter {
		constructor(directory) {
			this.directory = directory;
		}
		async set({ key, value }) {
			await beforeWrite?.();
			if (failure) throw failure;
			files.set(`${this.directory}:${key}`, value);
		}
		async remove(key) {
			files.delete(`${this.directory}:${key}`);
		}
		async get(key) {
			return files.get(`${this.directory}:${key}`);
		}
		async clear() {
			for (const key of files.keys())
				if (key.startsWith(`${this.directory}:`)) files.delete(key);
		}
	}
	const { storageService } = await loadSource("services/storage/service.ts", {
		"@/timeline/scenes": {},
		"./indexeddb-adapter": { IndexedDBAdapter },
		"./opfs-adapter": { OPFSAdapter },
		"./quota": { isStorageQuotaExceededError: () => false },
		"@/services/storage/migrations": {},
		"@/wasm": {},
	});
	return {
		storageService,
		files,
		metadata,
		fail: (error) => {
			failure = error;
		},
		beforeWrite: (callback) => {
			beforeWrite = callback;
		},
	};
}

async function mediaHarness({
	initialId = "project-a",
	beforeWrite = async () => {},
} = {}) {
	const writes = [];
	const ratchets = [];
	const errors = [];
	const removed = [];
	let activeId = initialId;
	const { MediaManager } = await loadSource("core/managers/media-manager.ts", {
		sonner: { toast: { error: (...arguments_) => errors.push(arguments_) } },
		"@/services/storage/service": {
			storageService: {
				async saveMediaAsset({ projectId, mediaAsset }) {
					await beforeWrite();
					writes.push({ projectId, assetId: mediaAsset.id });
				},
				async deleteMediaAsset({ id }) {
					removed.push(id);
				},
				isQuotaExceededError: () => false,
			},
		},
		"@/utils/id": { generateUUID: () => "pending-source" },
		"@/services/video-cache/service": { videoCache: { clearAll() {} } },
		"@/services/waveform-cache/service": { waveformCache: { clearAll() {} } },
		"@/commands": {},
	});
	const editor = {
		project: {
			getActiveOrNull: () => ({ metadata: { id: activeId } }),
			ratchetFpsForImportedMedia() {
				ratchets.push(activeId);
			},
		},
	};
	editor.media = new MediaManager(editor);
	return {
		editor,
		writes,
		ratchets,
		errors,
		removed,
		switchProject: (id) => {
			activeId = id;
		},
	};
}

const sourceAsset = () => ({
	name: "Owned clip",
	type: "video",
	fps: 60,
	file: new File(["owned"], "clip.mp4"),
});

test("media stays unavailable until persistence commits and a switched or canceled import cannot publish afterward", async () => {
	for (const cancel of [false, true]) {
		const gate = deferred();
		const runtime = await mediaHarness({ beforeWrite: () => gate.promise });
		const controller = new AbortController();
		const pending = runtime.editor.media.addMediaAsset({
			projectId: "project-a",
			asset: sourceAsset(),
			signal: controller.signal,
		});
		assert.equal(runtime.editor.media.getAssets().length, 0);
		if (cancel) controller.abort();
		else runtime.switchProject("project-b");
		gate.resolve();
		assert.equal(await pending, null);
		assert.equal(runtime.editor.media.getAssets().length, 0);
		assert.deepEqual(runtime.ratchets, []);
	}
});

test("a nonquota import write failure remains unpublished, cleans up, and reports an error", async () => {
	const runtime = await mediaHarness({
		beforeWrite: () => {
			throw new Error("Disk write interrupted");
		},
	});
	assert.equal(
		await runtime.editor.media.addMediaAsset({
			projectId: "project-a",
			asset: sourceAsset(),
		}),
		null,
	);
	assert.equal(runtime.editor.media.getAssets().length, 0);
	assert.deepEqual(runtime.removed, ["pending-source"]);
	assert.match(JSON.stringify(runtime.errors), /Could not save Owned clip/);
	assert.match(JSON.stringify(runtime.errors), /Disk write interrupted/);
});

test("failed media operations block a false durable save but do not poison a successful retry", async () => {
	const runtime = await storageHarness();
	const asset = { ...sourceAsset(), id: "source" };
	runtime.fail(new Error("Disk write interrupted"));
	await assert.rejects(
		runtime.storageService.saveMediaAsset({
			projectId: "project",
			mediaAsset: asset,
		}),
		/Disk write interrupted/,
	);
	await assert.rejects(
		runtime.storageService.flushProjectMedia({ projectId: "project" }),
		/could not be saved safely/,
	);
	runtime.fail(null);
	await runtime.storageService.saveMediaAsset({
		projectId: "project",
		mediaAsset: asset,
	});
	await runtime.storageService.flushProjectMedia({ projectId: "project" });
	assert.equal(
		await (
			await runtime.storageService.loadMediaAsset({
				projectId: "project",
				id: "source",
			})
		).file.text(),
		"owned",
	);
});

test("project deletion waits for queued media writes and removes their copies instead of resurrecting them", async () => {
	const runtime = await storageHarness();
	const gate = deferred();
	runtime.beforeWrite(() => gate.promise);
	const saving = runtime.storageService.saveMediaAsset({
		projectId: "project",
		mediaAsset: { ...sourceAsset(), id: "source" },
	});
	const deleting = runtime.storageService.deleteProjectMedia({
		projectId: "project",
	});
	gate.resolve();
	await Promise.all([saving, deleting]);
	await runtime.storageService.flushProjectMedia({ projectId: "project" });
	assert.equal(runtime.files.size, 0);
	assert.equal(runtime.metadata.size, 0);
});

test("project-save success waits for source media durability", async () => {
	const runtime = await storageHarness();
	const gate = deferred();
	runtime.beforeWrite(() => gate.promise);
	const date = new Date();
	const project = {
		metadata: {
			id: "project",
			name: "Owned edit",
			duration: 0,
			createdAt: date,
			updatedAt: date,
		},
		scenes: [
			{
				id: "main",
				name: "Main",
				isMain: true,
				tracks: {
					main: { id: "video", type: "video", elements: [] },
					overlay: [],
					audio: [],
				},
				bookmarks: [],
				createdAt: date,
				updatedAt: date,
			},
		],
		settings: {},
		currentSceneId: "main",
		version: 31,
	};
	const media = runtime.storageService.saveMediaAsset({
		projectId: "project",
		mediaAsset: { ...sourceAsset(), id: "source" },
	});
	let complete = false;
	const saving = runtime.storageService.saveProject({ project }).then(() => {
		complete = true;
	});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(complete, false);
	assert.equal(runtime.metadata.has("video-editor-projects:project"), false);
	gate.resolve();
	await Promise.all([media, saving]);
	assert.equal(runtime.metadata.has("video-editor-projects:project"), true);
	assert.equal(runtime.files.has("media-files-project:source"), true);
});

test("undoable removal retains immutable source bytes and whole-project deletion reclaims hidden copies", async () => {
	const runtime = await storageHarness();
	const asset = { ...sourceAsset(), id: "source" };
	await runtime.storageService.saveMediaAsset({
		projectId: "project",
		mediaAsset: asset,
	});
	await runtime.storageService.hideMediaAsset({
		projectId: "project",
		id: "source",
	});
	assert.equal(
		await runtime.storageService.loadMediaAsset({
			projectId: "project",
			id: "source",
		}),
		null,
	);
	assert.equal(runtime.files.has("media-files-project:source"), true);
	runtime.beforeWrite(() => {
		throw new Error("Undo must not rewrite its backing file");
	});
	await runtime.storageService.restoreMediaAsset({
		projectId: "project",
		mediaAsset: asset,
	});
	await runtime.storageService.flushProjectMedia({ projectId: "project" });
	assert.equal(
		await (
			await runtime.storageService.loadMediaAsset({
				projectId: "project",
				id: "source",
			})
		).file.text(),
		"owned",
	);
	await runtime.storageService.hideMediaAsset({
		projectId: "project",
		id: "source",
	});
	await runtime.storageService.deleteProjectMedia({ projectId: "project" });
	assert.equal(runtime.files.size, 0);
	assert.equal(runtime.metadata.size, 0);
});

test("late ordinary import cannot publish old-project media or change the new project's FPS", async () => {
	const writes = [];
	const ratchets = [];
	let activeId = "project-b";
	const { MediaManager } = await loadSource("core/managers/media-manager.ts", {
		sonner: { toast: { error() {} } },
		"@/services/storage/service": {
			storageService: {
				async saveMediaAsset({ projectId, mediaAsset }) {
					writes.push({ projectId, assetId: mediaAsset.id });
				},
				isQuotaExceededError: () => false,
			},
		},
		"@/utils/id": { generateUUID: () => "late-source" },
		"@/services/video-cache/service": { videoCache: { clearAll() {} } },
		"@/services/waveform-cache/service": { waveformCache: { clearAll() {} } },
		"@/commands": {},
	});
	const editor = {
		project: {
			getActiveOrNull: () => ({ metadata: { id: activeId } }),
			ratchetFpsForImportedMedia() {
				ratchets.push(activeId);
			},
		},
	};
	const media = new MediaManager(editor);
	media.setAssets({ assets: [{ id: "b-source", name: "Project B source" }] });
	await media.addMediaAsset({
		projectId: "project-a",
		asset: {
			name: "Project A pending import",
			type: "video",
			fps: 60,
			file: new File(["owned"], "pending.mp4"),
		},
	});
	assert.deepEqual(
		media.getAssets().map((asset) => asset.id),
		["b-source"],
	);
	assert.deepEqual(writes, []);
	assert.deepEqual(ratchets, []);
});

test("removing media then immediately undoing drains persistence and reopens the restored source", async () => {
	const files = new Map();
	const metadata = new Map();
	const removeGate = deferred();
	const deleteStarted = deferred();
	let physicalWrites = 0;
	class IndexedDBAdapter {
		constructor({ dbName }) {
			this.dbName = dbName;
		}
		async set({ key, value }) {
			metadata.set(`${this.dbName}:${key}`, value);
		}
		async remove(key) {
			deleteStarted.resolve();
			await removeGate.promise;
			metadata.delete(`${this.dbName}:${key}`);
		}
		async get(key) {
			return metadata.get(`${this.dbName}:${key}`);
		}
	}
	class OPFSAdapter {
		constructor(directory) {
			this.directory = directory;
		}
		async set({ key, value }) {
			physicalWrites += 1;
			files.set(`${this.directory}:${key}`, value);
		}
		async remove(key) {
			files.delete(`${this.directory}:${key}`);
		}
		async get(key) {
			return files.get(`${this.directory}:${key}`);
		}
	}
	const { storageService } = await loadSource("services/storage/service.ts", {
		"@/timeline/scenes": {},
		"./indexeddb-adapter": { IndexedDBAdapter },
		"./opfs-adapter": { OPFSAdapter },
		"./quota": { isStorageQuotaExceededError: () => false },
		"@/services/storage/migrations": {},
		"@/wasm": {},
	});
	const asset = {
		id: "owned-source",
		name: "Owned clip",
		type: "video",
		file: new File(["sole local imported copy"], "clip.mp4"),
	};
	await storageService.saveMediaAsset({
		projectId: "project",
		mediaAsset: asset,
	});
	const tracks = { main: { id: "main", elements: [] }, overlay: [], audio: [] };
	let assets = [asset];
	const editor = {
		media: {
			getAssets: () => assets,
			setAssets: ({ assets: updated }) => {
				assets = updated;
			},
		},
		scenes: {
			getActiveScene: () => ({ id: "main", tracks }),
			getScenes: () => [{ id: "main", tracks }],
		},
		timeline: { updateTracks() {}, deleteElements() {} },
	};
	const { RemoveMediaAssetCommand } = await loadSource(
		"commands/media/remove-media-asset.ts",
		{
			sonner: { toast: { error() {} } },
			"@/commands/base-command": { Command: class {} },
			"@/core": { EditorCore: { getInstance: () => editor } },
			"@/media/waveform-summary": {
				buildWaveformSourceKey: () => "owned-source",
			},
			"@/services/storage/service": { storageService },
			"@/services/video-cache/service": { videoCache: { clearVideo() {} } },
			"@/services/waveform-cache/service": {
				waveformCache: { clearSource() {} },
			},
			"@/timeline/element-utils": {
				hasMediaId: (element) => !!element.mediaId,
			},
		},
	);
	const command = new RemoveMediaAssetCommand({
		projectId: "project",
		assetId: asset.id,
	});
	command.execute();
	await deleteStarted.promise;
	command.undo();
	let flushed = false;
	const flushing = storageService
		.flushProjectMedia({ projectId: "project" })
		.then(() => {
			flushed = true;
		});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(assets.length, 1);
	assert.equal(files.has("media-files-project:owned-source"), true);
	assert.equal(flushed, false);
	removeGate.resolve();
	await flushing;
	assert.equal(files.has("media-files-project:owned-source"), true);
	assert.equal(metadata.has("video-editor-media-project:owned-source"), true);
	assert.equal(physicalWrites, 1);
	const reopened = await storageService.loadMediaAsset({
		projectId: "project",
		id: asset.id,
	});
	assert.equal(reopened.id, asset.id);
	assert.equal(await reopened.file.text(), await asset.file.text());
});

test("switching scenes clears origin history and selection instead of overwriting destination clips", async () => {
	const project = { metadata: { id: "project" }, settings: {} };
	let cleared = 0;
	let paused = 0;
	const editor = {
		project: { getActive: () => project, setActiveProject() {} },
		selection: {
			getSnapshot: () => ({}),
			applySelectionPatch: () => ({}),
			restoreSnapshot() {},
			clearSelection() {
				cleared += 1;
			},
		},
		playback: {
			pause() {
				paused += 1;
			},
		},
	};
	const { ScenesManager } = await loadSource(
		"core/managers/scenes-manager.ts",
		{
			"@/services/storage/service": {},
			"@/timeline/scenes": {
				ensureMainScene: ({ scenes }) => scenes,
				getMainScene: ({ scenes }) => scenes[0],
			},
			"@/timeline/bookmarks/index": {},
			"@/commands/scene": {},
		},
	);
	const { CommandManager } = await loadSource("core/managers/commands.ts", {
		"@/ripple": {},
	});
	const { DeleteElementsCommand } = await loadSource(
		"commands/timeline/element/delete-elements.ts",
		{
			"@/commands/base-command": { Command: class {} },
			"@/core": { EditorCore: { getInstance: () => editor } },
		},
	);
	editor.scenes = new ScenesManager(editor);
	editor.command = new CommandManager(editor);
	editor.timeline = {
		updateTracks: (tracks) => editor.scenes.updateSceneTracks({ tracks }),
	};
	const buildScene = (id, clip) => ({
		id,
		name: id,
		isMain: id === "scene-a",
		tracks: {
			main: {
				id: `${id}-main`,
				type: "video",
				elements: [{ id: clip, type: "video" }],
			},
			overlay: [],
			audio: [],
		},
	});
	editor.scenes.initializeScenes({
		scenes: [buildScene("scene-a", "a-clip"), buildScene("scene-b", "b-clip")],
		currentSceneId: "scene-a",
	});
	editor.command.execute({
		command: new DeleteElementsCommand({
			elements: [{ trackId: "scene-a-main", elementId: "a-clip" }],
		}),
	});
	assert.equal(editor.scenes.getActiveScene().tracks.main.elements.length, 0);
	await editor.scenes.switchToScene({ sceneId: "scene-a" });
	assert.equal(editor.command.canUndo(), true);
	assert.equal(cleared, 0);
	await editor.scenes.switchToScene({ sceneId: "scene-b" });
	assert.equal(
		editor.scenes.getActiveScene().tracks.main.elements[0].id,
		"b-clip",
	);
	assert.equal(editor.command.canUndo(), false);
	assert.equal(cleared, 1);
	assert.equal(paused, 1);
	editor.command.undo();
	assert.equal(editor.scenes.getActiveScene().id, "scene-b");
	assert.equal(editor.scenes.getActiveScene().tracks.main.id, "scene-b-main");
	assert.equal(
		editor.scenes.getActiveScene().tracks.main.elements[0].id,
		"b-clip",
	);
	assert.equal(
		editor.scenes
			.getScenes()
			.some((scene) =>
				scene.tracks.main.elements.some((clip) => clip.id === "b-clip"),
			),
		true,
	);
});

test("asset removal refuses references in other scenes without changing their media or tracks", async () => {
	const asset = { ...sourceAsset(), id: "shared-source" };
	const tracks = { main: { id: "main", elements: [] }, overlay: [], audio: [] };
	const otherTracks = {
		main: {
			id: "other-main",
			elements: [{ id: "other-clip", mediaId: asset.id }],
		},
		overlay: [],
		audio: [],
	};
	const warnings = [];
	const editor = {
		media: {
			getAssets: () => [asset],
			setAssets() {
				assert.fail("Shared media must remain available");
			},
		},
		scenes: {
			getActiveScene: () => ({ id: "main", tracks }),
			getScenes: () => [
				{ id: "main", tracks },
				{ id: "other", name: "Other scene", tracks: otherTracks },
			],
		},
		timeline: {
			updateTracks() {
				assert.fail("Other scene tracks must stay intact");
			},
			deleteElements() {
				assert.fail("Other scene clips must stay intact");
			},
		},
	};
	const { RemoveMediaAssetCommand } = await loadSource(
		"commands/media/remove-media-asset.ts",
		{
			sonner: {
				toast: { error: (...arguments_) => warnings.push(arguments_) },
			},
			"@/commands/base-command": { Command: class {} },
			"@/core": { EditorCore: { getInstance: () => editor } },
			"@/media/waveform-summary": {},
			"@/services/storage/service": { storageService: {} },
			"@/services/video-cache/service": {},
			"@/services/waveform-cache/service": {},
			"@/timeline/element-utils": {
				hasMediaId: (element) => !!element.mediaId,
			},
		},
	);
	const command = new RemoveMediaAssetCommand({
		projectId: "project",
		assetId: asset.id,
	});
	command.execute();
	command.undo();
	assert.match(JSON.stringify(warnings), /used in another scene/);
	assert.match(JSON.stringify(warnings), /Other scene/);
	assert.equal(otherTracks.main.elements[0].mediaId, asset.id);
});

test("source receipts", () => {
	console.log(JSON.stringify({ audited }));
});
