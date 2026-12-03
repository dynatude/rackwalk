// @vitest-environment happy-dom
//
// Unit tests of the Reduced_Detail_Mode table (hall-polish tasks.md, task 14.5; Requirement 27,
// criterion 6; Requirements 3.11, 6.9, 7.7, and 8.11; design choice 27). The real layers update for
// a frame with the mode on or off, or with one bench switch of `RenderSettings.reducedRows` set, and
// the test reads what each row of the table changes: the `LIGHTING` block, the Light_Fixtures, the
// Cold_Aisle perforation, the Rack_Slot numbers, the power strips and cable managers, the face
// shaders' Reduced_Detail branch, the Link style, and the two rows of Requirement 46's table (task
// 66.1): the Pattern_Zone tone and the Relief_Highlight. The glyph atlases, which need a 2D canvas, are
// atlases without glyphs, as in `lighting.test.ts`; no WebGL is needed, since nothing is drawn.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
  type LinkKey,
  type RowId,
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
import { fixedComponent, fixedHall, fixedLink } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { routeLink } from "../geometry/link-route.js";
import { type Vec3, vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import {
  REDUCED_DETAIL_ROWS,
  type ReducedDetailRow,
  type RenderSettings,
} from "../render-model/draw-set.js";
import { buildLinkInstances, linkDimTint, linkStyle } from "../render-model/link-instances.js";
import type { OverheadDim } from "../render-model/overhead-dim.js";
import { BlockMarkLayer } from "./block-mark-layer.js";
import { hallCamera } from "./camera.js";
import { DecorationLayer } from "./decoration-layer.js";
import { EquipmentLayer } from "./equipment-layer.js";
import { createFacePaintMaterial } from "./face-material.js";
import type { FacePaint } from "./face-paint.js";
import { FACE_DETAIL_UNIFORMS, setFacePatternTone, setFaceReducedDetail } from "./face-shapes.js";
import type { GlyphAtlas, GlyphAtlases } from "./glyph-atlas.js";
import type { FrameContext } from "./hall-renderer.js";
import { LIGHTING, setFixtureLight, setLightingStrength, setReliefHighlight } from "./lighting.js";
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
  const glyphs: GlyphAtlases = { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() };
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
    patternZoneTone: FACE_DETAIL_UNIFORMS.rwPatternTone.value === 1,
    reliefHighlight: LIGHTING.uniforms.rwReliefStrength.value === 0,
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
  setFacePatternTone(false);
  setReliefHighlight(true);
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

// ---- The table of Requirement 46 (hall-polish task 66.1; Requirements 3.11, 32.6, 46.3) ----
//
// Two rows change what is drawn: the server and Switch Pattern_Zones as their average tone, and
// the Relief_Highlight left out. The face material reads them from the shared switches; every
// other effect of Requirements 29 to 45 (the Text_Window backlight, the Type_Accent, the painted
// design, the Free_Rack_Position outlines) reads no Reduced_Detail switch.

describe("the Reduced_Detail_Mode table of Requirement 46", () => {
  const paint = {
    texture: {} as unknown,
    reducedTones: new Float32Array(16),
    layerCount: 4,
  } as unknown as FacePaint;

  it("gives every face material the shared Pattern_Zone and Relief_Highlight switches", () => {
    const material = createFacePaintMaterial(paint);
    expect(material.uniforms.rwPatternTone).toBe(FACE_DETAIL_UNIFORMS.rwPatternTone);
    expect(material.uniforms.rwReliefStrength).toBe(LIGHTING.uniforms.rwReliefStrength);
    // The kept effects read no Reduced_Detail switch: the face material holds none but these two.
    expect(material.uniforms.rwReducedDetail).toBeUndefined();
    const shader = material.fragmentShader;
    expect(shader).toContain("if (rwPatternTone > 0.5 && reduced.a > 0.5");
    expect(shader).toContain("rwReliefStrength <= 0.0");
    // The backlight and the Type_Accent are drawn whatever the switches.
    expect(shader).toMatch(/if \(vBacklight\.a > 0\.5\) \{/);
    expect(shader).toContain("colour = mix(colour, vAccentColour, accent);");
    material.dispose();
  });

  it("with the mode on, draws the Pattern_Zones as their tone and leaves out the Relief_Highlight", () => {
    const { update, dispose } = setup();
    update(true);
    expect(FACE_DETAIL_UNIFORMS.rwPatternTone.value).toBe(1);
    expect(LIGHTING.uniforms.rwReliefStrength.value).toBe(0);
    dispose();
  });

  it("with the mode off, draws the Pattern_Zone details and the Relief_Highlight", () => {
    const { update, dispose } = setup();
    update(true);
    update(false);
    expect(FACE_DETAIL_UNIFORMS.rwPatternTone.value).toBe(0);
    expect(LIGHTING.uniforms.rwReliefStrength.value).toBe(1);
    expect(LIGHTING.uniforms.rwLighting.value).toBe(1);
    dispose();
  });

  it("keeps the Free_Rack_Position outlines drawn with the mode on", () => {
    const { geometry } = fixedHall([
      {
        id: "row-1",
        racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [] }],
      },
    ]);
    const withFree = {
      ...geometry,
      decoration: {
        ...geometry.decoration,
        freeRackPositions: [
          ...geometry.decoration.freeRackPositions,
          {
            row: "row-1" as RowId,
            position: 1,
            footprint: { minX: 4, minZ: 0, maxX: 4.6, maxZ: 1.2 },
          },
        ],
      },
    };
    const glyphs: GlyphAtlases = { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() };
    const layer = new DecorationLayer({ scene: new Scene(), glyphs });
    layer.setHall(withFree);
    const camera = hallCamera(
      { position: vec3(1.5, 1.6, 0.2), heading: 0, pitch: 0 },
      16 / 9,
      null,
    );
    layer.update({ camera, time: 0, delta: 16, reducedDetail: true });
    const outlines = layer.freeRackOutlines;
    expect(outlines).not.toBeNull();
    expect(outlines?.visible).toBe(true);
    expect(outlines?.count).toBeGreaterThan(0);
    layer.dispose();
  });
});

