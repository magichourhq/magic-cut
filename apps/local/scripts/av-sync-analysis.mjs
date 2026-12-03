import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const execute = promisify(execFile);

export async function analyzeAvEvents(filename) {
	const probe = JSON.parse(
		(
			await execute("ffprobe", [
				"-v",
				"error",
				"-show_entries",
				"stream=codec_name,codec_type,width,height,r_frame_rate,sample_rate,channels,start_time,duration,nb_frames:format=duration",
				"-of",
				"json",
				filename,
			])
		).stdout,
	);
	const timestamps = JSON.parse(
		(
			await execute("ffprobe", [
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_frames",
				"-show_entries",
				"frame=best_effort_timestamp_time",
				"-of",
				"json",
				filename,
			])
		).stdout,
	).frames.map((frame) => Number(frame.best_effort_timestamp_time));
	const video = (
		await execute(
			"ffmpeg",
			[
				"-v",
				"error",
				"-threads",
				"1",
				"-i",
				filename,
				"-map",
				"0:v:0",
				"-vf",
				"scale=16:16:flags=area,format=gray",
				"-fps_mode",
				"passthrough",
				"-f",
				"rawvideo",
				"pipe:1",
			],
			{ encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
		)
	).stdout;
	const whiteFrames = [];
	for (let index = 0; index < video.length / 256; index += 1) {
		let luminance = 0;
		for (let offset = 0; offset < 256; offset += 1)
			luminance += video[index * 256 + offset];
		if (luminance / 256 > 180)
			whiteFrames.push({
				index,
				timeSeconds: timestamps[index],
				meanLuminance: luminance / 256,
			});
	}
	const sampleRate = 48000;
	const audio = (
		await execute(
			"ffmpeg",
			[
				"-v",
				"error",
				"-threads",
				"1",
				"-i",
				filename,
				"-map",
				"0:a:0",
				"-af",
				"aresample=async=1:first_pts=0",
				"-ar",
				String(sampleRate),
				"-ac",
				"1",
				"-f",
				"f32le",
				"pipe:1",
			],
			{ encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
		)
	).stdout;
	const windowSamples = 48;
	const windows = [];
	for (
		let start = 0;
		start + windowSamples <= audio.length / 4;
		start += windowSamples
	) {
		let power = 0;
		for (let offset = 0; offset < windowSamples; offset += 1)
			power += audio.readFloatLE((start + offset) * 4) ** 2;
		windows.push(Math.sqrt(power / windowSamples));
	}
	const peakRms = Math.max(...windows);
	const threshold = peakRms * 0.2;
	const audioOnsets = [];
	let lastActiveTime = -Infinity;
	for (let index = 0; index < windows.length; index += 1) {
		const timeSeconds = (index * windowSamples) / sampleRate;
		if (windows[index] <= threshold) continue;
		if (timeSeconds - lastActiveTime > 0.1)
			audioOnsets.push({ timeSeconds, windowRms: windows[index] });
		lastActiveTime = timeSeconds;
	}
	await execute("ffmpeg", [
		"-v",
		"error",
		"-xerror",
		"-threads",
		"1",
		"-i",
		filename,
		"-f",
		"null",
		"-",
	]);
	return {
		filename,
		bytes: (await readFile(filename)).length,
		sha256: createHash("sha256")
			.update(await readFile(filename))
			.digest("hex"),
		probe,
		decodedVideoFrames: video.length / 256,
		whiteFrames,
		audioOnsets,
		audioDetection: {
			decodedSampleRate: sampleRate,
			decodedSamples: audio.length / 4,
			rmsWindowSamples: windowSamples,
			rmsWindowMilliseconds: 1,
			thresholdFractionOfPeakRms: 0.2,
			peakRms,
			threshold,
			separateEventsAfterQuietGapSeconds: 0.1,
		},
		audioMinusVideoSeconds: whiteFrames.map(
			(frame, index) =>
				(audioOnsets[index]?.timeSeconds ?? NaN) - frame.timeSeconds,
		),
		fullDecode: true,
	};
}
