// Pixel read-back checks of the Link shading, the pattern coverage, and the steadiness (hall-polish
// tasks.md, task 17.2; Requirement 8, criterion 6; Requirement 9, criteria 9 and 10). It runs in
// headless Chromium through `vitest.browser.config.ts`
// (`npm run test:browser --workspace=@rackwalk/client`).
//
// Each check draws the real material of the item, the Link layer's ribbon (`LinkLayer`), the
// VM_Server's vent slits on the `server` face (`createServerFaceMaterial`), the floor of the Decoration layer
// (`DecorationLayer`), and the label quads (`TextQuads`), into a render target like the
// Hall_Renderer's: 4× multisampled, sRGB, so blending happens on linear colour. An orthographic
// camera looking straight at the item maps each pixel to a known patch of the item, so the
// expected pixel values follow from the item's geometry. The fog is set to 0 and the lighting
// terms are off, so the pixels hold the shader's own colours.
//
// The checks:
// - The edge pixels of a Link 3 and 9 pixels wide have 55 to 80 percent of the centre's luminance
//   (Req 8.6; `linkShade`, `LINK_SHADE`).
// - Vent slits narrower than a pixel show the average of their two colours, and
//   each pixel at a floor tile joint narrower than a pixel shows the tile colour mixed with the
//   joint colour by the joint's share of the pixel (Req 9.9).
// - Camera moves of 1/16 pixel, eight in a row, change no pixel of a label, of the vent slits, of a
//   dashed Link, or of the floor tile joints by more than 10 percent of the difference in relative
//   luminance between the item's two colours (Req 9.10). The pixels checked are those of the item's
//   pattern: for the band and the Link, pixels at least 2 pixels inside the item's outline, whose
//   silhouette against what lies behind it is the render target's multisampling.
import type { DataHall } from "@rackwalk/contract";
import {
  Color,
  Group,
  InstancedBufferAttribute,
  type InstancedBufferGeometry,
  InstancedMesh,
  type InterleavedBufferAttribute,
  LinearSRGBColorSpace,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VM_VENT_SLITS } from "../../src/extensions/compute/appearances.js";
import { createServerFaceMaterial } from "../../src/extensions/compute/three-appearances.js";
import { PLATE_SIDE_INSET, PLATE_VERTICAL_GAP } from "../../src/geometry/face-layout.js";
import { FLOOR_JOINT_WIDTH, FLOOR_TILE_SIZE, placeHall } from "../../src/geometry/place-hall.js";
import {
  LINK_HEALTH_PATTERNS,
  LINK_SEGMENT_STRIDE,
  type LinkPattern,
  SEGMENT_OFFSETS,
} from "../../src/render-model/link-instances.js";
import {
  DecorationLayer,
  FLOOR_JOINT_SHADE,
  floorTileInstances,
} from "../../src/renderer/decoration-layer.js";
import { FEATURE_SLOT_DUTY } from "../../src/renderer/face-shapes.js";
import { buildGlyphAtlas, buildGlyphAtlases, TextQuads } from "../../src/renderer/glyph-atlas.js";
import { srgbHexToLinear } from "../../src/renderer/glyph-layout.js";
import { LIGHTING, setLightingStrength } from "../../src/renderer/lighting.js";
import { LinkLayer } from "../../src/renderer/link-layer.js";

// ---- The drawing stand ---------------------------------------------------------------------------

const W = 256;
const H = 128;
type Rgb = readonly [number, number, number];

let renderer: WebGLRenderer;
let target: WebGLRenderTarget;
let savedFog = 0;

