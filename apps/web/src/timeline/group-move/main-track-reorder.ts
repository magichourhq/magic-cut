import type { VideoTrack } from "@/timeline";
import type { MediaTime } from "@/wasm";
import type { PlannedElementMove } from "./types";

export function resolveMainTrackReorder({
	track,
	elementId,
	pointerTime,
}: {
	track: VideoTrack;
	elementId: string;
	pointerTime: MediaTime;
}): PlannedElementMove[] | null {
	const ordered = [...track.elements].sort(
		(left, right) => left.startTime - right.startTime,
	);
	const moving = ordered.find((element) => element.id === elementId);
	if (!moving) return null;
	const remaining = ordered.filter((element) => element.id !== elementId);
	const targetIndex = remaining.findIndex(
		(element) => pointerTime < element.startTime + element.duration / 2,
	);
	const insertionIndex = targetIndex < 0 ? remaining.length : targetIndex;
	const reordered = [
		...remaining.slice(0, insertionIndex),
		moving,
		...remaining.slice(insertionIndex),
	];
	if (reordered.every((element, index) => element.id === ordered[index].id)) {
		return [];
	}
	let startTime = 0;
	return reordered.map((element) => {
		const move: PlannedElementMove = {
			sourceTrackId: track.id,
			targetTrackId: track.id,
			elementId: element.id,
			newStartTime: startTime as MediaTime,
			selectAfterMove: element.id === elementId,
		};
		startTime += element.duration;
		return move;
	});
}
