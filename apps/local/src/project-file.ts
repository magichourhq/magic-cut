import { Zip, ZipPassThrough, Inflate, strToU8, strFromU8 } from "fflate";
import { EditorCore } from "@/core";
import { storageService } from "@/services/storage/service";
import type { TProject } from "@/project/types";
import type { MediaAsset } from "@/media/types";
import type { TimelineElement } from "@/timeline";

interface ProjectArchive {
	format: "magic-cut";
	version: 1;
	project: TProject;
	media: Array<
		Omit<MediaAsset, "file" | "url" | "thumbnailUrl"> & {
			filename: string;
			mime: string;
			size: number;
		}
	>;
}

interface OpenProjectFileResult {
	projectId: string;
	cleanupWarning?: string;
}

const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const ZIP32_LIMIT = 0xffff_ffff;
const VALID_MEDIA_ID = /^[a-zA-Z0-9-]{1,100}$/;

interface ArchiveEntry {
	name: string;
	crc: number;
	size: number;
	compressedSize: number;
	compression: number;
	offset: number;
	dataOffset: number;
}

function requireValid(
	condition: unknown,
	message = "This Magic Cut project is unsupported or damaged.",
): asserts condition {
	if (!condition) throw new Error(message);
}

function record(value: unknown): Record<string, unknown> {
	requireValid(value && typeof value === "object" && !Array.isArray(value));
	return value as Record<string, unknown>;
}

