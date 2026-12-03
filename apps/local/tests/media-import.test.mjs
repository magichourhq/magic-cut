import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(
	new URL("../../web/src/media/processing.ts", import.meta.url),
	"utf8",
);
const javascript = ts.transpileModule(source, {
	compilerOptions: {
		module: ts.ModuleKind.CommonJS,
		target: ts.ScriptTarget.ES2022,
	},
}).outputText;

function harness(results) {
	const errors = [];
	const created = [];
	const revoked = [];
	const exports = {};
	const modules = {
		sonner: {
			toast: { error: (...arguments_) => errors.push(arguments_) },
		},
		"@/media/media-utils": {
			getMediaTypeFromFile: ({ file }) =>
				file.type.startsWith("video/") ? "video" : null,
		},
		"@/services/storage/quota": { formatStorageBytes: () => "1 KiB" },
		"@/services/storage/service": {
			storageService: { canStoreFile: async () => ({ canStore: true }) },
		},
		"./mediabunny": {
			readVideoFile: async ({ file }) => {
				const result = results[file.name];
				if (result instanceof Error) throw result;
				return result;
			},
		},
		"./thumbnail": {},
	};
	new Function("require", "exports", "URL", "console", javascript)(
		(name) => {
			assert.ok(name in modules, `Unexpected dependency ${name}`);
			return modules[name];
		},
		exports,
		{
			createObjectURL: (file) => {
				const url = `blob:${file.name}`;
				created.push(url);
				return url;
			},
			revokeObjectURL: (url) => revoked.push(url),
		},
		{ error() {} },
	);
	return { ...exports, errors, created, revoked };
}

const validVideo = {
	duration: 2,
	width: 720,
	height: 1280,
	fps: 29.97,
	hasAudio: false,
	codec: "avc",
	canDecode: true,
	thumbnailUrl: "data:image/png;base64,test",
};
const file = (name) =>
	new File(["owned test fixture"], name, { type: "video/mp4" });

test("supported video import retains usable metadata and original source", async () => {
	const runtime = harness({ "valid.mp4": validVideo });
	const original = file("valid.mp4");
	const assets = await runtime.processMediaAssets({ files: [original] });
	assert.equal(assets.length, 1);
	assert.equal(assets[0].file, original);
	assert.equal(assets[0].fps, 30);
	assert.equal(assets[0].duration, 2);
	assert.deepEqual(runtime.revoked, []);
});

test("unsupported video is rejected rather than becoming a black export candidate", async () => {
	const runtime = harness({
		"unsupported.mp4": { ...validVideo, codec: "hevc", canDecode: false },
	});
	const assets = await runtime.processMediaAssets({
		files: [file("unsupported.mp4")],
	});
	assert.equal(assets.length, 0);
	assert.match(JSON.stringify(runtime.errors), /H.264/);
	assert.deepEqual(runtime.revoked, ["blob:unsupported.mp4"]);
});

test("failed media parsing is rejected while the next valid file imports", async () => {
	const runtime = harness({
		"corrupt.mp4": new Error("Invalid container header"),
		"valid.mp4": validVideo,
	});
	const assets = await runtime.processMediaAssets({
		files: [file("corrupt.mp4"), file("valid.mp4")],
	});
	assert.equal(assets.length, 1);
	assert.equal(assets[0].name, "valid.mp4");
	assert.match(JSON.stringify(runtime.errors), /Invalid container header/);
	assert.deepEqual(runtime.revoked, ["blob:corrupt.mp4"]);
});

test("non-finite duration or invalid dimensions never reach the timeline", async () => {
	for (const invalid of [
		{ duration: Number.NaN },
		{ duration: Infinity },
		{ duration: 0 },
		{ width: 0 },
		{ height: Number.NaN },
	]) {
		const runtime = harness({ "invalid.mp4": { ...validVideo, ...invalid } });
		const assets = await runtime.processMediaAssets({
			files: [file("invalid.mp4")],
		});
		assert.equal(assets.length, 0, JSON.stringify(invalid));
		assert.deepEqual(runtime.revoked, ["blob:invalid.mp4"]);
	}
});
