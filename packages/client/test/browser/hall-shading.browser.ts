// The browser pixel read-back of the shading and the light (hall-polish tasks.md, task 17.1; design
// choices 1 and 8; "Browser and accessibility tests"; Requirement 6, criteria 2 to 5 and 7). It runs
// in headless Chromium through `vitest.browser.config.ts` (`npm run test:browser --workspace=
// @rackwalk/client`), because only a real WebGL 2 context runs the fragment shaders.
//
// The page holds one canvas with the real Hall_Renderer, the static hall, the Decoration, and the
// Equipment of a small fixed Data_Hall: one Row with one 20-slot Rack, two plain 4-slot units in
// Rack_Slots 9 to 16, and Blanking_Panels in the other Rack_Slots. The canvas context is created
// first with `preserveDrawingBuffer`, so the pixels of the last drawn frame can be read back; the
// Hall_Renderer then reuses that context. Each check sets the camera pose, draws one frame, and
// reads the pixels at the projections of known world points.
//
// - Base_Lighting: with the lighting terms at 0 (`setLightingStrength`) and the fog density at 0,
//   each sampled surface reads within one 8-bit step per channel of `onScreenColour` of its colour
//   and face: a Rack_Frame plinth front, both unit plates, a Blanking_Panel, a floor tile, a Cable_Tray
//   rail bottom, a Light_Fixture, and a Status_LED.
// - The lighting terms, at strength 1 and still without fog: the pools of light (6.2), the contact
//   shadows at a Rack and at a Cooling_Unit (6.3), the shadow bands between units (6.4), the glow of
//   a Status_LED near and far and of a Rack_Beacon light band (6.5), and the sheen (6.7). The camera
//   of each floor sample is placed so that the point's mirror toward the camera is at least 0.6 m
//   from every Light_Fixture centre line, so the sheen does not add to the pools and the shadows;
//   the contact shadow is divided by the pool of light at each point (`poolLight`), so the ratio is
//   the shadow alone.
//
// The Decoration layer is drawn but not added to the Hall_Renderer's layers, because its `update`
// sets the lighting strength every frame (the Reduced_Detail_Mode); this file sets it itself.
import type { EntityKey, RackId } from "@rackwalk/contract";
import { PerspectiveCamera, Vector3 } from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contrastRatio, parseHexColour, relativeLuminance } from "../../src/a11y/contrast.js";
import { COMPUTE_CLIENT_PART } from "../../src/extensions/compute/appearances.js";
import {
  furniturePositions,
  INDICATOR_OFFSET,
  PLATE_OFFSET,
} from "../../src/geometry/face-layout.js";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_RADIUS,
  BEACON_TOP_HEIGHT,
  type HallGeometry,
  LIGHT_FIXTURE_HEIGHT,
  type Pose,
  type RackPlacement,
} from "../../src/geometry/place-hall.js";
import {
  add3,
  type PlaneRect,
  type Rect,
  scale3,
  type Vec3,
  vec3,
  viewBasis,
} from "../../src/geometry/vec.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../../src/overlays/palette.js";
import { buildAppearanceRegistry } from "../../src/render-model/appearances.js";
import { FACE_WIDTH, faceDesignLayout } from "../../src/render-model/face-design.js";
import {
  FREE_RACK_OUTLINE_INSET,
  FREE_RACK_OUTLINE_WIDTH,
} from "../../src/render-model/floor-marks.js";
import { onScreenColour, type ShadedFace } from "../../src/render-model/shading.js";
import { blankingPanels, trayBoxes } from "../../src/render-model/static-hall.js";
import { hallCamera, threeCameraParams } from "../../src/renderer/camera.js";
import { DecorationLayer } from "../../src/renderer/decoration-layer.js";
import { EquipmentLayer } from "../../src/renderer/equipment-layer.js";
import { HallRenderer } from "../../src/renderer/hall-renderer.js";
import { LIGHTING, poolLight, setLightingStrength } from "../../src/renderer/lighting.js";
import { StaticHallLayer } from "../../src/renderer/static-hall.js";
import { CONTEXT_ATTRIBUTES } from "../../src/renderer/viewport.js";
import { fixedHall } from "../support/fixed-hall.js";

