import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const projectManagerPath = fileURLToPath(
	new URL("../../web/src/core/managers/project-manager.ts", import.meta.url),
);
const saveManagerPath = fileURLToPath(
	new URL("../../web/src/core/managers/save-manager.ts", import.meta.url),
);
console.log(
	JSON.stringify({
		auditedSources: await Promise.all(
			[projectManagerPath, saveManagerPath].map(async (path) => ({
				path,
				sha256: createHash("sha256")
					.update(await readFile(path))
					.digest("hex"),
			})),
		),
	}),
);
const modules = {
	"@/services/storage/service":
		"export const storageService = new Proxy({}, { get: (_, key) => (...args) => globalThis.__switchAudit.storage[key](...args) });",
	"@/utils/id": "export const generateUUID = () => crypto.randomUUID();",
	"@/commands/project":
		"export class UpdateProjectSettingsCommand { execute() {} }",
	"@/background/color": "export const DEFAULT_BACKGROUND_COLOR = '#000000';",
	"@/canvas/sizes":
		"export const DEFAULT_CANVAS_SIZE = { width: 1080, height: 1920 };",
	"@/fps/defaults":
		"export const DEFAULT_FPS = { numerator: 30, denominator: 1 };",
	"@/timeline/scenes":
		"export const buildDefaultScene = () => globalThis.__switchAudit.scenes[0]; export const getProjectDurationFromScenes = () => 0;",
	"@/services/renderer/scene-builder": "export const buildScene = () => ({});",
	"@/services/renderer/canvas-renderer": "export class CanvasRenderer {}",
	"@/services/storage/migrations":
		"export const CURRENT_PROJECT_VERSION = 31; export const migrations = []; export const runStorageMigrations = async () => { if (globalThis.__switchAudit.migrationError) throw globalThis.__switchAudit.migrationError; };",
	"@/fonts/google-fonts": "export const loadFonts = async () => {};",
	"@/timeline/defaults":
		"export const DEFAULTS = { timeline: { viewState: {} } };",
	"@/timeline/element-utils": "export const getElementFontFamilies = () => [];",
	"@/fps/utils":
		"export const getRaisedProjectFpsForImportedMedia = () => null;",
	sonner: "export const toast = { error() {}, success() {} };",
};
const built = await build({
	stdin: {
		contents: `export { ProjectManager } from ${JSON.stringify(projectManagerPath)}; export { SaveManager } from ${JSON.stringify(saveManagerPath)};`,
		resolveDir: fileURLToPath(new URL("..", import.meta.url)),
	},
	bundle: true,
	format: "esm",
	platform: "browser",
	write: false,
	plugins: [
		{
			name: "isolated-manager-storage",
			setup(builder) {
				builder.onResolve({ filter: /^(?:@\/|sonner$)/ }, ({ path }) => {
					if (!(path in modules))
						throw new Error(`Add an explicit audit mock for ${path}`);
					return { path, namespace: "switch-audit" };
				});
				builder.onLoad(
					{ filter: /.*/, namespace: "switch-audit" },
					({ path }) => ({ contents: modules[path] }),
				);
			},
		},
	],
});
const { ProjectManager, SaveManager } = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);

function fixtureProject(id) {
	const date = new Date("2026-01-01T00:00:00Z");
	return {
		metadata: {
			id,
			name: id,
			thumbnail: "data:image/png;base64,a",
			duration: 0,
			createdAt: date,
			updatedAt: date,
		},
		scenes: [
			{
				id: `${id}-scene`,
				name: "Main scene",
				isMain: true,
				tracks: {
					main: { id: `${id}-track`, type: "video", elements: [] },
					overlay: [],
					audio: [],
				},
				createdAt: date,
				updatedAt: date,
			},
		],
		currentSceneId: `${id}-scene`,
		settings: {
			canvasSize: { width: 1080, height: 1920 },
			fps: { numerator: 30, denominator: 1 },
		},
		version: 31,
	};
}

