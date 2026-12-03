import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const sourceRoot = fileURLToPath(new URL("../../web/src/", import.meta.url));
const modules = new Map();
const moduleUrl = async (filename) => {
	if (modules.has(filename)) return modules.get(filename);
	const pending = (async () => {
		const source = await readFile(filename, "utf8");
		let javascript = ts.transpileModule(source, {
			compilerOptions: {
				module: ts.ModuleKind.ESNext,
				target: ts.ScriptTarget.ES2022,
			},
		}).outputText;
		const imports = [...javascript.matchAll(/from\s+["']([^"']+)["']/g)];
		for (const match of imports) {
			const specifier = match[1];
			const base = specifier.startsWith("@/")
				? resolve(sourceRoot, specifier.slice(2))
				: resolve(dirname(filename), specifier);
			let dependency = `${base}.ts`;
			if (!(await stat(dependency).catch(() => null))?.isFile())
				dependency = resolve(base, "index.ts");
			javascript = javascript.replaceAll(
				`"${specifier}"`,
				JSON.stringify(await moduleUrl(dependency)),
			);
		}
		return `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
	})();
	modules.set(filename, pending);
	return pending;
};
const { CommandManager } = await import(
	await moduleUrl(resolve(sourceRoot, "core/managers/commands.ts"))
);
const { Command } = await import(
	await moduleUrl(resolve(sourceRoot, "commands/base-command.ts"))
);
const originalTracks = {
	overlay: [],
	audio: [],
	main: {
		id: "main",
		type: "video",
		elements: [
			{ id: "sunset", startTime: 0, duration: 360000 },
			{ id: "city", startTime: 360000, duration: 360000 },
			{ id: "coffee", startTime: 720000, duration: 360000 },
			{ id: "rotated", startTime: 1080000, duration: 1440000 },
		],
	},
};
const environment = () => {
	let tracks = structuredClone(originalTracks);
	const editor = {
		scenes: { getActiveSceneOrNull: () => ({ tracks }) },
		timeline: { updateTracks: (next) => (tracks = next) },
		selection: {
			getSnapshot: () => ({}),
			applySelectionPatch: () => ({}),
			restoreSnapshot: () => {},
		},
	};
	const manager = new CommandManager(editor);
	manager.isRippleEnabled = true;
	class FixtureCommand extends Command {
		constructor(nextTracks, handlesRipple = false) {
			super();
			this.nextTracks = nextTracks;
			this.handlesRipple = handlesRipple;
		}
		execute() {
			this.before = tracks;
			tracks = structuredClone(this.nextTracks);
		}
		undo() {
			tracks = this.before;
		}
	}
	return { manager, FixtureCommand, read: () => structuredClone(tracks) };
};

test("explicit magnetic reorder skips generic ripple on execute and redo, and undo restores exact tracks", () => {
	const { manager, FixtureCommand, read } = environment();
	const reordered = structuredClone(originalTracks);
	reordered.main.elements = [
		reordered.main.elements[2],
		reordered.main.elements[0],
		reordered.main.elements[1],
		reordered.main.elements[3],
	];
	reordered.main.elements.forEach(
		(element, index) => (element.startTime = index * 360000),
	);
	manager.execute({ command: new FixtureCommand(reordered, true) });
	assert.deepEqual(read(), reordered);
	manager.undo();
	assert.deepEqual(read(), originalTracks);
	manager.redo();
	assert.deepEqual(read(), reordered);
	manager.undo();
	assert.deepEqual(read(), originalTracks);
});

test("ordinary commands retain existing automatic ripple behavior on execute and redo", () => {
	const { manager, FixtureCommand, read } = environment();
	const trimmed = structuredClone(originalTracks);
	trimmed.main.elements[0].duration = 240000;
	const expected = structuredClone(trimmed);
	expected.main.elements
		.slice(1)
		.forEach((element) => (element.startTime -= 120000));
	const command = new FixtureCommand(trimmed);
	assert.equal(command.handlesRipple, false);
	manager.execute({ command });
	assert.deepEqual(read(), expected);
	manager.undo();
	assert.deepEqual(read(), originalTracks);
	manager.redo();
	assert.deepEqual(read(), expected);
});
