import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

async function loadSource(path, modules) {
	const source = await readFile(new URL(path, import.meta.url), "utf8");
	const javascript = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
		},
	}).outputText;
	const exports = {};
	const emptyUi = new Proxy({}, { get: () => () => null });
	new Function("require", "exports", "console", javascript)(
		(name) => modules[name] ?? emptyUi,
		exports,
		{ error() {} },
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

function harness({
	preparation = Promise.resolve(),
	failures = new Set(),
} = {}) {
	const cleanups = [];
	const stateChanges = [];
	const results = [];
	const adds = [];
	const commands = [];
	let selectedFiles;
	let currentId = "project-a";
	let currentSceneId = "scene-a";
	const project = { metadata: { id: "project-a" } };
	const assets = ["first.mp4", "second.mp4"].map((name) => ({
		name,
		type: "video",
		duration: 2,
		file: new File(["owned"], name),
	}));
	const editor = {
		project: {
			getActive: () => project,
			getActiveOrNull: () => ({ metadata: { id: currentId } }),
		},
		media: {
			getAssets: () => [],
			async addMediaAsset({ asset, signal }) {
				adds.push({ name: asset.name, aborted: signal.aborted });
				return signal.aborted ||
					currentId !== "project-a" ||
					failures.has(asset.name)
					? null
					: { ...asset, id: asset.name };
			},
		},
		playback: { getCurrentTime: () => 0 },
		scenes: {
			getActiveScene: () => ({ id: "scene-a" }),
			getActiveSceneOrNull: () => ({ id: currentSceneId }),
		},
		command: { execute: (command) => commands.push(command) },
	};
	const modules = {
		react: {
			useState: (initial) => [initial, (value) => stateChanges.push(value)],
			useRef: (current) => ({ current }),
			useEffect: (effect) => cleanups.push(effect()),
			useMemo: (callback) => callback(),
		},
		"react/jsx-runtime": { jsx() {}, jsxs() {} },
		"@/editor/use-editor": {
			useEditor: (selector) => (selector ? selector(editor) : editor),
		},
		"@/media/use-file-upload": {
			useFileUpload: (options) => {
				selectedFiles = options.onFilesSelected;
				return { fileInputProps: {}, dragProps: {} };
			},
		},
		"@/components/editor/panels/assets/assets-panel-store": {
			useAssetsPanelStore: () => ({
				mediaSortBy: "name",
				mediaSortOrder: "asc",
			}),
		},
		"@/media/processing": {
			processMediaAssets: async () => {
				await preparation;
				return assets;
			},
		},
		"@/media/upload-toast": {
			showMediaUploadToast: async ({ promise }) => {
				const result = await promise();
				results.push(result);
				return result;
			},
		},
		"@/utils/ui": { cn: () => "" },
		"@/timeline/creation": { DEFAULT_NEW_ELEMENT_DURATION: 240000 },
		"@/wasm": {
			mediaTimeFromSeconds: ({ seconds }) => Math.round(seconds * 120000),
		},
		"@/timeline/element-utils": { buildElementFromMedia: (element) => element },
		"@/commands/timeline": {
			InsertElementCommand: class {
				constructor(parameters) {
					Object.assign(this, parameters);
				}
			},
		},
		"@/utils/browser": { isTypableDOMElement: () => false },
		sonner: { toast: { error() {} } },
	};
	return {
		modules,
		cleanups,
		stateChanges,
		results,
		adds,
		commands,
		importFiles: () => selectedFiles(assets.map((asset) => asset.file)),
		switchProject: () => {
			currentId = "project-b";
		},
		switchScene: () => {
			currentSceneId = "scene-b";
		},
	};
}

test("media-view import success counts only committed assets, not a failed add", async () => {
	const runtime = harness({ failures: new Set(["second.mp4"]) });
	const { MediaView } = await loadSource(
		"../../web/src/components/editor/panels/assets/views/assets.tsx",
		runtime.modules,
	);
	MediaView();
	await runtime.importFiles();
	assert.deepEqual(runtime.results, [
		{ uploadedCount: 1, assetNames: ["first.mp4"] },
	]);
});

test("unmount aborts a pending media-view import without post-unmount state changes", async () => {
	const gate = deferred();
	const runtime = harness({ preparation: gate.promise });
	const { MediaView } = await loadSource(
		"../../web/src/components/editor/panels/assets/views/assets.tsx",
		runtime.modules,
	);
	MediaView();
	const importing = runtime.importFiles();
	for (const cleanup of runtime.cleanups) cleanup?.();
	const stateCount = runtime.stateChanges.length;
	gate.resolve();
	await importing;
	assert.equal(runtime.stateChanges.length, stateCount);
	assert.ok(runtime.adds.every((asset) => asset.aborted));
	assert.equal(runtime.results[0].uploadedCount, 0);
});

test("pending paste cannot insert into a different project, scene, or unmounted editor", async () => {
	for (const change of ["project", "scene", "unmount"]) {
		const gate = deferred();
		const runtime = harness({ preparation: gate.promise });
		let handlePaste;
		const previousWindow = globalThis.window;
		const previousDocument = globalThis.document;
		globalThis.window = {
			addEventListener: (_name, listener) => {
				handlePaste = listener;
			},
			removeEventListener() {},
		};
		globalThis.document = { activeElement: null };
		try {
			const { usePasteMedia } = await loadSource(
				"../../web/src/media/use-paste-media.ts",
				runtime.modules,
			);
			usePasteMedia();
			const pasting = handlePaste({
				preventDefault() {},
				clipboardData: {
					items: [
						{
							kind: "file",
							type: "video/mp4",
							getAsFile: () =>
								new File(["owned"], "clip.mp4", { type: "video/mp4" }),
						},
					],
				},
			});
			if (change === "project") runtime.switchProject();
			if (change === "scene") runtime.switchScene();
			if (change === "unmount")
				for (const cleanup of runtime.cleanups) cleanup?.();
			gate.resolve();
			await pasting;
			assert.equal(runtime.commands.length, 0, change);
			assert.equal(runtime.results[0].uploadedCount, 0, change);
		} finally {
			globalThis.window = previousWindow;
			globalThis.document = previousDocument;
		}
	}
});