beforeAll(() => {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  document.body.append(canvas);
  renderer = new WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 1);
  // As the Hall_Renderer's render target (`hall-renderer.ts`, `targetSamples`).
  target = new WebGLRenderTarget(W, H, {
    samples: 4,
    colorSpace: SRGBColorSpace,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  savedFog = LIGHTING.uniforms.rwFogDensity.value;
  LIGHTING.uniforms.rwFogDensity.value = 0;
  setLightingStrength(0);
});

afterAll(() => {
  LIGHTING.uniforms.rwFogDensity.value = savedFog;
  setLightingStrength(1);
  target.dispose();
  renderer.dispose();
  renderer.domElement.remove();
});

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Relative luminance of each pixel, row 0 at the bottom, as `Float64Array` of W × H. */
type Frame = Float64Array;

function draw(scene: Scene, camera: OrthographicCamera): Frame {
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const bytes = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(target, 0, 0, W, H, bytes);
  const out = new Float64Array(W * H);
  for (let p = 0; p < W * H; p++) {
    out[p] = luminance([
      toLinear((bytes[p * 4] ?? 0) / 255),
      toLinear((bytes[p * 4 + 1] ?? 0) / 255),
      toLinear((bytes[p * 4 + 2] ?? 0) / 255),
    ]);
  }
  return out;
}

const at = (frame: Frame, i: number, j: number): number => frame[j * W + i] ?? Number.NaN;

/**
 * An orthographic camera of `q` metres per pixel looking at `centre` along `-normalAxis`, with the
 * pixel grid's centre at `centre` shifted by `shift` pixels along the screen's x and y.
 */
function frontCamera(q: number, centre: Vector3, shift: readonly [number, number] = [0, 0]) {
  const camera = new OrthographicCamera(
    (-W / 2) * q,
    (W / 2) * q,
    (H / 2) * q,
    (-H / 2) * q,
    0.1,
    50,
  );
  camera.position.set(centre.x + shift[0] * q, centre.y + shift[1] * q, centre.z + 10);
  camera.lookAt(camera.position.x, camera.position.y, centre.z);
  camera.updateMatrixWorld();
  return camera;
}

function floorCamera(q: number, x: number, z: number, shift = 0) {
  const camera = new OrthographicCamera(
    (-W / 2) * q,
    (W / 2) * q,
    (H / 2) * q,
    (-H / 2) * q,
    0.1,
    50,
  );
  camera.up.set(0, 0, -1);
  camera.position.set(x + shift * q, 2, z);
  camera.lookAt(x + shift * q, 0, z);
  camera.updateMatrixWorld();
  return camera;
}

/** The camera shifts of the steadiness checks: eight moves of 1/16 pixel along x. */
const SHIFTS = Array.from({ length: 9 }, (_, k) => k / 16);

/** The largest change of one pixel between consecutive frames, among the pixels `inside` keeps. */
function largestChange(frames: readonly Frame[], inside: (i: number, j: number) => boolean) {
  let worst = { change: 0, i: -1, j: -1, step: -1 };
  for (let k = 1; k < frames.length; k++) {
    const a = frames[k - 1] as Frame;
    const b = frames[k] as Frame;
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        if (!inside(i, j)) continue;
        const change = Math.abs(at(b, i, j) - at(a, i, j));
        if (change > worst.change) worst = { change, i, j, step: k };
      }
    }
  }
  return worst;
}

function plate(colour: Rgb, width: number, height: number): Mesh {
  const material = new MeshBasicMaterial({
    color: new Color().setRGB(colour[0], colour[1], colour[2], LinearSRGBColorSpace),
  });
  return new Mesh(new PlaneGeometry(width, height), material);
}

function disposeTree(root: Object3D): void {
  root.traverse((object) => {
    const mesh = object as Partial<Mesh>;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) for (const m of material) m.dispose();
    else material?.dispose();
  });
}

// ---- Links --------------------------------------------------------------------------------------

const LINK_COLOUR: Rgb = [0.85, 0.45, 0.12];

function shortestDash(pattern: LinkPattern): number {
  const parts = pattern.dashes.filter((d) => d > 0);
  return pattern.dashes[1] === 0 && pattern.dashes[3] === 0 ? 0 : Math.min(...parts);
}

