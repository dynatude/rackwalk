// @vitest-environment happy-dom
//
// Unit tests of the Reduced_Detail_Mode table (hall-polish tasks.md, task 14.5; Requirement 27,
// criterion 6; Requirements 3.11, 6.9, 7.7, and 8.11; design choice 27). The real layers update for
// a frame with the mode on or off, or with one bench switch of `RenderSettings.reducedRows` set, and
// the test reads what each row of the table changes: the `LIGHTING` block, the Light_Fixtures, the
// Cold_Aisle perforation, the Rack_Slot numbers, the power strips and cable managers, the face
// shaders' Reduced_Detail branch, and the Link style. The glyph atlases, which need a 2D canvas, are
// atlases without glyphs, as in `lighting.test.ts`; no WebGL is needed, since nothing is drawn.
import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
} from "@rackwalk/contract";
import {
  DataTexture,
  InstancedMesh,
  type Mesh,
  type Object3D,
  Scene,
  type ShaderMaterial,
} from "three";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import {
  REDUCED_DETAIL_ROWS,
  type ReducedDetailRow,
  type RenderSettings,
} from "../render-model/draw-set.js";
import { linkStyle } from "../render-model/link-instances.js";
import { hallCamera } from "./camera.js";
import { DecorationLayer } from "./decoration-layer.js";
import { EquipmentLayer } from "./equipment-layer.js";
import { FACE_DETAIL_UNIFORMS, setFaceReducedDetail } from "./face-shapes.js";
import type { GlyphAtlas, GlyphAtlases } from "./glyph-atlas.js";
import type { FrameContext } from "./hall-renderer.js";
import { LIGHTING, setFixtureLight, setLightingStrength } from "./lighting.js";
import { LinkLayer } from "./link-layer.js";
import { StaticHallLayer } from "./static-hall.js";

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

/** Every layer that takes a row of the table, on one fixed Data_Hall, with shared settings. */
function setup() {
  const glyphs: GlyphAtlases = { medium: emptyAtlas(), bold: emptyAtlas() };
  const scene = new Scene();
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
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
  const settings: RenderSettings = {
    effectiveDrawDistance: 10,
    layersOn: new Set(),
    reducedDetail: false,
    declarations: DECLARATIONS,
  };
  const staticHall = new StaticHallLayer({
    scene,
    glyphs,
    reducedMotion: () => false,
    registry,
    declarations: () => DECLARATIONS,
    renderSettings: () => settings,
  });
  staticHall.setHall(geometry, state);
  const equipment = new EquipmentLayer({
    scene,
    glyphs: glyphs.medium,
    registry,
    threeParts: [COMPUTE_THREE_PART],
    reducedMotion: () => false,
    cullSettings: () => settings,
  });
  equipment.setHall({ state, geometry, declarations: DECLARATIONS });
  const decoration = new DecorationLayer({ scene, glyphs, renderSettings: () => settings });
  decoration.setHall(geometry);
  const links = new LinkLayer({
    parent: scene,
    source: () => ({ state, geometry, settings, registry }),
  });
  const camera = hallCamera({ position: vec3(1.5, 1.6, 0.2), heading: 0, pitch: 0 }, 16 / 9, null);
  const update = (reducedDetail: boolean): void => {
    settings.reducedDetail = reducedDetail;
    const frame: FrameContext = { camera, time: 0, delta: 16, reducedDetail };
    for (const layer of [staticHall, equipment, decoration, links]) layer.update(frame);
  };

  // The static hall's children in the order `StaticHallLayer` adds them: the labels, the Rack_Slot
  // numbers, the Rack boxes, the power strips and cable managers, the bands, then the beacons.
  const [labels, slotNumbers, rackBoxes, fittings, ...rest] = staticHall.object.children as [
    Object3D,
    Object3D,
    Object3D,
    Object3D,
    ...Object3D[],
  ];
  const floor = decoration.meshes[0] as Mesh;
  const linkMesh = links.object.children[0] as Mesh;
  const uniform = (mesh: Mesh, name: string): number =>
    ((mesh.material as ShaderMaterial).uniforms[name] as { value: number }).value;

  /** Whether each row's Reduced_Detail treatment applies after the last update. */
  const reducedRows = (): Record<ReducedDetailRow, boolean> => ({
    slotNumbers: !slotNumbers.visible,
    faceFineDetail: FACE_DETAIL_UNIFORMS.rwReducedDetail.value === 1,
    perforation: uniform(floor, "perforation") === 0,
    lightFixtures: LIGHTING.uniforms.rwFixtureLight.value === 0,
    lighting: LIGHTING.uniforms.rwLighting.value === 0,
    rearFittings: !fittings.visible,
    linkStyle: uniform(linkMesh, "shading") === 0,
  });
  /** The objects of the kept rows: frames, boxes, bands, beacons, labels, floor, walls, Equipment. */
  const kept = (): Object3D[] => [
    labels,
    rackBoxes,
    ...rest,
    ...decoration.meshes,
    ...equipment.object.children,
  ];
  const dispose = (): void => {
    for (const layer of [staticHall, equipment, decoration, links]) layer.dispose();
  };
  return { settings, update, reducedRows, kept, fittings, slotNumbers, dispose };
}

