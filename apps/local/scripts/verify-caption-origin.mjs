import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const base = process.env.MAGIC_CUT_TEST_URL ?? "http://127.0.0.1:4189";
const baseline = process.env.MAGIC_CUT_EXPECT_ORIGIN_LEAK === "1";
const output = resolve(
	repository,
	"examples/verification/caption-origin",
	baseline ? "baseline" : "fixed",
);
await mkdir(output, { recursive: true });
const entries = unzipSync(
	await readFile(
		resolve(
			repository,
			"releases/clean-install/magic-cut-linux-arm64/example/MagicCut-thirty-seconds.magiccut",
		),
	),
);
const fixture = JSON.parse(strFromU8(entries["project.json"]));
const first = fixture.project.scenes[0];
first.tracks.overlay = [];
first.tracks.main.elements = [];
first.tracks.audio = first.tracks.audio.filter((track) =>
	track.elements.some((element) => element.name === "voiceover.wav"),
);
const second = {
	...structuredClone(first),
	id: "caption-scene-B",
	name: "Second Scene",
	isMain: false,
	tracks: {
		overlay: [],
		audio: [],
		main: {
			...structuredClone(first.tracks.main),
			id: "caption-main-B",
			elements: [],
		},
	},
};
fixture.project.scenes = [first, second];
fixture.project.currentSceneId = first.id;
entries["project.json"] = strToU8(JSON.stringify(fixture));
const fixturePath = resolve(output, "owned-two-scenes.magiccut");
await writeFile(fixturePath, zipSync(entries, { level: 0 }));
const receipt = {
	startedAt: new Date().toISOString(),
	base,
	baseline,
	description:
		"Actual caption panel and Manage Scenes UI with a delayed real local model-config fetch or delayed owned File.text. The generation case proves cancellation during pack verification, not forced late inference completion; actual-component regressions cover every asynchronous completion boundary. Reads actual downloaded project ZIPs; no editor-state hooks. Only owned procedural media.",
	checks: {},
	outsideRequests: [],
	pageErrors: [],
	sourceSha256: baseline
		? null
		: createHash("sha256")
				.update(
					await readFile(resolve(repository, "apps/local/src/Captions.tsx")),
				)
				.digest("hex"),
	baselinePackageManifestSha256: baseline
		? createHash("sha256")
				.update(
					await readFile(
						resolve(
							repository,
							"releases/clean-install/magic-cut-linux-arm64/SHA256SUMS",
						),
					),
				)
				.digest("hex")
		: null,
};
const browser = await chromium.launch({
	executablePath: "/snap/chromium/current/usr/lib/chromium-browser/chrome",
	headless: true,
	args: [
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--use-angle=swiftshader",
		"--enable-unsafe-swiftshader",
	],
});
let context;
let page;
let releaseModel;
const save = async (name) => {
	const pending = page.waitForEvent("download");
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.click();
	const path = resolve(output, name);
	await (await pending).saveAs(path);
	return JSON.parse(strFromU8(unzipSync(await readFile(path))["project.json"]));
};
try {
	for (const mode of baseline
		? ["subtitle-file"]
		: ["generation", "subtitle-file"]) {
		context = await browser.newContext({
			viewport: { width: 1600, height: 1000 },
			acceptDownloads: true,
		});
		await context.addInitScript(() => {
			const original = File.prototype.text;
			File.prototype.text = async function () {
				if (this.name === "delayed-owned.srt")
					await new Promise((resolveDelay) => setTimeout(resolveDelay, 3000));
				return original.call(this);
			};
		});
		let modelRequested;
		const modelReady = new Promise((resolveReady) => {
			modelRequested = resolveReady;
		});
		const modelReleased = new Promise((resolveRelease) => {
			releaseModel = resolveRelease;
		});
		await context.route(
			"**/models/whisper-tiny.en/config.json",
			async (route) => {
				receipt.delayedModelRequests ??= [];
				receipt.delayedModelRequests.push(route.request().url());
				modelRequested();
				await modelReleased;
				await route.continue().catch(() => {});
			},
		);
		context.on("request", (request) => {
			const url = new URL(request.url());
			if (
				url.origin !== new URL(base).origin &&
				!["blob:", "data:"].includes(url.protocol)
			)
				receipt.outsideRequests.push(url.href);
		});
		page = await context.newPage();
		page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error") {
				receipt.consoleErrors ??= [];
				receipt.consoleErrors.push(message.text());
			}
		});
		await page.goto(base);
		await page
			.getByLabel("Open a Magic Cut project file", { exact: true })
			.setInputFiles(fixturePath);
		await page
			.getByRole("button", { name: "Save project file", exact: true })
			.waitFor();
		await page.getByRole("tab", { name: "Captions", exact: true }).click();
		const panel = page.locator('div[aria-label="Captions"]');
		if (mode === "generation") {
			await panel
				.getByRole("button", { name: "Generate English captions", exact: true })
				.click();
			await modelReady;
		} else {
			await panel
				.getByLabel("Import subtitle file", { exact: true })
				.setInputFiles({
					name: "delayed-owned.srt",
					mimeType: "application/x-subrip",
					buffer: Buffer.from(
						"1\n00:00:00,000 --> 00:00:01,000\nLate result from scene A\n",
					),
				});
		}
		await page
			.getByRole("button", { name: "Manage scenes", exact: true })
			.click();
		await page
			.getByRole("button", { name: "Second Scene", exact: true })
			.click();
		await page.keyboard.press("Escape");
		if (mode === "generation") {
			await panel
				.getByRole("button", { name: "Generate English captions", exact: true })
				.waitFor({ state: "visible" });
			assert.equal(
				await panel
					.getByRole("button", { name: "Cancel", exact: true })
					.count(),
				0,
			);
			releaseModel();
		}
		await panel
			.getByLabel("Manual caption", { exact: true })
			.fill("Scene B manual caption");
		await panel
			.getByRole("button", { name: "Add caption", exact: true })
			.click();
		await page.waitForTimeout(3600);
		const saved = await save(`${mode}-after-completion.magiccut`);
		const destination = saved.project.scenes.find(
			(scene) => scene.name === "Second Scene",
		);
		const text = destination.tracks.overlay
			.flatMap((track) => track.elements)
			.map((element) => element.params.content.replace(/\s+/g, " "));
		const leaked = text.some((value) =>
			value.includes("Late result from scene A"),
		);
		assert.equal(leaked, baseline);
		assert.ok(text.includes("Scene B manual caption"));
		if (!baseline) {
			await page.keyboard.press("Control+z");
			const undone = await save(`${mode}-after-one-undo.magiccut`);
			assert.equal(
				undone.project.scenes
					.find((scene) => scene.name === "Second Scene")
					.tracks.overlay.flatMap((track) => track.elements).length,
				0,
			);
		}
		receipt.checks[mode] = {
			status: baseline ? "reproduced" : "passed",
			destinationText: text,
			leaked,
			proofScope:
				mode === "generation"
					? "Scene switch cancels real local model pack verification and preserves destination edits and undo."
					: baseline
						? "Delayed File.text completes after scene switch; the old package inserts the stale import into B."
						: "Delayed File.text completes after scene switch; destination rejects the stale import.",
			undoResult: baseline
				? "not asserted for baseline"
				: "One undo removes only the B manual edit; no stale caption command polluted B history.",
		};
		await page.screenshot({ path: resolve(output, `${mode}.png`) });
		await context.close();
	}
	assert.deepEqual(receipt.outsideRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
} catch (error) {
	receipt.failure = error.stack ?? String(error);
	receipt.failureBody = await page
		?.locator("body")
		.innerText()
		.catch(() => "");
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
	process.exitCode = 1;
} finally {
	releaseModel?.();
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "receipt.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	await context?.close().catch(() => {});
	await browser.close();
	console.log(JSON.stringify(receipt, null, 2));
}
