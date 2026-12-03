// The Face_Design painter (hall-polish design.md, "The Face_Design is painted once and shared
// (design choice 36)" and "The Rack_Core and the Relief_Highlight (design choice 41)";
// Requirement 29, criteria 1 to 3 and 14; Requirement 38, criterion 5). Impure: it paints with a
// 2D canvas and builds a three.js texture.
//
// Each Face_Design, the front of one Equipment appearance or of one of its shape variants, is
// painted once into two layers of one shared, mipmapped `THREE.DataArrayTexture`: a colour layer and
// a normal-map layer. Every unit of the design draws those layers (the plate instance's `faceLayer`,
// task 60.2), so the texture count and the layer count depend on the registered appearances and
// variants only, never on the number of Equipment items (Requirement 29, criterion 14).
//
// What a layer holds is what every unit of its design shares, laid out by `faceDesignLayout`
// (`render-model/face-design.ts`) so that the painted texture and the instanced marks agree: the
// rack ears with their screws, the zone backgrounds with the vertical gradient of `faceGradient`,
// the Pattern_Zone with its features (bezel, bays, vents, ports, handles, lights, or the flat
// Resource_Category pattern) and their painted relief, and the Kind_Tag plate with its border. The
// name, the Kind_Tag letters, the Status_LED with its icon, the Power_Button, the Quantity_Gauges,
// the Type_Accent, and a variant's caption stay instanced marks and text (task 60.2).
//
// The layer encoding, which the face shader of task 60.2 decodes:
// - Colour layer: RGB is the painted colour in sRGB bytes (the texture has no colour space, so the
//   shader decodes it, and one array texture can also hold the normal layers); A is the tint
//   weight, 255 where the plate instance's colour (alternation, Color_By_Mode) replaces the
//   painted `HALL_COLOURS.unitFace` by the painted colour's ratio to it (the Name_Zone), and 0
//   where the painted colour stands (margins, rack ears, Pattern_Zone, Control_Zone), so that each
//   Pattern_Zone keeps the tone that carries its kind (Requirement 32, criterion 4).
// - Normal layer: RGB is the face-space unit normal (x right, y up, z out of the face) as
//   `(n + 1) / 2` in bytes; A is the edge strength of the Relief_Highlight, 0 on flat face.
// Row 0 of every layer is the bottom of the face (v = 0), as in the glyph atlases.
//
// Tones: the Pattern_Zone of each appearance averages, with its Kind_Tag, to the relative
// luminance of the appearance's `patternTone` (decisions item 98). The painter paints the Kind_Tag
// plate in that tone and finds the background, in the tone's hue, whose painted Pattern_Zone has
// that average: it paints the design with two trial backgrounds, solves the linear relation
// between background and average, and corrects it once more (`PATTERN_TONE_STEPS`). The ten
// Sealed_Unit patterns therefore share their tone though their coverage differs.
//
// Relief: a height map is painted beside the colours. Rack ears and their screws, the Kind_Tag
// plate, and the `fineDetail` features lighter than the tone stand out; the Control_Zone, the edge
// of the Pattern_Zone, and the `fineDetail` features darker than the tone are recessed. Every
// other feature, such as the flat Sealed_Unit print, is flat (Requirement 33, criterion 2). The
// normals are the height map's gradient; the colour layer takes a painted relief from them, lit
// from above, and the normal layer carries them for the Relief_Highlight (task 60.3).
//
// Mip levels: each channel of the whole layer stack is box-filtered with `atlasMipLevels` of the
// glyph atlases. The layers are stacked along v and each is `FACE_PAINT_HEIGHT` texels tall, a
// multiple of `2 ** (FACE_PAINT_MIP_LEVELS - 1)`, so no level mixes two layers. three.js uploads
// only level 0 of a `DataArrayTexture`, so `uploadFacePaintLevels` uploads levels 1 and on.
//
// Failure: a design whose painting throws, or that gets no 2D context, keeps its layers, filled
// with the plain unit face, and is recorded once in the client log; its Status_LED, Kind_Tag
// letters, and Power_Button still draw as instanced marks (design.md, Error Handling). Layers 0
// and 1 always hold the plain unit face, for the units that resolve to the plain appearance.
import {
  Box3,
  ClampToEdgeWrapping,
  DataArrayTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RGBAFormat,
  UnsignedByteType,
  Vector3,
  type WebGLRenderer,
} from "three";
import { relativeLuminance } from "../a11y/contrast.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import type {
  AppearanceRegistry,
  ClientExtensionPart,
  EquipmentAppearance,
  FaceMarker,
  MarkerPattern,
  ShapeFeature,
} from "../render-model/appearances.js";
import {
  FACE_WIDTH,
  FACE_ZONE_WIDTHS,
  type FaceDesignKey,
  type FaceDesignLayout,
  type FaceDesignRect,
  faceDesignKey,
  faceDesignLayout,
  faceGradient,
  withRelativeLuminance,
} from "../render-model/face-design.js";
import type { TransportLogger } from "../transport/backend-client.js";
import { FEATURE_CELL_GAP, FEATURE_OUTLINE_WIDTH, FEATURE_SLOT_DUTY } from "./face-shapes.js";
import { atlasMipLevels } from "./glyph-layout.js";

