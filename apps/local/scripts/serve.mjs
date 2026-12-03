import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
const port = Number(process.env.MAGIC_CUT_PORT || 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535)
	throw new Error("MAGIC_CUT_PORT must be a port number between 0 and 65535.");
const contentTypes = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
	".onnx": "application/octet-stream",
	".mp4": "video/mp4",
	".wav": "audio/wav",
};

export const server = createServer(async (request, response) => {
	response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
	response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
	response.setHeader("X-Content-Type-Options", "nosniff");
	response.setHeader("Referrer-Policy", "no-referrer");
	response.setHeader(
		"Content-Security-Policy",
		"default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
	);
	if (request.method !== "GET" && request.method !== "HEAD") {
		response.writeHead(405).end("Method not allowed");
		return;
	}
	try {
		const pathname = decodeURIComponent(
			new URL(request.url, `http://127.0.0.1:${port}`).pathname,
		);
		let path = resolve(root, `.${pathname}`);
		if (path !== root && !path.startsWith(`${root}${sep}`)) {
			response.writeHead(403).end("Forbidden");
			return;
		}
		let info = await stat(path).catch(() => null);
		if (!info?.isFile()) {
			if (extname(pathname)) {
				response.writeHead(404).end("File not found");
				return;
			}
			path = resolve(root, "index.html");
			info = await stat(path);
		}
		response.setHeader(
			"Content-Type",
			contentTypes[extname(path)] || "application/octet-stream",
		);
		response.setHeader("Content-Length", info.size);
		response.setHeader("Cache-Control", "no-cache");
		response.writeHead(200);
		if (request.method === "HEAD") response.end();
		else
			createReadStream(path)
				.on("error", () => response.destroy())
				.pipe(response);
	} catch {
		response
			.writeHead(500)
			.end("Magic Cut build is unavailable. Run npm run build first.");
	}
});

server.listen(port, "127.0.0.1", () => {
	console.log(
		`Magic Cut by Magic Hour: http://127.0.0.1:${server.address().port}`,
	);
	console.log(
		"Your projects and media stay in this browser on this machine. Ctrl+C stops the app.",
	);
});
server.on("error", (error) => {
	console.error(error.message);
	process.exitCode = 1;
});
