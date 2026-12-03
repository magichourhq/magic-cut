import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const modulePath =
	process.env.MAGIC_CUT_VERIFIER_MODULE ??
	resolve(appRoot, "src/offline-model-pack.ts");
const { verifyOfflineModelPack, EXPECTED_PACK_MANIFEST_SHA256 } = await import(
	pathToFileURL(modulePath).href
);
const modelRoot = resolve(appRoot, "public/models/whisper-tiny.en");
const checks = [];
const validFetch = async (input, options = {}) => {
	options.signal?.throwIfAborted();
	const filename = String(input).replace("/models/whisper-tiny.en/", "");
	const bytes = await readFile(resolve(modelRoot, filename));
	return new Response(bytes, {
		headers: { "content-length": String(bytes.length) },
	});
};
const mutationFetch = (target, mutate) => async (input, options) => {
	const response = await validFetch(input, options);
	if (!String(input).endsWith(target)) return response;
	return mutate(new Uint8Array(await response.arrayBuffer()));
};

let progressEvents = [];
const valid = await verifyOfflineModelPack({
	fetchFile: validFetch,
	onProgress: (progress) => progressEvents.push(progress),
});
assert.equal(valid.verifiedFileCount, 10);
assert.equal(progressEvents.length, 10);
assert.equal(progressEvents.at(-1).completedFiles, 10);
checks.push({
	name: "all-nine-model-files-and-pinned-manifest",
	status: "passed",
	result: valid,
});

const negativeCases = [
	{
		name: "missing-manifest",
		target: "manifest.json",
		mutate: () => new Response("", { status: 404 }),
		message: /pack is missing: manifest.json/,
	},
	{
		name: "forged-manifest-preserving-revision",
		target: "manifest.json",
		mutate: (bytes) => {
			const modified = new TextDecoder()
				.decode(bytes)
				.replace("Whisper Tiny English", "Whisper Tiny EnglisX");
			return new Response(modified);
		},
		message: /pack is damaged: manifest.json failed its SHA-256 check/,
	},
	{
		name: "missing-decoder-weights",
		target: "onnx/decoder_model_merged_quantized.onnx",
		mutate: () => new Response("", { status: 404 }),
		message: /pack is missing: onnx\/decoder_model/,
	},
	{
		name: "same-size-corrupt-decoder-weights",
		target: "onnx/decoder_model_merged_quantized.onnx",
		mutate: (bytes) => {
			bytes[100] ^= 1;
			return new Response(bytes);
		},
		message: /pack is damaged: onnx\/decoder_model.*SHA-256/,
	},
	{
		name: "truncated-encoder-weights",
		target: "onnx/encoder_model_quantized.onnx",
		mutate: (bytes) => new Response(bytes.subarray(0, bytes.length - 1)),
		message: /pack is damaged: onnx\/encoder_model.*SHA-256/,
	},
	{
		name: "corrupt-tokenizer",
		target: "tokenizer.json",
		mutate: (bytes) => {
			bytes[100] ^= 1;
			return new Response(bytes);
		},
		message: /pack is damaged: tokenizer.json failed its SHA-256 check/,
	},
	{
		name: "incorrect-declared-byte-count",
		target: "config.json",
		mutate: (bytes) =>
			new Response(bytes, {
				headers: { "content-length": String(bytes.length + 1) },
			}),
		message: /pack is damaged: config.json has the wrong size/,
	},
];
for (const entry of negativeCases) {
	await assert.rejects(
		verifyOfflineModelPack({
			fetchFile: mutationFetch(entry.target, entry.mutate),
		}),
		entry.message,
	);
	checks.push({ name: entry.name, status: "passed" });
}
const preCanceled = new AbortController();
preCanceled.abort();
await assert.rejects(
	verifyOfflineModelPack({ fetchFile: validFetch, signal: preCanceled.signal }),
	{ name: "AbortError" },
);
checks.push({ name: "cancel-before-verification", status: "passed" });
const interrupted = new AbortController();
await assert.rejects(
	verifyOfflineModelPack({
		fetchFile: validFetch,
		signal: interrupted.signal,
		onProgress: (progress) => {
			if (progress.completedFiles === 3) interrupted.abort();
		},
	}),
	{ name: "AbortError" },
);
checks.push({ name: "cancel-during-verification", status: "passed" });
await verifyOfflineModelPack({ fetchFile: validFetch });
checks.push({
	name: "retry-after-cancellation-and-corruption",
	status: "passed",
});
const output = resolve(appRoot, "../../examples/verification");
await mkdir(output, { recursive: true });
const receipt = {
	checkedAt: new Date().toISOString(),
	moduleUnderTest: modulePath,
	manifestSha256: EXPECTED_PACK_MANIFEST_SHA256,
	scope:
		"Browser file I/O verifier against real packaged model bytes. UI negative tests are recorded separately.",
	checks,
};
await writeFile(
	resolve(output, "model-integrity-unit-receipt.json"),
	`${JSON.stringify(receipt, null, 2)}\n`,
);
console.log(JSON.stringify(receipt, null, 2));