function validTime(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validId(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 200;
}

function validParameter(value: unknown): boolean {
	return (
		typeof value === "string" ||
		typeof value === "boolean" ||
		(typeof value === "number" && Number.isFinite(value))
	);
}

function validateModifiers(element: Record<string, unknown>): void {
	for (const collection of ["masks", "effects"]) {
		const items = element[collection];
		if (items == null) continue;
		requireValid(
			Array.isArray(items),
			`Project ${collection} must be an array.`,
		);
		const identifiers = new Set<string>();
		for (const item of items) {
			const modifier = record(item);
			requireValid(
				validId(modifier.id) &&
					!identifiers.has(modifier.id) &&
					typeof modifier.type === "string",
				`Project ${collection} metadata is invalid.`,
			);
			identifiers.add(modifier.id);
			const params = record(modifier.params);
			if (collection === "effects") {
				requireValid(
					typeof modifier.enabled === "boolean" &&
						Object.values(params).every(validParameter),
					"Project effect parameters are invalid.",
				);
				continue;
			}
			requireValid(
				[
					"split",
					"cinematic-bars",
					"rectangle",
					"ellipse",
					"heart",
					"diamond",
					"star",
					"text",
					"freeform",
				].includes(modifier.type),
				"Project mask type is unsupported.",
			);
			requireValid(
				Object.entries(params).every(([key, value]) =>
					modifier.type === "freeform" && key === "path"
						? Array.isArray(value)
						: validParameter(value),
				),
				"Project mask parameters are invalid.",
			);
			const numericFields = [
				"feather",
				"strokeWidth",
				"centerX",
				"centerY",
				"rotation",
			];
			if (modifier.type !== "split") numericFields.push("scale");
			if (!["split", "text", "freeform"].includes(modifier.type))
				numericFields.push("width", "height");
			if (modifier.type === "text")
				numericFields.push("fontSize", "letterSpacing", "lineHeight");
			requireValid(
				numericFields.every(
					(key) =>
						typeof params[key] === "number" && Number.isFinite(params[key]),
				) &&
					typeof params.inverted === "boolean" &&
					typeof params.strokeColor === "string" &&
					["inside", "center", "outside"].includes(String(params.strokeAlign)),
				"Project mask parameters are invalid.",
			);
			if (modifier.type === "text") {
				requireValid(
					typeof params.content === "string" &&
						typeof params.fontFamily === "string" &&
						["normal", "bold"].includes(String(params.fontWeight)) &&
						["normal", "italic"].includes(String(params.fontStyle)) &&
						["none", "underline", "line-through"].includes(
							String(params.textDecoration),
						),
					"Project text mask parameters are invalid.",
				);
			}
			if (modifier.type === "freeform") {
				requireValid(
					Array.isArray(params.path) && typeof params.closed === "boolean",
					"Project freeform mask parameters are invalid.",
				);
				const pointIds = new Set<string>();
				for (const item of params.path) {
					const point = record(item);
					requireValid(
						validId(point.id) &&
							!pointIds.has(point.id) &&
							["x", "y", "inX", "inY", "outX", "outY"].every(
								(key) =>
									typeof point[key] === "number" && Number.isFinite(point[key]),
							),
						"Project freeform mask path is invalid.",
					);
					pointIds.add(point.id);
				}
			}
		}
	}
}

function validateArchive(
	value: unknown,
	entries: Map<string, ArchiveEntry>,
): asserts value is ProjectArchive {
	const pending = [{ value, depth: 0 }];
	while (pending.length) {
		const current = pending.pop()!;
		requireValid(current.depth <= 64, "Project metadata is nested too deeply.");
		if (typeof current.value === "number")
			requireValid(
				Number.isFinite(current.value),
				"Project metadata contains an invalid number.",
			);
		if (current.value && typeof current.value === "object") {
			for (const child of Object.values(current.value))
				pending.push({ value: child, depth: current.depth + 1 });
		}
	}
	const archive = record(value);
	requireValid(archive.format === "magic-cut" && archive.version === 1);
	const project = record(archive.project);
	const metadata = record(project.metadata);
	const settings = record(project.settings);
	const canvas = record(settings.canvasSize);
	const fps = record(settings.fps);
	const background = record(settings.background);
	requireValid(
		validId(metadata.id) &&
			typeof metadata.name === "string" &&
			validTime(metadata.duration),
	);
	requireValid(
		Number.isSafeInteger(project.version) && (project.version as number) > 0,
	);
	requireValid(
		validTime(canvas.width) &&
			canvas.width > 0 &&
			validTime(canvas.height) &&
			canvas.height > 0,
		"Project canvas dimensions are invalid.",
	);
	requireValid(
		validTime(fps.numerator) &&
			fps.numerator > 0 &&
			validTime(fps.denominator) &&
			fps.denominator > 0,
		"Project frame rate is invalid.",
	);
	requireValid(
		background.type === "color"
			? typeof background.color === "string"
			: background.type === "blur" &&
					typeof background.blurIntensity === "number" &&
					Number.isFinite(background.blurIntensity),
	);
	requireValid(
		Array.isArray(archive.media) && archive.media.length < MAX_ENTRIES,
	);
	const mediaIds = new Map<string, string>();
	for (const item of archive.media) {
		const media = record(item);
		requireValid(
			typeof media.id === "string" &&
				VALID_MEDIA_ID.test(media.id) &&
				!mediaIds.has(media.id),
			"Project media IDs are invalid or duplicated.",
		);
		requireValid(
			typeof media.type === "string" &&
				["video", "audio", "image"].includes(media.type),
		);
		requireValid(
			typeof media.name === "string" &&
				typeof media.filename === "string" &&
				media.filename.length <= 1000 &&
				typeof media.mime === "string" &&
				media.mime.length <= 200,
		);
		requireValid(
			validTime(media.size) &&
				entries.get(`media/${media.id}`)?.size === media.size,
			"Project media is missing or has an invalid size.",
		);
		for (const field of ["width", "height", "duration", "fps"]) {
			requireValid(
				media[field] === undefined ||
					(typeof media[field] === "number" &&
						Number.isFinite(media[field]) &&
						(media[field] as number) >= 0),
			);
		}
		mediaIds.set(media.id, media.type);
	}
	requireValid(
		entries.size === mediaIds.size + 1,
		"The project archive contains undeclared media.",
	);
	requireValid(
		Array.isArray(project.scenes) &&
			project.scenes.length > 0 &&
			project.scenes.length <= MAX_ENTRIES,
	);
	const sceneIds = new Set<string>();
	for (const item of project.scenes) {
		const scene = record(item);
		requireValid(
			validId(scene.id) &&
				!sceneIds.has(scene.id) &&
				typeof scene.name === "string" &&
				typeof scene.isMain === "boolean",
		);
		sceneIds.add(scene.id);
		const tracks = record(scene.tracks);
		requireValid(
			Array.isArray(tracks.overlay) &&
				Array.isArray(tracks.audio) &&
				Array.isArray(scene.bookmarks),
		);
		const trackIds = new Set<string>();
		const elementIds = new Set<string>();
		const main = record(tracks.main);
		requireValid(main.type === "video");
		requireValid(
			tracks.audio.every((item) => record(item).type === "audio") &&
				tracks.overlay.every((item) => record(item).type !== "audio"),
		);
		for (const item of [main, ...tracks.overlay, ...tracks.audio]) {
			const track = record(item);
			requireValid(
				validId(track.id) &&
					!trackIds.has(track.id) &&
					typeof track.name === "string" &&
					["video", "audio", "text", "graphic", "effect"].includes(
						String(track.type),
					) &&
					Array.isArray(track.elements),
			);
			trackIds.add(track.id);
			for (const item of track.elements) {
				const element = record(item);
				requireValid(
					validId(element.id) &&
						!elementIds.has(element.id) &&
						typeof element.name === "string",
				);
				elementIds.add(element.id);
				requireValid(
					[
						"video",
						"image",
						"audio",
						"text",
						"sticker",
						"graphic",
						"effect",
					].includes(String(element.type)),
				);
				const expectedTrack =
					element.type === "image"
						? "video"
						: element.type === "sticker"
							? "graphic"
							: element.type;
				requireValid(
					track.type === expectedTrack,
					"Project clips are assigned to an invalid track.",
				);
				for (const field of ["startTime", "duration", "trimStart", "trimEnd"])
					requireValid(
						validTime(element[field]),
						"Project clip timing is invalid.",
					);
				const params = record(element.params);
				requireValid(
					Object.values(params).every(
						(param) =>
							typeof param === "string" ||
							typeof param === "boolean" ||
							(typeof param === "number" && Number.isFinite(param)),
					),
					"Project clip parameters are invalid.",
				);
				validateModifiers(element);
				if (
					element.type === "video" ||
					element.type === "image" ||
					element.type === "audio"
				) {
					requireValid(
						typeof element.mediaId === "string" &&
							mediaIds.get(element.mediaId) === element.type,
						"Project clips must reference included local media.",
					);
					if (element.type === "audio")
						requireValid(
							element.sourceType === "upload",
							"Project audio must be included in the local backup.",
						);
				}
				if (element.retime !== undefined) {
					const retime = record(element.retime);
					requireValid(
						typeof retime.rate === "number" &&
							Number.isFinite(retime.rate) &&
							retime.rate > 0,
					);
				}
			}
		}
		for (const item of scene.bookmarks)
			requireValid(validTime(record(item).time));
	}
	requireValid(
		typeof project.currentSceneId === "string" &&
			sceneIds.has(project.currentSceneId),
	);
}

async function readArchiveEntries(
	file: File,
): Promise<Map<string, ArchiveEntry>> {
	requireValid(
		file.size < ZIP32_LIMIT,
		"Project files must be smaller than 4 GiB; ZIP64 backups are not supported yet.",
	);
	const tailOffset = Math.max(0, file.size - 65_557);
	const tail = new DataView(await file.slice(tailOffset).arrayBuffer());
	let endOffset = tail.byteLength - 22;
	while (
		endOffset >= 0 &&
		(tail.getUint32(endOffset, true) !== 0x06054b50 ||
			endOffset + 22 + tail.getUint16(endOffset + 20, true) !== tail.byteLength)
	)
		endOffset -= 1;
	requireValid(
		endOffset >= 0,
		"This file is not a complete Magic Cut project archive.",
	);
	const entryCount = tail.getUint16(endOffset + 10, true);
	const directorySize = tail.getUint32(endOffset + 12, true);
	const directoryOffset = tail.getUint32(endOffset + 16, true);
	requireValid(
		entryCount !== 0xffff &&
			directorySize !== ZIP32_LIMIT &&
			directoryOffset !== ZIP32_LIMIT,
		"ZIP64 project backups are not supported yet.",
	);
	requireValid(
		tail.getUint16(endOffset + 4, true) === 0 &&
			tail.getUint16(endOffset + 6, true) === 0 &&
			tail.getUint16(endOffset + 8, true) === entryCount,
		"Split ZIP archives are not supported.",
	);
	requireValid(
		entryCount > 0 &&
			entryCount <= MAX_ENTRIES &&
			directorySize <= MAX_METADATA_BYTES,
		"This file contains too many or oversized Magic Cut project entries.",
	);
	requireValid(directoryOffset + directorySize === tailOffset + endOffset);
	const directory = new DataView(
		await file
			.slice(directoryOffset, directoryOffset + directorySize)
			.arrayBuffer(),
	);
	const entries = new Map<string, ArchiveEntry>();
	let cursor = 0;
	for (let index = 0; index < entryCount; index += 1) {
		requireValid(
			cursor + 46 <= directory.byteLength &&
				directory.getUint32(cursor, true) === 0x02014b50,
		);
		const flags = directory.getUint16(cursor + 8, true);
		const compression = directory.getUint16(cursor + 10, true);
		const nameLength = directory.getUint16(cursor + 28, true);
		const extraLength = directory.getUint16(cursor + 30, true);
		const commentLength = directory.getUint16(cursor + 32, true);
		const next = cursor + 46 + nameLength + extraLength + commentLength;
		requireValid(
			next <= directory.byteLength &&
				nameLength <= 106 &&
				(flags & ~0x080e) === 0 &&
				(compression === 0 || compression === 8) &&
				directory.getUint16(cursor + 34, true) === 0,
		);
		const name = strFromU8(
			new Uint8Array(directory.buffer, cursor + 46, nameLength),
		);
		requireValid(
			(name === "project.json" || /^media\/[a-zA-Z0-9-]{1,100}$/.test(name)) &&
				!entries.has(name),
			"This file contains an invalid Magic Cut project entry or duplicate name.",
		);
		const entry: ArchiveEntry = {
			name,
			crc: directory.getUint32(cursor + 16, true),
			compressedSize: directory.getUint32(cursor + 20, true),
			size: directory.getUint32(cursor + 24, true),
			compression,
			offset: directory.getUint32(cursor + 42, true),
			dataOffset: 0,
		};
		requireValid(
			entry.size !== ZIP32_LIMIT &&
				entry.compressedSize !== ZIP32_LIMIT &&
				entry.offset !== ZIP32_LIMIT,
			"ZIP64 project backups are not supported yet.",
		);
		requireValid(
			name !== "project.json" || entry.size <= MAX_METADATA_BYTES,
			"Project metadata is too large.",
		);
		requireValid(entry.offset + 30 <= directoryOffset);
		const local = new DataView(
			await file.slice(entry.offset, entry.offset + 30).arrayBuffer(),
		);
		requireValid(
			local.getUint32(0, true) === 0x04034b50 &&
				local.getUint16(6, true) === flags &&
				local.getUint16(8, true) === compression &&
				local.getUint16(26, true) === nameLength,
		);
		if (!(flags & 8))
			requireValid(
				local.getUint32(14, true) === entry.crc &&
					local.getUint32(18, true) === entry.compressedSize &&
					local.getUint32(22, true) === entry.size,
			);
		entry.dataOffset =
			entry.offset + 30 + nameLength + local.getUint16(28, true);
		requireValid(entry.dataOffset + entry.compressedSize <= directoryOffset);
		const localName = strFromU8(
			new Uint8Array(
				await file
					.slice(entry.offset + 30, entry.offset + 30 + nameLength)
					.arrayBuffer(),
			),
		);
		requireValid(localName === name);
		entries.set(name, entry);
		cursor = next;
	}
	requireValid(cursor === directory.byteLength && entries.has("project.json"));
	const ordered = [...entries.values()].sort(
		(left, right) => left.offset - right.offset,
	);
	requireValid(ordered[0].offset === 0);
	for (let index = 1; index < ordered.length; index += 1)
		requireValid(
			ordered[index].offset >=
				ordered[index - 1].dataOffset + ordered[index - 1].compressedSize,
		);
	return entries;
}

async function extractEntry(
	file: File,
	entry: ArchiveEntry,
	directory: FileSystemDirectoryHandle,
): Promise<FileSystemFileHandle> {
	const handle = await directory.getFileHandle(entry.name.replace("/", "_"), {
		create: true,
	});
	const writable = await handle.createWritable();
	const reader = file
		.slice(entry.dataOffset, entry.dataOffset + entry.compressedSize)
		.stream()
		.getReader();
	const integrity = new ZipPassThrough(entry.name);
	integrity.ondata = () => {};
	let size = 0;
	let writes = Promise.resolve();
	const accept = (bytes: Uint8Array, final: boolean) => {
		size += bytes.length;
		requireValid(
			size <= entry.size &&
				(entry.name !== "project.json" || size <= MAX_METADATA_BYTES),
			"Project entry exceeds its declared size.",
		);
		integrity.push(bytes, final);
		if (bytes.length)
			writes = writes.then(() =>
				writable.write(bytes as Uint8Array<ArrayBuffer>),
			);
	};
	const decoder = entry.compression === 8 ? new Inflate(accept) : null;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (decoder) decoder.push(value);
			else accept(value, false);
			await writes;
		}
		if (decoder) decoder.push(new Uint8Array(), true);
		else accept(new Uint8Array(), true);
		await writes;
		requireValid(
			size === entry.size && integrity.crc >>> 0 === entry.crc,
			`Project backup contains a damaged copy of ${entry.name}.`,
		);
		await writable.close();
		return handle;
	} catch (error) {
		await writes.catch(() => {});
		await writable.abort().catch(() => {});
		throw error;
	} finally {
		reader.releaseLock();
	}
}

