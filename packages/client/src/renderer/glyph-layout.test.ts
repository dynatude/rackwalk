import { describe, expect, it } from "vitest";
import { type Mat4, transformPoint, vec3 } from "../geometry/vec.js";
import {
  ATLAS_CHARSET,
  ATLAS_PADDING,
  assembleAtlas,
  atlasTextMeasure,
  EM_MIDDLE_ABOVE_BASELINE,
  FALLBACK_GLYPH,
  fitScale,
  labelInstances,
  layoutText,
  packShelves,
  type SdfGlyph,
  srgbHexToLinear,
} from "./glyph-layout.js";

const FONT_SIZE = 20;
const BUFFER = 2;

/** A tiny-sdf-shaped glyph whose bytes all hold `fill`, with an ink box of `ink` pixels. */
function glyph(ink: number, advance: number, fill: number): SdfGlyph {
  const size = ink + 2 * BUFFER;
  return {
    data: new Uint8ClampedArray(size * size).fill(fill),
    width: size,
    height: size,
    glyphWidth: ink,
    glyphHeight: ink,
    glyphTop: ink,
    glyphLeft: 1,
    glyphAdvance: advance,
  };
}

function testAtlas() {
  return assembleAtlas(
    [
      { char: "A", glyph: glyph(10, 12, 200) },
      { char: "B", glyph: glyph(6, 8, 100) },
      { char: " ", glyph: glyph(0, 5, 0) },
      { char: FALLBACK_GLYPH, glyph: glyph(8, 9, 50) },
      { char: "A", glyph: glyph(4, 4, 1) },
    ],
    FONT_SIZE,
    BUFFER,
    64,
  );
}

describe("ATLAS_CHARSET", () => {
  it("holds printable ASCII, Latin-1, and the fallback glyph, each once", () => {
    const chars = Array.from(ATLAS_CHARSET);
    expect(new Set(chars).size).toBe(chars.length);
    for (const c of [" ", "~", "0", "Z", ":", "é", "ß", FALLBACK_GLYPH]) expect(chars).toContain(c);
  });
});

describe("packShelves", () => {
  it("places every rectangle inside the width without overlaps", () => {
    const sizes = [
      { width: 10, height: 4 },
      { width: 20, height: 8 },
      { width: 15, height: 8 },
      { width: 30, height: 2 },
    ];
    const packed = packShelves(sizes, 40, 1);
    const boxes = packed.positions.map((p, i) => ({ ...p, ...(sizes[i] as (typeof sizes)[0]) }));
    for (const [i, a] of boxes.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(1);
      expect(a.x + a.width).toBeLessThanOrEqual(39);
      expect(a.y + a.height).toBeLessThanOrEqual(packed.height - 1);
      for (const b of boxes.slice(i + 1)) {
        const apart =
          a.x + a.width + 1 <= b.x ||
          b.x + b.width + 1 <= a.x ||
          a.y + a.height + 1 <= b.y ||
          b.y + b.height + 1 <= a.y;
        expect(apart).toBe(true);
      }
    }
  });

  it("rejects a rectangle wider than the atlas", () => {
    expect(() => packShelves([{ width: 40, height: 1 }], 40, 1)).toThrow(RangeError);
  });
});

describe("assembleAtlas", () => {
  it("copies each glyph's bytes to its place and records its metrics", () => {
    const { layout, data } = testAtlas();
    expect(layout.width).toBe(64);
    expect(data.length).toBe(64 * layout.height);
    const a = layout.glyphs.get("A");
    expect(a).toMatchObject({ width: 14, height: 14, left: 1 - BUFFER, top: 10 + BUFFER });
    expect(a?.advance).toBe(12);
    expect(a?.empty).toBe(false);
    if (a === undefined) return;
    expect(data[a.y * 64 + a.x]).toBe(200);
    expect(data[(a.y + a.height - 1) * 64 + a.x + a.width - 1]).toBe(200);
    expect(data[a.y * 64 + a.x + a.width]).toBe(0); // the padding stays empty
    expect(layout.glyphs.get(" ")?.empty).toBe(true);
    expect(ATLAS_PADDING).toBeGreaterThan(0);
  });
});

