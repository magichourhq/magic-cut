import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	access,
	mkdir,
	readFile,
	readdir,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { inventoryNodeRuntime } from "./runtime-inventory.mjs";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(appRoot, "../..");
const outputRoot = join(appRoot, "public/licenses");
const fetchAllowed = process.argv.includes("--fetch");
const strict = process.argv.includes("--strict");
const argument = (name) => {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
};
const runtimeRoot = argument("--node-runtime");
const shippedRoot = argument("--ship-root");
const noticesPrefix = shippedRoot
	? (argument("--license-prefix") ??
		(await access(join(resolve(shippedRoot), "dist/index.html")).then(
			() => "dist/licenses",
			() => "licenses",
		)))
	: "public/licenses";
const pinned = {
	classic: "cf5e79e919144200294fb9fed22a222592a0aeea",
	wasm: "56ca09692a308b22455420d11376ff8d41244c47",
	aac: "52ca0157194bad6ae3f2a4238cf7cffaa7b8449a",
	ffmpeg: "60a2818f76dcd1fee3155b1791304af104a0fc1b",
	soundtouch: "36b161bb7d69d801b6a81674ad0fc0c42082729f",
	onnx: "89f8206ba4f1c22c39e0297fb55272e8ce8cd7d0",
	whisperLicense: "86098128c0b4f24f0e2aa2994de830614b474227",
};
const gaps = [];
const warnings = [];
const safeName = (name) => {
	const normalized = name.replace(/[^a-zA-Z0-9._-]/g, "_");
	return normalized === "." || normalized === ".."
		? normalized.replace(/\./g, "_")
		: normalized;
};
const exists = (filename) =>
	access(filename).then(
		() => true,
		() => false,
	);
const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const portablePath = (filename) => filename.split("\\").join("/");
await mkdir(outputRoot, { recursive: true });
const receiptsPath = join(outputRoot, "SOURCE-INPUTS.json");
const sourceInputs = (await exists(receiptsPath))
	? JSON.parse(await readFile(receiptsPath, "utf8"))
	: {};

async function save(filename, bytes) {
	await mkdir(dirname(filename), { recursive: true });
	await writeFile(filename, bytes);
}

