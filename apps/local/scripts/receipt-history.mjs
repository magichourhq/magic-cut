import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function preservePreviousReceipt(output) {
	let bytes;
	try {
		bytes = await readFile(resolve(output, "offline-package-receipt.json"));
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const relativePath = `history/${sha256}.json`;
	const path = resolve(output, relativePath);
	await mkdir(resolve(output, "history"), { recursive: true });
	try {
		await writeFile(path, bytes, { flag: "wx" });
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
		if (!(await readFile(path)).equals(bytes))
			throw new Error("Existing receipt history bytes do not match their content hash.");
	}
	return { relativePath, sha256, bytes: bytes.byteLength };
}
