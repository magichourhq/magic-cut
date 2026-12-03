import type { FrameDescriptor } from "./types";

export type OutputScale = 1 | 0.5;

export function scaleFrameForOutput({
	frame,
	outputScale,
}: {
	frame: FrameDescriptor;
	outputScale: OutputScale;
}): FrameDescriptor {
	if (
		outputScale === 1 ||
		frame.items.some((item) => item.effectPassGroups.length > 0)
	) {
		return frame;
	}

	return {
		...frame,
		width: Math.max(1, Math.round(frame.width * outputScale)),
		height: Math.max(1, Math.round(frame.height * outputScale)),
		items: frame.items.map((item) => {
			if (item.type !== "layer") return { ...item };
			return {
				...item,
				transform: {
					...item.transform,
					centerX: item.transform.centerX * outputScale,
					centerY: item.transform.centerY * outputScale,
					width: item.transform.width * outputScale,
					height: item.transform.height * outputScale,
				},
				mask: item.mask
					? { ...item.mask, feather: item.mask.feather * outputScale }
					: null,
			};
		}),
	};
}
