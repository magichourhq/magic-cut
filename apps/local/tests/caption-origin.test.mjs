import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const built = await build({
	entryPoints: [fileURLToPath(new URL("../src/Captions.tsx", import.meta.url))],
	bundle: true,
	platform: "browser",
	format: "esm",
	target: "es2022",
	write: false,
	plugins: [
		{
			name: "caption-ui-environment",
			setup(builder) {
				builder.onResolve(
					{
						filter:
							/^(react(?:\/jsx-runtime)?|@\/.*|\.\/transcription-service)$/,
					},
					({ path }) => ({ path, namespace: "caption-test" }),
				);
				builder.onLoad(
					{ filter: /.*/, namespace: "caption-test" },
					({ path }) => {
						const runtime = "globalThis.__captionOriginEnvironment";
						const modules = {
							react: `export const useRef = value => ({current:value}); export const useState = value => [value, next => ${runtime}.stateUpdates.push(next)]; export const useEffect = setup => ${runtime}.effects.push(setup);`,
							"react/jsx-runtime":
								"export const jsx=(type,props)=>({type,props});export const jsxs=jsx;",
							"@/components/ui/button": 'export const Button="button";',
							"@/editor/use-editor": `export const useEditor=selector=>selector?selector(${runtime}.editor):${runtime}.editor;`,
							"@/media/mediabunny": `export const extractTimelineAudio=(...args)=>${runtime}.extract(...args);`,
							"@/media/audio": `export const decodeAudioToFloat32=(...args)=>${runtime}.decode(...args);`,
							"@/transcription/caption":
								"export const buildCaptionChunks=({segments})=>segments.map(segment=>({text:segment.text,startTime:segment.start,duration:segment.end-segment.start}));",
							"@/subtitles/insert": `export const insertCaptionChunksAsTextTrack=({captions})=>{${runtime}.insertions.push({projectId:${runtime}.project.metadata.id,sceneId:${runtime}.scene.id,captions});return "caption-track";};`,
							"@/subtitles/build-subtitle-text-element":
								"export const buildSubtitleTextElement=({caption})=>caption;",
							"@/subtitles/parse":
								"export const parseSubtitleFile=({input})=>({captions:[{text:input,startTime:0,duration:1}],skippedCueCount:0});",
							"@/commands":
								"export class InsertElementCommand {constructor(value){this.value=value;}} export class BatchCommand {constructor(value){this.value=value;}}",
							"@/wasm":
								"export const mediaTimeFromSeconds=({seconds})=>seconds*120000;export const mediaTimeToSeconds=({time})=>time/120000;",
							"./transcription-service": `export const transcriptionService={checkAvailability:(...args)=>${runtime}.availability(...args),transcribe:(...args)=>${runtime}.transcribe(...args),cancel:()=>${runtime}.cancelCount++};`,
						};
						if (!(path in modules))
							throw new Error(`Unexpected production dependency: ${path}`);
						return { contents: modules[path], loader: "js" };
					},
				);
			},
		},
	],
});
const { Captions } = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);
const result = {
	text: "Only scene A owns this result.",
	segments: [{ text: "Only scene A owns this result.", start: 0, end: 1 }],
};
const deferred = () => {
	let resolve;
	const promise = new Promise((complete) => {
		resolve = complete;
	});
	return { promise, resolve };
};
const flush = async () => {
	for (let step = 0; step < 20; step += 1) await Promise.resolve();
};
const flattenText = (node) =>
	typeof node === "string"
		? node
		: Array.isArray(node)
			? node.map(flattenText).join("")
			: node?.props
				? flattenText(node.props.children)
				: "";
const find = (node, predicate) => {
	if (!node || typeof node !== "object") return null;
	if (predicate(node)) return node;
	for (const child of Array.isArray(node) ? node : [node.props?.children]) {
		const match = find(child, predicate);
		if (match) return match;
	}
	return null;
};

