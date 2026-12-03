// The pure parts of the signed-distance-field glyph atlas and of the text quads (hall-view
// design.md, design choices 2 and 15). Pure: no `three`, no DOM, no `@mapbox/tiny-sdf`. The impure
// side, `glyph-atlas.ts`, draws each glyph with tiny-sdf, hands the bitmaps to `assembleAtlas`,
// uploads the result as a texture, and draws the instances of `labelInstances`.
//
// Units. Glyph metrics are in atlas pixels at the atlas font size. A label is laid out in metres:
// the font size maps to the label's world `height`, so a label of height 0.009 has an em box
// 9 mm tall (design choice 15).
//
// Atlas pixels. The atlas is a single-channel bitmap, row 0 at the top, `width` bytes per row. The
// texture is uploaded without a vertical flip, so texture v = 0 is atlas row 0 and v grows
// downward in the atlas image.
//
// Label frame. A label lies in the plane of a face: `right` and `up` span the text, and `normal`
// points toward the reader. The origin of the label is `center`; `align` places the text's
// advance box start, centre, or end there horizontally, and the middle of the em box (0.3 em
// above the baseline) lies on it vertically.
//
// Each glyph with ink becomes one instance: the unit quad [0, 1] × [0, 1] in the local x-y plane,
// mapped by the instance matrix onto the glyph's rectangle in the world, with the glyph's atlas
// rectangle as (u at x = 0, v at y = 0, u at x = 1, v at y = 1).
import type { TextMeasure } from "../geometry/face-layout.js";
import type { PlaneRect, Vec3 } from "../geometry/vec.js";
import { add3, mat4FromBasis, scale3 } from "../geometry/vec.js";

// ---- The atlas --------------------------------------------------------------------------------

/** The characters of the atlas: printable ASCII and the printable Latin-1 Supplement. */
export const ATLAS_CHARSET: string = (() => {
  let chars = "";
  for (let code = 0x20; code <= 0x7e; code += 1) chars += String.fromCharCode(code);
  for (let code = 0xa1; code <= 0xff; code += 1) {
    if (code !== 0xad) chars += String.fromCharCode(code); // U+00AD, the soft hyphen, has no ink
  }
  return chars;
})();

/** The glyph drawn for a character that the atlas lacks. */
export const FALLBACK_GLYPH = "?";

/** The width of every atlas, in pixels. WebGL 2 needs no power-of-two size. */
export const ATLAS_WIDTH = 1024;

/**
 * The mip levels of each atlas, 0 to 3: a label is left out below 4 pixels of em height, so a
 * glyph drawn at 32 pixels is minified at most 8 times (hall-polish design choice 10).
 */
export const ATLAS_MIP_LEVELS = 4;

/**
 * The grid of the glyph cells, in texels: each cell starts on it and spans a whole number of grid
 * steps, so that one texel of the coarsest level, `2 ** (ATLAS_MIP_LEVELS - 1)` texels across,
 * covers at most one cell (hall-polish design choice 10).
 */
export const ATLAS_CELL_GRID = 2 ** (ATLAS_MIP_LEVELS - 1);

/**
 * Empty texels between neighbouring glyph cells: one texel of the coarsest level, so that
 * neither the box filter of a level nor linear filtering within it reads a neighbour.
 */
export const ATLAS_PADDING = ATLAS_CELL_GRID;

/** The middle of the em box above the baseline, in em (an ascent of 0.8 em and a descent of 0.2 em). */
export const EM_MIDDLE_ABOVE_BASELINE = 0.3;

/** One glyph bitmap as `@mapbox/tiny-sdf` 2.x draws it. */
export interface SdfGlyph {
  /** `width` × `height` distance bytes, row 0 at the top; the ink starts `buffer` pixels in. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** The ink size; 0 for a glyph without ink, such as a space. */
  glyphWidth: number;
  glyphHeight: number;
  /** The ink top above the baseline, in pixels. */
  glyphTop: number;
  /** The ink left edge right of the pen position, in pixels. */
  glyphLeft: number;
  glyphAdvance: number;
}