async function acquire(outputPath, url, checksum) {
	const filename = join(outputRoot, outputPath);
	const previous = sourceInputs[outputPath];
	const expectedHash = checksum ?? previous?.sha256;
	if (await exists(filename)) {
		const bytes = await readFile(filename);
		if (expectedHash && hashBytes(bytes) !== expectedHash) {
			throw new Error(`Source checksum mismatch: ${outputPath}`);
		}
		sourceInputs[outputPath] = {
			url,
			bytes: bytes.length,
			sha256: hashBytes(bytes),
		};
		return bytes;
	}
	if (!fetchAllowed)
		throw new Error(
			`Missing ${outputPath}. Re-run with --fetch to retrieve its pinned source.`,
		);
	const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
	if (!response.ok) throw new Error(`${response.status} retrieving ${url}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (expectedHash && hashBytes(bytes) !== expectedHash) {
		throw new Error(`Downloaded source checksum mismatch: ${outputPath}`);
	}
	await save(filename, bytes);
	sourceInputs[outputPath] = {
		url,
		bytes: bytes.length,
		sha256: hashBytes(bytes),
	};
	return bytes;
}

async function filesBelow(root) {
	if (!(await exists(root))) return [];
	const files = [];
	for (const entry of await readdir(root, { withFileTypes: true })) {
		const filename = join(root, entry.name);
		if (entry.isDirectory()) files.push(...(await filesBelow(filename)));
		else if (entry.isFile()) files.push(filename);
	}
	return files.sort();
}

async function installedPackages(modulesRoot, result = []) {
	if (!(await exists(modulesRoot))) return result;
	for (const entry of await readdir(modulesRoot, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
		const directory = join(modulesRoot, entry.name);
		const candidates = entry.name.startsWith("@")
			? (await readdir(directory, { withFileTypes: true }))
					.filter((child) => child.isDirectory())
					.map((child) => join(directory, child.name))
			: [directory];
		for (const packageRoot of candidates) {
			if (!(await exists(join(packageRoot, "package.json")))) continue;
			const metadata = JSON.parse(
				await readFile(join(packageRoot, "package.json"), "utf8"),
			);
			result.push({ packageRoot, metadata });
			await installedPackages(join(packageRoot, "node_modules"), result);
		}
	}
	return result;
}

const noticePattern =
	/^(?:licen[cs]e|copying|notice|copyright|third[-_]?party)/i;
const sourceExtension = /\.(?:[cm]?js|[cm]?ts|tsx|jsx|svg|map)$/i;
async function noticeFiles(packageRoot, depth = 0, insideNotices = false) {
	const result = [];
	for (const entry of await readdir(packageRoot, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
		const filename = join(packageRoot, entry.name);
		if (
			entry.isFile() &&
			(insideNotices ||
				(noticePattern.test(entry.name) && !sourceExtension.test(entry.name)))
		)
			result.push(filename);
		if (
			entry.isDirectory() &&
			(insideNotices || noticePattern.test(entry.name) || depth < 2)
		) {
			result.push(
				...(await noticeFiles(
					filename,
					depth + 1,
					insideNotices || noticePattern.test(entry.name),
				)),
			);
		}
	}
	return result.sort();
}

const distSourceReferences = new Map();
for (const filename of await filesBelow(join(appRoot, "dist"))) {
	if (!filename.endsWith(".map")) continue;
	const map = JSON.parse(await readFile(filename, "utf8"));
	for (const source of map.sources ?? []) {
		const matches = [
			...source.matchAll(/node_modules\/(@[^/]+\/[^/]+|[^/]+)/g),
		];
		const name = matches.at(-1)?.[1];
		if (!name) continue;
		const evidence = distSourceReferences.get(name) ?? new Set();
		evidence.add(`${portablePath(relative(appRoot, filename))}: ${source}`);
		distSourceReferences.set(name, evidence);
	}
}
if (distSourceReferences.size === 0)
	gaps.push(
		"No JavaScript distribution sourcemaps were found. Bundled dependency coverage is unverified.",
	);

const remoteNotices = [
	[
		"upstream/opencut-wasm-MIT.txt",
		`https://raw.githubusercontent.com/OpenCut-app/OpenCut/${pinned.wasm}/LICENSE`,
	],
	[
		"upstream/onnxruntime-LICENSE.txt",
		`https://cdn.jsdelivr.net/gh/microsoft/onnxruntime@${pinned.onnx}/LICENSE`,
	],
	[
		"upstream/onnxruntime-ThirdPartyNotices.txt",
		`https://cdn.jsdelivr.net/gh/microsoft/onnxruntime@${pinned.onnx}/ThirdPartyNotices.txt`,
	],
	[
		"upstream/react-resizable-panels-MIT.txt",
		"https://raw.githubusercontent.com/bvaughn/react-resizable-panels/b661519144eafed8666139f84f983941b5b601de/LICENSE",
	],
	[
		"models/OpenAI-Whisper-MIT.txt",
		`https://raw.githubusercontent.com/openai/whisper/${pinned.whisperLicense}/LICENSE`,
	],
	[
		"upstream/npm-opencut-wasm-0.2.10.json",
		"https://registry.npmjs.org/opencut-wasm/0.2.10",
	],
	[
		"upstream/npm-aac-encoder-1.66.5.json",
		"https://registry.npmjs.org/@mediabunny%2faac-encoder/1.66.5",
	],
	[
		"upstream/npm-soundtouchjs-0.3.0.json",
		"https://registry.npmjs.org/soundtouchjs/0.3.0",
	],
];
for (const [outputPath, url] of remoteNotices) {
	try {
		await acquire(outputPath, url);
	} catch (error) {
		gaps.push(error.message);
	}
}

