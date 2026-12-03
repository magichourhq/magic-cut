import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const manifestPath = join(appRoot, "models/whisper-tiny.en.manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const targetRoot = join(appRoot, "public/models", manifest.modelId);
const command = process.argv[2] ?? "verify";

if (!["download", "verify"].includes(command)) {
	throw new Error("Usage: node scripts/model-pack.mjs [download|verify]");
}

async function matchesFile(filePath, expected) {
	try {
		const metadata = await stat(filePath);
		if (metadata.size !== expected.bytes) return false;
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(filePath)) hash.update(chunk);
		return hash.digest("hex") === expected.sha256;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

let totalBytes = 0;
for (const expected of manifest.files) {
	const targetPath = join(targetRoot, expected.path);
	if (!(await matchesFile(targetPath, expected)) && command === "download") {
		const sourceUrl = `https://huggingface.co/${manifest.repository}/resolve/${manifest.revision}/${expected.path}`;
		const response = await fetch(sourceUrl);
		if (!response.ok || !response.body) {
			throw new Error(
				`Could not download ${expected.path}: HTTP ${response.status}`,
			);
		}
		await mkdir(dirname(targetPath), { recursive: true });
		const temporaryPath = `${targetPath}.partial`;
		try {
			const { createWriteStream } = await import("node:fs");
			await pipeline(
				Readable.fromWeb(response.body),
				createWriteStream(temporaryPath),
			);
			if (!(await matchesFile(temporaryPath, expected))) {
				throw new Error(`Size or SHA-256 mismatch for ${expected.path}`);
			}
			await rename(temporaryPath, targetPath);
		} finally {
			await rm(temporaryPath, { force: true });
		}
	}
	if (!(await matchesFile(targetPath, expected))) {
		throw new Error(
			`Offline model missing or corrupt: ${targetPath}. Run: node scripts/model-pack.mjs download`,
		);
	}
	totalBytes += expected.bytes;
	console.log(`Verified ${expected.path} (${expected.bytes} bytes)`);
}

await mkdir(targetRoot, { recursive: true });
await writeFile(
	join(targetRoot, "manifest.json"),
	`${JSON.stringify(manifest, null, 2)}\n`,
);
await writeFile(
	join(targetRoot, "SHA256SUMS"),
	`${manifest.files.map((file) => `${file.sha256}  ${file.path}`).join("\n")}\n`,
);
console.log(
	`${manifest.name}: ${totalBytes} verified bytes (${(totalBytes / 1024 ** 2).toFixed(2)} MiB).`,
);
