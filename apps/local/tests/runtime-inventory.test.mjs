import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
	inspectNodeBinary,
	inventoryNodeRuntime,
} from "../scripts/runtime-inventory.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function executable(format = "darwin") {
	const bytes = Buffer.alloc(64);
	if (format === "darwin") {
		bytes.writeUInt32LE(0xfeedfacf, 0);
		bytes.writeUInt32LE(0x0100000c, 4);
		bytes.writeUInt32LE(2, 12);
	} else {
		bytes.writeUInt32BE(0x7f454c46, 0);
		bytes[4] = 2;
		bytes[5] = 1;
		bytes.writeUInt16LE(183, 18);
	}
	return bytes;
}

async function fixture(action) {
	const root = await mkdtemp(join(tmpdir(), "magic-cut-runtime-test-"));
	const name = "node-v24.21.0-darwin-arm64";
	const source = join(root, "source", name);
	try {
		await mkdir(join(source, "bin"), { recursive: true });
		await mkdir(join(root, "bin"));
		await writeFile(join(source, "bin/node"), executable());
		await writeFile(
			join(source, "LICENSE"),
			"Owned synthetic test-license fixture\n",
		);
		await writeFile(join(root, "bin/node"), executable());
		await writeFile(
			join(root, "LICENSE"),
			"Owned synthetic test-license fixture\n",
		);
		execFileSync("tar", [
			"-cJf",
			join(root, "download.tar.xz"),
			"-C",
			join(root, "source"),
			name,
		]);
		const provenance = {
			version: "v24.21.0",
			platform: "darwin",
			arch: "arm64",
			url: `https://nodejs.org/dist/v24.21.0/${name}.tar.xz`,
			archiveSha256: hash(await readFile(join(root, "download.tar.xz"))),
			verifiedArchiveChecksum: true,
		};
		await writeFile(join(root, "PROVENANCE.json"), JSON.stringify(provenance));
		await action(root, provenance);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const foreignOptions = {
	hostPlatform: "linux",
	hostArch: "arm64",
	execute() {
		throw new Error("A foreign executable must never run.");
	},
};

test("runtime binary headers distinguish Linux ELF and Mac Mach-O ARM64", () => {
	assert.deepEqual(inspectNodeBinary(executable()), {
		platform: "darwin",
		arch: "arm64",
		binaryFormat: "Mach-O64",
	});
	assert.deepEqual(inspectNodeBinary(executable("linux")), {
		platform: "linux",
		arch: "arm64",
		binaryFormat: "ELF64",
	});
	assert.throws(() => inspectNodeBinary(Buffer.alloc(8)), /truncated/);
	assert.throws(() => inspectNodeBinary(Buffer.alloc(64)), /Unsupported/);
});

test("cross-platform inventory verifies retained archive and never executes the foreign runtime", async () => {
	await fixture(async (root) => {
		const result = await inventoryNodeRuntime(root, foreignOptions);
		assert.equal(result.version, "v24.21.0");
		assert.equal(result.executed, false);
		assert.equal(result.versionSource, "provenance");
		assert.equal(result.verification.binaryMatchesArchive, true);
		assert.equal(result.verification.licenseMatchesArchive, true);
		assert.equal(
			result.verification.signatureVerification,
			"not-performed-by-inventory",
		);
	});
});

test("cross-platform inventory refuses mismatched CPU provenance", async () => {
	await fixture(async (root, provenance) => {
		await writeFile(
			join(root, "PROVENANCE.json"),
			JSON.stringify({ ...provenance, arch: "x64" }),
		);
		await assert.rejects(
			inventoryNodeRuntime(root, foreignOptions),
			/executable header/,
		);
	});
});

test("cross-platform inventory refuses modified archive, executable and license bytes", async () => {
	for (const filename of ["download.tar.xz", "bin/node", "LICENSE"]) {
		await fixture(async (root) => {
			const path = join(root, filename);
			const bytes = await readFile(path);
			bytes[bytes.length - 1] ^= 1;
			await writeFile(path, bytes);
			await assert.rejects(
				inventoryNodeRuntime(root, foreignOptions),
				/SHA-256|does not match/,
			);
		});
	}
});

test("cross-platform inventory requires provenance instead of falling back to execution", async () => {
	await fixture(async (root) => {
		await rm(join(root, "PROVENANCE.json"));
		await assert.rejects(
			inventoryNodeRuntime(root, foreignOptions),
			/requires PROVENANCE/,
		);
	});
});

test("matching-host inventory records actual version execution", async () => {
	await fixture(async (root) => {
		await writeFile(join(root, "bin/node"), executable("linux"));
		let executions = 0;
		const result = await inventoryNodeRuntime(root, {
			hostPlatform: "linux",
			hostArch: "arm64",
			execute(_filename, args) {
				executions += 1;
				assert.deepEqual(args, ["--version"]);
				return { status: 0, stdout: "v24.21.0\n" };
			},
		});
		assert.equal(executions, 1);
		assert.equal(result.executed, true);
		assert.equal(result.versionSource, "execution");
	});
});