function setup() {
	const projects = new Map(
		["original", "other"].map((id) => [id, fixtureProject(id)]),
	);
	const listeners = new Set();
	const state = {
		projects,
		media: new Map(["original", "other"].map((id) => [id, [id]])),
		deletions: [],
		beforeDeleteMedia: null,
		beforeDeleteProject: null,
		scenes: [],
		migrationError: null,
		beforeSave: null,
		beforeMediaFlush: null,
		beforeLoad: null,
		loads: [],
		clearedHistory: 0,
		storage: {
			async flushProjectMedia({ projectId }) {
				await state.beforeMediaFlush?.(projectId);
			},
			async deleteProjectMedia({ projectId }) {
				await state.beforeDeleteMedia?.(projectId);
				state.deletions.push(`media:${projectId}`);
				state.media.delete(projectId);
			},
			async deleteProject({ id }) {
				await state.beforeDeleteProject?.(id);
				state.deletions.push(`project:${id}`);
				projects.delete(id);
			},
			async loadProject({ id }) {
				state.loads.push(id);
				await state.beforeLoad?.(id);
				return projects.has(id)
					? { project: structuredClone(projects.get(id)) }
					: null;
			},
			async saveProject({ project }) {
				const snapshot = structuredClone(project);
				await state.beforeSave?.(snapshot);
				projects.set(snapshot.metadata.id, snapshot);
			},
			async loadAllProjectsMetadata() {
				return [...projects.values()].map((project) => project.metadata);
			},
		},
	};
	globalThis.__switchAudit = state;
	const editor = {
		scenes: {
			getScenes: () => state.scenes,
			initializeScenes: ({ scenes }) => {
				state.scenes = scenes;
				for (const listener of listeners) listener();
			},
			clearScenes: () => {
				state.scenes = [];
				for (const listener of listeners) listener();
			},
			subscribe: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		},
		media: { clearAllAssets() {}, async loadProjectMedia() {} },
		timeline: { subscribe: () => () => {} },
		playback: { pause() {} },
		command: {
			clear() {
				state.clearedHistory += 1;
			},
		},
		selection: { clearSelection() {} },
	};
	editor.save = new SaveManager({ editor, debounceMs: 60_000 });
	editor.project = new ProjectManager(editor);
	return { editor, state };
}

test("switching projects flushes the previous project's pending edit before replacing its scene", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		editor.save.start();
		state.scenes[0].tracks.main.elements.push({
			id: "latest-edit",
			type: "text",
			content: "Keep my unsaved edit",
		});
		editor.save.markDirty();
		await editor.project.loadProject({ id: "other" });
		await editor.save.flush();
		assert.equal(
			state.projects.get("original").scenes[0].tracks.main.elements[0]?.id,
			"latest-edit",
		);
	} finally {
		editor.save.stop();
	}
});

test("deleting one inactive project preserves the active project and its media", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		const original = structuredClone(state.projects.get("original"));
		await editor.project.deleteProjects({ ids: ["other", "other"] });
		assert.deepEqual(state.deletions, ["media:other", "project:other"]);
		assert.deepEqual(state.projects.get("original"), original);
		assert.deepEqual(state.media.get("original"), ["original"]);
		assert.equal(editor.project.getActive().metadata.id, "original");
		assert.deepEqual(
			editor.project.getSavedProjects().map(({ id }) => id),
			["original"],
		);
	} finally {
		editor.save.stop();
	}
});

test("active deletion waits for an in-flight autosave and cannot resurrect its record", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		editor.save.start();
		let finishSave;
		let saveStarted;
		const started = new Promise((resolve) => {
			saveStarted = resolve;
		});
		state.beforeSave = () => {
			saveStarted();
			return new Promise((resolve) => {
				finishSave = resolve;
			});
		};
		const saving = editor.save.flush();
		await started;
		const deleting = editor.project.deleteProjects({ ids: ["original"] });
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(state.deletions, []);
		state.beforeSave = null;
		finishSave();
		await Promise.all([saving, deleting]);
		assert.equal(editor.project.getActiveOrNull(), null);
		assert.equal(editor.save.getIsDirty(), false);
		assert.equal(state.projects.has("original"), false);
		assert.equal(state.media.has("original"), false);
		assert.equal(state.projects.has("other"), true);
		assert.deepEqual(state.scenes, []);
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(state.projects.has("original"), false);
	} finally {
		editor.save.stop();
	}
});

