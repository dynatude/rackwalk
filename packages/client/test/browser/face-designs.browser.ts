// The browser read-backs of the Face_Designs (hall-polish tasks.md, task 60.7; design.md, "Browser
// and accessibility tests", "The Face_Design is painted once and shared (design choice 36)", and
// "The Rack_Core and the Relief_Highlight (design choice 41)"; Requirement 29, criterion 3;
// Requirement 38, criteria 2, 7, and 8; Requirement 9, criterion 9). They run in headless Chromium
// through `vitest.browser.config.ts` (`npm run test:browser --workspace=@rackwalk/client`), because
// only a real WebGL 2 context runs the face shader, and only a real canvas paints the layers and
// measures the loaded IBM Plex Mono.
//
// The page holds one canvas with the real Hall_Renderer, the static hall (with the Rack_Core), and
// the Equipment layer, which draws its plates from the Face_Designs of the Compute client part,
// painted by `buildFacePaint` and uploaded with their mip levels by `uploadFacePaint`, as
// `bootstrap-three.ts` does. The Data_Hall has one Row with one 30-slot Rack: a Host_Server in
// Rack_Slot 12 and a VM_Server in Rack_Slot 13, so each face is the 0.056 m at which the designs
// are painted (`FACE_PAINT_REFERENCE_HEIGHT`), with Blanking_Panels in the other Rack_Slots. The
// context is created with `preserveDrawingBuffer`, so each check draws a frame and reads it back.
// The fog density is 0 throughout.
//
// - Base_Lighting (the lighting terms at 0): at points of the rack ears, the Pattern_Zone, and the
//   Control_Zone that no instanced mark covers and where the painted layer is flat for ±6 texels,
//   the drawn pixel is within one 8-bit step per channel of `onScreenColour` of the layer's texel,
//   and that texel's tint weight is 0, so the painted colour stands (Requirement 29, criterion 3).
// - The Relief_Highlight: the plates draw once from the painted layers and once from a copy whose
//   normal layers have an edge strength of 0, so the difference is the highlight alone. With the
//   lighting terms on it is drawn, and it differs between two camera positions (criterion 7); under
//   Base_Lighting and in the Reduced_Detail_Mode (the Decoration layer's lighting switch with the
//   Hall_Renderer's `setReducedDetail`) the two draws are the same in every pixel (criterion 8 and
//   Requirement 38, criterion 9).
// - The Rack_Core: a magenta wall stands behind the Rack. No ray into the opening between the posts
//   reaches it, from in front or at an angle, while a control draw without the Rack shows it at
//   those points; the 4 mm gap between the two units shows the Rack_Core's own colour (Requirement
//   38, criterion 2).
// - The Mono atlas: each glyph drawn from mip levels 1 to 3 shows no ink of a neighbouring glyph
//   (`neighbourInk`; Requirement 9, criterion 9), and `plexMonoWidthEm` matches `measureText` with
//   the loaded IBM Plex Mono Medium within 0.5 percent.
import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
  type RackId,
} from "@rackwalk/contract";
import {
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  type ShaderMaterial,
  Vector3,
} from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COMPUTE_CLIENT_PART,
  HOST_SERVER_APPEARANCE,
  VM_SERVER_APPEARANCE,
} from "../../src/extensions/compute/appearances.js";
import {
  PLATE_OFFSET,
  PLATE_SIDE_INSET,
  PLATE_VERTICAL_GAP,
} from "../../src/geometry/face-layout.js";
import type {
  EquipmentGeometry,
  HallGeometry,
  Pose,
  RackPlacement,
} from "../../src/geometry/place-hall.js";
import { add3, type PlaneRect, scale3, type Vec3, vec3 } from "../../src/geometry/vec.js";
import { HALL_COLOURS } from "../../src/overlays/palette.js";
import { buildAppearanceRegistry } from "../../src/render-model/appearances.js";
import {
  FACE_WIDTH,
  type FaceDesignLayout,
  type FaceDesignRect,
  faceDesignKey,
  faceDesignLayout,
} from "../../src/render-model/face-design.js";
import { plexMonoWidthEm } from "../../src/render-model/font-metrics.js";
import { onScreenColour, type ShadedFace } from "../../src/render-model/shading.js";
import { hallCamera, threeCameraParams } from "../../src/renderer/camera.js";
import { DecorationLayer } from "../../src/renderer/decoration-layer.js";
import { EquipmentLayer } from "../../src/renderer/equipment-layer.js";
import {
  buildFacePaint,
  FACE_PAINT_HEIGHT,
  FACE_PAINT_REFERENCE_HEIGHT,
  FACE_PAINT_WIDTH,
  type FacePaint,
  faceDesignsOf,
} from "../../src/renderer/face-paint.js";
import {
  type BundledFontFamilies,
  loadAllBundledFonts,
  MONO_FONT_FAMILY,
  MONO_FONT_STACK,
} from "../../src/renderer/fonts.js";
import { buildGlyphAtlases } from "../../src/renderer/glyph-atlas.js";
import { ATLAS_CHARSET } from "../../src/renderer/glyph-layout.js";
import { HallRenderer } from "../../src/renderer/hall-renderer.js";
import { LIGHTING, setLightingStrength } from "../../src/renderer/lighting.js";
import { StaticHallLayer } from "../../src/renderer/static-hall.js";
import { CONTEXT_ATTRIBUTES } from "../../src/renderer/viewport.js";
import { fixedHall } from "../support/fixed-hall.js";
import { inkContext, neighbourInk } from "../support/glyph-ink.js";