function mount() {
	const projectListeners = new Set();
	const sceneListeners = new Set();
	const environment = {
		project: {
			metadata: { id: "project-A" },
			currentSceneId: "scene-A",
			settings: { canvasSize: { width: 1080, height: 1920 } },
		},
		scene: {
			id: "scene-A",
			tracks: { overlay: [], main: { muted: false }, audio: [] },
		},
		effects: [],
		stateUpdates: [],
		insertions: [],
		cancelCount: 0,
		availability: async () => {},
		extract: async () => new Blob(),
		decode: async () => ({ samples: new Float32Array([0.2]) }),
		transcribe: async () => result,
	};
	environment.editor = {
		project: {
			getActiveOrNull: () => environment.project,
			getActive: () => environment.project,
			subscribe: (callback) => {
				projectListeners.add(callback);
				return () => projectListeners.delete(callback);
			},
		},
		scenes: {
			getActiveScene: () => environment.scene,
			getActiveSceneOrNull: () => environment.scene,
			subscribe: (callback) => {
				sceneListeners.add(callback);
				return () => sceneListeners.delete(callback);
			},
		},
		timeline: { getTotalDuration: () => 120000 },
		media: { getAssets: () => [] },
	};
	globalThis.__captionOriginEnvironment = environment;
	const tree = Captions();
	const cleanups = environment.effects.map((setup) => setup());
	return {
		environment,
		generate: () =>
			find(
				tree,
				(node) =>
					node.type === "button" &&
					flattenText(node) === "Generate English captions",
			).props.onClick(),
		importFile: (file) =>
			find(
				tree,
				(node) => node.props?.["aria-label"] === "Import subtitle file",
			).props.onChange({ target: { files: [file], value: "selected" } }),
		changeOrigin: (sceneId, projectId = environment.project.metadata.id) => {
			environment.project = {
				...environment.project,
				metadata: { id: projectId },
				currentSceneId: sceneId,
			};
			environment.scene = { ...environment.scene, id: sceneId };
			for (const callback of [...projectListeners, ...sceneListeners])
				callback();
		},
		unmount: () => cleanups.forEach((cleanup) => cleanup?.()),
	};
}

for (const stage of ["availability", "extract", "decode", "transcribe"])
	test(`generation cannot insert into another scene after delayed ${stage}`, async () => {
		const mounted = mount();
		const gate = deferred();
		const values = {
			availability: undefined,
			extract: new Blob(),
			decode: { samples: new Float32Array([0.2]) },
			transcribe: result,
		};
		mounted.environment[stage] = () => gate.promise;
		mounted.generate();
		await flush();
		mounted.changeOrigin("scene-B");
		gate.resolve(values[stage]);
		await flush();
		assert.deepEqual(mounted.environment.insertions, []);
		assert.ok(mounted.environment.cancelCount > 0);
		mounted.unmount();
	});

test("project changes with reused scene IDs and A-B-A scene switches invalidate old generation", async () => {
	for (const projectChange of [false, true]) {
		const mounted = mount();
		const gate = deferred();
		mounted.environment.transcribe = () => gate.promise;
		mounted.generate();
		await flush();
		if (projectChange) mounted.changeOrigin("scene-A", "project-B");
		else {
			mounted.changeOrigin("scene-B");
			mounted.changeOrigin("scene-A");
		}
		gate.resolve(result);
		await flush();
		assert.deepEqual(mounted.environment.insertions, []);
		mounted.unmount();
	}
});

test("delayed SRT/ASS reads cannot write across scene/project changes or unmount", async () => {
	for (const action of ["scene", "project", "unmount"]) {
		const mounted = mount();
		const gate = deferred();
		mounted.importFile({
			name: action === "project" ? "owned.ass" : "owned.srt",
			text: () => gate.promise,
		});
		if (action === "unmount") mounted.unmount();
		else
			mounted.changeOrigin(
				action === "scene" ? "scene-B" : "scene-A",
				action === "project" ? "project-B" : "project-A",
			);
		gate.resolve("Owned subtitle text.");
		await flush();
		assert.deepEqual(mounted.environment.insertions, []);
		if (action !== "unmount") mounted.unmount();
	}
});

test("same-origin generation and manual subtitle imports remain available", async () => {
	const mounted = mount();
	mounted.generate();
	await flush();
	assert.equal(mounted.environment.insertions.length, 1);
	mounted.importFile({
		name: "owned.srt",
		text: async () => "Manual captions still work.",
	});
	await flush();
	assert.equal(mounted.environment.insertions.length, 2);
	assert.ok(
		mounted.environment.insertions.every(
			(insertion) =>
				insertion.sceneId === "scene-A" && insertion.projectId === "project-A",
		),
	);
	mounted.unmount();
});

test("projects without persisted currentSceneId use their actual active scene", async () => {
	const mounted = mount();
	delete mounted.environment.project.currentSceneId;
	mounted.generate();
	await flush();
	assert.equal(mounted.environment.insertions.length, 1);
	assert.equal(mounted.environment.insertions[0].sceneId, "scene-A");
	mounted.unmount();
});
