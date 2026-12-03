import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	startPackagedServer,
	readPackageIdentity,
} from "./packaged-server.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
let base = process.env.MAGIC_CUT_TEST_URL || "http://127.0.0.1:4186";
const label = process.env.MAGIC_CUT_TEST_LABEL || "dev";
assert.match(label, /^[a-z0-9-]+$/);
const packageDirectory = process.env.MAGIC_CUT_PACKAGE_DIR || process.argv[2];
if (label === "production" && !packageDirectory)
	throw new Error(
		"Production proof requires an explicit package directory and its own packaged server.",
	);
const output = resolve(
	repository,
	"examples/verification/workspace-lock",
	label,
);
const profile = await mkdtemp(resolve(tmpdir(), "magic-cut-workspace-lock-"));
const lockName = "magic-cut-local-workspace-v1";
const sourcePaths = [
	"apps/local/src/App.tsx",
	"apps/local/src/WorkspaceGate.tsx",
	"apps/local/src/workspace-lock.ts",
	"apps/web/src/core/managers/project-manager.ts",
	"apps/web/src/services/storage/service.ts",
];
const sourceDigests = () =>
	Promise.all(
		sourcePaths.map(async (path) => ({
			path,
			sha256: createHash("sha256")
				.update(await readFile(resolve(repository, path)))
				.digest("hex"),
		})),
	);
const receipt = {
	startedAt: new Date().toISOString(),
	base,
	label,
	kind: "Actual application in same-profile tabs, native Web Locks close/crash handoff, unsupported-API fail-closed check, and actual WorkspaceGate component with development React StrictMode in an isolated routed test document.",
	externalRequests: [],
	pageErrors: [],
	browserConsole: [],
	sourcesBefore: await sourceDigests(),
};
await mkdir(output, { recursive: true });
let context;
let page;
let ownedServer;

async function instrumentStorage(target) {
	await target.addInitScript(() => {
		window.__storageCalls = { indexedDB: [], opfs: 0 };
		const originalOpen = IDBFactory.prototype.open;
		IDBFactory.prototype.open = function (...args) {
			if (String(args[0]).startsWith("video-editor-"))
				window.__storageCalls.indexedDB.push(String(args[0]));
			return originalOpen.apply(this, args);
		};
		const originalDirectory = navigator.storage.getDirectory.bind(
			navigator.storage,
		);
		navigator.storage.getDirectory = (...args) => {
			window.__storageCalls.opfs += 1;
			return originalDirectory(...args);
		};
	});
}

const heldLocks = (target) =>
	target.evaluate(
		async (name) =>
			(await navigator.locks.query()).held.filter((lock) => lock.name === name),
		lockName,
	);

