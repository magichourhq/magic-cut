import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const fixtureModule = `
export class BlurBackgroundNode {}
export class ColorNode {}
export class EffectLayerNode {}
export class GraphicNode {}
export class ImageNode {}
export class RootNode {}
export class StickerNode {}
export class TextNode {}
export class VideoNode {}
export const DEFAULT_GRAPHIC_SOURCE_SIZE = 512;
export const drawCssBackground = () => {};
export const getMaskDefinition = () => {};
export const incrementCounter = () => {};
export const createCanvasSurface = () => {};
export const renderTextToContext = () => {};
`;
const fixtureUrl = `data:text/javascript;base64,${Buffer.from(fixtureModule).toString("base64")}`;
const source = await readFile(
	new URL(
		"../../web/src/services/renderer/compositor/frame-descriptor.ts",
		import.meta.url,
	),
	"utf8",
);
const javascript = ts
	.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.ESNext,
			target: ts.ScriptTarget.ES2022,
		},
	})
	.outputText.replace(/from "[^"]+"/g, `from ${JSON.stringify(fixtureUrl)}`);
const { buildFrameDescriptor } = await import(
	`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);
const { BlurBackgroundNode } = await import(fixtureUrl);

async function texture(source, frameTimestamp) {
	const node = new BlurBackgroundNode();
	node.resolved = {
		backdropSource: { source, frameTimestamp, width: 720, height: 1280 },
		passes: [],
	};
	return (
		await buildFrameDescriptor({
			node,
			renderer: { width: 1080, height: 1920 },
		})
	).textures[0];
}

test("a reused mutable video canvas invalidates the actual backdrop texture hash when decoded frame time changes", async () => {
	const source = {};
	const first = await texture(source, 0.5);
	const second = await texture(source, 3.5);
	assert.notEqual(first.contentHash, second.contentHash);
	assert.equal(first.width, 1080);
	assert.equal(first.height, 1920);
});

test("the same decoded frame keeps the derived backdrop cache reusable", async () => {
	const source = {};
	assert.equal(
		(await texture(source, 0.5)).contentHash,
		(await texture(source, 0.5)).contentHash,
	);
});

test("static images retain reference-identity caching without a video timestamp", async () => {
	const source = {};
	assert.equal(
		(await texture(source)).contentHash,
		(await texture(source)).contentHash,
	);
	assert.notEqual(
		(await texture(source)).contentHash,
		(await texture({})).contentHash,
	);
});
