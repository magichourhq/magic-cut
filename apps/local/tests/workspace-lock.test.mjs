import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const built = await build({
	entryPoints: [
		fileURLToPath(new URL("../src/workspace-lock.ts", import.meta.url)),
	],
	bundle: true,
	format: "esm",
	platform: "browser",
	write: false,
});
const { requestWorkspaceAccess, WORKSPACE_LOCK_NAME } = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);

function manager() {
	let owner = null;
	const requests = [];
	return {
		requests,
		get owner() {
			return owner;
		},
		async request(name, options, callback) {
			requests.push({ name, options });
			assert.deepEqual(options, { mode: "exclusive", ifAvailable: true });
			if (owner) return callback(null);
			owner = { name };
			try {
				return await callback(owner);
			} finally {
				owner = null;
			}
		},
	};
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("a held workspace lease blocks a second owner and releases for retry", async () => {
	const locks = manager();
	const firstStates = [];
	const first = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => firstStates.push(state),
	});
	await tick();
	assert.deepEqual(firstStates, ["ready"]);
	assert.equal(locks.owner.name, WORKSPACE_LOCK_NAME);
	const secondStates = [];
	const second = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => secondStates.push(state),
	});
	await second.finished;
	assert.deepEqual(secondStates, ["blocked"]);
	first.release();
	await first.finished;
	const retried = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => secondStates.push(state),
		after: second.finished,
	});
	await tick();
	assert.deepEqual(secondStates, ["blocked", "ready"]);
	second.release();
	assert.ok(locks.owner);
	retried.release();
	await retried.finished;
	assert.equal(locks.owner, null);
});

test("StrictMode-style cleanup before acquisition never leaks or publishes a stale grant", async () => {
	const locks = manager();
	const states = [];
	const discarded = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => states.push(`stale:${state}`),
	});
	discarded.release();
	const current = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => states.push(state),
		after: discarded.finished,
	});
	await tick();
	assert.deepEqual(states, ["ready"]);
	assert.equal(locks.requests.length, 1);
	current.release();
	await current.finished;
	assert.equal(locks.owner, null);
});

test("cleanup after acquisition waits for release before reacquiring", async () => {
	const locks = manager();
	const states = [];
	const first = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => states.push(state),
	});
	await tick();
	first.release();
	const second = requestWorkspaceAccess({
		lockManager: locks,
		onState: (state) => states.push(state),
		after: first.finished,
	});
	await tick();
	assert.deepEqual(states, ["ready", "ready"]);
	second.release();
	await second.finished;
	assert.equal(locks.owner, null);
});

test("a late native grant after cleanup cannot open the workspace", async () => {
	let grant;
	const states = [];
	const lease = requestWorkspaceAccess({
		lockManager: {
			request: (_name, _options, callback) =>
				new Promise((resolve, reject) => {
					grant = () =>
						Promise.resolve(callback({ name: WORKSPACE_LOCK_NAME })).then(
							resolve,
							reject,
						);
				}),
		},
		onState: (state) => states.push(state),
	});
	await tick();
	lease.release();
	await grant();
	await lease.finished;
	assert.deepEqual(states, []);
});

test("missing Web Locks or denied requests fail closed", async () => {
	for (const [lockManager, expected] of [
		[undefined, "unsupported"],
		[
			{
				request: async () => {
					throw new DOMException("Denied", "SecurityError");
				},
			},
			"error",
		],
	]) {
		const states = [];
		const lease = requestWorkspaceAccess({
			lockManager,
			onState: (state) => states.push(state),
		});
		await lease.finished;
		assert.deepEqual(states, [expected]);
		lease.release();
	}
});