const terms = [
	["Apache-2.0.txt", "/usr/share/common-licenses/Apache-2.0"],
	["CC0-1.0.txt", "/usr/share/common-licenses/CC0-1.0"],
	["LGPL-2.1.txt", "/usr/share/common-licenses/LGPL-2.1"],
	["MPL-2.0.txt", "/usr/share/common-licenses/MPL-2.0"],
];
for (const [outputName, source] of terms) {
	const destination = join(outputRoot, "terms", outputName);
	if (await exists(source)) await save(destination, await readFile(source));
	else if (!(await exists(destination)))
		gaps.push(`Missing full license terms: ${outputName}`);
}
await save(
	join(outputRoot, "OpenCut-Classic-LICENSE.txt"),
	await readFile(join(repositoryRoot, "LICENSE")),
);
if (await exists(join(appRoot, "public/fonts/LICENSE.txt"))) {
	await save(
		join(outputRoot, "fonts/Liberation-copyright.txt"),
		await readFile(join(appRoot, "public/fonts/LICENSE.txt")),
	);
} else gaps.push("The bundled Liberation font copyright file is missing.");

const packages = await installedPackages(join(appRoot, "node_modules"));
const packageRecords = [];
for (const { packageRoot, metadata } of packages) {
	const installation = portablePath(relative(appRoot, packageRoot));
	const outputName = safeName(
		`${metadata.name}@${metadata.version}__${installation}`,
	);
	const destinationRoot = join(outputRoot, "packages", outputName);
	const notices = await noticeFiles(packageRoot);
	const savedNotices = [];
	for (const filename of notices) {
		const destination = join(destinationRoot, relative(packageRoot, filename));
		await save(destination, await readFile(filename));
		savedNotices.push(portablePath(relative(outputRoot, destination)));
	}
	await save(
		join(destinationRoot, "package.json"),
		await readFile(join(packageRoot, "package.json")),
	);
	const fallback = metadata.name?.startsWith("@radix-ui/")
		? {
				filename: join(appRoot, "node_modules/@radix-ui/react-dialog/LICENSE"),
				reason:
					"The tarball omits its license file. Preserve the installed same-repository WorkOS MIT notice.",
			}
		: metadata.name === "@hugeicons/core-free-icons"
			? {
					filename: join(appRoot, "node_modules/@hugeicons/react/LICENSE.md"),
					reason:
						"The core-free-icons tarball declares MIT and author Hugeicons but omits the full text. Preserve the installed same-vendor MIT notice and core package metadata.",
				}
			: metadata.name === "react-remove-scroll-bar"
				? {
						filename: join(appRoot, "node_modules/react-remove-scroll/LICENSE"),
						reason:
							"The tarball declares MIT and author Anton Korzunov but omits the full text. Preserve the installed same-author MIT notice and package metadata.",
					}
				: undefined;
	let noticeFallback;
	if (
		savedNotices.length === 0 &&
		metadata.license === "MIT" &&
		fallback &&
		(await exists(fallback.filename))
	) {
		const destination = join(destinationRoot, "VENDOR-LICENSE.txt");
		await save(destination, await readFile(fallback.filename));
		savedNotices.push(portablePath(relative(outputRoot, destination)));
		noticeFallback = {
			source: portablePath(relative(appRoot, fallback.filename)),
			reason: fallback.reason,
		};
	}
	const knownRemote =
		metadata.name === "opencut-wasm"
			? "upstream/opencut-wasm-MIT.txt"
			: metadata.name === "react-resizable-panels"
				? "upstream/react-resizable-panels-MIT.txt"
				: /^onnxruntime-(common|web)$/.test(metadata.name ?? "")
					? "upstream/onnxruntime-LICENSE.txt"
					: undefined;
	if (knownRemote && (await exists(join(outputRoot, knownRemote))))
		savedNotices.push(knownRemote);
	const distributionEvidence = [
		...(distSourceReferences.get(metadata.name) ?? []),
	];
	if (distributionEvidence.length && savedNotices.length === 0)
		gaps.push(
			`Distribution references ${metadata.name}@${metadata.version}, but a full license notice is unavailable.`,
		);
	packageRecords.push({
		name: metadata.name,
		version: metadata.version,
		declaredLicense: metadata.license ?? metadata.licenses ?? "unspecified",
		author: metadata.author ?? null,
		repository: metadata.repository ?? null,
		installation,
		distributionEvidence,
		notices: savedNotices,
		...(noticeFallback ? { noticeFallback } : {}),
	});
}
packageRecords.sort((first, second) =>
	`${first.name}@${first.version}:${first.installation}`.localeCompare(
		`${second.name}@${second.version}:${second.installation}`,
	),
);

