import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import EventEmitter from "eventemitter3";
import ts from "typescript";

const source = await readFile(
	process.env.MAGIC_CUT_EXPORT_TIMING_SOURCE ||
		new URL(
			"../../web/src/services/renderer/scene-exporter.ts",
			import.meta.url,
		),
	"utf8",
);
const javascript = ts.transpileModule(source, {
	compilerOptions: {
		module: ts.ModuleKind.CommonJS,
		target: ts.ScriptTarget.ES2022,
		esModuleInterop: true,
	},
}).outputText;
const fpsSource = await readFile(
	new URL("../../web/src/fps/utils.ts", import.meta.url),
	"utf8",
);
const fpsExports = {};
new Function(
	"exports",
	ts.transpileModule(fpsSource, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	}).outputText,
)(fpsExports);

function harness(fps) {
	const sampleTimes = [];
	const encodedTimes = [];
	class CanvasRenderer {
		constructor(params) {
			Object.assign(this, params);
		}
		getOutputCanvas() {
			return {};
		}
		async render({ time }) {
			sampleTimes.push(time);
		}
	}
	class CanvasSource {
		async add(timestamp, duration) {
			encodedTimes.push({ timestamp, duration });
		}
		close() {}
	}
	class Output {
		constructor({ target }) {
			this.target = target;
			target.buffer = new ArrayBuffer(1);
		}
		addVideoTrack() {}
		async start() {}
		async finalize() {}
	}
	const exports = {};
	const modules = {
		eventemitter3: EventEmitter,
		mediabunny: {
			Output,
			CanvasSource,
			Mp4OutputFormat: class {},
			WebMOutputFormat: class {},
			BufferTarget: class {},
			AudioBufferSource: class {},
			canEncodeAudio: async () => true,
			QUALITY_LOW: 1,
			QUALITY_MEDIUM: 2,
			QUALITY_HIGH: 3,
			QUALITY_VERY_HIGH: 4,
		},
		"opencut-wasm": { mediaTimeToSeconds: ({ time }) => time / 120000 },
		"@/wasm": { TICKS_PER_SECOND: 120000 },
		"@/fps/utils": fpsExports,
		"./canvas-renderer": { CanvasRenderer },
	};
	new Function("require", "exports", javascript)((name) => {
		assert.ok(name in modules, `Unexpected dependency ${name}`);
		return modules[name];
	}, exports);
	const exporter = new exports.SceneExporter({
		width: 1080,
		height: 1920,
		fps,
		format: "mp4",
		quality: "high",
	});
	return { exporter, sampleTimes, encodedTimes };
}
test("actual export scheduling retains all 21 frames in a 3-second 7fps edit instead of accumulating rounded periods", async () => {
	const { exporter, sampleTimes, encodedTimes } = harness({
		numerator: 7,
		denominator: 1,
	});
	await exporter.export({ rootNode: { duration: 360000 } });
	assert.equal(sampleTimes.length, 21);
	assert.equal(encodedTimes.length, 21);
	assert.equal(sampleTimes.at(-1), 342857);
	assert.ok(Math.abs(encodedTimes.at(-1).timestamp - 20 / 7) < 1e-12);
	assert.ok(
		Math.abs(encodedTimes.at(-1).timestamp + encodedTimes.at(-1).duration - 3) <
			1e-12,
	);
});
test("actual 23fps export samples derive independently from frame index without cumulative integer-tick drift", async () => {
	const { exporter, sampleTimes, encodedTimes } = harness({
		numerator: 23,
		denominator: 1,
	});
	await exporter.export({ rootNode: { duration: 720000 } });
	assert.equal(sampleTimes.length, 138);
	for (const index of [0, 1, 23, 69, 137]) {
		assert.equal(sampleTimes[index], Math.round((index * 120000) / 23));
		assert.ok(Math.abs(encodedTimes[index].timestamp - index / 23) < 1e-12);
	}
	assert.ok(
		Math.abs(encodedTimes.at(-1).timestamp + encodedTimes.at(-1).duration - 6) <
			1e-12,
	);
});
test("supported integral-period export sample positions and frame counts remain unchanged", async () => {
	for (const fps of [
		{ numerator: 30, denominator: 1 },
		{ numerator: 24000, denominator: 1001 },
		{ numerator: 30000, denominator: 1001 },
		{ numerator: 60000, denominator: 1001 },
	]) {
		const { exporter, sampleTimes } = harness(fps);
		await exporter.export({ rootNode: { duration: 720000 } });
		const period = (120000 * fps.denominator) / fps.numerator;
		assert.equal(sampleTimes.length, Math.floor(720000 / period));
		assert.ok(sampleTimes.every((time, index) => time === index * period));
	}
});

test("rounded rational frame boundaries retain the final frame, including single-frame edits", async () => {
	for (const fps of [
		{ numerator: 23, denominator: 1 },
		{ numerator: 7, denominator: 1 },
		{ numerator: 48000, denominator: 801 },
	]) {
		for (let expectedFrames = 1; expectedFrames <= 140; expectedFrames += 1) {
			const duration = Math.round(
				(expectedFrames * 120000 * fps.denominator) / fps.numerator,
			);
			const { exporter, sampleTimes, encodedTimes } = harness(fps);
			await exporter.export({ rootNode: { duration } });
			assert.equal(
				sampleTimes.length,
				expectedFrames,
				`${fps.numerator}/${fps.denominator}, ${expectedFrames} frames, ${duration} ticks`,
			);
			assert.equal(encodedTimes.length, expectedFrames);
		}
	}
});

test("non-grid durations preserve complete-frame truncation outside quantized boundaries", async () => {
	for (const fps of [
		{ numerator: 23, denominator: 1 },
		{ numerator: 7, denominator: 1 },
		{ numerator: 48000, denominator: 801 },
		{ numerator: 30, denominator: 1 },
	]) {
		for (const duration of [
			1, 200, 2002, 2003, 4004, 4005, 5216, 5218, 68000, 120001, 359900,
		]) {
			const frameCount =
				(duration * fps.numerator) / (120000 * fps.denominator);
			const nearestBoundary = Math.round(
				(Math.round(frameCount) * 120000 * fps.denominator) / fps.numerator,
			);
			if (nearestBoundary === duration) continue;
			const { exporter, sampleTimes } = harness(fps);
			await exporter.export({ rootNode: { duration } });
			assert.equal(sampleTimes.length, Math.floor(frameCount));
		}
	}
});