// ---- Constants ----------------------------------------------------------------------------------

/** The width of every layer, in texels: 2.13 texels per millimetre of the 0.480 m face. */
export const FACE_PAINT_WIDTH = 1024;
/** The height of every layer, in texels: 2.29 texels per millimetre of the reference face. */
export const FACE_PAINT_HEIGHT = 128;
/** The mip levels of the texture: 1024 × 128 down to 8 × 1 texels per layer. */
export const FACE_PAINT_MIP_LEVELS = 8;
/**
 * The face height at which every Face_Design is painted, in metres: one Rack_Slot of a VM_Rack of
 * 30 (Requirement 30). The features are shares of the face height, so a layer stretched over a
 * taller or shorter face keeps them in place; the Kind_Tag plate is painted at its widest, which
 * the Switch and Sealed_Unit parts leave free at every face height.
 */
export const FACE_PAINT_REFERENCE_HEIGHT = 0.056;

/** The layers of the plain unit face, which a design that fails to paint also takes. */
export const PLAIN_FACE_LAYERS: FaceLayers = { colour: 0, normal: 1 };

/** The tone of the rack ears: relative luminance 0.032. */
export const FACE_EAR_TONE = "#2e3238";
/** The colour of the rack-ear screws. */
export const FACE_SCREW_COLOUR = "#8a939e";
/** The slot across each screw head. */
export const FACE_SCREW_SLOT_COLOUR = "#1b1e22";
/**
 * The tone of the Control_Zone: relative luminance 0.012, below the Name_Zone (`unitFace`, 0.093)
 * and below the darkest Pattern_Zone average (0.025), as Requirement 29, criterion 7 asks.
 */
export const FACE_CONTROL_TONE = "#1a1d21";
/** The line of a Kind_Tag plate's border (Requirement 33, criterion 5; Requirement 34). */
export const KIND_TAG_BORDER_COLOUR = "#aab2bc";
/** The width of a Kind_Tag border line, in metres. */
export const KIND_TAG_BORDER_WIDTH = 0.0006;
/** The insets of the single, dashed, and double Kind_Tag borders from the plate edge, in metres. */
export const KIND_TAG_BORDER_INSETS = { outer: 0.0003, inner: 0.0014 } as const;
/** The dash and gap of a dashed outline, in metres (Requirement 34, criteria 2 and 3). */
export const FACE_DASH = { dash: 0.0015, gap: 0.001 } as const;

/** The trial backgrounds, as relative luminance, and the correcting steps of the tone solve. */
const PATTERN_TONE_TRIALS = [0.02, 0.2] as const;
const PATTERN_TONE_STEPS = 1;
/** The lowest background luminance, so that `faceGradient` keeps a hue. */
const PATTERN_BACKGROUND_MIN = 0.002;

/** Height-map levels, on 0 to 255 around the face plane at 128. */
const HEIGHT = {
  plane: 128,
  ear: 150,
  screw: 210,
  plate: 165,
  raised: 185,
  recessed: 70,
  control: 112,
  patternEdge: 100,
} as const;
/** The slope that one height step of 1/255 per texel gives the normal. */
const RELIEF_STRENGTH = 6;
/** How much the painted relief lightens an upward-facing slope and darkens a downward one. */
const RELIEF_SHADE = 0.35;

// ---- The Face_Designs ---------------------------------------------------------------------------

/** One Face_Design: one appearance, or one shape variant of it. */
export interface FaceDesign {
  readonly key: FaceDesignKey;
  readonly appearanceId: string;
  /** The shape variant's name, or undefined for the appearance's own design. */
  readonly variant: string | undefined;
  /** The features on the front face. */
  readonly features: readonly ShapeFeature[];
  /** The Kind_Tag of the front face, or undefined for none. */
  readonly marker: FaceMarker | undefined;
  /** The Pattern_Zone average tone (`EquipmentAppearance.patternTone`). */
  readonly patternTone: string;
}

const onFront = (faces: readonly string[]): boolean => faces.includes("front");

/** The Face_Designs of one appearance: its own, then one per shape variant, in its order. */
export function faceDesignsOfAppearance(appearance: EquipmentAppearance): FaceDesign[] {
  const tone = appearance.patternTone ?? HALL_COLOURS.unitFace;
  const frontMarker = (m: FaceMarker | undefined) =>
    m !== undefined && onFront(m.faces) ? m : undefined;
  const designs: FaceDesign[] = [
    {
      key: faceDesignKey(appearance.id),
      appearanceId: appearance.id,
      variant: undefined,
      features: (appearance.features ?? []).filter((f) => onFront(f.faces)),
      marker: frontMarker(appearance.marker),
      patternTone: tone,
    },
  ];
  for (const variant of appearance.shapeVariants ?? []) {
    const marker =
      appearance.markerVariants?.find((m) => m.name === variant.name)?.marker ?? appearance.marker;
    designs.push({
      key: faceDesignKey(appearance.id, variant.name),
      appearanceId: appearance.id,
      variant: variant.name,
      features: variant.features.filter((f) => onFront(f.faces)),
      marker: frontMarker(marker),
      patternTone: tone,
    });
  }
  return designs;
}