// ---- The Data_Hall and the renderer -------------------------------------------------------------

const UNIT_A = "c1:unit-a" as EntityKey;
const UNIT_B = "c1:unit-b" as EntityKey;
const RACK = "rack-1" as RackId;
const BLANK_SLOT = 3;
/** Odd, so a point that the camera looks at lands on the centre of a pixel. */
const WIDTH = 641;
const HEIGHT = 481;
/** The eye height of every floor sample; the sheen mirrors through it. */
const EYE = 1.6;
/** How far a floor point's mirror must stay from every Light_Fixture centre line: no sheen. */
const SHEEN_FREE = 0.6;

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
let pose: Pose = { position: vec3(0, EYE, 0), heading: 0, pitch: 0 };
let savedFogDensity = 0;
const disposers: (() => void)[] = [];

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Draws one frame at `at` with the lighting terms at `strength`. */
async function draw(at: Pose, strength: 0 | 1): Promise<void> {
  pose = at;
  setLightingStrength(strength);
  renderer.markDirty();
  await nextFrame();
  await nextFrame();
}

function lookAt(eye: Vec3, target: Vec3): Pose {
  const dx = target.x - eye.x;
  const dy = target.y - eye.y;
  const dz = target.z - eye.z;
  return { position: eye, heading: Math.atan2(dx, dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/** The drawing-buffer pixel (origin bottom left) of `point` in the current pose. */
function pixelOf(point: Vec3): [number, number] {
  const p = threeCameraParams(hallCamera(pose, canvas.width / canvas.height, geometry.bounds));
  const camera = new PerspectiveCamera(p.fov, p.aspect, p.near, p.far);
  camera.position.set(p.position.x, p.position.y, p.position.z);
  camera.rotation.order = "YXZ";
  camera.rotation.set(p.pitch, p.yaw, 0);
  camera.updateMatrixWorld();
  const v = new Vector3(point.x, point.y, point.z).project(camera);
  return [Math.floor(((v.x + 1) / 2) * canvas.width), Math.floor(((v.y + 1) / 2) * canvas.height)];
}

function read(point: Vec3): Rgb {
  const [x, y] = pixelOf(point);
  const out = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return { r: out[0] ?? 0, g: out[1] ?? 0, b: out[2] ?? 0 };
}

function hexOf(c: Rgb): string {
  return `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function lum(c: Rgb): number {
  return relativeLuminance(hexOf(c));
}

function steps(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

function onFace(face: PlaneRect, u: number, v: number, offset: number): Vec3 {
  return add3(
    add3(add3(face.center, scale3(face.right, u)), scale3(face.up, v)),
    scale3(face.normal, offset),
  );
}

/** The distance in the floor plane from `p` to the nearest Light_Fixture centre line. */
function fixtureDistance(p: { x: number; z: number }): number {
  let best = Number.POSITIVE_INFINITY;
  for (const { from, to } of geometry.decoration.lightFixtures) {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len2 = dx * dx + dz * dz;
    const s =
      len2 > 0 ? Math.min(1, Math.max(0, ((p.x - from.x) * dx + (p.z - from.z) * dz) / len2)) : 0;
    best = Math.min(best, Math.hypot(p.x - from.x - s * dx, p.z - from.z - s * dz));
  }
  return best;
}

function inside(r: Rect, x: number, z: number, margin: number): boolean {
  return x > r.minX - margin && x < r.maxX + margin && z > r.minZ - margin && z < r.maxZ + margin;
}

/**
 * An eye at `EYE` for looking at the floor point `p`, offset from it along the horizontal `axis`
 * by one of a few distances, such that the mirror of `p` toward the eye is `SHEEN_FREE` from every
 * Light_Fixture line and the eye stands on open floor.
 */
function sheenFreeEye(p: Vec3, axis: { x: number; z: number }): Vec3 {
  const k = LIGHT_FIXTURE_HEIGHT / EYE;
  const footprints = [
    ...[...geometry.racks.values()].map((r) => r.footprint),
    ...geometry.decoration.coolingUnits.map(({ box }) => ({
      minX: box.min.x,
      minZ: box.min.z,
      maxX: box.max.x,
      maxZ: box.max.z,
    })),
  ];
  for (const o of [1, -1, 0.5, -0.5, 1.5, -1.5, 0.75, -0.75]) {
    const eye = vec3(p.x + axis.x * o, EYE, p.z + axis.z * o);
    if (!inside(geometry.bounds, eye.x, eye.z, -0.1)) continue;
    if (footprints.some((f) => inside(f, eye.x, eye.z, 0.1))) continue;
    const mirror = { x: p.x + (p.x - eye.x) * k, z: p.z + (p.z - eye.z) * k };
    if (fixtureDistance(mirror) >= SHEEN_FREE) return eye;
  }
  throw new Error(`No sheen-free eye for the floor point (${p.x}, ${p.z}).`);
}

/** The distance from `v` to the nearest floor tile joint along one floor axis. */
function jointDistance(v: number, origin: number): number {
  const t = (v - origin) / geometry.decoration.floor.tileSize;
  return Math.abs(t - Math.round(t)) * geometry.decoration.floor.tileSize;
}

/**
 * Whether `p` lies within 5 mm of the outline band of a Free_Rack_Position, the band
 * `FREE_RACK_OUTLINE_WIDTH` wide at `FREE_RACK_OUTLINE_INSET` inside its footprint edge.
 */
function onFreeRackOutline(p: { x: number; z: number }): boolean {
  const margin = 0.005;
  return geometry.decoration.freeRackPositions.some(({ footprint: f }) => {
    if (!inside(f, p.x, p.z, margin)) return false;
    const toEdge = Math.min(p.x - f.minX, f.maxX - p.x, p.z - f.minZ, f.maxZ - p.z);
    return (
      toEdge > FREE_RACK_OUTLINE_INSET - margin &&
      toEdge < FREE_RACK_OUTLINE_INSET + FREE_RACK_OUTLINE_WIDTH + margin
    );
  });
}

function tileCentre(v: number, origin: number): number {
  const s = geometry.decoration.floor.tileSize;
  return origin + (Math.floor((v - origin) / s) + 0.5) * s;
}

/** The floor's relative luminance at `p`, seen from a sheen-free eye along `axis`. */
async function floorLuminance(p: Vec3, axis: { x: number; z: number }): Promise<number> {
  await draw(lookAt(sheenFreeEye(p, axis), p), 1);
  return lum(read(p));
}

beforeAll(() => {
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

  // The lighting does not depend on the aisle, but the sample places do: the far Status_LED eye
  // stands 2.5 m out from the Rack front, and the sheen eye 3.0 to 3.6 m from the front
  // Light_Fixture line, clear of the next line. At the default 2.0-metre aisle (task 70.1) the
  // first is behind the wall and the second under the next line, so the hall keeps 3.0 metres.
  const hall = fixedHall(
    [
      {
        id: "row-1",
        racks: [
          {
            id: RACK,
            position: 1,
            slotCount: 20,
            placements: [
              [UNIT_A, 9, 4],
              [UNIT_B, 13, 4],
            ],
          },
        ],
      },
    ],
    { options: { aisleWidth: 3 } },
  );
  geometry = hall.geometry;
  const placed = geometry.racks.get(RACK);
  if (placed === undefined) throw new Error("The Rack was not placed.");
  rack = placed;
  const { state } = hall;
  state.health.equipment = {
    [UNIT_A]: { state: "Healthy", reason: { inputs: [] } },
    [UNIT_B]: { state: "Healthy", reason: { inputs: [] } },
  } as typeof state.health.equipment;

  renderer = new HallRenderer({
    canvas,
    pose: () => pose,
    hallBounds: () => geometry.bounds,
    onLowFrameRate: () => {},
  });
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
  const staticHall = new StaticHallLayer({
    scene: renderer.scene,
    glyphs: renderer.atlases,
    reducedMotion: () => true,
    registry,
    declarations: () => [],
  });
  staticHall.setHall(geometry, state);
  const decoration = new DecorationLayer({ scene: renderer.scene, glyphs: renderer.atlases });
  decoration.setHall(geometry);
  const equipment = new EquipmentLayer({
    scene: renderer.scene,
    glyphs: renderer.glyphs,
    registry,
    threeParts: [],
    reducedMotion: () => true,
  });
  equipment.setHall({ state, geometry, declarations: [] });
  renderer.addLayer(staticHall);
  renderer.addLayer(equipment);
  disposers.push(() => decoration.dispose());

  savedFogDensity = LIGHTING.uniforms.rwFogDensity.value;
  LIGHTING.uniforms.rwFogDensity.value = 0;
  renderer.start();
});

afterAll(() => {
  LIGHTING.uniforms.rwFogDensity.value = savedFogDensity;
  setLightingStrength(1);
  for (const dispose of disposers.splice(0)) dispose();
  renderer?.dispose();
  canvas?.remove();
});

// ---- Shared places ------------------------------------------------------------------------------

function frontNormal(): Vec3 {
  return rack.frontFace.normal;
}

function rackCentreX(): number {
  return (rack.footprint.minX + rack.footprint.maxX) / 2;
}

function rowCentreZ(): number {
  return (rack.footprint.minZ + rack.footprint.maxZ) / 2;
}

/**
 * The Status_LED of a plain unit's front face: its centre u and its height, in metres. Since the
 * Face_Designs (hall-polish task 60.2) the front Status_LED stands in the Control_Zone of
 * `faceDesignLayout`, not at `furniturePositions().ledU`, which the rear face keeps.
 */
function statusLedOf(face: PlaneRect): { ledU: number; size: number } {
  const { statusLed } = faceDesignLayout(face.height, {
    lowerLine: { kind: "none" },
    kindTag: false,
    powerButton: false,
    typeAccent: false,
    patternDetails: [],
  });
  const k = face.width / FACE_WIDTH;
  return { ledU: ((statusLed.x0 + statusLed.x1) / 2) * k, size: statusLed.y1 - statusLed.y0 };
}

function faceOf(key: EntityKey): PlaneRect {
  const equipment = geometry.equipment.get(key);
  if (equipment === undefined) throw new Error(`No Equipment ${key}.`);
  return equipment.frontFace;
}

/** The Light_Fixture lines along x, by their z: the front one and the nearest one past the Row. */
function fixtureLines(): { front: number; other: number } {
  const n = frontNormal().z;
  const lines = geometry.decoration.lightFixtures
    .filter((f) => f.from.z === f.to.z)
    .map((f) => f.from.z);
  const frontZ = rack.frontFace.center.z;
  const front = lines
    .filter((z) => Math.sign(z - frontZ) === Math.sign(n))
    .sort((a, b) => Math.abs(a - frontZ) - Math.abs(b - frontZ))[0];
  const other = lines
    .filter((z) => Math.sign(z - frontZ) !== Math.sign(n))
    .sort((a, b) => Math.abs(a - frontZ) - Math.abs(b - frontZ))[0];
  if (front === undefined || other === undefined) throw new Error("Expected two fixture lines.");
  return { front, other };
}

/** The tile-centre x in the end aisle at the start of the Row, 1.5 m out from the Cooling_Unit. */
function endAisleX(): number {
  const unit = geometry.decoration.coolingUnits.find((u) => u.end === "start");
  if (unit === undefined) throw new Error("No Cooling_Unit at the Row start.");
  return tileCentre(unit.box.min.x - 1.5, geometry.decoration.floor.rect.minX);
}

// ---- Base_Lighting -------------------------------------------------------------------------------

describe("the fragment shaders give onScreenColour under Base_Lighting", () => {
  it("reads every sampled surface within one 8-bit step", async () => {
    const n = frontNormal();
    const front: ShadedFace = n.z > 0 ? "pz" : "nz";
    const cx = rackCentreX();
    const floorRect = geometry.decoration.floor.rect;
    const samples: { name: string; point: Vec3; eye: Vec3; colour: string; face: ShadedFace }[] =
      [];

    const plinth = rack.frame.plinth;
    const plinthZ = n.z > 0 ? plinth.max.z : plinth.min.z;
    const plinthPoint = vec3(cx + 0.15, (plinth.min.y + plinth.max.y) / 2, plinthZ);
    samples.push({
      name: "Rack_Frame plinth front",
      point: plinthPoint,
      eye: vec3(plinthPoint.x, 1.0, plinthZ + n.z * 1.0),
      colour: HALL_COLOURS.rackFrame,
      face: front,
    });

    const panels = blankingPanels(rack);
    const panel = panels[rack.blankingSlots.indexOf(BLANK_SLOT)];
    if (panel === undefined) throw new Error("No Blanking_Panel in the empty Rack_Slot.");
    const panelPoint = vec3(
      panel.center.x + 0.1,
      panel.center.y,
      panel.center.z + (n.z * panel.size.z) / 2,
    );
    samples.push({
      name: "Blanking_Panel front",
      point: panelPoint,
      eye: vec3(panelPoint.x, 1.0, panelPoint.z + n.z * 1.0),
      colour: HALL_COLOURS.blankingPanel,
      face: front,
    });

    for (const [key, colour, name] of [
      [UNIT_A, HALL_COLOURS.unitFacePlain, "first unit plate"],
      [UNIT_B, HALL_COLOURS.unitFacePlainAlternate, "second unit plate"],
    ] as const) {
      const face = faceOf(key);
      const point = onFace(face, -0.09, 0, PLATE_OFFSET);
      samples.push({
        name,
        point,
        eye: add3(point, scale3(face.normal, 0.5)),
        colour,
        face: front,
      });
    }

    const floorPoint = vec3(endAisleX(), 0, tileCentre(rowCentreZ(), floorRect.minZ));
    samples.push({
      name: "floor tile",
      point: floorPoint,
      eye: vec3(floorPoint.x, EYE, floorPoint.z + 1.0),
      colour: HALL_COLOURS.floorTile,
      face: "py",
    });

    const tray = geometry.cableTrays.find((t) => t.kind === "row");
    const rail = tray === undefined ? undefined : trayBoxes(tray)[0];
    if (rail === undefined) throw new Error("No Cable_Tray rail.");
    const railPoint = vec3(cx + 0.2, rail.center.y - rail.size.y / 2, rail.center.z);
    const away = Math.sign(rail.center.z - rowCentreZ()) || 1;
    samples.push({
      name: "Cable_Tray rail bottom",
      point: railPoint,
      eye: vec3(railPoint.x, 2.2, railPoint.z + away * 0.3),
      colour: HALL_COLOURS.cableTray,
      face: "ny",
    });

    const { front: lineZ } = fixtureLines();
    const fixturePoint = vec3(cx, LIGHT_FIXTURE_HEIGHT, lineZ);
    samples.push({
      name: "Light_Fixture",
      point: fixturePoint,
      eye: vec3(cx, EYE, lineZ + n.z * 0.6),
      colour: HALL_COLOURS.lightFixture,
      face: "emissive",
    });

    const faceA = faceOf(UNIT_A);
    const { ledU } = statusLedOf(faceA);
    const ledPoint = onFace(faceA, ledU, 0, INDICATOR_OFFSET);
    samples.push({
      name: "Status_LED (Healthy)",
      point: ledPoint,
      eye: add3(ledPoint, scale3(faceA.normal, 0.3)),
      colour: HEALTH_COLOURS.Healthy,
      face: "emissive",
    });

    const off: string[] = [];
    const table: string[] = [];
    for (const s of samples) {
      await draw(lookAt(s.eye, s.point), 0);
      const got = read(s.point);
      const expected = onScreenColour(s.colour, s.face);
      const e = parseHexColour(expected);
      const d = steps(got, e);
      table.push(`${s.name}: read ${hexOf(got)}, onScreenColour ${expected}, ${d} step(s)`);
      if (d > 1) off.push(table.at(-1) ?? "");
    }
    console.log(`Base_Lighting samples:\n${table.join("\n")}`);
    expect(off).toEqual([]);
  });
});

// ---- Requirement 6 ------------------------------------------------------------------------------

describe("the light and grounding of Requirement 6", () => {
  it("draws a pool of light below each Light_Fixture, contrast ≥ 1.25, gradient ≤ 2 %/cm (6.2)", async () => {
    const { front, other } = fixtureLines();
    const dir = Math.sign(other - front);
    const half = Math.abs(other - front) / 2;
    const x = endAisleX();
    const minZ = geometry.decoration.floor.rect.minZ;
    const axis = { x: 0, z: dir };
    const points: { s: number; L: number; hex: string }[] = [];
    for (let i = 0; i <= Math.round(half / 0.1); i += 1) {
      let s = Math.min(i * 0.1, half);
      if (jointDistance(front + dir * s, minZ) < 0.02) s += i === 0 ? 0 : -0.03;
      const p = vec3(x, 0, front + dir * s);
      await draw(lookAt(sheenFreeEye(p, axis), p), 1);
      const c = read(p);
      points.push({ s, L: lum(c), hex: hexOf(c) });
    }
    const lit = points[0];
    const mid = points.at(-1);
    if (lit === undefined || mid === undefined) throw new Error("No pool samples.");
    const contrast = contrastRatio(lit.hex, mid.hex);
    let steepest = 0;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      if (a === undefined || b === undefined) continue;
      const cm = Math.abs(b.s - a.s) * 100;
      steepest = Math.max(steepest, Math.abs(b.L - a.L) / Math.min(a.L, b.L) / cm);
    }
    console.log(
      `Pool: contrast ${contrast.toFixed(3)} (${lit.hex} below the line, ${mid.hex} midway), ` +
        `steepest ${(steepest * 100).toFixed(2)} %/cm`,
    );
    expect.soft(contrast).toBeGreaterThanOrEqual(1.25);
    expect.soft(steepest).toBeLessThanOrEqual(0.02);
  });

  it("darkens the floor next to each footprint to ≤ 70 % at the edge, full at 0.3 m (6.3)", async () => {
    const n = frontNormal();
    const floorRect = geometry.decoration.floor.rect;
    const unit = geometry.decoration.coolingUnits.find((u) => u.end === "start");
    if (unit === undefined) throw new Error("No Cooling_Unit at the Row start.");
    const edges = [
      {
        name: "Rack front",
        at: (sd: number) =>
          vec3(tileCentre(rackCentreX(), floorRect.minX), 0, rack.frontFace.center.z + n.z * sd),
        axis: { x: 0, z: n.z },
      },
      {
        name: "Cooling_Unit end",
        at: (sd: number) => vec3(unit.box.min.x - sd, 0, tileCentre(rowCentreZ(), floorRect.minZ)),
        axis: { x: -1, z: 0 },
      },
    ];
    const distances = [0.012, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5];
    for (const edge of edges) {
      const shadow: { sd: number; c: number }[] = [];
      for (const sd of distances) {
        const p = edge.at(sd);
        if (
          jointDistance(p.x, floorRect.minX) < 0.01 ||
          jointDistance(p.z, floorRect.minZ) < 0.01
        ) {
          if (sd > 0.02) continue;
        }
        // The outline band of a Free_Rack_Position (Requirement 44) has its own tone, as a tile
        // joint does, so a sample on it does not measure the contact shadow.
        if (onFreeRackOutline(p)) continue;
        const L = await floorLuminance(p, edge.axis);
        shadow.push({ sd, c: L / poolLight(fixtureDistance(p)) });
      }
      const far = shadow.at(-1)?.c ?? 1;
      const ratios = shadow.map(({ sd, c }) => ({ sd, ratio: c / far }));
      console.log(
        `Contact shadow, ${edge.name}: ${ratios.map((r) => `${r.sd} m ${r.ratio.toFixed(3)}`).join(", ")}`,
      );
      const atEdge = ratios[0]?.ratio ?? 1;
      expect.soft(atEdge, `${edge.name} at the edge`).toBeLessThanOrEqual(0.7);
      for (const r of ratios.filter((q) => q.sd >= 0.3)) {
        expect.soft(r.ratio, `${edge.name} at ${r.sd} m`).toBeGreaterThanOrEqual(0.95);
      }
      for (let i = 1; i < ratios.length; i += 1) {
        const a = ratios[i - 1]?.ratio ?? 0;
        const b = ratios[i]?.ratio ?? 0;
        expect
          .soft(b, `${edge.name} rises outward at ${ratios[i]?.sd} m`)
          .toBeGreaterThanOrEqual(a - 0.03);
      }
    }
  });

  it("darkens ≥ 3 mm along the top and bottom edge of each Equipment face to ≤ 80 % (6.4)", async () => {
    for (const key of [UNIT_A, UNIT_B]) {
      const face = faceOf(key);
      const { plateHeight } = furniturePositions(face.width, face.height);
      for (const edge of [1, -1]) {
        const at = (mm: number) =>
          onFace(face, -0.09, edge * (plateHeight / 2 - mm / 1000), PLATE_OFFSET);
        const aim = at(5);
        await draw(lookAt(add3(aim, scale3(face.normal, 0.2)), aim), 1);
        const full = lum(read(at(15)));
        const band = [0.75, 1.5, 2.25, 2.9].map((mm) => ({ mm, share: lum(read(at(mm))) / full }));
        console.log(
          `Unit shadow, ${key} ${edge > 0 ? "top" : "bottom"}: ` +
            band.map((b) => `${b.mm} mm ${b.share.toFixed(3)}`).join(", "),
        );
        for (const b of band) {
          expect
            .soft(b.share, `${key} ${edge > 0 ? "top" : "bottom"} at ${b.mm} mm`)
            .toBeLessThanOrEqual(0.8);
        }
      }
    }
  });

  it("glows around a lit Status_LED to 1.5 times its size and ≥ 2 px, falling to 0 (6.5)", async () => {
    const face = faceOf(UNIT_A);
    const { ledU, size } = statusLedOf(face);
    const centre = onFace(face, ledU, 0, INDICATOR_OFFSET);
    const above = (d: number) => add3(centre, scale3(face.up, size / 2 + d));

    // Near: the glow reaches 0.25 of the LED's size beyond each edge, 1.5 times its size in all.
    const margin = 0.25 * size;
    const near = lookAt(add3(centre, scale3(face.normal, 0.2)), centre);
    const ks = [0.1, 0.5, 0.8, 1.3, 2];
    await draw(near, 1);
    const on = ks.map((k) => read(above(k * margin)));
    await draw(near, 0);
    const off = ks.map((k) => read(above(k * margin)));
    const added = ks.map((k, i) => ({
      k,
      added: lum(on[i] as Rgb) - lum(off[i] as Rgb),
      steps: steps(on[i] as Rgb, off[i] as Rgb),
    }));
    console.log(
      `LED glow near: ${added.map((a) => `${a.k}×margin +${a.added.toFixed(4)} (${a.steps} steps)`).join(", ")}`,
    );
    const [a01, a05, a08, a13, a20] = added;
    expect.soft(a01?.added ?? 0).toBeGreaterThan(a05?.added ?? 0);
    expect.soft(a05?.added ?? 0).toBeGreaterThan(a08?.added ?? 0);
    expect.soft(a08?.steps ?? 0).toBeGreaterThanOrEqual(1);
    expect.soft(a13?.steps ?? 9).toBeLessThanOrEqual(1);
    expect.soft(a20?.steps ?? 9).toBeLessThanOrEqual(1);

    // Far: 0.25 of the size is under a pixel, and the glow still reaches 2 px beyond the edge.
    const distance = 2.5;
    const pixel = (2 * Math.tan(Math.PI / 6) * distance) / canvas.height;
    const eye = add3(centre, scale3(face.normal, distance));
    const twoPx = above(2 * pixel);
    const farPx = above(3.5 * pixel);
    await draw(lookAt(eye, twoPx), 1);
    const on2 = read(twoPx);
    const on35 = read(farPx);
    await draw(lookAt(eye, twoPx), 0);
    const off2 = read(twoPx);
    const off35 = read(farPx);
    const gain = on2.r - off2.r + on2.g - off2.g + on2.b - off2.b;
    console.log(
      `LED glow far (${distance} m, ${(pixel * 1000).toFixed(1)} mm/px): 2 px ${hexOf(off2)} -> ${hexOf(on2)}, ` +
        `3.5 px ${hexOf(off35)} -> ${hexOf(on35)}`,
    );
    expect.soft(gain, "the glow 2 px beyond the edge").toBeGreaterThanOrEqual(2);
    expect.soft(steps(on35, off35), "no glow 3.5 px beyond the edge").toBeLessThanOrEqual(1);
  });

  it("glows around a lit Rack_Beacon light band, falling to 0 at 1.5 times its size (6.5)", async () => {
    const n = frontNormal();
    const centre = vec3(
      rack.beacon.x,
      (BEACON_BAND_BOTTOM_HEIGHT + BEACON_TOP_HEIGHT) / 2,
      rack.beacon.z,
    );
    const at = lookAt(add3(centre, scale3(vec3(0, 0, n.z), 1.5)), centre);
    const { right } = viewBasis(at.heading, 0);
    const margin = 0.5 * BEACON_RADIUS;
    const ks = [0.15, 0.5, 0.85, 1.3];
    const point = (k: number) => add3(centre, scale3(right, BEACON_RADIUS + k * margin));
    await draw(at, 1);
    const on = ks.map((k) => read(point(k)));
    await draw(at, 0);
    const off = ks.map((k) => read(point(k)));
    const added = ks.map((k, i) => ({
      k,
      added: lum(on[i] as Rgb) - lum(off[i] as Rgb),
      steps: steps(on[i] as Rgb, off[i] as Rgb),
    }));
    console.log(
      `Beacon glow: ${added.map((a) => `${a.k}×margin +${a.added.toFixed(4)} (${a.steps} steps)`).join(", ")}`,
    );
    const [b015, b05, b085, b13] = added;
    expect.soft(b015?.added ?? 0).toBeGreaterThan(b05?.added ?? 0);
    expect.soft(b05?.added ?? 0).toBeGreaterThan(b085?.added ?? 0);
    expect.soft(b085?.steps ?? 0).toBeGreaterThanOrEqual(1);
    expect.soft(b13?.steps ?? 9).toBeLessThanOrEqual(1);
  });

  it("adds a sheen of ≥ 10 % on the mirror line of a Light_Fixture (6.7)", async () => {
    const { front, other } = fixtureLines();
    const dir = Math.sign(other - front);
    const x = endAisleX();
    const minZ = geometry.decoration.floor.rect.minZ;
    const tile = geometry.decoration.floor.tileSize;
    const k = LIGHT_FIXTURE_HEIGHT / EYE;
    for (let c = 3.0; c < 3.6; c += 0.1) {
      const eyeZ = front + dir * c;
      const z = (front + k * eyeZ) / (1 + k);
      if (jointDistance(z, minZ) < 0.03) continue;
      const tileIndex = Math.floor((z - minZ) / tile);
      const offZ = [z + 0.15, z - 0.15].find(
        (v) => Math.floor((v - minZ) / tile) === tileIndex && jointDistance(v, minZ) >= 0.03,
      );
      if (offZ === undefined) continue;
      const onLine = vec3(x, 0, z);
      const offLine = vec3(x, 0, offZ);
      await draw(lookAt(vec3(x, EYE, eyeZ), onLine), 1);
      const lOn = lum(read(onLine));
      const lOff = lum(read(offLine));
      console.log(
        `Sheen: ${(lOn / lOff).toFixed(3)} on the mirror line over off it (eye ${c.toFixed(1)} m)`,
      );
      expect(lOn / lOff).toBeGreaterThanOrEqual(1.1);
      return;
    }
    throw new Error("No mirror point clear of the tile joints.");
  });
});
