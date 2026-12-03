import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const versionPattern = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function inspectNodeBinary(bytes) {
	if (bytes.length < 32)
		throw new Error("Node runtime executable is truncated.");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, false) === 0x7f454c46) {
		if (bytes[4] !== 2 || ![1, 2].includes(bytes[5]))
			throw new Error("Only 64-bit ELF Node runtimes are supported.");
		const machine = view.getUint16(18, bytes[5] === 1);
		const arch = machine === 183 ? "arm64" : machine === 62 ? "x64" : null;
		if (!arch) throw new Error("Unsupported ELF Node runtime architecture.");
		return { platform: "linux", arch, binaryFormat: "ELF64" };
	}
	const littleEndian = view.getUint32(0, true) === 0xfeedfacf;
	if (littleEndian || view.getUint32(0, false) === 0xfeedfacf) {
		const machine = view.getUint32(4, littleEndian);
		const arch =
			machine === 0x0100000c ? "arm64" : machine === 0x01000007 ? "x64" : null;
		if (!arch) throw new Error("Unsupported Mach-O Node runtime architecture.");
		if (view.getUint32(12, littleEndian) !== 2)
			throw new Error("The supplied Mach-O runtime is not an executable.");
		return { platform: "darwin", arch, binaryFormat: "Mach-O64" };
	}
	throw new Error("Unsupported Node runtime executable format.");
}

async function hashFile(filename) {
	const digest = createHash("sha256");
	for await (const bytes of createReadStream(filename)) digest.update(bytes);
	return digest.digest("hex");
}

function checkArchiveMember({ archive, member, bytes }) {
	const extracted = spawnSync("tar", ["-xOf", archive, member], {
		maxBuffer: Math.max(bytes.length + 4096, 1024 * 1024),
		timeout: 30_000,
	});
	if (
		extracted.status !== 0 ||
		!extracted.stdout ||
		hashBytes(extracted.stdout) !== hashBytes(bytes)
	)
		throw new Error(
			`Node runtime archive does not match the supplied ${member.split("/").slice(1).join("/")}.`,
		);
}

export async function inventoryNodeRuntime(
	runtimeRoot,
	{
		hostPlatform = process.platform,
		hostArch = process.arch,
		execute = spawnSync,
	} = {},
) {
	const root = resolve(runtimeRoot);
	const executable = join(root, "bin/node");
	const bytes = await readFile(executable);
	const binary = inspectNodeBinary(bytes);
	const common = {
		...binary,
		executable,
		bytes: bytes.length,
		sha256: hashBytes(bytes),
		fullLicense: "node-runtime/LICENSE",
	};
	if (binary.platform === hostPlatform && binary.arch === hostArch) {
		const result = execute(executable, ["--version"], {
			encoding: "utf8",
			timeout: 10_000,
			maxBuffer: 4096,
		});
		const version = result.stdout?.trim();
		if (result.status !== 0 || !versionPattern.test(version ?? ""))
			throw new Error("Could not identify the specified native Node runtime.");
		return { ...common, version, executed: true, versionSource: "execution" };
	}
	const provenanceBytes = await readFile(join(root, "PROVENANCE.json")).catch(
		() => {
			throw new Error(
				"Cross-platform Node inventory requires PROVENANCE.json and its retained download.tar.xz; the foreign runtime is not executed.",
			);
		},
	);
	const provenance = JSON.parse(provenanceBytes);
	if (
		!versionPattern.test(provenance.version ?? "") ||
		provenance.platform !== binary.platform ||
		provenance.arch !== binary.arch
	)
		throw new Error(
			"Node runtime provenance does not match its executable header.",
		);
	const archiveName = `node-${provenance.version}-${binary.platform}-${binary.arch}`;
	const officialUrl = `https://nodejs.org/dist/${provenance.version}/${archiveName}.tar.xz`;
	if (
		provenance.url !== officialUrl ||
		provenance.verifiedArchiveChecksum !== true ||
		!/^[a-f0-9]{64}$/.test(provenance.archiveSha256 ?? "")
	)
		throw new Error(
			"Cross-platform Node provenance requires the recorded official archive URL and verified SHA-256.",
		);
	const archive = join(root, "download.tar.xz");
	const archiveSha256 = await hashFile(archive).catch(() => {
		throw new Error(
			"Retain download.tar.xz beside PROVENANCE.json for offline cross-platform verification.",
		);
	});
	if (archiveSha256 !== provenance.archiveSha256)
		throw new Error(
			"Node runtime archive SHA-256 differs from its recorded provenance.",
		);
	checkArchiveMember({ archive, member: `${archiveName}/bin/node`, bytes });
	checkArchiveMember({
		archive,
		member: `${archiveName}/LICENSE`,
		bytes: await readFile(join(root, "LICENSE")),
	});
	return {
		...common,
		version: provenance.version,
		executed: false,
		versionSource: "provenance",
		verification: {
			archiveSha256MatchesProvenance: true,
			binaryMatchesArchive: true,
			licenseMatchesArchive: true,
			signatureVerification: "not-performed-by-inventory",
		},
		provenance: {
			file: "node-runtime/PROVENANCE.json",
			sha256: hashBytes(provenanceBytes),
			url: provenance.url,
			archiveSha256,
		},
	};
}
