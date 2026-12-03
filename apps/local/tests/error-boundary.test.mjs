import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { transformSync } from "esbuild";

const require = createRequire(import.meta.url);
const source = await readFile(
	new URL("../src/App.tsx", import.meta.url),
	"utf8",
);
const start = source.indexOf("class EditorErrorBoundary");
const end = source.indexOf("function WorkspaceApp", start);
assert.ok(start >= 0 && end > start);
const compiled = transformSync(
	`import { Component } from "react"; const MagicCutMark = () => null; ${source.slice(start, end)}; export default EditorErrorBoundary;`,
	{ loader: "tsx", format: "cjs", jsx: "automatic" },
).code;
const module = { exports: {} };
new Function("require", "module", "exports", compiled)(
	require,
	module,
	module.exports,
);
const Boundary = module.exports.default;
const renderedText = (node) => {
	if (node === null || node === undefined || typeof node === "boolean")
		return "";
	if (Array.isArray(node)) return node.map(renderedText).join(" ");
	if (typeof node === "object") return renderedText(node.props?.children);
	return String(node);
};

test("actual error boundary preserves ordinary Error and string details", () => {
	const error = new Error("A local storage read failed.");
	assert.equal(Boundary.getDerivedStateFromError(error).error, error);
	assert.equal(
		Boundary.getDerivedStateFromError("A browser graphics failure.").error
			.message,
		"A browser graphics failure.",
	);
});

test("non-Error and falsy WASM failures render a branded actionable fallback", () => {
	for (const failure of [0, 1, null, undefined, {}, ""]) {
		const boundary = new Boundary({ children: "failed editor child" });
		boundary.state = Boundary.getDerivedStateFromError(failure);
		assert.ok(boundary.state.error instanceof Error);
		const text = renderedText(boundary.render());
		assert.match(text, /Magic Cut could not open this view/);
		assert.match(text, /Video preview requires WebGL2/);
		assert.match(text, /Enable graphics acceleration/);
		assert.match(text, /For other errors, return to projects/);
		assert.doesNotMatch(text, /failed editor child|OpenCut|CapCut/);
	}
});

test("healthy error boundary leaves the actual editor child intact", () => {
	const child = { owned: "editor" };
	const boundary = new Boundary({ children: child });
	assert.equal(boundary.render(), child);
	console.log(
		JSON.stringify({
			auditedSource: "apps/local/src/App.tsx",
			sha256: createHash("sha256").update(source).digest("hex"),
		}),
	);
});