// ---- The zone-block marks keep their rows (hall-polish task 46.1; Req 27.6; design choice 35) ----
//
// The Block_Marks, the Block_Tint on the Rack tops with the Row and zone names, and the Links
// dimmed in the Overhead_View have no `ReducedDetailRow`: their instance data is the same with the
// mode on and off. The strips take the floor's `LIGHTING` terms, which the `lighting` row sets to 0.

describe("the zone-block rows of the Reduced_Detail_Mode table", () => {
  const zoned = () =>
    fixedHall(
      ["az-1", "az-2", "az-3"].map((zone, i) => ({
        id: `row-${i + 1}`,
        availabilityZone: zone,
        racks: [{ id: `rack-${i + 1}`, position: 1, slotCount: 20, placements: [] }],
      })),
    );
  const overheadFrame = (reducedDetail: boolean): FrameContext => ({
    camera: hallCamera({ position: vec3(0, 30, 0), heading: 0, pitch: -Math.PI / 2 }, 16 / 9, null),
    time: 0,
    delta: 16,
    reducedDetail,
  });

  it("has no row for the marks, the Rack-top tint, or the Overhead_View dim", () => {
    for (const row of REDUCED_DETAIL_ROWS) expect(row).not.toMatch(/block|top|overhead|dim/i);
  });

  it("keeps the strips, the floor names, and the Rack-top texts equal with the mode on and off", () => {
    const glyphs: GlyphAtlases = { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() };
    const snapshot = (reducedDetail: boolean) => {
      const layer = new BlockMarkLayer({ scene: new Scene(), glyphs, overheadView: () => true });
      layer.setHall(zoned().geometry);
      layer.update(overheadFrame(reducedDetail));
      const strips = layer.stripMesh;
      if (strips === null) throw new Error("no strips");
      const attributes = Object.fromEntries(
        Object.entries(strips.geometry.attributes).map(([name, a]) => [name, Array.from(a.array)]),
      );
      const result = {
        count: strips.count,
        matrices: Array.from(strips.instanceMatrix.array),
        attributes,
        names: layer.names,
        rackTops: layer.rackTopTexts,
        rackTopsVisible: layer.rackTopObject.visible,
        nameVisible: layer.nameObject.visible,
      };
      layer.dispose();
      return result;
    };
    const off = snapshot(false);
    const on = snapshot(true);
    expect(off.count).toBeGreaterThan(0);
    expect(off.names.length).toBeGreaterThan(0);
    expect(off.rackTops.length).toBeGreaterThan(0);
    expect(on).toEqual(off);
  });

  it("gives the strips the floor's LIGHTING terms, which the mode sets to 0", () => {
    const glyphs: GlyphAtlases = { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() };
    const layer = new BlockMarkLayer({ scene: new Scene(), glyphs });
    layer.setHall(zoned().geometry);
    const material = layer.stripMesh?.material as ShaderMaterial;
    expect(material.uniforms.rwLighting).toBe(LIGHTING.uniforms.rwLighting);
    setLightingStrength(0);
    expect((material.uniforms.rwLighting as { value: number }).value).toBe(0);
    layer.dispose();
  });

  it("keeps the Block_Tint on the Rack tops equal with the mode on and off", () => {
    const glyphs: GlyphAtlases = { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() };
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
    const snapshot = (reducedDetail: boolean) => {
      const layer = new StaticHallLayer({
        scene: new Scene(),
        glyphs,
        reducedMotion: () => false,
        registry,
        declarations: () => [],
        overheadView: () => true,
      });
      const { state, geometry } = zoned();
      layer.setHall(geometry, state);
      layer.update(overheadFrame(reducedDetail));
      const tops: number[][] = [];
      layer.object.traverse((o: Object3D) => {
        const attribute = o instanceof InstancedMesh ? o.geometry.getAttribute("topColour") : null;
        if (attribute) tops.push(Array.from(attribute.array));
      });
      const result = { overheadTops: layer.overheadTops, tops };
      layer.dispose();
      return result;
    };
    const off = snapshot(false);
    expect(off.overheadTops).toBe(true);
    expect(off.tops.length).toBeGreaterThan(0);
    expect(snapshot(true)).toEqual(off);
  });

  it("keeps the Overhead_View dim of each Link equal with the mode on and off", () => {
    const e1 = "c1:host-1" as EntityKey;
    const e2 = "c1:host-2" as EntityKey;
    const [p1, p2, p3] = ["c1:port-1", "c1:port-2", "c1:port-3"] as ComponentKey[] as [
      ComponentKey,
      ComponentKey,
      ComponentKey,
    ];
    const cableA = "c1:cable-a" as LinkKey;
    const cableB = "c1:cable-b" as LinkKey;
    const { state, geometry } = fixedHall(
      [
        {
          id: "row-1",
          racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [[e1, 10, 1]] }],
        },
        {
          id: "row-2",
          racks: [{ id: "rack-2", position: 1, slotCount: 20, placements: [[e2, 10, 1]] }],
        },
      ],
      {
        components: [
          fixedComponent(p1, e1, "rear"),
          fixedComponent(p2, e2, "rear"),
          fixedComponent(p3, e1, "rear"),
        ],
        links: [fixedLink(cableA, p1, p2), fixedLink(cableB, p1, p3)],
      },
    );
    const routes = new Map<LinkKey, readonly Vec3[]>();
    for (const key of [cableA, cableB]) {
      const link = state.links.get(key);
      const points = link && routeLink(geometry, state, link, { route: "overhead-trays" });
      if (points === undefined) throw new Error("no route");
      routes.set(key, points);
    }
    const linkDecls: ExtensionDeclarationPublic[] = [
      {
        name: "net",
        entityKinds: [],
        equipmentKinds: [],
        rackKinds: [],
        componentKinds: [],
        linkKinds: [
          {
            name: "Cable" as KindName,
            route: "overhead-trays",
            appearanceId: "cable",
            fields: [],
            features: [],
          },
        ],
        associationKinds: [],
        viewLayer: "Network",
        operations: [],
      },
    ];
    const registry = buildAppearanceRegistry([
      { extension: "net", appearances: { link: [{ id: "cable", lineStyle: "patch" }] } },
    ]).registry;
    const overhead: OverheadDim = {
      active: true,
      kept: new Set([cableB]),
      frameTintOf: (key) => (key === e1 ? "#506070" : "#708090"),
    };
    const tints = (reducedDetail: boolean) => {
      const set = buildLinkInstances(state, routes, {
        declarations: linkDecls,
        registry,
        reducedDetail,
      });
      return set.instances.map((instance) => [
        instance.key,
        linkDimTint(instance, undefined, overhead),
      ]);
    };
    const off = tints(false);
    expect(off).toEqual([
      [cableA, "#506070"],
      [cableB, undefined],
    ]);
    expect(tints(true)).toEqual(off);
  });
});