const sourceArchives = [
	[
		"sources/ffmpeg-60a2818f76dcd1fee3155b1791304af104a0fc1b.tar.gz",
		`https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/${pinned.ffmpeg}`,
	],
	[
		"sources/SoundTouchJS-36b161bb7d69d801b6a81674ad0fc0c42082729f.tar.gz",
		`https://codeload.github.com/cutterbl/SoundTouchJS/tar.gz/${pinned.soundtouch}`,
	],
];
for (const [outputPath, url] of sourceArchives) {
	try {
		await acquire(outputPath, url);
	} catch (error) {
		gaps.push(error.message);
	}
}
for (const filename of await filesBelow(
	join(appRoot, "node_modules/@mediabunny/aac-encoder/src"),
)) {
	await save(
		join(
			outputRoot,
			"sources/aac-encoder/src",
			relative(
				join(appRoot, "node_modules/@mediabunny/aac-encoder/src"),
				filename,
			),
		),
		await readFile(filename),
	);
}
await save(
	join(outputRoot, "sources/aac-encoder/README.md"),
	await readFile(
		join(appRoot, "node_modules/@mediabunny/aac-encoder/README.md"),
	),
);
await save(
	join(outputRoot, "sources/aac-encoder/package.json"),
	await readFile(
		join(appRoot, "node_modules/@mediabunny/aac-encoder/package.json"),
	),
);

let rustRecords = [];
try {
	const lockBytes = await acquire(
		"sources/opencut-wasm/Cargo.lock",
		`https://raw.githubusercontent.com/OpenCut-app/OpenCut/${pinned.wasm}/Cargo.lock`,
	);
	await acquire(
		"sources/opencut-wasm/Cargo.toml",
		`https://raw.githubusercontent.com/OpenCut-app/OpenCut/${pinned.wasm}/rust/wasm/Cargo.toml`,
	);
	const locked = lockBytes
		.toString("utf8")
		.split("[[package]]")
		.slice(1)
		.map((block) => ({
			name: block.match(/^name = "([^"]+)"/m)?.[1],
			version: block.match(/^version = "([^"]+)"/m)?.[1],
			source: block.match(/^source = "([^"]+)"/m)?.[1],
			checksum: block.match(/^checksum = "([^"]+)"/m)?.[1],
			dependencies: [
				...(block.match(/dependencies = \[([\s\S]*?)\]/)?.[1] ?? "").matchAll(
					/"([^"]+)"/g,
				),
			].map((match) => match[1]),
		}));
	const byName = new Map();
	for (const entry of locked)
		byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
	const visited = new Map();
	const pending = [...(byName.get("opencut-wasm") ?? [])];
	while (pending.length) {
		const entry = pending.pop();
		const key = `${entry.name}@${entry.version}`;
		if (visited.has(key)) continue;
		visited.set(key, entry);
		for (const dependency of entry.dependencies) {
			const [name, version] = dependency.split(" ");
			for (const child of byName.get(name) ?? [])
				if (!version || child.version === version) pending.push(child);
		}
	}
	const queue = [...visited.values()]
		.filter((entry) => entry.source)
		.sort((first, second) =>
			`${first.name}@${first.version}`.localeCompare(
				`${second.name}@${second.version}`,
			),
		);
	async function collectCrates() {
		while (queue.length) {
			const entry = queue.shift();
			if (!entry.source.startsWith("registry+")) {
				gaps.push(
					`Unsupported Rust source: ${entry.name}@${entry.version}: ${entry.source}`,
				);
				continue;
			}
			const archiveName = `sources/rust/${entry.name}-${entry.version}.crate`;
			try {
				const archive = await acquire(
					archiveName,
					`https://static.crates.io/crates/${entry.name}/${entry.name}-${entry.version}.crate`,
					entry.checksum,
				);
				const listing = spawnSync("tar", ["-tzf", "-"], {
					input: archive,
					encoding: "utf8",
					maxBuffer: 8 * 1024 ** 2,
				});
				if (listing.status !== 0)
					throw new Error(`Cannot inspect ${archiveName}: ${listing.stderr}`);
				const paths = listing.stdout.split("\n").filter(Boolean);
				const noticePaths = paths.filter(
					(filename) =>
						!filename.endsWith("/") &&
						filename.split("/").some((part) => noticePattern.test(part)),
				);
				const manifestPath = `${entry.name}-${entry.version}/Cargo.toml`;
				const manifest = spawnSync("tar", ["-xzOf", "-", manifestPath], {
					input: archive,
					encoding: "utf8",
					maxBuffer: 2 * 1024 ** 2,
				});
				const declaredLicense =
					manifest.stdout.match(/^license\s*=\s*"([^"]+)"/m)?.[1] ??
					"see source archive";
				const notices = [];
				for (const sourcePath of noticePaths) {
					const result = spawnSync("tar", ["-xzOf", "-", sourcePath], {
						input: archive,
						maxBuffer: 8 * 1024 ** 2,
					});
					if (result.status !== 0)
						throw new Error(`Cannot extract notice ${sourcePath}`);
					const outputPath = `rust/${safeName(`${entry.name}@${entry.version}`)}/${sourcePath.split("/").slice(1).map(safeName).join("/")}`;
					await save(join(outputRoot, outputPath), result.stdout);
					notices.push(outputPath);
				}
				rustRecords.push({
					...entry,
					declaredLicense,
					archive: archiveName,
					notices,
					coverage:
						"Conservative Cargo.lock dependency closure. Platform and feature branches are not pruned.",
				});
			} catch (error) {
				gaps.push(error.message);
			}
		}
	}
	await Promise.all(Array.from({ length: 4 }, () => collectCrates()));
	rustRecords.sort((first, second) =>
		`${first.name}@${first.version}`.localeCompare(
			`${second.name}@${second.version}`,
		),
	);
} catch (error) {
	gaps.push(error.message);
}

