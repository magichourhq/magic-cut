import { mkdir, writeFile, readFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const output = fileURLToPath(
	new URL("../../../examples/owned-sources/", import.meta.url),
);
const edgeCasesOnly = process.argv.includes("--edgecases-only");
await mkdir(output, { recursive: true });
const run = (command, args) => {
	const result = spawnSync(command, args, { stdio: "inherit" });
	if (result.status !== 0)
		throw new Error(`${command} exited ${result.status}`);
};
const svg = (body) =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#191044"/><stop offset="1" stop-color="#ea8d65"/></linearGradient><linearGradient id="sea" x2="0" y2="1"><stop stop-color="#6356a4"/><stop offset="1" stop-color="#11142d"/></linearGradient><radialGradient id="glow"><stop stop-color="#ffc49b"/><stop offset="1" stop-color="#ffc49b" stop-opacity="0"/></radialGradient></defs>${body}</svg>`;
const scenes = [
	svg(
		`<rect width="1080" height="1920" fill="url(#sky)"/><circle cx="750" cy="710" r="420" fill="url(#glow)"/><circle cx="750" cy="710" r="125" fill="#ffd1a2"/><path d="M0 1010L155 900 260 990 450 790 620 960 800 860 1080 1030V1920H0Z" fill="#302a4c"/><path d="M0 1190Q310 1090 610 1170T1080 1100V1920H0" fill="url(#sea)"/><g fill="none" stroke="#f5c1b2" stroke-width="5" opacity=".28"><path d="M500 1250h360M450 1290h470M500 1340h280M420 1400h500M360 1480h600M250 1590h700M150 1740h850"/></g><path d="M0 1730Q210 1470 410 1580T1080 1790V1920H0Z" fill="#0a1426"/><g fill="#111d2f"><path d="M125 1620l20-480 20 480z"/><path d="M145 1150q-160-130-245 0 140-40 245 0M145 1150q140-170 260-30-140-35-260 30M145 1150q-40-230-170-210 110 80 170 210M145 1150q90-220 230-190-160 80-230 190"/></g>`,
	),
	svg(
		`<rect width="1080" height="1920" fill="#10152a"/><rect y="1080" width="1080" height="840" fill="#28203b"/><circle cx="270" cy="400" r="260" fill="#222044"/><g fill="#2f2a4c"><rect x="50" y="630" width="150" height="540"/><rect x="210" y="410" width="170" height="760"/><rect x="400" y="750" width="120" height="420"/><rect x="540" y="500" width="230" height="670"/><rect x="790" y="650" width="250" height="520"/></g><g fill="#fbca99" opacity=".8">${Array.from({ length: 48 }, (_, index) => `<rect x="${80 + (index % 8) * 120}" y="${700 + Math.floor(index / 8) * 65}" width="28" height="30" rx="3"/>`).join("")}</g><path d="M0 1360l1080-160v180L0 1630z" fill="#443351"/><path d="M0 1490l1080-235" stroke="#fbb697" stroke-width="9"/><path d="M0 1560l1080-250" stroke="#8360ca" stroke-width="8"/><path d="M220 1920l250-550h180l390 550" fill="#181b30"/><path d="M480 1920l70-500" stroke="#fbd5ae" stroke-width="12" stroke-dasharray="90 70"/><g fill="#0a1021"><rect x="80" y="1130" width="28" height="750"/><rect x="80" y="1130" width="180" height="20"/><rect x="840" y="1010" width="22" height="680"/><rect x="840" y="1010" width="150" height="15"/></g><g fill="#f9d9a1"><ellipse cx="245" cy="1162" rx="40" ry="16"/><ellipse cx="975" cy="1038" rx="30" ry="12"/></g>`,
	),
	svg(
		`<rect width="1080" height="1920" fill="#c8b4ad"/><path d="M0 0h1080v1050H0z" fill="#6e6980"/><path d="M80 150h690v760H80z" fill="#f6c3a2"/><path d="M110 180h620v700H110z" fill="#9a9ab6"/><path d="M420 180v700M110 520h620" stroke="#554b60" stroke-width="24"/><path d="M0 1190l1080-160v890H0z" fill="#916b68"/><ellipse cx="565" cy="1425" rx="360" ry="120" fill="#70545b"/><ellipse cx="530" cy="1380" rx="300" ry="95" fill="#e6c9b3"/><path d="M340 1160h350v180q-175 180-350 0z" fill="#e1a48c"/><ellipse cx="515" cy="1160" rx="175" ry="48" fill="#f3c3aa"/><ellipse cx="515" cy="1160" rx="145" ry="32" fill="#624343"/><path d="M690 1200q190-30 120 150-30 60-125 15" fill="none" stroke="#e1a48c" stroke-width="38"/><g fill="none" stroke="#f0d5c4" stroke-width="12" opacity=".5"><path d="M460 1070q-60-90 0-180t0-170"/><path d="M560 1050q-70-100 0-190t0-130"/></g><path d="M830 1140h170l-30 300H860z" fill="#4f6757"/><g fill="#477361"><ellipse cx="875" cy="980" rx="45" ry="130" transform="rotate(-30 875 980)"/><ellipse cx="970" cy="930" rx="40" ry="160" transform="rotate(20 970 930)"/><ellipse cx="1020" cy="1050" rx="45" ry="100" transform="rotate(40 1020 1050)"/></g><path d="M0 1670l330-50 150 210-390 90z" fill="#d8baa8"/><path d="M25 1690l275-40 110 155-300 85z" fill="#eee1d2"/><g stroke="#b2a3a0" stroke-width="5"><path d="M80 1720l190-25M100 1750l190-25M120 1780l180-25"/></g>`,
	),
];
for (let index = 0; !edgeCasesOnly && index < scenes.length; index += 1) {
	const source = resolve(output, `scene-${index + 1}.svg`);
	await writeFile(source, scenes[index]);
	if (
		process.argv.includes("--resume") &&
		(await access(resolve(output, `clip-${index + 1}.mp4`)).then(
			() => true,
			() => false,
		))
	)
		continue;
	run("ffmpeg", [
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-loop",
		"1",
		"-i",
		source,
		"-vf",
		`scale=810:1440,zoompan=z='1.03+0.00008*on':x='iw/2-iw/zoom/2+12*sin(on/80)':y='ih/2-ih/zoom/2':d=1:s=720x1280:fps=30,format=yuv420p`,
		"-t",
		"12",
		"-an",
		"-c:v",
		"libx264",
		"-preset",
		"fast",
		"-crf",
		"19",
		"-threads",
		"2",
		resolve(output, `clip-${index + 1}.mp4`),
	]);
}
const narration =
	"Every good story starts with a moment. A little movement. A different point of view. Bring your clips together. Find the rhythm. Keep the words that matter. Give your voice room to breathe, and let the music do the rest. A few thoughtful cuts can turn a camera roll into something worth sharing. Made here. Kept here. Ready when you are.";
if (!edgeCasesOnly) {
	await writeFile(resolve(output, "voiceover.txt"), narration + "\n");
	run("espeak-ng", [
		"-v",
		"en-us",
		"-s",
		"150",
		"-w",
		resolve(output, "voiceover-original.wav"),
		narration,
	]);
	const probe = spawnSync(
		"ffprobe",
		[
			"-v",
			"error",
			"-show_entries",
			"format=duration",
			"-of",
			"csv=p=0",
			resolve(output, "voiceover-original.wav"),
		],
		{ encoding: "utf8" },
	);
	const tempo = Number(probe.stdout.trim()) / 28;
	run("ffmpeg", [
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-i",
		resolve(output, "voiceover-original.wav"),
		"-af",
		`atempo=${tempo},adelay=400,apad,atrim=duration=30`,
		"-ar",
		"22050",
		"-ac",
		"1",
		resolve(output, "voiceover.wav"),
	]);
	run("ffmpeg", [
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"aevalsrc='0.09*sin(2*PI*110*t)+0.045*sin(2*PI*164.813778*t)+0.025*sin(2*PI*220*t)+0.04*sin(2*PI*(440+110*floor(mod(t,4)))*t)*exp(-6*mod(t,0.5))':s=44100:d=30",
		"-af",
		"afade=t=in:d=1,afade=t=out:st=28:d=2",
		"-ac",
		"2",
		resolve(output, "music.wav"),
	]);
}
if (
	!edgeCasesOnly ||
	!(await access(resolve(output, "phone-vfr.mp4")).then(
		() => true,
		() => false,
	))
) {
	run("ffmpeg", [
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-i",
		resolve(output, "clip-1.mp4"),
		"-vf",
		"select='if(lt(mod(n,7),3),not(mod(n,2)),1)'",
		"-fps_mode",
		"vfr",
		"-c:v",
		"libx264",
		"-preset",
		"fast",
		"-threads",
		"2",
		resolve(output, "phone-vfr.mp4"),
	]);
}
run("ffmpeg", [
	"-hide_banner",
	"-loglevel",
	"error",
	"-y",
	"-display_rotation:v:0",
	"90",
	"-i",
	resolve(output, "clip-2.mp4"),
	"-map",
	"0",
	"-c",
	"copy",
	resolve(output, "phone-rotated.mp4"),
]);
run("ffmpeg", [
	"-hide_banner",
	"-loglevel",
	"error",
	"-y",
	"-i",
	resolve(output, "clip-3.mp4"),
	"-f",
	"lavfi",
	"-i",
	"sine=frequency=660:sample_rate=48000:duration=5",
	"-map",
	"0:v:0",
	"-map",
	"1:a:0",
	"-c:v",
	"copy",
	"-c:a",
	"aac",
	"-b:a",
	"128k",
	"-t",
	"5",
	"-shortest",
	resolve(output, "phone-audio-48k.mp4"),
]);
const rotationResult = spawnSync(
	"ffprobe",
	[
		"-v",
		"error",
		"-show_entries",
		"stream_side_data=rotation",
		"-of",
		"json",
		resolve(output, "phone-rotated.mp4"),
	],
	{ encoding: "utf8" },
);
const rotation = JSON.parse(rotationResult.stdout)
	.streams?.flatMap((stream) => stream.side_data_list ?? [])
	.find((entry) => entry.rotation !== undefined)?.rotation;
if (rotation !== 90)
	throw new Error(
		"The synthetic rotated fixture has no 90-degree display matrix.",
	);
const audioResult = spawnSync(
	"ffprobe",
	[
		"-v",
		"error",
		"-select_streams",
		"a:0",
		"-show_entries",
		"stream=codec_name,sample_rate",
		"-of",
		"json",
		resolve(output, "phone-audio-48k.mp4"),
	],
	{ encoding: "utf8" },
);
const audioStream = JSON.parse(audioResult.stdout).streams?.[0];
if (audioStream?.codec_name !== "aac" || audioStream.sample_rate !== "48000")
	throw new Error("The synthetic phone-like fixture has no 48 kHz AAC track.");
const outputs = [
	"scene-1.svg",
	"scene-2.svg",
	"scene-3.svg",
	"clip-1.mp4",
	"clip-2.mp4",
	"clip-3.mp4",
	"voiceover.txt",
	"voiceover-original.wav",
	"voiceover.wav",
	"music.wav",
	"phone-vfr.mp4",
	"phone-rotated.mp4",
	"phone-audio-48k.mp4",
];
const assets = [];
for (const name of outputs) {
	const bytes = await readFile(resolve(output, name));
	assets.push({
		name,
		bytes: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	});
}
await writeFile(
	resolve(output, "provenance.json"),
	JSON.stringify(
		{
			createdAt: new Date().toISOString(),
			ownership:
				"Original procedural illustration, narration and synthesized tones created for Magic Cut. No customer media or third-party stock files. Phone edge-case fixtures are synthetic and do not establish real-phone compatibility.",
			license: "CC0-1.0 for these example assets",
			tools: ["FFmpeg 6.1.1", "eSpeak NG local speech synthesis"],
			narrationDuration: 30,
			syntheticFixtures: {
				"phone-vfr.mp4":
					"Variable-frame-rate timestamps derived from the original procedural clip.",
				"phone-rotated.mp4":
					"Stored 720x1280 pixels with a verified 90-degree display matrix, displayed as 1280x720.",
				"phone-audio-48k.mp4":
					"Five-second H.264 clip with locally synthesized 48 kHz AAC audio.",
			},
			assets,
		},
		null,
		2,
	),
);
console.log(`Owned fixtures retained in ${output}`);
