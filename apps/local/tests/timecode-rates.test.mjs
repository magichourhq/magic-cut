import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";
import * as native from "../node_modules/opencut-wasm/opencut_wasm_bg.js";

const binary = await readFile(
	new URL("../node_modules/opencut-wasm/opencut_wasm_bg.wasm", import.meta.url),
);
const module = new WebAssembly.Module(binary);
const instance = new WebAssembly.Instance(module, {
	"./opencut_wasm_bg.js": native,
});
native.__wbg_set_wasm(instance.exports);
instance.exports.__wbindgen_start();
const source = await readFile(
	process.env.MAGIC_CUT_TIME_SOURCE ||
		new URL("../../web/src/wasm/media-time.ts", import.meta.url),
	"utf8",
);
const javascript = ts.transpileModule(source, {
	compilerOptions: {
		module: ts.ModuleKind.CommonJS,
		target: ts.ScriptTarget.ES2022,
	},
}).outputText;
const time = {};
new Function("require", "exports", javascript)((name) => {
	assert.equal(name, "opencut-wasm");
	return native;
}, time);
const format =
	time.formatMediaTimecode ||
	(({ time: ticks, format, fps }) =>
		native.formatTimecode({ time: ticks, format, rate: fps }) ?? null);
const rate23 = { numerator: 23, denominator: 1 };
const frameFormat = "HH:MM:SS:FF";
const options = { format: frameFormat, fps: rate23 };
const standards = [
	{ numerator: 24000, denominator: 1001 },
	{ numerator: 24, denominator: 1 },
	{ numerator: 25, denominator: 1 },
	{ numerator: 30000, denominator: 1001 },
	{ numerator: 30, denominator: 1 },
	{ numerator: 48, denominator: 1 },
	{ numerator: 50, denominator: 1 },
	{ numerator: 60000, denominator: 1001 },
	{ numerator: 60, denominator: 1 },
	{ numerator: 120, denominator: 1 },
];

