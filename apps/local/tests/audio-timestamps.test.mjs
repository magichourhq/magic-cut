import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const paths = {
	audio: "../../web/src/media/audio.ts",
	manager: "../../web/src/core/managers/audio-manager.ts",
	adapter: "../../web/src/media/decode-media-audio.ts",
};
const sources = {};
for (const [name, path] of Object.entries(paths))
	sources[name] = await readFile(new URL(path, import.meta.url), "utf8").catch(
		(error) => {
			if (name === "adapter" && error.code === "ENOENT") return null;
			throw error;
		},
	);

function makeBuffer(channels, length, sampleRate) {
	const data = Array.from({ length: channels }, () => new Float32Array(length));
	return {
		numberOfChannels: channels,
		length,
		sampleRate,
		duration: length / sampleRate,
		getChannelData: (index) => data[index],
		copyToChannel: (input, index) => data[index].set(input),
	};
}

function harness(chunks, sampleRate = 48000) {
	const starts = [];
	let disposed = 0;
	let inputs = 0;
	class OfflineAudioContext {
		constructor(channels, length, rate) {
			this.result = makeBuffer(channels, length, rate);
			this.nodes = [];
			this.destination = {};
		}
		createBufferSource() {
			const node = {
				buffer: null,
				connect() {},
				start: (when = 0, offset = 0) => {
					starts.push({ when, offset });
					this.nodes.push({ node, when, offset });
				},
			};
			return node;
		}
		async startRendering() {
			for (const { node, when, offset } of this.nodes)
				for (
					let channel = 0;
					channel < this.result.numberOfChannels;
					channel++
				) {
					const target = this.result.getChannelData(channel);
					const source = node.buffer.getChannelData(
						Math.min(channel, node.buffer.numberOfChannels - 1),
					);
					for (
						let index = Math.ceil(when * this.result.sampleRate);
						index < target.length;
						index++
					) {
						const sourceIndex =
							(index / this.result.sampleRate - when + offset) *
							node.buffer.sampleRate;
						if (sourceIndex >= source.length) break;
						target[index] += source[Math.floor(sourceIndex)] ?? 0;
					}
				}
			return this.result;
		}
	}
	const context = {
		sampleRate,
		createBuffer: makeBuffer,
		decodeAudioData: async () => chunks[0].buffer,
	};
	const modules = {
		"@/retime/rate": { shouldMaintainPitch: () => false },
		"@/media/audio-mastering": {
			applyAudioMasteringToBuffer: async ({ audioBuffer }) => audioBuffer,
		},
		"@/timeline/audio-state": {
			hasAnimatedVolume: () => false,
			isElementMuted: ({ element }) => element.params.muted === true,
			resolveEffectiveAudioGain: () => 1,
		},
		"@/timeline/audio-separation": {
			doesElementHaveEnabledAudio: ({ element, mediaAsset }) =>
				element.type === "audio" || mediaAsset?.hasAudio === true,
		},
		"@/timeline/element-utils": {
			canElementHaveAudio: (element) =>
				["audio", "video"].includes(element.type),
			hasMediaId: (element) => "mediaId" in element,
		},
		"@/timeline": { canTrackHaveAudio: () => true },
		"@/media/media-utils": {
			mediaSupportsAudio: ({ media }) => media.hasAudio === true,
		},
		"@/retime": {
			getSourceTimeAtClipTime: ({ clipTime }) => clipTime,
			renderRetimedBuffer: async ({ sourceBuffer }) => sourceBuffer,
		},
		mediabunny: {
			Input: class {
				constructor() {
					inputs += 1;
				}
				async getPrimaryAudioTrack() {
					return {};
				}
				dispose() {
					disposed += 1;
				}
			},
			ALL_FORMATS: [],
			BlobSource: class {},
			AudioBufferSink: class {
				async *buffers() {
					yield* chunks;
				}
			},
		},
		"@/wasm": { TICKS_PER_SECOND: 120000 },
		"@/media/waveform-summary": { computeRmsBuckets: () => [] },
	};
	const load = (source) => {
		const exports = {};
		const javascript = ts.transpileModule(source, {
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
			},
		}).outputText;
		new Function("require", "exports", "OfflineAudioContext", javascript)(
			(name) => {
				assert.ok(name in modules, `Unexpected dependency ${name}`);
				return modules[name];
			},
			exports,
			OfflineAudioContext,
		);
		return exports;
	};
	if (sources.adapter)
		modules["@/media/decode-media-audio"] = load(sources.adapter);
	const audio = load(sources.audio);
	modules["@/media/audio"] = audio;
	const { AudioManager } = load(sources.manager);
	const manager = Object.create(AudioManager.prototype);
	manager.ensureAudioContext = () => context;
	manager.preparedClipBuffers = new Map();
	manager.decodedBuffers = new Map();
	const element = {
		id: "owned-video",
		type: "video",
		mediaId: "owned-source",
		startTime: 0,
		duration: 240000,
		trimStart: 0,
		trimEnd: 0,
		params: { volume: 0, muted: false },
	};
	const asset = {
		id: "owned-source",
		type: "video",
		hasAudio: true,
		file: new File(["boundary adapter"], "owned.mp4"),
	};
	const exportBuffer = (elementOverride = element, assetOverride = asset) =>
		audio.createTimelineAudioBuffer({
			tracks: {
				overlay: [],
				main: {
					id: "main",
					type: "video",
					muted: false,
					elements: [elementOverride],
				},
				audio: [],
			},
			mediaAssets: [assetOverride],
			duration: 240000,
			audioContext: context,
			sampleRate,
		});
	return {
		exportBuffer,
		preparedBuffer: () =>
			manager.getPreparedClipBuffer({
				clip: {
					id: element.id,
					sourceKey: asset.id,
					file: asset.file,
					startTime: 0,
					duration: 2,
					trimStart: 0,
					trimEnd: 0,
				},
			}),
		starts,
		get disposed() {
			return disposed;
		},
		get inputs() {
			return inputs;
		},
		element,
		asset,
	};
}