/** A Link layer whose one segment runs along x at y = 0, `widthPixels` wide at `q` m per pixel. */
function linkLayer(q: number, widthPixels: number, pattern: LinkPattern): LinkLayer {
  const layer = new LinkLayer({ parent: new Group(), source: () => null });
  const mesh = layer.object.children[0] as Mesh;
  const geometry = mesh.geometry as InstancedBufferGeometry;
  const buffer = (geometry.getAttribute("segStart") as InterleavedBufferAttribute).data;
  const array = buffer.array as Float32Array;
  const o = SEGMENT_OFFSETS;
  array.fill(0, 0, LINK_SEGMENT_STRIDE);
  array.set([-2, 0, 0], o.start);
  array.set([2, 0, 0], o.end);
  array.set(LINK_COLOUR, o.color);
  array[o.pattern] = pattern.index;
  array.set([0, 4], o.along);
  array[o.width] = widthPixels * q;
  array[o.minPixels] = 1.5;
  array[o.dashed] = 0;
  array[o.tier] = 0;
  array[o.shortest] = shortestDash(pattern);
  buffer.needsUpdate = true;
  geometry.instanceCount = 1;
  return layer;
}

function linkScene(layer: LinkLayer): Scene {
  const scene = new Scene();
  scene.add(layer.object);
  return scene;
}

describe("the shading across a Link (Req 8.6)", () => {
  for (const width of [3, 9]) {
    it(`gives the edge of a Link ${width} px wide 55 to 80 percent of the centre's luminance`, () => {
      const q = 0.002;
      const layer = linkLayer(q, width, LINK_HEALTH_PATTERNS.Healthy);
      // Row H/2 has its centre on y = 0, so the Link's edges lie on pixel boundaries.
      const frame = draw(linkScene(layer), frontCamera(q, new Vector3(0, -0.5 * q, 0)));
      const half = (width - 1) / 2;
      const ratios: number[] = [];
      for (let i = 20; i < W - 20; i += 17) {
        const centre = at(frame, i, H / 2);
        expect(centre, `column ${i}`).toBeGreaterThan(0.05);
        for (const edge of [H / 2 - half, H / 2 + half]) ratios.push(at(frame, i, edge) / centre);
        // Nothing of the Link beyond its width.
        expect(at(frame, i, H / 2 + half + 1)).toBeLessThan(0.001);
      }
      const low = Math.min(...ratios);
      const high = Math.max(...ratios);
      expect(low, `edge/centre ratios ${low.toFixed(3)}–${high.toFixed(3)}`).toBeGreaterThanOrEqual(
        0.55,
      );
      expect(high, `edge/centre ratios ${low.toFixed(3)}–${high.toFixed(3)}`).toBeLessThanOrEqual(
        0.8,
      );
      layer.dispose();
    });
  }
});

describe("steadiness of a Link pattern (Req 9.10)", () => {
  it("changes no pixel of a dashed Link by more than 10 % on moves of 1/16 px", () => {
    const q = 0.002;
    const width = 9;
    const layer = linkLayer(q, width, LINK_HEALTH_PATTERNS.Degraded);
    const scene = linkScene(layer);
    const centre = new Vector3(0.0123, -0.5 * q, 0);
    const frames = SHIFTS.map((s) => draw(scene, frontCamera(q, centre, [s, 0])));
    const contrast = luminance(LINK_COLOUR);
    const half = (width - 1) / 2;
    const worst = largestChange(frames, (_i, j) => Math.abs(j - H / 2) <= half - 2);
    expect(
      worst.change / contrast,
      `pixel ${worst.i},${worst.j} at move ${worst.step}`,
    ).toBeLessThanOrEqual(0.1);
    layer.dispose();
  });
});

// ---- The vent slits (a face pattern) -------------------------------------------------------------
//
// The VM_Server's vent slits (`VM_VENT_SLITS`) drawn by the real `server` face material, on a
// rectangle of 0.8 of the face in each direction with slits at a pitch of 7 mm, so the scale of
// each check sets how many pixels a slit spans. The hatch band that this section checked before
// is gone (hall-polish Requirement 32); the vent slits are the repeated pattern of its Face_Design.