test("delete failures reject, retain the project record and resume save notifications", async (context) => {
	context.mock.method(console, "error", () => {});
	for (const stage of ["beforeDeleteMedia", "beforeDeleteProject"]) {
		const { editor, state } = setup();
		try {
			await editor.project.loadAllProjects();
			await editor.project.loadProject({ id: "original" });
			state[stage] = async () => {
				throw new Error(`Audit delete failure: ${stage}`);
			};
			await assert.rejects(
				editor.project.deleteProjects({ ids: ["original"] }),
				/Audit delete failure/,
			);
			assert.equal(state.projects.has("original"), true);
			assert.equal(editor.project.getActive().metadata.id, "original");
			assert.equal(
				editor.project.getSavedProjects().some(({ id }) => id === "original"),
				true,
			);
			editor.save.markDirty();
			assert.equal(editor.save.getIsDirty(), true);
		} finally {
			editor.save.stop();
		}
	}
});

test("deletion drains an export before removing any browser media", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishExport;
		let canceled;
		editor.renderer = {
			exportProject: ({ onCancel }) => {
				canceled = onCancel;
				return new Promise((resolve) => {
					finishExport = resolve;
				});
			},
		};
		const exporting = editor.project.export({ options: {} });
		const deleting = editor.project.deleteProjects({ ids: ["original"] });
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(canceled(), true);
		assert.deepEqual(state.deletions, []);
		finishExport({ success: false, cancelled: true });
		await Promise.all([exporting, deleting]);
		assert.equal(state.projects.has("original"), false);
	} finally {
		editor.save.stop();
	}
});

test("a project load queued behind deletion cannot reload the deleted project", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishDelete;
		let deletionStarted;
		const started = new Promise((resolve) => {
			deletionStarted = resolve;
		});
		state.beforeDeleteMedia = () => {
			deletionStarted();
			return new Promise((resolve) => {
				finishDelete = resolve;
			});
		};
		const deleting = editor.project.deleteProjects({ ids: ["other"] });
		await started;
		const loading = editor.project.loadProject({ id: "other" });
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(state.loads, ["original"]);
		finishDelete();
		await deleting;
		await assert.rejects(loading, /not found/);
		assert.equal(editor.project.getActive().metadata.id, "original");
	} finally {
		editor.save.stop();
	}
});

test("a failed migration cannot leave the save manager permanently paused", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		editor.project.setActiveProject({ project: fixtureProject("original") });
		state.migrationError = new Error(
			"Audit: migration could not acquire project storage",
		);
		await assert.rejects(
			editor.project.loadProject({ id: "other" }),
			/migration could not acquire/,
		);
		editor.save.markDirty();
		assert.equal(editor.save.getIsDirty(), true);
	} finally {
		editor.save.stop();
	}
});

test("missing projects preserve the currently open edit and its scenes", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		const previousScenes = state.scenes;
		await assert.rejects(
			editor.project.loadProject({ id: "missing" }),
			/not found/,
		);
		assert.equal(editor.project.getActive().metadata.id, "original");
		assert.equal(state.scenes, previousScenes);
	} finally {
		editor.save.stop();
	}
});

test("failed migrations can be retried without restarting the application", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		state.migrationError = new Error("Temporary storage failure");
		await assert.rejects(
			editor.project.loadProject({ id: "original" }),
			/Temporary storage failure/,
		);
		state.migrationError = null;
		await editor.project.loadProject({ id: "other" });
		assert.equal(editor.project.getActive().metadata.id, "other");
	} finally {
		editor.save.stop();
	}
});

test("failed persistence leaves dirty edits retryable and blocks a project switch", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		editor.save.markDirty();
		state.beforeSave = async () => {
			throw new Error("QuotaExceededError: audit failure");
		};
		await assert.rejects(
			editor.project.loadProject({ id: "other" }),
			/QuotaExceededError/,
		);
		assert.equal(editor.project.getActive().metadata.id, "original");
		assert.equal(editor.save.getIsDirty(), true);
		state.beforeSave = null;
		await editor.project.loadProject({ id: "other" });
		assert.equal(editor.project.getActive().metadata.id, "other");
		assert.equal(state.clearedHistory, 2);
	} finally {
		editor.save.stop();
	}
});

