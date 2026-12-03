import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	readPackageIdentity,
	startPackagedServer,
} from "../scripts/packaged-server.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixture(script) {
	const directory = await mkdtemp(
		join(tmpdir(), "magic-cut-server-ownership-"),
	);
	await Promise.all(
		["runtime", "scripts", "dist"].map((name) => mkdir(join(directory, name))),
	);
	await symlink(process.execPath, join(directory, "runtime/node"));
	await writeFile(
		join(directory, "scripts/serve.mjs"),
		script ??
			(await readFile(new URL("../scripts/serve.mjs", import.meta.url))),
	);
	await writeFile(
		join(directory, "dist/index.html"),
		"<!doctype html><title>Owned packaged server</title>",
	);
	await writeFile(
		join(directory, "MAGIC-CUT-PACKAGE.json"),
		JSON.stringify({
			format: "magic-cut-local-package-v1",
			version: "owned-test",
		}),
	);
	await writeFile(
		join(directory, "SHA256SUMS"),
		"Owned checksum-manifest identity fixture.\n",
	);
	return directory;
}

test("packaged readiness belongs to its new child and receipt binds the exact marker/checksum manifest", async () => {
	const directory = await fixture();
	const unrelated = createServer((_request, response) =>
		response.end("Unrelated existing server"),
	);
	await new Promise((resume) => unrelated.listen(0, "127.0.0.1", resume));
	let owned;
	try {
		owned = await startPackagedServer(directory);
		assert.notEqual(
			new URL(owned.baseUrl).port,
			String(unrelated.address().port),
		);
		assert.match(
			await (await fetch(owned.baseUrl)).text(),
			/Owned packaged server/,
		);
		assert.equal(owned.identity.packageMarker.version, "owned-test");
		assert.equal(
			owned.identity.packageMarkerSha256,
			digest(await readFile(join(directory, "MAGIC-CUT-PACKAGE.json"))),
		);
		assert.equal(
			owned.identity.sha256SumsSha256,
			digest(await readFile(join(directory, "SHA256SUMS"))),
		);
		await owned.stop();
		assert.ok(
			owned.server.exitCode !== null || owned.server.signalCode !== null,
		);
		assert.equal(
			(await fetch(`http://127.0.0.1:${unrelated.address().port}`)).status,
			200,
		);
	} finally {
		await owned?.stop();
		await new Promise((resume) => unrelated.close(resume));
		await rm(directory, { recursive: true, force: true });
	}
});

test("a child startup failure rejects instead of accepting another listener", async () => {
	const directory = await fixture(
		"process.stderr.write('Owned startup failure'); process.exit(7);\n",
	);
	try {
		await assert.rejects(
			startPackagedServer(directory),
			/exited before readiness \(7\).*Owned startup failure/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("unrecognized package metadata fails closed before spawning a runtime", async () => {
	const directory = await fixture();
	try {
		await writeFile(
			join(directory, "MAGIC-CUT-PACKAGE.json"),
			JSON.stringify({ format: "not-magic-cut" }),
		);
		await assert.rejects(
			readPackageIdentity(directory),
			/not a recognized Magic Cut package/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