const PLATE: Rgb = [0.04, 0.05, 0.06];
const SLIT_HEX = "#d9dce0";
const SLIT = srgbHexToLinear(SLIT_HEX) as unknown as Rgb;
/** The pitch of the slits, in metres. */
const SLIT_PITCH = 0.007;
/** The share of the face, from its centre, that the slit rectangle spans in u and in v. */
const SLIT_RECT_HALF = 0.4;

/** The face size of a plate of `width` × `height` metres, as the face shader takes it. */
const faceSizeOf = (width: number, height: number) => ({
  x: width + 2 * PLATE_SIDE_INSET,
  y: height + PLATE_VERTICAL_GAP,
});

/** A server face plate of `width` × `height` metres holding the vent slits, centred on the origin. */
function ventScene(width: number, height: number): Scene {
  const scene = new Scene();
  const face = faceSizeOf(width, height);
  const columns = Math.round((2 * SLIT_RECT_HALF * face.x) / SLIT_PITCH);
  const slits = {
    ...VM_VENT_SLITS,
    rects: [{ u0: -SLIT_RECT_HALF, u1: SLIT_RECT_HALF, v0: -SLIT_RECT_HALF, v1: SLIT_RECT_HALF }],
    colour: SLIT_HEX,
    cells: { columns, rows: 1 },
  };
  const material = createServerFaceMaterial({ features: [slits], variant: "" });
  const mesh = new InstancedMesh(new PlaneGeometry(1, 1), material, 1);
  mesh.setMatrixAt(0, new Matrix4().makeScale(width, height, 1));
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(PLATE), 3);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return scene;
}

/** The pixel size of the slit rectangle on a plate of `width` × `height` metres at `q` m/px. */
function slitBoxPixels(width: number, height: number, q: number) {
  const face = faceSizeOf(width, height);
  return { w: (2 * SLIT_RECT_HALF * face.x) / q, h: (2 * SLIT_RECT_HALF * face.y) / q };
}

/** Whether pixel (i, j) lies at least `margin` pixels inside a centred box of `w` × `h` pixels. */
function insideBox(i: number, j: number, w: number, h: number, margin: number): boolean {
  const x = i + 0.5 - W / 2;
  const y = j + 0.5 - H / 2;
  return Math.abs(x) <= w / 2 - margin && Math.abs(y) <= h / 2 - margin;
}

describe("the vent slits, a face pattern (Req 9.9, 9.10)", () => {
  it("shows the average of its two colours where its slits are narrower than a pixel", () => {
    const q = 0.05; // the slits are 3.5 mm at a pitch of 7 mm, the pixel 50 mm
    const [width, height] = [200 * q, 100 * q];
    const scene = ventScene(width, height);
    const frame = draw(scene, frontCamera(q, new Vector3(0.0137, 0.0071, 0)));
    const plateY = luminance(PLATE);
    const slitY = luminance(SLIT);
    const average = plateY + FEATURE_SLOT_DUTY * (slitY - plateY);
    const box = slitBoxPixels(width, height, q);
    let worst = 0;
    let checked = 0;
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        if (!insideBox(i, j, box.w, box.h, 2)) continue;
        worst = Math.max(worst, Math.abs(at(frame, i, j) - average));
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(worst / (slitY - plateY)).toBeLessThanOrEqual(0.05);
    disposeTree(scene);
  });

  it("changes no pixel of the slits by more than 10 % on moves of 1/16 px", () => {
    const q = 0.0005; // the pitch is 14 px
    const [width, height] = [200 * q, 100 * q];
    const scene = ventScene(width, height);
    const centre = new Vector3(0.00031, 0.00017, 0);
    const frames = SHIFTS.map((s) => draw(scene, frontCamera(q, centre, [s, 0])));
    const box = slitBoxPixels(width, height, q);
    const worst = largestChange(frames, (i, j) => insideBox(i, j, box.w, box.h, 2));
    expect(
      worst.change / (luminance(SLIT) - luminance(PLATE)),
      `pixel ${worst.i},${worst.j} at move ${worst.step}`,
    ).toBeLessThanOrEqual(0.1);
    disposeTree(scene);
  });
});

