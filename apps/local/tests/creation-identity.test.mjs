import assert from "node:assert/strict";
import { test } from "node:test";
import {
	load,
	environment,
	initialTracks,
	selectedTarget,
	scalarKey,
} from "./command-identity-fixture.mjs";

const { UpsertKeyframeCommand } = await load(
	"commands/timeline/element/keyframes/upsert-keyframe.ts",
);
const { UpsertEffectParamKeyframeCommand } = await load(
	"commands/timeline/element/keyframes/upsert-effect-param-keyframe.ts",
);
const { RetimeKeyframeCommand } = await load(
	"commands/timeline/element/keyframes/retime-keyframe.ts",
);
const { MoveElementCommand } = await load(
	"commands/timeline/element/move-elements.ts",
);
const { SplitElementsCommand } = await load(
	"commands/timeline/element/split-elements.ts",
);
const { TracksSnapshotCommand } = await load(
	"commands/timeline/tracks-snapshot.ts",
);
const { AddTrackCommand } = await load("commands/timeline/track/add-track.ts");
const { InsertElementCommand } = await load(
	"commands/timeline/element/insert-element.ts",
);

function repeatDependentHistory({ fixture, original, first, committed }) {
	for (let index = 0; index < 3; index += 1) {
		fixture.manager.undo();
		assert.deepEqual(fixture.read(), first);
		fixture.manager.undo();
		assert.deepEqual(fixture.read(), original);
		fixture.manager.redo();
		assert.deepEqual(fixture.read(), first);
		fixture.manager.redo();
		assert.deepEqual(fixture.read(), committed);
	}
}

