import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { analyzeAvEvents } from "./av-sync-analysis.mjs";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const output = resolve(repository, "examples/owned-sources");
const sampleRate = 48000;
const duration = 3;
const eventTimes = [0.5, 1.5, 2.5];
const clickDuration = 0.03;
const pcm = Buffer.alloc(sampleRate * duration * 2);
for (const eventTime of eventTimes) {
	for (let index = 0; index < sampleRate * clickDuration; index += 1) {
		const amplitude = 0.7 * Math.sin((2 * Math.PI * 1000 * index) / sampleRate);
		pcm.writeInt16LE(
			Math.round(amplitude * 32767),
			(Math.round(eventTime * sampleRate) + index) * 2,
		);
	}
}
const header = Buffer.alloc(44);
header.write("RIFF", 0);
header.writeUInt32LE(pcm.length + 36, 4);
header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(sampleRate, 24);
header.writeUInt32LE(sampleRate * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write("data", 36);
header.writeUInt32LE(pcm.length, 40);
await mkdir(output, { recursive: true });
const audioPath = resolve(output, "av-sync-events.wav");
const videoPath = resolve(output, "av-sync-events.mp4");
await writeFile(audioPath, Buffer.concat([header, pcm]));
const argumentsList = [
	"-v",
	"error",
	"-y",
	"-f",
	"lavfi",
	"-i",
	"color=c=black:s=1080x1920:r=30:d=3",
	"-i",
	audioPath,
	"-vf",
	"drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='eq(n,15)+eq(n,45)+eq(n,75)'",
	"-t",
	"3",
	"-c:v",
	"libx264",
	"-preset",
	"fast",
	"-crf",
	"18",
	"-pix_fmt",
	"yuv420p",
	"-threads",
	"2",
	"-c:a",
	"aac",
	"-ar",
	"48000",
	"-b:a",
	"192k",
	"-movflags",
	"+faststart",
	videoPath,
];
await execute("ffmpeg", argumentsList);
const actual = await analyzeAvEvents(videoPath);
assert.deepEqual(
	actual.whiteFrames.map((frame) => frame.index),
	[15, 45, 75],
);
assert.equal(actual.audioOnsets.length, 3);
assert.ok(
	actual.audioMinusVideoSeconds.every((offset) => Math.abs(offset) <= 1 / 30),
);
const provenance = {
	createdAt: new Date().toISOString(),
	ownership:
		"Original procedural A/V sync test created for Magic Cut. Black frames, white flashes and a locally synthesized sine-wave click. No external/customer media, speech, paid API, model or proprietary assets.",
	license: "CC0-1.0",
	synthetic: true,
	frameDimensions: { width: 1080, height: 1920 },
	fps: 30,
	durationSeconds: duration,
	whiteFlashFrameIndices: [15, 45, 75],
	eventTimesSeconds: eventTimes,
	audio: {
		sampleRate,
		channels: 1,
		sourcePcmBits: 16,
		clickFrequencyHz: 1000,
		clickDurationSeconds: clickDuration,
		clickPeakAmplitude: 0.7,
		inputMp4Codec: "AAC",
	},
	generator: "apps/local/scripts/make-av-sync-fixture.mjs",
	ffmpegVersion: (await execute("ffmpeg", ["-version"])).stdout.split("\n")[0],
	ffmpegArguments: argumentsList,
	files: await Promise.all(
		[audioPath, videoPath].map(async (filename) => {
			const bytes = await readFile(filename);
			return {
				filename,
				bytes: bytes.length,
				sha256: createHash("sha256").update(bytes).digest("hex"),
			};
		}),
	),
	sourceIndependentAnalysis: actual,
};
await writeFile(
	resolve(output, "av-sync-events-provenance.json"),
	`${JSON.stringify(provenance, null, 2)}\n`,
);
console.log(JSON.stringify(provenance, null, 2));
