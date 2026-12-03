const prefix = "MAGIC_CUT_OBSERVED_UI_EVENT ";
const eventTypes = ["pointerdown", "keydown", "input"];

export function createUiGestureObserver(receipt) {
	const observed = {
		description:
			"Actual automation-generated DOM pointerdown, keydown and input events, not a minimum step count or human benchmark. Modifier keydown events count individually. Native file-dialog interactions and browser download UI outside the document are not counted. The observer reads only DOM event/target labels, never editor state, and does not intercept or change events.",
		startedAt: new Date().toISOString(),
		counts: Object.fromEntries(eventTypes.map((type) => [type, 0])),
		workflows: {},
		eventLog: [],
		eventLogLimit: 20000,
		omittedEventCount: 0,
	};
	receipt.uiAutomationGestures = observed;
	let workflow = "launch";
	const boundary = (name) => {
		const now = new Date().toISOString();
		if (observed.workflows[workflow])
			observed.workflows[workflow].endedAt = now;
		workflow = name;
		observed.workflows[name] ??= {
			startedAt: now,
			counts: Object.fromEntries(eventTypes.map((type) => [type, 0])),
		};
	};
	boundary("launch");
	const attach = async (page) => {
		page.on("console", (message) => {
			const text = message.text();
			if (!text.startsWith(prefix)) return;
			let event;
			try {
				event = JSON.parse(text.slice(prefix.length));
			} catch {
				return;
			}
			if (!eventTypes.includes(event.type)) return;
			observed.counts[event.type] += 1;
			observed.workflows[workflow].counts[event.type] += 1;
			if (observed.eventLog.length < observed.eventLogLimit)
				observed.eventLog.push({
					...event,
					workflow,
					receivedAt: new Date().toISOString(),
				});
			else observed.omittedEventCount += 1;
		});
		await page.addInitScript(
			({ marker, types }) => {
				for (const type of types)
					document.addEventListener(
						type,
						(event) => {
							const target =
								event.target instanceof Element ? event.target : null;
							const control =
								target?.closest(
									"button, input, textarea, select, summary, [role=button], [role=tab], [role=slider]",
								) ?? target;
							const label =
								control?.getAttribute("aria-label") ??
								control?.getAttribute("title") ??
								control?.closest("[aria-label]")?.getAttribute("aria-label") ??
								control?.closest("label")?.textContent ??
								(control?.matches("button, [role=button], summary, [role=tab]")
									? control.textContent
									: "") ??
								"";
							console.debug(
								marker +
									JSON.stringify({
										type: event.type,
										timeStamp: event.timeStamp,
										targetTag: target?.tagName ?? null,
										targetLabel: label
											.trim()
											.replace(/\s+/g, " ")
											.slice(0, 140),
										key: event.type === "keydown" ? event.key : undefined,
										button:
											event.type === "pointerdown" ? event.button : undefined,
										trusted: event.isTrusted,
									}),
							);
						},
						{ capture: true, passive: true },
					);
			},
			{ marker: prefix, types: eventTypes },
		);
	};
	const finish = () => {
		observed.finishedAt = new Date().toISOString();
		if (observed.workflows[workflow])
			observed.workflows[workflow].endedAt = observed.finishedAt;
		for (const value of Object.values(observed.workflows)) {
			value.observedDomEventCount = Object.values(value.counts).reduce(
				(sum, count) => sum + count,
				0,
			);
			if (value.endedAt)
				value.elapsedSeconds = Number(
					(
						(Date.parse(value.endedAt) - Date.parse(value.startedAt)) /
						1000
					).toFixed(3),
				);
		}
		observed.observedDomEventCount = Object.values(observed.counts).reduce(
			(sum, count) => sum + count,
			0,
		);
	};
	return { attach, boundary, finish };
}