describe("layoutText", () => {
  it("scales the font size to the world height and centres the text", () => {
    const { layout } = testAtlas();
    const height = 0.009;
    const s = height / FONT_SIZE;
    const text = layoutText(layout, "AB", height);
    expect(text.width).toBeCloseTo((12 + 8) * s, 12);
    expect(text.quads).toHaveLength(2);
    const [qa, qb] = text.quads;
    expect(qa?.x).toBeCloseTo(-text.width / 2 + (1 - BUFFER) * s, 12);
    expect(qb?.x).toBeCloseTo(-text.width / 2 + (12 + 1 - BUFFER) * s, 12);
    // The baseline lies 0.3 em below the origin; the quad's top is `top` pixels above it.
    expect((qa?.y ?? 0) + (qa?.height ?? 0)).toBeCloseTo(
      -EM_MIDDLE_ABOVE_BASELINE * height + (10 + BUFFER) * s,
      12,
    );
  });

  it("aligns at the start or end and skips glyphs without ink", () => {
    const { layout } = testAtlas();
    const start = layoutText(layout, "A A", 1, "start");
    expect(start.quads).toHaveLength(2);
    expect(start.width).toBeCloseTo((12 + 5 + 12) / FONT_SIZE, 12);
    const end = layoutText(layout, "A", 1, "end");
    expect(end.quads[0]?.x).toBeCloseTo(-12 / FONT_SIZE + (1 - BUFFER) / FONT_SIZE, 12);
  });

  it("draws an unknown character as the fallback glyph", () => {
    const { layout } = testAtlas();
    const text = layoutText(layout, "Ж", 1);
    const fallback = layout.glyphs.get(FALLBACK_GLYPH);
    expect(text.width).toBeCloseTo((fallback?.advance ?? 0) / FONT_SIZE, 12);
    expect(text.quads[0]?.u0).toBeCloseTo((fallback?.x ?? 0) / layout.width, 12);
  });

  it("maps the quad's bottom to the glyph's bottom row and its top to the top row", () => {
    const { layout } = testAtlas();
    const b = layout.glyphs.get("B");
    const [quad] = layoutText(layout, "B", 1).quads;
    if (b === undefined || quad === undefined) throw new Error("missing glyph");
    expect(quad.v0).toBeCloseTo((b.y + b.height) / layout.height, 12);
    expect(quad.v1).toBeCloseTo(b.y / layout.height, 12);
    expect(quad.u1 - quad.u0).toBeCloseTo(b.width / layout.width, 12);
  });
});

describe("labelInstances", () => {
  it("places one instance per inked glyph on the label's face, in its colour", () => {
    const { layout } = testAtlas();
    const frame = {
      center: vec3(2, 1, 3),
      right: vec3(-1, 0, 0),
      up: vec3(0, 1, 0),
      normal: vec3(0, 0, -1),
    };
    const instances = labelInstances(layout, [
      { text: "AB", frame, height: 0.02, color: "#ffffff" },
      { text: " ", frame, height: 0.02, color: "#000000" },
    ]);
    expect(instances.count).toBe(2);
    expect(instances.matrices).toHaveLength(32);
    expect(Array.from(instances.colors.subarray(0, 3))).toEqual([1, 1, 1]);
    const quad = layoutText(layout, "AB", 0.02).quads[0];
    if (quad === undefined) throw new Error("missing quad");
    const m = Array.from(instances.matrices.subarray(0, 16)) as unknown as Mat4;
    const corner = transformPoint(m, vec3(0, 0, 0));
    expect(corner.x).toBeCloseTo(2 - quad.x, 6);
    expect(corner.y).toBeCloseTo(1 + quad.y, 6);
    expect(corner.z).toBeCloseTo(3, 6);
    const opposite = transformPoint(m, vec3(1, 1, 0));
    expect(opposite.x).toBeCloseTo(2 - quad.x - quad.width, 6);
    expect(opposite.y).toBeCloseTo(1 + quad.y + quad.height, 6);
    expect(Array.from(instances.uvRects.subarray(0, 4))).toEqual(
      Array.from(new Float32Array([quad.u0, quad.v0, quad.u1, quad.v1])),
    );
  });
});

