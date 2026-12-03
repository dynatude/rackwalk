// The signed-distance-field glyph atlas and the instanced text quads of the Hall_Renderer
// (hall-view design.md, design choices 2 and 15). Impure: draws glyphs with `@mapbox/tiny-sdf`
// on a 2D canvas and creates three.js objects. The packing, the text layout, and the instance
// data are the pure functions of `glyph-layout.ts`.
//
// Three atlases are built once at load, for `ATLAS_CHARSET`: Medium for the labels and Bold for the
// Short_Rack_Name and the Row sign titles (hall-polish design choice 10), and Mono, in IBM Plex
// Mono Medium, for the names on Equipment faces (design choice 36). Each is one texture with
// mip levels 0 to 3 on the 8-texel cell grid of `glyph-layout.ts`. A label is one line of text on
// a face, at a given world height; each glyph with ink is one instance of a unit quad, so all
// labels of one `TextQuads` draw in a single call, and `WeightedTextQuads` draws each weight with
// its own `TextQuads`.
import TinySDF from "@mapbox/tiny-sdf";
import {
  ClampToEdgeWrapping,
  DataTexture,
  DynamicDrawUsage,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  PlaneGeometry,
  RedFormat,
  ShaderMaterial,
  UnsignedByteType,
} from "three";
import {
  ATLAS_CHARSET,
  ATLAS_MIP_LEVELS,
  ATLAS_WIDTH,
  assembleAtlas,
  atlasMipLevels,
  type GlyphAtlasLayout,
  labelInstances,
  type TextLabel,
  type TextWeight,
} from "./glyph-layout.js";

export interface GlyphAtlasOptions {
  /** The pixel size the glyphs are drawn at. */
  fontSize: number;
  /** The empty pixels tiny-sdf keeps around each glyph's ink. */
  buffer: number;
  /** How many pixels around the edge tiny-sdf encodes as distances. */
  radius: number;
  /** The part of the distance range outside the edge; the edge is at 1 - cutoff. */
  cutoff: number;
  fontFamily: string;
  fontWeight: string;
  charset: string;
}

export const DEFAULT_GLYPH_ATLAS_OPTIONS: GlyphAtlasOptions = {
  fontSize: 32,
  buffer: 3,
  radius: 8,
  cutoff: 0.25,
  fontFamily: "system-ui, sans-serif",
  fontWeight: "500",
  charset: ATLAS_CHARSET,
};

export interface GlyphAtlas {
  layout: GlyphAtlasLayout;
  /**
   * The distance bytes as a single-channel texture, row 0 at v = 0. A built atlas carries its
   * `ATLAS_MIP_LEVELS` levels in `texture.mipmaps` and minifies with `LinearMipmapLinearFilter`.
   */
  texture: DataTexture;
  /** The distance value of the glyph edge, from 0 to 1. */
  edge: number;
  /**
   * The change of the distance value per texel of level 0, `1 / radius`; absent: that of
   * `DEFAULT_GLYPH_ATLAS_OPTIONS`.
   */
  distancePerTexel?: number;
  dispose(): void;
}

/**
 * The atlas of each weight of the Hall_View labels (hall-polish design choice 10), and the Mono
 * atlas of the names on Equipment faces in IBM Plex Mono Medium (design choice 36), which a layer
 * draws with a `TextQuads` mesh of its own, one draw call.
 */
export type GlyphAtlases = Readonly<Record<TextWeight, GlyphAtlas> & { mono: GlyphAtlas }>;

/** The CSS font weight of the Mono atlas: IBM Plex Mono Medium 500. */
export const MONO_ATLAS_FONT_WEIGHT = "500";

/** The CSS font weight that each atlas is drawn in: Medium 500 and Bold 700. */
export const GLYPH_ATLAS_FONT_WEIGHTS: Readonly<Record<TextWeight, string>> = {
  medium: "500",
  bold: "700",
};

/**
 * The single-channel texture of an assembled atlas with its mip levels 0 to 3, each the 2 × 2 box
 * filter of the level above it. The texture holds exactly those levels, so the GPU never samples
 * a coarser level in which neighbouring glyphs would merge.
 */
