import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { bundleSource } from "../scripts/source-bundle.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("source archive preserves current hashes and repackages without borrowing parent Git", async () => {
	const parent = join(repository, "examples/verification");
	await mkdir(parent, { recursive: true });
	const temporary = await mkdtemp(join(parent, ".source-test-"));
	try {
		const output = join(temporary, "first");
		const receipt = await bundleSource(output);
		assert.equal(
			digest(await readFile(join(output, receipt.archive))),
			receipt.archiveSha256,
		);
		execFileSync("tar", [
			"-xzf",
			join(output, receipt.archive),
			"-C",
			temporary,
		]);
		const extracted = join(temporary, "magic-cut-source");
		const manifest = JSON.parse(
			await readFile(join(extracted, "SOURCE-FILES.json"), "utf8"),
		);
		assert.equal(manifest.sourceFiles.length, receipt.files);
		assert.equal(
			manifest.sourceFiles.some((entry) =>
				entry.path.startsWith("apps/web/public/"),
			),
			false,
		);
		assert.ok(
			manifest.sourceFiles.some(
				(entry) => entry.path === "apps/local/package-lock.json",
			),
		);
		assert.ok(
			manifest.sourceFiles.some(
				(entry) => entry.path === "apps/local/public/magic-cut.svg",
			),
		);
		for (const entry of manifest.sourceFiles) {
			const bytes = await readFile(join(extracted, entry.path));
			assert.equal(bytes.length, entry.bytes, entry.path);
			assert.equal(digest(bytes), entry.sha256, entry.path);
		}
		const helper = pathToFileURL(
			join(extracted, "apps/local/scripts/source-bundle.mjs"),
		).href;
		const regenerated = join(temporary, "second");
		execFileSync(process.execPath, [
			"--input-type=module",
			"-e",
			`const { bundleSource } = await import(${JSON.stringify(helper)}); await bundleSource(${JSON.stringify(regenerated)});`,
		]);
		const regeneratedReceipt = JSON.parse(
			await readFile(join(regenerated, "SOURCE-PROVENANCE.json"), "utf8"),
		);
		assert.equal(regeneratedReceipt.files, receipt.files);
		assert.equal(
			regeneratedReceipt.fileManifestSha256,
			receipt.fileManifestSha256,
		);
		assert.equal(
			regeneratedReceipt.upstreamRevision,
			manifest.upstreamRevision,
		);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});
