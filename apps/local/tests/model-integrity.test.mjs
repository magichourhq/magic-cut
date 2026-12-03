import { test } from "node:test";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const executeFile = promisify(execFile);
const modelPresent = await access(
	new URL("../public/models/whisper-tiny.en/config.json", import.meta.url),
).then(
	() => true,
	() => false,
);

test(
	"Offline caption pack verifies pinned hashes and rejects damaged, missing and canceled input",
	{
		skip: modelPresent
			? false
			: "Install the offline model pack to run real-byte integrity cases.",
	},
	async () => {
		await executeFile(process.execPath, ["scripts/test-model-integrity.mjs"], {
			cwd: appRoot,
		});
	},
);