const modelManifestPath = join(appRoot, "models/whisper-tiny.en.manifest.json");
const model = JSON.parse(await readFile(modelManifestPath, "utf8"));
for (const expected of model.files) {
	const filename = join(appRoot, "public/models", model.modelId, expected.path);
	if (!(await exists(filename))) {
		gaps.push(`Offline model file is missing: ${expected.path}`);
		continue;
	}
	const bytes = await readFile(filename);
	if (bytes.length !== expected.bytes || hashBytes(bytes) !== expected.sha256)
		gaps.push(`Offline model checksum differs: ${expected.path}`);
}
await save(
	join(outputRoot, "models/manifest.json"),
	await readFile(modelManifestPath),
);
await save(
	join(outputRoot, "models/converted-model-card.md"),
	await readFile(join(appRoot, "public/models", model.modelId, "README.md")),
);
let runtime;
if (runtimeRoot) {
	const licenseFilename = join(resolve(runtimeRoot), "LICENSE");
	await save(
		join(outputRoot, "node-runtime/LICENSE"),
		await readFile(licenseFilename),
	);
	runtime = await inventoryNodeRuntime(runtimeRoot);
	if (!runtime.executed) {
		await save(
			join(outputRoot, "node-runtime/PROVENANCE.json"),
			await readFile(join(resolve(runtimeRoot), "PROVENANCE.json")),
		);
		warnings.push(
			`The ${runtime.platform}/${runtime.arch} Node runtime was verified against its retained archive but not executed on this ${process.platform}/${process.arch} host. Its version is recorded provenance, not a native-platform test.`,
		);
	} else
		await unlink(join(outputRoot, "node-runtime/PROVENANCE.json")).catch(
			(error) => {
				if (error.code !== "ENOENT") throw error;
			},
		);
} else
	warnings.push(
		"No Node runtime was specified. If a runtime is bundled, re-run with --node-runtime <installation-root> and retain its complete LICENSE.",
	);

warnings.push(
	"The published opencut-wasm binary was not rebuilt. Its Rust compiler, standard-library inputs and feature-pruned dependency closure remain unverified.",
);
warnings.push(
	"ONNX Runtime upstream license and third-party notices are retrieved through a commit-pinned jsDelivr GitHub mirror because direct GitHub paths returned 404 during this audit.",
);
warnings.push(
	"The conversion model card identifies openai/whisper-tiny.en but does not pin the original OpenAI weight revision. The included OpenAI MIT license snapshot is attribution, not proof of that missing revision.",
);

