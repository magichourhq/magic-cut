import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const output = fileURLToPath(
	new URL("../../../examples/verification/", import.meta.url),
);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
	executablePath: "/snap/chromium/current/usr/lib/chromium-browser/chrome",
	headless: true,
	args: [
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--enable-unsafe-webgpu",
		"--use-angle=swiftshader",
		"--autoplay-policy=no-user-gesture-required",
	],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const receipt = {
	startedAt: new Date().toISOString(),
	externalRequests: [],
	errors: [],
	console: [],
};
page.on("pageerror", (error) => receipt.errors.push(error.message));
page.on("console", (message) => {
	if (["warning", "error"].includes(message.type()))
		receipt.console.push(message.text());
});
await page.route("**/*", async (route) => {
	const url = new URL(route.request().url());
	if (
		!["http://127.0.0.1:4173"].includes(url.origin) &&
		!["blob:", "data:"].includes(url.protocol)
	) {
		receipt.externalRequests.push(url.href);
		await route.abort();
	} else await route.continue();
});
try {
	await page.goto("http://127.0.0.1:4173");
	await page
		.getByRole("button", { name: "New project", exact: true })
		.waitFor({ timeout: 60000 });
	await page.getByLabel("New project name").fill("Magic Cut 30-second edit");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await page
		.getByRole("button", { name: "Save project file", exact: true })
		.waitFor({ timeout: 60000 });
	await page.screenshot({ path: resolve(output, "first-editor.png") });
	receipt.body = await page.locator("body").innerText();
	receipt.url = page.url();
	receipt.project = await page.evaluate(() => {
		const editor = window.__magicCut;
		return {
			settings: editor.project.getActive().settings,
			scene: editor.scenes.getActiveScene(),
		};
	});
} catch (error) {
	receipt.failure = error.message;
	receipt.body = await page
		.locator("body")
		.innerText()
		.catch(() => "");
	await page.screenshot({ path: resolve(output, "first-editor-failure.png") });
} finally {
	receipt.finishedAt = new Date().toISOString();
	await writeFile(
		resolve(output, "smoke.json"),
		JSON.stringify(receipt, null, 2),
	);
	console.log(JSON.stringify(receipt, null, 2));
	await browser.close();
}
if (receipt.failure || receipt.errors.length || receipt.externalRequests.length)
	process.exitCode = 1;
