import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import wasm from "vite-plugin-wasm";
import { fileURLToPath } from "node:url";
import manifest from "./package.json";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const source = local("../web/src");

export default defineConfig({
	plugins: [react(), tailwindcss(), wasm()],
	resolve: {
		dedupe: Object.keys(manifest.dependencies),
		alias: [
			{ find: "next/navigation", replacement: local("./src/navigation.tsx") },
			{ find: "next/link", replacement: local("./src/navigation.tsx") },
			{ find: "next/image", replacement: local("./src/next-image.tsx") },
			{
				find: "@/components/editor/editor-header",
				replacement: local("./src/Header.tsx"),
			},
			{
				find: "@/components/editor/mobile-gate",
				replacement: local("./src/MobileGate.tsx"),
			},
			{
				find: /^@\/components\/editor\/panels\/assets$/,
				replacement: local("./src/AssetsPanel.tsx"),
			},
			{
				find: /^@\/components\/editor\/panels\/properties$/,
				replacement: local("./src/PropertiesPanel.tsx"),
			},
			{ find: "@/fonts/google-fonts", replacement: local("./src/fonts.ts") },
			{
				find: "@/subtitles/components/assets-view",
				replacement: local("./src/Captions.tsx"),
			},
			{
				find: "@/components/editor/onboarding",
				replacement: local("./src/noop.tsx"),
			},
			{
				find: "@/changelog/components/changelog-notification",
				replacement: local("./src/noop.tsx"),
			},
			{ find: /^@\//, replacement: `${source}/` },
		],
	},
	define: {
		"process.env.NODE_ENV": JSON.stringify(
			process.env.NODE_ENV || "production",
		),
		"process.env.NEXT_PUBLIC_SITE_URL": JSON.stringify("http://127.0.0.1:4173"),
	},
	server: {
		host: "127.0.0.1",
		port: 4173,
		strictPort: true,
		fs: { allow: [local("../../")] },
		headers: {
			"Cross-Origin-Opener-Policy": "same-origin",
			"Cross-Origin-Embedder-Policy": "require-corp",
		},
	},
	worker: { format: "es", plugins: () => [wasm()] },
	build: {
		target: "es2022",
		sourcemap: true,
		assetsInlineLimit: 0,
		chunkSizeWarningLimit: 2000,
	},
});
