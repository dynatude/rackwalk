// @vitest-environment happy-dom
//
// Unit tests of the lighting set-up (hall-polish tasks.md, task 13.4; design choice 8; Requirement
// 6, criteria 6 and 8): the Hall_Renderer never turns the shadow map on, it draws the hall scene
// once per frame with every Rack and Equipment mesh in it once and in one pass, and the glow of a
// Critical light is 0 in the unlit half of its blink.
//
// The GPU is out of reach under happy-dom, so `WebGLRenderer` is replaced by a recorder of its
// calls, and the glyph atlases, which need a 2D canvas, by atlases without glyphs. Everything else,
// the scene, the layers, the materials, and `installHallLighting`, is the real code.
import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
} from "@rackwalk/contract";
import {
  DataTexture,
  DoubleSide,
  type Material,
  type Mesh,
  type Object3D,
  PCFShadowMap,
  type Scene,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { CRITICAL_BLINK_PERIOD_MS, criticalLedLit } from "../render-model/equipment-instances.js";
import { EquipmentLayer } from "./equipment-layer.js";
import type { GlyphAtlas, GlyphAtlases } from "./glyph-atlas.js";
import { HallRenderer } from "./hall-renderer.js";
import { GLOW_GAIN, glowTerm } from "./lighting.js";
import { StaticHallLayer } from "./static-hall.js";

interface RecordedRenderer {
  shadowMap: { enabled: boolean; autoUpdate: boolean; type: number };
  renders: Object3D[];
}

const recorded = vi.hoisted(() => ({ renderers: [] as RecordedRenderer[] }));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  /** Records the calls of the Hall_Renderer; its shadow map starts as three.js's own: off. */
  class RecordingWebGLRenderer {
    shadowMap = { enabled: false, autoUpdate: true, type: actual.PCFShadowMap };
    outputColorSpace = "";
    renders: Object3D[] = [];
    /** three.js's per-render counters, which the Hall_Renderer reads for its draw calls. */
    info = { render: { calls: 0 } };
    constructor() {
      recorded.renderers.push(this);
    }
    setPixelRatio(): void {}
    setSize(): void {}
    setRenderTarget(): void {}
    render(scene: Object3D): void {
      this.renders.push(scene);
    }
    dispose(): void {}
  }
  return { ...actual, WebGLRenderer: RecordingWebGLRenderer };
});

/** An atlas without glyphs: labels lay out to no quads, so no canvas is needed. */
function emptyAtlas(): GlyphAtlas {
  const texture = new DataTexture(new Uint8Array(1), 1, 1);
  return {
    layout: { fontSize: 32, width: 1, height: 1, glyphs: new Map() },
    texture,
    edge: 0.75,
    dispose: () => texture.dispose(),
  };
}

vi.mock("./glyph-atlas.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./glyph-atlas.js")>();
  return {
    ...actual,
    buildGlyphAtlases: (): GlyphAtlases => ({
      medium: emptyAtlas(),
      bold: emptyAtlas(),
      mono: emptyAtlas(),
    }),
  };
});

