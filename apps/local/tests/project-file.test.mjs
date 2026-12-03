import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Zip, ZipPassThrough, strToU8, zipSync, unzipSync } from "fflate";
import ts from "typescript";

export { openProjectFile, setupStorage, manifest, archiveWithMedia };

async function actualFontScanner() {
	const source = await readFile(
		new URL("../../web/src/timeline/element-utils.ts", import.meta.url),
		"utf8",
	);
	const parsed = ts.createSourceFile(
		"element-utils.ts",
		source,
		ts.ScriptTarget.Latest,
		true,
	);
	const declaration = parsed.statements.find(
		(statement) =>
			ts.isFunctionDeclaration(statement) &&
			statement.name?.text === "getElementFontFamilies",
	);
	assert.ok(declaration);
	const javascript = ts.transpileModule(declaration.getText(parsed), {
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
		},
	}).outputText;
	return (
		await import(
			`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
		)
	).getElementFontFamilies;
}

function archiveWithElement(fields = {}) {
	const { archive, bytes } = archiveWithMedia();
	archive.project.scenes[0].tracks.main.elements.push({
		id: "video-element",
		name: "Owned clip",
		type: "video",
		mediaId: "clip1",
		duration: 1_000_000,
		startTime: 0,
		trimStart: 0,
		trimEnd: 0,
		params: {},
		...fields,
	});
	return { archive, bytes };
}

function textMask() {
	return {
		id: "mask1",
		type: "text",
		params: {
			feather: 0,
			inverted: false,
			strokeColor: "#ffffff",
			strokeWidth: 0,
			strokeAlign: "center",
			content: "Owned mask",
			fontSize: 15,
			fontFamily: "Arial",
			fontWeight: "normal",
			fontStyle: "normal",
			textDecoration: "none",
			letterSpacing: 0,
			lineHeight: 1.2,
			centerX: 0,
			centerY: 0,
			rotation: 0,
			scale: 1,
		},
	};
}

const sourcePath = fileURLToPath(
	new URL("../src/project-file.ts", import.meta.url),
);
const sourceBytes = await readFile(sourcePath);
console.log(
	JSON.stringify({
		auditedSource: sourcePath,
		sha256: createHash("sha256").update(sourceBytes).digest("hex"),
	}),
);
const built = await build({
	entryPoints: [sourcePath],
	bundle: true,
	platform: "browser",
	format: "esm",
	target: "es2022",
	write: false,
	plugins: [
		{
			name: "isolated-project-storage",
			setup(builder) {
				builder.onResolve({ filter: /^@\/core$/ }, () => ({
					path: "core",
					namespace: "project-audit",
				}));
				builder.onResolve(
					{ filter: /^@\/services\/storage\/service$/ },
					() => ({ path: "storage", namespace: "project-audit" }),
				);
				builder.onLoad(
					{ filter: /.*/, namespace: "project-audit" },
					({ path }) => ({
						contents:
							path === "core"
								? "export const EditorCore = { getInstance: () => globalThis.__projectAudit.editor };"
								: "export const storageService = new Proxy({}, { get: (_, key) => (...args) => globalThis.__projectAudit.storage[key](...args) });",
					}),
				);
			},
		},
	],
});
const { openProjectFile, saveProjectFile } = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);

function setupStorage({
	canStore = true,
	failWrite = false,
	failCommit = false,
	failCleanup = false,
	failMediaRollback = false,
	failProjectRollback = false,
} = {}) {
	const state = {
		temporaryBytesWritten: 0,
		maximumEntryBytes: 0,
		projects: [],
		media: [],
		directories: new Map(),
		removed: [],
		aborts: 0,
		quotaRequests: [],
		rollback: [],
	};
	function directory(name) {
		const files = new Map();
		return {
			files,
			async getFileHandle(filename) {
				if (!files.has(filename)) {
					const handle = {
						bytes: new Uint8Array(),
						async createWritable() {
							const chunks = [];
							let bytesWritten = 0;
							return {
								async write(bytes) {
									if (failWrite)
										throw new Error("Simulated temporary storage failure");
									const data = new Uint8Array(bytes);
									chunks.push(data.slice());
									bytesWritten += data.length;
									state.temporaryBytesWritten += data.length;
									state.maximumEntryBytes = Math.max(
										state.maximumEntryBytes,
										bytesWritten,
									);
								},
								async close() {
									handle.bytes = Buffer.concat(chunks);
								},
								async abort() {
									state.aborts += 1;
								},
							};
						},
						async getFile() {
							return new File([handle.bytes], filename);
						},
					};
					files.set(filename, handle);
				}
				return files.get(filename);
			},
		};
	}
	const root = {
		async getDirectoryHandle(name) {
			if (!state.directories.has(name))
				state.directories.set(name, directory(name));
			return state.directories.get(name);
		},
		async removeEntry(name) {
			state.removed.push(name);
			if (failCleanup) throw new Error("Simulated temporary cleanup failure");
			state.directories.delete(name);
		},
	};
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		value: { storage: { getDirectory: async () => root } },
	});
	globalThis.__projectAudit = {
		storage: {
			async canStoreFile({ size }) {
				state.quotaRequests.push(size);
				return { canStore };
			},
			async saveMediaAsset({ projectId, mediaAsset }) {
				state.media.push({
					projectId,
					mediaAsset,
					bytes: new Uint8Array(await mediaAsset.file.arrayBuffer()),
				});
			},
			async saveProject({ project }) {
				if (failCommit) throw new Error("Simulated project storage failure");
				state.projects.push(structuredClone(project));
			},
			async deleteProjectMedia({ projectId }) {
				state.rollback.push(["media", projectId]);
				if (failMediaRollback)
					throw new Error("Simulated media rollback failure");
			},
			async deleteProject({ id }) {
				state.rollback.push(["project", id]);
				if (failProjectRollback)
					throw new Error("Simulated project rollback failure");
			},
		},
	};
	return state;
}

function manifest() {
	return {
		format: "magic-cut",
		version: 1,
		project: {
			metadata: {
				id: "original-project",
				name: "Owned edit",
				duration: 0,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
			scenes: [
				{
					id: "main-scene",
					name: "Main scene",
					isMain: true,
					tracks: {
						main: {
							id: "main-track",
							name: "Main",
							type: "video",
							elements: [],
						},
						overlay: [],
						audio: [],
					},
					bookmarks: [],
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			currentSceneId: "main-scene",
			settings: {
				fps: { numerator: 30, denominator: 1 },
				canvasSize: { width: 1080, height: 1920 },
				background: { type: "color", color: "#000000" },
			},
			version: 31,
		},
		media: [],
	};
}

function archiveWithMedia() {
	const archive = manifest();
	const bytes = strToU8("owned-footage-payload");
	archive.media.push({
		id: "clip1",
		name: "Owned clip",
		type: "video",
		filename: "clip.mp4",
		mime: "video/mp4",
		size: bytes.length,
		width: 1080,
		height: 1920,
		duration: 1,
	});
	return { archive, bytes };
}

function orderedZip(entries) {
	const chunks = [];
	const zip = new Zip((error, bytes) => {
		if (error) throw error;
		chunks.push(bytes);
	});
	for (const [name, bytes] of entries) {
		const entry = new ZipPassThrough(name);
		zip.add(entry);
		entry.push(bytes, true);
	}
	zip.end();
	return Buffer.concat(chunks);
}

test("malformed masks fail the actual font scan and must be rejected before project/media commit", async () => {
	const scan = await actualFontScanner();
	for (const masks of [{}, [null], [{ type: "text", params: null }]]) {
		const state = setupStorage();
		const { archive, bytes } = archiveWithElement({ masks });
		assert.throws(
			() => scan({ tracks: archive.project.scenes[0].tracks }),
			TypeError,
		);
		const metadata = strToU8(JSON.stringify(archive));
		await assert.rejects(
			openProjectFile(
				new File(
					[zipSync({ "project.json": metadata, "media/clip1": bytes })],
					"invalid-mask.magiccut",
				),
			),
		);
		assert.equal(state.projects.length, 0);
		assert.equal(state.media.length, 0);
		assert.equal(state.temporaryBytesWritten, metadata.length);
		assert.equal(state.directories.size, 0);
	}
});

test("malformed effects and mask parameters reject before persistence", async () => {
	const invalid = [
		{ effects: {} },
		{ effects: [null] },
		{ effects: [{ id: "effect1", type: "blur", enabled: true, params: null }] },
		{ effects: [{ id: "effect1", type: "blur", enabled: "yes", params: {} }] },
		{
			effects: [
				{ id: "effect1", type: "blur", enabled: true, params: { radius: [] } },
			],
		},
		{
			masks: [
				{ ...textMask(), params: { ...textMask().params, content: null } },
			],
		},
		{
			masks: [
				{ ...textMask(), params: { ...textMask().params, fontFamily: {} } },
			],
		},
		{
			masks: [
				{
					id: "mask1",
					type: "freeform",
					params: { ...textMask().params, path: [null], closed: false },
				},
			],
		},
	];
	for (const fields of invalid) {
		const state = setupStorage();
		const { archive, bytes } = archiveWithElement(fields);
		await assert.rejects(
			openProjectFile(
				new File(
					[
						zipSync({
							"project.json": strToU8(JSON.stringify(archive)),
							"media/clip1": bytes,
						}),
					],
					"invalid-params.magiccut",
				),
			),
		);
		assert.equal(state.projects.length, 0);
		assert.equal(state.media.length, 0);
	}
});

test("valid text/freeform masks and effects preserve data and optional null collections remain compatible", async () => {
	const scan = await actualFontScanner();
	for (const fields of [
		{},
		{ masks: null, effects: null },
		{
			masks: [textMask()],
			effects: [
				{ id: "effect1", type: "blur", enabled: true, params: { radius: 5 } },
			],
		},
		{
			masks: [
				{
					id: "path-mask",
					type: "freeform",
					params: {
						feather: 0,
						inverted: false,
						strokeColor: "#fff",
						strokeWidth: 0,
						strokeAlign: "center",
						path: [
							{ id: "point1", x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 0 },
						],
						closed: false,
						centerX: 0,
						centerY: 0,
						rotation: 0,
						scale: 1,
					},
				},
			],
		},
	]) {
		const state = setupStorage();
		const { archive, bytes } = archiveWithElement(fields);
		await openProjectFile(
			new File(
				[
					zipSync({
						"project.json": strToU8(JSON.stringify(archive)),
						"media/clip1": bytes,
					}),
				],
				"valid-params.magiccut",
			),
		);
		assert.equal(state.projects.length, 1);
		assert.deepEqual(
			state.projects[0].scenes[0].tracks.main.elements[0],
			archive.project.scenes[0].tracks.main.elements[0],
		);
		assert.doesNotThrow(() =>
			scan({ tracks: state.projects[0].scenes[0].tracks }),
		);
	}
});

test("an ordinary owned archive imports to a new project and removes temporary files", async () => {
	const state = setupStorage();
	const { archive, bytes } = archiveWithMedia();
	const file = new File(
		[
			zipSync(
				{
					"project.json": strToU8(JSON.stringify(archive)),
					"media/clip1": bytes,
				},
				{ level: 0 },
			),
		],
		"owned.magiccut",
	);
	const { projectId, cleanupWarning } = await openProjectFile(file);
	assert.notEqual(projectId, "original-project");
	assert.equal(projectId, state.projects[0].metadata.id);
	assert.equal(cleanupWarning, undefined);
	assert.equal(state.projects.length, 1);
	assert.deepEqual(state.media[0].bytes, bytes);
	assert.equal(state.directories.size, 0);
});

test("archive paths cannot escape the temporary media directory", async () => {
	const state = setupStorage();
	const file = new File(
		[
			zipSync({
				"project.json": strToU8(JSON.stringify(manifest())),
				"media/../../outside": strToU8("not written outside"),
			}),
		],
		"path.magiccut",
	);
	await assert.rejects(
		openProjectFile(file),
		/invalid Magic Cut project entry/,
	);
	assert.equal(state.projects.length, 0);
});

test("same-size payload corruption is rejected before committing an imported project", async () => {
	const state = setupStorage();
	const { archive, bytes } = archiveWithMedia();
	const zip = Buffer.from(
		zipSync(
			{
				"project.json": strToU8(JSON.stringify(archive)),
				"media/clip1": bytes,
			},
			{ level: 0 },
		),
	);
	const offset = zip.indexOf(Buffer.from(bytes));
	assert.ok(offset >= 0);
	zip[offset] ^= 1;
	await assert.rejects(openProjectFile(new File([zip], "corrupted.magiccut")));
	assert.equal(state.projects.length, 0);
});

test("duplicate ZIP entry names cannot replace an earlier media payload", async () => {
	const state = setupStorage();
	const { archive, bytes } = archiveWithMedia();
	const replacement = bytes.slice();
	replacement[0] ^= 1;
	const zip = orderedZip([
		["project.json", strToU8(JSON.stringify(archive))],
		["media/clip1", bytes],
		["media/clip1", replacement],
	]);
	await assert.rejects(openProjectFile(new File([zip], "duplicate.magiccut")));
	assert.equal(state.projects.length, 0);
});

test("the metadata limit stops decompression before oversized data is written", async () => {
	const state = setupStorage();
	const oversized = new Uint8Array(8 * 1024 * 1024 + 1).fill(32);
	const zipped = zipSync({ "project.json": oversized }, { level: 9 });
	assert.ok(zipped.length < 20_000);
	await assert.rejects(
		openProjectFile(new File([zipped], "oversized.magiccut")),
		/metadata is too large/,
	);
	assert.ok(
		state.maximumEntryBytes <= 8 * 1024 * 1024,
		`Wrote ${state.maximumEntryBytes} decompressed metadata bytes before checking the limit.`,
	);
});

test("invalid canvas dimensions and frame-rate denominators are rejected before commit", async () => {
	const state = setupStorage();
	const archive = manifest();
	archive.project.settings.canvasSize.width = -1;
	archive.project.settings.fps.denominator = 0;
	const file = new File(
		[zipSync({ "project.json": strToU8(JSON.stringify(archive)) })],
		"invalid-settings.magiccut",
	);
	await assert.rejects(openProjectFile(file));
	assert.equal(state.projects.length, 0);
});

test("deflated local media remains compatible with stored backups", async () => {
	const state = setupStorage();
	const { archive, bytes } = archiveWithMedia();
	const file = new File(
		[
			zipSync(
				{
					"project.json": strToU8(JSON.stringify(archive)),
					"media/clip1": bytes,
				},
				{ level: 9 },
			),
		],
		"compressed.magiccut",
	);
	await openProjectFile(file);
	assert.deepEqual(state.media[0].bytes, bytes);
	assert.equal(state.directories.size, 0);
});

test("streamed app-writer entries with data descriptors remain compatible", async () => {
	const state = setupStorage();
	const { archive, bytes } = archiveWithMedia();
	const file = new File(
		[
			orderedZip([
				["project.json", strToU8(JSON.stringify(archive))],
				["media/clip1", bytes],
			]),
		],
		"streamed.magiccut",
	);
	await openProjectFile(file);
	assert.deepEqual(state.media[0].bytes, bytes);
});

test("insufficient quota is checked for temporary and committed copies before extraction", async () => {
	const state = setupStorage({ canStore: false });
	const { archive, bytes } = archiveWithMedia();
	const metadata = strToU8(JSON.stringify(archive));
	const file = new File(
		[zipSync({ "project.json": metadata, "media/clip1": bytes })],
		"quota.magiccut",
	);
	await assert.rejects(openProjectFile(file), /Not enough browser storage/);
	assert.deepEqual(state.quotaRequests, [2 * (metadata.length + bytes.length)]);
	assert.equal(state.temporaryBytesWritten, 0);
	assert.equal(state.directories.size, 0);
});

test("temporary write failures abort the open stream and remove temporary files", async () => {
	const state = setupStorage({ failWrite: true });
	const file = new File(
		[zipSync({ "project.json": strToU8(JSON.stringify(manifest())) })],
		"write-failure.magiccut",
	);
	await assert.rejects(
		openProjectFile(file),
		/Simulated temporary storage failure/,
	);
	assert.equal(state.aborts, 1);
	assert.equal(state.directories.size, 0);
	assert.equal(state.projects.length, 0);
});

test("a final project commit failure rolls back imported project and media", async () => {
	const state = setupStorage({ failCommit: true });
	const { archive, bytes } = archiveWithMedia();
	const file = new File(
		[
			zipSync({
				"project.json": strToU8(JSON.stringify(archive)),
				"media/clip1": bytes,
			}),
		],
		"commit-failure.magiccut",
	);
	await assert.rejects(
		openProjectFile(file),
		/Simulated project storage failure/,
	);
	assert.deepEqual(
		state.rollback.map(([kind]) => kind),
		["media", "project"],
	);
	assert.equal(state.rollback[0][1], state.rollback[1][1]);
	assert.equal(state.directories.size, 0);
});

function cleanupArchiveFile() {
	const { archive, bytes } = archiveWithMedia();
	return new File(
		[
			zipSync({
				"project.json": strToU8(JSON.stringify(archive)),
				"media/clip1": bytes,
			}),
		],
		"cleanup-owned.magiccut",
	);
}

test("a committed import remains successful with an explicit temporary cleanup warning", async () => {
	const state = setupStorage({ failCleanup: true });
	const result = await openProjectFile(cleanupArchiveFile());
	assert.equal(result.projectId, state.projects[0].metadata.id);
	assert.match(result.cleanupWarning, /project was opened/i);
	assert.match(
		result.cleanupWarning,
		/temporary import files could not be removed/i,
	);
	assert.match(result.cleanupWarning, /browser storage may remain/i);
	assert.equal(state.projects.length, 1);
	assert.equal(state.media.length, 1);
	assert.equal(state.directories.size, 1);
	assert.deepEqual(state.rollback, []);
});

test("a failed project commit preserves its real cause when temporary cleanup also fails", async () => {
	const state = setupStorage({ failCommit: true, failCleanup: true });
	await assert.rejects(openProjectFile(cleanupArchiveFile()), (error) => {
		assert.ok(error instanceof AggregateError);
		assert.match(error.message, /^Simulated project storage failure/);
		assert.match(
			error.message,
			/temporary import files also could not be removed/i,
		);
		assert.equal(error.cause.message, "Simulated project storage failure");
		assert.equal(error.errors[0], error.cause);
		assert.equal(
			error.errors[1].message,
			"Simulated temporary cleanup failure",
		);
		return true;
	});
	assert.equal(state.projects.length, 0);
	assert.deepEqual(
		state.rollback.map(([kind]) => kind),
		["media", "project"],
	);
	assert.equal(state.directories.size, 1);
});

test("a failed temporary write preserves its real cause when cleanup also fails", async () => {
	const state = setupStorage({ failWrite: true, failCleanup: true });
	await assert.rejects(openProjectFile(cleanupArchiveFile()), (error) => {
		assert.ok(error instanceof AggregateError);
		assert.match(error.message, /^Simulated temporary storage failure/);
		assert.match(
			error.message,
			/temporary import files also could not be removed/i,
		);
		assert.equal(error.cause.message, "Simulated temporary storage failure");
		return true;
	});
	assert.equal(state.projects.length, 0);
	assert.equal(state.media.length, 0);
	assert.equal(state.aborts, 1);
	assert.equal(state.directories.size, 1);
});

test("failed rollback cleanup attempts both removals and preserves the primary commit error", async () => {
	const state = setupStorage({
		failCommit: true,
		failMediaRollback: true,
		failProjectRollback: true,
	});
	await assert.rejects(openProjectFile(cleanupArchiveFile()), (error) => {
		assert.ok(error instanceof AggregateError);
		assert.match(error.message, /^Simulated project storage failure/);
		assert.match(
			error.message,
			/partially imported project files could not be removed/i,
		);
		assert.equal(error.cause.message, "Simulated project storage failure");
		assert.deepEqual(
			error.errors.map((failure) => failure.message),
			[
				"Simulated project storage failure",
				"Simulated media rollback failure",
				"Simulated project rollback failure",
			],
		);
		return true;
	});
	assert.deepEqual(
		state.rollback.map(([kind]) => kind),
		["media", "project"],
	);
	assert.equal(state.projects.length, 0);
	assert.equal(state.directories.size, 0);
});

test("truncated archives are rejected without writing a temporary file", async () => {
	const state = setupStorage();
	const bytes = zipSync({
		"project.json": strToU8(JSON.stringify(manifest())),
	});
	await assert.rejects(
		openProjectFile(new File([bytes.slice(0, -5)], "truncated.magiccut")),
		/complete Magic Cut project archive/,
	);
	assert.equal(state.temporaryBytesWritten, 0);
});

test("missing media references are rejected before media extraction or commit", async () => {
	const state = setupStorage();
	const archive = manifest();
	archive.project.scenes[0].tracks.main.elements.push({
		id: "element1",
		name: "Missing",
		type: "video",
		mediaId: "not-in-backup",
		duration: 1_000_000,
		startTime: 0,
		trimStart: 0,
		trimEnd: 0,
		params: {},
	});
	const file = new File(
		[zipSync({ "project.json": strToU8(JSON.stringify(archive)) })],
		"missing-media.magiccut",
	);
	await assert.rejects(openProjectFile(file), /included local media/);
	assert.equal(state.projects.length, 0);
});

test("duplicate manifest media IDs and undeclared media files are rejected", async () => {
	const state = setupStorage();
	const { archive, bytes } = archiveWithMedia();
	archive.media.push({ ...archive.media[0] });
	await assert.rejects(
		openProjectFile(
			new File(
				[
					zipSync({
						"project.json": strToU8(JSON.stringify(archive)),
						"media/clip1": bytes,
					}),
				],
				"duplicate-ids.magiccut",
			),
		),
		/duplicated/,
	);
	archive.media = [];
	await assert.rejects(
		openProjectFile(
			new File(
				[
					zipSync({
						"project.json": strToU8(JSON.stringify(archive)),
						"media/clip1": bytes,
					}),
				],
				"undeclared.magiccut",
			),
		),
		/undeclared/,
	);
	assert.equal(state.projects.length, 0);
});

test("a forged uncompressed-size claim cannot write beyond its declared bound", async () => {
	const state = setupStorage();
	const bytes = Buffer.from(
		zipSync({ "project.json": strToU8(JSON.stringify(manifest())) }),
	);
	const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
	bytes.writeUInt32LE(1, 22);
	bytes.writeUInt32LE(1, central + 24);
	await assert.rejects(
		openProjectFile(new File([bytes], "forged-size.magiccut")),
		/declared size/,
	);
	assert.equal(state.temporaryBytesWritten, 0);
	assert.equal(state.directories.size, 0);
});

test("ZIP64 markers produce an actionable unsupported-format error", async () => {
	const state = setupStorage();
	const bytes = Buffer.from(
		zipSync({ "project.json": strToU8(JSON.stringify(manifest())) }),
	);
	bytes.writeUInt32LE(0xffff_ffff, bytes.length - 22 + 16);
	await assert.rejects(
		openProjectFile(new File([bytes], "zip64.magiccut")),
		/ZIP64/,
	);
	assert.equal(state.temporaryBytesWritten, 0);
});

test("saving a project beyond the classic ZIP limit fails before reading media", async () => {
	setupStorage();
	const archive = manifest();
	globalThis.__projectAudit.editor = {
		project: { getActive: () => archive.project },
		scenes: { getScenes: () => archive.project.scenes },
		media: {
			getAssets: () => [
				{
					id: "large",
					name: "Large clip",
					type: "video",
					file: {
						name: "large.mp4",
						type: "video/mp4",
						size: 0xffff_ffff,
						stream: () => {
							throw new Error("Media must not be read");
						},
					},
				},
			],
		},
	};
	await assert.rejects(saveProjectFile(), /smaller than 4 GiB/);
});

function useSaveEditor(project, assets) {
	globalThis.__projectAudit.editor = {
		project: { getActive: () => project },
		scenes: { getScenes: () => project.scenes },
		media: { getAssets: () => assets },
	};
}

function observeBackupDownloads(context) {
	const downloads = [];
	context.mock.method(URL, "createObjectURL", (blob) => {
		downloads.push(blob);
		return "blob:owned-backup-test";
	});
	context.mock.method(globalThis, "setTimeout", () => null);
	const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: { createElement: () => ({ click() {} }) },
	});
	context.after(() => {
		if (previous) Object.defineProperty(globalThis, "document", previous);
		else delete globalThis.document;
	});
	return downloads;
}

test("backup refuses missing sources across every scene and track before downloading", async (context) => {
	const downloads = observeBackupDownloads(context);
	for (const trackKind of ["main", "overlay", "audio"]) {
		setupStorage();
		const { archive } = archiveWithElement();
		const second = structuredClone(archive.project.scenes[0]);
		second.id = "second-scene";
		const element = second.tracks.main.elements.pop();
		if (trackKind === "main") second.tracks.main.elements.push(element);
		else {
			if (trackKind === "audio") element.type = "audio";
			second.tracks[trackKind].push({
				id: `${trackKind}-track`,
				type: trackKind === "audio" ? "audio" : "video",
				elements: [element],
			});
		}
		archive.project.scenes[0].tracks.main.elements = [];
		archive.project.scenes.push(second);
		const original = structuredClone(archive.project);
		useSaveEditor(archive.project, []);
		await assert.rejects(
			saveProjectFile(),
			/Source media is missing.*Restore.*reimport/s,
		);
		assert.deepEqual(archive.project, original);
	}
	assert.equal(downloads.length, 0);
});

test("backup refuses unreadable and truncated source streams without a partial download", async (context) => {
	const downloads = observeBackupDownloads(context);
	for (const failure of ["unreadable", "truncated"]) {
		setupStorage();
		const { archive } = archiveWithElement();
		useSaveEditor(archive.project, [
			{
				id: "clip1",
				name: "Owned clip",
				type: "video",
				file: {
					name: "clip.mp4",
					type: "video/mp4",
					size: 10,
					stream: () =>
						new ReadableStream({
							start(controller) {
								if (failure === "unreadable")
									controller.error(
										new DOMException("Source unavailable", "NotFoundError"),
									);
								else {
									controller.enqueue(new Uint8Array([1, 2, 3]));
									controller.close();
								}
							},
						}),
				},
			},
		]);
		await assert.rejects(
			saveProjectFile(),
			/read.*Owned clip.*Restore.*reimport/s,
		);
	}
	assert.equal(downloads.length, 0);
});

test("complete backup retains source bytes and every scene and reopens with the actual reader", async (context) => {
	setupStorage();
	const downloads = observeBackupDownloads(context);
	const { archive, bytes } = archiveWithElement();
	const second = structuredClone(archive.project.scenes[0]);
	second.id = "second-scene";
	second.tracks.main.elements[0].id = "second-element";
	archive.project.scenes.push(second);
	useSaveEditor(archive.project, [
		{
			id: "clip1",
			name: "Owned clip",
			type: "video",
			file: new File([bytes], "clip.mp4", { type: "video/mp4" }),
		},
	]);
	await saveProjectFile();
	assert.equal(downloads.length, 1);
	const backupBytes = new Uint8Array(await downloads[0].arrayBuffer());
	assert.deepEqual(unzipSync(backupBytes)["media/clip1"], bytes);
	const state = setupStorage();
	await openProjectFile(new File([backupBytes], "complete.magiccut"));
	assert.equal(state.projects.length, 1);
	assert.equal(state.projects[0].scenes.length, 2);
	assert.deepEqual(
		new Uint8Array(await state.media[0].mediaAsset.file.arrayBuffer()),
		bytes,
	);
});

for (const filename of (process.env.MAGIC_CUT_COMPAT_PROJECTS ?? "")
	.split(":")
	.filter(Boolean)) {
	test(`retained owned project remains importable: ${filename}`, async () => {
		const state = setupStorage();
		const bytes = await readFile(filename);
		await openProjectFile(new File([bytes], "retained.magiccut"));
		assert.equal(state.projects.length, 1);
		assert.equal(state.directories.size, 0);
		console.log(
			JSON.stringify({
				compatibilityProject: filename,
				sha256: createHash("sha256").update(bytes).digest("hex"),
				mediaCount: state.media.length,
			}),
		);
	});
}
