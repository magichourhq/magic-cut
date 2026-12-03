import assert from "node:assert/strict";
import { test } from "node:test";
import {
	load,
	environment,
	initialTracks,
	allTracks,
	selectedTarget,
	element,
} from "./command-identity-fixture.mjs";

const { DuplicateElementsCommand } = await load(
	"commands/timeline/element/duplicate-elements.ts",
);
const { PasteCommand } = await load("commands/timeline/clipboard/paste.ts");
const { ToggleSourceAudioSeparationCommand } = await load(
	"commands/timeline/element/toggle-source-audio-separation.ts",
);
const { PasteKeyframesCommand } = await load(
	"commands/timeline/clipboard/paste-keyframes.ts",
);
const { RetimeKeyframeCommand } = await load(
	"commands/timeline/element/keyframes/retime-keyframe.ts",
);
const { UpsertKeyframeCommand } = await load(
	"commands/timeline/element/keyframes/upsert-keyframe.ts",
);
const { InsertElementCommand } = await load(
	"commands/timeline/element/insert-element.ts",
);
const { AddTrackCommand } = await load("commands/timeline/track/add-track.ts");
const { BatchCommand } = await load("commands/batch-command.ts");
const { TracksSnapshotCommand } = await load(
	"commands/timeline/tracks-snapshot.ts",
);

function cloneCommand(kind, tracks) {
	if (kind === "duplicate")
		return new DuplicateElementsCommand({
			elements: [{ trackId: "main", elementId: "picture" }],
		});
	const { id, ...copied } = tracks.main.elements[0];
	return new PasteCommand({
		time: 0,
		clipboardItems: [{ trackId: "main", trackType: "video", element: copied }],
	});
}

