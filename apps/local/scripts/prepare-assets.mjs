import { mkdir, copyFile, readdir, writeFile, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(resolve(root, "public/ort"), { recursive: true });
for (const filename of await readdir(
	resolve(root, "node_modules/onnxruntime-web/dist"),
)) {
	if (/^ort-wasm-simd-threaded.*\.(wasm|mjs)$/.test(filename))
		await copyFile(
			resolve(root, "node_modules/onnxruntime-web/dist", filename),
			resolve(root, "public/ort", filename),
		);
}
await mkdir(resolve(root, "public/fonts"), { recursive: true });
for (const filename of [
	"LiberationSans-Regular.ttf",
	"LiberationSans-Bold.ttf",
	"LiberationSans-Italic.ttf",
	"LiberationSans-BoldItalic.ttf",
]) {
	const destination = resolve(root, "public/fonts", filename);
	if (
		!(await access(destination).then(
			() => true,
			() => false,
		))
	)
		await copyFile(
			`/usr/share/fonts/truetype/liberation/${filename}`,
			destination,
		);
}
const fontLicense = resolve(root, "public/fonts/LICENSE.txt");
if (
	!(await access(fontLicense).then(
		() => true,
		() => false,
	))
)
	await copyFile("/usr/share/doc/fonts-liberation/copyright", fontLicense);
await writeFile(
	resolve(root, "public/magic-cut.svg"),
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="13" fill="#5200ff"/><path d="m12 13 12 12 12-12M24 25l12 10M24 25 13 36" stroke="white" stroke-width="3.5" stroke-linecap="round" fill="none"/><circle cx="12" cy="36" r="4" stroke="white" stroke-width="3" fill="#5200ff"/><path d="m34 7 1.4 3.6L39 12l-3.6 1.4L34 17l-1.4-3.6L29 12l3.6-1.4z" fill="white"/></svg>`,
);
console.log(
	"Copied local ONNX runtime, redistributable Liberation Sans fonts and original Magic Cut icon.",
);