test("an in-flight save cannot overwrite newer project settings", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishWrite;
		let startedWrite;
		let writes = 0;
		const started = new Promise((resolve) => {
			startedWrite = resolve;
		});
		state.beforeSave = () => {
			writes += 1;
			if (writes === 1) {
				startedWrite();
				return new Promise((resolve) => {
					finishWrite = resolve;
				});
			}
		};
		const first = editor.save.flush();
		await started;
		const current = editor.project.getActive();
		editor.project.setActiveProject({
			project: {
				...current,
				settings: {
					...current.settings,
					canvasSize: { width: 720, height: 1280 },
				},
			},
		});
		editor.save.markDirty();
		finishWrite();
		await first;
		assert.equal(editor.project.getActive().settings.canvasSize.width, 720);
		state.beforeSave = null;
		await editor.save.flush();
		assert.equal(state.projects.get("original").settings.canvasSize.width, 720);
		assert.equal(editor.save.getIsDirty(), false);
	} finally {
		editor.save.stop();
	}
});

test("concurrent flush waits for the pending write and commits subsequent edits", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishWrite;
		let startedWrite;
		let writes = 0;
		const started = new Promise((resolve) => {
			startedWrite = resolve;
		});
		state.beforeSave = async () => {
			writes += 1;
			if (writes === 1) {
				startedWrite();
				await new Promise((resolve) => {
					finishWrite = resolve;
				});
			}
		};
		const first = editor.save.flush();
		await started;
		state.scenes[0] = { ...state.scenes[0], name: "Newest scene edit" };
		editor.save.markDirty();
		const second = editor.save.flush();
		finishWrite();
		await Promise.all([first, second]);
		assert.equal(
			state.projects.get("original").scenes[0].name,
			"Newest scene edit",
		);
		assert.equal(writes, 2);
		assert.equal(editor.save.getIsDirty(), false);
	} finally {
		editor.save.stop();
	}
});

test("overlapping project loads finish in request order without scene cross-contamination", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishLoad;
		let loadStarted;
		const started = new Promise((resolve) => {
			loadStarted = resolve;
		});
		state.beforeLoad = async (id) => {
			if (id === "other") {
				loadStarted();
				await new Promise((resolve) => {
					finishLoad = resolve;
				});
			}
		};
		const first = editor.project.loadProject({ id: "other" });
		await started;
		const second = editor.project.loadProject({ id: "original" });
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(state.loads, ["original", "other"]);
		finishLoad();
		await Promise.all([first, second]);
		assert.deepEqual(state.loads, ["original", "other", "original"]);
		assert.equal(editor.project.getActive().metadata.id, "original");
		assert.equal(state.scenes[0].id, "original-scene");
	} finally {
		editor.save.stop();
	}
});

test("switching projects waits for a running export to acknowledge cancellation", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishExport;
		let cancellationRequested;
		editor.renderer = {
			exportProject: ({ onCancel }) => {
				cancellationRequested = onCancel;
				return new Promise((resolve) => {
					finishExport = resolve;
				});
			},
		};
		const exporting = editor.project.export({ options: {} });
		const duplicate = await editor.project.export({ options: {} });
		assert.match(duplicate.error, /already running/);
		const loading = editor.project.loadProject({ id: "other" });
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(cancellationRequested(), true);
		assert.equal(editor.project.getActive().metadata.id, "original");
		finishExport({ success: false, cancelled: true });
		await Promise.all([exporting, loading]);
		assert.equal(editor.project.getActive().metadata.id, "other");
		assert.deepEqual(editor.project.getExportState(), {
			isExporting: false,
			progress: 0,
			result: null,
		});
	} finally {
		editor.save.stop();
	}
});

test("a new-project write failure cannot replace the user's open edit", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		state.beforeSave = async () => {
			throw new Error("Storage unavailable");
		};
		await assert.rejects(
			editor.project.createNewProject({ name: "New edit" }),
			/Storage unavailable/,
		);
		assert.equal(editor.project.getActive().metadata.id, "original");
		assert.equal(state.scenes[0].id, "original-scene");
		editor.save.markDirty();
		assert.equal(editor.save.getIsDirty(), true);
	} finally {
		editor.save.stop();
	}
});

