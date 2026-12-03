export const WORKSPACE_LOCK_NAME = "magic-cut-local-workspace-v1";

export type WorkspaceAccess =
	| "checking"
	| "ready"
	| "blocked"
	| "unsupported"
	| "error";

export function requestWorkspaceAccess({
	lockManager,
	onState,
	after = Promise.resolve(),
}: {
	lockManager: Pick<LockManager, "request"> | undefined;
	onState: (state: WorkspaceAccess) => void;
	after?: Promise<void>;
}): { finished: Promise<void>; release: () => void } {
	let disposed = false;
	let releaseHold: () => void;
	const held = new Promise<void>((resolve) => {
		releaseHold = resolve;
	});
	const finished = after
		.catch(() => {})
		.then(async () => {
			if (disposed) return;
			if (!lockManager || typeof lockManager.request !== "function") {
				onState("unsupported");
				return;
			}
			try {
				await lockManager.request(
					WORKSPACE_LOCK_NAME,
					{ mode: "exclusive", ifAvailable: true },
					async (lock) => {
						if (disposed) return;
						if (!lock) {
							onState("blocked");
							return;
						}
						onState("ready");
						await held;
					},
				);
			} catch {
				if (!disposed) onState("error");
			}
		});
	return {
		finished,
		release() {
			disposed = true;
			releaseHold();
		},
	};
}