/** Where one glyph lies in the atlas and how it sits on the baseline, in atlas pixels. */
export interface GlyphMetrics {
  /** The top-left corner of the glyph's bitmap in the atlas, y down. */
  x: number;
  y: number;
  /** The bitmap size, including the distance buffer around the ink. */
  width: number;
  height: number;
  /** The bitmap's left edge right of the pen position. */
  left: number;
  /** The bitmap's top edge above the baseline. */
  top: number;
  /** How far the pen moves after the glyph. */
  advance: number;
  /** Whether the glyph has no ink and so needs no quad. */
  empty: boolean;
}

export interface GlyphAtlasLayout {
  /** The font size that the glyphs were drawn at, in pixels; one em. */
  fontSize: number;
  width: number;
  height: number;
  glyphs: ReadonlyMap<string, GlyphMetrics>;
}

/** The distance bytes and the layout of an atlas. */
export interface AssembledAtlas {
  layout: GlyphAtlasLayout;
  /** `layout.width` × `layout.height` bytes, row 0 at the top. */
  data: Uint8Array;
}

export interface PackedShelves {
  /** The top-left corner of each item, in input order. */
  positions: { x: number; y: number }[];
  width: number;
  /** The height used, at least 1. */
  height: number;
}

/**
 * Packs rectangles into shelves of a bitmap `width` pixels wide, tallest first, with `padding`
 * empty pixels around each. With a `grid` above 1, each rectangle's cell starts on the grid and is
 * rounded up to a multiple of `grid` pixels, the gaps between cells are rounded up to the grid
 * too, and so is the height. Deterministic: equal heights keep their input order. Throws a
 * RangeError when an item does not fit the width, or when `grid` does not divide `width`.
 */
export function packShelves(
  sizes: readonly { width: number; height: number }[],
  width: number,
  padding: number,
  grid = 1,
): PackedShelves {
  if (!Number.isInteger(grid) || grid < 1 || width % grid !== 0) {
    throw new RangeError(`An atlas ${width} px wide has no grid of ${grid} px.`);
  }
  const snap = (v: number) => Math.ceil(v / grid) * grid;
  const order = sizes.map((_, i) => i);
  order.sort((a, b) => (sizes[b]?.height ?? 0) - (sizes[a]?.height ?? 0) || a - b);
  const positions: { x: number; y: number }[] = sizes.map(() => ({ x: 0, y: 0 }));
  const start = snap(padding);
  let shelfY = start;
  let shelfHeight = 0;
  let x = start;
  for (const i of order) {
    const size = sizes[i] as { width: number; height: number };
    const cellWidth = snap(size.width);
    if (start + cellWidth + padding > width) {
      throw new RangeError(`A ${size.width} px wide glyph does not fit an atlas ${width} px wide.`);
    }
    if (x + cellWidth + padding > width) {
      shelfY = snap(shelfY + shelfHeight + padding);
      shelfHeight = 0;
      x = start;
    }
    positions[i] = { x, y: shelfY };
    x = snap(x + cellWidth + padding);
    shelfHeight = Math.max(shelfHeight, snap(size.height));
  }
  return { positions, width, height: Math.max(grid, snap(shelfY + shelfHeight + padding)) };
}

/** One level of an atlas's mip chain: `width` × `height` bytes, row 0 at the top. */
export interface AtlasMipLevel {
  data: Uint8Array;
  width: number;
  height: number;
}

/**
 * Levels 0 to `levels - 1` of a single-channel bitmap: level 0 is `data` itself, and each further
 * level is the 2 × 2 box filter of the level above it, rounded to the nearest byte. Throws a
 * RangeError unless `width` and `height` are multiples of `2 ** (levels - 1)`.
 */
