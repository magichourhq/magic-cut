import type {
	TranscriptionProgress,
	TranscriptionResult,
} from "@/transcription/types";
import type {
	CaptionWorkerRequest,
	CaptionWorkerResponse,
} from "./transcription-worker";
import { verifyOfflineModelPack } from "./offline-model-pack";

class LocalTranscriptionService {
	private worker: Worker | null = null;
	private rejectPending: ((error: Error) => void) | null = null;
	private verification: Promise<void> | null = null;
	private verificationAbort: AbortController | null = null;

	async checkAvailability(): Promise<void> {
		if (this.verification) return this.verification;
		const controller = new AbortController();
		this.verificationAbort = controller;
		const verification = verifyOfflineModelPack({
			signal: controller.signal,
		}).then(() => undefined);
		this.verification = verification;
		try {
			await verification;
		} catch (error) {
			if (this.verification === verification) this.verification = null;
			throw error;
		} finally {
			if (this.verificationAbort === controller) this.verificationAbort = null;
		}
	}

	async transcribe({
		audioData,
		onProgress,
	}: {
		audioData: Float32Array;
		onProgress?: (progress: TranscriptionProgress) => void;
	}): Promise<TranscriptionResult> {
		if (this.rejectPending)
			return Promise.reject(
				new Error("A local caption job is already running."),
			);
		await this.checkAvailability();
		if (this.rejectPending)
			return Promise.reject(
				new Error("A local caption job is already running."),
			);
		this.worker ??= new Worker(
			new URL("./transcription-worker.ts", import.meta.url),
			{ type: "module" },
		);
		const worker = this.worker;
		return new Promise((resolve, reject) => {
			const finish = () => {
				worker.removeEventListener("message", handleMessage);
				worker.removeEventListener("error", handleError);
				this.rejectPending = null;
			};
			const handleError = (event: ErrorEvent) => {
				finish();
				this.terminate();
				reject(
					new Error(event.message || "Local caption worker failed to start."),
				);
			};
			const handleMessage = (event: MessageEvent<CaptionWorkerResponse>) => {
				const response = event.data;
				if (response.type === "progress") {
					onProgress?.({
						status:
							response.progress === 100 ? "transcribing" : "loading-model",
						progress: response.progress,
						message: response.message,
					});
				} else if (response.type === "complete") {
					finish();
					resolve({
						text: response.text,
						segments: response.segments,
						language: "en",
					});
				} else {
					finish();
					reject(new Error(response.error));
				}
			};
			this.rejectPending = (error) => {
				finish();
				reject(error);
			};
			worker.addEventListener("message", handleMessage);
			worker.addEventListener("error", handleError);
			worker.postMessage({
				type: "transcribe",
				audio: audioData,
			} satisfies CaptionWorkerRequest);
		});
	}

	cancel() {
		this.terminate();
	}

	terminate() {
		this.verificationAbort?.abort();
		this.verificationAbort = null;
		this.verification = null;
		this.rejectPending?.(
			new Error("Local transcription canceled. Your edit is unchanged."),
		);
		this.worker?.terminate();
		this.worker = null;
	}
}

export const transcriptionService = new LocalTranscriptionService();
