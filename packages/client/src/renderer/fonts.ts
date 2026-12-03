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
//
// The names on Equipment faces are drawn in IBM Plex Mono Medium 500, the Latin woff2 of
// `@fontsource/ibm-plex-mono` (hall-polish design choice 36; tasks.md, task 56.1), loaded with the
// three Plex Sans weights before the atlases; where it fails, the Mono atlas uses
// `FALLBACK_FONT_STACK` with one client-log entry of its own. Both packages state in their
// `LICENSE` file the SIL Open Font License 1.1, which allows bundling the fonts with the build.
import monoMediumUrl from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2";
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

/** The family name under which the bundled IBM Plex Mono is registered. */
export const MONO_FONT_FAMILY = "IBM Plex Mono";

/** The bundled Mono family followed by the fallback stack, for the canvas `font` property. */
export const MONO_FONT_STACK = `"${MONO_FONT_FAMILY}", ${FALLBACK_FONT_STACK}`;

/** IBM Plex Mono Medium 500, the font of the names on Equipment faces (design choice 36). */
export const MONO_FONT_FILE: BundledFontFile = { weight: "500", url: monoMediumUrl };

/**
 * Creates the `FontFace` of IBM Plex Mono Medium, adds it to `fonts`, and awaits `load()`. Resolves
 * to the font family for the Mono atlas: `MONO_FONT_STACK` when it loaded, otherwise
 * `FALLBACK_FONT_STACK` after one client-log entry. Never rejects.
 */
export async function loadMonoFont<F extends FontFaceLike>(env: FontLoadEnv<F>): Promise<string> {
  try {
    const face = new env.FontFace(MONO_FONT_FAMILY, fontFaceSource(MONO_FONT_FILE), {
      weight: MONO_FONT_FILE.weight,
      style: "normal",
      display: "swap",
    });
    env.fonts.add(face);
    await face.load();
    return MONO_FONT_STACK;
  } catch {
    env.logger.warn("The bundled font did not load; the face names use the system font.", {
      family: MONO_FONT_FAMILY,
      failedWeights: [MONO_FONT_FILE.weight],
    });
    return FALLBACK_FONT_STACK;
  }
}

/** The font family of the Plex Sans atlases and of the Mono atlas, as loaded. */
export interface BundledFontFamilies {
  readonly sans: string;
  readonly mono: string;
}

/** Loads the three Plex Sans weights and Plex Mono Medium together. Never rejects. */
export async function loadAllBundledFonts<F extends FontFaceLike>(
  env: FontLoadEnv<F>,
): Promise<BundledFontFamilies> {
  const [sans, mono] = await Promise.all([loadBundledFonts(env), loadMonoFont(env)]);
  return { sans, mono };
}
