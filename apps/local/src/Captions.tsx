import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { useEditor } from "@/editor/use-editor";
import { extractTimelineAudio } from "@/media/mediabunny";
import { decodeAudioToFloat32 } from "@/media/audio";
import { buildCaptionChunks } from "@/transcription/caption";
import { insertCaptionChunksAsTextTrack } from "@/subtitles/insert";
import { buildSubtitleTextElement } from "@/subtitles/build-subtitle-text-element";
import { parseSubtitleFile } from "@/subtitles/parse";
import type { SubtitleCue } from "@/subtitles/types";
import type { TextTrack } from "@/timeline";
import { InsertElementCommand, BatchCommand } from "@/commands";
import { mediaTimeFromSeconds, mediaTimeToSeconds } from "@/wasm";
import { transcriptionService } from "./transcription-service";

const fieldClass =
	"w-full rounded border border-border bg-background px-2 py-1.5 text-xs";
const darkCaptionBackground = {
	enabled: true,
	color: "rgba(17, 17, 17, 0.85)",
	paddingX: 12,
	paddingY: 6,
	cornerRadius: 4,
};

export function Captions() {
	const editor = useEditor();
	const tracks = useEditor((current) => current.scenes.getActiveScene().tracks);
	const textTracks = tracks.overlay.filter(
		(track): track is TextTrack => track.type === "text",
	);
	const [trackId, setTrackId] = useState("");
	const [sourceId, setSourceId] = useState("mix");
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const fileInput = useRef<HTMLInputElement>(null);
	const requestId = useRef(0);
	const importRequestId = useRef(0);
	const mounted = useRef(true);
	const readOrigin = () => {
		const project = editor.project.getActiveOrNull();
		return {
			projectId: project?.metadata.id ?? null,
			sceneId:
				project?.currentSceneId ??
				editor.scenes.getActiveSceneOrNull()?.id ??
				null,
		};
	};
	const originRef = useRef(readOrigin());
	const isCurrentOrigin = (origin: ReturnType<typeof readOrigin>) => {
		const current = readOrigin();
		return (
			mounted.current &&
			origin.projectId !== null &&
			origin.sceneId !== null &&
			current.projectId === origin.projectId &&
			current.sceneId === origin.sceneId &&
			editor.scenes.getActiveSceneOrNull()?.id === origin.sceneId
		);
	};
	const chosenTrack =
		textTracks.find((track) => track.id === trackId) ??
		(trackId === "new"
			? undefined
			: textTracks.find((track) =>
					track.elements.some((element) => element.name.startsWith("Caption ")),
				));

	useEffect(() => {
		mounted.current = true;
		const reconcileOrigin = () => {
			const next = readOrigin();
			if (
				next.projectId === originRef.current.projectId &&
				next.sceneId === originRef.current.sceneId
			)
				return;
			originRef.current = next;
			requestId.current += 1;
			importRequestId.current += 1;
			transcriptionService.cancel();
			setBusy(false);
			setTrackId("");
			setSourceId("mix");
			setStatus("");
			setError("");
		};
		const unsubscribeProject = editor.project.subscribe(reconcileOrigin);
		const unsubscribeScene = editor.scenes.subscribe(reconcileOrigin);
		reconcileOrigin();
		return () => {
			mounted.current = false;
			requestId.current += 1;
			importRequestId.current += 1;
			transcriptionService.cancel();
			unsubscribeProject();
			unsubscribeScene();
		};
	}, [editor]);

	const insertCues = (captions: SubtitleCue[]) => {
		if (!captions.length) throw new Error("No caption cues were found.");
		const styledCaptions = captions.map((caption) => ({
			...caption,
			style: {
				...caption.style,
				background: { ...darkCaptionBackground, ...caption.style?.background },
			},
		}));
		const currentTracks = editor.scenes.getActiveScene().tracks;
		const existingTrack = currentTracks.overlay.find(
			(track) => track.id === chosenTrack?.id && track.type === "text",
		);
		if (!existingTrack) {
			const insertedTrackId = insertCaptionChunksAsTextTrack({
				editor,
				captions: styledCaptions,
			});
			if (insertedTrackId) setTrackId(insertedTrackId);
			return;
		}
		editor.command.execute({
			command: new BatchCommand(
				styledCaptions.map(
					(caption, index) =>
						new InsertElementCommand({
							placement: { mode: "explicit", trackId: existingTrack.id },
							element: buildSubtitleTextElement({
								index,
								caption,
								canvasSize: editor.project.getActive().settings.canvasSize,
							}),
						}),
				),
			),
		});
	};

	const generate = async () => {
		const currentRequest = ++requestId.current;
		const currentOrigin = readOrigin();
		const isCurrent = () =>
			requestId.current === currentRequest && isCurrentOrigin(currentOrigin);
		setBusy(true);
		setError("");
		setStatus("Checking local caption pack…");
		try {
			await transcriptionService.checkAvailability();
			if (!isCurrent()) return;
			setStatus("Preparing timeline audio…");
			const currentTracks = editor.scenes.getActiveScene().tracks;
			const sourceTracks =
				sourceId === "mix"
					? currentTracks
					: {
							...currentTracks,
							main: { ...currentTracks.main, muted: true },
							overlay: currentTracks.overlay.map((track) =>
								track.type === "video" ? { ...track, muted: true } : track,
							),
							audio: currentTracks.audio.filter(
								(track) => track.id === sourceId,
							),
						};
			const audioBlob = await extractTimelineAudio({
				tracks: sourceTracks,
				mediaAssets: editor.media.getAssets(),
				totalDuration: editor.timeline.getTotalDuration(),
			});
			if (!isCurrent()) return;
			const { samples } = await decodeAudioToFloat32({
				audioBlob,
				sampleRate: 16000,
			});
			if (!isCurrent()) return;
			const result = await transcriptionService.transcribe({
				audioData: samples,
				onProgress: (progress) => {
					if (isCurrent())
						setStatus(progress.message ?? "Transcribing locally…");
				},
			});
			if (!isCurrent()) return;
			const captions = buildCaptionChunks({
				segments: result.segments,
				minDuration: 0,
			});
			insertCues(captions);
			setStatus(
				`Added ${captions.length} editable captions. Review the words and timing before exporting.`,
			);
		} catch (caught) {
			if (isCurrent())
				setError(
					caught instanceof Error
						? caught.message
						: "Local captions could not be generated.",
				);
		} finally {
			if (isCurrent()) setBusy(false);
		}
	};

	const importSubtitles = async (file: File) => {
		const currentImport = ++importRequestId.current;
		const currentOrigin = readOrigin();
		const isCurrent = () =>
			importRequestId.current === currentImport &&
			isCurrentOrigin(currentOrigin);
		setError("");
		try {
			const input = await file.text();
			if (!isCurrent()) return;
			const result = parseSubtitleFile({
				fileName: file.name,
				input,
			});
			insertCues(result.captions);
			setStatus(
				`Imported ${result.captions.length} editable captions.${result.skippedCueCount ? ` Skipped ${result.skippedCueCount} malformed cues.` : ""}`,
			);
		} catch (caught) {
			if (isCurrent())
				setError(
					caught instanceof Error
						? caught.message
						: "Could not import this subtitle file.",
				);
		}
	};

	const exportSubtitles = () => {
		if (!chosenTrack) return;
		const cues = [...chosenTrack.elements]
			.filter(
				(element) =>
					!element.hidden && String(element.params.content ?? "").trim(),
			)
			.sort((first, second) => first.startTime - second.startTime);
		const formatTimestamp = (seconds: number) => {
			const milliseconds = Math.max(0, Math.round(seconds * 1000));
			return `${String(Math.floor(milliseconds / 3600000)).padStart(2, "0")}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, "0")}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")},${String(milliseconds % 1000).padStart(3, "0")}`;
		};
		const srt = cues
			.map((element, index) => {
				const start = mediaTimeToSeconds({ time: element.startTime });
				const end = start + mediaTimeToSeconds({ time: element.duration });
				return `${index + 1}\n${formatTimestamp(start)} --> ${formatTimestamp(end)}\n${String(element.params.content).replace(/\r\n?/g, "\n")}\n`;
			})
			.join("\n");
		const downloadUrl = URL.createObjectURL(
			new Blob([srt], { type: "application/x-subrip;charset=utf-8" }),
		);
		const link = document.createElement("a");
		link.href = downloadUrl;
		link.download = `${editor.project.getActive().metadata.name.replace(/[^a-z0-9._-]+/gi, "-") || "magic-cut"}.srt`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
		setStatus(
			`Exported ${cues.length} subtitle cues. SRT keeps text and timing; the video keeps your caption styling.`,
		);
	};

	return (
		<div
			className="flex h-full flex-col overflow-y-auto p-3 text-sm"
			aria-label="Captions"
		>
			<h2 className="mb-1 font-semibold">Captions</h2>
			<p className="mb-4 text-xs leading-relaxed text-muted-foreground">
				Add captions by hand, import subtitles, or transcribe English on this
				machine. Everything stays local.
			</p>
			<input
				ref={fileInput}
				className="hidden"
				type="file"
				accept=".srt,.ass"
				aria-label="Import subtitle file"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file) void importSubtitles(file);
				}}
			/>
			<div className="mb-3 grid grid-cols-2 gap-2">
				<Button
					size="sm"
					variant="outline"
					onClick={() => fileInput.current?.click()}
				>
					Import SRT / ASS
				</Button>
				<Button
					size="sm"
					variant="outline"
					disabled={!chosenTrack?.elements.length}
					onClick={exportSubtitles}
				>
					Export SRT
				</Button>
			</div>
			<label className="mb-3 flex flex-col gap-1 text-xs">
				Caption track
				<select
					aria-label="Caption track"
					className={fieldClass}
					value={chosenTrack?.id ?? "new"}
					onChange={(event) => setTrackId(event.target.value)}
				>
					<option value="new">New caption track</option>
					{textTracks.map((track, index) => (
						<option key={track.id} value={track.id}>
							{track.name || `Text ${index + 1}`} ({track.elements.length} cues)
						</option>
					))}
				</select>
			</label>
			<form
				className="mb-4 space-y-2 rounded border border-border p-3"
				onSubmit={(event) => {
					event.preventDefault();
					const form = event.currentTarget;
					const values = new FormData(form);
					const start = Number(values.get("start"));
					const duration = Number(values.get("duration"));
					const text = String(values.get("text") ?? "").trim();
					if (
						!text ||
						!Number.isFinite(start) ||
						start < 0 ||
						!Number.isFinite(duration) ||
						duration <= 0
					)
						return;
					try {
						insertCues([{ text, startTime: start, duration }]);
						setError("");
						setStatus(
							"Caption added. Open its row below or select it on the timeline to edit its style.",
						);
						(form.elements.namedItem("text") as HTMLTextAreaElement).value = "";
					} catch (caught) {
						setError(
							caught instanceof Error
								? caught.message
								: "Could not add caption.",
						);
					}
				}}
			>
				<label className="flex flex-col gap-1 text-xs">
					Manual caption
					<textarea
						required
						name="text"
						rows={2}
						placeholder="Type a caption"
						className={fieldClass}
					/>
				</label>
				<div className="grid grid-cols-2 gap-2">
					<label className="flex flex-col gap-1 text-xs">
						Start (seconds)
						<input
							name="start"
							type="number"
							min="0"
							step="0.01"
							defaultValue="0"
							required
							className={fieldClass}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs">
						Duration (seconds)
						<input
							name="duration"
							type="number"
							min="0.01"
							step="0.01"
							defaultValue="3"
							required
							className={fieldClass}
						/>
					</label>
				</div>
				<div className="flex gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={(event: MouseEvent<HTMLButtonElement>) => {
							const form = event.currentTarget.form;
							const field = form?.elements.namedItem(
								"start",
							) as HTMLInputElement | null;
							if (field)
								field.value = mediaTimeToSeconds({
									time: editor.playback.getCurrentTime(),
								}).toFixed(2);
						}}
					>
						Use playhead
					</Button>
					<Button type="submit" size="sm">
						Add caption
					</Button>
				</div>
			</form>
			<div className="mb-4 space-y-2 rounded border border-border p-3">
				<h3 className="text-xs font-semibold">Local auto-captions</h3>
				<p className="text-xs leading-relaxed text-muted-foreground">
					Whisper Tiny English, q8. Offline packages include the 41.5 MiB model
					pack. Inference stays local; proofread the results.
				</p>
				{tracks.audio.length > 0 && (
					<label className="flex flex-col gap-1 text-xs">
						Transcribe audio from
						<select
							aria-label="Transcribe audio from"
							value={sourceId}
							onChange={(event) => setSourceId(event.target.value)}
							className={fieldClass}
							disabled={busy}
						>
							<option value="mix">Full timeline mix</option>
							{tracks.audio.map((track) => (
								<option key={track.id} value={track.id}>
									{track.name}
								</option>
							))}
						</select>
					</label>
				)}
				<p className="text-xs text-muted-foreground">
					For the clearest words, choose the voiceover track or mute music
					before generating.
				</p>
				<div className="flex gap-2">
					<Button
						size="sm"
						disabled={busy || editor.timeline.getTotalDuration() <= 0}
						onClick={() => void generate()}
					>
						{busy ? "Working locally…" : "Generate English captions"}
					</Button>
					{busy && (
						<Button
							size="sm"
							variant="outline"
							onClick={() => {
								requestId.current += 1;
								transcriptionService.cancel();
								setBusy(false);
								setStatus("Transcription canceled. Your edit is unchanged.");
							}}
						>
							Cancel
						</Button>
					)}
				</div>
			</div>
			{error && (
				<p
					role="alert"
					className="mb-3 rounded border border-destructive/30 bg-destructive/10 p-2 text-xs"
				>
					{error}
				</p>
			)}
			{status && (
				<p
					role="status"
					className="mb-3 text-xs leading-relaxed text-muted-foreground"
				>
					{status}
				</p>
			)}
			{chosenTrack && (
				<div className="space-y-2">
					<h3 className="text-xs font-semibold">Edit text, timing and style</h3>
					<label className="flex items-center gap-2 text-xs">
						<input
							type="checkbox"
							aria-label="Dark caption backing"
							checked={
								chosenTrack.elements.length > 0 &&
								chosenTrack.elements.every(
									(element) =>
										element.params["background.enabled"] === true &&
										element.params["background.color"] ===
											darkCaptionBackground.color,
								)
							}
							onChange={(event) => {
								const enabled = event.target.checked;
								editor.timeline.updateElements({
									updates: chosenTrack.elements.map((element) => ({
										trackId: chosenTrack.id,
										elementId: element.id,
										patch: {
											params: {
												...element.params,
												"background.enabled": enabled,
												...(enabled
													? {
															"background.color": darkCaptionBackground.color,
															"background.paddingX":
																darkCaptionBackground.paddingX,
															"background.paddingY":
																darkCaptionBackground.paddingY,
															"background.cornerRadius":
																darkCaptionBackground.cornerRadius,
														}
													: {}),
											},
										},
									})),
								});
								setStatus(
									"Caption backing updated for this track. Undo restores every cue's previous style.",
								);
							}}
						/>
						Dark caption backing
					</label>
					{[...chosenTrack.elements]
						.sort((first, second) => first.startTime - second.startTime)
						.map((element) => {
							const start = mediaTimeToSeconds({ time: element.startTime });
							const end =
								start + mediaTimeToSeconds({ time: element.duration });
							return (
								<details
									className="rounded border border-border p-2"
									key={`${element.id}:${element.startTime}:${element.duration}:${element.params.content}:${element.params.fontSize}:${element.params.color}`}
								>
									<summary className="cursor-pointer truncate text-xs">
										{start.toFixed(2)}s · {String(element.params.content)}
									</summary>
									<form
										className="mt-2 space-y-2"
										onSubmit={(event) => {
											event.preventDefault();
											const values = new FormData(event.currentTarget);
											const nextStart = Number(values.get("start"));
											const nextEnd = Number(values.get("end"));
											const content = String(values.get("text") ?? "").trim();
											if (
												!content ||
												!Number.isFinite(nextStart) ||
												nextStart < 0 ||
												!Number.isFinite(nextEnd) ||
												nextEnd <= nextStart
											)
												return;
											editor.timeline.updateElements({
												updates: [
													{
														trackId: chosenTrack.id,
														elementId: element.id,
														patch: {
															startTime: mediaTimeFromSeconds({
																seconds: nextStart,
															}),
															duration: mediaTimeFromSeconds({
																seconds: nextEnd - nextStart,
															}),
															params: {
																...element.params,
																content,
																fontSize: Number(values.get("size")),
																color: String(values.get("color")),
															},
														},
													},
												],
											});
											setStatus(
												"Caption updated. Undo restores the previous text, timing and style.",
											);
										}}
									>
										<label className="flex flex-col gap-1 text-xs">
											Text
											<textarea
												aria-label="Text"
												name="text"
												required
												rows={2}
												className={fieldClass}
												defaultValue={String(element.params.content)}
											/>
										</label>
										<div className="grid grid-cols-2 gap-2">
											<label className="flex flex-col gap-1 text-xs">
												Start (seconds)
												<input
													name="start"
													type="number"
													required
													min="0"
													step="0.01"
													className={fieldClass}
													defaultValue={start.toFixed(2)}
												/>
											</label>
											<label className="flex flex-col gap-1 text-xs">
												End (seconds)
												<input
													name="end"
													type="number"
													required
													min="0.01"
													step="0.01"
													className={fieldClass}
													defaultValue={end.toFixed(2)}
												/>
											</label>
											<label className="flex flex-col gap-1 text-xs">
												Size
												<input
													name="size"
													type="number"
													required
													min="1"
													max="30"
													step="0.5"
													className={fieldClass}
													defaultValue={Number(element.params.fontSize ?? 5)}
												/>
											</label>
											<label className="flex flex-col gap-1 text-xs">
												Color
												<input
													name="color"
													type="color"
													className={fieldClass}
													defaultValue={String(
														element.params.color ?? "#ffffff",
													)}
												/>
											</label>
										</div>
										<div className="flex gap-2">
											<Button type="submit" size="sm">
												Apply
											</Button>
											<Button
												type="button"
												size="sm"
												variant="outline"
												onClick={() => {
													editor.selection.setSelectedElements({
														elements: [
															{
																trackId: chosenTrack.id,
																elementId: element.id,
															},
														],
													});
													editor.playback.seek({ time: element.startTime });
												}}
											>
												Show in preview
											</Button>
										</div>
									</form>
								</details>
							);
						})}
				</div>
			)}
		</div>
	);
}