try {
	if (packageDirectory) {
		ownedServer = await startPackagedServer(packageDirectory);
		base = ownedServer.baseUrl;
		receipt.base = base;
		receipt.package = ownedServer.identity;
		receipt.ownedServer = { pid: ownedServer.server.pid, baseUrl: base };
	}
	context = await chromium.launchPersistentContext(profile, {
		executablePath:
			process.env.MAGIC_CUT_CHROMIUM ||
			"/snap/chromium/current/usr/lib/chromium-browser/chrome",
		headless: true,
		acceptDownloads: true,
		viewport: { width: 1440, height: 1000 },
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--use-angle=swiftshader",
			"--enable-unsafe-swiftshader",
		],
	});
	context.on("page", (target) => {
		target.on("pageerror", (error) => receipt.pageErrors.push(error.message));
		target.on("console", (message) => {
			if (message.type() === "error" || message.text().includes("vite"))
				receipt.browserConsole.push(message.text());
		});
	});
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (
			url.origin !== new URL(base).origin &&
			!["blob:", "data:"].includes(url.protocol)
		) {
			receipt.externalRequests.push(url.href);
			await route.abort();
		} else await route.continue();
	});
	page = context.pages()[0] || (await context.newPage());
	page.on("pageerror", (error) => receipt.pageErrors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error" || message.text().includes("vite"))
			receipt.browserConsole.push(message.text());
	});
	page.setDefaultTimeout(20000);
	await page.goto(base);
	await page.getByLabel("New project name").fill("One committed workspace");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	const projectUrl = page.url();
	const projectId = new URL(projectUrl).pathname.split("/").at(-1);
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page
		.getByRole("button", { name: "Open One committed workspace", exact: true })
		.waitFor();
	assert.equal((await heldLocks(page)).length, 1);
	const blocked = await context.newPage();
	await instrumentStorage(blocked);
	await blocked.goto(projectUrl);
	await blocked
		.getByRole("heading", {
			name: "Magic Cut is open in another tab",
			exact: true,
		})
		.waitFor();
	assert.equal(
		await blocked.getByRole("button", { name: "Import", exact: true }).count(),
		0,
	);
	assert.equal(
		await blocked
			.getByRole("button", { name: "New project", exact: true })
			.count(),
		0,
	);
	assert.equal(
		await blocked.getByRole("button", { name: /Delete/ }).count(),
		0,
	);
	assert.deepEqual(await blocked.evaluate(() => window.__storageCalls), {
		indexedDB: [],
		opfs: 0,
	});
	await blocked.getByRole("button", { name: "Try again", exact: true }).click();
	await blocked
		.getByRole("heading", {
			name: "Magic Cut is open in another tab",
			exact: true,
		})
		.waitFor();
	assert.deepEqual(await blocked.evaluate(() => window.__storageCalls), {
		indexedDB: [],
		opfs: 0,
	});
	await blocked.screenshot({ path: resolve(output, "second-tab-blocked.png") });
	receipt.secondTab = {
		blockedBeforeStorage: true,
		controlsUnavailable: true,
		retryWhileOwnedRemainsBlocked: true,
	};
	await page.close();
	page = blocked;
	await page.getByRole("button", { name: "Try again", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor();
	assert.equal(page.url(), projectUrl);
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page
		.getByRole("button", { name: "Open One committed workspace", exact: true })
		.waitFor();
	assert.equal((await heldLocks(page)).length, 1);
	receipt.closeHandoff = {
		passed: true,
		projectId,
		committedProjectRestored: true,
	};
	const crashWaiter = await context.newPage();
	await crashWaiter.goto(base);
	await crashWaiter
		.getByRole("heading", {
			name: "Magic Cut is open in another tab",
			exact: true,
		})
		.waitFor();
	const session = await context.newCDPSession(page);
	const crashed = page.waitForEvent("crash", { timeout: 10000 });
	void session.send("Page.crash").catch(() => {});
	await crashed;
	await crashWaiter
		.getByRole("button", { name: "Try again", exact: true })
		.click();
	await crashWaiter
		.getByRole("button", { name: "Open One committed workspace", exact: true })
		.waitFor();
	assert.equal((await heldLocks(crashWaiter)).length, 1);
	receipt.crashHandoff = { passed: true, committedProjectRestored: true };
	await page.close().catch(() => {});
	await crashWaiter.close();
	const gatePath = resolve(repository, "apps/local/src/WorkspaceGate.tsx");
	const bundled = await build({
		stdin: {
			resolveDir: resolve(repository, "apps/local"),
			contents: `
			import React, { StrictMode, useEffect } from 'react';
			import { createRoot } from 'react-dom/client';
			import { WorkspaceGate } from ${JSON.stringify(gatePath)};
			window.__childMounts = 0;
			function Child() { useEffect(() => { window.__childMounts += 1; }, []); return React.createElement('p', null, 'Guarded child mounted'); }
			let root;
			window.__mountGuard = () => { root = createRoot(document.getElementById('root')); root.render(React.createElement(StrictMode, null, React.createElement(WorkspaceGate, null, React.createElement(Child)))); };
			window.__unmountGuard = () => root.unmount();
			window.__mountGuard();
		`,
		},
		bundle: true,
		format: "esm",
		platform: "browser",
		write: false,
		jsx: "automatic",
		define: { "process.env.NODE_ENV": JSON.stringify("development") },
	});
	await context.route("**/workspace-lock-test.mjs", (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: bundled.outputFiles[0].text,
		}),
	);
	await context.route("**/workspace-lock-test", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: '<!doctype html><div id="root"></div><script type="module" src="/workspace-lock-test.mjs"></script>',
		}),
	);
	page = await context.newPage();
	await page.goto(new URL("/workspace-lock-test", base).href);
	for (let iteration = 0; iteration < 5; iteration += 1) {
		if (iteration > 0) await page.evaluate(() => window.__mountGuard());
		await page.getByText("Guarded child mounted", { exact: true }).waitFor();
		assert.equal((await heldLocks(page)).length, 1);
		await page.evaluate(() => window.__unmountGuard());
		await page.waitForFunction(
			async (name) =>
				!(await navigator.locks.query()).held.some(
					(lock) => lock.name === name,
				),
			lockName,
		);
	}
	const childMounts = await page.evaluate(() => window.__childMounts);
	assert.ok(
		childMounts >= 10,
		`StrictMode did not rerun child effects: ${childMounts}`,
	);
	receipt.strictMode = {
		iterations: 5,
		childMounts,
		acquiredExactlyOneEachTime: true,
		noHeldLockAfterEveryUnmount: true,
		gateSourceSha256: createHash("sha256")
			.update(await readFile(gatePath))
			.digest("hex"),
	};
	await page.close();
	page = await context.newPage();
	await instrumentStorage(page);
	await page.addInitScript(() =>
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: undefined,
		}),
	);
	await page.goto(base);
	await page
		.getByRole("heading", {
			name: "This browser cannot protect your workspace",
			exact: true,
		})
		.waitFor();
	assert.equal(
		await page
			.getByRole("button", { name: "New project", exact: true })
			.count(),
		0,
	);
	assert.deepEqual(await page.evaluate(() => window.__storageCalls), {
		indexedDB: [],
		opfs: 0,
	});
	receipt.unsupported = { editingUnavailable: true, storageUntouched: true };
	assert.deepEqual(receipt.externalRequests, []);
	assert.deepEqual(receipt.pageErrors, []);
	receipt.sourcesAfter = await sourceDigests();
	if (label === "dev") {
		assert.deepEqual(receipt.sourcesAfter, receipt.sourcesBefore);
		assert.equal(
			receipt.browserConsole.some((entry) =>
				/hot updated|page reload/.test(entry),
			),
			false,
		);
	}
	if (ownedServer) {
		receipt.packageAfter = await readPackageIdentity(packageDirectory);
		assert.deepEqual(receipt.packageAfter, ownedServer.identity);
	}
	receipt.status = "passed";
} catch (error) {
	receipt.status = "failed";
	receipt.error = error.stack;
	process.exitCode = 1;
	await page
		?.screenshot({ path: resolve(output, "failure.png") })
		.catch(() => {});
} finally {
	await context?.close();
	if (ownedServer) receipt.ownedServer.logs = ownedServer.logs();
	await ownedServer?.stop();
	await rm(profile, { recursive: true, force: true });
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "workspace-lock.json"),
		`${JSON.stringify(receipt, null, 2)}\n`,
	);
	console.log(JSON.stringify(receipt, null, 2));
}
