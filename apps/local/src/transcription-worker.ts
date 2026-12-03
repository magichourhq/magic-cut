import {
	env,
	pipeline,
	type AutomaticSpeechRecognitionPipeline,
} from "@huggingface/transformers";
import type { TranscriptionSegment } from "@/transcription/types";
import { verifyOfflineModelPack } from "./offline-model-pack";

export type CaptionWorkerRequest = { type: "transcribe"; audio: Float32Array };
export type CaptionWorkerResponse =
	| { type: "progress"; message: string; progress: number }
	| { type: "complete"; text: string; segments: TranscriptionSegment[] }
	| { type: "error"; error: string };

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL("/models/", self.location.origin).href;
env.useBrowserCache = false;
const wasm = env.backends.onnx.wasm;
if (!wasm) throw new Error("The local WASM inference backend is unavailable.");
wasm.wasmPaths = new URL("/ort/", self.location.origin).href;
wasm.numThreads = 1;
wasm.proxy = false;

let transcriber: AutomaticSpeechRecognitionPipeline | null = null;

self.onmessage = async (event: MessageEvent<CaptionWorkerRequest>) => {
	if (event.data.type !== "transcribe") return;
	try {
		if (event.data.audio.some((sample) => !Number.isFinite(sample))) {
			throw new Error(
				"This audio contains invalid samples. Reimport the source audio or add captions by hand.",
			);
		}
		if (
			!event.data.audio.length ||
			!event.data.audio.some((sample) => Math.abs(sample) > 0.00001)
		) {
			throw new Error(
				"No audible audio was found. Add or unmute a voiceover, or use manual captions.",
			);
		}
		if (!transcriber) {
			await verifyOfflineModelPack();
			transcriber = (await pipeline<"automatic-speech-recognition">(
				"automatic-speech-recognition",
				"whisper-tiny.en",
				{
					dtype: "q8",
					device: "wasm",
					local_files_only: true,
					progress_callback: (progress) => {
						self.postMessage({
							type: "progress",
							message: "Loading local Whisper Tiny English model…",
							progress: "progress" in progress ? (progress.progress ?? 0) : 0,
						} satisfies CaptionWorkerResponse);
					},
				},
			)) as AutomaticSpeechRecognitionPipeline;
		}
		self.postMessage({
			type: "progress",
			message: "Transcribing locally. You can cancel at any time…",
			progress: 100,
		} satisfies CaptionWorkerResponse);
		const rawResult = await transcriber(event.data.audio, {
			chunk_length_s: 30,
			stride_length_s: 5,
			return_timestamps: true,
			do_sample: false,
			num_beams: 1,
		});
		const result = Array.isArray(rawResult) ? rawResult[0] : rawResult;
		const audioDuration = event.data.audio.length / 16000;
		const segments = (result.chunks ?? [])
			.map((chunk) => ({
				text: chunk.text,
				start: Math.max(0, Math.min(audioDuration, chunk.timestamp[0] ?? 0)),
				end: Math.max(
					0,
					Math.min(audioDuration, chunk.timestamp[1] ?? audioDuration),
				),
			}))
			.filter((segment) => segment.end > segment.start);
		self.postMessage({
			type: "complete",
			text: result.text,
			segments,
		} satisfies CaptionWorkerResponse);
	} catch (error) {
		self.postMessage({
			type: "error",
			error:
				error instanceof Error
					? error.message
					: "Local transcription failed. Manual captions are still available.",
		} satisfies CaptionWorkerResponse);
	}
};
