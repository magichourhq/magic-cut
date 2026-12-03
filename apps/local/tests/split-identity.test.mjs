import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const fixtureSource = `
export class EditorCore { static getInstance() { return globalThis.__splitFixture.editor; } }
export const generateUUID = () => "generated-" + ++globalThis.__splitFixture.generatedIds;
export const isRetimableElement = (element) => element.type === "video" || element.type === "audio";
export const splitAnimationsAtTime = () => ({ leftAnimations: undefined, rightAnimations: undefined });
export const getSourceSpanAtClipTime = ({ clipTime }) => clipTime;
export const addMediaTime = ({ a, b }) => a + b;
export const subMediaTime = ({ a, b }) => a - b;
export const roundMediaTime = ({ time }) => Math.round(time);
export const computeRippleAdjustments = () => [];
export const applyRippleAdjustments = ({ tracks }) => tracks;
`;
const fixtureUrl = `data:text/javascript;base64,${Buffer.from(fixtureSource).toString("base64")}`;
const moduleUrl = async (path, aliases = {}) => {
	const filename =
		path.endsWith("/split-elements.ts") && process.env.MAGIC_CUT_SPLIT_SOURCE
			? process.env.MAGIC_CUT_SPLIT_SOURCE
			: new URL(path, import.meta.url);
	const source = await readFile(filename, "utf8");
	let javascript = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.ESNext,
			target: ts.ScriptTarget.ES2022,
		},
	}).outputText;
	for (const match of javascript.matchAll(/from "([^"]+)"/g))
		javascript = javascript.replaceAll(
			JSON.stringify(match[1]),
			JSON.stringify(aliases[match[1]] || fixtureUrl),
		);
	return `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
};
const base = await moduleUrl("../../web/src/commands/base-command.ts");
const aliases = { "@/commands/base-command": base };
const { SplitElementsCommand } = await import(
	await moduleUrl(
		"../../web/src/commands/timeline/element/split-elements.ts",
		aliases,
	)
);
const { TracksSnapshotCommand } = await import(
	await moduleUrl("../../web/src/commands/timeline/tracks-snapshot.ts", aliases)
);
const { CommandManager } = await import(
	await moduleUrl("../../web/src/core/managers/commands.ts")
);

const element = (id, type = "video") => ({
	id,
	type,
	mediaId: "owned-source",
	name: id,
	startTime: 0,
	duration: 1440000,
	trimStart: 0,
	trimEnd: 0,
	sourceDuration: 1440000,
	params: { "transform.positionX": 0 },
});
const initialTracks = () => ({
	main: { id: "main", type: "video", elements: [element("picture")] },
	overlay: [],
	audio: [],
});
const allTracks = (tracks) => [tracks.main, ...tracks.overlay, ...tracks.audio];
function environment(tracks = initialTracks()) {
	let current = structuredClone(tracks);
	let selection = {
		selectedElements: [{ trackId: "main", elementId: "picture" }],
	};
	const editor = {
		scenes: {
			getActiveScene: () => ({ tracks: current }),
			getActiveSceneOrNull: () => ({ tracks: current }),
		},
		timeline: { updateTracks: (next) => (current = next) },
		selection: {
			getSnapshot: () => structuredClone(selection),
			applySelectionPatch: ({ patch }) => {
				selection = { ...selection, ...structuredClone(patch) };
				return structuredClone(selection);
			},
			restoreSnapshot: ({ snapshot }) =>
				(selection = structuredClone(snapshot)),
		},
	};
	globalThis.__splitFixture = { editor, generatedIds: 0 };
	return {
		manager: new CommandManager(editor),
		read: () => structuredClone(current),
		selected: () => structuredClone(selection.selectedElements),
	};
}

test("Q retains the same right-side clip identity and exact committed edit across repeated undo/redo", () => {
	const original = initialTracks();
	const { manager, read } = environment(original);
	manager.execute({
		command: new SplitElementsCommand({
			elements: [{ trackId: "main", elementId: "picture" }],
			splitTime: 240000,
			retainSide: "right",
		}),
	});
	const committed = read();
	assert.equal(committed.main.elements[0].trimStart, 240000);
	assert.equal(committed.main.elements[0].duration, 1200000);
	for (let index = 0; index < 3; index += 1) {
		manager.undo();
		assert.deepEqual(read(), original);
		manager.redo();
		assert.deepEqual(read(), committed);
	}
	assert.equal(globalThis.__splitFixture.generatedIds, 1);
});

test("S preserves every generated right-side identity across simultaneous main/overlay/audio splits", () => {
	const original = initialTracks();
	original.overlay.push({
		id: "overlay",
		type: "video",
		elements: [element("overlay-picture")],
	});
	original.audio.push({
		id: "audio",
		type: "audio",
		elements: [element("voice", "audio")],
	});
	const { manager, read, selected } = environment(original);
	const command = new SplitElementsCommand({
		elements: allTracks(original).map((track) => ({
			trackId: track.id,
			elementId: track.elements[0].id,
		})),
		splitTime: 240000,
	});
	manager.execute({ command });
	const committed = read();
	const firstSelection = selected();
	assert.equal(new Set(firstSelection.map((entry) => entry.elementId)).size, 3);
	assert.ok(allTracks(committed).every((track) => track.elements.length === 2));
	manager.undo();
	assert.deepEqual(read(), original);
	manager.redo();
	assert.deepEqual(read(), committed);
	assert.deepEqual(selected(), firstSelection);
	assert.deepEqual(command.getRightSideElements(), firstSelection);
	assert.equal(globalThis.__splitFixture.generatedIds, 3);
});

test("Q then the actual property TracksSnapshotCommand keeps the selected inspector target valid after two undo/redo steps", () => {
	const { manager, read, selected } = environment();
	manager.execute({
		command: new SplitElementsCommand({
			elements: [{ trackId: "main", elementId: "picture" }],
			splitTime: 240000,
			retainSide: "right",
		}),
	});
	const before = read();
	const after = structuredClone(before);
	after.main.elements[0].params["transform.positionX"] = 80;
	manager.execute({ command: new TracksSnapshotCommand({ before, after }) });
	manager.undo();
	manager.undo();
	manager.redo();
	manager.redo();
	assert.deepEqual(read(), after);
	assert.equal(selected().length, 1);
	assert.ok(
		selected().every((reference) =>
			allTracks(read()).some(
				(track) =>
					track.id === reference.trackId &&
					track.elements.some((entry) => entry.id === reference.elementId),
			),
		),
	);
});

test("W retain-left leaves the original identity and existing trim behavior unchanged", () => {
	const original = initialTracks();
	const { manager, read } = environment(original);
	manager.execute({
		command: new SplitElementsCommand({
			elements: [{ trackId: "main", elementId: "picture" }],
			splitTime: 240000,
			retainSide: "left",
		}),
	});
	const committed = read();
	assert.equal(committed.main.elements[0].id, "picture");
	assert.equal(committed.main.elements[0].duration, 240000);
	assert.equal(committed.main.elements[0].trimEnd, 1200000);
	manager.undo();
	assert.deepEqual(read(), original);
	manager.redo();
	assert.deepEqual(read(), committed);
	assert.equal(globalThis.__splitFixture.generatedIds, 0);
});