const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  {
    name: "Compute",
    entityKinds: [],
    equipmentKinds: [
      { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
      { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
    ],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

/** A Hall_Renderer on the recording renderer, with the static hall and the Equipment of one Rack. */
function setup() {
  let pending: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    pending = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    pending = null;
  });
  const canvas = {
    getContext: () => ({}),
    clientWidth: 320,
    clientHeight: 180,
  } as unknown as HTMLCanvasElement;
  const renderer = new HallRenderer({
    canvas,
    pose: () => ({ position: vec3(1.5, 1.6, 0.2), heading: 0, pitch: 0 }),
    hallBounds: () => null,
    onLowFrameRate: () => {},
  });
  const recorder = recorded.renderers.at(-1) as RecordedRenderer;

  const { state, geometry } = fixedHall([
    {
      id: "row-1",
      racks: [
        {
          id: "rack-1",
          position: 1,
          slotCount: 20,
          placements: [
            [host, 16, 1],
            [vm, 17, 1],
          ],
        },
      ],
    },
  ]);
  for (const [key, kind] of [
    [host, COMPUTE_KINDS.hostServer],
    [vm, COMPUTE_KINDS.vmServer],
  ] as const) {
    const placement = state.placements.get(key);
    if (placement !== undefined) placement.equipmentKind = kind as KindName;
    const equipment = geometry.equipment.get(key);
    if (equipment !== undefined) equipment.equipmentKind = kind as KindName;
  }
  state.health.equipment = { [vm]: { state: "Critical", reason: { inputs: [] } } };
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
  const staticHall = new StaticHallLayer({
    scene: renderer.scene,
    glyphs: renderer.atlases,
    reducedMotion: () => false,
    registry,
    declarations: () => DECLARATIONS,
  });
  staticHall.setHall(geometry, state);
  const equipment = new EquipmentLayer({
    scene: renderer.scene,
    glyphs: renderer.atlases.medium,
    registry,
    threeParts: [COMPUTE_THREE_PART],
    reducedMotion: () => false,
  });
  equipment.setHall({ state, geometry, declarations: DECLARATIONS });
  renderer.addLayer(staticHall);
  renderer.addLayer(equipment);

  const tick = (timestamp: number) => {
    const cb = pending;
    pending = null;
    cb?.(timestamp);
  };
  return { renderer, recorder, staticHall, equipment, tick };
}

function meshesOf(root: Object3D): Mesh[] {
  const out: Mesh[] = [];
  root.traverse((o) => {
    if ((o as Mesh).isMesh === true) out.push(o as Mesh);
  });
  return out;
}

function materialsOf(mesh: Mesh): Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the lighting set-up of the Hall_Renderer", () => {
  it("keeps the shadow map off and no mesh casts or receives a shadow map", () => {
    const { renderer, recorder, tick } = setup();
    renderer.start();
    for (const t of [0, 16, 33]) tick(t);
    expect(recorder.shadowMap.enabled).toBe(false);
    expect(recorder.shadowMap.type).toBe(PCFShadowMap);
    const meshes = meshesOf(renderer.scene);
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) {
      expect(mesh.castShadow).toBe(false);
      expect(mesh.receiveShadow).toBe(false);
    }
    renderer.dispose();
  });

  it("draws the hall scene once per frame, each Rack and Equipment mesh once and in one pass", () => {
    const { renderer, recorder, staticHall, equipment, tick } = setup();
    renderer.start();
    const frames = [0, 16, 33, 50];
    // The loop draws on demand (hall-polish task 16.4): an input change before each refresh makes
    // each of them a drawn frame.
    for (const t of frames) {
      renderer.markDirty();
      tick(t);
    }
    // One draw of the hall scene into the render target and one copy to the canvas per frame.
    const hallDraws = recorder.renders.filter((s) => s === renderer.scene);
    expect(hallDraws).toHaveLength(frames.length);
    expect(recorder.renders).toHaveLength(2 * frames.length);

    const scene = renderer.scene as Scene;
    const drawn = meshesOf(scene);
    // Every mesh of the two layers is in the scene once, and the scene holds no copy of it.
    const layerMeshes = [...meshesOf(staticHall.object), ...meshesOf(equipment.object)];
    expect(layerMeshes.length).toBeGreaterThan(0);
    expect(new Set(drawn).size).toBe(drawn.length);
    for (const mesh of layerMeshes) expect(drawn.filter((m) => m === mesh)).toHaveLength(1);
    // A transparent double-sided material is drawn twice by three.js, back faces then front faces.
    for (const mesh of drawn) {
      for (const material of materialsOf(mesh)) {
        const twoPass =
          material.transparent && material.side === DoubleSide && !material.forceSinglePass;
        expect(twoPass, `${mesh.name || mesh.type} / ${material.name || material.type}`).toBe(
          false,
        );
      }
    }
    // Frames do not add meshes: `installHallLighting` changes materials, not the scene graph.
    expect(meshesOf(scene)).toHaveLength(drawn.length);
    renderer.dispose();
  });
});

describe("glowTerm", () => {
  const unlit = CRITICAL_BLINK_PERIOD_MS / 2;

  it("is 0 for a Critical light in the unlit half of its blink", () => {
    expect(criticalLedLit(unlit, false)).toBe(false);
    for (const t of [0, 0.25, 0.5, 0.99]) expect(glowTerm(t, criticalLedLit(unlit, false))).toBe(0);
  });

  it("glows in the lit half and while reduced motion keeps the light lit", () => {
    expect(glowTerm(0, criticalLedLit(0, false))).toBe(GLOW_GAIN);
    expect(glowTerm(0, criticalLedLit(unlit, true))).toBe(GLOW_GAIN);
    expect(glowTerm(0.5, true)).toBeGreaterThan(0);
    expect(glowTerm(1, true)).toBe(0);
  });
});
