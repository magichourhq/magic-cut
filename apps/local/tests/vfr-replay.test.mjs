import assert from "node:assert/strict";
import { test } from "node:test";
import {
	replayCounterFrameIndex,
	replayInputHashes,
} from "../scripts/replay-vfr-project.mjs";

test("VFR replay validates visible23fps counters and pins the exact preserved inputs", () => {
	assert.equal(replayCounterFrameIndex("00:00:00:22"), 22);
	assert.equal(replayCounterFrameIndex("00:00:01:00"), 23);
	assert.equal(replayCounterFrameIndex("00:00:01:22"), 45);
	assert.equal(replayCounterFrameIndex("00:00:06:00"), 138);
	for (const value of ["", "00:00:00:23", "00:60:00:00", "00:00:60:00"])
		assert.throws(() => replayCounterFrameIndex(value));
	assert.deepEqual(Object.keys(replayInputHashes).sort(), [
		"failure.magiccut",
		"plan.json",
	]);
	assert.ok(
		Object.values(replayInputHashes).every((hash) =>
			/^[a-f0-9]{64}$/.test(hash),
		),
	);
});