const ALL = (value: boolean): Record<ReducedDetailRow, boolean> =>
  Object.fromEntries(REDUCED_DETAIL_ROWS.map((row) => [row, value])) as Record<
    ReducedDetailRow,
    boolean
  >;

afterEach(() => {
  setLightingStrength(1);
  setFixtureLight(true);
  setFaceReducedDetail(false);
});

describe("the Reduced_Detail_Mode table", () => {
  it("finds the layer objects that the rows change", () => {
    const { fittings, slotNumbers, dispose } = setup();
    expect(fittings).toBeInstanceOf(InstancedMesh);
    expect(slotNumbers).not.toBeInstanceOf(InstancedMesh);
    dispose();
  });

  it("with the mode on, leaves out, strips, or simplifies each row the table names", () => {
    const { update, reducedRows, dispose } = setup();
    update(true);
    expect(reducedRows()).toEqual(ALL(true));
    // The `LIGHTING` block at 0 and the Light_Fixtures as unlit strips; the fog is not part of it.
    expect(LIGHTING.uniforms.rwLighting.value).toBe(0);
    expect(LIGHTING.uniforms.rwFixtureLight.value).toBe(0);
    dispose();
  });

  it("with the mode on, keeps every other effect drawn", () => {
    const { update, kept, dispose } = setup();
    update(true);
    const objects = kept();
    expect(objects.length).toBeGreaterThan(4);
    for (const object of objects) expect(object.visible, object.name || object.type).toBe(true);
    dispose();
  });

  it("with the mode off, draws every effect", () => {
    const { update, reducedRows, kept, dispose } = setup();
    update(true);
    update(false);
    expect(reducedRows()).toEqual(ALL(false));
    expect(LIGHTING.uniforms.rwLighting.value).toBe(1);
    expect(LIGHTING.uniforms.rwFixtureLight.value).toBe(1);
    for (const object of kept()) expect(object.visible).toBe(true);
    dispose();
  });

  it.each(REDUCED_DETAIL_ROWS)("the bench switch %s applies its one row alone", (row) => {
    const { settings, update, reducedRows, dispose } = setup();
    settings.reducedRows = new Set([row]);
    update(false);
    expect(reducedRows()).toEqual({ ...ALL(false), [row]: true });
    dispose();
  });

  it("draws the Links as simple lines in the mode and as ribbons without it", () => {
    expect(linkStyle("appearance", true)).toMatchObject({ style: "pixel-line", worldWidth: 0 });
    expect(linkStyle("appearance", false).style).not.toBe("pixel-line");
  });
});
