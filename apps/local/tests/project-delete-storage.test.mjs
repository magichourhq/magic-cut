import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(
	new URL("../../web/src/services/storage/service.ts", import.meta.url),
	"utf8",
);
const parsed = ts.createSourceFile(
	"service.ts",
	source,
	ts.ScriptTarget.Latest,
	true,
);
const service = parsed.statements.find(
	(statement) =>
		ts.isClassDeclaration(statement) &&
		statement.name?.text === "StorageService",
);
assert.ok(service);
const javascript = ts.transpileModule(
	`class IndexedDBAdapter {}\n${service.getText(parsed)}\nexport { StorageService };`,
	{
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
		},
	},
).outputText;
const { StorageService } = await import(
	`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);

function storageWithAdapters(adapters) {
	const storage = new StorageService();
	storage.getProjectMediaAdapters = ({ projectId }) => {
		storage.projectId = projectId;
		return adapters;
	};
	return storage;
}

test("project-media deletion waits for both storage cleanups before rejecting", async () => {
	for (const rejecting of ["mediaMetadataAdapter", "mediaAssetsAdapter"]) {
		let finishSibling;
		const failure = new Error(`Audit ${rejecting} clear failed`);
		const sibling = new Promise((resolve) => {
			finishSibling = resolve;
		});
		const adapters = Object.fromEntries(
			["mediaMetadataAdapter", "mediaAssetsAdapter"].map((name) => [
				name,
				{
					clear: () => (name === rejecting ? Promise.reject(failure) : sibling),
				},
			]),
		);
		const storage = storageWithAdapters(adapters);
		let settled = false;
		const deleting = storage.deleteProjectMedia({ projectId: "owned-target" });
		const observed = deleting.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		await new Promise((resolve) => setImmediate(resolve));
		const returnedBeforeSibling = settled;
		finishSibling();
		await observed;
		assert.equal(returnedBeforeSibling, false);
		await assert.rejects(deleting, (error) => error === failure);
		assert.equal(storage.projectId, "owned-target");
	}
});

test("project-media deletion completes both successful cleanups", async () => {
	const completed = [];
	const storage = storageWithAdapters({
		mediaMetadataAdapter: {
			clear: async () => {
				completed.push("metadata");
			},
		},
		mediaAssetsAdapter: {
			clear: async () => {
				completed.push("files");
			},
		},
	});
	await storage.deleteProjectMedia({ projectId: "owned-target" });
	assert.deepEqual(completed.sort(), ["files", "metadata"]);
});
