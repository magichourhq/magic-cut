import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeAvEvents } from "../scripts/av-sync-analysis.mjs";

const execute = promisify(execFile);
const fixture = fileURLToPath(
	new URL(
		"../../../examples/owned-sources/av-sync-events.mp4",
		import.meta.url,
	),
);

test("independent flash/click detector accepts the original source and detects a real100ms audio delay", async () => {
	const directory = await mkdtemp(
		resolve(tmpdir(), "magic-cut-av-detector-control-"),
	);
	try {
		const source = await analyzeAvEvents(fixture);
		assert.deepEqual(
			source.whiteFrames.map((frame) => frame.index),
			[15, 45, 75],
		);
		assert.equal(source.audioOnsets.length, 3);
		assert.ok(
			source.audioMinusVideoSeconds.every((offset) => Math.abs(offset) < 0.005),
		);
		const shifted = resolve(directory, "audio-delayed-100ms.mp4");
		await execute("ffmpeg", [
			"-v",
			"error",
			"-y",
			"-threads",
			"1",
			"-i",
			fixture,
			"-filter_complex",
			"[0:a]adelay=100:all=1,atrim=duration=3[audio]",
			"-map",
			"0:v:0",
			"-map",
			"[audio]",
			"-c:v",
			"copy",
			"-c:a",
			"aac",
			"-ar",
			"48000",
			"-b:a",
			"192k",
			"-t",
			"3",
			shifted,
		]);
		const delayed = await analyzeAvEvents(shifted);
		assert.deepEqual(
			delayed.whiteFrames.map((frame) => frame.index),
			[15, 45, 75],
		);
		assert.equal(delayed.audioOnsets.length, 3);
		assert.ok(
			delayed.audioMinusVideoSeconds.every(
				(offset) => Math.abs(offset - 0.1) < 0.005,
			),
		);
		assert.ok(
			delayed.audioMinusVideoSeconds.every(
				(offset) => Math.abs(offset) > 1 / 30,
			),
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
