// One-off generator of `src/render-model/font-metrics.ts`, the advance widths and kerning pairs
// of IBM Plex Sans Bold for the glyph atlas charset (hall-polish design choice 10). Property 17
// runs in Node without a canvas and measures the Short_Rack_Name with this table. It also writes
// the advance table of IBM Plex Mono Medium, from the Latin 500 `.woff` of
// `@fontsource/ibm-plex-mono` (design choice 36; task 56.1), and checks that every glyph of the
// charset is 0.600 em wide.
//
// Run once from the repository root, then format the output:
//   node packages/client/test/support/generate-font-metrics.ts
//   npx biome format --write packages/client/src/render-model/font-metrics.ts
//
// It reads the Latin Bold 700 file of `@fontsource/ibm-plex-sans` with opentype.js. opentype.js
// 2 does not decode woff2 without an external Brotli and glyf-transform decoder, so it reads the
// package's `.woff` file of the same subset and weight, which holds the same cmap, hmtx, and GPOS.
// opentype.js 2 also cannot parse GPOS lookup type 9 (extension positioning), which wraps every
// `kern` lookup of this font, so the pair kerning comes from the raw GPOS table below: the `kern`
// lookups of the `latn` default language system, each applied as a shaper does, where the first
// subtable that matches a pair gives that lookup's adjustment.

import opentype, { type Font, type Glyph } from "opentype.js";

interface NodeBuiltins {
  "node:fs": {
    readFileSync(path: string): Uint8Array;
    writeFileSync(path: URL, data: string): void;
  };
  "node:zlib": { inflateSync(data: Uint8Array): Uint8Array };
  "node:module": {
    createRequire(url: string): { resolve(id: string): string };
    registerHooks(hooks: {
      resolve(
        specifier: string,
        context: { parentURL?: string | undefined },
        next: (specifier: string, context: { parentURL?: string | undefined }) => unknown,
      ): unknown;
    }): void;
  };
}
const nodeProcess = (
  globalThis as unknown as {
    process: { getBuiltinModule<K extends keyof NodeBuiltins>(id: K): NodeBuiltins[K] };
  }
).process;
const fs = nodeProcess.getBuiltinModule("node:fs");
const zlib = nodeProcess.getBuiltinModule("node:zlib");
const nodeModule = nodeProcess.getBuiltinModule("node:module");

// The client sources import each other with `.js` specifiers, which Node's type stripping does not
// map to the `.ts` files; this hook does, so the charset comes from the atlas module itself.
nodeModule.registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || !specifier.endsWith(".js")) throw error;
      return next(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});
const { ATLAS_CHARSET, FALLBACK_GLYPH } = await import("../../src/renderer/glyph-layout.js");

const FONT_FILE = "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-normal.woff";
const MONO_FONT_FILE = "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff";
const OUTPUT = new URL("../../src/render-model/font-metrics.ts", import.meta.url);

