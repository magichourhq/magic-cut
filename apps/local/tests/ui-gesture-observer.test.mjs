import assert from "node:assert/strict";
import { test } from "node:test";
import { createUiGestureObserver } from "../scripts/ui-gesture-observer.mjs";

test("DOM event observations count actual events per workflow without editor hooks", async () => {
	const receipt = {};
	const handlers = new Map();
	const scripts = [];
	const observer = createUiGestureObserver(receipt);
	await observer.attach({
		on: (type, handler) => handlers.set(type, handler),
		addInitScript: async (callback, args) => scripts.push({ callback, args }),
	});
	assert.equal(scripts.length, 1);
	assert.ok(!scripts[0].callback.toString().includes("__magicCut"));
	const emit = (event) =>
		handlers.get("console")({
			text: () => `MAGIC_CUT_OBSERVED_UI_EVENT ${JSON.stringify(event)}`,
		});
	observer.boundary("workflow1");
	emit({ type: "pointerdown", targetLabel: "Import" });
	emit({ type: "keydown", key: "Control" });
	emit({ type: "keydown", key: "z" });
	observer.boundary("workflow2");
	emit({ type: "input", targetLabel: "Manual caption" });
	handlers.get("console")({
		text: () => "Unrelated application console output",
	});
	handlers.get("console")({
		text: () => "MAGIC_CUT_OBSERVED_UI_EVENT invalid JSON",
	});
	observer.finish();
	assert.deepEqual(receipt.uiAutomationGestures.counts, {
		pointerdown: 1,
		keydown: 2,
		input: 1,
	});
	assert.equal(
		receipt.uiAutomationGestures.workflows.workflow1.observedDomEventCount,
		3,
	);
	assert.equal(
		receipt.uiAutomationGestures.workflows.workflow2.observedDomEventCount,
		1,
	);
	assert.equal(receipt.uiAutomationGestures.observedDomEventCount, 4);
	assert.equal(
		receipt.uiAutomationGestures.eventLog.at(-1).workflow,
		"workflow2",
	);
	assert.ok(
		receipt.uiAutomationGestures.workflows.workflow1.elapsedSeconds >= 0,
	);
});
