// The See_Through_Outline in a real WebGL context (hall-polish tasks.md, task 17.4; Requirement 13,
// criteria 9 and 10; design choice 13; decisions item 7, confirmed). It runs in headless Chromium
// through `vitest.browser.config.ts` (`npm run test:browser --workspace=@rackwalk/client`).
//
// The scene holds the `HighlightLayer` with a selected Link between the rear Components of two
// Racks, an opaque box for each Rack (`RackPlacement.box`), and a wall far behind them so that the
// depth buffer holds something behind the Link's visible part too. The camera stands in front of
// the Racks and looks at their tops, so the Link's risers behind the Racks are hidden and its run
// through the Cable_Tray above them is visible. From separate renders the test takes the pixels
// that the Racks cover and the pixels of the Link highlight without the Racks, and checks:
// - the See_Through_Outline pass draws on the Link where a Rack covers it, and nowhere else;
// - the depth-tested highlight draws on the Link where no Rack covers it, so that part is in view.
import type { ComponentKey, EntityKey, LinkKey } from "@rackwalk/contract";
import {
  BoxGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { placeHall } from "../../src/geometry/place-hall.js";
import { vec3 } from "../../src/geometry/vec.js";
import { NO_OUTLINES } from "../../src/render-model/highlight-instances.js";
import { HighlightLayer, type HighlightSource } from "../../src/renderer/highlight-layer.js";
import { resolveAssociations } from "../../src/selection/associations.js";
import type { Selection } from "../../src/selection/types.js";
import { fromLayoutAndState } from "../../src/state/displayed-state.js";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";

const W = 640;
const H = 400;
const A = "c1:server-a" as EntityKey;
const B = "c1:server-b" as EntityKey;
const PA = "c1:port-a" as ComponentKey;
const PB = "c1:port-b" as ComponentKey;
const CABLE = "c1:cable-1" as LinkKey;
const LAYERS: ReadonlySet<string> = new Set();

function highlightSource(): HighlightSource {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          { id: "rack-1", position: 1, slotCount: 20, placements: [[A, 6, 1]] },
          { id: "rack-2", position: 2, slotCount: 20, placements: [[B, 6, 1]] },
        ],
      },
    ],
    {
      components: [fixedComponent(PA, A, "rear"), fixedComponent(PB, B, "rear")],
      links: [fixedLink(CABLE, PA, PB)],
    },
  );
  const state = fromLayoutAndState(response);
  const selection: Selection = { kind: "item", key: CABLE };
  return {
    state,
    geometry: placeHall(state.layout),
    declarations: [],
    layersOn: LAYERS,
    selection,
    associations: resolveAssociations(state, selection, LAYERS, []),
    pick: null,
    drawDistance: 10,
    outlines: NO_OUTLINES,
  };
}

let renderer: WebGLRenderer;
let target: WebGLRenderTarget;
let scene: Scene;
let camera: PerspectiveCamera;
let layer: HighlightLayer;
let racks: Mesh[];
let wall: Mesh;

/** Renders the scene with the given parts shown and returns its RGBA pixels. */
function draw(parts: { racks: boolean; wall: boolean; inView: boolean; seeThrough: boolean }) {
  for (const rack of racks) rack.visible = parts.racks;
  wall.visible = parts.wall;
  layer.mesh.visible = parts.inView;
  layer.seeThroughMesh.visible = parts.seeThrough;
  layer.ownRackSeeThroughMesh.visible = parts.seeThrough;
  layer.pulseMesh.visible = false;
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  const pixels = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(target, 0, 0, W, H, pixels);
  renderer.setRenderTarget(null);
  return pixels;
}

/** The pixels at which two renders differ. */
function differs(a: Uint8Array, b: Uint8Array): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < a.length; i += 4) {
    out.push(
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 8 ||
        Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) > 8 ||
        Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) > 8,
    );
  }
  return out;
}

const count = (mask: boolean[], where: (i: number) => boolean) =>
  mask.reduce((n, lit, i) => (lit && where(i) ? n + 1 : n), 0);

