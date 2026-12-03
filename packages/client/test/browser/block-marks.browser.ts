// Pixel read-back checks of the floor marks (hall-polish tasks.md, task 41.10; Requirement 28,
// criteria 3 and 4, with Requirement 9, criterion 9). It runs in headless Chromium through
// `vitest.browser.config.ts` (`npm run test:browser --workspace=@rackwalk/client`).
//
// Each check draws the real meshes of the block-mark layer (`BlockMarkLayer`) into a render target
// like the Hall_Renderer's: 4× multisampled, sRGB, so blending happens on linear colour. The fog is
// set to 0 and the lighting terms are off, so the pixels hold the shader's own colours.
//
// The checks:
// - An outline strip narrower than a pixel shows as its coverage of each pixel, as the floor tile
//   joints do (`hall-patterns.browser.ts`): drawn over black by an orthographic camera looking
//   straight down, each pixel holds the strip's full luminance times the share of the pixel that
//   the strips cover, for strips 0.4 and 2.5 pixels wide (Req 28.3, 9.9). The 0.4-pixel case
//   is the one in which a quad widened by a fixed margin alone left multisample positions, and so
//   whole pixels, uncovered.
// - The depth test hides a floor name behind a Cooling_Unit: seen past a Cooling_Unit of the hall,
//   every pixel inside the unit's silhouette shows the unit alone, among them pixels at which the
//   name shows without the unit (Req 28.4).
import {
  BoxGeometry,
  type Camera,
  Color,
  Group,
  type InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HallGeometry } from "../../src/geometry/place-hall.js";
import { vec3 } from "../../src/geometry/vec.js";
import { HALL_COLOURS } from "../../src/overlays/palette.js";
import { BlockMarkLayer } from "../../src/renderer/block-mark-layer.js";
import { hallCamera, threeCameraParams } from "../../src/renderer/camera.js";
import { buildGlyphAtlases, type GlyphAtlases } from "../../src/renderer/glyph-atlas.js";
import { LIGHTING, setLightingStrength } from "../../src/renderer/lighting.js";
import { fixedHall } from "../support/fixed-hall.js";

const W = 256;
const H = 128;

let renderer: WebGLRenderer;
let target: WebGLRenderTarget;
let glyphs: GlyphAtlases;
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
  target = new WebGLRenderTarget(W, H, {
    samples: 4,
    colorSpace: SRGBColorSpace,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  glyphs = buildGlyphAtlases();
  savedFog = LIGHTING.uniforms.rwFogDensity.value;
  LIGHTING.uniforms.rwFogDensity.value = 0;
  setLightingStrength(0);
});

afterAll(() => {
  LIGHTING.uniforms.rwFogDensity.value = savedFog;
  setLightingStrength(1);
  glyphs.medium.dispose();
  glyphs.bold.dispose();
  target.dispose();
  renderer.dispose();
  renderer.domElement.remove();
});

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Relative luminance of each pixel, row 0 at the bottom, W × H. */
type Frame = Float64Array;

function draw(scene: Scene, camera: Camera): Frame {
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const bytes = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(target, 0, 0, W, H, bytes);
  const out = new Float64Array(W * H);
  for (let p = 0; p < W * H; p++) {
    out[p] =
      0.2126 * toLinear((bytes[p * 4] ?? 0) / 255) +
      0.7152 * toLinear((bytes[p * 4 + 1] ?? 0) / 255) +
      0.0722 * toLinear((bytes[p * 4 + 2] ?? 0) / 255);
  }
  return out;
}

const at = (frame: Frame, i: number, j: number): number => frame[j * W + i] ?? Number.NaN;

/** An orthographic camera of `q` metres per pixel looking down at (x, z), screen x along +x. */
function floorCamera(q: number, x: number, z: number): OrthographicCamera {
  const camera = new OrthographicCamera(
    (-W / 2) * q,
    (W / 2) * q,
    (H / 2) * q,
    (-H / 2) * q,
    0.1,
    50,
  );
  camera.up.set(0, 0, -1);
  camera.position.set(x, 2, z);
  camera.lookAt(x, 0, z);
  camera.updateMatrixWorld();
  return camera;
}

