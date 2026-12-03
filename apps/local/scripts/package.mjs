import {
	cp,
	mkdir,
	readFile,
	writeFile,
	chmod,
	readdir,
	stat,
	mkdtemp,
	rename,
	rm,
} from "node:fs/promises";
import { resolve, relative, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { inventoryNodeRuntime } from "./runtime-inventory.mjs";
import { bundleSource } from "./source-bundle.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const repository = resolve(app, "../..");
const option = (name) => {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
};
const platform = option("--platform") || process.platform;
const arch = option("--arch") || process.arch;
const runtimeRoot = option("--runtime")
	? resolve(option("--runtime"))
	: resolve(dirname(process.execPath), "..");
const suppliedDestination = process.argv[2]?.startsWith("--")
	? undefined
	: process.argv[2];
const destination = resolve(
	suppliedDestination ||
		resolve(repository, `releases/magic-cut-${platform}-${arch}`),
);
if (!["linux", "darwin"].includes(platform) || arch !== "arm64")
	throw new Error(
		"Supported bundle targets are Linux ARM64 and macOS ARM64. Other platforms can use their own Node with the static build.",
	);
if (
	(platform !== process.platform || arch !== process.arch) &&
	!option("--runtime")
)
	throw new Error(
		"Cross-packaging requires an explicitly supplied, checksummed runtime.",
	);
const runtimeInventory = await inventoryNodeRuntime(runtimeRoot);
if (runtimeInventory.platform !== platform || runtimeInventory.arch !== arch)
	throw new Error(
		"The supplied Node runtime does not match the package target platform and architecture.",
	);
if (
	option("--runtime-version") &&
	option("--runtime-version") !== runtimeInventory.version
)
	throw new Error(
		"The supplied runtime version does not match the verified Node runtime.",
	);
const runtimeVersion = runtimeInventory.version;
const existingMarker = resolve(destination, "MAGIC-CUT-PACKAGE.json");
let replacing = false;
try {
	const existing = JSON.parse(await readFile(existingMarker, "utf8"));
	if (existing.format !== "magic-cut-local-package-v1")
		throw new Error("Destination is not a Magic Cut package.");
	if (!process.argv.includes("--replace"))
		throw new Error(
			"Stop all users of the existing package, then pass --replace to replace it with a fresh verified build.",
		);
	replacing = true;
} catch (error) {
	if (error.code !== "ENOENT") throw error;
	const entries = await readdir(destination).catch(() => []);
	if (entries.length)
		throw new Error(
			"Refusing to overwrite a nonempty, unrecognized destination.",
		);
}
await mkdir(dirname(destination), { recursive: true });
const staging = await mkdtemp(
	resolve(dirname(destination), ".magic-cut-build-"),
);
const target = resolve(staging, basename(destination));
const marker = resolve(target, "MAGIC-CUT-PACKAGE.json");
await mkdir(resolve(target, "runtime"), { recursive: true });
await mkdir(resolve(target, "scripts"), { recursive: true });
await cp(resolve(app, "dist"), resolve(target, "dist"), { recursive: true });
await cp(
	resolve(app, "scripts/serve.mjs"),
	resolve(target, "scripts/serve.mjs"),
);
await cp(resolve(runtimeRoot, "bin/node"), resolve(target, "runtime/node"));
await chmod(resolve(target, "runtime/node"), 0o755);
await cp(resolve(runtimeRoot, "LICENSE"), resolve(target, "runtime/LICENSE"));
const runtimeProvenance = resolve(runtimeRoot, "PROVENANCE.json");
await readFile(runtimeProvenance).then(
	(bytes) => writeFile(resolve(target, "runtime/PROVENANCE.json"), bytes),
	(error) => {
		if (error.code !== "ENOENT") throw error;
	},
);
for (const name of [
	"LICENSE-MANIFEST.md",
	"UPSTREAM-CHANGES.md",
	"DEPENDENCY-AUDIT.md",
	"PROJECT-FILE-VALIDATION.md",
	"WORKFLOW-VERIFICATION.md",
]) {
	await mkdir(resolve(target, "docs"), { recursive: true });
	await cp(resolve(repository, "docs", name), resolve(target, "docs", name));
}
await mkdir(resolve(target, "example"), { recursive: true });
await cp(
	resolve(repository, "examples/finished/MagicCut-thirty-seconds.magiccut"),
	resolve(target, "example/MagicCut-thirty-seconds.magiccut"),
);
await cp(
	resolve(repository, "examples/owned-sources/provenance.json"),
	resolve(target, "example/OWNED-ASSETS.json"),
);
await cp(resolve(repository, "LICENSE"), resolve(target, "LICENSE"));
await cp(
	resolve(repository, "README-MAGIC-CUT.md"),
	resolve(target, "README.md"),
);
await bundleSource(resolve(target, "source"));
const launcher =
	'#!/bin/sh\nset -eu\nHERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$HERE/runtime/node" "$HERE/scripts/serve.mjs"\n';
await writeFile(resolve(target, "MagicCut"), launcher, { mode: 0o755 });
await chmod(resolve(target, "MagicCut"), 0o755);
if (platform === "darwin") {
	await writeFile(resolve(target, "MagicCut.command"), launcher, {
		mode: 0o755,
	});
	await chmod(resolve(target, "MagicCut.command"), 0o755);
}
await writeFile(
	marker,
	`${JSON.stringify({ format: "magic-cut-local-package-v1", app: "Magic Cut by Magic Hour", version: "0.1.0", platform, arch, runtime: runtimeVersion, runtimeHostCompatible: platform === process.platform && arch === process.arch, builtAt: new Date().toISOString(), upstream: "cf5e79e919144200294fb9fed22a222592a0aeea" }, null, 2)}\n`,
);
execFileSync(
	process.execPath,
	[
		resolve(app, "scripts/licenses.mjs"),
		"--strict",
		"--node-runtime",
		runtimeRoot,
		"--ship-root",
		target,
	],
	{ stdio: "inherit" },
);
await rm(resolve(target, "dist/licenses"), { recursive: true, force: true });
await cp(resolve(app, "public/licenses"), resolve(target, "dist/licenses"), {
	recursive: true,
});
const checksums = [];
let installedBytes = 0;
async function inventory(directory) {
	for (const entry of (await readdir(directory, { withFileTypes: true })).sort(
		(first, second) => first.name.localeCompare(second.name),
	)) {
		const filename = resolve(directory, entry.name);
		if (entry.isDirectory()) await inventory(filename);
		else if (entry.isFile() && filename !== resolve(target, "SHA256SUMS")) {
			const bytes = await readFile(filename);
			installedBytes += bytes.length;
			checksums.push(
				`${createHash("sha256").update(bytes).digest("hex")}  ${relative(target, filename)}`,
			);
		}
	}
}
await inventory(target);
await writeFile(resolve(target, "SHA256SUMS"), `${checksums.join("\n")}\n`);
const archive = `${destination}.tar.gz`;
const temporaryArchive = `${archive}.building-${process.pid}`;
execFileSync("tar", [
	"-czf",
	temporaryArchive,
	"-C",
	dirname(target),
	relative(dirname(target), target),
]);
const archiveBytes = await readFile(temporaryArchive);
const receipt = {
	builtAt: new Date().toISOString(),
	package: destination,
	archive,
	installedBytes:
		installedBytes + (await stat(resolve(target, "SHA256SUMS"))).size,
	archiveBytes: archiveBytes.length,
	archiveSha256: createHash("sha256").update(archiveBytes).digest("hex"),
	files: checksums.length + 1,
};
const previous = `${destination}.previous-${process.pid}`;
if (replacing) await rename(destination, previous);
try {
	await rename(target, destination);
} catch (error) {
	if (replacing) await rename(previous, destination);
	throw error;
}
await rename(temporaryArchive, archive);
await writeFile(
	`${archive}.sha256`,
	`${receipt.archiveSha256}  ${relative(dirname(archive), archive)}\n`,
);
await writeFile(
	`${destination}-receipt.json`,
	`${JSON.stringify(receipt, null, 2)}\n`,
);
if (replacing) await rm(previous, { recursive: true });
await rm(staging, { recursive: true });
console.log(JSON.stringify(receipt, null, 2));
