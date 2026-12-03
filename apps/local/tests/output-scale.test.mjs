import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(
	new URL(
		"../../web/src/services/renderer/compositor/output-scale.ts",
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
const { scaleFrameForOutput } = await import(
	`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);

function fixture() {
	return {
		width: 1080,
		height: 1920,
		clear: { color: [0, 0, 0, 1] },
		items: [
			{
				type: "layer",
				textureId: "owned",
				opacity: 0.8,
				blendMode: "normal",
				effectPassGroups: [],
				transform: {
					centerX: 620,
					centerY: 840,
					width: 1350,
					height: 2400,
					rotationDegrees: 23,
					flipX: true,
					flipY: false,
				},
				mask: { textureId: "mask", feather: 24, inverted: true },
			},
		],
	};
}

test("half output scales only final pixel coordinates and mask feather without mutating logical descriptors", () => {
	const frame = fixture();
	const before = structuredClone(frame);
	const result = scaleFrameForOutput({ frame, outputScale: 0.5 });
	assert.deepEqual(frame, before);
	assert.notEqual(result, frame);
	assert.notEqual(result.items[0], frame.items[0]);
	assert.notEqual(result.items[0].transform, frame.items[0].transform);
	assert.equal(result.width, 540);
	assert.equal(result.height, 960);
	assert.deepEqual(result.items[0].transform, {
		centerX: 310,
		centerY: 420,
		width: 675,
		height: 1200,
		rotationDegrees: 23,
		flipX: true,
		flipY: false,
	});
	assert.deepEqual(result.items[0].mask, {
		textureId: "mask",
		feather: 12,
		inverted: true,
	});
	assert.equal(result.items[0].textureId, "owned");
	assert.equal(result.items[0].opacity, 0.8);
});

test("full output keeps the existing descriptor unchanged", () => {
	const frame = fixture();
	assert.equal(scaleFrameForOutput({ frame, outputScale: 1 }), frame);
});

test("layer and scene effects fall back to native output rather than changing shader units", () => {
	for (const effect of [
		{
			type: "sceneEffect",
			effectPassGroups: [[{ shader: "blur", uniforms: {} }]],
		},
		{
			...fixture().items[0],
			effectPassGroups: [[{ shader: "blur", uniforms: {} }]],
		},
	]) {
		const frame = fixture();
		frame.items.push(effect);
		assert.equal(scaleFrameForOutput({ frame, outputScale: 0.5 }), frame);
	}
});

test("unmasked layers remain unmasked and output dimensions stay positive integers", () => {
	const frame = fixture();
	frame.width = 1;
	frame.height = 3;
	frame.items[0].mask = null;
	const result = scaleFrameForOutput({ frame, outputScale: 0.5 });
	assert.equal(result.width, 1);
	assert.equal(result.height, 2);
	assert.equal(result.items[0].mask, null);
});
