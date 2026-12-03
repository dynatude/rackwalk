import { InstancedMesh, LinearFilter, LinearMipmapLinearFilter, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { glyphAtlasOf, syntheticAtlas } from "../../test/support/glyph-atlas.js";
import { vec3 } from "../geometry/vec.js";
import { GLYPH_ATLAS_FONT_WEIGHTS, WeightedTextQuads } from "./glyph-atlas.js";
import {
  ATLAS_CELL_GRID,
  ATLAS_MIP_LEVELS,
  ATLAS_PADDING,
  ATLAS_WIDTH,
  atlasMipLevels,
  packShelves,
  type TextLabel,
} from "./glyph-layout.js";

const shape = () => ({ advanceEm: 0.6, topEm: 0.7 });

/** Advances from 0.3 to 1.0 em and tops from 0.4 to 0.8 em, so cell sizes vary. */
const variedShape = (i: number) => ({
  advanceEm: 0.3 + (0.7 * ((i * 37) % 71)) / 70,
  topEm: 0.4 + (0.4 * ((i * 13) % 11)) / 10,
});

type Rect = { x: number; y: number; width: number; height: number };

/**
 * The owner of each texel of level `n` among `rects` (level-0 rectangles), -1 where none; throws
 * when one texel of level `n` covers texels of two rectangles.
 */
function ownersAtLevel(rects: readonly Rect[], width: number, height: number, n: number) {
  const scale = 2 ** n;
  const w = width / scale;
  const owners = new Int32Array(w * (height / scale)).fill(-1);
  rects.forEach((r, i) => {
    if (r.width === 0 || r.height === 0) return;
    for (let ty = Math.floor(r.y / scale); ty <= Math.floor((r.y + r.height - 1) / scale); ty++) {
      for (let tx = Math.floor(r.x / scale); tx <= Math.floor((r.x + r.width - 1) / scale); tx++) {
        const owner = owners[ty * w + tx] as number;
        if (owner !== -1 && owner !== i) {
          throw new Error(`level ${n} texel (${tx}, ${ty}) covers cells ${owner} and ${i}`);
        }
        owners[ty * w + tx] = i;
      }
    }
  });
  return owners;
}

describe("the atlas packer and the mip levels (Requirement 9.9)", () => {
  it("packShelves on the 8-texel grid leaves no texel of levels 1 to 3 over two cells", () => {
    const sizes = Array.from({ length: 300 }, (_, i) => ({
      width: 1 + ((i * 29) % 61),
      height: 1 + ((i * 17) % 43),
    }));
    const packed = packShelves(sizes, ATLAS_WIDTH, ATLAS_PADDING, ATLAS_CELL_GRID);
    const rects = sizes.map((s, i) => ({
      ...s,
      ...(packed.positions[i] as { x: number; y: number }),
    }));
    for (let n = 1; n < ATLAS_MIP_LEVELS; n++) {
      expect(() => ownersAtLevel(rects, packed.width, packed.height, n)).not.toThrow();
    }
  });

  it("no inked texel of levels 1 to 3 of an assembled atlas covers two glyph cells", () => {
    const { layout, data } = syntheticAtlas(variedShape, 255);
    const rects = [...layout.glyphs.values()];
    const levels = atlasMipLevels(data, layout.width, layout.height);
    expect(levels).toHaveLength(ATLAS_MIP_LEVELS);
    for (let n = 1; n < ATLAS_MIP_LEVELS; n++) {
      const owners = ownersAtLevel(rects, layout.width, layout.height, n);
      const level = levels[n] as { data: Uint8Array };
      const stray = level.data.filter((v, t) => v > 0 && owners[t] === -1).length;
      expect(stray).toBe(0);
    }
  });

  it("makes each level the 2 × 2 box filter of the level above, and uploads that chain", () => {
    const assembled = syntheticAtlas(variedShape, 255);
    const { width, height } = assembled.layout;
    let seed = 12345;
    const data = assembled.data.map(() => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return seed >>> 24;
    });
    const levels = atlasMipLevels(data, width, height);
    expect(levels[0]?.data).toBe(data);
    for (let n = 1; n < ATLAS_MIP_LEVELS; n++) {
      const above = levels[n - 1] as { data: Uint8Array; width: number };
      const level = levels[n] as { data: Uint8Array; width: number; height: number };
      expect(level.width).toBe(above.width / 2);
      const at = (ax: number, ay: number) => above.data[ay * above.width + ax] as number;
      let wrong = 0;
      for (let y = 0; y < level.height; y++) {
        for (let x = 0; x < level.width; x++) {
          const sum =
            at(2 * x, 2 * y) +
            at(2 * x + 1, 2 * y) +
            at(2 * x, 2 * y + 1) +
            at(2 * x + 1, 2 * y + 1);
          if (level.data[y * level.width + x] !== Math.round(sum / 4)) wrong++;
        }
      }
      expect(wrong).toBe(0);
    }
    const { texture } = glyphAtlasOf(assembled);
    const uploaded = texture.mipmaps as { data: Uint8Array }[];
    atlasMipLevels(assembled.data, width, height).forEach((level, n) => {
      expect(uploaded[n]?.data).toEqual(level.data);
    });
    texture.dispose();
  });
});

