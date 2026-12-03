import { useEffect } from "react";
import { useEditor } from "@/editor/use-editor";
import { processMediaAssets } from "@/media/processing";
import { showMediaUploadToast } from "@/media/upload-toast";
import { buildElementFromMedia } from "@/timeline/element-utils";
import { InsertElementCommand } from "@/commands/timeline";
import { DEFAULT_NEW_ELEMENT_DURATION } from "@/timeline/creation";
import { mediaTimeFromSeconds } from "@/wasm";
import { isTypableDOMElement } from "@/utils/browser";
import type { MediaType } from "@/media/types";

const MEDIA_MIME_PREFIXES: MediaType[] = ["image", "video", "audio"];

function isMediaMimeType({ type }: { type: string }): boolean {
	return MEDIA_MIME_PREFIXES.some((prefix) => type.startsWith(`${prefix}/`));
}

function extractMediaFilesFromClipboard({
	clipboardData,
}: {
	clipboardData: DataTransfer | null;
}): File[] {
	if (!clipboardData?.items) return [];

	const files: File[] = [];
	for (const item of clipboardData.items) {
		if (item.kind !== "file") continue;
		if (!isMediaMimeType({ type: item.type })) continue;

		const file = item.getAsFile();
		if (file) files.push(file);
	}
	return files;
}

export function usePasteMedia() {
	const editor = useEditor();

	useEffect(() => {
		const controller = new AbortController();
		const handlePaste = async (event: ClipboardEvent) => {
			const activeElement = document.activeElement as HTMLElement;

			if (activeElement && isTypableDOMElement({ element: activeElement })) {
				return;
			}

			const files = extractMediaFilesFromClipboard({
				clipboardData: event.clipboardData,
			});
			if (files.length === 0) {
				event.preventDefault();
				editor.clipboard.paste();
				return;
			}

			event.preventDefault();

			const activeProject = editor.project.getActive();
			if (!activeProject) return;
			const originSceneId = editor.scenes.getActiveScene().id;
			const isCurrentPaste = () =>
				!controller.signal.aborted &&
				editor.project.getActiveOrNull()?.metadata.id ===
					activeProject.metadata.id &&
				editor.scenes.getActiveSceneOrNull()?.id === originSceneId;

			try {
				await showMediaUploadToast({
					filesCount: files.length,
					promise: async () => {
						if (!isCurrentPaste()) return { uploadedCount: 0 };
						const processedAssets = await processMediaAssets({
							files,
							signal: controller.signal,
						});
						const startTime = editor.playback.getCurrentTime();
						const importedNames: string[] = [];

						for (const asset of processedAssets) {
							const imported = await editor.media.addMediaAsset({
								projectId: activeProject.metadata.id,
								asset,
								signal: isCurrentPaste()
									? controller.signal
									: AbortSignal.abort(),
							});
							if (!imported || !isCurrentPaste()) continue;
							const duration =
								asset.duration != null
									? mediaTimeFromSeconds({ seconds: asset.duration })
									: DEFAULT_NEW_ELEMENT_DURATION;
							const trackType = asset.type === "audio" ? "audio" : "video";

							const element = buildElementFromMedia({
								mediaId: imported.id,
								mediaType: asset.type,
								name: asset.name,
								duration,
								startTime,
								buffer:
									asset.type === "audio"
										? new AudioBuffer({ length: 1, sampleRate: 44100 })
										: undefined,
							});

							const insertCmd = new InsertElementCommand({
								element,
								placement: { mode: "auto", trackType },
							});
							editor.command.execute({ command: insertCmd });
							importedNames.push(asset.name);
						}

						return {
							uploadedCount: importedNames.length,
							assetNames: importedNames,
						};
					},
				});
			} catch (error) {
				console.error("Failed to paste media:", error);
			}
		};

		window.addEventListener("paste", handlePaste);
		return () => {
			controller.abort();
			window.removeEventListener("paste", handlePaste);
		};
	}, [editor]);
}
