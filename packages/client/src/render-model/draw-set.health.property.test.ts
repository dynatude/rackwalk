// Feature: hall-view, Property 13: Displayed Equipment and Rack health ignore View_Layers and draw
// distance.
// For all displayed states, settings of the View_Layers, and Component_Draw_Distances, the
// Health_State shown on each Equipment item's Status_LEDs and each Rack's Rack_Beacon, on the
// Overview_Map, and counted in the Health_Summary for Equipment is the Health_State the backend
// gives for that Equipment item or Rack, which includes its counted Components, and is unchanged
// by turning any View_Layer off or by changing the Component_Draw_Distance, and every Equipment
// item stays in the drawn set when its Extension's View_Layer is off.
//
// **Validates: Requirements 4.21, 10.5, 10.19**
//
// Each case draws a Layout and state, a geometry, a camera, and two frames of `RenderSettings`
// (`renderSettings` over random on View_Layers, a Component_Draw_Distance from 2 to 40 m, and the
// Reduced_Detail_Mode), plus a third frame with every View_Layer off at the shortest distance. For
// each frame the test takes what is shown: `equipmentHealthState` for every resolved placement
// (the Status_LEDs on both faces), `rackHealthState` for every Rack (the Rack_Beacon and the
// Overview_Map cell, which read the same function), the Equipment part of `healthSummary` under
// the frame's View_Layers, `drawnEquipment`, and `faceIndicators`. All of it must be equal across
// the three frames and equal to the oracle:
// - An Equipment item shows the backend's `health.equipment` entry, Unknown where it is missing,
//   and where it is present that is the most severe of the entity's own Health_State and the
//   Health_States of its Components whose kind counts toward the Equipment (read from the served
//   items and the declaration structure), so the client shows the Equipment entry and not the
//   entity's own one.
// - A Rack shows the backend's `health.racks` entry, Unknown where it is missing.
// - The Health_Summary count for each Equipment_Kind and Health_State tallies the shown states.
// - `drawnEquipment` holds only resolved Equipment and every resolved Equipment item whose box the
//   reference camera-view model finds in the view, whichever View_Layers are on; `faceIndicators`
//   gives both faces of each drawn item.
// About one case in two aims the camera at a Rack face from 0.3 to 6 m, so Components are often
// drawn in one frame and not in another. Counters check that the frames do change the drawn
// Components, that a counted Component that is not drawn often sets its Equipment item's state,
// that Equipment of a layered Extension is drawn while its View_Layer is off, and that some health
// entries are missing.
import {
  type EntityKey,
  type HealthState,
  type KindName,
  type LayoutAndState,
  type PanelFace,
  type RackId,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbPublicDeclarations,
  type PublicDeclarationSet,
} from "../../test/support/arb/declarations.js";
import {
  arbCamera,
  arbGeometryOptions,
  arbLens,
  isBoxInView,
} from "../../test/support/arb/geometry.js";
import { arbLayoutAndState } from "../../test/support/arb/hall-state.js";
import {
  EYE_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  placeHall,
} from "../geometry/place-hall.js";
import { add3, headingOf, scale3, vec3 } from "../geometry/vec.js";
import { equipmentHealthState, rackHealthState } from "../health/displayed-health.js";
import { healthSummary } from "../health/summary.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  type Camera,
  drawnEquipment,
  faceIndicators,
  type RenderSettings,
  renderSettings,
  visibleComponents,
} from "./draw-set.js";

const NUM_RUNS = 120;
const TEST_TIMEOUT_MS = 120_000;

interface Frame {
  layers: string[];
  distance: number;
  reducedDetail: boolean;
}

interface Case {
  set: PublicDeclarationSet;
  response: LayoutAndState;
  options: Partial<GeometryOptions>;
  frames: [Frame, Frame];
  /** Whether the camera faces a Rack face, where the Data_Hall holds a Rack. */
  facing: boolean;
  /** Draws the camera once the geometry is placed. */
  cameraGen: fc.GeneratorValue;
  /** Draws which Equipment and Rack health entries are dropped, about one in four. */
  g: fc.GeneratorValue;
}

