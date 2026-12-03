"use client";

import { useState, useEffect } from "react";
import { useEditor } from "@/editor/use-editor";
import { invokeAction } from "@/actions";
import { EditableTimecode } from "@/components/editable-timecode";
import { Button } from "@/components/ui/button";
import {
	FullScreenIcon,
	PauseIcon,
	PlayIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Separator } from "@/components/ui/separator";
import {
	Select,
	SelectTrigger,
	SelectContent,
	SelectItem,
	SelectSeparator,
} from "@/components/ui/select";
import { PREVIEW_ZOOM_PRESETS } from "@/preview/zoom";
import { usePreviewViewport } from "./preview-viewport";
import { GridPopover } from "./guide-popover";
import { usePreviewStore } from "@/preview/preview-store";
import { formatMediaTimecode, type MediaTime } from "@/wasm";

export function PreviewToolbar({
	onToggleFullscreen,
}: {
	onToggleFullscreen: () => void;
}) {
	return (
		<div>
			<div className="grid grid-cols-[1fr_auto_1fr] items-center pb-1 pt-5 px-5">
				<TimecodeDisplay />
				<PlayPauseButton />
				<div className="justify-self-end flex items-center gap-2.5">
					<PreviewQualitySelect />
					<ZoomSelect />
					<Separator orientation="vertical" className="h-4" />
					{/* v0.4.0 */}
					{/* <GridPopover>
					<Button
						variant={activeGuideDefinition ? "secondary" : "text"}
						size="icon"
					>
						{activeGuideDefinition ? (
							activeGuideDefinition.renderTriggerIcon()
						) : (
							<HugeiconsIcon icon={GridTableIcon} />
						)}
					</Button>
				</GridPopover> */}
					<Button
						variant="text"
						onClick={onToggleFullscreen}
						aria-label="Fullscreen preview"
					>
						<HugeiconsIcon icon={FullScreenIcon} />
					</Button>
				</div>
			</div>
			<PreviewQualityHint />
		</div>
	);
}

function PreviewQualitySelect() {
	const outputScale = usePreviewStore((state) => state.outputScale);
	const setOutputScale = usePreviewStore((state) => state.setOutputScale);
	return (
		<select
			aria-label="Preview quality"
			className="bg-background text-xs rounded border px-1 py-1"
			value={String(outputScale)}
			onChange={(event) =>
				setOutputScale(event.target.value === "0.5" ? 0.5 : 1)
			}
		>
			<option value="1">Full</option>
			<option value="0.5">Half</option>
		</select>
	);
}

function PreviewQualityHint() {
	const fullResolutionForEffects = usePreviewStore(
		(state) => state.fullResolutionForEffects,
	);
	return (
		<p
			className="text-muted-foreground text-center text-[10px] pb-2"
			role="status"
		>
			{fullResolutionForEffects
				? "Effects use full-resolution preview. Export stays full quality."
				: "Preview quality only. Export stays full resolution."}
		</p>
	);
}

function TimecodeDisplay() {
	const editor = useEditor();
	const totalDuration = useEditor((e) => e.timeline.getTotalDuration());
	const fps = useEditor((e) => e.project.getActive().settings.fps);
	const [currentTime, setCurrentTime] = useState<MediaTime>(() =>
		editor.playback.getCurrentTime(),
	);

	useEffect(() => {
		const unsubscribeUpdate = editor.playback.onUpdate(setCurrentTime);
		const unsubscribeSeek = editor.playback.onSeek(setCurrentTime);
		return () => {
			unsubscribeUpdate();
			unsubscribeSeek();
		};
	}, [editor.playback]);

	return (
		<div className="flex items-center">
			<EditableTimecode
				time={currentTime}
				duration={totalDuration}
				format="HH:MM:SS:FF"
				fps={fps}
				onTimeChange={({ time }) => editor.playback.seek({ time })}
				className="text-center"
			/>
			<span className="text-muted-foreground px-2 font-mono text-xs">/</span>
			<span className="text-muted-foreground font-mono text-xs">
				{formatMediaTimecode({
					time: totalDuration,
					format: "HH:MM:SS:FF",
					fps,
				})}
			</span>
		</div>
	);
}

function ZoomSelect() {
	const { isAtFit, zoomPercent, fitToScreen, setViewportPercent } =
		usePreviewViewport();

	const displayLabel = isAtFit ? "Fit" : `${zoomPercent}%`;

	const onValueChange = (value: string) => {
		if (value === "fit") {
			fitToScreen();
		} else {
			setViewportPercent({ percent: Number(value) });
		}
	};

	return (
		<Select
			value={isAtFit ? "fit" : String(zoomPercent)}
			onValueChange={onValueChange}
		>
			<SelectTrigger className="tabular-nums">{displayLabel}</SelectTrigger>
			<SelectContent>
				<SelectItem value="fit">Fit</SelectItem>
				<SelectSeparator />
				{PREVIEW_ZOOM_PRESETS.map((preset) => (
					<SelectItem key={preset} value={String(preset)}>
						{preset}%
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function PlayPauseButton() {
	const isPlaying = useEditor((e) => e.playback.getIsPlaying());

	return (
		<Button
			variant="text"
			size="icon"
			aria-label={isPlaying ? "Pause preview" : "Play preview"}
			onClick={() => invokeAction("toggle-play")}
		>
			<HugeiconsIcon icon={isPlaying ? PauseIcon : PlayIcon} />
		</Button>
	);
}