// ---- The floor tile joints ----------------------------------------------------------------------

/** A small Data_Hall: two Rows of one empty Rack each, so the floor has every kind of aisle. */
const HALL: DataHall = {
  id: "c1:region-1",
  connectionId: "c1",
  regionName: "region-1",
  rows: [1, 2].map((n) => ({
    id: `row-${n}`,
    position: n,
    availabilityZone: null,
    racks: [{ id: `rack-${n}`, position: 1, rackKind: "VM_Rack", slotCount: 40, placements: [] }],
  })),
} as unknown as DataHall;

/** The integral from 0 of the unit-period joints `j` wide centred on the integers. */
function jointIntegral(x: number, j: number): number {
  const y = x + 0.5 * j;
  return Math.floor(y) * j + Math.min(y - Math.floor(y), j);
}

/** The share of a pixel `w` wide (tile units) around `x` that the joints cover. */
function jointCoverage(x: number, w: number, j: number): number {
  return Math.min(1, Math.max(0, (jointIntegral(x + w / 2, j) - jointIntegral(x - w / 2, j)) / w));
}

interface FloorStand {
  scene: Scene;
  /** A tile corner around which the floor is plain and of one colour for the whole view. */
  corner: { x: number; z: number };
  origin: { x: number; z: number };
  dispose(): void;
}

function floorStand(viewHalf: number): FloorStand {
  // The joints are a property of the floor tiles, not of the aisle. The default 2.0-metre aisle
  // (task 70.1) leaves this hall 5 m deep, with no plain patch as wide as the 5.12-metre view, so
  // the hall keeps the 3.0-metre aisle that gives it one.
  const geometry = placeHall(HALL, { aisleWidth: 3 });
  const glyphs = buildGlyphAtlases();
  const layer = new DecorationLayer({ scene: new Group(), glyphs });
  layer.setHall(geometry);
  const floor = layer.meshes[0] as Mesh;
  const scene = new Scene();
  scene.add(floor);
  const { rect } = geometry.decoration.floor;
  const tiles = floorTileInstances(geometry.decoration);
  let corner: { x: number; z: number } | undefined;
  for (let kx = 1; corner === undefined && rect.minX + kx * FLOOR_TILE_SIZE < rect.maxX; kx++) {
    for (let kz = 1; rect.minZ + kz * FLOOR_TILE_SIZE < rect.maxZ; kz++) {
      const x = rect.minX + kx * FLOOR_TILE_SIZE;
      const z = rect.minZ + kz * FLOOR_TILE_SIZE;
      const near = tiles.filter(
        (t) =>
          t.rect.maxX > x - viewHalf &&
          t.rect.minX < x + viewHalf &&
          t.rect.maxZ > z - viewHalf &&
          t.rect.minZ < z + viewHalf,
      );
      const covers =
        x - viewHalf >= rect.minX &&
        x + viewHalf <= rect.maxX &&
        z - viewHalf >= rect.minZ &&
        z + viewHalf <= rect.maxZ;
      if (covers && near.every((t) => !t.perforated && t.color === near[0]?.color)) {
        corner = { x, z };
        break;
      }
    }
  }
  if (corner === undefined) throw new Error("The test hall has no plain floor patch.");
  return {
    scene,
    corner,
    origin: { x: rect.minX, z: rect.minZ },
    dispose() {
      layer.dispose();
      floor.geometry.dispose();
      glyphs.medium.dispose();
      glyphs.bold.dispose();
    },
  };
}

