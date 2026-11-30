// The signed-distance-field glyph atlas and the instanced text quads of the Hall_Renderer
// (hall-view design.md, design choices 2 and 15). Impure: draws glyphs with `@mapbox/tiny-sdf`
// on a 2D canvas and creates three.js objects. The packing, the text layout, and the instance
// data are the pure functions of `glyph-layout.ts`.
//
// The atlas is built once at load, for `ATLAS_CHARSET`, and shared by every label. A label is
// one line of text on a face, at a given world height; each glyph with ink is one instance of a
// unit quad, so all labels of one `TextQuads` draw in a single call.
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
  PlaneGeometry,
  RedFormat,
  ShaderMaterial,
  UnsignedByteType,
} from "three";
import {
  ATLAS_CHARSET,
  ATLAS_WIDTH,
  assembleAtlas,
  type GlyphAtlasLayout,
  labelInstances,
  type TextLabel,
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
  /** The distance bytes as a single-channel texture, row 0 at v = 0. */
  texture: DataTexture;
  /** The distance value of the glyph edge, from 0 to 1. */
  edge: number;
  dispose(): void;
}

/** Draws every glyph of the charset with tiny-sdf and uploads the packed atlas. */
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
  const texture = new DataTexture(data, layout.width, layout.height, RedFormat, UnsignedByteType);
  texture.unpackAlignment = 1;
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return { layout, texture, edge: 1 - o.cutoff, dispose: () => texture.dispose() };
}

const TEXT_VERTEX_SHADER = /* glsl */ `
attribute vec4 glyphUv;
varying vec2 vUv;
varying vec3 vColor;
void main() {
  vUv = mix(glyphUv.xy, glyphUv.zw, uv);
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
varying vec2 vUv;
varying vec3 vColor;
void main() {
  float distance = texture2D(atlas, vUv).r;
  float width = max(fwidth(distance), 1e-4);
  float alpha = smoothstep(edge - width, edge + width, distance);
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
      uniforms: { atlas: { value: atlas.texture }, edge: { value: atlas.edge } },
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