/** Returns the uncompressed bytes of one sfnt table of a WOFF 1 file. */
function woffTable(woff: Uint8Array, tag: string): DataView {
  const view = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
  const numTables = view.getUint16(12);
  for (let i = 0; i < numTables; i += 1) {
    const entry = 44 + i * 20;
    const entryTag = String.fromCharCode(...woff.subarray(entry, entry + 4));
    if (entryTag !== tag) continue;
    const offset = view.getUint32(entry + 4);
    const compLength = view.getUint32(entry + 8);
    const origLength = view.getUint32(entry + 12);
    const stored = woff.subarray(offset, offset + compLength);
    const bytes = compLength < origLength ? zlib.inflateSync(stored) : stored;
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  throw new Error(`The font has no ${tag} table`);
}

/** The coverage index of a glyph, or -1 when the coverage table does not cover it. */
function coverageIndex(t: DataView, at: number, glyph: number): number {
  const format = t.getUint16(at);
  const count = t.getUint16(at + 2);
  for (let i = 0; i < count; i += 1) {
    if (format === 1) {
      if (t.getUint16(at + 4 + i * 2) === glyph) return i;
    } else {
      const r = at + 4 + i * 6;
      const start = t.getUint16(r);
      if (glyph >= start && glyph <= t.getUint16(r + 2)) return t.getUint16(r + 4) + glyph - start;
    }
  }
  return -1;
}

function glyphClass(t: DataView, at: number, glyph: number): number {
  const format = t.getUint16(at);
  if (format === 1) {
    const start = t.getUint16(at + 2);
    const count = t.getUint16(at + 4);
    return glyph >= start && glyph < start + count ? t.getUint16(at + 6 + (glyph - start) * 2) : 0;
  }
  const count = t.getUint16(at + 2);
  for (let i = 0; i < count; i += 1) {
    const r = at + 4 + i * 6;
    if (glyph >= t.getUint16(r) && glyph <= t.getUint16(r + 2)) return t.getUint16(r + 4);
  }
  return 0;
}

function popcount(n: number): number {
  let c = 0;
  for (let v = n; v; v >>= 1) c += v & 1;
  return c;
}

/** The XAdvance of the value record at `at`, in font units. */
function xAdvance(t: DataView, at: number, format: number): number {
  return format & 0x4 ? t.getInt16(at + popcount(format & 0x3) * 2) : 0;
}

/** The adjustment of one PairPos subtable for the pair, or undefined when it does not match. */
function pairPos(t: DataView, at: number, left: number, right: number): number | undefined {
  const format = t.getUint16(at);
  const index = coverageIndex(t, at + t.getUint16(at + 2), left);
  if (index < 0) return undefined;
  const vf1 = t.getUint16(at + 4);
  const vf2 = t.getUint16(at + 6);
  const size1 = popcount(vf1) * 2;
  const recordSize = size1 + popcount(vf2) * 2;
  if (format === 1) {
    const set = at + t.getUint16(at + 10 + index * 2);
    const count = t.getUint16(set);
    for (let i = 0; i < count; i += 1) {
      const r = set + 2 + i * (2 + recordSize);
      if (t.getUint16(r) === right)
        return xAdvance(t, r + 2, vf1) + xAdvance(t, r + 2 + size1, vf2);
    }
    return undefined;
  }
  const class1 = glyphClass(t, at + t.getUint16(at + 8), left);
  const class2 = glyphClass(t, at + t.getUint16(at + 10), right);
  const class1Count = t.getUint16(at + 12);
  const class2Count = t.getUint16(at + 14);
  if (class1 >= class1Count || class2 >= class2Count) return undefined;
  const r = at + 16 + (class1 * class2Count + class2) * recordSize;
  return xAdvance(t, r, vf1) + xAdvance(t, r + size1, vf2);
}

/** The PairPos subtables of each `kern` lookup of the Latin default language system, in order. */
function kernLookups(font: Font, gpos: DataView): number[][] {
  const table = font.tables.gpos;
  if (!table) return [];
  const script =
    table.scripts.find((s) => s.tag === "latn") ?? table.scripts.find((s) => s.tag === "DFLT");
  const indexes = new Set<number>();
  for (const f of script?.script.defaultLangSys?.featureIndexes ?? []) {
    const feature = table.features[f];
    if (feature?.tag === "kern") for (const l of feature.feature.lookupListIndexes) indexes.add(l);
  }
  const lookupList = gpos.getUint16(8);
  return [...indexes]
    .sort((a, b) => a - b)
    .map((l) => {
      const lookup = lookupList + gpos.getUint16(lookupList + 2 + l * 2);
      const type = gpos.getUint16(lookup);
      const subtables: number[] = [];
      for (let s = 0; s < gpos.getUint16(lookup + 4); s += 1) {
        const sub = lookup + gpos.getUint16(lookup + 6 + s * 2);
        if (type === 2) subtables.push(sub);
        else if (type === 9 && gpos.getUint16(sub + 2) === 2) {
          subtables.push(sub + gpos.getUint32(sub + 4));
        }
      }
      return subtables;
    });
}

function kerning(gpos: DataView, lookups: number[][], left: Glyph, right: Glyph): number {
  let total = 0;
  for (const subtables of lookups) {
    for (const sub of subtables) {
      const value = pairPos(gpos, sub, left.index, right.index);
      if (value !== undefined) {
        total += value;
        break;
      }
    }
  }
  return total;
}

const requireFrom = nodeModule.createRequire(import.meta.url);
const woff = fs.readFileSync(requireFrom.resolve(FONT_FILE));
const font = opentype.parse(
  woff.buffer.slice(woff.byteOffset, woff.byteOffset + woff.byteLength) as ArrayBuffer,
);
const gpos = woffTable(woff, "GPOS");
const lookups = kernLookups(font, gpos);

const chars = Array.from(ATLAS_CHARSET);
const missing = chars.filter((c) => !font.hasChar(c));
if (missing.length > 0) throw new Error(`The font lacks ${JSON.stringify(missing.join(""))}`);
const glyphs = new Map(chars.map((c) => [c, font.charToGlyph(c)]));

const advances = chars.map((c) => `  ${JSON.stringify(c)}: ${glyphs.get(c)?.advanceWidth ?? 0},`);
const pairs: string[] = [];
for (const l of chars) {
  for (const r of chars) {
    const left = glyphs.get(l);
    const right = glyphs.get(r);
    const value = left && right ? kerning(gpos, lookups, left, right) : 0;
    if (value !== 0) pairs.push(`  ${JSON.stringify(l + r)}: ${value},`);
  }
}

const monoWoff = fs.readFileSync(requireFrom.resolve(MONO_FONT_FILE));
const mono = opentype.parse(
  monoWoff.buffer.slice(
    monoWoff.byteOffset,
    monoWoff.byteOffset + monoWoff.byteLength,
  ) as ArrayBuffer,
);
const monoMissing = chars.filter((c) => !mono.hasChar(c));
if (monoMissing.length > 0) {
  throw new Error(`IBM Plex Mono lacks ${JSON.stringify(monoMissing.join(""))}`);
}
const monoAdvances = chars.map((c) => mono.charToGlyph(c).advanceWidth ?? 0);
const monoAdvance = monoAdvances[0] ?? 0;
if (monoAdvances.some((a) => a !== monoAdvance) || monoAdvance / mono.unitsPerEm !== 0.6) {
  throw new Error("IBM Plex Mono Medium is not 0.600 em wide for every glyph of the charset");
}
const monoLines = chars.map((c, i) => `  ${JSON.stringify(c)}: ${monoAdvances[i]},`);

const source = `// Generated by test/support/generate-font-metrics.ts from the Latin Bold 700 file of
// @fontsource/ibm-plex-sans and the Latin Medium 500 file of @fontsource/ibm-plex-mono. Do not edit
// by hand; run the generator again instead.
//
// The advance widths and the kerning pairs of IBM Plex Sans Bold for every character of the glyph
// atlas charset, in font units, so that text widths can be measured without a canvas (hall-polish
// design choice 10).

/** The character that the glyph atlas draws for a character it lacks (\`FALLBACK_GLYPH\`). */
const FALLBACK_CHAR = ${JSON.stringify(FALLBACK_GLYPH)};

/** The font units in one em of IBM Plex Sans Bold. */
export const PLEX_BOLD_UNITS_PER_EM = ${font.unitsPerEm};

/** The advance width of each character of the atlas charset, in font units. */
export const PLEX_BOLD_ADVANCES: Readonly<Record<string, number>> = {
${advances.join("\n")}
};

/** The kerning of each pair of atlas characters that the font kerns, keyed by the two characters. */
export const PLEX_BOLD_KERNING: Readonly<Record<string, number>> = {
${pairs.join("\n")}
};

/**
 * The width of one line of text in IBM Plex Sans Bold, in em: the larger of the kerned and the
 * unkerned width, so that a label fits whether or not the renderer applies the kerning. A character
 * outside the atlas charset is measured as the atlas's fallback glyph.
 */
export function plexBoldWidthEm(text: string): number {
  let unkerned = 0;
  let kerns = 0;
  let previous: string | undefined;
  for (const raw of text) {
    const char = PLEX_BOLD_ADVANCES[raw] === undefined ? FALLBACK_CHAR : raw;
    unkerned += PLEX_BOLD_ADVANCES[char] ?? 0;
    if (previous !== undefined) kerns += PLEX_BOLD_KERNING[previous + char] ?? 0;
    previous = char;
  }
  return Math.max(unkerned, unkerned + kerns) / PLEX_BOLD_UNITS_PER_EM;
}

/** The font units in one em of IBM Plex Mono Medium (hall-polish design choice 36). */
export const PLEX_MONO_UNITS_PER_EM = ${mono.unitsPerEm};

/** The advance width of each character of the atlas charset in IBM Plex Mono Medium: 0.600 em. */
export const PLEX_MONO_ADVANCES: Readonly<Record<string, number>> = {
${monoLines.join("\n")}
};

/**
 * The width of one line of text in IBM Plex Mono Medium, in em. The font has no kerning. A
 * character outside the atlas charset is measured as the atlas's fallback glyph.
 */
export function plexMonoWidthEm(text: string): number {
  let width = 0;
  for (const raw of text) {
    const char = PLEX_MONO_ADVANCES[raw] === undefined ? FALLBACK_CHAR : raw;
    width += PLEX_MONO_ADVANCES[char] ?? 0;
  }
  return width / PLEX_MONO_UNITS_PER_EM;
}
`;

fs.writeFileSync(OUTPUT, source);
console.log(
  `Wrote ${chars.length} advances and ${pairs.length} kerning pairs, and ${monoLines.length} Mono advances, to ${OUTPUT.pathname}`,
);