for (const kind of ["duplicate", "paste"]) {
	for (const ripple of [false, true]) {
		test(`${kind} replays exact element, placement-track and cloned-keyframe identities with Ripple ${ripple ? "on" : "off"}`, () => {
			const original = initialTracks();
			const { manager, read, selected } = environment(original);
			manager.isRippleEnabled = ripple;
			const command = cloneCommand(kind, original);
			manager.execute({ command });
			const committed = read();
			const selection = selected();
			assert.equal(committed.overlay.length, 1);
			assert.notEqual(
				committed.overlay[0].elements[0].animations.volume.keys[0].id,
				"source-volume",
			);
			const generated = globalThis.__cloneFixture.generatedIds;
			for (let index = 0; index < 3; index += 1) {
				manager.undo();
				assert.deepEqual(read(), original);
				manager.redo();
				assert.deepEqual(read(), committed);
				assert.deepEqual(selected(), selection);
			}
			assert.equal(globalThis.__cloneFixture.generatedIds, generated);
		});
	}
	test(`${kind} then actual property snapshot retains a valid selected inspector target after Undo twice / Redo twice`, () => {
		const original = initialTracks();
		const fixture = environment(original);
		fixture.manager.execute({ command: cloneCommand(kind, original) });
		const before = fixture.read();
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
			assert.ok(
				selectedTarget(fixture),
				"The selected reference must still resolve after the dependent property snapshot replays.",
			);
			assert.equal(selectedTarget(fixture).params["transform.positionX"], 80);
		}
	});
	test(`${kind} then actual cloned-keyframe retiming preserves the cached baseline and dependent edit`, () => {
		const original = initialTracks();
		const fixture = environment(original);
		fixture.manager.execute({ command: cloneCommand(kind, original) });
		const baseline = fixture.read();
		const reference = fixture.selected()[0];
		const clonedKeyframe = selectedTarget(fixture).animations.volume.keys[0];
		fixture.manager.execute({
			command: new RetimeKeyframeCommand({
				...reference,
				propertyPath: "volume",
				keyframeId: clonedKeyframe.id,
				nextTime: 240000,
			}),
		});
		const committed = fixture.read();
		assert.equal(
			selectedTarget(fixture).animations.volume.keys[0].time,
			240000,
		);
		assert.deepEqual(committed.main, original.main);
		for (let index = 0; index < 3; index += 1) {
			fixture.manager.undo();
			assert.deepEqual(fixture.read(), baseline);
			fixture.manager.undo();
			assert.deepEqual(fixture.read(), original);
			fixture.manager.redo();
			assert.deepEqual(fixture.read(), baseline);
			fixture.manager.redo();
			assert.deepEqual(fixture.read(), committed);
		}
	});
}
test("audio extraction then an actual audio-keyframe edit survives Undo twice / Redo twice with the same audio track, clip and cloned volume key", () => {
	const original = initialTracks();
	const fixture = environment(original);
	fixture.manager.execute({
		command: new ToggleSourceAudioSeparationCommand({
			trackId: "main",
			elementId: "picture",
		}),
	});
	const extracted = fixture.read();
	const audioTrack = extracted.audio[0];
	const audio = audioTrack.elements[0];
	assert.equal(extracted.main.elements[0].isSourceAudioEnabled, false);
	assert.notEqual(audio.animations.volume.keys[0].id, "source-volume");
	fixture.manager.execute({
		command: new UpsertKeyframeCommand({
			trackId: audioTrack.id,
			elementId: audio.id,
			propertyPath: "volume",
			time: 240000,
			value: -8,
			keyframeId: "dependent-volume-edit",
		}),
	});
	const committed = fixture.read();
	assert.equal(
		committed.audio[0].elements[0].animations.volume.keys.find(
			(key) => key.id === "dependent-volume-edit",
		).value,
		-8,
	);
	fixture.manager.undo();
	fixture.manager.undo();
	assert.deepEqual(fixture.read(), original);
	fixture.manager.redo();
	const replayedExtraction = fixture.read();
	fixture.manager.redo();
	assert.equal(
		fixture
			.read()
			.audio[0].elements[0].animations.volume.keys.find(
				(key) => key.id === "dependent-volume-edit",
			)?.value,
		-8,
		"Redo must not silently discard the dependent audio-volume keyframe edit.",
	);
	assert.deepEqual(fixture.read(), committed);
	assert.deepEqual(replayedExtraction, extracted);
});
test("pasted keyframe then actual keyframe retiming survives Undo twice / Redo twice without losing the dependent edit", () => {
	const fixture = environment();
	fixture.manager.execute({
		command: new PasteKeyframesCommand({
			trackId: "main",
			elementId: "picture",
			time: 240000,
			clipboardItems: [
				{
					propertyPath: "volume",
					timeOffset: 0,
					value: -6,
					interpolation: "linear",
					curvePatches: [],
				},
			],
		}),
	});
	const pasted = fixture.read();
	const pastedKey = pasted.main.elements[0].animations.volume.keys.find(
		(key) => key.time === 240000,
	);
	assert.ok(pastedKey);
	fixture.manager.execute({
		command: new RetimeKeyframeCommand({
			trackId: "main",
			elementId: "picture",
			propertyPath: "volume",
			keyframeId: pastedKey.id,
			nextTime: 360000,
		}),
	});
	const committed = fixture.read();
	assert.equal(
		committed.main.elements[0].animations.volume.keys.find(
			(key) => key.id === pastedKey.id,
		).time,
		360000,
	);
	fixture.manager.undo();
	fixture.manager.undo();
	fixture.manager.redo();
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), committed);
});
test("auto-placed ordinary text then actual property snapshot retains its generated track identity and inspector target", () => {
	const fixture = environment();
	const command = new InsertElementCommand({
		element: {
			type: "text",
			name: "Owned text",
			startTime: 0,
			duration: 360000,
			params: { content: "Own your edit", "transform.positionX": 0 },
		},
		placement: { mode: "auto", trackType: "text" },
	});
	fixture.manager.execute({ command });
	const before = fixture.read();
	const trackId = command.getTrackId();
	const elementId = command.getElementId();
	assert.equal(before.overlay[0].id, trackId);
	assert.equal(before.overlay[0].elements[0].id, elementId);
	const after = structuredClone(before);
	after.overlay[0].elements[0].params["transform.positionX"] = 80;
	fixture.manager.execute({
		command: new TracksSnapshotCommand({ before, after }),
	});
	fixture.manager.undo();
	fixture.manager.undo();
	fixture.manager.redo();
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), after);
	assert.ok(
		selectedTarget(fixture),
		"The selected inserted text must still resolve after replaying the property snapshot.",
	);
	assert.equal(command.getTrackId(), trackId);
});
test("caption-style new-track BatchCommand preserves every caption, track and selected inspector reference after dependent history", () => {
	const original = initialTracks();
	const fixture = environment(original);
	const addTrack = new AddTrackCommand({ type: "text", index: 0 });
	const trackId = addTrack.getTrackId();
	const inserts = [0, 1].map(
		(index) =>
			new InsertElementCommand({
				element: {
					type: "text",
					name: `Caption ${index + 1}`,
					startTime: index * 240000,
					duration: 240000,
					params: {
						content: `Owned caption ${index + 1}`,
						"transform.positionX": 0,
					},
				},
				placement: { mode: "explicit", trackId },
			}),
	);
	fixture.manager.execute({
		command: new BatchCommand([addTrack, ...inserts]),
	});
	const before = fixture.read();
	const selection = fixture.selected();
	assert.equal(before.overlay[0].elements.length, 2);
	assert.deepEqual(selection, [
		{ trackId, elementId: inserts[1].getElementId() },
	]);
	const after = structuredClone(before);
	after.overlay[0].elements[1].params["transform.positionX"] = 80;
	fixture.manager.execute({
		command: new TracksSnapshotCommand({ before, after }),
	});
	fixture.manager.undo();
	fixture.manager.undo();
	assert.deepEqual(fixture.read(), original);
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), before);
	assert.deepEqual(fixture.selected(), selection);
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), after);
	assert.deepEqual(fixture.selected(), selection);
	assert.equal(selectedTarget(fixture).params["transform.positionX"], 80);
});
test("first visual insert preserves the chosen canvas and does not replay canvas/FPS side effects on redo", () => {
	const original = initialTracks();
	original.main.elements = [];
	const fixture = environment(original);
	fixture.editor.media.getAssets = () => [
		{
			id: "owned-source",
			type: "video",
			hasAudio: true,
			width: 640,
			height: 360,
			fps: 24,
		},
	];
	const { id, ...inserted } = element();
	fixture.manager.execute({
		command: new InsertElementCommand({
			element: inserted,
			placement: { mode: "auto", trackType: "video" },
		}),
	});
	const committed = fixture.read();
	const selection = fixture.selected();
	assert.deepEqual(fixture.settings.canvasSize, { width: 1080, height: 1920 });
	assert.deepEqual(fixture.settings.originalCanvasSize, {
		width: 640,
		height: 360,
	});
	assert.deepEqual(fixture.settings.fps, { numerator: 24, denominator: 1 });
	assert.equal(fixture.settingUpdates.length, 2);
	fixture.manager.undo();
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), committed);
	assert.deepEqual(fixture.selected(), selection);
	assert.equal(
		fixture.settingUpdates.length,
		2,
		"Redo only restores the first applied edit, not first-insert project settings side effects.",
	);
});
test("recovering previously extracted source audio preserves the original recover behavior through undo/redo", () => {
	const original = initialTracks();
	original.main.elements[0].isSourceAudioEnabled = false;
	const fixture = environment(original);
	fixture.manager.execute({
		command: new ToggleSourceAudioSeparationCommand({
			trackId: "main",
			elementId: "picture",
		}),
	});
	const recovered = fixture.read();
	assert.equal(recovered.main.elements[0].isSourceAudioEnabled, true);
	assert.equal(recovered.audio.length, 0);
	fixture.manager.undo();
	assert.deepEqual(fixture.read(), original);
	fixture.manager.redo();
	assert.deepEqual(fixture.read(), recovered);
	assert.equal(globalThis.__cloneFixture.generatedIds, 0);
});
test("empty duplicate/paste/keyframe paste and unavailable source-audio remain no-ops through undo/redo", () => {
	for (const command of [
		new DuplicateElementsCommand({ elements: [] }),
		new PasteCommand({ time: 0, clipboardItems: [] }),
		new PasteKeyframesCommand({
			trackId: "main",
			elementId: "picture",
			time: 0,
			clipboardItems: [],
		}),
		new ToggleSourceAudioSeparationCommand({
			trackId: "missing",
			elementId: "missing",
		}),
	]) {
		const original = initialTracks();
		const fixture = environment(original);
		const selected = fixture.selected();
		fixture.manager.execute({ command });
		assert.deepEqual(fixture.read(), original);
		fixture.manager.undo();
		fixture.manager.redo();
		assert.deepEqual(fixture.read(), original);
		assert.deepEqual(fixture.selected(), selected);
		assert.equal(globalThis.__cloneFixture.generatedIds, 0);
	}
});
