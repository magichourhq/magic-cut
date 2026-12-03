import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { request } from "node:http";
import { access } from "node:fs/promises";

const script = fileURLToPath(new URL("../scripts/serve.mjs", import.meta.url));
const built = await access(new URL("../dist/index.html", import.meta.url)).then(
	() => true,
	() => false,
);

test(
	"production static server serves local runtime files with isolation and rejects traversal",
	{ skip: built ? false : "Build the app first.", timeout: 15000 },
	async () => {
		const child = spawn(process.execPath, [script], {
			env: { ...process.env, MAGIC_CUT_PORT: "0" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		const base = await new Promise((resolve, reject) => {
			child.stdout.on("data", (bytes) => {
				output += bytes;
				const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
				if (match) resolve(match[0]);
			});
			child.on("error", reject);
			child.on("exit", (code) => reject(new Error(`Server exited ${code}`)));
		});
		try {
			const response = await fetch(base);
			assert.equal(response.status, 200);
			assert.match(await response.text(), /Magic Cut/);
			assert.equal(
				response.headers.get("cross-origin-opener-policy"),
				"same-origin",
			);
			assert.equal(
				response.headers.get("cross-origin-embedder-policy"),
				"require-corp",
			);
			assert.equal(response.headers.get("x-content-type-options"), "nosniff");
			assert.match(
				response.headers.get("content-security-policy"),
				/connect-src 'self' blob:/,
			);
			const ort = await fetch(`${base}/ort/ort-wasm-simd-threaded.jsep.mjs`, {
				method: "HEAD",
			});
			assert.equal(ort.status, 200);
			assert.match(ort.headers.get("content-type"), /^text\/javascript/);
			assert.ok(Number(ort.headers.get("content-length")) > 100);
			const font = await fetch(`${base}/fonts/LiberationSans-Regular.ttf`, {
				method: "HEAD",
			});
			assert.equal(font.status, 200);
			assert.equal(font.headers.get("content-type"), "font/ttf");
			const preview = await fetch(`${base}/effects/preview.jpg`);
			assert.equal(preview.status, 200);
			assert.equal(preview.headers.get("content-type"), "image/jpeg");
			assert.ok((await preview.arrayBuffer()).byteLength > 100);
			assert.equal((await fetch(`${base}/editor/example`)).status, 200);
			assert.equal((await fetch(`${base}/missing.js`)).status, 404);
			assert.equal(
				(await fetch(base, { method: "POST", body: "ignored" })).status,
				405,
			);
			const traversal = await new Promise((resolve, reject) => {
				const query = request(
					`${base}/`,
					{ path: "/..%2f..%2fpackage.json" },
					(result) => {
						result.resume();
						result.on("end", () => resolve(result.statusCode));
					},
				);
				query.on("error", reject);
				query.end();
			});
			assert.equal(traversal, 403);
		} finally {
			child.kill("SIGTERM");
			await new Promise((resolve) => child.once("exit", resolve));
		}
	},
);