/** A camera at eye height 0.3 to 6 m in front of a Rack face, looking at it. */
function arbFacingCamera(geometry: HallGeometry): fc.Arbitrary<Camera> {
  const racks = [...geometry.racks.values()];
  return fc
    .record({
      rack: fc.constantFrom(...racks),
      face: fc.constantFrom<PanelFace>("front", "rear"),
      distance: fc.integer({ min: 300, max: 6_000 }).map((mm) => mm / 1000),
      lens: arbLens(),
    })
    .map(({ rack, face, distance, lens }) => {
      const rect = face === "front" ? rack.frontFace : rack.rearFace;
      const at = add3(rect.center, scale3(rect.normal, distance));
      return {
        ...lens,
        pose: {
          position: vec3(at.x, EYE_HEIGHT, at.z),
          heading: headingOf(scale3(rect.normal, -1)),
          pitch: 0,
        },
      };
    });
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations().chain((set) => {
  const layered = set.declarations.filter((d) => d.viewLayer !== undefined).map((d) => d.name);
  const arbFrame: fc.Arbitrary<Frame> = fc.record({
    layers: fc.subarray(layered),
    distance: fc.oneof(fc.constantFrom(2, 10, 40), fc.integer({ min: 2, max: 40 })),
    reducedDetail: fc.boolean(),
  });
  // The geometry and the camera are built inside the property from the response it receives: a
  // response drawn through `fc.gen()` is rebuilt for each use, so a geometry placed here from one
  // copy could belong to another Layout.
  return fc.record({
    set: fc.constant(set),
    response: fc.boolean().chain((dangling) => arbLayoutAndState(set, { dangling })),
    options: arbGeometryOptions(),
    frames: fc.tuple(arbFrame, arbFrame),
    facing: fc.boolean(),
    cameraGen: fc.gen(),
    g: fc.gen(),
  });
});

/** A copy of the response without the Equipment and Rack health entries that `g` drops. */
function dropHealth(response: LayoutAndState, g: fc.GeneratorValue): LayoutAndState {
  const copy = structuredClone(response);
  for (const record of [copy.health.equipment, copy.health.racks] as Record<string, unknown>[]) {
    for (const key of Object.keys(record).sort()) {
      if (g(fc.integer, { min: 0, max: 3 }) === 0) delete record[key];
    }
  }
  return copy;
}

function severity(state: HealthState): number {
  return SEVERITY_ORDER.indexOf(state);
}

function mostSevere(states: readonly HealthState[]): HealthState {
  return states.reduce<HealthState>(
    (worst, s) => (severity(s) < severity(worst) ? s : worst),
    "Healthy",
  );
}

/** What one frame shows of Equipment and Rack health and of the drawn Equipment. */
function shown(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings: RenderSettings,
  placed: readonly EntityKey[],
  rackIds: readonly RackId[],
) {
  return {
    equipment: placed.map((key) => equipmentHealthState(state, key)),
    racks: rackIds.map((id) => rackHealthState(state, id)),
    summary: healthSummary(state, settings.declarations, settings.layersOn).equipment,
    drawn: drawnEquipment(state, geometry, camera),
    faces: faceIndicators(state, geometry, camera),
  };
}

describe("Feature: hall-view, Property 13: Displayed Equipment and Rack health ignore View_Layers and draw distance", () => {
  it(
    "shows the backend's Equipment and Rack health and draws all Equipment in every frame",
    () => {
      let componentsChanged = 0;
      let hiddenComponentSetsState = 0;
      let layeredEquipmentDrawnWhileOff = 0;
      let missingHealth = 0;

      fc.assert(
        fc.property(arbCase, ({ set, response, options, frames, facing, cameraGen, g }) => {
          const geometry = placeHall(response.dataHall, options);
          const camera: Camera =
            facing && geometry.racks.size > 0
              ? cameraGen(arbFacingCamera, geometry)
              : cameraGen(arbCamera, geometry);
          const served = dropHealth(response, g);
          const state = fromLayoutAndState(served);
          const decls = set.declarations;

          const entityKeys = new Set<EntityKey>(served.entities.map((e) => e.key));
          const placements = served.dataHall.rows.flatMap((row) =>
            row.racks.flatMap((rack) => rack.placements),
          );
          const placed = placements.map((p) => p.entityKey).filter((k) => entityKeys.has(k));
          const kindOf = new Map(placements.map((p) => [p.entityKey, p.equipmentKind]));
          const rackIds = served.dataHall.rows.flatMap((row) => row.racks.map((r) => r.id));

          const settingsOf = (f: Frame) =>
            renderSettings(
              { componentDrawDistance: f.distance, reducedDetailMode: f.reducedDetail },
              new Set(f.layers),
              decls,
            );
          const all = [
            ...frames.map(settingsOf),
            settingsOf({ layers: [], distance: 2, reducedDetail: true }),
          ];
          const views = all.map((s) => shown(state, geometry, camera, s, placed, rackIds));
          const [first] = views;
          if (first === undefined) throw new Error("no frame");

          // Unchanged by the View_Layers and the Component_Draw_Distance (Req 4.21, 10.5, 10.19).
          for (const view of views) expect(view).toEqual(first);

          // Equipment: the backend's entry, which includes the counted Components (Req 10.5).
          const counts = new Map(
            set.structure.componentKinds.map((ck) => [ck.name, ck.countsTowardEquipment]),
          );
          const itemState = (key: string): HealthState =>
            served.health.items[key as EntityKey]?.state ?? "Unknown";
          placed.forEach((key, i) => {
            const entry = served.health.equipment[key];
            expect(first.equipment[i]).toBe(entry?.state ?? "Unknown");
            if (entry !== undefined) {
              const counted = served.components.filter(
                (c) => c.entityKey === key && counts.get(c.kind) === true,
              );
              expect(entry.state).toBe(
                mostSevere([itemState(key), ...counted.map((c) => itemState(c.key))]),
              );
            }
          });

          // Racks: the backend's entry, on the Rack_Beacon and the Overview_Map.
          rackIds.forEach((id, i) => {
            expect(first.racks[i]).toBe(served.health.racks[id]?.state ?? "Unknown");
          });

          // The Health_Summary tallies the shown Equipment states.
          for (const { kind, counts: byState } of first.summary) {
            for (const s of SEVERITY_ORDER) {
              const want = placed.filter(
                (key, i) => kindOf.get(key) === kind && first.equipment[i] === s,
              ).length;
              expect(byState[s]).toBe(want);
            }
          }

          // The drawn Equipment: resolved only, and every one in view (Req 10.19).
          const drawn = new Set(first.drawn);
          const placedSet = new Set(placed);
          for (const key of drawn) expect(placedSet.has(key)).toBe(true);
          const missed = placed.flatMap((key) => {
            const box = geometry.equipment.get(key)?.box;
            return box !== undefined && isBoxInView(camera, box) && !drawn.has(key)
              ? [{ key, box, camera }]
              : [];
          });
          expect(missed).toEqual([]);
          expect(first.faces.map((f) => `${f.entityKey}/${f.face}`)).toEqual(
            first.drawn.flatMap((k) => [`${k}/front`, `${k}/rear`]),
          );

          // Counters.
          const drawnComponents = all.map(
            (s) => new Set(visibleComponents(state, geometry, camera, s)),
          );
          const [c0] = drawnComponents;
          if (
            c0 !== undefined &&
            drawnComponents.some((c) => c.size !== c0.size || [...c].some((k) => !c0.has(k)))
          ) {
            componentsChanged += 1;
          }
          const lastDrawn = drawnComponents[drawnComponents.length - 1] ?? new Set();
          const hiddenSetter = served.components.some((c) => {
            if (counts.get(c.kind) !== true || !drawn.has(c.entityKey) || lastDrawn.has(c.key)) {
              return false;
            }
            const equipment = served.health.equipment[c.entityKey]?.state;
            return (
              equipment !== undefined &&
              equipment !== "Healthy" &&
              itemState(c.key) === equipment &&
              severity(itemState(c.entityKey)) > severity(equipment)
            );
          });
          if (hiddenSetter) hiddenComponentSetsState += 1;
          const layeredExt = new Set(
            decls.filter((d) => d.viewLayer !== undefined).map((d) => d.name),
          );
          const extOfKind = new Map<KindName, string>(
            set.structure.equipmentKinds.map((eq) => [eq.name, eq.extension]),
          );
          if (
            first.drawn.some((k) => {
              const kind = kindOf.get(k);
              return kind !== undefined && layeredExt.has(extOfKind.get(kind) ?? "");
            })
          ) {
            layeredEquipmentDrawnWhileOff += 1;
          }
          if (
            Object.keys(served.health.equipment).length <
            Object.keys(response.health.equipment).length
          ) {
            missingHealth += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );

      expect(componentsChanged).toBeGreaterThan(0);
      expect(hiddenComponentSetsState).toBeGreaterThan(0);
      expect(layeredEquipmentDrawnWhileOff).toBeGreaterThan(0);
      expect(missingHealth).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