beforeAll(() => {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  renderer = new WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(new Color(0x000000), 1);
  target = new WebGLRenderTarget(W, H, { depthBuffer: true });
  scene = new Scene();

  const source = highlightSource();
  const rackPlacements = [...source.geometry.racks.values()];
  const front = rackPlacements[0]?.frontFace;
  if (front === undefined) throw new Error("The hall has no Rack.");

  // Opaque boxes where the Racks stand: the Racks of the hall, for the depth buffer.
  const rackMaterial = new MeshBasicMaterial({ color: 0x808080 });
  racks = rackPlacements.map(({ box }) => {
    const size = new Vector3(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    const mesh = new Mesh(new BoxGeometry(size.x, size.y, size.z), rackMaterial);
    mesh.position.set(
      (box.min.x + box.max.x) / 2,
      (box.min.y + box.max.y) / 2,
      (box.min.z + box.max.z) / 2,
    );
    scene.add(mesh);
    return mesh;
  });

  // The camera in front of the Racks, looking at the middle of their tops.
  const n = new Vector3(front.normal.x, front.normal.y, front.normal.z);
  const middle = new Vector3();
  for (const rack of racks) middle.add(rack.position);
  middle.divideScalar(racks.length);
  const eye = middle.clone().addScaledVector(n, 5).setY(1.6);
  camera = new PerspectiveCamera(60, W / H, 0.05, 200);
  camera.position.copy(eye);
  camera.lookAt(middle.clone().setY(2.2));
  camera.updateMatrixWorld();

  // A wall 15 m behind the Racks, facing the camera.
  wall = new Mesh(
    new PlaneGeometry(200, 200),
    new MeshBasicMaterial({ color: 0x205020, side: DoubleSide }),
  );
  wall.position.copy(middle).addScaledVector(n, -15);
  wall.lookAt(eye);
  scene.add(wall);

  layer = new HighlightLayer({ parent: scene, source: () => source });
  layer.update({
    camera: cameraAt(vec3(eye.x, eye.y, eye.z), 0),
    time: 0,
    delta: 16,
    reducedDetail: false,
  });
});

afterAll(() => {
  layer?.dispose();
  target?.dispose();
  renderer?.dispose();
});

describe("the See_Through_Outline (hall-polish task 17.4, Req 13.9, 13.10)", () => {
  it("is drawn on the hidden part of a highlighted Link behind a Rack and not on its visible part", () => {
    expect(layer.model?.instances.some((i) => i.key === CABLE && i.target === "link")).toBe(true);
    const range = layer.seeThroughRange;
    expect(range.to).toBeGreaterThan(range.from);

    const nothing = draw({ racks: false, wall: false, inView: false, seeThrough: false });
    const covered = differs(
      draw({ racks: true, wall: false, inView: false, seeThrough: false }),
      nothing,
    );
    const wallOnly = draw({ racks: false, wall: true, inView: false, seeThrough: false });
    const footprint = differs(
      draw({ racks: false, wall: true, inView: true, seeThrough: false }),
      wallOnly,
    );
    const hall = draw({ racks: true, wall: true, inView: false, seeThrough: false });
    const inView = differs(
      draw({ racks: true, wall: true, inView: true, seeThrough: false }),
      hall,
    );
    const seeThrough = differs(
      draw({ racks: true, wall: true, inView: false, seeThrough: true }),
      hall,
    );

    const isCovered = (i: number) => covered[i] === true;
    const isOpen = (i: number) => covered[i] !== true;
    // The view holds both a hidden part and a visible part of the Link.
    expect(count(footprint, isCovered)).toBeGreaterThan(100);
    expect(count(footprint, isOpen)).toBeGreaterThan(100);

    // The See_Through_Outline: on the hidden part, never on the visible part.
    expect(count(seeThrough, isCovered)).toBeGreaterThan(50);
    expect(count(seeThrough, isOpen)).toBe(0);

    // The depth-tested highlight draws the visible part, so the Link is in view there.
    expect(count(inView, isOpen)).toBeGreaterThan(100);
  });
});
