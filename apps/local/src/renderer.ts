export const LOCAL_RENDERER_BACKEND = "WebGL2";

export function configureLocalRenderer(): void {
	Object.defineProperty(navigator, "gpu", {
		value: undefined,
		configurable: true,
	});
}
