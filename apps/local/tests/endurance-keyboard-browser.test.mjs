import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright";
import { observeKeyboardPreview } from "../scripts/offline-endurance.mjs";

const executablePath =
	process.env.MAGIC_CUT_CHROMIUM ||
	"/snap/chromium/current/usr/lib/chromium-browser/chrome";

test(
	"late keyboard observation captures state before an earlier document-capture action",
	{
		skip: existsSync(executablePath) ? false : "A local Chromium is required.",
		timeout: 15000,
	},
	async (context) => {
		const browser = await chromium.launch({
			executablePath,
			headless: true,
			args: ["--no-sandbox", "--disable-dev-shm-usage"],
		});
		try {
			const page = await browser.newPage();
			const events = [];
			const controls = [];
			page.on("console", (message) => {
				const text = message.text();
				if (text.startsWith("OBSERVE "))
					events.push(JSON.parse(text.slice("OBSERVE ".length)));
				if (text.startsWith("CONTROL "))
					controls.push(text.slice("CONTROL ".length));
			});
			await page.setContent(
				'<div><button title="Click to edit time">00:00:00:01</button><span>00:00:04:00</span></div><button aria-label="Play preview">Preview</button>',
			);
			await page.evaluate(() => {
				document.addEventListener(
					"keydown",
					(event) => {
						if (event.key.toLowerCase() !== "k") return;
						const button = document.querySelector("button[aria-label]");
						button.setAttribute(
							"aria-label",
							button.getAttribute("aria-label") === "Play preview"
								? "Pause preview"
								: "Play preview",
						);
					},
					true,
				);
				document.addEventListener(
					"keydown",
					(event) => {
						if (event.key.toLowerCase() !== "k") return;
						console.debug(
							"CONTROL",
							document.querySelector('button[aria-label="Pause preview"]')
								? "playing"
								: "paused",
						);
					},
					true,
				);
			});
			await page.evaluate(observeKeyboardPreview, "OBSERVE");
			await page.keyboard.press("k");
			await page.keyboard.press("k");
			assert.deepEqual(
				events.map((event) => event.before.playback),
				["paused", "playing"],
			);
			assert.deepEqual(controls, ["playing", "paused"]);
			assert.ok(events.every((event) => event.trusted && !event.repeat));
			await page.keyboard.press("k");
			assert.equal(events.length, 2);
			context.diagnostic(
				JSON.stringify({ events, documentControls: controls }),
			);
		} finally {
			await browser.close();
		}
	},
);
