import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const filename = resolve(
	root,
	"examples/owned-sources/phone-synthetic-7fps.mp4",
);
const provenancePath = filename.replace(/\.mp4$/, ".provenance.json");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const existing = await readFile(filename).catch((error) => {
	if (error.code === "ENOENT") return null;
	throw error;
});
if (existing) {
	const provenance = JSON.parse(await readFile(provenancePath, "utf8"));
	assert.equal(hash(existing), provenance.sha256);
	console.log(
		JSON.stringify({
			status: "existing-bytes-verified",
			filename,
			sha256: provenance.sha256,
		}),
	);
} else {
	const args = [
		"-nostdin",
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=720x1280:rate=7:duration=3",
		"-c:v",
		"libx264",
		"-preset",
		"veryfast",
		"-crf",
		"24",
		"-pix_fmt",
		"yuv420p",
		"-an",
		"-metadata",
		"title=Owned synthetic 7fps timing fixture",
		"-movflags",
		"+faststart",
		"-threads",
		"2",
		filename,
	];
	const generated = spawnSync("ffmpeg", args, { encoding: "utf8" });
	assert.equal(generated.status, 0, generated.stderr);
	const probeArgs = [
		"-v",
		"error",
		"-show_streams",
		"-show_format",
		"-of",
		"json",
		filename,
	];
	const probed = spawnSync("ffprobe", probeArgs, { encoding: "utf8" });
	assert.equal(probed.status, 0, probed.stderr);
	const probe = JSON.parse(probed.stdout);
	const video = probe.streams.find((stream) => stream.codec_type === "video");
	assert.equal(video.nb_frames, "21");
	assert.equal(video.r_frame_rate, "7/1");
	assert.equal(Number(video.duration), 3);
	assert.equal(video.width, 720);
	assert.equal(video.height, 1280);
	const bytes = await readFile(filename);
	const provenance = {
		generatedAt: new Date().toISOString(),
		kind: "Synthetic procedural timing fixture, not real phone footage",
		ownership:
			"Entirely generated from FFmpeg testsrc2. No external or customer media. Original procedural output dedicated CC0-1.0.",
		purpose:
			"Detect rounded-frame-period truncation using a 3-second 7fps source. Expected exported video is 21 frames at 7fps and 3 seconds, preserving the editor's 1080×1920 project canvas.",
		filename,
		sha256: hash(bytes),
		size: bytes.length,
		generation: { executable: "ffmpeg", args },
		verification: {
			executable: "ffprobe",
			args: probeArgs,
			video: {
				codec: video.codec_name,
				width: video.width,
				height: video.height,
				frames: Number(video.nb_frames),
				frameRate: video.r_frame_rate,
				duration: Number(video.duration),
			},
		},
	};
	await writeFile(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`);
	console.log(JSON.stringify(provenance, null, 2));
}