// ---- The Data_Hall and the renderer -------------------------------------------------------------

const HOST = "c1:host-1" as EntityKey;
const VM = "c1:vm-1" as EntityKey;
const RACK = "rack-1" as RackId;
/** Odd, so a point that the camera looks at lands on the centre of a pixel. */
const WIDTH = 641;
const HEIGHT = 481;
const LAYER_BYTES = FACE_PAINT_WIDTH * FACE_PAINT_HEIGHT * 4;

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  {
    name: "Compute",
    entityKinds: [],
    equipmentKinds: [
      { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: HOST_SERVER_APPEARANCE.id },
      { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: VM_SERVER_APPEARANCE.id },
    ],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

interface Rgb {
  r: number;
  g: number;
  b: number;
}

let canvas: HTMLCanvasElement;
let gl: WebGL2RenderingContext;
let renderer: HallRenderer;
let geometry: HallGeometry;
let rack: RackPlacement;
let paint: FacePaint;
/** The same designs with every normal layer's edge strength at 0: no Relief_Highlight. */
let flat: FacePaint;
let staticHall: StaticHallLayer;
let equipment: EquipmentLayer;
let decoration: DecorationLayer;
let wall: Mesh;
let fonts: BundledFontFamilies;
let pose: Pose = { position: vec3(0, 1.6, 0), heading: 0, pitch: 0 };
let savedFogDensity = 0;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Draws one frame at `at` and returns the whole drawing buffer, rows bottom-up. */
async function draw(at: Pose, strength?: 0 | 1): Promise<Uint8Array> {
  pose = at;
  if (strength !== undefined) setLightingStrength(strength);
  renderer.markDirty();
  await nextFrame();
  await nextFrame();
  const out = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return out;
}

function lookAt(eye: Vec3, target: Vec3): Pose {
  const dx = target.x - eye.x;
  const dy = target.y - eye.y;
  const dz = target.z - eye.z;
  return { position: eye, heading: Math.atan2(dx, dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/** The projector of world points to drawing-buffer pixels (origin bottom left) at `at`. */
function projector(at: Pose): (point: Vec3) => [number, number] | undefined {
  const p = threeCameraParams(hallCamera(at, canvas.width / canvas.height, geometry.bounds));
  const camera = new PerspectiveCamera(p.fov, p.aspect, p.near, p.far);
  camera.position.set(p.position.x, p.position.y, p.position.z);
  camera.rotation.order = "YXZ";
  camera.rotation.set(p.pitch, p.yaw, 0);
  camera.updateMatrixWorld();
  return (point) => {
    const v = new Vector3(point.x, point.y, point.z).project(camera);
    const x = Math.floor(((v.x + 1) / 2) * canvas.width);
    const y = Math.floor(((v.y + 1) / 2) * canvas.height);
    if (v.z > 1 || x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return undefined;
    return [x, y];
  };
}

function pixel(buffer: Uint8Array, [x, y]: [number, number]): Rgb {
  const i = 4 * (y * canvas.width + x);
  return { r: buffer[i] ?? 0, g: buffer[i + 1] ?? 0, b: buffer[i + 2] ?? 0 };
}

function hexOf(c: Rgb): string {
  return `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function steps(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

function rgbOf(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** The world point at face-local (x, y) metres of `face`, `offset` off it. */
function onFace(face: PlaneRect, x: number, y: number, offset: number): Vec3 {
  return add3(
    add3(add3(face.center, scale3(face.right, x)), scale3(face.up, y)),
    scale3(face.normal, offset),
  );
}

function placementOf(key: EntityKey): EquipmentGeometry {
  const placed = geometry.equipment.get(key);
  if (placed === undefined) throw new Error(`No Equipment ${key}.`);
  return placed;
}

function frontShade(): ShadedFace {
  return rack.frontFace.normal.z > 0 ? "pz" : "nz";
}

/** Zeroes the edge strength (alpha) of every normal layer of `target`, at every level. */
function withoutRelief(target: FacePaint): void {
  const normals = [...target.layers.values()].map((l) => l.normal);
  normals.push(1);
  for (const level of target.levels) {
    const bytes = level.width * level.height * 4;
    for (const layer of normals) {
      for (let i = layer * bytes + 3; i < (layer + 1) * bytes; i += 4) level.data[i] = 0;
    }
  }
}

/** The plate meshes of the Equipment layer, which sample the painted Face_Design texture. */
function plateMaterials(): ShaderMaterial[] {
  const out: ShaderMaterial[] = [];
  equipment.object.traverse((o) => {
    const material = (o as Mesh).material as Partial<ShaderMaterial> | undefined;
    const map = material?.uniforms?.rwFaceMap;
    if (map !== undefined && (map.value === paint.texture || map.value === flat.texture)) {
      out.push(material as ShaderMaterial);
    }
  });
  return out;
}

function usePaint(which: FacePaint): void {
  for (const material of plateMaterials()) {
    const map = material.uniforms.rwFaceMap;
    if (map !== undefined) map.value = which.texture;
  }
}

beforeAll(async () => {
  fonts = await loadAllBundledFonts({
    FontFace,
    fonts: document.fonts,
    logger: { warn: (message) => console.warn(message) },
  });

  canvas = document.createElement("canvas");
  canvas.style.cssText = `display:block;width:${WIDTH}px;height:${HEIGHT}px`;
  document.body.append(canvas);
  // Created first, so the Hall_Renderer's `getContext` returns this context and its drawing buffer
  // keeps the last frame for `readPixels`.
  const context = canvas.getContext("webgl2", {
    ...CONTEXT_ATTRIBUTES,
    preserveDrawingBuffer: true,
  });
  if (context === null) throw new Error("This browser gives no WebGL 2 context.");
  gl = context;

  const hall = fixedHall([
    {
      id: "row-1",
      racks: [
        {
          id: RACK,
          position: 1,
          slotCount: 30,
          placements: [
            [HOST, 12, 1],
            [VM, 13, 1],
          ],
          fields: { [VM]: { powerState: "Running" } },
        },
      ],
    },
  ]);
  geometry = hall.geometry;
  const placed = geometry.racks.get(RACK);
  if (placed === undefined) throw new Error("The Rack was not placed.");
  rack = placed;
  const { state } = hall;
  for (const [key, kind] of [
    [HOST, COMPUTE_KINDS.hostServer],
    [VM, COMPUTE_KINDS.vmServer],
  ] as const) {
    const placement = state.placements.get(key);
    if (placement !== undefined) placement.equipmentKind = kind as KindName;
    placementOf(key).equipmentKind = kind as KindName;
  }
  state.health.equipment = {
    [HOST]: { state: "Healthy", reason: { inputs: [] } },
    [VM]: { state: "Healthy", reason: { inputs: [] } },
  } as typeof state.health.equipment;

  renderer = new HallRenderer({
    canvas,
    pose: () => pose,
    hallBounds: () => geometry.bounds,
    onLowFrameRate: () => {},
    fontFamily: fonts.sans,
  });
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
  const logger = { warn: (message: string) => console.warn(message) };
  paint = buildFacePaint(faceDesignsOf([COMPUTE_CLIENT_PART], registry), { logger });
  flat = buildFacePaint(faceDesignsOf([COMPUTE_CLIENT_PART], registry), { logger });
  withoutRelief(flat);
  renderer.uploadFacePaint(paint);
  renderer.uploadFacePaint(flat);

  staticHall = new StaticHallLayer({
    scene: renderer.scene,
    glyphs: renderer.atlases,
    reducedMotion: () => true,
    registry,
    declarations: () => DECLARATIONS,
  });
  staticHall.setHall(geometry, state);
  // Drawn only in the Reduced_Detail check: its `update` sets the lighting strength every frame.
  decoration = new DecorationLayer({ scene: renderer.scene, glyphs: renderer.atlases });
  decoration.setHall(geometry);
  decoration.object.visible = false;
  equipment = new EquipmentLayer({
    scene: renderer.scene,
    glyphs: renderer.glyphs,
    monoGlyphs: renderer.atlases.mono,
    facePaint: paint,
    registry,
    threeParts: [],
    reducedMotion: () => true,
  });
  equipment.setHall({ state, geometry, declarations: DECLARATIONS });
  renderer.addLayer(staticHall);
  renderer.addLayer(equipment);

  // A magenta wall 0.3 m behind the Rack's rear face, facing it.
  const n = rack.frontFace.normal;
  wall = new Mesh(
    new PlaneGeometry(20, 20),
    new MeshBasicMaterial({ color: 0xff00ff, side: DoubleSide }),
  );
  const rear = rack.rearFace.center;
  wall.position.set(rear.x - n.x * 0.3, rear.y, rear.z - n.z * 0.3);
  wall.lookAt(rear.x, rear.y, rear.z);
  wall.visible = false;
  renderer.scene.add(wall);

  savedFogDensity = LIGHTING.uniforms.rwFogDensity.value;
  LIGHTING.uniforms.rwFogDensity.value = 0;
  renderer.start();
});

afterAll(() => {
  LIGHTING.uniforms.rwFogDensity.value = savedFogDensity;
  setLightingStrength(1);
  renderer?.setReducedDetail(false);
  decoration?.dispose();
  flat?.texture.dispose();
  wall?.geometry.dispose();
  renderer?.dispose();
  canvas?.remove();
});

// ---- The painted layers under Base_Lighting -----------------------------------------------------

/** The level-0 texel (RGBA) of layer `layer` at texel (tx, ty), row 0 at the bottom. */
function texel(layer: number, tx: number, ty: number): [number, number, number, number] {
  const data = paint.levels[0]?.data as Uint8Array;
  const i = layer * LAYER_BYTES + 4 * (ty * FACE_PAINT_WIDTH + tx);
  return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0, data[i + 3] ?? 0];
}

/** Whether the layer is flat for ±`r` texels around (tx, ty): RGB within 1 step, alpha equal. */
function flatAround(layer: number, tx: number, ty: number, r: number): boolean {
  const [cr, cg, cb, ca] = texel(layer, tx, ty);
  for (let y = ty - r; y <= ty + r; y += 1) {
    for (let x = tx - r; x <= tx + r; x += 1) {
      if (x < 0 || y < 0 || x >= FACE_PAINT_WIDTH || y >= FACE_PAINT_HEIGHT) return false;
      const [tr, tg, tb, ta] = texel(layer, x, y);
      if (Math.max(Math.abs(tr - cr), Math.abs(tg - cg), Math.abs(tb - cb)) > 1 || ta !== ca) {
        return false;
      }
    }
  }
  return true;
}

function inside(r: FaceDesignRect, x: number, y: number, pad: number): boolean {
  return x > r.x0 - pad && x < r.x1 + pad && y > r.y0 - pad && y < r.y1 + pad;
}

/** The layouts that a unit of the design can take: with and without the Power_Button. */
function unitLayouts(h: number, kindTag: boolean, typeAccent: boolean): FaceDesignLayout[] {
  return [true, false].map((powerButton) =>
    faceDesignLayout(h, {
      lowerLine: { kind: "none" },
      kindTag,
      powerButton,
      typeAccent,
      patternDetails: [],
    }),
  );
}

describe("a painted layer under Base_Lighting (Req 29.3)", () => {
  it("draws within one 8-bit step of its texels at the flat points of the layout", async () => {
    const off: string[] = [];
    const counts: string[] = [];
    for (const [key, appearance] of [
      [HOST, HOST_SERVER_APPEARANCE],
      [VM, VM_SERVER_APPEARANCE],
    ] as const) {
      const face = placementOf(key).frontFace;
      const h = face.height;
      expect(h).toBeCloseTo(FACE_PAINT_REFERENCE_HEIGHT, 6);
      expect(face.width).toBeCloseTo(FACE_WIDTH, 6);
      const kindTag = appearance.marker !== undefined;
      const typeAccent = appearance.typeAccent === true;
      const layouts = unitLayouts(h, kindTag, typeAccent);
      const zones = layouts[0]?.zones;
      if (zones === undefined) throw new Error("No layout.");
      const layer = paint.layersOf(faceDesignKey(appearance.id)).colour;
      expect(paint.failed).toEqual([]);

      const covered = (x: number, y: number) =>
        layouts.some(
          (l) =>
            inside(l.statusLed, x, y, 0.003) ||
            inside(l.healthIcon, x, y, 0.003) ||
            (l.powerButton !== undefined && inside(l.powerButton.ring, x, y, 0.003)) ||
            (l.kindTagPlate !== undefined && inside(l.kindTagPlate, x, y, 0.0015)) ||
            (l.typeAccent !== undefined && inside(zones.leftEar, x, y, 0.001)),
        );
      const plateHalfW = FACE_WIDTH / 2 - PLATE_SIDE_INSET - 0.002;
      const plateHalfH = h / 2 - PLATE_VERTICAL_GAP / 2 - 0.004;

      // The left rack ear of a unit with a Type_Accent is the accent's, an instanced mark.
      const zoneNames = typeAccent
        ? (["rightEar", "patternZone", "controlZone"] as const)
        : (["leftEar", "rightEar", "patternZone", "controlZone"] as const);
      for (const zoneName of zoneNames) {
        const zone = zones[zoneName];
        const samples: { x: number; y: number; hex: string }[] = [];
        for (let x = zone.x0 + 0.001; x < zone.x1; x += 0.003) {
          for (let y = -plateHalfH; y <= plateHalfH; y += 0.003) {
            if (Math.abs(x) > plateHalfW || covered(x, y)) continue;
            const tx = Math.floor((x / FACE_WIDTH + 0.5) * FACE_PAINT_WIDTH);
            const ty = Math.floor((y / h + 0.5) * FACE_PAINT_HEIGHT);
            if (!flatAround(layer, tx, ty, 6)) continue;
            const [r, g, b, a] = texel(layer, tx, ty);
            // The painted colour stands in these zones: tint weight 0 (face-paint.ts, encoding).
            if (a !== 0)
              off.push(`${key} ${zoneName} (${x.toFixed(3)}, ${y.toFixed(3)}): alpha ${a}`);
            samples.push({ x, y, hex: hexOf({ r, g, b }) });
          }
        }
        counts.push(`${key} ${zoneName}: ${samples.length} flat points`);
        if (samples.length === 0) continue;
        const centre = onFace(face, (zone.x0 + zone.x1) / 2, 0, PLATE_OFFSET);
        const at = lookAt(add3(centre, scale3(face.normal, 0.35)), centre);
        const frame = await draw(at, 0);
        const project = projector(at);
        for (const s of samples) {
          const px = project(onFace(face, s.x, s.y, PLATE_OFFSET));
          if (px === undefined) continue;
          const got = pixel(frame, px);
          const expected = onScreenColour(s.hex, frontShade());
          const d = steps(got, rgbOf(expected));
          if (d > 1) {
            off.push(
              `${key} ${zoneName} (${s.x.toFixed(3)}, ${s.y.toFixed(3)}): read ${hexOf(got)}, ` +
                `texel ${s.hex} → ${expected}, ${d} steps`,
            );
          }
        }
      }
    }
    console.log(`Flat points:\n${counts.join("\n")}`);
    expect(counts.every((c) => !c.endsWith(": 0 flat points"))).toBe(true);
    expect(off.slice(0, 30), `${off.length} points off`).toEqual([]);
  }, 60_000);
});

// ---- The Relief_Highlight -----------------------------------------------------------------------

/** Points every millimetre over both plates, inside the plate edges. */
function platePoints(): Vec3[] {
  const points: Vec3[] = [];
  for (const key of [HOST, VM]) {
    const face = placementOf(key).frontFace;
    const halfW = FACE_WIDTH / 2 - PLATE_SIDE_INSET - 0.001;
    const halfH = face.height / 2 - PLATE_VERTICAL_GAP / 2 - 0.001;
    for (let x = -halfW; x <= halfW; x += 0.001) {
      for (let y = -halfH; y <= halfH; y += 0.001) points.push(onFace(face, x, y, PLATE_OFFSET));
    }
  }
  return points;
}

/** The Relief_Highlight at each point seen from `at`: steps between the painted and flat draws. */
async function reliefAt(at: Pose, points: readonly Vec3[], strength?: 0 | 1): Promise<number[]> {
  usePaint(paint);
  const lit = await draw(at, strength);
  usePaint(flat);
  const none = await draw(at, strength);
  usePaint(paint);
  const project = projector(at);
  return points.map((p) => {
    const px = project(p);
    return px === undefined ? 0 : steps(pixel(lit, px), pixel(none, px));
  });
}

describe("the Relief_Highlight (Req 38.7, 38.8, 38.9)", () => {
  it("is drawn with the lighting terms, moves with the camera, and is absent without them", async () => {
    expect(plateMaterials().length).toBeGreaterThan(0);
    const centre = add3(
      scale3(add3(placementOf(HOST).frontFace.center, placementOf(VM).frontFace.center), 0.5),
      scale3(rack.frontFace.normal, PLATE_OFFSET),
    );
    const n = rack.frontFace.normal;
    const right = placementOf(HOST).frontFace.right;
    const eyeA = add3(centre, scale3(n, 0.8));
    const eyeB = add3(add3(add3(centre, scale3(n, 0.8)), vec3(0, 0.6, 0)), scale3(right, 0.4));
    const poseA = lookAt(eyeA, centre);
    const poseB = lookAt(eyeB, centre);
    const points = platePoints();

    const a = await reliefAt(poseA, points, 1);
    const b = await reliefAt(poseB, points, 1);
    const maxA = Math.max(...a);
    const maxB = Math.max(...b);
    const lit = (r: number[]) => r.filter((v) => v >= 2).length;
    const moved = a.reduce((m, v, i) => Math.max(m, Math.abs(v - (b[i] ?? 0))), 0);
    console.log(
      `Relief_Highlight: eye A max ${maxA} steps over ${lit(a)} points, eye B max ${maxB} steps ` +
        `over ${lit(b)} points, largest change between the eyes ${moved} steps`,
    );
    expect(Math.max(maxA, maxB), "the highlight is drawn").toBeGreaterThanOrEqual(3);
    expect(moved, "the highlight moves with the camera").toBeGreaterThanOrEqual(3);

    const base = await reliefAt(poseA, points, 0);
    expect(Math.max(...base), "no highlight under Base_Lighting").toBe(0);

    // The Reduced_Detail_Mode: the Decoration layer turns the lighting terms off for the frame.
    decoration.object.visible = true;
    renderer.addLayer(decoration);
    renderer.setReducedDetail(true);
    try {
      const reduced = await reliefAt(poseB, points);
      expect(LIGHTING.uniforms.rwLighting.value).toBe(0);
      expect(Math.max(...reduced), "no highlight in the Reduced_Detail_Mode").toBe(0);
    } finally {
      renderer.setReducedDetail(false);
      renderer.removeLayer(decoration);
      decoration.object.visible = false;
      setLightingStrength(0);
    }
  }, 60_000);
});

// ---- The Rack_Core ------------------------------------------------------------------------------

const isMagenta = (c: Rgb) => c.r > 180 && c.b > 180 && c.g < 100;

describe("the Rack_Core (Req 38.2)", () => {
  it("hides what lies behind the Rack through the slot gaps", async () => {
    const n = rack.frontFace.normal;
    const core = rack.core;
    const frontZ = n.z > 0 ? core.max.z : core.min.z;
    const opening: Vec3[] = [];
    for (let x = core.min.x + 0.002; x < core.max.x; x += 0.005) {
      for (let y = core.min.y + 0.002; y < core.max.y; y += 0.005) opening.push(vec3(x, y, frontZ));
    }
    const middle = vec3((core.min.x + core.max.x) / 2, 0.8, frontZ);
    const right = placementOf(HOST).frontFace.right;
    const eyes = [
      add3(middle, scale3(n, 1.2)),
      add3(add3(middle, scale3(n, 1.0)), scale3(right, 0.8)),
      add3(add3(add3(middle, scale3(n, 1.0)), scale3(right, -0.8)), vec3(0, 0.6, 0)),
    ];
    wall.visible = true;
    try {
      for (const eye of eyes) {
        const at = lookAt(eye, middle);
        const project = projector(at);
        const pixels = opening.map(project).filter((p) => p !== undefined);
        // The control: without the Rack, the wall is seen at these points.
        staticHall.object.visible = false;
        equipment.object.visible = false;
        const bare = await draw(at, 0);
        staticHall.object.visible = true;
        equipment.object.visible = true;
        const seen = pixels.filter((p) => isMagenta(pixel(bare, p))).length;
        expect(seen / pixels.length, "the wall stands behind the opening").toBeGreaterThan(0.9);
        const frame = await draw(at, 0);
        const through = pixels.filter((p) => isMagenta(pixel(frame, p))).length;
        expect(
          through,
          `wall pixels through the Rack from (${eye.x.toFixed(2)}, ${eye.y.toFixed(2)}, ${eye.z.toFixed(2)})`,
        ).toBe(0);
      }

      // The 4 mm gap between the two units, head-on: the Rack_Core's own colour.
      const host = placementOf(HOST).box;
      const vm = placementOf(VM).box;
      const gapY = (Math.min(host.max.y, vm.max.y) + Math.max(host.min.y, vm.min.y)) / 2;
      expect(Math.abs(vm.min.y - host.max.y)).toBeCloseTo(0.004, 6);
      const expected = rgbOf(onScreenColour(HALL_COLOURS.rackCore, frontShade()));
      const gapReads: string[] = [];
      for (const dx of [-0.15, 0, 0.15]) {
        const point = vec3(middle.x + dx * right.x, gapY, frontZ);
        const at = lookAt(add3(point, scale3(n, 0.4)), point);
        const frame = await draw(at, 0);
        const px = projector(at)(point);
        if (px === undefined) throw new Error("The gap is not in view.");
        const got = pixel(frame, px);
        gapReads.push(`${hexOf(got)} (${steps(got, expected)} steps)`);
        expect.soft(steps(got, expected), `the gap at ${dx} m`).toBeLessThanOrEqual(1);
      }
      console.log(`Rack_Core in the slot gap: ${gapReads.join(", ")}, expected ${hexOf(expected)}`);
    } finally {
      wall.visible = false;
      staticHall.object.visible = true;
      equipment.object.visible = true;
    }
  }, 60_000);
});

// ---- The Mono atlas and the Mono metrics --------------------------------------------------------

describe("the Mono atlas mip levels 1 to 3 (Req 9.9)", () => {
  it("draws no ink of a neighbouring glyph", () => {
    expect(fonts.mono).toBe(MONO_FONT_STACK);
    const atlases = buildGlyphAtlases({ fontFamily: fonts.sans, monoFontFamily: fonts.mono });
    try {
      const { failures, noOwnInk, checked } = neighbourInk(inkContext(), "mono", atlases.mono);
      expect(checked).toBeGreaterThan(150);
      expect(noOwnInk, "Mono glyphs without ink at level 1").toEqual([]);
      expect(failures, "Mono glyphs with a neighbour's ink").toEqual([]);
    } finally {
      atlases.medium.dispose();
      atlases.bold.dispose();
      atlases.mono.dispose();
    }
  }, 120_000);
});

describe("the Mono table of font-metrics.ts against measureText", () => {
  it("matches the loaded IBM Plex Mono Medium within 0.5 percent", () => {
    expect(fonts.mono).toBe(MONO_FONT_STACK);
    expect(document.fonts.check(`500 16px "${MONO_FONT_FAMILY}"`)).toBe(true);
    const size = 200;
    const ctx = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    ctx.font = `500 ${size}px ${MONO_FONT_STACK}`;
    // Each character is its own glyph in the atlas, so no ligature may join two here.
    const spacing = 0.001;
    ctx.letterSpacing = `${spacing}px`;
    ctx.fontKerning = "none";
    const measure = (text: string) =>
      ctx.measureText(text).width - spacing * Array.from(text).length;
    const samples = [
      ...Array.from(ATLAS_CHARSET),
      "web-frontend-01",
      "vm-7f3a9c2e",
      "i-0abc123def4567890",
      "db-primary.eu-west-1",
      "Zürich-Ølstykke",
      "fi fl ff -> => !=",
    ];
    const mismatches: { text: string; table: number; measured: number }[] = [];
    for (const text of samples) {
      const table = plexMonoWidthEm(text) * size;
      const measured = measure(text);
      if (Math.abs(table - measured) > 0.005 * measured) {
        mismatches.push({
          text,
          table: Number(table.toFixed(2)),
          measured: Number(measured.toFixed(2)),
        });
      }
    }
    expect(
      mismatches.slice(0, 30),
      `${mismatches.length} of ${samples.length} strings differ`,
    ).toEqual([]);
  });
});
