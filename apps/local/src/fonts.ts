import type { FontAtlas } from "@/fonts/types";

const localAtlas: FontAtlas = { fonts: {} };

export function getCachedFontAtlas(): FontAtlas {
	return localAtlas;
}

export function clearFontAtlasCache(): void {}

export async function loadFontAtlas(): Promise<FontAtlas> {
	return localAtlas;
}

export async function loadFullFont({
	family,
	weights = [400, 700],
}: {
	family: string;
	weights?: number[];
}): Promise<void> {
	await Promise.all(
		weights.map((weight) =>
			document.fonts.load(`${weight} 16px "${family.replace(/"/g, '\\"')}"`),
		),
	);
}

export async function loadFonts({
	families,
}: {
	families: string[];
}): Promise<void> {
	await Promise.all(families.map((family) => loadFullFont({ family })));
}
