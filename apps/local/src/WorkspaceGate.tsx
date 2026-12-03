import { useEffect, useRef, useState, type ReactNode } from "react";
import { requestWorkspaceAccess, type WorkspaceAccess } from "./workspace-lock";

export function WorkspaceGate({ children }: { children: ReactNode }) {
	const [access, setAccess] = useState<WorkspaceAccess>("checking");
	const [attempt, setAttempt] = useState(0);
	const previousRequest = useRef<Promise<void>>(Promise.resolve());
	useEffect(() => {
		setAccess("checking");
		let lockManager: LockManager | undefined;
		try {
			lockManager = navigator.locks;
		} catch {
			setAccess("error");
			return;
		}
		const lease = requestWorkspaceAccess({
			lockManager,
			onState: setAccess,
			after: previousRequest.current,
		});
		previousRequest.current = lease.finished;
		return lease.release;
	}, [attempt]);
	if (access === "ready") return <>{children}</>;
	return (
		<main className="magiccut-error">
			<span className="magiccut-local-badge">Magic Cut by Magic Hour</span>
			<h1>
				{access === "checking"
					? "Opening your local workspace…"
					: access === "blocked"
						? "Magic Cut is open in another tab"
						: access === "unsupported"
							? "This browser cannot protect your workspace"
							: "Your workspace could not be locked"}
			</h1>
			<p role="status">
				{access === "checking"
					? "Checking that another tab is not editing the same browser copies."
					: access === "blocked"
						? "To protect your edits, only one Magic Cut tab can use this workspace. Close the other Magic Cut tab, then try again here."
						: access === "unsupported"
							? "Magic Cut requires the Web Locks API. Open this local address in a current desktop Chrome or Chromium browser. Editing is disabled rather than risking concurrent writes."
							: "Browser storage permissions or a browser error prevented exclusive access. Close other Magic Cut tabs and try again. Your saved projects have not been changed by this view."}
			</p>
			{access !== "checking" && (
				<button
					className="magiccut-button magiccut-primary"
					type="button"
					onClick={() => setAttempt((current) => current + 1)}
				>
					Try again
				</button>
			)}
		</main>
	);
}