/**
 * The Face_Designs of the Equipment appearances of `parts`, in part and appearance order. With a
 * `registry`, only the appearances that it holds are taken, so an appearance left out as a
 * duplicate paints no layer. A key that repeats keeps its first design.
 */
export function faceDesignsOf(
  parts: readonly ClientExtensionPart[],
  registry?: AppearanceRegistry,
): FaceDesign[] {
  const seen = new Set<FaceDesignKey>();
  const out: FaceDesign[] = [];
  for (const part of parts) {
    for (const appearance of part.appearances.equipment ?? []) {
      if (registry !== undefined && registry.equipment(appearance.id) !== appearance) continue;
      for (const design of faceDesignsOfAppearance(appearance)) {
        if (seen.has(design.key)) continue;
        seen.add(design.key);
        out.push(design);
      }
    }
  }
  return out;
}

// ---- The painted texture ------------------------------------------------------------------------

/** The two layers of one Face_Design. */
export interface FaceLayers {
  readonly colour: number;
  readonly normal: number;
}

/** One mip level of the whole layer stack, RGBA, layers contiguous, each `height` rows. */
export interface FacePaintLevel {
  readonly data: Uint8Array;
  readonly width: number;
  /** The height of one layer at this level. */
  readonly height: number;
}

/** The painted Face_Designs. */
export interface FacePaint {
  readonly texture: DataArrayTexture;
  /** The layers of each painted Face_Design, in the order of the designs. */
  readonly layers: ReadonlyMap<FaceDesignKey, FaceLayers>;
  /** The layers of `key`, or `PLAIN_FACE_LAYERS` for a key that was not painted. */
  layersOf(key: FaceDesignKey): FaceLayers;
  /** The number of layers: two for the plain unit face and two per design. */
  readonly layerCount: number;
  /** Levels 0 to `FACE_PAINT_MIP_LEVELS - 1`; level 0 is the texture's own data. */
  readonly levels: readonly FacePaintLevel[];
  /** The Pattern_Zone background that the tone solve found for each painted design. */
  readonly backgrounds: ReadonlyMap<FaceDesignKey, string>;
  /** The designs that failed to paint and draw the plain unit face. */
  readonly failed: readonly FaceDesignKey[];
  /**
   * Four floats per layer, by layer index: the linear RGB average of the layer's Pattern_Zone, and
   * 1 where the Reduced_Detail_Mode draws that Pattern_Zone as this average because its design
   * has fine detail (the server and Switch details; Requirement 3, criterion 11; Requirement 32,
   * criterion 6), else 0. The normal layers and the plain unit face hold 0 in all four.
   */
  readonly reducedTones: Float32Array;
}

/** The share of the face width, from its left edge, at which the Pattern_Zone begins and ends. */
export const PATTERN_ZONE_U: readonly [number, number] = (() => {
  const x0 = FACE_ZONE_WIDTHS.leftMargin + FACE_ZONE_WIDTHS.leftEar + FACE_ZONE_WIDTHS.nameZone;
  return [x0 / FACE_WIDTH, (x0 + FACE_ZONE_WIDTHS.patternZone) / FACE_WIDTH] as const;
})();

/** The linear RGB average of the Pattern_Zone of the layer at `offset` of level-0 `data`. */
function patternAverage(data: Uint8Array, offset: number): [number, number, number] {
  const x0 = Math.round(PATTERN_ZONE_U[0] * FACE_PAINT_WIDTH);
  const x1 = Math.round(PATTERN_ZONE_U[1] * FACE_PAINT_WIDTH);
  const sum = [0, 0, 0];
  for (let y = 0; y < FACE_PAINT_HEIGHT; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = offset + 4 * (y * FACE_PAINT_WIDTH + x);
      for (let c = 0; c < 3; c += 1) {
        sum[c] = (sum[c] as number) + (LINEAR[data[i + c] as number] as number);
      }
    }
  }
  const n = (x1 - x0) * FACE_PAINT_HEIGHT;
  return [(sum[0] as number) / n, (sum[1] as number) / n, (sum[2] as number) / n];
}

/** The 2D context that the painter draws with. */
export type FacePaintContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** What `buildFacePaint` needs from the page. */
export interface FacePaintEnv {
  readonly logger: TransportLogger;
  /** A 2D context of a `width` × `height` canvas, or null; an `OffscreenCanvas` when absent. */
  readonly createContext?: (width: number, height: number) => FacePaintContext | null;
}

function defaultContext(width: number, height: number): FacePaintContext | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext("2d", { willReadFrequently: true });
  }
  return null;
}

/**
 * Paints `designs` into one `DataArrayTexture` of `2 + 2 × designs.length` layers with
 * `FACE_PAINT_MIP_LEVELS` box-filtered mip levels. Never throws for a design: one that fails to
 * paint takes the plain unit face, with one client-log entry.
 */
