import pinnedManifest from "../models/whisper-tiny.en.manifest.json" with { type: "json" };

export const EXPECTED_PACK_MANIFEST_SHA256 =
	"976ca2251b4a0c0cd58e9606aaeda1e7bc2ad62c95ca35a0b51a565fa5bd2c64";
const PACK_BASE = "/models/whisper-tiny.en/";
const manualCaptionReminder =
	"Manual captions and SRT import are always available.";

async function checksum(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");
}

export async function verifyOfflineModelPack({
	fetchFile = fetch,
	signal,
	onProgress,
}: {
	fetchFile?: typeof fetch;
	signal?: AbortSignal;
	onProgress?: (progress: {
		completedFiles: number;
		totalFiles: number;
		filename: string;
	}) => void;
} = {}): Promise<{
	revision: string;
	verifiedFileCount: number;
	verifiedBytes: number;
}> {
	const files = [
		{
			path: "manifest.json",
			bytes: undefined,
			sha256: EXPECTED_PACK_MANIFEST_SHA256,
		},
		...pinnedManifest.files,
	];
	let verifiedBytes = 0;
	for (const [index, file] of files.entries()) {
		signal?.throwIfAborted();
		const response = await fetchFile(`${PACK_BASE}${file.path}`, {
			cache: "no-store",
			signal,
		});
		if (!response.ok) {
			throw new Error(
				`Offline English caption pack is missing: ${file.path}. Install the supplied model pack, then try again. ${manualCaptionReminder}`,
			);
		}
		const declaredBytes = Number(response.headers.get("content-length"));
		if (
			file.bytes !== undefined &&
			response.headers.has("content-length") &&
			declaredBytes !== file.bytes
		) {
			throw new Error(
				`Offline English caption pack is damaged: ${file.path} has the wrong size. Reinstall the supplied model pack. ${manualCaptionReminder}`,
			);
		}
		const bytes = await response.arrayBuffer();
		if (
			(file.bytes !== undefined && bytes.byteLength !== file.bytes) ||
			(await checksum(bytes)) !== file.sha256
		) {
			throw new Error(
				`Offline English caption pack is damaged: ${file.path} failed its SHA-256 check. Reinstall the supplied model pack. ${manualCaptionReminder}`,
			);
		}
		signal?.throwIfAborted();
		verifiedBytes += bytes.byteLength;
		onProgress?.({
			completedFiles: index + 1,
			totalFiles: files.length,
			filename: file.path,
		});
	}
	return {
		revision: pinnedManifest.revision,
		verifiedFileCount: files.length,
		verifiedBytes,
	};
}