const packageLock = JSON.parse(
	await readFile(join(appRoot, "package-lock.json"), "utf8"),
);
const npmSourceProvenance = [];
for (const [name, filename, gitHead] of [
	["opencut-wasm", "upstream/npm-opencut-wasm-0.2.10.json", pinned.wasm],
	[
		"@mediabunny/aac-encoder",
		"upstream/npm-aac-encoder-1.66.5.json",
		pinned.aac,
	],
	["soundtouchjs", "upstream/npm-soundtouchjs-0.3.0.json", pinned.soundtouch],
]) {
	if (!(await exists(join(outputRoot, filename)))) continue;
	const registry = JSON.parse(
		await readFile(join(outputRoot, filename), "utf8"),
	);
	const locked = packageLock.packages?.[`node_modules/${name}`];
	const matchesLock =
		locked?.version === registry.version &&
		locked?.integrity === registry.dist?.integrity;
	if (!matchesLock || registry.gitHead !== gitHead)
		gaps.push(`Source provenance or lockfile integrity differs for ${name}.`);
	npmSourceProvenance.push({
		name,
		version: registry.version,
		gitHead: registry.gitHead,
		integrity: registry.dist?.integrity,
		tarball: registry.dist?.tarball,
		matchesLock,
		attestations: registry.dist?.attestations ?? null,
		receipt: filename,
	});
}

const assets = [];
async function inventory(label, root, excludedPrefix = "licenses") {
	for (const filename of await filesBelow(root)) {
		const localPath = portablePath(relative(root, filename));
		if (
			localPath === excludedPrefix ||
			localPath.startsWith(`${excludedPrefix}/`)
		)
			continue;
		const digest = createHash("sha256");
		for await (const chunk of createReadStream(filename)) digest.update(chunk);
		assets.push({
			root: label,
			path: localPath,
			bytes: (await stat(filename)).size,
			sha256: digest.digest("hex"),
		});
	}
}
if (shippedRoot) await inventory("ship", resolve(shippedRoot), noticesPrefix);
else {
	await inventory("dist", join(appRoot, "dist"));
	await inventory("public", join(appRoot, "public"));
}
await save(
	receiptsPath,
	`${JSON.stringify(Object.fromEntries(Object.entries(sourceInputs).sort()), null, 2)}\n`,
);
const fontRecords = [];
for (const name of [
	"LiberationSans-Regular.ttf",
	"LiberationSans-Bold.ttf",
	"LiberationSans-Italic.ttf",
	"LiberationSans-BoldItalic.ttf",
]) {
	const filename = join(appRoot, "public/fonts", name);
	if (!(await exists(filename))) {
		gaps.push(`Bundled font is missing: ${name}`);
		continue;
	}
	const bytes = await readFile(filename);
	const original = `/usr/share/fonts/truetype/liberation/${name}`;
	fontRecords.push({
		name,
		bytes: bytes.length,
		sha256: hashBytes(bytes),
		original,
		unchangedFromOriginal: (await exists(original))
			? bytes.equals(await readFile(original))
			: null,
	});
}
const manifest = {
	format: "magic-cut-license-inventory-v1",
	generatedAt: new Date().toISOString(),
	pinned,
	scope:
		"Installed npm package notices are preserved conservatively. Sourcemaps identify package names present in the existing distribution; all installed versions of those names are included when paths are ambiguous. Rust sources cover the declared lockfile closure, not proven binary contents.",
	packageCount: packageRecords.length,
	distReferencedPackageNames: [...distSourceReferences.keys()].sort(),
	packages: packageRecords,
	rust: rustRecords,
	model,
	npmSourceProvenance,
	fonts: {
		family: "Liberation Sans",
		declaredLicense: "SIL-OFL-1.1",
		copyright: "fonts/Liberation-copyright.txt",
		files: fontRecords,
	},
	...(runtime ? { runtime } : {}),
	warnings,
	gaps,
};
await save(
	join(outputRoot, "manifest.json"),
	`${JSON.stringify(manifest, null, 2)}\n`,
);
const notices = [
	"MAGIC CUT BY MAGIC HOUR: THIRD-PARTY NOTICES",
	"Full license texts, original package notices, pinned source archives and hashes accompany this file.",
	"OpenCut Classic source: MIT. Copyright 2025-2026 OpenCut. See OpenCut-Classic-LICENSE.txt.",
	"This inventory is not a patent clearance or a legal opinion. Separate licenses retain their own terms.",
	"",
	...packageRecords.map(
		(entry) =>
			`${entry.name}@${entry.version}\nDeclared license: ${typeof entry.declaredLicense === "string" ? entry.declaredLicense : JSON.stringify(entry.declaredLicense)}\nInstallation: ${entry.installation}\nDistribution evidence: ${entry.distributionEvidence.length ? "Referenced by existing dist sourcemaps" : "Installed only; not established as shipped"}\nLicense files: ${entry.notices.join(", ") || "No separate license text in installed package"}${entry.noticeFallback ? `\nFallback provenance: ${entry.noticeFallback.reason} Source: ${entry.noticeFallback.source}` : ""}\n`,
	),
	"RUST/WASM SOURCE CLOSURE",
	...rustRecords.map(
		(entry) =>
			`${entry.name}@${entry.version}: ${entry.declaredLicense}. Archive: ${entry.archive}. Notices: ${entry.notices.join(", ") || "See complete source archive"}`,
	),
	"",
	"LIMITATIONS",
	...warnings,
	...gaps.map((gap) => `UNRESOLVED: ${gap}`),
];
await save(
	join(outputRoot, "THIRD-PARTY-NOTICES.txt"),
	`${notices.join("\n")}\n`,
);
const noticeAssets = [];
for (const filename of await filesBelow(outputRoot)) {
	const localPath = portablePath(relative(outputRoot, filename));
	if (["inventory.json", "SHA256SUMS"].includes(localPath)) continue;
	const bytes = await readFile(filename);
	noticeAssets.push({
		root: "licenses",
		path: localPath,
		bytes: bytes.length,
		sha256: hashBytes(bytes),
	});
}
const sourceArchiveBytes = noticeAssets
	.filter((entry) => /\.(crate|tar\.gz)$/.test(entry.path))
	.reduce((total, entry) => total + entry.bytes, 0);