export function createAtlasTexture(data: Uint8Array, width: number, height: number): DataTexture {
  const levels = atlasMipLevels(data, width, height, ATLAS_MIP_LEVELS);
  const texture = new DataTexture(data, width, height, RedFormat, UnsignedByteType);
  texture.mipmaps = levels;
  texture.unpackAlignment = 1;
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** Draws every glyph of the charset with tiny-sdf and uploads the packed, mipmapped atlas. */
export function buildGlyphAtlas(options: Partial<GlyphAtlasOptions> = {}): GlyphAtlas {
  const o: GlyphAtlasOptions = { ...DEFAULT_GLYPH_ATLAS_OPTIONS, ...options };
  const sdf = new TinySDF({
    fontSize: o.fontSize,
    buffer: o.buffer,
    radius: o.radius,
    cutoff: o.cutoff,
    fontFamily: o.fontFamily,
    fontWeight: o.fontWeight,
  });
  const drawn = Array.from(o.charset, (char) => ({ char, glyph: sdf.draw(char) }));
  const { layout, data } = assembleAtlas(drawn, o.fontSize, o.buffer, ATLAS_WIDTH);
  const texture = createAtlasTexture(data, layout.width, layout.height);
  return {
    layout,
    texture,
    edge: 1 - o.cutoff,
    distancePerTexel: 1 / o.radius,
    dispose: () => texture.dispose(),
  };
}

/**
 * Builds the Medium and the Bold atlas in `fontFamily` and the Mono atlas in `monoFontFamily`
 * (absent: the default family), each one texture.
 */
export function buildGlyphAtlases(
  options: Partial<Omit<GlyphAtlasOptions, "fontWeight">> & { monoFontFamily?: string } = {},
): GlyphAtlases {
  const { monoFontFamily, ...rest } = options;
  return {
    medium: buildGlyphAtlas({ ...rest, fontWeight: GLYPH_ATLAS_FONT_WEIGHTS.medium }),
    bold: buildGlyphAtlas({ ...rest, fontWeight: GLYPH_ATLAS_FONT_WEIGHTS.bold }),
    mono: buildGlyphAtlas({
      ...rest,
      fontFamily: monoFontFamily ?? DEFAULT_GLYPH_ATLAS_OPTIONS.fontFamily,
      fontWeight: MONO_ATLAS_FONT_WEIGHT,
    }),
  };
}

const TEXT_VERTEX_SHADER = /* glsl */ `
attribute vec4 glyphUv;
varying vec2 vUv;
varying vec2 vQuad;
varying vec3 vColor;
void main() {
  vUv = mix(glyphUv.xy, glyphUv.zw, uv);
  vQuad = uv;
#ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
#else
  vColor = vec3(1.0);
#endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const TEXT_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D atlas;
uniform float edge;
uniform vec2 atlasSize;
uniform float distancePerTexel;
varying vec2 vUv;
varying vec2 vQuad;
varying vec3 vColor;
void main() {
  float distance = texture2D(atlas, vUv).r;
  // The change of the distance across one pixel, from the pixel's footprint in atlas texels. The
  // footprint is smooth, while fwidth(distance) falls to 0 where neighbouring pixels sit on both
  // sides of a thin stroke, which turned the edge into a hard step that crawled as the camera moved
  // by a fraction of a pixel (hall-polish Requirement 9, criterion 10).
  vec2 texel = vUv * atlasSize;
  float texelsPerPixel = max(length(dFdx(texel)), length(dFdy(texel)));
  float width = max(texelsPerPixel * distancePerTexel, 1e-4);
  float alpha = smoothstep(edge - width, edge + width, distance);
  // Fade to nothing over the pixel at the edge of the glyph's quad. In a small label the blurred
  // ink of the coarser mip levels reaches the quad's edge, which the multisampling cuts in steps of
  // a quarter pixel, so the edge would flicker as the camera moves (Requirement 9, criterion 10).
  vec2 inside = clamp(min(vQuad, 1.0 - vQuad) / max(fwidth(vQuad), vec2(1e-6)), 0.0, 1.0);
  alpha *= inside.x * inside.y;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;

/** The unit quad [0, 1] × [0, 1] in the local x-y plane, facing +z. */
function unitQuad(): PlaneGeometry {
  return new PlaneGeometry(1, 1).translate(0.5, 0.5, 0);
}

/**
 * A set of labels drawn as instanced glyph quads. Add `object` to the scene and call `setLabels`
 * whenever the labels change; the instance buffers grow as needed.
 */
export class TextQuads {
  /** Holds the current mesh, which a growth replaces. */
  readonly object = new Group();
  readonly #atlas: GlyphAtlas;
  readonly #material: ShaderMaterial;
  #mesh: InstancedMesh;
  #capacity: number;

  /**
   * `options.polygonOffset` pulls the text toward the camera in depth, as the plates and the
   * indicators are pulled (factor and units `-offset`); without it the material has none.
   */
  constructor(atlas: GlyphAtlas, initialCapacity = 256, options: { polygonOffset?: number } = {}) {
    this.#atlas = atlas;
    this.#material = new ShaderMaterial({
      uniforms: {
        atlas: { value: atlas.texture },
        edge: { value: atlas.edge },
        atlasSize: { value: [atlas.layout.width, atlas.layout.height] },
        distancePerTexel: {
          value: atlas.distancePerTexel ?? 1 / DEFAULT_GLYPH_ATLAS_OPTIONS.radius,
        },
      },
      vertexShader: TEXT_VERTEX_SHADER,
      fragmentShader: TEXT_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: FrontSide,
    });
    if (options.polygonOffset !== undefined) {
      this.#material.polygonOffset = true;
      this.#material.polygonOffsetFactor = -options.polygonOffset;
      this.#material.polygonOffsetUnits = -options.polygonOffset;
    }
    this.#capacity = Math.max(1, initialCapacity);
    this.#mesh = this.#createMesh(this.#capacity);
    this.object.add(this.#mesh);
  }

  /** Replaces every label of the set. */
  setLabels(labels: readonly TextLabel[]): void {
    const instances = labelInstances(this.#atlas.layout, labels);
    if (instances.count > this.#capacity) {
      while (this.#capacity < instances.count) this.#capacity *= 2;
      this.object.remove(this.#mesh);
      this.#disposeMesh(this.#mesh);
      this.#mesh = this.#createMesh(this.#capacity);
      this.object.add(this.#mesh);
    }
    const mesh = this.#mesh;
    const uv = mesh.geometry.getAttribute("glyphUv") as InstancedBufferAttribute;
    const color = mesh.instanceColor as InstancedBufferAttribute;
    (mesh.instanceMatrix.array as Float32Array).set(instances.matrices);
    (uv.array as Float32Array).set(instances.uvRects);
    (color.array as Float32Array).set(instances.colors);
    for (const attribute of [mesh.instanceMatrix, uv, color]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, instances.count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    mesh.count = instances.count;
  }

  dispose(): void {
    this.object.remove(this.#mesh);
    this.#disposeMesh(this.#mesh);
    this.#material.dispose();
  }

  #createMesh(capacity: number): InstancedMesh {
    const geometry = unitQuad();
    const uv = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    uv.setUsage(DynamicDrawUsage);
    geometry.setAttribute("glyphUv", uv);
    const mesh = new InstancedMesh(geometry, this.#material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    // Labels spread over the whole Data_Hall, so a bounding sphere would rarely cull anything.
    mesh.frustumCulled = false;
    return mesh;
  }

  #disposeMesh(mesh: InstancedMesh): void {
    mesh.geometry.dispose();
    mesh.dispose();
  }
}

/**
 * Labels of both weights: one `TextQuads` mesh per atlas, so each weight draws in one call. A
 * label goes to the atlas of its `weight`, Medium unless stated.
 */
export class WeightedTextQuads {
  /** Holds the `TextQuads` object of each weight. */
  readonly object = new Group();
  readonly #quads: Readonly<Record<TextWeight, TextQuads>>;

  constructor(
    atlases: GlyphAtlases,
    initialCapacity = 256,
    options: { polygonOffset?: number } = {},
  ) {
    this.#quads = {
      medium: new TextQuads(atlases.medium, initialCapacity, options),
      bold: new TextQuads(atlases.bold, initialCapacity, options),
    };
    this.object.add(this.#quads.medium.object, this.#quads.bold.object);
  }

  /** Replaces every label of the set. */
  setLabels(labels: readonly TextLabel[]): void {
    const medium: TextLabel[] = [];
    const bold: TextLabel[] = [];
    for (const label of labels) (label.weight === "bold" ? bold : medium).push(label);
    this.#quads.medium.setLabels(medium);
    this.#quads.bold.setLabels(bold);
  }

  dispose(): void {
    for (const quads of [this.#quads.medium, this.#quads.bold]) {
      this.object.remove(quads.object);
      quads.dispose();
    }
  }
}
