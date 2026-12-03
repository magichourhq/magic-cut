import { rmSync } from "node:fs";
import { stat, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import ts from "typescript";

const sourceRoot = fileURLToPath(new URL("../../web/src/", import.meta.url));
const temporary = await mkdtemp(
	resolve(tmpdir(), "magic-cut-clone-command-test-"),
);
process.once("exit", () => rmSync(temporary, { recursive: true, force: true }));
const fixturePath = resolve(temporary, "fixture.mjs");
await writeFile(
	fixturePath,
	`
export class EditorCore { static getInstance() { return globalThis.__cloneFixture.editor; } }
export const generateUUID = () => "generated-" + ++globalThis.__cloneFixture.generatedIds;
export const ZERO_MEDIA_TIME = 0;
export const TICKS_PER_SECOND = 120000;
export const mediaTime = ({ ticks }) => ticks;
export const mediaTimeFromSeconds = ({ seconds }) => Math.round(seconds * 120000);
export const addMediaTime = ({ a, b }) => a + b;
export const subMediaTime = ({ a, b }) => a - b;
export const maxMediaTime = ({ a, b }) => Math.max(a, b);
export const minMediaTime = ({ a, b }) => Math.min(a, b);
export const roundMediaTime = ({ time }) => Math.round(time);
export const DEFAULTS = { element: { volume: 0 } };
export const requiresMediaId = ({ element }) => element.type === "video" || element.type === "image" || (element.type === "audio" && element.sourceType === "upload");
export const floatToFrameRate = (value) => ({ numerator: value, denominator: 1 });
export const graphicsRegistry = { has: () => false };
export const registerDefaultGraphics = () => {};
export const formatLinearRgba = () => { throw new Error("Color conversion is outside this numeric-channel fixture"); };
export const parseColorToLinearRgba = () => { throw new Error("Color conversion is outside this numeric-channel fixture"); };
export const isRetimableElement = (element) => element.type === "video" || element.type === "audio";
export const isVisualElement = (element) => ["video", "image", "text", "graphic", "sticker"].includes(element.type);
export const isAnimationPath = (path) => ["volume", "transform.positionX", "opacity", "effects.owned-effect.params.amount"].includes(path);
export const resolveAnimationTarget = ({ path }) => isAnimationPath(path) ? {
  channelLayout: { kind: "leaf", component: { key: "value", valueKind: "scalar" } },
  coerceValue: ({ value }) => typeof value === "number" ? value : null,
} : null;
`,
);
const fixtureUrl = pathToFileURL(fixturePath).href;
const modulePaths = new Map();
const explicitFixtureAliases = new Set([
	"@/core",
	"@/utils/id",
	"@/wasm",
	"@/params",
	"@/timeline/defaults",
	"@/timeline/animation-targets",
	"@/timeline/element-utils",
	"@/fps/utils",
	"@/graphics",
]);
const commandBasenames = new Set([
	"duplicate-elements.ts",
	"paste.ts",
	"paste-keyframes.ts",
	"toggle-source-audio-separation.ts",
	"insert-element.ts",
	"upsert-keyframe.ts",
	"upsert-effect-param-keyframe.ts",
	"split-elements.ts",
	"move-elements.ts",
]);
async function findSource(path) {
	for (const candidate of [
		path,
		`${path}.ts`,
		`${path}.tsx`,
		resolve(path, "index.ts"),
	]) {
		try {
			if ((await stat(candidate)).isFile()) return candidate;
		} catch {}
	}
	throw new Error(`Cannot resolve actual source ${path}`);
}
async function loadSource(path) {
	const actual = await findSource(path);
	if (modulePaths.has(actual)) return modulePaths.get(actual);
	const output = resolve(
		temporary,
		`${modulePaths.size}-${basename(actual)}.mjs`,
	);
	const url = pathToFileURL(output).href;
	modulePaths.set(actual, url);
	const overridePath =
		process.env.MAGIC_CUT_CLONE_COMMAND_SOURCE_DIR &&
		commandBasenames.has(basename(actual))
			? resolve(
					process.env.MAGIC_CUT_CLONE_COMMAND_SOURCE_DIR,
					basename(actual),
				)
			: null;
	const overridden =
		overridePath && (await stat(overridePath).catch(() => null))?.isFile()
			? overridePath
			: actual;
	let javascript = ts.transpileModule(await readFile(overridden, "utf8"), {
		compilerOptions: {
			module: ts.ModuleKind.ESNext,
			target: ts.ScriptTarget.ES2022,
		},
	}).outputText;
	const specifiers = [...javascript.matchAll(/from\s*["']([^"']+)["']/g)].map(
		(match) => match[1],
	);
	for (const specifier of new Set(specifiers)) {
		let dependency;
		if (
			explicitFixtureAliases.has(specifier) ||
			(actual.endsWith("/animation/keyframe-query.ts") &&
				specifier === "./path")
		)
			dependency = fixtureUrl;
		else if (specifier === "@/animation") dependency = await animationModule();
		else if (specifier === "@/timeline") dependency = await timelineModule();
		else if (specifier === "@/retime")
			dependency = await loadSource(resolve(sourceRoot, "retime/split.ts"));
		else
			dependency = await loadSource(
				specifier.startsWith("@/")
					? resolve(sourceRoot, specifier.slice(2))
					: resolve(dirname(actual), specifier),
			);
		javascript = javascript.replaceAll(
			JSON.stringify(specifier),
			JSON.stringify(dependency),
		);
	}
	await mkdir(dirname(output), { recursive: true });
	await writeFile(output, javascript);
	return url;
}
let animationUrl;
async function animationModule() {
	if (animationUrl) return animationUrl;
	const filename = resolve(temporary, "animation-facade.mjs");
	animationUrl = pathToFileURL(filename).href;
	const keyframes = await loadSource(
		resolve(sourceRoot, "animation/keyframes.ts"),
	);
	const query = await loadSource(
		resolve(sourceRoot, "animation/keyframe-query.ts"),
	);
	const effectPath = await loadSource(
		resolve(sourceRoot, "animation/effect-param-channel.ts"),
	);
	await writeFile(
		filename,
		`export * from ${JSON.stringify(keyframes)}; export * from ${JSON.stringify(query)}; export { buildEffectParamPath } from ${JSON.stringify(effectPath)};`,
	);
	return animationUrl;
}
let timelineUrl;
async function timelineModule() {
	if (timelineUrl) return timelineUrl;
	const filename = resolve(temporary, "timeline-facade.mjs");
	timelineUrl = pathToFileURL(filename).href;
	const updates = await loadSource(
		resolve(sourceRoot, "timeline/track-element-update.ts"),
	);
	await writeFile(
		filename,
		`export * from ${JSON.stringify(updates)}; export { isRetimableElement } from ${JSON.stringify(fixtureUrl)};`,
	);
	return timelineUrl;
}
const load = async (path) =>
	import(await loadSource(resolve(sourceRoot, path)));
const { CommandManager } = await load("core/managers/commands.ts");

const scalarKey = (id, time = 0, value = 0) => ({
	id,
	time,
	value,
	segmentToNext: "linear",
	tangentMode: "auto",
});
const element = (id = "picture", type = "video") => ({
	id,
	type,
	mediaId: "owned-source",
	name: id,
	sourceType: "upload",
	startTime: 0,
	duration: 1440000,
	trimStart: 0,
	trimEnd: 0,
	sourceDuration: 1440000,
	params: { "transform.positionX": 0, volume: 0, muted: false },
	animations: { volume: { keys: [scalarKey("source-volume")] } },
});
const initialTracks = () => ({
	main: { id: "main", type: "video", elements: [element()] },
	overlay: [],
	audio: [],
});
const allTracks = (tracks) => [...tracks.overlay, tracks.main, ...tracks.audio];
function environment(tracks = initialTracks()) {
	let current = structuredClone(tracks);
	let selection = {
		selectedElements: [{ trackId: "main", elementId: "picture" }],
	};
	const settings = {
		canvasSize: { width: 1080, height: 1920 },
		fps: { numerator: 30, denominator: 1 },
	};
	const settingUpdates = [];
	const editor = {
		scenes: {
			getActiveScene: () => ({ tracks: current }),
			getActiveSceneOrNull: () => ({ tracks: current }),
		},
		timeline: {
			updateTracks: (next) => {
				current = next;
			},
		},
		media: {
			getAssets: () => [{ id: "owned-source", type: "video", hasAudio: true }],
		},
		project: {
			getActive: () => ({ settings }),
			updateSettings: ({ settings: next, pushHistory }) => {
				settingUpdates.push({ settings: structuredClone(next), pushHistory });
				Object.assign(settings, next);
			},
		},
		selection: {
			getSnapshot: () => structuredClone(selection),
			applySelectionPatch: ({ patch }) => {
				selection = { ...selection, ...structuredClone(patch) };
				return structuredClone(selection);
			},
			restoreSnapshot: ({ snapshot }) => {
				selection = structuredClone(snapshot);
			},
		},
	};
	globalThis.__cloneFixture = { editor, generatedIds: 0 };
	return {
		manager: new CommandManager(editor),
		read: () => structuredClone(current),
		selected: () => structuredClone(selection.selectedElements),
		editor,
		settings,
		settingUpdates,
	};
}
function selectedTarget({ read, selected }) {
	const reference = selected()[0];
	const track = allTracks(read()).find(
		(entry) => entry.id === reference?.trackId,
	);
	return track?.elements.find((entry) => entry.id === reference?.elementId);
}

export {
	load,
	environment,
	initialTracks,
	allTracks,
	selectedTarget,
	scalarKey,
	element,
};