export function buildFacePaint(designs: readonly FaceDesign[], env: FacePaintEnv): FacePaint {
  const W = FACE_PAINT_WIDTH;
  const H = FACE_PAINT_HEIGHT;
  const layerBytes = W * H * 4;
  const layerCount = 2 + 2 * designs.length;
  const data = new Uint8Array(layerBytes * layerCount);
  const plain = plainFaceLayers();
  data.set(plain.colour, PLAIN_FACE_LAYERS.colour * layerBytes);
  data.set(plain.normal, PLAIN_FACE_LAYERS.normal * layerBytes);

  const create = env.createContext ?? defaultContext;
  let canvases: { colour: FacePaintContext; height: FacePaintContext } | null | undefined;
  const layers = new Map<FaceDesignKey, FaceLayers>();
  const backgrounds = new Map<FaceDesignKey, string>();
  const failed: FaceDesignKey[] = [];

  designs.forEach((design, i) => {
    const target: FaceLayers = { colour: 2 + 2 * i, normal: 3 + 2 * i };
    layers.set(design.key, target);
    try {
      if (canvases === undefined) {
        const colour = create(W, H);
        const height = create(W, H);
        canvases = colour === null || height === null ? null : { colour, height };
      }
      if (canvases === null) throw new Error("No 2D canvas context");
      const painted = paintFaceDesign(design, canvases.colour, canvases.height);
      data.set(painted.colour, target.colour * layerBytes);
      data.set(painted.normal, target.normal * layerBytes);
      backgrounds.set(design.key, painted.background);
    } catch (error) {
      data.set(plain.colour, target.colour * layerBytes);
      data.set(plain.normal, target.normal * layerBytes);
      failed.push(design.key);
      env.logger.warn("A face design did not paint; its units draw the plain unit face.", {
        faceDesign: design.key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const reducedTones = new Float32Array(4 * layerCount);
  designs.forEach((design, i) => {
    const layer = 2 + 2 * i;
    const [r, g, b] = patternAverage(data, layer * layerBytes);
    const fine = !failed.includes(design.key) && design.features.some((f) => f.fineDetail === true);
    reducedTones.set([r, g, b, fine ? 1 : 0], 4 * layer);
  });

  const levels = rgbaMipLevels(data, W, H, layerCount, FACE_PAINT_MIP_LEVELS);
  const texture = new DataArrayTexture(data, W, H, layerCount);
  texture.format = RGBAFormat;
  texture.type = UnsignedByteType;
  texture.colorSpace = NoColorSpace;
  // The level count that three.js allocates; it uploads level 0 only (`uploadFacePaintLevels`).
  // The plain unit face alone is one flat colour, so it needs no mip levels: its texture is
  // complete at level 0 and draws without `uploadFacePaintLevels`, as the Equipment layer's own
  // default paint does. With mip levels and no upload, levels 1 and on would sample as zeros.
  const mipmapped = designs.length > 0;
  texture.mipmaps = mipmapped
    ? levels.map((l) => ({ data: l.data, width: l.width, height: l.height }))
    : [];
  texture.generateMipmaps = false;
  texture.minFilter = mipmapped ? LinearMipmapLinearFilter : LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.flipY = false;
  texture.needsUpdate = true;

  return {
    texture,
    layers,
    layersOf: (key) => layers.get(key) ?? PLAIN_FACE_LAYERS,
    layerCount,
    levels,
    backgrounds,
    failed,
    reducedTones,
  };
}

/**
 * Uploads the texture and its mip levels 1 and on, which three.js does not upload for a
 * `DataArrayTexture`. Call once with the renderer that draws the faces, before the first frame.
 */
export function uploadFacePaintLevels(renderer: WebGLRenderer, paint: FacePaint): void {
  renderer.initTexture(paint.texture);
  const depth = paint.layerCount;
  const origin = new Vector3(0, 0, 0);
  // A texture without mip levels (the plain unit face alone) has only level 0 to fill.
  const allocated = Math.max(1, paint.texture.mipmaps.length);
  paint.levels.forEach((level, n) => {
    if (n === 0 || n >= allocated) return;
    const source = new DataTexture(level.data, level.width, level.height, RGBAFormat);
    const region = new Box3(new Vector3(0, 0, 0), new Vector3(level.width, level.height, depth));
    renderer.copyTextureToTexture(source, paint.texture, region, origin, 0, n);
    source.dispose();
  });
}

/**
 * Levels 0 to `levels - 1` of an RGBA stack of `depth` layers, each `width` × `height`: each
 * channel box-filtered by `atlasMipLevels`, the layers stacked along v so that no level mixes two.
 */
export function rgbaMipLevels(
  data: Uint8Array,
  width: number,
  height: number,
  depth: number,
  levels: number,
): FacePaintLevel[] {
  const texels = width * height * depth;
  const planes = [0, 1, 2, 3].map((c) => {
    const plane = new Uint8Array(texels);
    for (let i = 0; i < texels; i += 1) plane[i] = data[4 * i + c] as number;
    return atlasMipLevels(plane, width, height * depth, levels);
  });
  const out: FacePaintLevel[] = [{ data, width, height }];
  for (let n = 1; n < levels; n += 1) {
    const w = width >> n;
    const h = height >> n;
    const count = w * h * depth;
    const level = new Uint8Array(count * 4);
    for (let c = 0; c < 4; c += 1) {
      const plane = (planes[c] as ReturnType<typeof atlasMipLevels>)[n]?.data as Uint8Array;
      for (let i = 0; i < count; i += 1) level[4 * i + c] = plane[i] as number;
    }
    out.push({ data: level, width: w, height: h });
  }
  return out;
}

// ---- Painting -----------------------------------------------------------------------------------

/**
 * The plain unit face: `unitFace` with the tint weight 255 everywhere, so that the face shader
 * draws the whole face in the plate instance's colour (the ratio of the painted colour to
 * `unitFace` is 1), and a flat normal. The rear faces and the plain unit draw it.
 */
function plainFaceLayers(): { colour: Uint8Array; normal: Uint8Array } {
  const n = FACE_PAINT_WIDTH * FACE_PAINT_HEIGHT;
  const colour = new Uint8Array(n * 4);
  const normal = new Uint8Array(n * 4);
  const [r, g, b] = hexBytes(HALL_COLOURS.unitFace);
  for (let i = 0; i < n; i += 1) {
    colour.set([r, g, b, 255], 4 * i);
    normal.set([128, 128, 255, 0], 4 * i);
  }
  return { colour, normal };
}

function hexBytes(colour: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  if (m === null) throw new RangeError(`${JSON.stringify(colour)} is not a #rrggbb colour`);
  return [
    Number.parseInt(m[1] as string, 16),
    Number.parseInt(m[2] as string, 16),
    Number.parseInt(m[3] as string, 16),
  ];
}

/** sRGB byte to linear light. */
const LINEAR = Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function encodeByte(linear: number): number {
  const v = Math.min(1, Math.max(0, linear));
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

const grey = (level: number): string => {
  const v = Math.round(Math.min(255, Math.max(0, level)));
  return `rgb(${v},${v},${v})`;
};

/** Texel coordinates of face-local metres on the reference face (y down on the canvas). */
interface Frame {
  x(metres: number): number;
  y(metres: number): number;
  /** Texels per metre along x and along y. */
  sx: number;
  sy: number;
}

function frameOf(h: number): Frame {
  const sx = FACE_PAINT_WIDTH / FACE_WIDTH;
  const sy = FACE_PAINT_HEIGHT / h;
  return { x: (m) => (m + FACE_WIDTH / 2) * sx, y: (m) => (h / 2 - m) * sy, sx, sy };
}

/** A face-local rectangle in texels. */
interface TexelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function texelRect(r: FaceDesignRect, f: Frame): TexelRect {
  return { x0: f.x(r.x0), x1: f.x(r.x1), y0: f.y(r.y1), y1: f.y(r.y0) };
}

function fillGradient(ctx: FacePaintContext, rect: TexelRect, colour: string): void {
  const g = faceGradient(colour);
  const fill = ctx.createLinearGradient(0, 0, 0, FACE_PAINT_HEIGHT);
  fill.addColorStop(0, g.top);
  fill.addColorStop(1, g.bottom);
  ctx.fillStyle = fill;
  ctx.fillRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);
}

function fillFlat(ctx: FacePaintContext, rect: TexelRect, style: string): void {
  ctx.fillStyle = style;
  ctx.fillRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);
}

/** The colour and normal layers of one design, rows bottom-up, and its solved background. */
interface PaintedDesign {
  colour: Uint8Array;
  normal: Uint8Array;
  background: string;
}

function paintFaceDesign(
  design: FaceDesign,
  colourCtx: FacePaintContext,
  heightCtx: FacePaintContext,
): PaintedDesign {
  const h = FACE_PAINT_REFERENCE_HEIGHT;
  const layout = faceDesignLayout(h, {
    lowerLine: { kind: "none" },
    kindTag: design.marker !== undefined,
    powerButton: false,
    typeAccent: false,
    patternDetails: [],
  });
  const frame = frameOf(h);
  const target = relativeLuminance(design.patternTone);
  const tone = design.patternTone;

  // The height map does not depend on the background, so it is painted once.
  paintHeight(heightCtx, design, layout, frame, target);
  const heights = heightCtx.getImageData(0, 0, FACE_PAINT_WIDTH, FACE_PAINT_HEIGHT).data;
  const relief = reliefOf(heights);
  const pattern = texelRect(layout.zones.patternZone, frame);

  const paintWith = (backgroundLuminance: number) => {
    const background = withRelativeLuminance(
      tone,
      Math.max(PATTERN_BACKGROUND_MIN, backgroundLuminance),
    );
    paintColour(colourCtx, design, layout, frame, background);
    const rgba = colourCtx.getImageData(0, 0, FACE_PAINT_WIDTH, FACE_PAINT_HEIGHT).data;
    const shaded = shadeRelief(rgba, relief.shade);
    return { background, shaded, average: averageLuminance(shaded, pattern) };
  };

  // Two trials, the linear solve, and correcting secant steps.
  let [b0, b1] = PATTERN_TONE_TRIALS as readonly [number, number];
  let p0 = paintWith(b0);
  let p1 = paintWith(b1);
  let best = Math.abs(p0.average - target) < Math.abs(p1.average - target) ? p0 : p1;
  for (let step = 0; step <= PATTERN_TONE_STEPS; step += 1) {
    const slope = (p1.average - p0.average) / (b1 - b0);
    if (!Number.isFinite(slope) || slope <= 0) break;
    const next = Math.min(1, Math.max(PATTERN_BACKGROUND_MIN, b1 + (target - p1.average) / slope));
    const p = paintWith(next);
    if (Math.abs(p.average - target) < Math.abs(best.average - target)) best = p;
    b0 = b1;
    p0 = p1;
    b1 = next;
    p1 = p;
  }

  return {
    colour: withTintWeight(flipRows(best.shaded), layout, frame),
    normal: flipRows(relief.normal),
    background: best.background,
  };
}

/** Paints the colours of `design` with the Pattern_Zone `background`. */
function paintColour(
  ctx: FacePaintContext,
  design: FaceDesign,
  layout: FaceDesignLayout,
  frame: Frame,
  background: string,
): void {
  const z = layout.zones;
  ctx.save();
  ctx.setLineDash([]);
  // The whole face in the unit face tone (margins and Name_Zone), then each zone.
  const face = texelRect(
    { x0: -FACE_WIDTH / 2, x1: FACE_WIDTH / 2, y0: -layout.height / 2, y1: layout.height / 2 },
    frame,
  );
  fillGradient(ctx, face, HALL_COLOURS.unitFace);
  fillGradient(ctx, texelRect(z.leftEar, frame), FACE_EAR_TONE);
  fillGradient(ctx, texelRect(z.rightEar, frame), FACE_EAR_TONE);
  fillGradient(ctx, texelRect(z.patternZone, frame), background);
  fillGradient(ctx, texelRect(z.controlZone, frame), FACE_CONTROL_TONE);
  for (const screw of layout.earScrews) paintScrew(ctx, texelRect(screw, frame));
  for (const feature of design.features) {
    drawFeature(ctx, feature, layout.height, frame, {
      fill: feature.colour,
      stroke: feature.colour,
    });
  }
  if (layout.kindTagPlate !== undefined && design.marker !== undefined) {
    const plate = texelRect(layout.kindTagPlate, frame);
    fillFlat(ctx, plate, design.patternTone);
    paintKindTagBorder(ctx, plate, design.marker.pattern, frame);
  }
  ctx.restore();
}

/** Paints the height map of `design`; `tone` is the luminance that sorts features up or down. */
function paintHeight(
  ctx: FacePaintContext,
  design: FaceDesign,
  layout: FaceDesignLayout,
  frame: Frame,
  tone: number,
): void {
  const z = layout.zones;
  ctx.save();
  ctx.setLineDash([]);
  fillFlat(ctx, { x0: 0, y0: 0, x1: FACE_PAINT_WIDTH, y1: FACE_PAINT_HEIGHT }, grey(HEIGHT.plane));
  fillFlat(ctx, texelRect(z.leftEar, frame), grey(HEIGHT.ear));
  fillFlat(ctx, texelRect(z.rightEar, frame), grey(HEIGHT.ear));
  fillFlat(ctx, texelRect(z.controlZone, frame), grey(HEIGHT.control));
  const pattern = texelRect(z.patternZone, frame);
  ctx.strokeStyle = grey(HEIGHT.patternEdge);
  ctx.lineWidth = 2;
  ctx.strokeRect(
    pattern.x0 + 1,
    pattern.y0 + 1,
    pattern.x1 - pattern.x0 - 2,
    pattern.y1 - pattern.y0 - 2,
  );
  for (const screw of layout.earScrews) {
    const r = texelRect(screw, frame);
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const radius = Math.max(0.5, Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2);
    const dome = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    dome.addColorStop(0, grey(HEIGHT.screw));
    dome.addColorStop(1, grey(HEIGHT.ear));
    ctx.fillStyle = dome;
    ctx.beginPath();
    ctx.ellipse(cx, cy, radius, radius, 0, 0, 2 * Math.PI);
    ctx.fill();
  }
  for (const feature of design.features) {
    if (feature.fineDetail !== true) continue;
    const level = relativeLuminance(feature.colour) > tone ? HEIGHT.raised : HEIGHT.recessed;
    drawFeature(ctx, feature, layout.height, frame, { fill: grey(level), stroke: grey(level) });
  }
  if (layout.kindTagPlate !== undefined) {
    fillFlat(ctx, texelRect(layout.kindTagPlate, frame), grey(HEIGHT.plate));
  }
  ctx.restore();
}

function paintScrew(ctx: FacePaintContext, r: TexelRect): void {
  const cx = (r.x0 + r.x1) / 2;
  const cy = (r.y0 + r.y1) / 2;
  const radius = Math.max(0.5, Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2);
  ctx.fillStyle = FACE_SCREW_COLOUR;
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius, radius, 0, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = FACE_SCREW_SLOT_COLOUR;
  ctx.lineWidth = Math.max(1, radius / 3);
  ctx.beginPath();
  ctx.moveTo(cx - radius * 0.7, cy);
  ctx.lineTo(cx + radius * 0.7, cy);
  ctx.stroke();
}

/** The border of a Kind_Tag plate by its marker pattern. */
function paintKindTagBorder(
  ctx: FacePaintContext,
  plate: TexelRect,
  pattern: MarkerPattern,
  frame: Frame,
): void {
  const lines: number[] =
    pattern === "single-border-tag" || pattern === "dashed-port-row-band"
      ? [KIND_TAG_BORDER_INSETS.outer]
      : pattern === "double-border-tag"
        ? [KIND_TAG_BORDER_INSETS.outer, KIND_TAG_BORDER_INSETS.inner]
        : [];
  if (lines.length === 0) return;
  ctx.save();
  ctx.strokeStyle = KIND_TAG_BORDER_COLOUR;
  ctx.lineWidth = Math.max(1, KIND_TAG_BORDER_WIDTH * frame.sx);
  ctx.setLineDash(
    pattern === "dashed-port-row-band" ? [FACE_DASH.dash * frame.sx, FACE_DASH.gap * frame.sx] : [],
  );
  for (const inset of lines) {
    const dx = inset * frame.sx + ctx.lineWidth / 2;
    const dy = inset * frame.sy + ctx.lineWidth / 2;
    ctx.strokeRect(
      plate.x0 + dx,
      plate.y0 + dy,
      plate.x1 - plate.x0 - 2 * dx,
      plate.y1 - plate.y0 - 2 * dy,
    );
  }
  ctx.restore();
}

/**
 * Draws one feature: each rectangle, split into its cells, each cell holding its mark by
 * `cellShape`, `fill`, `slot`, and `dashed`, with the cell gap, slot duty, and outline width of the
 * face shaders (`face-shapes.ts`), so the painted features match the shaded ones.
 */
function drawFeature(
  ctx: FacePaintContext,
  feature: ShapeFeature,
  h: number,
  frame: Frame,
  style: { fill: string; stroke: string },
): void {
  const columns = Math.max(1, feature.cells?.columns ?? 1);
  const rows = Math.max(1, feature.cells?.rows ?? 1);
  const shape = feature.cellShape ?? "rect";
  const outline = feature.fill === "outline";
  ctx.save();
  ctx.fillStyle = style.fill;
  ctx.strokeStyle = style.stroke;
  ctx.setLineDash(
    outline && feature.dashed === true ? [FACE_DASH.dash * frame.sx, FACE_DASH.gap * frame.sx] : [],
  );
  for (const r of feature.rects) {
    const x0 = r.u0 * FACE_WIDTH;
    const x1 = r.u1 * FACE_WIDTH;
    const y0 = r.v0 * h;
    const y1 = r.v1 * h;
    const px = (x1 - x0) / columns;
    const py = (y1 - y0) / rows;
    const gx = columns > 1 ? 0.5 * Math.min(FEATURE_CELL_GAP, 0.25 * px) : 0;
    const gy = rows > 1 ? 0.5 * Math.min(FEATURE_CELL_GAP, 0.25 * py) : 0;
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < columns; i += 1) {
        const cell = {
          x0: x0 + i * px + gx,
          x1: x0 + (i + 1) * px - gx,
          y0: y0 + j * py + gy,
          y1: y0 + (j + 1) * py - gy,
        };
        if (outline) {
          strokeMark(ctx, shape, texelRect(cell, frame), FEATURE_OUTLINE_WIDTH * frame.sx);
          continue;
        }
        let mark = cell;
        if (shape === "rect" && feature.slot === "corner") {
          const side = cell.y1 - cell.y0;
          const right = cell.x1 - 2 * FEATURE_OUTLINE_WIDTH;
          mark = { ...cell, x0: right - side, x1: right };
        } else if (shape === "rect" && columns > 1) {
          const centre = x0 + (i + 0.5) * px;
          const half = 0.5 * px * FEATURE_SLOT_DUTY;
          mark = { ...cell, x0: centre - half, x1: centre + half };
        }
        fillMark(ctx, shape, texelRect(mark, frame));
      }
    }
  }
  ctx.restore();
}

function markPath(
  ctx: FacePaintContext,
  shape: NonNullable<ShapeFeature["cellShape"]>,
  r: TexelRect,
): void {
  const cx = (r.x0 + r.x1) / 2;
  const cy = (r.y0 + r.y1) / 2;
  ctx.beginPath();
  switch (shape) {
    case "rect":
      ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
      break;
    case "disc": {
      const radius = Math.max(0.5, Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2);
      ctx.ellipse(cx, cy, radius, radius, 0, 0, 2 * Math.PI);
      break;
    }
    case "diamond":
      ctx.moveTo(cx, r.y0);
      ctx.lineTo(r.x1, cy);
      ctx.lineTo(cx, r.y1);
      ctx.lineTo(r.x0, cy);
      ctx.closePath();
      break;
    case "chevron": {
      // A chevron pointing right, its arms 35 percent of the cell wide.
      const t = 0.35 * (r.x1 - r.x0);
      ctx.moveTo(r.x0, r.y0);
      ctx.lineTo(r.x0 + t, r.y0);
      ctx.lineTo(r.x1, cy);
      ctx.lineTo(r.x0 + t, r.y1);
      ctx.lineTo(r.x0, r.y1);
      ctx.lineTo(r.x1 - t, cy);
      ctx.closePath();
      break;
    }
  }
}

function fillMark(
  ctx: FacePaintContext,
  shape: NonNullable<ShapeFeature["cellShape"]>,
  r: TexelRect,
): void {
  markPath(ctx, shape, r);
  ctx.fill();
}

/** Strokes the mark's outline inside its cell, `width` texels wide. */
function strokeMark(
  ctx: FacePaintContext,
  shape: NonNullable<ShapeFeature["cellShape"]>,
  r: TexelRect,
  width: number,
): void {
  const line = Math.max(1, Math.min(width, 0.25 * (r.x1 - r.x0), 0.25 * (r.y1 - r.y0)));
  ctx.lineWidth = line;
  const inset = line / 2;
  markPath(ctx, shape, { x0: r.x0 + inset, x1: r.x1 - inset, y0: r.y0 + inset, y1: r.y1 - inset });
  ctx.stroke();
}

// ---- Relief, tone, and encoding ------------------------------------------------------------------

/** The normals of a height map (canvas rows, top first) and the painted shade of each texel. */
function reliefOf(heights: Uint8ClampedArray): { normal: Uint8Array; shade: Float32Array } {
  const W = FACE_PAINT_WIDTH;
  const H = FACE_PAINT_HEIGHT;
  const at = (x: number, y: number) =>
    (heights[
      4 * (Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x)))
    ] as number) / 255;
  const normal = new Uint8Array(W * H * 4);
  const shade = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const dx = (at(x + 1, y) - at(x - 1, y)) / 2;
      // Canvas rows grow downward; the face's y grows upward.
      const dy = (at(x, y - 1) - at(x, y + 1)) / 2;
      const nx = -RELIEF_STRENGTH * dx;
      const ny = -RELIEF_STRENGTH * dy;
      const len = Math.hypot(nx, ny, 1);
      const i = y * W + x;
      normal[4 * i] = Math.round(((nx / len + 1) / 2) * 255);
      normal[4 * i + 1] = Math.round(((ny / len + 1) / 2) * 255);
      normal[4 * i + 2] = Math.round(((1 / len + 1) / 2) * 255);
      normal[4 * i + 3] = Math.round(Math.min(1, Math.hypot(nx, ny)) * 255);
      shade[i] = 1 + RELIEF_SHADE * (ny / len);
    }
  }
  return { normal, shade };
}

