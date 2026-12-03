import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

globalThis.__videoCacheFixture = { inputs: [], trackGate: null };
const backend = `
export const ALL_FORMATS = [];
export class BlobSource { constructor(file) { this.file = file; } }
export class Input {
  constructor(options) { this.options = options; this.disposed = false; globalThis.__videoCacheFixture.inputs.push(this); }
  async getPrimaryVideoTrack() { await globalThis.__videoCacheFixture.trackGate; return { owner: this, canDecode: async () => true }; }
  dispose() { this.disposed = true; }
}
export class CanvasSink {
  constructor(track) { this.track = track; }
  async *canvases(time) {
    for (let index = 0; index < 3; index += 1) yield { timestamp: time + index / 30, duration: 1 / 30, canvas: { owner: this.track.owner, sourceTime: time + index / 30 } };
  }
}`;
const backendUrl = `data:text/javascript;base64,${Buffer.from(backend).toString("base64")}`;
const source = await readFile(
	new URL("../../web/src/services/video-cache/service.ts", import.meta.url),
	"utf8",
);
const javascript = ts
	.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.ESNext,
			target: ts.ScriptTarget.ES2022,
		},
	})
	.outputText.replace('"mediabunny"', JSON.stringify(backendUrl));
const { VideoCache } = await import(
	`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);

test("one asset can resolve simultaneous distinct-time clip instances without cancellation or canvas alias", async () => {
	globalThis.__videoCacheFixture.inputs = [];
	const cache = new VideoCache();
	const file = new Blob(["owned video fixture"]);
	const [left, right] = await Promise.all([
		cache.getFrameAt({
			mediaId: "asset",
			instanceId: "left:visual",
			file,
			time: 0.5,
		}),
		cache.getFrameAt({
			mediaId: "asset",
			instanceId: "right:visual",
			file,
			time: 3.5,
		}),
	]);
	assert.equal(left.timestamp, 0.5);
	assert.equal(right.timestamp, 3.5);
	assert.notEqual(left.canvas, right.canvas);
	assert.equal(cache.getStats().totalSinks, 2);
	assert.ok(
		globalThis.__videoCacheFixture.inputs.every(
			(input) => input.options.source.file === file,
		),
	);
	cache.clearAll();
});

test("asset-wide clearing releases every clip/role sink without touching another source", async () => {
	globalThis.__videoCacheFixture.inputs = [];
	const cache = new VideoCache();
	const file = new Blob(["owned video fixture"]);
	const first = await cache.getFrameAt({
		mediaId: "asset",
		instanceId: "clip:visual",
		file,
		time: 0.5,
	});
	const second = await cache.getFrameAt({
		mediaId: "asset",
		instanceId: "clip:backdrop",
		file,
		time: 0.5,
	});
	const other = await cache.getFrameAt({
		mediaId: "other",
		instanceId: "clip:visual",
		file,
		time: 0.5,
	});
	cache.clearVideo({ mediaId: "asset" });
	assert.equal(cache.getStats().totalSinks, 1);
	assert.equal(first.canvas.owner.disposed, true);
	assert.equal(second.canvas.owner.disposed, true);
	assert.equal(other.canvas.owner.disposed, false);
	cache.clearAll();
	assert.equal(other.canvas.owner.disposed, true);
	assert.equal(cache.getStats().totalSinks, 0);
});

test("clearing an asset while decode initialization is pending cannot resurrect its sink", async () => {
	globalThis.__videoCacheFixture.inputs = [];
	let release;
	globalThis.__videoCacheFixture.trackGate = new Promise(
		(resolve) => (release = resolve),
	);
	const cache = new VideoCache();
	const file = new Blob(["owned video fixture"]);
	const pending = cache.getFrameAt({
		mediaId: "asset",
		instanceId: "clip:visual",
		file,
		time: 0.5,
	});
	cache.clearVideo({ mediaId: "asset" });
	release();
	assert.equal(await pending, null);
	assert.equal(cache.getStats().totalSinks, 0);
	assert.ok(
		globalThis.__videoCacheFixture.inputs.every((input) => input.disposed),
	);
	globalThis.__videoCacheFixture.trackGate = null;
});

test("ordinary sequential asset lookups keep the existing shared sink default", async () => {
	const cache = new VideoCache();
	const file = new Blob(["owned video fixture"]);
	const first = await cache.getFrameAt({ mediaId: "asset", file, time: 0.5 });
	const second = await cache.getFrameAt({ mediaId: "asset", file, time: 3.5 });
	assert.equal(first.timestamp, 0.5);
	assert.equal(second.timestamp, 3.5);
	assert.equal(cache.getStats().totalSinks, 1);
	cache.clearAll();
});
