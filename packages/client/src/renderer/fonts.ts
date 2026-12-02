// The bundled font of the Rackwalk_Client (hall-polish design.md, design choice 10; tasks.md, task
// 12.1): the Latin woff2 files of IBM Plex Sans Regular 400, Medium 500, and Bold 700 from
// `@fontsource/ibm-plex-sans`, imported as Vite asset URLs, so that the browser fetches them from
// the Rackwalk_Backend's origin only (Requirement 1, criterion 1; Requirement 9, criterion 1).
//
// `@mapbox/tiny-sdf` draws each glyph with the canvas `font` property, and a canvas silently falls
// back to another font while the named one has not loaded, so the bootstrap awaits
// `loadBundledFonts` before it builds the glyph atlas. Where a weight fails to load, the atlas is
// built with `FALLBACK_FONT_STACK`, the failure is recorded once in the client log, and the hall
// still opens (design.md, Error Handling). `overlays/styles.ts` names the same family through
// `@font-face` rules on the same URLs. Importing this module touches no DOM.
import regularUrl from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2";
import mediumUrl from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2";
import boldUrl from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-normal.woff2";
import type { TransportLogger } from "../transport/backend-client.js";

/** The family name under which the bundled weights are registered. */
export const BUNDLED_FONT_FAMILY = "IBM Plex Sans";

/** The stack used where the bundled font failed to load. */
export const FALLBACK_FONT_STACK = "system-ui, sans-serif";

/** The bundled family followed by the fallback stack, for CSS and the canvas `font` property. */
export const BUNDLED_FONT_STACK = `"${BUNDLED_FONT_FAMILY}", ${FALLBACK_FONT_STACK}`;

export type BundledFontWeight = "400" | "500" | "700";

/** One bundled weight and the asset URL of its Latin woff2 file. */
export interface BundledFontFile {
  readonly weight: BundledFontWeight;
  readonly url: string;
}

/** Regular 400 (overlay body text), Medium 500 (Hall_View labels), Bold 700 (names and titles). */
export const BUNDLED_FONT_FILES: readonly BundledFontFile[] = [
  { weight: "400", url: regularUrl },
  { weight: "500", url: mediumUrl },
  { weight: "700", url: boldUrl },
];

/** The CSS `src` descriptor of one bundled file. */
export function fontFaceSource(file: BundledFontFile): string {
  return `url(${JSON.stringify(file.url)}) format("woff2")`;
}

/** The part of a `FontFace` that the loader uses. */
export interface FontFaceLike {
  load(): Promise<unknown>;
}

/** What `loadBundledFonts` needs from the page: `FontFace`, `document.fonts`, and the client log. */
export interface FontLoadEnv<F extends FontFaceLike = FontFaceLike> {
  FontFace: new (family: string, source: string, descriptors?: FontFaceDescriptors) => F;
  fonts: { add(face: F): unknown };
  logger: TransportLogger;
}

/**
 * Creates one `FontFace` per bundled weight, adds each to `fonts`, and awaits `load()` of all
 * three. Resolves to the font family for `buildGlyphAtlas`: `BUNDLED_FONT_STACK` when every weight
 * loaded, otherwise `FALLBACK_FONT_STACK` after one client-log entry. Never rejects.
 */
export async function loadBundledFonts<F extends FontFaceLike>(
  env: FontLoadEnv<F>,
): Promise<string> {
  const results = await Promise.allSettled(
    BUNDLED_FONT_FILES.map(async (file) => {
      const face = new env.FontFace(BUNDLED_FONT_FAMILY, fontFaceSource(file), {
        weight: file.weight,
        style: "normal",
        display: "swap",
      });
      env.fonts.add(face);
      await face.load();
    }),
  );
  const failedWeights = BUNDLED_FONT_FILES.filter(
    (_, index) => results[index]?.status !== "fulfilled",
  ).map((file) => file.weight);
  if (failedWeights.length === 0) return BUNDLED_FONT_STACK;
  env.logger.warn("The bundled font did not load; the hall labels use the system font.", {
    family: BUNDLED_FONT_FAMILY,
    failedWeights,
  });
  return FALLBACK_FONT_STACK;
}