/** A hall of one zone block: one Row of one Rack, so the floor has one outline. */
function oneBlockHall(): HallGeometry {
  return fixedHall([
    {
      id: "row-1",
      availabilityZone: "az-1",
      racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [] }],
    },
  ]).geometry;
}

interface Rect4 {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** The strip rectangles that the mesh draws, from its `stripRect` attribute. */
function stripRects(mesh: InstancedMesh): Rect4[] {
  const a = mesh.geometry.getAttribute("stripRect").array as Float32Array;
  const rects: Rect4[] = [];
  for (let i = 0; i < mesh.count; i++) {
    rects.push({
      minX: a[i * 4] ?? 0,
      minZ: a[i * 4 + 1] ?? 0,
      maxX: a[i * 4 + 2] ?? 0,
      maxZ: a[i * 4 + 3] ?? 0,
    });
  }
  return rects;
}

const overlap = (a0: number, a1: number, b0: number, b1: number): number =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

describe("the outline strips (Req 28.3, 9.9)", () => {
  const layer = () => new BlockMarkLayer({ scene: new Group(), glyphs });

  for (const q of [0.25, 0.04]) {
    it(`shows each pixel as its coverage by a strip ${(0.1 / q).toFixed(1)} px wide`, () => {
      const marks = layer();
      marks.setHall(oneBlockHall());
      const mesh = marks.stripMesh;
      if (mesh === null) throw new Error("The test hall has no outline strips.");
      // The frame gives the drawing buffer height, by which the quads widen to whole pixels.
      const pose = { position: vec3(0, 1.6, 0), heading: 0, pitch: 0 };
      const frameContext = { time: 0, delta: 0, reducedDetail: false, viewportHeight: H };
      marks.update({ ...frameContext, camera: hallCamera(pose, W / H, null) });
      const scene = new Scene();
      scene.add(mesh);
      const rects = stripRects(mesh);
      // The strip along z at the smaller x of the outline.
      const strip = rects.reduce((best, r) =>
        r.maxZ - r.minZ > r.maxX - r.minX && r.minX < best.minX ? r : best,
      );
      const cx = (strip.minX + strip.maxX) / 2;
      const cz = (strip.minZ + strip.maxZ) / 2;

      // The full luminance: the strip's middle at 10 pixels wide.
      const fine = draw(scene, floorCamera(0.01, cx - 0.005, cz));
      const full = at(fine, W / 2, H / 2);
      expect(full).toBeGreaterThan(0.01);

      const x0 = cx + 0.37 * q;
      const z0 = cz + 0.11 * q;
      const frame = draw(scene, floorCamera(q, x0, z0));
      let worst = { error: 0, i: -1, row: -1, cover: 0 };
      let covered = 0;
      for (let row = 0; row < H; row++) {
        const z = z0 - (row + 0.5 - H / 2) * q;
        for (let i = 0; i < W; i++) {
          const x = x0 + (i + 0.5 - W / 2) * q;
          // Two strips meet at each corner; blended one over the other, their shares combine as
          // the tile joints' do along x and z: 1 − (1 − a)(1 − b).
          let clear = 1;
          for (const r of rects) {
            clear *=
              1 -
              (overlap(x - q / 2, x + q / 2, r.minX, r.maxX) *
                overlap(z - q / 2, z + q / 2, r.minZ, r.maxZ)) /
                (q * q);
          }
          const cover = 1 - clear;
          if (cover > 0) covered++;
          const error = Math.abs(at(frame, i, row) - full * cover);
          if (error > worst.error) worst = { error, i, row, cover };
        }
      }
      expect(covered).toBeGreaterThan(H / 2);
      expect(
        worst.error / full,
        `pixel ${worst.i},${worst.row} with strip cover ${worst.cover.toFixed(3)}`,
      ).toBeLessThanOrEqual(0.05);
      marks.dispose();
    });
  }
});

describe("the floor names (Req 28.4)", () => {
  it("are hidden by the depth test behind a Cooling_Unit", () => {
    const geometry = oneBlockHall();
    const marks = new BlockMarkLayer({ scene: new Group(), glyphs });
    marks.setHall(geometry);
    const unit = geometry.decoration.coolingUnits[0];
    if (unit === undefined) throw new Error("The test hall has no Cooling_Unit.");
    const uc = vec3(
      (unit.box.min.x + unit.box.max.x) / 2,
      (unit.box.min.y + unit.box.max.y) / 2,
      (unit.box.min.z + unit.box.max.z) / 2,
    );
    // The floor name nearest the Cooling_Unit.
    const name = [...marks.names].sort(
      (a, b) =>
        Math.hypot(a.label.frame.center.x - uc.x, a.label.frame.center.z - uc.z) -
        Math.hypot(b.label.frame.center.x - uc.x, b.label.frame.center.z - uc.z),
    )[0];
    if (name === undefined) throw new Error("The test hall has no floor name.");
    const nc = name.label.frame.center;
    // The eye on the line from the name through the unit's centre, beyond the unit.
    const t = 3.2;
    const eye = vec3(nc.x + t * (uc.x - nc.x), nc.y + t * (uc.y - nc.y), nc.z + t * (uc.z - nc.z));
    const dx = nc.x - eye.x;
    const dy = nc.y - eye.y;
    const dz = nc.z - eye.z;
    const pose = {
      position: eye,
      heading: Math.atan2(dx, dz),
      pitch: Math.atan2(dy, Math.hypot(dx, dz)),
    };
    const hall = hallCamera(pose, W / H, null, (24 * Math.PI) / 180);
    marks.update({ camera: hall, time: 0, delta: 0, reducedDetail: false, viewportHeight: H });
    const p = threeCameraParams(hall);
    const camera = new PerspectiveCamera(p.fov, p.aspect, p.near, p.far);
    camera.rotation.order = "YXZ";
    camera.position.set(p.position.x, p.position.y, p.position.z);
    camera.rotation.set(p.pitch, p.yaw, 0);
    camera.updateMatrixWorld();

    const box = new Mesh(
      new BoxGeometry(
        unit.box.max.x - unit.box.min.x,
        unit.box.max.y - unit.box.min.y,
        unit.box.max.z - unit.box.min.z,
      ),
      new MeshBasicMaterial({ color: new Color(HALL_COLOURS.coolingUnit) }),
    );
    box.position.set(uc.x, uc.y, uc.z);

    const nameScene = new Scene();
    nameScene.add(marks.nameObject);
    const nameOnly = draw(nameScene, camera);
    const unitScene = new Scene();
    unitScene.add(box);
    const unitOnly = draw(unitScene, camera);
    nameScene.add(box);
    const both = draw(nameScene, camera);

    const inUnit = (i: number, j: number): boolean => {
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!(at(unitOnly, i + di, j + dj) > 0)) return false;
        }
      }
      return true;
    };
    let hidden = 0;
    let worst = { error: 0, i: -1, j: -1 };
    for (let j = 1; j < H - 1; j++) {
      for (let i = 1; i < W - 1; i++) {
        if (!inUnit(i, j)) continue;
        if (at(nameOnly, i, j) > 0.02) hidden++;
        const error = Math.abs(at(both, i, j) - at(unitOnly, i, j));
        if (error > worst.error) worst = { error, i, j };
      }
    }
    expect(hidden, "name pixels inside the Cooling_Unit's silhouette").toBeGreaterThan(10);
    expect(worst.error, `pixel ${worst.i},${worst.j}`).toBeLessThanOrEqual(0.002);
    box.geometry.dispose();
    box.material.dispose();
    marks.dispose();
  });
});
