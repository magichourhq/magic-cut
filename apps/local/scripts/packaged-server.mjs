import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function readPackageIdentity(packageDirectory) {
	const directory = resolve(packageDirectory);
	const markerBytes = await readFile(
		resolve(directory, "MAGIC-CUT-PACKAGE.json"),
	);
	const marker = JSON.parse(markerBytes);
	if (marker.format !== "magic-cut-local-package-v1")
		throw new Error("The test target is not a recognized Magic Cut package.");
	const sums = await readFile(resolve(directory, "SHA256SUMS"));
	return {
		packageDirectory: directory,
		packageMarker: marker,
		packageMarkerSha256: digest(markerBytes),
		sha256SumsSha256: digest(sums),
	};
}

export async function startPackagedServer(
	packageDirectory,
	{ timeoutMs = 15000 } = {},
) {
	const identity = await readPackageIdentity(packageDirectory);
	const server = spawn(
		resolve(identity.packageDirectory, "runtime/node"),
		[resolve(identity.packageDirectory, "scripts/serve.mjs")],
		{
			env: { ...process.env, MAGIC_CUT_PORT: "0" },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let logs = "";
	let stopped = false;
	const stop = async () => {
		if (
			stopped ||
			!server.pid ||
			server.exitCode !== null ||
			server.signalCode !== null
		)
			return;
		stopped = true;
		await new Promise((resume) => {
			const timer = setTimeout(() => server.kill("SIGKILL"), 2000);
			server.once("exit", () => {
				clearTimeout(timer);
				resume();
			});
			server.kill("SIGTERM");
		});
	};
	try {
		const baseUrl = await new Promise((resume, reject) => {
			let lineBuffer = "";
			const timer = setTimeout(
				() =>
					reject(
						new Error(
							`Packaged server did not become ready within ${timeoutMs} ms. ${logs}`,
						),
					),
				timeoutMs,
			);
			const fail = (error) => {
				clearTimeout(timer);
				reject(error);
			};
			server.once("error", fail);
			server.once("exit", (code, signal) =>
				fail(
					new Error(
						`Packaged server exited before readiness (${code ?? signal}). ${logs}`,
					),
				),
			);
			server.stderr.on("data", (chunk) => {
				logs = `${logs}${chunk}`.slice(-32768);
			});
			server.stdout.on("data", (chunk) => {
				logs = `${logs}${chunk}`.slice(-32768);
				lineBuffer += chunk;
				const lines = lineBuffer.split(/\r?\n/);
				lineBuffer = lines.pop();
				for (const line of lines) {
					const ready =
						/^Magic Cut by Magic Hour: (http:\/\/127\.0\.0\.1:(\d+))$/.exec(
							line,
						);
					if (!ready || Number(ready[2]) <= 0 || Number(ready[2]) > 65535)
						continue;
					clearTimeout(timer);
					resume(ready[1]);
				}
			});
		});
		const response = await fetch(baseUrl, {
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!response.ok)
			throw new Error(
				`Owned packaged server returned HTTP ${response.status}.`,
			);
		return { server, baseUrl, identity, stop, logs: () => logs };
	} catch (error) {
		await stop();
		throw error;
	}
}
