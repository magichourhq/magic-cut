import { useState } from "react";
import { PropertiesPanel as UpstreamPropertiesPanel } from "../../web/src/components/editor/panels/properties";
import { useEditor } from "@/editor/use-editor";
import { upsertPathKeyframe } from "@/animation";
import type { ElementAnimations } from "@/animation/types";
import { NUMBER_CHANNEL_LAYOUT } from "@/params";
import { mediaTime, mediaTimeFromSeconds } from "@/wasm";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export function PropertiesPanel() {
	const editor = useEditor();
	const selected = useEditor((instance) =>
		instance.selection.getSelectedElements(),
	);
	useEditor((instance) => instance.scenes.getActiveSceneOrNull());
	const [fadeSeconds, setFadeSeconds] = useState(0.3);
	const elements = editor.timeline.getElementsWithTracks({
		elements: selected,
	});
	const visual = elements.filter(
		({ element }) => element.type === "video" || element.type === "image",
	);
	const audio = elements.filter(
		({ element }) => element.type === "audio" || element.type === "video",
	);

	const reframe = (mode: "fit" | "fill") => {
		const canvas = editor.project.getActive().settings.canvasSize;
		const updates = visual.flatMap(({ element, track }) => {
			if (!("mediaId" in element)) return [];
			const asset = editor.media
				.getAssets()
				.find((candidate) => candidate.id === element.mediaId);
			if (!asset?.width || !asset.height) return [];
			const contain = Math.min(
				canvas.width / asset.width,
				canvas.height / asset.height,
			);
			const cover = Math.max(
				canvas.width / asset.width,
				canvas.height / asset.height,
			);
			const scale = mode === "fill" ? cover / contain : 1;
			return [
				{
					trackId: track.id,
					elementId: element.id,
					patch: {
						params: {
							...element.params,
							"transform.scaleX": scale,
							"transform.scaleY": scale,
							"transform.positionX": 0,
							"transform.positionY": 0,
						},
					},
				},
			];
		});
		editor.timeline.updateElements({ updates });
	};

	const fade = (propertyPath: "opacity" | "volume") => {
		const targets = propertyPath === "opacity" ? visual : audio;
		const updates = targets.map(({ element, track }) => {
			const fadeTicks = Math.min(
				mediaTimeFromSeconds({ seconds: fadeSeconds }),
				Math.floor(element.duration / 2),
			);
			const low = propertyPath === "volume" ? -60 : 0;
			const high = Number(
				element.params[propertyPath] ?? (propertyPath === "volume" ? 0 : 1),
			);
			let animations: ElementAnimations | undefined = {
				...element.animations,
				[propertyPath]: undefined,
			};
			for (const [time, value] of [
				[0, low],
				[fadeTicks, high],
				[element.duration - fadeTicks, high],
				[element.duration, low],
			]) {
				animations = upsertPathKeyframe({
					animations,
					propertyPath,
					time: mediaTime({ ticks: time }),
					value,
					interpolation: "linear",
					channelLayout: NUMBER_CHANNEL_LAYOUT,
					coerceValue: ({ value: nextValue }) =>
						typeof nextValue === "number" ? nextValue : null,
				});
			}
			return {
				trackId: track.id,
				elementId: element.id,
				patch: { animations },
			};
		});
		editor.timeline.updateElements({ updates });
		toast.success(
			propertyPath === "opacity"
				? "Picture fades applied. Undo with Ctrl/Cmd+Z."
				: "Audio fades applied. Undo with Ctrl/Cmd+Z.",
		);
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			{elements.length > 0 && (
				<section
					aria-label="Quick clip controls"
					className="border-b border-border p-2 text-xs"
				>
					{visual.length > 0 && (
						<div className="mb-2 flex gap-2">
							<Button
								size="sm"
								variant="outline"
								onClick={() => reframe("fit")}
							>
								Fit frame
							</Button>
							<Button
								size="sm"
								variant="outline"
								onClick={() => reframe("fill")}
							>
								Fill / crop
							</Button>
						</div>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<label>
							Fade{" "}
							<input
								aria-label="Fade duration in seconds"
								type="number"
								min="0.05"
								max="5"
								step="0.05"
								value={fadeSeconds}
								onChange={(event) =>
									setFadeSeconds(
										Math.min(
											5,
											Math.max(0.05, Number(event.target.value) || 0.3),
										),
									)
								}
								className="w-14 rounded border border-border bg-background p-1"
							/>{" "}
							s
						</label>
						{visual.length > 0 && (
							<Button
								size="sm"
								variant="outline"
								onClick={() => fade("opacity")}
							>
								Fade picture
							</Button>
						)}
						{audio.length > 0 && (
							<Button
								size="sm"
								variant="outline"
								onClick={() => fade("volume")}
							>
								Sound in / out
							</Button>
						)}
					</div>
				</section>
			)}
			<div className="min-h-0 flex-1">
				<UpstreamPropertiesPanel />
			</div>
		</div>
	);
}