export function atlasMipLevels(
  data: Uint8Array,
  width: number,
  height: number,
  levels: number = ATLAS_MIP_LEVELS,
): AtlasMipLevel[] {
  const step = 2 ** (levels - 1);
  if (!Number.isInteger(levels) || levels < 1 || width % step !== 0 || height % step !== 0) {
    throw new RangeError(`A ${width} × ${height} atlas has no ${levels} whole mip levels.`);
  }
  const chain: AtlasMipLevel[] = [{ data, width, height }];
  for (let n = 1; n < levels; n += 1) {
    const above = chain[n - 1] as AtlasMipLevel;
    const w = above.width / 2;
    const h = above.height / 2;
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) {
      const top = 2 * y * above.width;
      const bottom = top + above.width;
      for (let x = 0; x < w; x += 1) {
        const sum =
          (above.data[top + 2 * x] as number) +
          (above.data[top + 2 * x + 1] as number) +
          (above.data[bottom + 2 * x] as number) +
          (above.data[bottom + 2 * x + 1] as number);
        out[y * w + x] = (sum + 2) >> 2;
      }
    }
    chain.push({ data: out, width: w, height: h });
  }
  return chain;
}

/**
 * Packs the glyphs that tiny-sdf drew into one atlas, each glyph at the top-left corner of its
 * cell on the `ATLAS_CELL_GRID`, so that `atlasMipLevels` can build every level of
 * `ATLAS_MIP_LEVELS` without bleed. `buffer` is the distance buffer that tiny-sdf drew around the
 * ink. A character listed twice keeps its first glyph.
 */
export function assembleAtlas(
  drawn: readonly { char: string; glyph: SdfGlyph }[],
  fontSize: number,
  buffer: number,
  width: number = ATLAS_WIDTH,
): AssembledAtlas {
  const seen = new Set<string>();
  const unique: { char: string; glyph: SdfGlyph }[] = [];
  for (const entry of drawn) {
    if (seen.has(entry.char)) continue;
    seen.add(entry.char);
    unique.push(entry);
  }
  const packed = packShelves(
    unique.map(({ glyph }) => glyph),
    width,
    ATLAS_PADDING,
    ATLAS_CELL_GRID,
  );
  const data = new Uint8Array(width * packed.height);
  const glyphs = new Map<string, GlyphMetrics>();
  unique.forEach(({ char, glyph }, i) => {
    const { x, y } = packed.positions[i] as { x: number; y: number };
    for (let row = 0; row < glyph.height; row += 1) {
      const start = row * glyph.width;
      data.set(glyph.data.subarray(start, start + glyph.width), (y + row) * width + x);
    }
    glyphs.set(char, {
      x,
      y,
      width: glyph.width,
      height: glyph.height,
      left: glyph.glyphLeft - buffer,
      top: glyph.glyphTop + buffer,
      advance: glyph.glyphAdvance,
      empty: glyph.glyphWidth === 0 || glyph.glyphHeight === 0,
    });
  });
  return { layout: { fontSize, width, height: packed.height, glyphs }, data };
}

// ---- Text layout ------------------------------------------------------------------------------

export type TextAlign = "start" | "center" | "end";