describe("the floor tile joints (Req 9.9, 9.10)", () => {
  it("mixes each pixel by the share of it that a joint narrower than a pixel covers", () => {
    const q = 0.01; // the joint is 4 mm, the pixel 10 mm
    const stand = floorStand(W * q);
    const x0 = stand.corner.x + 0.123;
    const z0 = stand.corner.z + 0.0457;
    const frame = draw(stand.scene, floorCamera(q, x0, z0));
    const j = FLOOR_JOINT_WIDTH / FLOOR_TILE_SIZE;
    const w = q / FLOOR_TILE_SIZE;
    const cover = (i: number, row: number): number => {
      const x = x0 + (i + 0.5 - W / 2) * q;
      const z = z0 - (row + 0.5 - H / 2) * q;
      const jx = jointCoverage((x - stand.origin.x) / FLOOR_TILE_SIZE, w, j);
      const jz = jointCoverage((z - stand.origin.z) / FLOOR_TILE_SIZE, w, j);
      return jx + jz - jx * jz;
    };
    const plain: number[] = [];
    for (let row = 0; row < H; row++) {
      for (let i = 0; i < W; i++) if (cover(i, row) === 0) plain.push(at(frame, i, row));
    }
    plain.sort((a, b) => a - b);
    const tile = plain[Math.floor(plain.length / 2)] ?? Number.NaN;
    const contrast = (1 - FLOOR_JOINT_SHADE) * tile;
    let worst = { error: 0, i: -1, row: -1, cover: 0 };
    let jointPixels = 0;
    for (let row = 0; row < H; row++) {
      for (let i = 0; i < W; i++) {
        const c = cover(i, row);
        if (c > 0) jointPixels++;
        const error = Math.abs(at(frame, i, row) - tile * (1 - (1 - FLOOR_JOINT_SHADE) * c));
        if (error > worst.error) worst = { error, i, row, cover: c };
      }
    }
    expect(jointPixels).toBeGreaterThan(W);
    expect(
      worst.error / contrast,
      `pixel ${worst.i},${worst.row} with joint cover ${worst.cover.toFixed(3)}`,
    ).toBeLessThanOrEqual(0.05);
    stand.dispose();
  });

  for (const q of [0.002, 0.01]) {
    it(`changes no pixel by more than 10 % on moves of 1/16 px, at ${q * 1000} mm per pixel`, () => {
      const stand = floorStand(W * q);
      const x0 = stand.corner.x + 0.0311;
      const z0 = stand.corner.z + 0.0173;
      const frames = SHIFTS.map((s) => draw(stand.scene, floorCamera(q, x0, z0, s)));
      const tile = Math.max(...(frames[0] as Frame));
      const worst = largestChange(frames, () => true);
      expect(
        worst.change / ((1 - FLOOR_JOINT_SHADE) * tile),
        `pixel ${worst.i},${worst.j} at move ${worst.step}`,
      ).toBeLessThanOrEqual(0.1);
      stand.dispose();
    });
  }
});

// ---- Labels -------------------------------------------------------------------------------------

const TEXT = "#f2f2f2";

describe("steadiness of a label (Req 9.10)", () => {
  for (const emPixels of [12, 6]) {
    it(`changes no pixel of a label ${emPixels} px tall by more than 10 % on moves of 1/16 px`, () => {
      const q = 0.001;
      const atlas = buildGlyphAtlas();
      const text = new TextQuads(atlas, 64);
      text.setLabels([
        {
          text: "R07 port 12 Healthy",
          frame: {
            center: { x: -0.1, y: 0, z: 0.001 },
            right: { x: 1, y: 0, z: 0 },
            up: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 },
          },
          height: emPixels * q,
          color: TEXT,
        },
      ]);
      const scene = new Scene();
      scene.add(plate(PLATE, 1, 1));
      scene.add(text.object);
      const centre = new Vector3(0.00027, 0.00041, 0);
      const frames = SHIFTS.map((s) => draw(scene, frontCamera(q, centre, [s, 0])));
      const ink = frames[0]?.some((y) => y > luminance(PLATE) + 0.05) ?? false;
      expect(ink, "the label draws ink").toBe(true);
      const contrast = luminance(srgbHexToLinear(TEXT) as unknown as Rgb) - luminance(PLATE);
      const worst = largestChange(frames, () => true);
      expect(
        worst.change / contrast,
        `pixel ${worst.i},${worst.j} at move ${worst.step}`,
      ).toBeLessThanOrEqual(0.1);
      text.dispose();
      atlas.dispose();
      disposeTree(scene);
    });
  }
});
