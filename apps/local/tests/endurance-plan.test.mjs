import assert from "node:assert/strict";
import { test } from "node:test";
import {
	captionPositionYForCase,
	captionTextForCase,
	createCasePlan,
	getEnduranceMinimumFreeBytes,
	getKeyboardPreviewStatus,
	getResumeCaseIndex,
} from "../scripts/offline-endurance.mjs";

test("endurance cannot call natural completion or unstable playback a passed pause", () => {
	const beforePlay = "00:00:00:01";
	const paused = {
		events: [
			{
				trusted: true,
				repeat: false,
				before: {
					playback: "paused",
					timecode: beforePlay,
					total: "00:00:04:00",
				},
			},
			{
				trusted: true,
				repeat: false,
				before: {
					playback: "playing",
					timecode: "00:00:00:12",
					total: "00:00:04:00",
				},
			},
		],
		beforePlay,
		afterPlay: "00:00:00:12",
		afterStability: "00:00:00:12",
		paused: true,
	};
	assert.equal(getKeyboardPreviewStatus(paused), "passed");
	assert.equal(
		getKeyboardPreviewStatus({ ...paused, afterStability: "00:00:00:13" }),
		"pause-not-demonstrated",
	);
	assert.equal(
		getKeyboardPreviewStatus({ ...paused, paused: false }),
		"pause-not-demonstrated",
	);
	assert.equal(
		getKeyboardPreviewStatus({
			...paused,
			events: [
				paused.events[0],
				{
					...paused.events[1],
					before: {
						playback: "paused",
						timecode: "00:00:04:00",
						total: "00:00:04:00",
					},
				},
			],
		}),
		"natural-completion-only",
	);
	assert.equal(
		getKeyboardPreviewStatus({ ...paused, events: [] }),
		"pause-not-demonstrated",
	);
});

test("endurance records an explicit reserve and cannot reduce the user minimum", () => {
	assert.equal(getEnduranceMinimumFreeBytes(), 110 * 1024 ** 3);
	assert.equal(getEnduranceMinimumFreeBytes("105"), 105 * 1024 ** 3);
	assert.equal(getEnduranceMinimumFreeBytes(100), 100 * 1024 ** 3);
	for (const invalid of [99, 0, "", "invalid", 100.5, Infinity, 2 ** 40])
		assert.throws(
			() => getEnduranceMinimumFreeBytes(invalid),
			/at least 100 GiB/,
		);
});

test("endurance resumes the first failed or interrupted seed instead of skipping it", () => {
	const identity = { sha256SumsSha256: "owned-package-test" };
	const saved = (index, status = "passed") => ({
		plan: { index, seed: 123 },
		status,
		packageIdentity: identity,
	});
	assert.equal(getResumeCaseIndex([], 123, identity), 0);
	assert.equal(getResumeCaseIndex([saved(0), saved(1)], 123, identity), 2);
	assert.equal(
		getResumeCaseIndex([saved(0), saved(1, "failed"), saved(2)], 123, identity),
		1,
	);
	assert.equal(getResumeCaseIndex([saved(0), saved(2)], 123, identity), 1);
	assert.equal(getResumeCaseIndex([saved(0, "failed")], 123, identity), 0);
	assert.throws(
		() => getResumeCaseIndex([saved(0)], 124, identity),
		/different endurance seed/,
	);
	assert.throws(
		() => getResumeCaseIndex([saved(0)], 123, { sha256SumsSha256: "changed" }),
		/different immutable package/,
	);
	assert.throws(
		() => getResumeCaseIndex([saved(0), saved(0)], 123, identity),
		/Duplicate/,
	);
});

test("offline endurance cases are deterministic, varied and retain explicit invariants", () => {
	const plans = Array.from({ length: 48 }, (_, index) =>
		createCasePlan(index, 1296123721),
	);
	assert.deepEqual(plans[9], createCasePlan(9, 1296123721));
	assert.equal(plans.filter((plan) => plan.fullLength).length, 4);
	assert.ok(
		plans
			.filter((plan) => plan.fullLength)
			.every((plan) => plan.durationSeconds === 30),
	);
	assert.ok(
		plans
			.filter((plan) => !plan.fullLength)
			.every((plan) => plan.durationSeconds >= 3 && plan.durationSeconds <= 6),
	);
	assert.equal(
		new Set(plans.slice(0, 6).map((plan) => plan.clipOrder.join())).size,
		6,
	);
	for (const name of [
		"phone-vfr.mp4",
		"phone-rotated.mp4",
		"phone-audio-48k.mp4",
	])
		assert.ok(plans.some((plan) => plan.clipOrder.includes(name)));
	assert.ok(
		plans.every(
			(plan) =>
				plan.invariants.length >= 10 &&
				plan.undoRedoCycles >= 1 &&
				plan.undoRedoCycles <= 4,
		),
	);
	assert.ok(new Set(plans.map((plan) => plan.captionColor)).size > 1);
	assert.ok(new Set(plans.map((plan) => plan.musicGainDb)).size > 1);
	assert.equal(createCasePlan(11, 1296123721, true).fullLength, false);
	assert.equal(new Set(plans.map((plan) => plan.captionText)).size, 4);
	for (const plan of plans) {
		assert.equal(captionPositionYForCase(plan), plan.autoCaption ? -650 : 734);
		const lines = captionTextForCase(plan).split("\n");
		assert.equal(lines.length, 2);
		assert.equal(lines[0], `#${plan.index}`);
		assert.equal(lines[1], plan.captionText);
		assert.ok(lines.every((line) => line.length <= 13));
	}
});
