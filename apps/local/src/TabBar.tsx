import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { useAssetsPanelStore } from "@/components/editor/panels/assets/assets-panel-store";
import { cn } from "@/utils/ui";

export const LOCAL_TABS = [
	{ key: "media", label: "Media" },
	{ key: "sounds", label: "Audio" },
	{ key: "text", label: "Text" },
	{ key: "captions", label: "Captions" },
	{ key: "effects", label: "Effects" },
	{ key: "settings", label: "Settings" },
] as const;

export type LocalTab = (typeof LOCAL_TABS)[number]["key"];

export function isLocalTab(tab: string): tab is LocalTab {
	return LOCAL_TABS.some((entry) => entry.key === tab);
}

export function TabBar() {
	const activeTab = useAssetsPanelStore((state) => state.activeTab);
	const setActiveTab = useAssetsPanelStore((state) => state.setActiveTab);
	const selectedTab = isLocalTab(activeTab) ? activeTab : "media";
	const buttonRefs = useRef(new Map<LocalTab, HTMLButtonElement>());

	const handleNavigation = ({
		event,
		index,
	}: {
		event: KeyboardEvent<HTMLButtonElement>;
		index: number;
	}) => {
		let nextIndex: number;
		switch (event.key) {
			case "ArrowDown":
			case "ArrowRight":
				nextIndex = (index + 1) % LOCAL_TABS.length;
				break;
			case "ArrowUp":
			case "ArrowLeft":
				nextIndex = (index - 1 + LOCAL_TABS.length) % LOCAL_TABS.length;
				break;
			case "Home":
				nextIndex = 0;
				break;
			case "End":
				nextIndex = LOCAL_TABS.length - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		event.stopPropagation();
		const nextTab = LOCAL_TABS[nextIndex].key;
		setActiveTab(nextTab);
		buttonRefs.current.get(nextTab)?.focus();
	};

	return (
		<div
			role="tablist"
			aria-label="Editing tools"
			aria-orientation="vertical"
			className="flex w-16 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border p-1.5"
		>
			{LOCAL_TABS.map((tab, index) => (
				<button
					key={tab.key}
					ref={(button) => {
						if (button) buttonRefs.current.set(tab.key, button);
						else buttonRefs.current.delete(tab.key);
					}}
					type="button"
					role="tab"
					id={`magic-cut-tab-${tab.key}`}
					aria-label={tab.label}
					aria-controls={`magic-cut-panel-${tab.key}`}
					aria-selected={selectedTab === tab.key}
					tabIndex={selectedTab === tab.key ? 0 : -1}
					onClick={() => setActiveTab(tab.key)}
					onKeyDown={(event) => handleNavigation({ event, index })}
					className={cn(
						"flex min-h-14 w-full shrink-0 flex-col items-center justify-center gap-1 rounded-md px-0.5 py-2 text-[10px] outline-none focus-visible:ring-2 focus-visible:ring-primary",
						selectedTab === tab.key
							? "bg-primary/15 text-primary"
							: "text-muted-foreground hover:bg-accent hover:text-foreground",
					)}
				>
					<ToolIcon tab={tab.key} />
					<span>{tab.label}</span>
				</button>
			))}
		</div>
	);
}

function ToolIcon({ tab }: { tab: LocalTab }) {
	const shapes: Record<LocalTab, ReactNode> = {
		media: (
			<>
				<rect x="3" y="5" width="18" height="15" rx="2" />
				<path d="m3 10 5-5m1 5 5-5m1 5 5-5M3 10h18" />
				<path d="m10 13 5 2.5-5 2.5z" />
			</>
		),
		sounds: (
			<>
				<path d="M5 10v4m4-8v12m6-12v12m4-8v4M12 3v18" />
			</>
		),
		text: <path d="M5 6V4h14v2M12 4v16m-4 0h8" />,
		captions: (
			<>
				<rect x="2.5" y="5" width="19" height="14" rx="3" />
				<path d="M10 9H7v6h3m7-6h-3v6h3" />
			</>
		),
		effects: (
			<>
				<path d="m12 3 2.7 6.3L21 12l-6.3 2.7L12 21l-2.7-6.3L3 12l6.3-2.7z" />
				<path d="M19 3v4m-2-2h4" />
			</>
		),
		settings: (
			<>
				<path d="M4 6h16M4 12h16M4 18h16" />
				<rect x="7" y="4" width="3" height="4" rx="1" fill="currentColor" />
				<rect x="14" y="10" width="3" height="4" rx="1" fill="currentColor" />
				<rect x="8" y="16" width="3" height="4" rx="1" fill="currentColor" />
			</>
		),
	};

	return (
		<svg
			viewBox="0 0 24 24"
			width="22"
			height="22"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			{shapes[tab]}
		</svg>
	);
}