test("actual pinned WASM rejects non-integral tick periods, exposing the owned VFR 23fps regression", () => {
	assert.equal(native.TICKS_PER_SECOND(), 120000);
	assert.equal(
		native.formatTimecode({ time: 0, format: frameFormat, rate: rate23 }),
		undefined,
	);
	assert.equal(
		native.parseTimecode({
			timeCode: "00:00:01:01",
			format: frameFormat,
			rate: rate23,
		}),
		undefined,
	);
	assert.equal(native.roundToFrame({ time: 60000, rate: rate23 }), undefined);
	assert.equal(
		native.lastFrameTime({ duration: 720000, rate: rate23 }),
		undefined,
	);
	assert.equal(
		native.snappedSeekTime({ time: 800000, duration: 720000, rate: rate23 }),
		undefined,
	);
});
test("23fps current and duration counters retain readable frame timecodes without changing project FPS", () => {
	assert.equal(format({ ...options, time: 0 }), "00:00:00:00");
	assert.equal(format({ ...options, time: 5217 }), "00:00:00:01");
	assert.equal(format({ ...options, time: 60000 }), "00:00:00:11");
	assert.equal(format({ ...options, time: 720000 }), "00:00:06:00");
	assert.deepEqual(rate23, { numerator: 23, denominator: 1 });
});
test("23fps timecode entry accepts frame bounds, rounds onto integer media ticks and roundtrips frame seeks", () => {
	assert.equal(
		time.parseMediaTimecode({ ...options, timeCode: "00:00:01:01" }),
		125217,
	);
	assert.equal(
		time.parseMediaTimecode({ ...options, timeCode: "00:00:00:22" }),
		114783,
	);
	for (let frame = 0; frame < 23; frame += 1) {
		const input = `00:00:01:${String(frame).padStart(2, "0")}`;
		const ticks = time.parseMediaTimecode({ ...options, timeCode: input });
		assert.equal(format({ ...options, time: ticks }), input);
	}
	for (const timeCode of [
		"00:00:00:23",
		"00:00:60:00",
		"00:60:00:00",
		"-1:00:00:00",
		"00:00:00:-1",
		"00:00:00:1.5",
		"no time",
		"",
	])
		assert.equal(time.parseMediaTimecode({ ...options, timeCode }), null);
});
test("23fps round, last-frame and seek fallbacks use the rational frame grid and clamp bounds", () => {
	assert.equal(time.roundFrameTime({ time: 60000, fps: rate23 }), 62609);
	assert.equal(time.roundFrameTime({ time: -60000, fps: rate23 }), -57391);
	assert.equal(time.roundFrameTicks({ ticks: 5217.2, fps: rate23 }), 5217);
	assert.equal(
		time.lastFrameMediaTime({ duration: 720000, fps: rate23 }),
		714783,
	);
	assert.equal(time.lastFrameMediaTime({ duration: 0, fps: rate23 }), 0);
	assert.equal(time.lastFrameMediaTime({ duration: 5217, fps: rate23 }), 0);
	assert.equal(time.lastFrameMediaTime({ duration: 5218, fps: rate23 }), 5217);
	assert.equal(
		time.snapSeekMediaTime({ time: 800000, duration: 720000, fps: rate23 }),
		720000,
	);
	assert.equal(
		time.snapSeekMediaTime({ time: -10000, duration: 720000, fps: rate23 }),
		0,
	);
	assert.equal(
		time.snapSeekMediaTime({ time: 60000, duration: 720000, fps: rate23 }),
		62609,
	);
	let current = 0;
	for (let frame = 1; frame <= 46; frame += 1) {
		current = time.snapSeekMediaTime({
			time: current + 5217,
			duration: 720000,
			fps: rate23,
		});
		assert.equal(current, Math.round((frame * 120000) / 23));
		assert.equal(
			format({ ...options, time: current }),
			`00:00:${String(Math.floor(frame / 23)).padStart(2, "0")}:${String(frame % 23).padStart(2, "0")}`,
		);
	}
	assert.equal(
		format({
			...options,
			time: time.lastFrameMediaTime({ duration: 720000, fps: rate23 }),
		}),
		"00:00:05:22",
	);
});
test("supported 23.976/29.97/59.94 and common presets remain identical to actual pinned WASM", () => {
	for (const fps of standards) {
		for (const ticks of [-60000, 0, 5005, 60000, 120000, 720000]) {
			assert.equal(
				format({ time: ticks, format: frameFormat, fps }),
				native.formatTimecode({ time: ticks, format: frameFormat, rate: fps }),
			);
			assert.equal(
				time.roundFrameTime({ time: ticks, fps }),
				native.roundToFrame({ time: ticks, rate: fps }),
			);
			assert.equal(
				time.snapSeekMediaTime({ time: ticks, duration: 600000, fps }),
				native.snappedSeekTime({ time: ticks, duration: 600000, rate: fps }),
			);
		}
		assert.equal(
			time.lastFrameMediaTime({ duration: 720000, fps }),
			native.lastFrameTime({ duration: 720000, rate: fps }),
		);
		assert.equal(
			time.parseMediaTimecode({
				timeCode: "00:01:02:01",
				format: frameFormat,
				fps,
			}),
			native.parseTimecode({
				timeCode: "00:01:02:01",
				format: frameFormat,
				rate: fps,
			}),
		);
	}
});
test("other valid rational rates work while invalid rates and unsafe times do not invent a frame rate", () => {
	const fps = { numerator: 7, denominator: 3 };
	assert.equal(
		format({ time: 171429, format: frameFormat, fps }),
		"00:00:01:01",
	);
	assert.equal(
		time.parseMediaTimecode({
			timeCode: "00:00:01:01",
			format: frameFormat,
			fps,
		}),
		171429,
	);
	for (const fps of [
		{ numerator: 0, denominator: 1 },
		{ numerator: 23, denominator: 0 },
		{ numerator: -23, denominator: 1 },
		{ numerator: NaN, denominator: 1 },
		{ numerator: 23.5, denominator: 1 },
		{ numerator: 120001, denominator: 1 },
	]) {
		assert.equal(format({ time: 0, format: frameFormat, fps }), null);
		assert.equal(
			time.parseMediaTimecode({
				timeCode: "00:00:01:01",
				format: frameFormat,
				fps,
			}),
			null,
		);
		assert.equal(time.roundFrameTime({ time: 60000, fps }), 60000);
		assert.equal(time.lastFrameMediaTime({ duration: 720000, fps }), 720000);
		assert.equal(
			time.snapSeekMediaTime({ time: 800000, duration: 720000, fps }),
			720000,
		);
	}
	assert.equal(format({ ...options, time: NaN }), null);
	assert.equal(format({ ...options, time: Infinity }), null);
	assert.equal(
		time.parseMediaTimecode({
			...options,
			timeCode: "99999999999999:00:00:00",
		}),
		null,
	);
});