/** The colours with the painted relief: each texel's linear light scaled by its shade. */
function shadeRelief(rgba: Uint8ClampedArray, shade: Float32Array): Uint8Array {
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < shade.length; i += 1) {
    const s = shade[i] as number;
    for (let c = 0; c < 3; c += 1) {
      const v = rgba[4 * i + c] as number;
      out[4 * i + c] = s === 1 ? v : encodeByte((LINEAR[v] as number) * s);
    }
    out[4 * i + 3] = 255;
  }
  return out;
}

/** The mean relative luminance of the texels inside `rect` (canvas rows). */
function averageLuminance(rgba: Uint8Array, rect: TexelRect): number {
  const x0 = Math.max(0, Math.round(rect.x0));
  const x1 = Math.min(FACE_PAINT_WIDTH, Math.round(rect.x1));
  const y0 = Math.max(0, Math.round(rect.y0));
  const y1 = Math.min(FACE_PAINT_HEIGHT, Math.round(rect.y1));
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = 4 * (y * FACE_PAINT_WIDTH + x);
      sum +=
        0.2126 * (LINEAR[rgba[i] as number] as number) +
        0.7152 * (LINEAR[rgba[i + 1] as number] as number) +
        0.0722 * (LINEAR[rgba[i + 2] as number] as number);
      count += 1;
    }
  }
  return count === 0 ? 0 : sum / count;
}

