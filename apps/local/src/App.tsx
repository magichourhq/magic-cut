import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { ThemeProvider } from "next-themes";
import { Toaster, toast } from "sonner";
import Editor from "@/app/editor/[project_id]/page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEditor } from "@/editor/use-editor";
import { EditorCore } from "@/core";
import { MagicCutMark } from "./Header";
import { usePathname, useRouter } from "./navigation";
import { ProjectFileControls } from "./ProjectFileControls";
import { WorkspaceGate } from "./WorkspaceGate";
import type { TProjectMetadata } from "@/project/types";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogCancel,
} from "@/components/ui/alert-dialog";

function Projects() {
	const editor = useEditor();
	const router = useRouter();
	const projects = useEditor((instance) => instance.project.getSavedProjects());
	const loading = useEditor((instance) => instance.project.getIsLoading());
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [query, setQuery] = useState("");
	const [deleteTarget, setDeleteTarget] = useState<TProjectMetadata | null>(
		null,
	);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const visibleProjects = useMemo(
		() =>
			projects
				.filter((project) =>
					project.name.toLowerCase().includes(query.toLowerCase()),
				)
				.sort(
					(first, second) =>
						new Date(second.updatedAt).getTime() -
						new Date(first.updatedAt).getTime(),
				),
		[projects, query],
	);

	useEffect(() => {
		void editor.project.loadAllProjects();
	}, [editor]);

	const create = async () => {
		if (creating || loading) return;
		setCreating(true);
		try {
			const id = await editor.project.createNewProject({
				name: name.trim() || "Untitled vertical edit",
			});
			await editor.project.updateSettings({
				settings: {
					canvasSize: { width: 1080, height: 1920 },
					canvasSizeMode: "preset",
				},
				pushHistory: false,
			});
			await editor.project.saveCurrentProject();
			router.push(`/editor/${id}`);
		} catch (error) {
			toast.error("Could not create your project", {
				description:
					error instanceof Error
						? error.message
						: "Check available disk space and try again.",
			});
			setCreating(false);
		}
	};
	const deleteProject = async () => {
		if (!deleteTarget || deleting) return;
		setDeleting(true);
		setDeleteError(null);
		try {
			await editor.project.deleteProjects({ ids: [deleteTarget.id] });
			setDeleteTarget(null);
			toast.success("Project browser copies deleted");
		} catch (error) {
			setDeleteError(
				`Deletion did not finish. Some browser media may already have been removed. Retry deletion or restore a downloaded backup. ${error instanceof Error ? error.message : "Browser storage is unavailable."}`,
			);
		} finally {
			setDeleting(false);
		}
	};

	return (
		<div className="magiccut-library">
			<header className="magiccut-library-header">
				<div className="magiccut-brand">
					<MagicCutMark width={36} height={36} />
					<span>
						Magic Cut<small>by Magic Hour</small>
					</span>
				</div>
				<span className="magiccut-local-badge">
					<span />
					Local workspace
				</span>
			</header>
			<main>
				<div className="magiccut-library-title">
					<div>
						<h1>Your projects</h1>
						<p>Cut, caption, and export your videos locally, for free.</p>
					</div>
					<ProjectFileControls activeProject={false} />
				</div>
				<form
					className="magiccut-create"
					onSubmit={(event) => {
						event.preventDefault();
						void create();
					}}
				>
					<div className="magiccut-create-icon">
						<svg
							viewBox="0 0 24 24"
							width="26"
							height="26"
							fill="none"
							aria-hidden="true"
						>
							<rect
								x="5.5"
								y="2.5"
								width="13"
								height="19"
								rx="3"
								stroke="currentColor"
								strokeWidth="1.5"
							/>
							<path
								d="M12 8v8m-4-4h8"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
							/>
						</svg>
					</div>
					<div className="magiccut-create-description">
						<strong>Start a vertical edit</strong>
						<span>1080 × 1920 · 9:16 · Your original files stay intact</span>
					</div>
					<input
						aria-label="New project name"
						placeholder="Project name (optional)"
						value={name}
						onChange={(event) => setName(event.target.value)}
						maxLength={160}
					/>
					<button
						className="magiccut-button magiccut-primary"
						type="submit"
						disabled={creating || loading}
					>
						{creating ? "Creating…" : "New project"}
					</button>
				</form>
				<div className="magiccut-library-toolbar">
					<h2>
						Recent edits <span>{projects.length}</span>
					</h2>
					<input
						aria-label="Search projects"
						placeholder="Search projects"
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</div>
				{loading ? (
					<div className="magiccut-empty" role="status">
						Loading your local projects…
					</div>
				) : visibleProjects.length === 0 ? (
					<div className="magiccut-empty">
						<strong>
							{query ? "No projects found" : "Your next video starts here"}
						</strong>
						<p>
							{query
								? "Try a different project name."
								: "Create a project, then bring in your clips, voiceover, and music."}
						</p>
					</div>
				) : (
					<div className="magiccut-project-grid">
						{visibleProjects.map((project) => (
							<div key={project.id} className="magiccut-project-card">
								<button
									type="button"
									className="flex w-full flex-col text-left"
									aria-label={`Open ${project.name}`}
									onClick={() => router.push(`/editor/${project.id}`)}
								>
									<div className="magiccut-project-thumbnail">
										{project.thumbnail &&
										/^(data:|blob:)/.test(project.thumbnail) ? (
											<img src={project.thumbnail} alt="" />
										) : (
											<svg
												viewBox="0 0 32 32"
												width="34"
												height="34"
												fill="none"
												aria-hidden="true"
											>
												<rect
													x="7"
													y="3"
													width="18"
													height="26"
													rx="3"
													stroke="currentColor"
													strokeWidth="1.5"
												/>
												<path d="m13 11 8 5-8 5V11Z" fill="currentColor" />
											</svg>
										)}
									</div>
									<span className="magiccut-project-card-name">
										{project.name}
									</span>
									<span className="magiccut-project-date">
										Edited{" "}
										{new Date(project.updatedAt).toLocaleDateString(undefined, {
											month: "short",
											day: "numeric",
											year: "numeric",
										})}
									</span>
								</button>
								<button
									type="button"
									className="magiccut-button mx-4 mt-3 self-start text-xs"
									aria-label={`Delete ${project.name}`}
									onClick={() => {
										setDeleteError(null);
										setDeleteTarget(project);
									}}
								>
									Delete project
								</button>
							</div>
						))}
					</div>
				)}
				<p className="magiccut-storage-note">
					Projects and imported media are saved in this browser on this machine.
					Keep a backup before clearing browser data.
				</p>
				<AlertDialog
					open={deleteTarget !== null}
					onOpenChange={(open) => {
						if (!open && !deleting) setDeleteTarget(null);
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>
								Delete “{deleteTarget?.name}”?
							</AlertDialogTitle>
							<AlertDialogDescription>
								This permanently removes this project and its imported media
								copies from this browser. Your original files and downloaded
								backups stay untouched. This cannot be undone. Close this
								project in other Magic Cut tabs before deleting.
							</AlertDialogDescription>
						</AlertDialogHeader>
						{deleteError && (
							<p role="alert" className="text-sm text-destructive">
								{deleteError}
							</p>
						)}
						<AlertDialogFooter>
							<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
							<button
								type="button"
								className="magiccut-button bg-destructive text-destructive-foreground"
								disabled={deleting}
								onClick={() => void deleteProject()}
							>
								{deleting ? "Deleting…" : "Delete browser copies"}
							</button>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</main>
		</div>
	);
}

class EditorErrorBoundary extends Component<
	{ children: ReactNode },
	{ error: Error | null }
> {
	state = { error: null as Error | null };

	static getDerivedStateFromError(error: unknown) {
		return {
			error:
				error instanceof Error
					? error
					: new Error(
							typeof error === "string" && error.trim()
								? error
								: "The editor could not initialize this view.",
						),
		};
	}

	render() {
		if (this.state.error) {
			return (
				<main className="magiccut-error">
					<MagicCutMark width={44} height={44} />
					<h1>Magic Cut could not open this view</h1>
					<p>{this.state.error.message}</p>
					<p>
						Video preview requires WebGL2. Enable graphics acceleration in a
						desktop Chromium browser if graphics cannot initialize, then reload.
						For other errors, return to projects and try reopening your edit.
					</p>
					<button
						type="button"
						className="magiccut-button magiccut-primary"
						onClick={() => {
							window.location.href = "/projects";
						}}
					>
						Return to projects
					</button>
				</main>
			);
		}
		return this.props.children;
	}
}

function WorkspaceApp() {
	const pathname = usePathname();
	const editorRoute = /^\/editor\/[^/]+\/?$/.test(pathname);

	useEffect(() => {
		if (!import.meta.env.DEV) return;
		Object.defineProperty(window, "__magicCut", {
			get: () => EditorCore.getInstance(),
			configurable: true,
		});
		return () => {
			delete (window as Window & { __magicCut?: EditorCore }).__magicCut;
		};
	}, []);

	return (
		<TooltipProvider delayDuration={350}>
			<EditorErrorBoundary key={pathname}>
				{editorRoute ? <Editor key={pathname} /> : <Projects />}
			</EditorErrorBoundary>
			<Toaster theme="dark" richColors position="bottom-right" />
		</TooltipProvider>
	);
}

export default function App() {
	return (
		<ThemeProvider
			attribute="class"
			forcedTheme="dark"
			enableSystem={false}
			disableTransitionOnChange
		>
			<WorkspaceGate>
				<WorkspaceApp />
			</WorkspaceGate>
		</ThemeProvider>
	);
}
