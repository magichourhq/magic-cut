import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import { preservePreviousReceipt } from "../scripts/receipt-history.mjs";

test("receipt reruns retain exact prior failures, requests and stacks by content hash", async () => {
	const directory = await mkdtemp(resolve(tmpdir(), "magic-cut-receipt-history-"));
	try {
		assert.equal(await preservePreviousReceipt(directory), null);
		const bytes = Buffer.from('{"failure":"Owned failure stack","outsideRequests":["https://invalid.example/test"]}\n');
		const path = resolve(directory, "offline-package-receipt.json");
		await writeFile(path, bytes);
		const saved = await preservePreviousReceipt(directory);
		assert.equal(saved.sha256, createHash("sha256").update(bytes).digest("hex"));
		assert.deepEqual(await readFile(resolve(directory, saved.relativePath)), bytes);
		assert.deepEqual(await preservePreviousReceipt(directory), saved);
		await writeFile(path, '{"status":"new run"}\n');
		const next = await preservePreviousReceipt(directory);
		assert.notEqual(next.relativePath, saved.relativePath);
		assert.deepEqual(await readFile(resolve(directory, saved.relativePath)), bytes);
		await writeFile(resolve(directory, next.relativePath), "Damaged history");
		await assert.rejects(preservePreviousReceipt(directory), /content hash/);
		assert.equal(await readFile(path, "utf8"), '{"status":"new run"}\n');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