function chunk(
	timestamp,
	value = 0.2,
	duration = 0.25,
	sampleRate = 48000,
	channels = 1,
) {
	const buffer = makeBuffer(
		channels,
		Math.round(duration * sampleRate),
		sampleRate,
	);
	for (let channel = 0; channel < channels; channel++)
		buffer.getChannelData(channel).fill(value + channel * 0.1);
	return { timestamp, duration: buffer.duration, buffer };
}

for (const path of ["exportBuffer", "preparedBuffer"]) {
	test(`actual ${path} keeps zero-offset audio unchanged`, async () => {
		const runtime = harness([chunk(0, 0.2)]);
		const output = await runtime[path]();
		assert.equal(
			output.getChannelData(0).findIndex((value) => value > 0.01),
			0,
		);
		assert.ok(Math.abs(output.getChannelData(0)[100] - 0.2) < 1e-6);
		assert.deepEqual(runtime.starts, [{ when: 0, offset: 0 }]);
	});
	test(`actual ${path} preserves leading silence and inter-chunk presentation gaps`, async () => {
		const runtime = harness([chunk(0.5), chunk(1.25, 0.3)]);
		const output = await runtime[path]();
		const data = output.getChannelData(0);
		assert.equal(
			data.findIndex((value) => value > 0.01),
			24000,
		);
		assert.equal(data[48000], 0);
		assert.ok(Math.abs(data[60000] - 0.3) < 1e-6);
		assert.deepEqual(runtime.starts, [
			{ when: 0.5, offset: 0 },
			{ when: 1.25, offset: 0 },
		]);
		assert.equal(runtime.disposed, 1);
	});
	test(`actual ${path} discards only negative priming and retains the source timeline origin`, async () => {
		const first = chunk(-0.25, 0.1, 0.5);
		first.buffer.getChannelData(0).fill(0.4, 12000);
		const runtime = harness([first, chunk(0.5, 0.2)]);
		const output = await runtime[path]();
		assert.ok(Math.abs(output.getChannelData(0)[0] - 0.4) < 1e-6);
		assert.equal(output.getChannelData(0)[16000], 0);
		assert.deepEqual(runtime.starts, [
			{ when: 0, offset: 0.25 },
			{ when: 0.5, offset: 0 },
		]);
	});
	test(`actual ${path} preserves zero-offset stereo and uses output-rate timing for noninteger resampling`, async () => {
		const runtime = harness(
			[chunk(0, 0.2, 0.25, 48000, 2), chunk(0.75, 0.3, 0.25, 48000, 1)],
			44100,
		);
		const output = await runtime[path]();
		assert.equal(output.sampleRate, 44100);
		assert.equal(output.numberOfChannels, 2);
		assert.ok(Math.abs(output.getChannelData(0)[100] - 0.2) < 1e-6);
		assert.ok(Math.abs(output.getChannelData(1)[100] - 0.3) < 1e-6);
		assert.equal(output.getChannelData(0)[22050], 0);
		assert.ok(Math.abs(output.getChannelData(1)[33075] - 0.3) < 1e-6);
		assert.deepEqual(runtime.starts, [
			{ when: 0, offset: 0 },
			{ when: 0.75, offset: 0 },
		]);
	});
}

test("timestamped overlap is mixed at its presentation position and exhausted negative priming is skipped", async () => {
	const runtime = harness([chunk(-1, 0.7), chunk(0, 0.1), chunk(0.125, 0.2)]);
	const output = await runtime.exportBuffer();
	assert.ok(Math.abs(output.getChannelData(0)[9000] - 0.3) < 1e-6);
	assert.deepEqual(runtime.starts, [
		{ when: 0, offset: 0 },
		{ when: 0.125, offset: 0 },
	]);
});

test("empty or entirely negative audio produces no export track and disposes the input", async () => {
	for (const chunks of [[], [chunk(-1)]]) {
		const runtime = harness(chunks);
		assert.equal(await runtime.exportBuffer(), null);
		assert.equal(runtime.disposed, 1);
		assert.deepEqual(runtime.starts, []);
	}
});

test("standalone uploaded audio retains its existing decodeAudioData path", async () => {
	const runtime = harness([chunk(0)]);
	const output = await runtime.exportBuffer(
		{ ...runtime.element, type: "audio", sourceType: "upload" },
		{ ...runtime.asset, type: "audio" },
	);
	assert.ok(output.getChannelData(0)[100] > 0.1);
	assert.equal(runtime.inputs, 0);
});
