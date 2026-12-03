import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { chromium } from "playwright";
import { createHash } from "node:crypto";

const baseUrl = process.env.MAGIC_CUT_TEST_URL;
const executeFile = promisify(execFile);

test(
	"AAC encoder creates a real MP4 without external requests",
	{
		skip: baseUrl ? false : "Set MAGIC_CUT_TEST_URL to the local Vite server.",
		timeout: 60000,
	},
	async () => {
		const temporaryDirectory = await mkdtemp(
			join(tmpdir(), "magic-cut-aac-test-"),
		);
		const browser = await chromium.launch({
			executablePath:
				process.env.MAGIC_CUT_CHROMIUM ||
				"/snap/chromium/current/usr/lib/chromium-browser/chrome",
			headless: true,
			args: ["--no-sandbox", "--disable-dev-shm-usage"],
		});
		try {
			const page = await browser.newPage();
			const outsideRequests = [];
			const origin = new URL(baseUrl).origin;
			await page.route("**/*", async (route) => {
				const url = new URL(route.request().url());
				if (
					url.origin !== origin &&
					!["blob:", "data:"].includes(url.protocol)
				) {
					outsideRequests.push(url.href);
					await route.abort();
				} else {
					await route.continue();
				}
			});
			await page.goto(new URL("/tests/codec.html", baseUrl).href);
			await page.waitForFunction(
				() => typeof window.codecTestResult !== "undefined",
			);
			const receipt = await page.evaluate(() => window.codecTestResult);
			assert.equal(receipt.error, undefined, receipt.error);
			assert.equal(receipt.result.available, true);
			assert.equal(receipt.result.codec, "aac");
			assert.equal(receipt.result.sampleRate, 44100);
			assert.equal(receipt.result.numberOfChannels, 2);
			assert.ok(Math.abs(receipt.result.duration - 0.25) < 0.05);
			assert.deepEqual(outsideRequests, []);

			const encodedPath = join(temporaryDirectory, "tone.mp4");
			await writeFile(encodedPath, Buffer.from(receipt.result.mp4, "base64"));
			const { stdout } = await executeFile("ffprobe", [
				"-v",
				"error",
				"-show_entries",
				"stream=codec_name,sample_rate,channels:format=duration",
				"-of",
				"json",
				encodedPath,
			]);
			const probe = JSON.parse(stdout);
			assert.equal(probe.streams[0].codec_name, "aac");
			assert.equal(probe.streams[0].sample_rate, "44100");
			assert.equal(probe.streams[0].channels, 2);
			assert.ok(Math.abs(Number(probe.format.duration) - 0.25) < 0.05);
			const encodedBytes = Buffer.from(receipt.result.mp4, "base64");
			const verification = {
				verifiedAt: new Date().toISOString(),
				test: "local AAC encoding and independent ffprobe inspection",
				nativeAacSupported: receipt.result.native,
				localAacSupported: receipt.result.available,
				externalRequests: outsideRequests,
				media: probe,
				bytes: encodedBytes.length,
				sha256: createHash("sha256").update(encodedBytes).digest("hex"),
			};
			if (process.env.MAGIC_CUT_RECEIPT_DIR) {
				await mkdir(process.env.MAGIC_CUT_RECEIPT_DIR, { recursive: true });
				await writeFile(
					join(process.env.MAGIC_CUT_RECEIPT_DIR, "aac-tone.mp4"),
					encodedBytes,
				);
				await writeFile(
					join(process.env.MAGIC_CUT_RECEIPT_DIR, "aac-verification.json"),
					`${JSON.stringify(verification, null, 2)}\n`,
				);
			}
			console.log(JSON.stringify(verification));
		} finally {
			await browser.close();
			await rm(temporaryDirectory, { recursive: true, force: true });
		}
	},
);