describe("srgbHexToLinear", () => {
  it("converts sRGB bytes to linear values", () => {
    expect(srgbHexToLinear("#000000")).toEqual([0, 0, 0]);
    expect(srgbHexToLinear("#FFFFFF")).toEqual([1, 1, 1]);
    expect(srgbHexToLinear("#808080")[0]).toBeCloseTo(0.2158605, 6);
    expect(() => srgbHexToLinear("red")).toThrow(RangeError);
  });
});

describe("layoutText with bounds", () => {
  const wide = { left: -10, right: 10, bottom: -10, top: 10 };

  it("returns the same quads without bounds and when the text fits", () => {
    const { layout } = testAtlas();
    const plain = layoutText(layout, "AB A", 0.009);
    expect(layoutText(layout, "AB A", 0.009, "center", undefined)).toEqual(plain);
    expect(layoutText(layout, "AB A", 0.009, "center", wide)).toEqual(plain);
  });

  it("shrinks the text about the origin until it touches the tightest side", () => {
    const { layout } = testAtlas();
    const plain = layoutText(layout, "AB A", 1);
    const maxX = Math.max(...plain.quads.map((q) => q.x + q.width));
    const bounds = { left: -10, right: maxX / 2, bottom: -10, top: 10 };
    const fitted = layoutText(layout, "AB A", 1, "center", bounds);
    expect(fitScale(plain.quads, bounds)).toBeCloseTo(0.5, 12);
    expect(fitted.width).toBeCloseTo(plain.width / 2, 12);
    fitted.quads.forEach((q, i) => {
      const p = plain.quads[i];
      expect(q.x).toBeCloseTo((p?.x ?? Number.NaN) / 2, 12);
      expect(q.height).toBeCloseTo((p?.height ?? Number.NaN) / 2, 12);
      expect(q.u0).toBe(p?.u0);
    });
    expect(Math.max(...fitted.quads.map((q) => q.x + q.width))).toBeCloseTo(bounds.right, 12);
  });
});

describe("atlasTextMeasure", () => {
  it("measures the layoutText quads and is memoized per layout", () => {
    const { layout } = testAtlas();
    const measure = atlasTextMeasure(layout);
    expect(atlasTextMeasure(layout)).toBe(measure);
    for (const align of ["start", "center", "end"] as const) {
      const { quads } = layoutText(layout, "AB A", 0.01, align);
      const extent = measure.extent("AB A", 0.01, align);
      expect(extent.left).toBeCloseTo(Math.min(...quads.map((q) => q.x)), 12);
      expect(extent.right).toBeCloseTo(Math.max(...quads.map((q) => q.x + q.width)), 12);
    }
    expect(measure.extent("   ", 0.01, "center")).toEqual({ left: 0, right: 0 });
  });

  it("bounds the width of every text of n code points", () => {
    const { layout } = testAtlas();
    const measure = atlasTextMeasure(layout);
    for (const text of ["A", "AAAA", "B?B", "A B", "zz"]) {
      const extent = measure.extent(text, 0.02, "center");
      const n = Array.from(text).length;
      expect(extent.right - extent.left).toBeLessThanOrEqual(measure.boundWidth(n, 0.02) + 1e-12);
      expect(-extent.left).toBeLessThanOrEqual(measure.boundWidth(n, 0.02) / 2 + 1e-12);
      expect(extent.right).toBeLessThanOrEqual(measure.boundWidth(n, 0.02) / 2 + 1e-12);
    }
  });
});