/** One glyph quad in label-local metres: x along `right`, y along `up`, from the label origin. */
export interface TextQuad {
  /** The bottom-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The atlas rectangle: u and v at the quad's left-bottom corner, then at its right-top corner. */
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export interface TextLayout {
  quads: TextQuad[];
  /** The advance width of the whole text, in metres. */
  width: number;
}

/** A box in label-local metres from the label origin; `left` and `bottom` are at most 0. */
export interface TextBounds {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/**
 * The scale `k = min(1, …)` about the label origin that brings every quad inside `bounds`. A side
 * that the quads do not reach (no quad beyond the origin toward it) is ignored.
 */
export function fitScale(quads: readonly TextQuad[], bounds: TextBounds): number {
  if (quads.length === 0) return 1;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const q of quads) {
    minX = Math.min(minX, q.x);
    maxX = Math.max(maxX, q.x + q.width);
    minY = Math.min(minY, q.y);
    maxY = Math.max(maxY, q.y + q.height);
  }
  let k = 1;
  if (maxX > 0) k = Math.min(k, bounds.right / maxX);
  if (minX < 0) k = Math.min(k, bounds.left / minX);
  if (maxY > 0) k = Math.min(k, bounds.top / maxY);
  if (minY < 0) k = Math.min(k, bounds.bottom / minY);
  return Math.max(0, k);
}

/**
 * Lays out one line of `text` at an em height of `height` metres. A character that the atlas
 * lacks is drawn as `FALLBACK_GLYPH`, and skipped when the atlas lacks that too. With `bounds`,
 * the quads (and the width) are scaled about the label origin by `fitScale`, so the text lies
 * inside the bounds and keeps its full size where it fits (design.md of bugfix
 * component-labels-and-marker-overlap, label fit). Without `bounds` the layout is unchanged.
 */
export function layoutText(
  atlas: GlyphAtlasLayout,
  text: string,
  height: number,
  align: TextAlign = "center",
  bounds?: TextBounds,
): TextLayout {
  const scale = height / atlas.fontSize;
  const placed: { glyph: GlyphMetrics; pen: number }[] = [];
  let pen = 0;
  for (const char of text) {
    const glyph = atlas.glyphs.get(char) ?? atlas.glyphs.get(FALLBACK_GLYPH);
    if (glyph === undefined) continue;
    placed.push({ glyph, pen });
    pen += glyph.advance;
  }
  const width = pen * scale;
  const startX = align === "start" ? 0 : align === "center" ? -width / 2 : -width;
  const baseline = -EM_MIDDLE_ABOVE_BASELINE * height;
  const quads: TextQuad[] = [];
  for (const { glyph, pen: at } of placed) {
    if (glyph.empty) continue;
    const quadHeight = glyph.height * scale;
    quads.push({
      x: startX + (at + glyph.left) * scale,
      y: baseline + glyph.top * scale - quadHeight,
      width: glyph.width * scale,
      height: quadHeight,
      u0: glyph.x / atlas.width,
      v0: (glyph.y + glyph.height) / atlas.height,
      u1: (glyph.x + glyph.width) / atlas.width,
      v1: glyph.y / atlas.height,
    });
  }
  if (bounds === undefined) return { quads, width };
  const k = fitScale(quads, bounds);
  if (k === 1) return { quads, width };
  return {
    quads: quads.map((q) => ({
      ...q,
      x: q.x * k,
      y: q.y * k,
      width: q.width * k,
      height: q.height * k,
    })),
    width: width * k,
  };
}

// ---- Text measure -----------------------------------------------------------------------------

const measures = new WeakMap<GlyphAtlasLayout, TextMeasure>();

/**
 * A `TextMeasure` that measures with the real atlas (design.md of bugfix
 * component-labels-and-marker-overlap, section 7). `extent` is the horizontal extent of the
 * `layoutText` quads; `boundWidth(n, em)` is `n × maxAdvance × em + 2 × overhang`, where the
 * largest advance and the largest ink overhang beyond either side of a glyph's advance box come
 * from the atlas metrics. Memoized per layout, so one atlas always gives the same measure object.
 */
export function atlasTextMeasure(layout: GlyphAtlasLayout): TextMeasure {
  const known = measures.get(layout);
  if (known !== undefined) return known;
  let maxAdvance = 0;
  let overhang = 0;
  for (const glyph of layout.glyphs.values()) {
    maxAdvance = Math.max(maxAdvance, glyph.advance);
    if (glyph.empty) continue;
    overhang = Math.max(overhang, -glyph.left, glyph.left + glyph.width - glyph.advance);
  }
  const maxAdvanceEm = maxAdvance / layout.fontSize;
  const overhangEm = overhang / layout.fontSize;
  const measure: TextMeasure = {
    extent(text, em, align) {
      const { quads } = layoutText(layout, text, em, align);
      if (quads.length === 0) return { left: 0, right: 0 };
      let left = Number.POSITIVE_INFINITY;
      let right = Number.NEGATIVE_INFINITY;
      for (const q of quads) {
        left = Math.min(left, q.x);
        right = Math.max(right, q.x + q.width);
      }
      return { left, right };
    },
    boundWidth(codePoints, em) {
      return codePoints * maxAdvanceEm * em + 2 * overhangEm * em;
    },
  };
  measures.set(layout, measure);
  return measure;
}

// ---- Instances --------------------------------------------------------------------------------

/** One label on a face of the hall. */
export interface TextLabel {
  text: string;
  frame: Pick<PlaneRect, "center" | "right" | "up" | "normal">;
  /** The em height in metres, such as 0.009 for a Component label (design choice 15). */
  height: number;
  /** An opaque `#rrggbb` sRGB colour, as in `overlays/palette.ts`. */
  color: string;
  align?: TextAlign;
  /** The box the text must fit, from the label origin; `layoutText` shrinks the text to fit it. */
  bounds?: TextBounds;
  /**
   * The weight of the atlas that draws the label: Medium unless stated; Bold for the
   * Short_Rack_Name and the Row sign titles (hall-polish design choice 10).
   */
  weight?: TextWeight;
  /**
   * The atlas family: the Plex Sans atlas of `weight` unless stated; `mono` for the texts in the
   * Text_Windows of the Equipment faces, which the Equipment layer draws with the Mono atlas
   * (hall-polish design choice 36). `labelInstances` lays a label out with the atlas it is given.
   */
  font?: "mono";
  /**
   * The factor, from `MIN_WIDTH_SCALE` to 1 and 1 by default, that `labelInstances` multiplies
   * into the `right` axis of each glyph's offset and width, so a floor name narrows to fit its
   * place. The em height, which the size laws read, is unchanged (hall-polish design choice 29).
   */
  widthScale?: number;
}

/** The narrowest `TextLabel.widthScale` (hall-polish design choice 29). */
export const MIN_WIDTH_SCALE = 0.6;

/** A label's `widthScale`, clamped to [`MIN_WIDTH_SCALE`, 1]; 1 when unset or not finite. */
function labelWidthScale(label: TextLabel): number {
  const s = label.widthScale;
  if (s === undefined || !Number.isFinite(s)) return 1;
  return Math.min(1, Math.max(MIN_WIDTH_SCALE, s));
}

/** The two weights of the Hall_View atlases (hall-polish design choice 10). */
export type TextWeight = "medium" | "bold";

/** The per-instance arrays of a set of labels, one instance per glyph with ink. */
export interface TextInstances {
  count: number;
  /** 16 floats per instance, column-major, as three.js `InstancedMesh.instanceMatrix` holds. */
  matrices: Float32Array;
  /** 4 floats per instance: u0, v0, u1, v1 (see `TextQuad`). */
  uvRects: Float32Array;
  /** 3 floats per instance: the linear RGB colour that three.js `instanceColor` takes. */
  colors: Float32Array;
}

/** The linear value of one 8-bit sRGB channel. */
function srgbChannelToLinear(byte: number): number {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** The linear RGB of an `#rrggbb` sRGB colour. Throws a RangeError on another format. */
export function srgbHexToLinear(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (match === null) throw new RangeError(`"${hex}" is not an #rrggbb colour.`);
  return [1, 2, 3].map((i) => srgbChannelToLinear(Number.parseInt(match[i] as string, 16))) as [
    number,
    number,
    number,
  ];
}

/** The instance arrays that draw `labels` with the glyphs of `atlas`. */
export function labelInstances(
  atlas: GlyphAtlasLayout,
  labels: readonly TextLabel[],
): TextInstances {
  const layouts = labels.map((label) =>
    layoutText(atlas, label.text, label.height, label.align ?? "center", label.bounds),
  );
  const count = layouts.reduce((sum, layout) => sum + layout.quads.length, 0);
  const matrices = new Float32Array(count * 16);
  const uvRects = new Float32Array(count * 4);
  const colors = new Float32Array(count * 3);
  let n = 0;
  labels.forEach((label, i) => {
    const { center, right, up, normal } = label.frame;
    const color = srgbHexToLinear(label.color);
    const sx = labelWidthScale(label);
    for (const quad of (layouts[i] as TextLayout).quads) {
      const origin: Vec3 = add3(center, add3(scale3(right, quad.x * sx), scale3(up, quad.y)));
      matrices.set(
        mat4FromBasis(scale3(right, quad.width * sx), scale3(up, quad.height), normal, origin),
        n * 16,
      );
      uvRects.set([quad.u0, quad.v0, quad.u1, quad.v1], n * 4);
      colors.set(color, n * 3);
      n += 1;
    }
  });
  return { count, matrices, uvRects, colors };
}