for (const propertyPath of ["volume", "transform.positionX", "opacity"]) {
	test(`new ${propertyPath} keyframe without an explicit ID retains a dependent actual retime after Undo twice / Redo twice`, () => {
		const fixture = environment();
		const original = fixture.read();
		fixture.manager.execute({
			command: new UpsertKeyframeCommand({
				trackId: "main",
				elementId: "picture",
				propertyPath,
				time: 240000,
				value: 0.5,
			}),
		});
		const first = fixture.read();
		const keyframe = first.main.elements[0].animations[propertyPath].keys.find(
			(key) => key.time === 240000,
		);
		assert.ok(keyframe);
		fixture.manager.execute({
			command: new RetimeKeyframeCommand({
				trackId: "main",
				elementId: "picture",
				propertyPath,
				keyframeId: keyframe.id,
				nextTime: 360000,
			}),
		});
		const committed = fixture.read();
		assert.equal(
			committed.main.elements[0].animations[propertyPath].keys.find(
				(key) => key.id === keyframe.id,
			).time,
			360000,
		);
		repeatDependentHistory({ fixture, original, first, committed });
	});
}
test("new numeric effect-parameter keyframe without an explicit ID retains a dependent actual retime", () => {
	const original = initialTracks();
	original.main.elements[0].effects = [
		{ id: "owned-effect", type: "brightness", params: { amount: 0 } },
	];
	const fixture = environment(original);
	const propertyPath = "effects.owned-effect.params.amount";
	fixture.manager.execute({
		command: new UpsertEffectParamKeyframeCommand({
			trackId: "main",
			elementId: "picture",
			effectId: "owned-effect",
			paramKey: "amount",
			time: 240000,
			value: 0.5,
		}),
	});
	const keyframe =
		fixture.read().main.elements[0].animations[propertyPath].keys[0];
	const first = fixture.read();
	fixture.manager.execute({
		command: new RetimeKeyframeCommand({
			trackId: "main",
			elementId: "picture",
			propertyPath,
			keyframeId: keyframe.id,
			nextTime: 360000,
		}),
	});
	const committed = fixture.read();
	assert.equal(
		committed.main.elements[0].animations[propertyPath].keys[0].time,
		360000,
	);
	repeatDependentHistory({ fixture, original, first, committed });
});
for (const ripple of [false, true]) {
	test(`moving to a newly planned track is already identity-stable with Ripple ${ripple ? "on" : "off"}`, () => {
		const original = initialTracks();
		const fixture = environment(original);
		fixture.manager.isRippleEnabled = ripple;
		fixture.manager.execute({
			command: new MoveElementCommand({
				moves: [
					{
						sourceTrackId: "main",
						targetTrackId: "planned-track",
						elementId: "picture",
						newStartTime: 120000,
					},
				],
				createTracks: [{ id: "planned-track", type: "video", index: 0 }],
			}),
		});
		const before = fixture.read();
		const selection = fixture.selected();
		assert.equal(before.overlay[0].id, "planned-track");
		assert.deepEqual(selection, [
			{ trackId: "planned-track", elementId: "picture" },
		]);
		const after = structuredClone(before);
		after.overlay[0].elements[0].params["transform.positionX"] = 80;
		fixture.manager.execute({
			command: new TracksSnapshotCommand({ before, after }),
		});
		for (let index = 0; index < 3; index += 1) {
			fixture.manager.undo();
			assert.deepEqual(fixture.read(), before);
			fixture.manager.undo();
			assert.deepEqual(fixture.read(), original);
			fixture.manager.redo();
			assert.deepEqual(fixture.read(), before);
			fixture.manager.redo();
			assert.deepEqual(fixture.read(), after);
			assert.deepEqual(fixture.selected(), selection);
			assert.equal(selectedTarget(fixture).params["transform.positionX"], 80);
		}
		assert.equal(globalThis.__cloneFixture.generatedIds, 0);
	});
}
for (const retainSide of ["both", "right", "left"]) {
	test(`animated split retaining ${retainSide} preserves real split-boundary keyframes and dependent retime`, () => {
		const original = initialTracks();
		original.main.elements[0].animations.volume.keys = [
			scalarKey("volume-start", 0, 0),
			scalarKey("volume-end", 960000, -16),
		];
		const fixture = environment(original);
		fixture.manager.execute({
			command: new SplitElementsCommand({
				elements: [{ trackId: "main", elementId: "picture" }],
				splitTime: 240000,
				retainSide,
			}),
		});
		const split = fixture.read();
		const target =
			retainSide === "left"
				? split.main.elements[0]
				: split.main.elements.at(-1);
		const boundaryTime = retainSide === "left" ? 240000 : 0;
		const boundary = target.animations.volume.keys.find(
			(key) => key.time === boundaryTime,
		);
		assert.ok(
			boundary,
			"The real splitAnimationsAtTime helper must create the cut boundary.",
		);
		assert.ok(!["volume-start", "volume-end"].includes(boundary.id));
		if (retainSide !== "right")
			assert.equal(split.main.elements[0].duration, 240000);
		if (retainSide !== "left") {
			assert.equal(target.startTime, 240000);
			assert.equal(target.trimStart, 240000);
			assert.equal(target.duration, 1200000);
		}
		fixture.manager.execute({
			command: new RetimeKeyframeCommand({
				trackId: "main",
				elementId: target.id,
				propertyPath: "volume",
				keyframeId: boundary.id,
				nextTime: retainSide === "left" ? 180000 : 60000,
			}),
		});
		const committed = fixture.read();
		const edited = committed.main.elements.find(
			(element) => element.id === target.id,
		);
		assert.equal(
			edited.animations.volume.keys.find((key) => key.id === boundary.id).time,
			retainSide === "left" ? 180000 : 60000,
		);
		repeatDependentHistory({ fixture, original, first: split, committed });
	});
}
test("constructor-generated AddTrack identity remains stable through repeated history", () => {
	const original = initialTracks();
	const fixture = environment(original);
	const command = new AddTrackCommand({ type: "text", index: 0 });
	const trackId = command.getTrackId();
	fixture.manager.execute({ command });
	const committed = fixture.read();
	for (let index = 0; index < 3; index += 1) {
		fixture.manager.undo();
		assert.deepEqual(fixture.read(), original);
		fixture.manager.redo();
		assert.deepEqual(fixture.read(), committed);
		assert.equal(fixture.read().overlay[0].id, trackId);
	}
	assert.equal(globalThis.__cloneFixture.generatedIds, 1);
});
test("constructor-generated InsertElement identity in an existing explicit track remains stable", () => {
	const original = initialTracks();
	original.overlay = [
		{ id: "existing-text-track", type: "text", elements: [] },
	];
	const fixture = environment(original);
	const command = new InsertElementCommand({
		element: {
			type: "text",
			name: "Owned text",
			startTime: 0,
			duration: 240000,
			params: { content: "Own your edit" },
		},
		placement: { mode: "explicit", trackId: "existing-text-track" },
	});
	const elementId = command.getElementId();
	fixture.manager.execute({ command });
	const committed = fixture.read();
	fixture.manager.undo();
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), committed);
	assert.equal(fixture.read().overlay[0].elements[0].id, elementId);
});
test("upserting at an existing keyframe time preserves its existing identity", () => {
	const fixture = environment();
	fixture.manager.execute({
		command: new UpsertKeyframeCommand({
			trackId: "main",
			elementId: "picture",
			propertyPath: "volume",
			time: 0,
			value: -6,
		}),
	});
	const committed = fixture.read();
	assert.equal(
		committed.main.elements[0].animations.volume.keys[0].id,
		"source-volume",
	);
	fixture.manager.undo();
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), committed);
});
test("upserting with an explicitly supplied keyframe identity retains a dependent retime", () => {
	const fixture = environment();
	fixture.manager.execute({
		command: new UpsertKeyframeCommand({
			trackId: "main",
			elementId: "picture",
			propertyPath: "volume",
			time: 240000,
			value: -6,
			keyframeId: "planned-keyframe",
		}),
	});
	fixture.manager.execute({
		command: new RetimeKeyframeCommand({
			trackId: "main",
			elementId: "picture",
			propertyPath: "volume",
			keyframeId: "planned-keyframe",
			nextTime: 360000,
		}),
	});
	const committed = fixture.read();
	fixture.manager.undo();
	fixture.manager.undo();
	fixture.manager.redo();
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), committed);
});

test("unavailable keyframe targets and out-of-range splits remain no-ops through repeated history", () => {
	const commands = [
		() =>
			new UpsertKeyframeCommand({
				trackId: "main",
				elementId: "missing",
				propertyPath: "volume",
				time: 0,
				value: -6,
			}),
		() =>
			new UpsertKeyframeCommand({
				trackId: "main",
				elementId: "picture",
				propertyPath: "unavailable",
				time: 0,
				value: -6,
			}),
		() =>
			new UpsertEffectParamKeyframeCommand({
				trackId: "main",
				elementId: "picture",
				effectId: "missing",
				paramKey: "missing",
				time: 0,
				value: 0.5,
			}),
		...[-1, 0, 1440000, 1440001].map(
			(splitTime) => () =>
				new SplitElementsCommand({
					elements: [{ trackId: "main", elementId: "picture" }],
					splitTime,
				}),
		),
	];
	for (const create of commands) {
		const original = initialTracks();
		const fixture = environment(original);
		const selection = fixture.selected();
		fixture.manager.execute({ command: create() });
		assert.deepEqual(fixture.read(), original);
		for (let index = 0; index < 3; index += 1) {
			fixture.manager.undo();
			assert.deepEqual(fixture.read(), original);
			fixture.manager.redo();
			assert.deepEqual(fixture.read(), original);
			assert.deepEqual(fixture.selected(), selection);
		}
		assert.equal(globalThis.__cloneFixture.generatedIds, 0);
	}
});
