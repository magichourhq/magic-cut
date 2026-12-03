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
		process.env.MAGIC_CUT_PLAYBACK_SOURCE ||
			new URL(
				"../../web/src/core/managers/playback-manager.ts",
				import.meta.url,
			),
		"utf8",
	),
	{ "@/wasm": time },
);

function harness(
	run,
	fps = { numerator: 23, denominator: 1 },
	duration = 720000,
) {
	const originalPerformance = Object.getOwnPropertyDescriptor(
		globalThis,
		"performance",
	);
	const originalRaf = globalThis.requestAnimationFrame;
	const originalCancel = globalThis.cancelAnimationFrame;
	let clock = 1000;
	let sequence = 0;
	const callbacks = new Map();
	Object.defineProperty(globalThis, "performance", {
		configurable: true,
		value: { now: () => clock },
	});
	globalThis.requestAnimationFrame = (callback) => {
		callbacks.set(++sequence, callback);
		return sequence;
	};
	globalThis.cancelAnimationFrame = (identifier) =>
		callbacks.delete(identifier);
	const editor = {
		project: { getActive: () => ({ settings: { fps } }) },
		timeline: { getTotalDuration: () => duration },
	};
	const manager = new PlaybackManager(editor);
	const notifications = [];
	const updates = [];
	manager.subscribe(() =>
		notifications.push({
			playing: manager.getIsPlaying(),
			time: manager.getCurrentTime(),
		}),
	);
	manager.onUpdate((value) =>
		updates.push({ playing: manager.getIsPlaying(), time: value }),
	);
	const expectedAt = (seconds, start = 0) => {
		const rawTime = time.addMediaTime({
			a: start,
			b: time.mediaTimeFromSeconds({ seconds }),
		});
		return Math.min(
			duration,
			fps ? time.roundFrameTime({ time: rawTime, fps }) : rawTime,
		);
	};
	try {
		run({
			manager,
			notifications,
			updates,
			advance: (milliseconds) => {
				clock += milliseconds;
			},
			deliverRaf: () => {
				const pending = [...callbacks.values()];
				callbacks.clear();
				for (const callback of pending) callback(clock);
			},
			expectedAt,
			callbacks,
		});
	} finally {
		if (originalPerformance)
			Object.defineProperty(globalThis, "performance", originalPerformance);
		globalThis.requestAnimationFrame = originalRaf;
		globalThis.cancelAnimationFrame = originalCancel;
	}
}

test("pause reconciles 546.655 ms wall time and publishes the stopped frame without any RAF callback", () =>
	harness(
		({ manager, advance, expectedAt, callbacks, notifications, updates }) => {
			manager.play();
			assert.equal(callbacks.size, 1);
			advance(546.655);
			manager.pause();
			assert.equal(manager.getIsPlaying(), false);
			assert.equal(callbacks.size, 0);
			assert.equal(manager.getCurrentTime(), expectedAt(0.546655));
			assert.equal(notifications.at(-1).time, expectedAt(0.546655));
			assert.deepEqual(updates.at(-1), {
				playing: false,
				time: expectedAt(0.546655),
			});
		},
	));

test("resume retains a RAF-starved pause position and excludes paused wall time", () =>
	harness(({ manager, advance, expectedAt }) => {
		manager.play();
		advance(546.655);
		manager.pause();
		const paused = expectedAt(0.546655);
		advance(200);
		manager.play();
		assert.equal(manager.getCurrentTime(), paused);
		advance(250);
		manager.pause();
		assert.equal(manager.getCurrentTime(), expectedAt(0.25, paused));
	}));

test("a delivered RAF and a subsequent starved pause both use the original wall-clock origin", () =>
	harness(({ manager, advance, deliverRaf, expectedAt }) => {
		manager.play();
		advance(200);
		deliverRaf();
		assert.equal(manager.getCurrentTime(), expectedAt(0.2));
		advance(346.655);
		manager.pause();
		assert.equal(manager.getCurrentTime(), expectedAt(0.546655));
	}));

test("already-paused and repeated pause calls do not acquire elapsed wall time", () =>
	harness(({ manager, advance, updates }) => {
		manager.seek({ time: 12345 });
		advance(546.655);
		manager.pause();
		advance(5000);
		manager.pause();
		assert.equal(manager.getCurrentTime(), 12345);
		assert.deepEqual(updates, []);
	}));

test("seek while playing resets the elapsed origin before a RAF-starved pause", () =>
	harness(({ manager, advance, expectedAt }) => {
		manager.play();
		advance(1000);
		manager.seek({ time: 12345 });
		advance(546.655);
		manager.pause();
		assert.equal(manager.getCurrentTime(), expectedAt(0.546655, 12345));
	}));

test("pause and natural completion clamp to an exact off-grid timeline endpoint", () => {
	for (const deliver of [false, true])
		harness(
			({ manager, advance, deliverRaf, callbacks }) => {
				manager.play();
				advance(7000);
				if (deliver) deliverRaf();
				else manager.pause();
				assert.equal(manager.getIsPlaying(), false);
				assert.equal(manager.getCurrentTime(), 62222);
				assert.equal(callbacks.size, 0);
			},
			{ numerator: 23, denominator: 1 },
			62222,
		);
});

test("pause retains rational FPS and no-FPS sampling behavior without forcing a preset", () => {
	for (const fps of [
		{ numerator: 7, denominator: 1 },
		{ numerator: 23, denominator: 1 },
		{ numerator: 30, denominator: 1 },
		{ numerator: 24000, denominator: 1001 },
		{ numerator: 30000, denominator: 1001 },
		{ numerator: 60000, denominator: 1001 },
		null,
	])
		harness(({ manager, advance, expectedAt }) => {
			manager.seek({ time: 12345 });
			manager.play();
			advance(546.655);
			manager.pause();
			assert.equal(manager.getCurrentTime(), expectedAt(0.546655, 12345));
		}, fps);
});
