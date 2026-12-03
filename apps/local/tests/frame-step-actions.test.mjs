import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";
import * as native from "../node_modules/opencut-wasm/opencut_wasm_bg.js";

const binary = await readFile(
	new URL("../node_modules/opencut-wasm/opencut_wasm_bg.wasm", import.meta.url),
);
const instance = new WebAssembly.Instance(new WebAssembly.Module(binary), {
	"./opencut_wasm_bg.js": native,
});
native.__wbg_set_wasm(instance.exports);
instance.exports.__wbindgen_start();

function load(source, modules) {
	const exports = {};
	const javascript = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	}).outputText;
	new Function("require", "exports", javascript)((name) => {
		assert.ok(name in modules, `Unexpected production dependency ${name}`);
		return modules[name];
	}, exports);
	return exports;
}

const time = load(
	await readFile(
		new URL("../../web/src/wasm/media-time.ts", import.meta.url),
		"utf8",
	),
	{ "opencut-wasm": native },
);
const { PlaybackManager } = load(
	await readFile(
		new URL("../../web/src/core/managers/playback-manager.ts", import.meta.url),
		"utf8",
	),
	{ "@/wasm": time },
);
const actionsSource = await readFile(
	process.env.MAGIC_CUT_ACTION_SOURCE ||
		new URL("../../web/src/actions/use-editor-actions.ts", import.meta.url),
	"utf8",
);

function harness(fps, duration = 720000) {
	const handlers = new Map();
	const editor = {
		project: { getActive: () => ({ settings: { fps } }) },
		timeline: { getTotalDuration: () => duration },
		selection: { getSelectedMaskPointSelection: () => null },
	};
	editor.playback = new PlaybackManager(editor);
	const noop = () => {};
	const modules = {
		react: {
			useEffect: noop,
			useState: (value) => [
				typeof value === "function" ? value() : value,
				noop,
			],
		},
		"@/timeline/timeline-store": {
			useTimelineStore: (selector) =>
				selector({
					toggleSnapping: noop,
					rippleEditingEnabled: false,
					toggleRippleEditing: noop,
				}),
		},
		"@/actions/use-action-handler": {
			useActionHandler: (name, handler) => handlers.set(name, handler),
		},
		"@/editor/use-editor": {
			useEditor: (selector) => (selector ? selector(editor) : editor),
		},
		"@/timeline/hooks/element/use-element-selection": {
			useElementSelection: () => ({
				selectedElements: [],
				setElementSelection: noop,
			}),
		},
		"@/timeline/hooks/element/use-keyframe-selection": {
			useKeyframeSelection: () => ({
				selectedKeyframes: [],
				clearKeyframeSelection: noop,
			}),
		},
		"@/wasm": time,
		"@/timeline": { getElementsAtTime: () => [], hasMediaId: () => false },
		"@/editor/cancel-interaction": { cancelInteraction: noop },
		"@/actions": { invokeAction: noop },
		"@/timeline/audio-separation": { canToggleSourceAudio: () => false },
		"@/selection/scope": { activateScope: noop, clearActiveScope: noop },
		"@/hooks/use-committed-ref": {
			useCommittedRef: (value) => ({ current: value }),
		},
	};
	load(actionsSource, modules).useEditorActions();
	return { editor, invoke: (name, args) => handlers.get(name)(args) };
}

test("actual 23fps frame-step actions do not accumulate rounded tick drift after five or 138 arrows", () => {
	const fps = { numerator: 23, denominator: 1 };
	const { editor, invoke } = harness(fps);
	invoke("goto-start");
	for (let frame = 1; frame <= 138; frame += 1) {
		invoke("frame-step-forward");
		assert.equal(
			editor.playback.getCurrentTime(),
			Math.round((frame * 120000) / 23),
			`forward frame ${frame}`,
		);
		if (frame === 5)
			assert.equal(
				time.formatMediaTimecode({
					time: editor.playback.getCurrentTime(),
					fps,
				}),
				"00:00:00:05",
			);
	}
	for (let frame = 137; frame >= 0; frame -= 1) {
		invoke("frame-step-backward");
		assert.equal(
			editor.playback.getCurrentTime(),
			Math.round((frame * 120000) / 23),
			`backward frame ${frame}`,
		);
	}
});

test("actual frame-step endpoint clamps retain timeline duration rather than editable-timecode last-frame semantics", () => {
	const fps = { numerator: 23, denominator: 1 };
	const { editor, invoke } = harness(fps);
	invoke("goto-end");
	assert.equal(editor.playback.getCurrentTime(), 720000);
	invoke("frame-step-forward");
	assert.equal(editor.playback.getCurrentTime(), 720000);
	invoke("frame-step-backward");
	assert.equal(editor.playback.getCurrentTime(), 714783);
	assert.equal(
		time.formatMediaTimecode({ time: editor.playback.getCurrentTime(), fps }),
		"00:00:05:22",
	);
	invoke("goto-start");
	invoke("frame-step-backward");
	assert.equal(editor.playback.getCurrentTime(), 0);
});

test("actual 7fps and common preset frame-step actions retain exact absolute frame positions", () => {
	for (const fps of [
		{ numerator: 7, denominator: 1 },
		{ numerator: 30, denominator: 1 },
		{ numerator: 24000, denominator: 1001 },
		{ numerator: 30000, denominator: 1001 },
		{ numerator: 60000, denominator: 1001 },
	]) {
		const { editor, invoke } = harness(fps, 12000000);
		for (let frame = 1; frame <= 100; frame += 1) {
			invoke("frame-step-forward");
			assert.equal(
				editor.playback.getCurrentTime(),
				Math.round((frame * 120000 * fps.denominator) / fps.numerator),
			);
		}
		for (let frame = 99; frame >= 0; frame -= 1) {
			invoke("frame-step-backward");
			assert.equal(
				editor.playback.getCurrentTime(),
				Math.round((frame * 120000 * fps.denominator) / fps.numerator),
			);
		}
	}
});

test("continuous playback seek and one-second keyboard seeks remain unsnapped and unchanged", () => {
	const { editor, invoke } = harness({ numerator: 23, denominator: 1 });
	editor.playback.seek({ time: 12345 });
	assert.equal(editor.playback.getCurrentTime(), 12345);
	invoke("seek-forward");
	assert.equal(editor.playback.getCurrentTime(), 132345);
	invoke("seek-backward");
	assert.equal(editor.playback.getCurrentTime(), 12345);
	invoke("seek-backward");
	assert.equal(editor.playback.getCurrentTime(), 0);
});