describe("createAtlasTexture", () => {
  it("uploads exactly levels 0 to 3, halving each, with trilinear minification", () => {
    const assembled = syntheticAtlas(shape, 255);
    const { texture } = glyphAtlasOf(assembled);
    expect(ATLAS_MIP_LEVELS).toBe(4);
    expect(ATLAS_CELL_GRID).toBe(8);
    expect(ATLAS_PADDING).toBe(8);
    expect(texture.mipmaps).toHaveLength(4);
    const [level0] = texture.mipmaps as { data: Uint8Array; width: number; height: number }[];
    expect(level0?.data).toBe(assembled.data);
    (texture.mipmaps as { width: number; height: number }[]).forEach((level, n) => {
      expect(level.width).toBe(assembled.layout.width / 2 ** n);
      expect(level.height).toBe(assembled.layout.height / 2 ** n);
    });
    expect(texture.generateMipmaps).toBe(false);
    expect(texture.minFilter).toBe(LinearMipmapLinearFilter);
    expect(texture.magFilter).toBe(LinearFilter);
  });
});

describe("assembleAtlas on the cell grid", () => {
  it("starts every glyph cell on the 8-texel grid", () => {
    const { layout } = syntheticAtlas(shape);
    expect(layout.width % ATLAS_CELL_GRID).toBe(0);
    expect(layout.height % ATLAS_CELL_GRID).toBe(0);
    for (const glyph of layout.glyphs.values()) {
      expect(glyph.x % ATLAS_CELL_GRID).toBe(0);
      expect(glyph.y % ATLAS_CELL_GRID).toBe(0);
    }
  });
});

describe("WeightedTextQuads", () => {
  it("draws each weight with its own atlas and mesh, Medium unless stated", () => {
    const medium = glyphAtlasOf(syntheticAtlas(shape));
    const bold = glyphAtlasOf(syntheticAtlas(shape));
    const text = new WeightedTextQuads({ medium, bold, mono: medium });
    const label = (t: string, weight?: TextLabel["weight"]): TextLabel => ({
      text: t,
      frame: {
        center: vec3(0, 0, 0),
        right: vec3(1, 0, 0),
        up: vec3(0, 1, 0),
        normal: vec3(0, 0, 1),
      },
      height: 0.05,
      color: "#ffffff",
      ...(weight === undefined ? {} : { weight }),
    });
    text.setLabels([label("ab"), label("cde", "bold"), label("f", "medium")]);
    const meshes: InstancedMesh[] = [];
    text.object.traverse((o) => {
      if (o instanceof InstancedMesh) meshes.push(o);
    });
    expect(meshes).toHaveLength(2);
    const byAtlas = (atlas: typeof medium) =>
      meshes.find(
        (m) =>
          m.material instanceof ShaderMaterial &&
          m.material.uniforms.atlas?.value === atlas.texture,
      );
    expect(byAtlas(medium)?.count).toBe(3);
    expect(byAtlas(bold)?.count).toBe(3);
    expect(GLYPH_ATLAS_FONT_WEIGHTS).toEqual({ medium: "500", bold: "700" });
    text.dispose();
  });
});
