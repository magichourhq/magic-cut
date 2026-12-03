import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const upstreamRevision = "cf5e79e919144200294fb9fed22a222592a0aeea";

async function sourceInventory() {
	let gitRoot;
	try {
		gitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
			cwd: repository,
			stdio: ["ignore", "pipe", "ignore"],
		})
			.toString()
			.trim();
	} catch {}
	if (gitRoot && resolve(gitRoot) === resolve(repository)) {
		return {
			names: execFileSync("git", ["ls-files", "-z"], { cwd: repository })
				.toString()
				.split("\0")
				.filter(Boolean),
			checkoutRevision: execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: repository,
			})
				.toString()
				.trim(),
		};
	}
	const retained = await readFile(
		resolve(repository, "SOURCE-FILES.json"),
		"utf8",
	)
		.then(JSON.parse)
		.catch(() => {
			throw new Error(
				"Source packaging requires this repository's Git checkout or the retained SOURCE-FILES.json from the included source archive.",
			);
		});
	if (
		retained.upstreamRevision !== upstreamRevision ||
		!Array.isArray(retained.sourceFiles) ||
		retained.sourceFiles.some((entry) => typeof entry.path !== "string")
	)
		throw new Error("Invalid retained source inventory.");
	return {
		names: retained.sourceFiles.map((entry) => entry.path),
		checkoutRevision: retained.checkoutRevision ?? retained.upstreamRevision,
	};
}

export async function bundleSource(destination) {
	const parent = resolve(destination);
	await mkdir(parent, { recursive: true });
	const staging = await mkdtemp(join(parent, ".source-build-"));
	const root = join(staging, "magic-cut-source");
	const inventory = await sourceInventory();
	const names = new Set(inventory.names);
	async function include(directory) {
		for (const entry of await readdir(resolve(repository, directory), {
			withFileTypes: true,
		})) {
			const name = `${directory}/${entry.name}`;
			if (entry.isDirectory()) await include(name);
			else if (entry.isFile()) names.add(name);
			else
				throw new Error(`Source bundle refuses a non-regular entry: ${name}`);
		}
	}
	for (const directory of [
		"apps/local/src",
		"apps/local/scripts",
		"apps/local/tests",
		"apps/local/models",
		"apps/web/src",
		"examples/owned-sources",
	])
		await include(directory);
	for (const name of [
		"apps/local/index.html",
		"apps/local/package.json",
		"apps/local/package-lock.json",
		"apps/local/tsconfig.json",
		"apps/local/vite.config.ts",
		"apps/local/public/magic-cut.svg",
		"apps/local/public/effects/preview.jpg",
		"apps/local/public/effects/README.txt",
		"README-MAGIC-CUT.md",
		"docs/LICENSE-MANIFEST.md",
		"docs/UPSTREAM-CHANGES.md",
		"docs/DEPENDENCY-AUDIT.md",
		"docs/PROJECT-FILE-VALIDATION.md",
		"docs/WORKFLOW-VERIFICATION.md",
	])
		names.add(name);
	const files = [];
	try {
		for (const name of [...names].sort()) {
			if (name.startsWith("/") || name.split("/").includes(".."))
				throw new Error("Invalid source path.");
			if (name.startsWith("apps/web/public/") || name === "SOURCE-FILES.json")
				continue;
			if (
				name
					.split("/")
					.some((part) => part.startsWith(".env") && !part.endsWith(".example"))
			)
				continue;
			const source = resolve(repository, name);
			const info = await lstat(source).catch((error) => {
				if (error.code === "ENOENT") return null;
				throw error;
			});
			if (!info) continue;
			if (!info.isFile())
				throw new Error(`Source bundle refuses a non-regular file: ${name}`);
			const bytes = await readFile(source);
			const target = join(root, name);
			await mkdir(dirname(target), { recursive: true });
			await writeFile(target, bytes);
			await chmod(target, info.mode & 0o777);
			files.push({ path: name, bytes: bytes.length, sha256: digest(bytes) });
		}
		const provenance = {
			upstream: "https://github.com/OpenCut-app/OpenCut",
			upstreamRevision,
			checkoutRevision: inventory.checkoutRevision,
			includesWorkingTreeChanges: true,
			sourceFiles: files,
			fileManifestSha256: digest(Buffer.from(JSON.stringify(files))),
			note: "Includes current source and owned test fixtures, not unused upstream website artwork, node_modules, build caches, private environment files or vendor runtimes. Hydrate bundled runtime assets from the adjacent dist as described in SOURCE-README.md. Published opencut-wasm was not rebuilt; see the license manifest.",
		};
		await writeFile(
			join(root, "SOURCE-FILES.json"),
			`${JSON.stringify(provenance, null, 2)}\n`,
		);
		const archive = join(parent, "magic-cut-source.tar.gz");
		execFileSync("tar", ["-czf", archive, "-C", staging, "magic-cut-source"]);
		const archiveBytes = await readFile(archive);
		const receipt = {
			...provenance,
			sourceFiles: undefined,
			archive: relative(parent, archive),
			archiveBytes: archiveBytes.length,
			archiveSha256: digest(archiveBytes),
			files: files.length,
		};
		await writeFile(
			join(parent, "SOURCE-PROVENANCE.json"),
			`${JSON.stringify(receipt, null, 2)}\n`,
		);
		await writeFile(
			join(parent, "SOURCE-README.md"),
			`# Included Magic Cut source\n\nThis archive includes the exact working source used for this local build, the upstream MIT notices, lockfiles, tests and owned procedural fixtures. Unused upstream website artwork is omitted. It does not claim a reproducible rebuild of the published Rust/WASM dependency. The source manifest records each source file hash; the package SHA256SUMS covers this archive. Keep SOURCE-FILES.json to package a Git-free source extraction without accidentally using a parent repository.\n\nFrom the package root, restore the source and reuse its bundled offline assets:\n\n\`\`\`sh\ntar -xzf source/magic-cut-source.tar.gz\nmkdir -p magic-cut-source/apps/local/public\ncp -R dist/models dist/fonts dist/ort dist/licenses magic-cut-source/apps/local/public/\nmkdir -p magic-cut-source/examples/finished\ncp example/MagicCut-thirty-seconds.magiccut magic-cut-source/examples/finished/\nmkdir -p magic-cut-source/apps/local/vendor/package-runtime/bin\ncp runtime/node magic-cut-source/apps/local/vendor/package-runtime/bin/node\ncp runtime/LICENSE magic-cut-source/apps/local/vendor/package-runtime/LICENSE\ncd magic-cut-source\n\`\`\`\n\nThen follow README-MAGIC-CUT.md for dependency installation, typecheck, tests and build. Dependency installation requires npm and internet or a prepared dependency cache; app use does not. No dependency download happens implicitly while editing. After building on the same platform/CPU as this package, run \`node scripts/package.mjs --runtime vendor/package-runtime\` from \`apps/local\` to reuse its runtime for native packaging. Cross-packaging still requires the official archive/provenance described in README-MAGIC-CUT.md; the adjacent runtime alone does not supply that foreign-runtime verification archive. Node runtimes are not duplicated in this source archive; the package runtime and its full license are adjacent.\n`,
		);
		return receipt;
	} finally {
		await rm(staging, { recursive: true, force: true });
	}
}
