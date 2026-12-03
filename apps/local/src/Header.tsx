import { useEffect, useRef, useState, type SVGProps } from "react";
import { toast } from "sonner";
import { ExportButton } from "@/components/editor/export-button";
import { ShortcutsDialog } from "@/actions/components/shortcuts-dialog";
import { useEditor } from "@/editor/use-editor";
import { useRouter } from "./navigation";
import { ProjectFileControls } from "./ProjectFileControls";

export function MagicCutMark(props: SVGProps<SVGSVGElement>) {
	return (
		<svg viewBox="0 0 32 32" fill="none" aria-hidden="true" {...props}>
			<rect width="32" height="32" rx="9" fill="#5200ff" />
			<path
				d="m5.5 23 7-15 7 15h-4.8l-2.2-4.8-2.2 4.8H5.5Zm11-9.2L19.2 8l7 15h-4.8l-4.9-9.2Z"
				fill="white"
			/>
		</svg>
	);
}

export function EditorHeader() {
	const editor = useEditor();
	const router = useRouter();
	const project = useEditor((instance) => instance.project.getActive());
	const [name, setName] = useState(project.metadata.name);
	const [saving, setSaving] = useState(false);
	const [exiting, setExiting] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const cancelRename = useRef(false);
	const renameInProgress = useRef<Promise<void> | null>(null);

	useEffect(() => {
		setName(project.metadata.name);
	}, [project.metadata.name]);

	const rename = async () => {
		if (renameInProgress.current) {
			await renameInProgress.current;
			return;
		}
		const nextName = name.trim();
		if (!nextName) {
			setName(project.metadata.name);
			return;
		}
		if (nextName === project.metadata.name) return;
		const pendingRename = (async () => {
			await editor.save.flush();
			await editor.project.renameProject({
				id: project.metadata.id,
				name: nextName,
			});
		})();
		renameInProgress.current = pendingRename;
		try {
			await pendingRename;
		} finally {
			renameInProgress.current = null;
		}
	};

	const save = async () => {
		if (saving) return;
		setSaving(true);
		try {
			await rename();
			await editor.save.flush();
			toast.success("Project saved on this machine");
		} catch (error) {
			toast.error("Could not save project", {
				description:
					error instanceof Error ? error.message : "Try saving again.",
			});
		} finally {
			setSaving(false);
		}
	};

	const exit = async () => {
		if (exiting) return;
		setExiting(true);
		try {
			editor.playback.pause();
			await rename();
			await editor.project.prepareExit();
			await editor.save.flush();
			router.push("/projects");
		} catch (error) {
			toast.error("Could not save before leaving", {
				description:
					error instanceof Error ? error.message : "Try saving again.",
			});
			setExiting(false);
		}
	};

	return (
		<>
			<header className="magiccut-header">
				<button
					className="magiccut-brand"
					type="button"
					onClick={exit}
					disabled={exiting}
					aria-label="Magic Cut projects"
				>
					<MagicCutMark width={30} height={30} />
					<span>
						Magic Cut<small>by Magic Hour</small>
					</span>
				</button>
				<div className="magiccut-project-name">
					<input
						aria-label="Project name"
						value={name}
						onChange={(event) => setName(event.target.value)}
						onBlur={() => {
							if (cancelRename.current) {
								cancelRename.current = false;
								return;
							}
							void rename().catch((error) =>
								toast.error("Could not rename project", {
									description:
										error instanceof Error ? error.message : "Try again.",
								}),
							);
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") event.currentTarget.blur();
							if (event.key === "Escape") {
								cancelRename.current = true;
								setName(project.metadata.name);
								event.currentTarget.blur();
							}
						}}
					/>
					<span className="magiccut-project-format">
						{project.settings.canvasSize.width} ×{" "}
						{project.settings.canvasSize.height}
					</span>
				</div>
				<nav aria-label="Project controls" className="magiccut-header-actions">
					<button
						type="button"
						className="magiccut-button magiccut-quiet"
						onClick={exit}
						disabled={exiting}
					>
						{exiting ? "Saving…" : "Projects"}
					</button>
					<button
						type="button"
						className="magiccut-button magiccut-quiet"
						onClick={() => setShortcutsOpen(true)}
						aria-label="Keyboard shortcuts"
					>
						<svg
							viewBox="0 0 20 20"
							width="17"
							height="17"
							fill="none"
							aria-hidden="true"
						>
							<rect
								x="1.75"
								y="4.5"
								width="16.5"
								height="11"
								rx="2"
								stroke="currentColor"
								strokeWidth="1.5"
							/>
							<path
								d="M5 8h.5m3 0H9m3 0h.5m3 0h.5M5 11h.5m3 0H9m3 0h.5M6.5 13h7"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
							/>
						</svg>
					</button>
					<button
						type="button"
						className="magiccut-button magiccut-quiet"
						onClick={save}
						disabled={saving}
					>
						{saving ? "Saving…" : "Save"}
					</button>
					<ProjectFileControls activeProject={true} />
					<div className="magiccut-export">
						<ExportButton />
					</div>
				</nav>
			</header>
			<ShortcutsDialog isOpen={shortcutsOpen} onOpenChange={setShortcutsOpen} />
		</>
	);
}

export default EditorHeader;
