import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import {
	openProjectFile,
	setupStorage,
	manifest,
	archiveWithMedia,
} from "./project-file.test.mjs";

let randomState = 0x4d414749;
function randomInteger(maximum) {
	randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
	return randomState % maximum;
}

test("property: generated stored/deflated archives preserve exact owned payloads", async () => {
	for (let iteration = 0; iteration < 96; iteration += 1) {
		const state = setupStorage();
		const archive = manifest();
		const entries = {};
		const expected = [];
		for (let index = 0; index < randomInteger(4); index += 1) {
			const bytes = Uint8Array.from({ length: randomInteger(1025) }, () =>
				randomInteger(256),
			);
			const id = `owned-${iteration}-${index}`;
			archive.media.push({
				id,
				name: id,
				type: "video",
				filename: `${id}.mp4`,
				mime: "video/mp4",
				size: bytes.length,
			});
			entries[`media/${id}`] = bytes;
			expected.push(bytes);
		}
		entries["project.json"] = strToU8(JSON.stringify(archive));
		await openProjectFile(
			new File(
				[zipSync(entries, { level: [0, 1, 6, 9][iteration % 4] })],
				`owned-${iteration}.magiccut`,
			),
		);
		assert.equal(state.projects.length, 1);
		assert.equal(state.directories.size, 0);
		assert.deepEqual(
			state.media.map((item) => item.bytes),
			expected,
		);
	}
	console.log(
		JSON.stringify({
			property: "valid archive preservation",
			cases: 96,
			deterministicSeed: "0x4d414749",
		}),
	);
});

test("property: bounded byte mutations reject safely or preserve original media", async () => {
	const { archive, bytes } = archiveWithMedia();
	const original = zipSync({
		"project.json": strToU8(JSON.stringify(archive)),
		"media/clip1": bytes,
	});
	let rejected = 0;
	let acceptedUnchanged = 0;
	for (let iteration = 0; iteration < 384; iteration += 1) {
		const state = setupStorage();
		const mutated = original.slice();
		for (let index = 0; index < 1 + (iteration % 3); index += 1)
			mutated[randomInteger(mutated.length)] ^= 1 << randomInteger(8);
		try {
			await openProjectFile(new File([mutated], "mutated.magiccut"));
			acceptedUnchanged += 1;
			assert.equal(state.projects.length, 1);
			assert.equal(state.media.length, 1);
			assert.deepEqual(state.media[0].bytes, bytes);
		} catch (error) {
			if (error instanceof assert.AssertionError) throw error;
			rejected += 1;
			assert.equal(state.projects.length, 0);
			assert.equal(state.media.length, 0);
		}
		assert.equal(state.directories.size, 0);
	}
	console.log(
		JSON.stringify({
			property: "byte mutation safety",
			cases: 384,
			rejected,
			acceptedUnchanged,
		}),
	);
});

test("property: every bounded tail truncation rejects before commit", async () => {
	const original = zipSync({
		"project.json": strToU8(JSON.stringify(manifest())),
	});
	for (let length = 1; length <= Math.min(128, original.length); length += 1) {
		const state = setupStorage();
		await assert.rejects(
			openProjectFile(
				new File([original.slice(0, -length)], "truncated.magiccut"),
			),
		);
		assert.equal(state.projects.length, 0);
		assert.equal(state.directories.size, 0);
	}
	console.log(
		JSON.stringify({
			property: "tail truncation rejection",
			cases: Math.min(128, original.length),
		}),
	);
});

test("property: malformed masks that break the actual font scan reject before commit", async () => {
	const source = await readFile(
		new URL("../../web/src/timeline/element-utils.ts", import.meta.url),
		"utf8",
	);
	const parsed = ts.createSourceFile(
		"element-utils.ts",
		source,
		ts.ScriptTarget.Latest,
		true,
	);
	const declaration = parsed.statements.find(
		(statement) =>
			ts.isFunctionDeclaration(statement) &&
			statement.name?.text === "getElementFontFamilies",
	);
	assert.ok(declaration);
	const javascript = ts.transpileModule(declaration.getText(parsed), {
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
		},
	}).outputText;
	const { getElementFontFamilies } = await import(
		`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
	);
	const failures = [];
	for (const masks of [{}, [null], [{ type: "text", params: null }]]) {
		const state = setupStorage();
		const { archive, bytes } = archiveWithMedia();
		archive.project.scenes[0].tracks.main.elements.push({
			id: "video-element",
			name: "Owned clip",
			type: "video",
			mediaId: "clip1",
			duration: 1_000_000,
			startTime: 0,
			trimStart: 0,
			trimEnd: 0,
			params: {},
			masks,
		});
		let errorMessage;
		assert.throws(() => {
			try {
				getElementFontFamilies({ tracks: archive.project.scenes[0].tracks });
			} catch (error) {
				errorMessage = error.message;
				throw error;
			}
		}, TypeError);
		await assert.rejects(
			openProjectFile(
				new File(
					[
						zipSync({
							"project.json": strToU8(JSON.stringify(archive)),
							"media/clip1": bytes,
						}),
					],
					"malformed-mask.magiccut",
				),
			),
		);
		assert.equal(state.projects.length, 0);
		assert.equal(state.media.length, 0);
		assert.equal(state.directories.size, 0);
		failures.push({
			masks,
			committedBeforeFailure: false,
			actualLoadError: errorMessage,
		});
	}
	console.log(
		JSON.stringify({
			property:
				"Malformed optional masks reject before commit rather than breaking the project-load font scan",
			cases: failures,
		}),
	);
});
