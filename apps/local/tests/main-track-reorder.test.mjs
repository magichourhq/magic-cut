import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(
	new URL(
		"../../web/src/timeline/group-move/main-track-reorder.ts",
		import.meta.url,
	),
	"utf8",
);
const javascript = ts.transpileModule(source, {
	compilerOptions: {
		module: ts.ModuleKind.ESNext,
		target: ts.ScriptTarget.ES2022,
	},
}).outputText;
const { resolveMainTrackReorder } = await import(
	`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);
const track = {
	id: "main",
	type: "video",
	name: "Main Track",
	elements: [
		{
			id: "sunset",
			startTime: 0,
			duration: 240000,
			trimStart: 12000,
			trimEnd: 8000,
		},
		{
			id: "city",
			startTime: 240000,
			duration: 360000,
			trimStart: 0,
			trimEnd: 240000,
		},
		{
			id: "coffee",
			startTime: 600000,
			duration: 120000,
			trimStart: 24000,
			trimEnd: 12000,
		},
	],
};

test("main-track reorder moves last clip before first without overlaps and selects only the dragged clip", () => {
	const before = structuredClone(track);
	const moves = resolveMainTrackReorder({
		track,
		elementId: "coffee",
		pointerTime: 30000,
	});
	assert.deepEqual(
		moves.map((move) => [move.elementId, move.newStartTime]),
		[
			["coffee", 0],
			["sunset", 120000],
			["city", 360000],
		],
	);
	assert.deepEqual(
		moves.filter((move) => move.selectAfterMove).map((move) => move.elementId),
		["coffee"],
	);
	assert.ok(
		moves.every(
			(move) => move.sourceTrackId === "main" && move.targetTrackId === "main",
		),
	);
	assert.deepEqual(track, before);
});

test("main-track reorder moves first clip to end with unequal durations", () => {
	const moves = resolveMainTrackReorder({
		track,
		elementId: "sunset",
		pointerTime: 900000,
	});
	assert.deepEqual(
		moves.map((move) => [move.elementId, move.newStartTime]),
		[
			["city", 0],
			["coffee", 360000],
			["sunset", 480000],
		],
	);
});

test("main-track reorder uses clip midpoint insertion and leaves same-order drags untouched", () => {
	assert.deepEqual(
		resolveMainTrackReorder({ track, elementId: "city", pointerTime: 300000 }),
		[],
	);
	assert.deepEqual(
		resolveMainTrackReorder({
			track,
			elementId: "sunset",
			pointerTime: 300000,
		}),
		[],
	);
	assert.equal(
		resolveMainTrackReorder({ track, elementId: "missing", pointerTime: 0 }),
		null,
	);
});

test("a changed magnetic order closes intentional main-track gaps without changing media trims", () => {
	const gapped = structuredClone(track);
	gapped.elements[1].startTime += 120000;
	gapped.elements[2].startTime += 120000;
	const before = structuredClone(gapped);
	const moves = resolveMainTrackReorder({
		track: gapped,
		elementId: "coffee",
		pointerTime: 0,
	});
	assert.deepEqual(
		moves.map((move) => [move.elementId, move.newStartTime]),
		[
			["coffee", 0],
			["sunset", 120000],
			["city", 360000],
		],
	);
	assert.deepEqual(gapped, before);
});