test("every concurrent flush waits for the newest pending write", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishFirst;
		let finishSecond;
		let startFirst;
		let startSecond;
		const firstStarted = new Promise((resolve) => {
			startFirst = resolve;
		});
		const secondStarted = new Promise((resolve) => {
			startSecond = resolve;
		});
		let writes = 0;
		state.beforeSave = () => {
			writes += 1;
			if (writes === 1) {
				startFirst();
				return new Promise((resolve) => {
					finishFirst = resolve;
				});
			}
			if (writes === 2) {
				startSecond();
				return new Promise((resolve) => {
					finishSecond = resolve;
				});
			}
		};
		const first = editor.save.flush();
		await firstStarted;
		state.scenes[0] = {
			...state.scenes[0],
			name: "Latest edit must be durable",
		};
		editor.save.markDirty();
		const second = editor.save.flush();
		let thirdResolved = false;
		const third = editor.save.flush().then(() => {
			thirdResolved = true;
		});
		finishFirst();
		await secondStarted;
		await new Promise((resolve) => setImmediate(resolve));
		const returnedBeforeLatestWrite = thirdResolved;
		finishSecond();
		await Promise.all([first, second, third]);
		assert.equal(
			returnedBeforeLatestWrite,
			false,
			"A flush resolved while the latest pending save was still writing.",
		);
		assert.equal(
			state.projects.get("original").scenes[0].name,
			"Latest edit must be durable",
		);
	} finally {
		editor.save.stop();
	}
});

test("an in-flight rename cannot replace newer project settings", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		let finishRename;
		let renameStarted;
		const started = new Promise((resolve) => {
			renameStarted = resolve;
		});
		state.beforeSave = () => {
			renameStarted();
			return new Promise((resolve) => {
				finishRename = resolve;
			});
		};
		const rename = editor.project.renameProject({
			id: "original",
			name: "Renamed",
		});
		await started;
		const current = editor.project.getActive();
		editor.project.setActiveProject({
			project: {
				...current,
				settings: {
					...current.settings,
					canvasSize: { width: 720, height: 1280 },
				},
			},
		});
		editor.save.markDirty();
		finishRename();
		await rename;
		assert.equal(editor.project.getActive().metadata.name, "Renamed");
		assert.equal(editor.project.getActive().settings.canvasSize.width, 720);
	} finally {
		editor.save.stop();
	}
});

test("rename persistence failures reject instead of reporting a successful save", async (context) => {
	context.mock.method(console, "error", () => {});
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		state.beforeSave = async () => {
			throw new Error("Rename storage failure");
		};
		await assert.rejects(
			editor.project.renameProject({ id: "original", name: "Renamed" }),
			/Rename storage failure/,
		);
		assert.equal(editor.project.getActive().metadata.name, "original");
	} finally {
		editor.save.stop();
	}
});

test("switching a clean project still drains pending media before changing project identity", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		assert.equal(editor.save.getIsDirty(), false);
		let finishMedia;
		const media = new Promise((resolve) => {
			finishMedia = resolve;
		});
		state.beforeMediaFlush = async (projectId) => {
			assert.equal(projectId, "original");
			await media;
		};
		const loading = editor.project.loadProject({ id: "other" });
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(editor.project.getActive().metadata.id, "original");
		finishMedia();
		await loading;
		assert.equal(editor.project.getActive().metadata.id, "other");
	} finally {
		editor.save.stop();
	}
});

test("a media durability failure blocks a clean project switch and a successful retry can proceed", async () => {
	const { editor, state } = setup();
	try {
		await editor.project.loadAllProjects();
		await editor.project.loadProject({ id: "original" });
		state.beforeMediaFlush = async () => {
			throw new Error("Source restore did not persist");
		};
		await assert.rejects(
			editor.project.loadProject({ id: "other" }),
			/Source restore did not persist/,
		);
		assert.equal(editor.project.getActive().metadata.id, "original");
		state.beforeMediaFlush = null;
		await editor.project.loadProject({ id: "other" });
		assert.equal(editor.project.getActive().metadata.id, "other");
	} finally {
		editor.save.stop();
	}
});