/** The rows of an RGBA layer in reverse order, so that row 0 is the bottom of the face. */
function flipRows(rgba: Uint8Array): Uint8Array {
  const rowBytes = FACE_PAINT_WIDTH * 4;
  const out = new Uint8Array(rgba.length);
  for (let y = 0; y < FACE_PAINT_HEIGHT; y += 1) {
    out.set(
      rgba.subarray(y * rowBytes, (y + 1) * rowBytes),
      (FACE_PAINT_HEIGHT - 1 - y) * rowBytes,
    );
  }
  return out;
}

/** Sets the tint weight: 255 in the Name_Zone columns, 0 elsewhere. */
function withTintWeight(rgba: Uint8Array, layout: FaceDesignLayout, frame: Frame): Uint8Array {
  const x0 = frame.x(layout.zones.nameZone.x0);
  const x1 = frame.x(layout.zones.nameZone.x1);
  for (let x = 0; x < FACE_PAINT_WIDTH; x += 1) {
    const centre = x + 0.5;
    const weight = centre >= x0 && centre < x1 ? 255 : 0;
    for (let y = 0; y < FACE_PAINT_HEIGHT; y += 1)
      rgba[4 * (y * FACE_PAINT_WIDTH + x) + 3] = weight;
  }
  return rgba;
}
