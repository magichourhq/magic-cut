import { canEncodeAudio } from "mediabunny";
import { registerAacEncoder } from "@mediabunny/aac-encoder";
import aacWorkerUrl from "../node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.worker.js?url";

let initialization: Promise<void> | null = null;

export function initializeCodecs(): Promise<void> {
	if (!initialization) {
		initialization = prepareAudioEncoder();
	}
	return initialization;
}

async function prepareAudioEncoder(): Promise<void> {
	const codecGlobals = globalThis as typeof globalThis &
		Record<symbol, unknown>;
	codecGlobals[Symbol.for("@mediabunny/aac-encoder:workerUrl")] = aacWorkerUrl;
	if (!(await canEncodeAudio("aac"))) {
		registerAacEncoder();
	}
	if (!(await canEncodeAudio("aac"))) {
		throw new Error(
			"Magic Cut could not initialize its local AAC audio encoder.",
		);
	}
}