const inventoryResult = {
	format: "magic-cut-asset-inventory-v1",
	generatedAt: manifest.generatedAt,
	note: shippedRoot
		? "Measured files under --ship-root; licenses are inventoried separately to avoid recursive inventory hashes."
		: "dist and public are separate snapshots, not additive install-size claims. Re-run after the final build or with --ship-root <unpacked-package>.",
	noticesRelativePath: noticesPrefix,
	roots: Object.fromEntries(
		[...new Set(assets.map((entry) => entry.root))].map((root) => [
			root,
			{
				files: assets.filter((entry) => entry.root === root).length,
				bytes: assets
					.filter((entry) => entry.root === root)
					.reduce((total, entry) => total + entry.bytes, 0),
			},
		]),
	),
	licenses: {
		files: noticeAssets.length,
		bytes: noticeAssets.reduce((total, entry) => total + entry.bytes, 0),
		sourceArchiveBytes,
	},
	assets: [...assets, ...noticeAssets],
};
await save(
	join(outputRoot, "inventory.json"),
	`${JSON.stringify(inventoryResult, null, 2)}\n`,
);
const allHashes = [...assets, ...noticeAssets].map(
	(entry) =>
		`${entry.sha256}  ${entry.root === "ship" ? entry.path : entry.root === "licenses" ? `${noticesPrefix}/${entry.path}` : `${entry.root}/${entry.path}`}`,
);
allHashes.push(
	`${hashBytes(await readFile(join(outputRoot, "inventory.json")))}  ${noticesPrefix}/inventory.json`,
);
await save(join(outputRoot, "SHA256SUMS"), `${allHashes.sort().join("\n")}\n`);
console.log(
	JSON.stringify(
		{
			packages: packageRecords.length,
			distReferencedPackageNames: distSourceReferences.size,
			rustCrates: rustRecords.length,
			noticeFiles: noticeAssets.length,
			sourceArchiveMiB: +(sourceArchiveBytes / 1024 ** 2).toFixed(2),
			roots: inventoryResult.roots,
			warnings,
			gaps,
		},
		null,
		2,
	),
);
if (strict && gaps.length) process.exitCode = 1;
