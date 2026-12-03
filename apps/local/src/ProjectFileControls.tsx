import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRouter } from "./navigation";
import { openProjectFile, saveProjectFile } from "./project-file";
import { toast } from "sonner";

export function ProjectFileControls({
	activeProject = false,
}: {
	activeProject?: boolean;
}) {
	const input = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const router = useRouter();
	const run = async (action: () => Promise<void>) => {
		setBusy(true);
		try {
			await action();
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Project file could not be opened.",
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex items-center gap-2">
			<input
				ref={input}
				aria-label="Open a Magic Cut project file"
				className="hidden"
				type="file"
				accept=".magiccut"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file)
						void run(async () => {
							const { projectId, cleanupWarning } = await openProjectFile(file);
							router.push(`/editor/${projectId}`);
							if (cleanupWarning)
								toast.warning(cleanupWarning, { duration: 10_000 });
							else toast.success("Project and original media opened locally.");
						});
				}}
			/>
			<Button
				size="sm"
				variant="outline"
				disabled={busy}
				onClick={() => input.current?.click()}
			>
				{busy ? "Working…" : "Open project"}
			</Button>
			{activeProject && (
				<Button
					size="sm"
					variant="outline"
					disabled={busy}
					onClick={() => void run(saveProjectFile)}
				>
					Save project file
				</Button>
			)}
		</div>
	);
}