export async function saveProjectFile(): Promise<void> {
	const editor = EditorCore.getInstance();
	const project = {
		...editor.project.getActive(),
		scenes: editor.scenes.getScenes(),
	};
	const assets = editor.media.getAssets();
	const availableMedia = new Map(assets.map((asset) => [asset.id, asset.type]));
	const missingSources = project.scenes.flatMap((scene) =>
		[scene.tracks.main, ...scene.tracks.overlay, ...scene.tracks.audio]
			.flatMap<TimelineElement>((track) => track.elements)
			.filter(
				(element) =>
					(element.type === "video" ||
						element.type === "image" ||
						element.type === "audio") &&
					(!("mediaId" in element) ||
						availableMedia.get(element.mediaId) !== element.type),
			)
			.map((element) => element.name),
	);
	requireValid(
		missingSources.length === 0,
		`Source media is missing for: ${[...new Set(missingSources)].join(", ")}. Restore a project backup or remove and reimport the affected clips before saving a complete project file.`,
	);
	const archive: ProjectArchive = {
		format: "magic-cut",
		version: 1,
		project,
		media: assets.map(
			({ file, url: _url, thumbnailUrl: _thumbnail, ...metadata }) => ({
				...metadata,
				filename: file.name,
				mime: file.type,
				size: file.size,
			}),
		),
	};
	const metadataBytes = strToU8(JSON.stringify(archive));
	requireValid(
		metadataBytes.length <= MAX_METADATA_BYTES,
		"Project metadata is too large.",
	);
	requireValid(
		assets.length < MAX_ENTRIES &&
			metadataBytes.length +
				assets.reduce((total, asset) => total + asset.file.size + 512, 512) <
				ZIP32_LIMIT,
		"Project files must be smaller than 4 GiB; use separate projects for larger edits.",
	);
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let failure: Error | null = null;
	const zip = new Zip((error, data) => {
		if (error) failure = error;
		else chunks.push(data as Uint8Array<ArrayBuffer>);
	});
	const metadata = new ZipPassThrough("project.json");
	zip.add(metadata);
	metadata.push(metadataBytes, true);
	for (const asset of assets) {
		const entry = new ZipPassThrough(`media/${asset.id}`);
		zip.add(entry);
		try {
			const reader = asset.file.stream().getReader();
			let bytesRead = 0;
			try {
				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					bytesRead += value.length;
					entry.push(value);
					if (failure) throw failure;
				}
				requireValid(bytesRead === asset.file.size);
				entry.push(new Uint8Array(), true);
			} finally {
				reader.releaseLock();
			}
		} catch (error) {
			throw new Error(
				`Could not read source media for ${asset.name}. Restore a project backup or reimport the affected source before saving a complete project file.`,
				{ cause: error },
			);
		}
	}
	zip.end();
	if (failure) throw failure;
	const url = URL.createObjectURL(
		new Blob(chunks, { type: "application/x-magiccut-project" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = `${project.metadata.name.replace(/[^\p{L}\p{N} _.-]/gu, "_") || "Untitled"}.magiccut`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function openProjectFile(
	file: File,
): Promise<OpenProjectFileResult> {
	const archiveEntries = await readArchiveEntries(file);
	const requiredBytes = [...archiveEntries.values()].reduce(
		(total, entry) => total + entry.size * 2,
		0,
	);
	const capacity = await storageService.canStoreFile({ size: requiredBytes });
	requireValid(
		capacity.canStore,
		"Not enough browser storage to safely import this project and its media. Free local storage and try again.",
	);
	const temporaryName = `magic-cut-import-${crypto.randomUUID()}`;
	const root = await navigator.storage.getDirectory();
	const directory = await root.getDirectoryHandle(temporaryName, {
		create: true,
	});
	let imported: OpenProjectFileResult | undefined;
	let failure: unknown;
	try {
		const metadataHandle = await extractEntry(
			file,
			archiveEntries.get("project.json")!,
			directory,
		);
		const metadataFile = await metadataHandle.getFile();
		const archive: unknown = JSON.parse(
			strFromU8(new Uint8Array(await metadataFile.arrayBuffer())),
		);
		validateArchive(archive, archiveEntries);
		const project = archive.project;
		project.metadata.id = crypto.randomUUID();
		project.metadata.name = `${String(project.metadata.name).slice(0, 200)} (imported)`;
		project.metadata.createdAt = new Date(project.metadata.createdAt);
		project.metadata.updatedAt = new Date();
		project.scenes = project.scenes.map((scene) => ({
			...scene,
			createdAt: new Date(scene.createdAt),
			updatedAt: new Date(scene.updatedAt),
		}));
		if (
			!Number.isFinite(project.metadata.createdAt.getTime()) ||
			project.scenes.some(
				(scene) =>
					!Number.isFinite(scene.createdAt.getTime()) ||
					!Number.isFinite(scene.updatedAt.getTime()),
			)
		)
			throw new Error("Project dates are damaged.");
		const assets: MediaAsset[] = [];
		for (const media of archive.media) {
			const handle = await extractEntry(
				file,
				archiveEntries.get(`media/${media.id}`)!,
				directory,
			);
			const mediaFile = await handle.getFile();
			if (mediaFile.size !== media.size)
				throw new Error(
					`Project backup contains a damaged copy of ${media.name}.`,
				);
			assets.push({
				...media,
				file: new File([mediaFile], media.filename, { type: media.mime }),
			});
		}
		try {
			for (const asset of assets)
				await storageService.saveMediaAsset({
					projectId: project.metadata.id,
					mediaAsset: asset,
				});
			await storageService.saveProject({ project });
		} catch (error) {
			const cleanup = await Promise.allSettled([
				storageService.deleteProjectMedia({ projectId: project.metadata.id }),
				storageService.deleteProject({ id: project.metadata.id }),
			]);
			const cleanupErrors = cleanup.flatMap((result) =>
				result.status === "rejected" ? [result.reason] : [],
			);
			if (cleanupErrors.length > 0) {
				const message =
					error instanceof Error
						? error.message
						: "Project file could not be opened.";
				throw new AggregateError(
					[error, ...cleanupErrors],
					`${message} Some partially imported project files could not be removed; some browser storage may remain in use.`,
					{ cause: error },
				);
			}
			throw error;
		}
		imported = { projectId: project.metadata.id };
		return imported;
	} catch (error) {
		failure = error;
		throw error;
	} finally {
		try {
			await root.removeEntry(temporaryName, { recursive: true });
		} catch (cleanupError) {
			if (imported) {
				imported.cleanupWarning =
					"Your project was opened, but temporary import files could not be removed. Some browser storage may remain in use.";
			} else {
				const message =
					failure instanceof Error
						? failure.message
						: "Project file could not be opened.";
				throw new AggregateError(
					[failure, cleanupError],
					`${message} Temporary import files also could not be removed; some browser storage may remain in use.`,
					{ cause: failure },
				);
			}
		}
	}
}
