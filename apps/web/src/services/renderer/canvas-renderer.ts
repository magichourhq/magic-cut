import type { FrameRate } from "opencut-wasm";
import type { AnyBaseNode } from "./nodes/base-node";
import { createCanvasSurface } from "./canvas-utils";
import { buildFrameDescriptor } from "./compositor/frame-descriptor";
import { wasmCompositor } from "./compositor/wasm-compositor";
import {
	scaleFrameForOutput,
	type OutputScale,
} from "./compositor/output-scale";
import { resolveRenderTree } from "./resolve";
import {
	measureSpanAsync,
	measureSpanSync,
	onRenderPerfFrameComplete,
} from "@/diagnostics/render-perf";

export type CanvasRendererParams = {
	width: number;
	height: number;
	fps: FrameRate;
	outputScale?: OutputScale;
};

export class CanvasRenderer {
	canvas: OffscreenCanvas;
	context: OffscreenCanvasRenderingContext2D;
	width: number;
	height: number;
	fps: FrameRate;
	private outputScale: OutputScale;
	private appliedOutputScale: OutputScale;

	constructor({ width, height, fps, outputScale = 1 }: CanvasRendererParams) {
		this.width = width;
		this.height = height;
		this.fps = fps;
		this.outputScale = outputScale;
		this.appliedOutputScale = outputScale;

		const surface = createCanvasSurface({ width, height });
		this.canvas = surface.canvas;
		this.context = surface.context;
	}

	getOutputCanvas(): HTMLCanvasElement {
		wasmCompositor.ensureInitialized({
			width: Math.max(1, Math.round(this.width * this.outputScale)),
			height: Math.max(1, Math.round(this.height * this.outputScale)),
		});
		return wasmCompositor.getCanvas();
	}

	getAppliedOutputScale(): OutputScale {
		return this.appliedOutputScale;
	}

	isOutputSizeCurrent(): boolean {
		const canvas = wasmCompositor.getCanvas();
		return (
			canvas.width ===
				Math.max(1, Math.round(this.width * this.appliedOutputScale)) &&
			canvas.height ===
				Math.max(1, Math.round(this.height * this.appliedOutputScale))
		);
	}

	setSize({ width, height }: { width: number; height: number }) {
		this.width = width;
		this.height = height;

		const surface = createCanvasSurface({ width, height });
		this.canvas = surface.canvas;
		this.context = surface.context;
	}

	async render({
		node,
		time,
		shouldRender,
	}: {
		node: AnyBaseNode;
		time: number;
		shouldRender?: () => boolean;
	}) {
		if (shouldRender?.() === false) return;
		await measureSpanAsync({
			name: "resolve",
			fn: () => resolveRenderTree({ node, renderer: this, time }),
		});
		if (shouldRender?.() === false) return;
		const { frame, textures } = await measureSpanAsync({
			name: "buildFrame",
			fn: () => buildFrameDescriptor({ node, renderer: this }),
		});
		if (shouldRender?.() === false) return;
		const outputFrame = scaleFrameForOutput({
			frame,
			outputScale: this.outputScale,
		});
		this.appliedOutputScale = outputFrame === frame ? 1 : this.outputScale;
		wasmCompositor.ensureInitialized({
			width: outputFrame.width,
			height: outputFrame.height,
		});
		measureSpanSync({
			name: "syncTextures",
			fn: () => wasmCompositor.syncTextures(textures),
		});
		measureSpanSync({
			name: "renderFrame",
			fn: () => wasmCompositor.render(outputFrame),
		});
	}

	async renderToCanvas({
		node,
		time,
		targetCanvas,
	}: {
		node: AnyBaseNode;
		time: number;
		targetCanvas: HTMLCanvasElement;
	}) {
		await this.render({ node, time });

		const ctx = targetCanvas.getContext("2d");
		if (!ctx) {
			throw new Error("Failed to get target canvas context");
		}

		measureSpanSync({
			name: "drawImage",
			fn: () =>
				ctx.drawImage(
					wasmCompositor.getCanvas(),
					0,
					0,
					targetCanvas.width,
					targetCanvas.height,
				),
		});
		onRenderPerfFrameComplete();
	}
}
