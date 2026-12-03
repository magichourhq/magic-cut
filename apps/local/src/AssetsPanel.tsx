import { useAssetsPanelStore } from "@/components/editor/panels/assets/assets-panel-store";
import { MediaView } from "@/components/editor/panels/assets/views/assets";
import { SettingsView } from "@/components/editor/panels/assets/views/settings";
import { TextView } from "@/text/components/assets-view";
import { EffectsView } from "@/effects/components/assets-view";
import { Captions } from "@/subtitles/components/assets-view";
import { useEditor } from "@/editor/use-editor";
import { hasMediaId } from "@/timeline/element-utils";
import type { TimelineElement } from "@/timeline";
import { TabBar, isLocalTab } from "./TabBar";

export function AssetsPanel() {
	const requestedTab = useAssetsPanelStore((state) => state.activeTab);
	const activeTab = isLocalTab(requestedTab) ? requestedTab : "media";
	const mediaAssets = useEditor((editor) => editor.media.getAssets());
	const activeScene = useEditor((editor) =>
		editor.scenes.getActiveSceneOrNull(),
	);
	const availableMedia = new Set(mediaAssets.map((asset) => asset.id));
	const missingNames = activeScene
		? [
				...activeScene.tracks.overlay,
				activeScene.tracks.main,
				...activeScene.tracks.audio,
			]
				.flatMap<TimelineElement>((track) => track.elements)
				.filter(
					(element) =>
						hasMediaId(element) && !availableMedia.has(element.mediaId),
				)
				.map((element) => element.name)
		: [];
	const views = {
		media: <MediaView />,
		sounds: (
			<div className="flex h-full min-h-0 flex-col">
				<p className="border-b border-border px-3 py-2 text-xs leading-relaxed text-muted-foreground">
					Import voiceover and music from your computer. Drag audio onto the
					timeline, then select it to adjust volume and timing.
				</p>
				<div className="min-h-0 flex-1">
					<MediaView />
				</div>
			</div>
		),
		text: <TextView />,
		captions: <Captions />,
		effects: <EffectsView />,
		settings: <SettingsView />,
	};

	return (
		<section
			aria-label="Media and editing tools"
			className="panel flex h-full overflow-hidden rounded-sm border border-border bg-background"
		>
			<TabBar />
			<div
				role="tabpanel"
				id={`magic-cut-panel-${activeTab}`}
				aria-labelledby={`magic-cut-tab-${activeTab}`}
				className="flex min-w-0 flex-1 flex-col overflow-hidden"
			>
				{missingNames.length > 0 && (
					<div
						role="alert"
						className="border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed"
					>
						<strong>Source media is missing.</strong> {missingNames.join(", ")}.
						Restore a project backup or remove and reimport the affected clips
						before exporting.
					</div>
				)}
				<div className="min-h-0 flex-1">{views[activeTab]}</div>
			</div>
		</section>
	);
}
