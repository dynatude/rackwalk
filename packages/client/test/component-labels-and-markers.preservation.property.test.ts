// Feature: component-labels-and-marker-overlap, Property 3: Preservation - Equipment drawing, label text, and Component looks are unchanged
//
// **Validates: Requirements 3.4, 3.6, 3.8, 3.9, 3.10, 3.11**
//
// The preservation test of bugfix task 4 (design.md, Preservation Checking, test cases 1, 2, 3,
// and 8), written and first run on the unfixed code. Its parts:
// - Recorded baseline. Cases drawn from a fixed seed (`BASELINE_SEED`) over `arbHallState()`
//   (generated declarations from `arbPublicDeclarations()`, a displayed state over them, and
//   client parts from `arbClientParts`). For each case the test takes one SHA-256 digest
//   (`digestOf`, `test/support/digest.ts`) of the `buildEquipmentInstances` output (group
//   `equipment`) and one of the Component looks (group `component-looks`): per resolved Component
//   the `componentInstance` fields `key`, `entityKey`, `kind`, `panelFace`, `right`, `up`,
//   `normal`, `health`, `colour`, `icon`, `cue`, `appearance`, `shapeKey`, the label text, and the
//   label colour. `center`, `size`, `label.frame`, the label bounds, and `label.height` are left
//   out, because the fix changes them on purpose. Run with `RACKWALK_RECORD_BASELINE=1`, the test
//   writes the digests to `test/support/component-labels-baseline.json`; every other run compares
//   with that file, and a missing file fails.
// - Direct checks: a face without Components or with its View_Layer off draws no marker and no
//   label; the Status_LED shows the Equipment item's Health_State, counted Components included,
//   whether or not they are drawn.
// The backend part of case 8 (no file under `packages/backend/src/` changes) is checked by the
// backend tests, which this fix leaves unchanged.
//
// Feature: component-labels-and-marker-overlap, Property 4: Preservation - Every position reader agrees with the drawn marker
//
// **Validates: Requirements 3.1, 3.2, 3.3, 3.5, 3.7**
//
// The preservation test of bugfix task 5 (design.md, Preservation Checking, test cases 4 to 7).
// These properties compare the readers with each other, so they need no baseline. Each runs on the
// geometry placed without a face furniture table (`placeHall`) and with one (`placeWithTable`,
// `test/support/face-footprints.ts`; the same geometry on the unfixed code):
// - Reader agreement: `componentPosition`, the marker centre of `componentInstance`, the position
//   that `visibleComponents` tests against the draw distance (drawn at exactly that distance, not
//   drawn just inside it), the first or last point of each `routeLink` route ending at the
//   Component, and the Component outline centre of `highlightInstance` less
//   `MARKER_DEPTH / 2 + COMPONENT_OUTLINE_STANDOFF` along the normal are one point. The tooltip
//   anchor of a Component (`InputController#focusTooltip`, and the hover tooltip at the picked
//   Component) projects `componentPosition` itself, so it is that point by construction.
// - Picking: a ray at a point inside a drawn Component's cell (`componentCellRect`, 1e-6 m from
//   its edges) on the plane `COMPONENT_FACE_OFFSET` off the face picks that Component; a ray at a
//   point of the face outside every cell picks the Equipment item.
// - Order and fit: shuffled arrival orders give the same cells, in code-unit key order and in
//   reading order; each marker fits its cell with edge ≤ `MAX_MARKER_SIZE`; no two markers of a
//   face overlap.
// - Draw distance and single Component: `visibleComponents` holds every on-layer Component that
//   the reference camera-view model shows within the effective Component_Draw_Distance, faces with
//   one Component included, and nothing beyond it, also under the Reduced_Detail_Mode.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  KindName,
  PanelFace,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  COMPONENT_FACE_OFFSET,
  componentCell,
  componentFace,
  componentPosition,
  faceComponents,
} from "../src/geometry/component-position.js";
import { routeLink } from "../src/geometry/link-route.js";
import { type HallGeometry, placeHall } from "../src/geometry/place-hall.js";
import {
  add3,
  distance3,
  type Mat4,
  type PlaneRect,
  planeRectLocal,
  rayThrough,
  scale3,
  type Vec3,
  vec3,
} from "../src/geometry/vec.js";
import { equipmentHealthState } from "../src/health/displayed-health.js";
import { summaryHighlight } from "../src/health/summary.js";
import { pickRay } from "../src/navigation/pick.js";
import {
  type AppearanceRegistry,
  buildAppearanceRegistry,
} from "../src/render-model/appearances.js";
import {
  type ComponentInstanceContext,
  componentInstance,
  MARKER_DEPTH,
  MAX_MARKER_SIZE,
} from "../src/render-model/component-instances.js";
import {
  REDUCED_DETAIL_DRAW_DISTANCE,
  type RenderSettings,
  renderSettings,
  visibleComponents,
} from "../src/render-model/draw-set.js";
import { buildEquipmentInstances } from "../src/render-model/equipment-instances.js";
import {
  COMPONENT_OUTLINE_STANDOFF,
  HIGHLIGHT_OFFSETS,
  HIGHLIGHT_SEGMENT_STRIDE,
  type HighlightInput,
  highlightInstance,
  SELECTED_STYLE,
} from "../src/render-model/highlight-instances.js";
import { linkKindOf } from "../src/render-model/link-instances.js";
import { hallCamera } from "../src/renderer/camera.js";
import { resolveAssociations } from "../src/selection/associations.js";
import { type DisplayedState, isEquipmentResolved } from "../src/state/displayed-state.js";
import { arbClientParts, arbPublicDeclarations } from "./support/arb/declarations.js";
import {
  arbCamera,
  arbGeometryOptions,
  arbLens,
  type Camera,
  facesCamera,
  isPointInView,
  poseOf,
} from "./support/arb/geometry.js";
import { arbDisplayedState } from "./support/arb/hall-state.js";
import { digestOf } from "./support/digest.js";
import {
  componentCellRect,
  type FaceRect,
  markerFootprint,
  placeWithTable,
  rectsOverlap,
} from "./support/face-footprints.js";
import { fixedAtlasLayout } from "./support/glyph-atlas.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 300_000;
const FACES: readonly PanelFace[] = ["front", "rear"];

interface HallCase {
  state: DisplayedState;
  declarations: readonly ExtensionDeclarationPublic[];
  registry: AppearanceRegistry;
  geometry: HallGeometry;
  layersOn: ReadonlySet<string>;
}

/** A generated hall over generated declarations and client parts, with some View_Layers on. */
const arbHallState = (): fc.Arbitrary<HallCase> =>
  arbPublicDeclarations().chain((set) =>
    fc
      .record({
        state: fc.oneof(
          { weight: 3, arbitrary: arbDisplayedState(set, { maxComponentsPerEntity: 4 }) },
          { weight: 1, arbitrary: arbDisplayedState(set, { dangling: true }) },
        ),
        parts: arbClientParts(set),
        layers: fc.subarray(set.declarations.map((d) => d.name)),
      })
      .map(({ state, parts, layers }) => ({
        state,
        declarations: set.declarations,
        registry: buildAppearanceRegistry(parts).registry,
        geometry: placeHall(state.layout),
        layersOn: new Set(layers),
      })),
  );

const contextOf = (c: HallCase): ComponentInstanceContext => ({
  declarations: c.declarations,
  registry: c.registry,
});

function equipmentOutputs(c: HallCase) {
  return buildEquipmentInstances({
    state: c.state,
    geometry: c.geometry,
    registry: c.registry,
    declarations: c.declarations,
  });
}

/** The looks of every resolved Component, in key order, without what the fix moves. */
function componentLooks(c: HallCase) {
  const keys = [...c.state.components.keys()].sort();
  return keys.map((key) => {
    const i = componentInstance(c.state, c.geometry, key, contextOf(c));
    if (i === undefined) return { key, instance: null };
    return {
      key: i.key,
      entityKey: i.entityKey,
      kind: i.kind,
      panelFace: i.panelFace,
      right: i.right,
      up: i.up,
      normal: i.normal,
      health: i.health,
      colour: i.colour,
      icon: i.icon,
      cue: i.cue ?? null,
      appearance: i.appearance,
      shapeKey: i.shapeKey,
      label: i.label === undefined ? null : { text: i.label.text, color: i.label.color },
    };
  });
}

// ---- The recorded baseline --------------------------------------------------------------------

const BASELINE_SEED = 20_261_128;
const BASELINE_URL = new URL("./support/component-labels-baseline.json", import.meta.url);
const BASELINE_PATH = "packages/client/test/support/component-labels-baseline.json";
const BASELINE_ABOUT =
  "SHA-256 digests of the outputs of the unfixed code for the preservation cases of the bugfix " +
  "component-labels-and-marker-overlap " +
  "(test/component-labels-and-markers.preservation.property.test.ts). Recorded once with " +
  "RACKWALK_RECORD_BASELINE=1 before the fix; never re-record after it. The spec hall-polish " +
  "re-recorded it once with RACKWALK_RECORD_BASELINE=1 for its Rack_Frame geometry and the " +
  "0.480 m Equipment face (decisions item 16), and once more for the Cooling_Units at the outer " +
  "Row ends (task 8.2, decisions item 28), which move every Rack along x on purpose. Hall-view " +
  "task 28.7 re-recorded it once for the zone blocks of Requirement 11 (design choices 29 to " +
  "31; decisions items 43 to 53), which move the Rows along the hall, fix the side widths, and " +
  "set each Row's facing from its order within its block on purpose. Hall-polish task 51.2 " +
  "re-recorded it once with RACKWALK_RECORD_BASELINE=1 for the 1.0 m Rack depth (RACK_DEPTH " +
  "1.2 to 1.0 m in geometry/place-hall.ts, Requirement 39, design choice 39, decisions item " +
  "93), which moves the Rows and the Equipment faces along the hall (z only) on purpose. " +
  "Hall-polish task 53.4 re-recorded it once with RACKWALK_RECORD_BASELINE=1 for the side " +
  "width W of task 53.1 (the longest Row rounded up to a multiple of 5, at least 5; Requirement " +
  "44, design choice 48, decisions item 88), which moves every Row and its Equipment faces " +
  "across the hall (x only) on purpose; with the earlier width, every recorded digest was " +
  "unchanged. Hall-polish task 57.2 re-recorded it once with RACKWALK_RECORD_BASELINE=1 for " +
  "the Kind_Tag in place of the 80 mm marker band (Requirement 32; design choice 46; decisions " +
  "item 90), which replaces each face marker's band and letters by the Kind_Tag plate and its " +
  "letters on purpose, and for the marker patterns plain-tag and single-border-tag of the " +
  "generated appearances in place of diagonal-hatch-band and dot-grid-band; with the former " +
  "band and pattern names, every recorded digest was unchanged. Hall-polish task 60.2 " +
  "re-recorded it once with RACKWALK_RECORD_BASELINE=1 for the front faces drawn in the zones of " +
  "their Face_Designs (Requirements 29 to 31 and 35; design choices 36 and 37): the entity's " +
  "name in the Name_Zone, the Status_LED, its icon, and the Power_Indicator in the Control_Zone, " +
  "the texts in their Text_Windows, the Kind_Tag plate in the Pattern_Zone tone, the plate's " +
  "Face_Design layer, and the Type_Accent, which change the Equipment instances on purpose; " +
  "every Component-look digest was unchanged. Hall-polish task 60.5 re-recorded it once with " +
  "RACKWALK_RECORD_BASELINE=1 for the data that the lit Text_Windows read (Requirement 31, " +
  "criteria 6 to 13): each plate's Text_Window rectangles (PlateInstance.windows) and each " +
  "face's and Kind_Tag's cut texts (scrolling), which are added on purpose; with those fields " +
  "left out, every recorded digest was unchanged. Hall-polish task 62.4 re-recorded it once with " +
  "RACKWALK_RECORD_BASELINE=1 for the Power_Button's cap and ring and the Ring_Form on each " +
  "VM_Server's Power_Indicator (PowerIndicatorInstance.cap, ring, and ringForm; Requirements 36 " +
  "and 37), which are added on purpose; with those fields left out, every recorded digest was " +
  "unchanged. Hall-polish task 70.5 re-recorded it once with RACKWALK_RECORD_BASELINE=1 for the " +
  "2.0 m default aisle (DEFAULT_AISLE_WIDTH 3.0 to 2.0 m in geometry/place-hall.ts, " +
  "Requirement 39, criterion 2, design choice 51, decisions item 111), which moves the Rows and " +
  "their Equipment along the hall (z only) on purpose and changes only equipment digests; with " +
  "the earlier width, every recorded digest was unchanged.";

interface BaselineFs {
  readFile(path: URL, encoding: "utf8"): Promise<string>;
  writeFile(path: URL, data: string, encoding: "utf8"): Promise<void>;
}

async function nodeFs(): Promise<BaselineFs> {
  const specifier = "node:fs/promises";
  return (await import(/* @vite-ignore */ specifier)) as BaselineFs;
}

function environmentVariable(name: string): string | undefined {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc !== "object" || proc === null) return undefined;
  const env: unknown = Reflect.get(proc, "env");
  if (typeof env !== "object" || env === null) return undefined;
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" ? value : undefined;
}

const RECORDING = environmentVariable("RACKWALK_RECORD_BASELINE") === "1";
const caseId = (group: string, i: number) => `${group}/${String(i).padStart(3, "0")}`;

async function baselineDigests(): Promise<Map<string, string>> {
  const cases = fc.sample(arbHallState(), { seed: BASELINE_SEED, numRuns: NUM_RUNS });
  const out = new Map<string, string>();
  for (const [i, c] of cases.entries()) {
    out.set(caseId("equipment", i), await digestOf(equipmentOutputs(c)));
    out.set(caseId("component-looks", i), await digestOf(componentLooks(c)));
  }
  return out;
}

describe("Property 3: Preservation - Equipment drawing, label text, and Component looks are unchanged", () => {
  it(
    "gives the recorded Equipment instances and Component looks",
    async () => {
      const digests = await baselineDigests();
      const fs = await nodeFs();
      if (RECORDING) {
        const sorted = Object.fromEntries([...digests].sort(([a], [b]) => (a < b ? -1 : 1)));
        const file = { about: BASELINE_ABOUT, seed: BASELINE_SEED, digests: sorted };
        await fs.writeFile(BASELINE_URL, `${JSON.stringify(file, null, 2)}\n`, "utf8");
        return;
      }
      let text: string;
      try {
        text = await fs.readFile(BASELINE_URL, "utf8");
      } catch (error) {
        throw new Error(
          `The recorded baseline ${BASELINE_PATH} is missing. Record it once on the unfixed ` +
            `code with RACKWALK_RECORD_BASELINE=1 (${String(error)}).`,
        );
      }
      const recorded = JSON.parse(text) as { seed: number; digests: Record<string, string> };
      expect(recorded.seed, "the baseline was recorded with this seed").toBe(BASELINE_SEED);
      expect(Object.keys(recorded.digests).sort()).toEqual([...digests.keys()].sort());
      const changed = [...digests]
        .filter(([id, digest]) => recorded.digests[id] !== digest)
        .map(([id]) => id);
      expect(changed, "these cases differ from the recorded baseline").toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "draws no marker and no label on a face without Components or with its View_Layer off",
    () => {
      fc.assert(
        fc.property(arbHallState(), (c) => {
          const facesWith = new Set<string>();
          for (const [key, component] of c.state.components) {
            const placed = componentFace(c.geometry, c.state, key);
            const instance = componentInstance(c.state, c.geometry, key, contextOf(c));
            if (placed === undefined) {
              expect(instance).toBeUndefined();
              continue;
            }
            facesWith.add(`${component.entityKey}|${placed.panelFace}`);
          }
          const settings = renderSettings(
            { componentDrawDistance: 10, reducedDetailMode: false },
            c.layersOn,
            c.declarations,
          );
          // The first declaration of a kind decides; one without a View_Layer is always on.
          const onKind = (kind: string) => {
            const decl = c.declarations.find((d) => d.componentKinds.some((k) => k.name === kind));
            return decl === undefined || decl.viewLayer === undefined || c.layersOn.has(decl.name);
          };
          for (const eq of c.geometry.equipment.values()) {
            for (const face of FACES) {
              const rect = face === "front" ? eq.frontFace : eq.rearFace;
              const eye = vec3(
                rect.center.x + rect.normal.x * 1,
                rect.center.y,
                rect.center.z + rect.normal.z * 1,
              );
              const heading = Math.atan2(rect.center.x - eye.x, rect.center.z - eye.z);
              const camera = hallCamera(poseOf(eye, heading), 16 / 9, c.geometry.bounds);
              for (const key of visibleComponents(c.state, c.geometry, camera, settings)) {
                const component = c.state.components.get(key);
                expect(component).toBeDefined();
                if (component === undefined) continue;
                expect(onKind(component.kind), `${key} is drawn with its View_Layer off`).toBe(
                  true,
                );
                const placed = componentFace(c.geometry, c.state, key);
                expect(facesWith.has(`${component.entityKey}|${placed?.panelFace}`)).toBe(true);
              }
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "shows the Equipment item's Health_State, counted Components included, on its Status_LEDs",
    () => {
      fc.assert(
        fc.property(arbHallState(), (c) => {
          for (const [key, instance] of equipmentOutputs(c)) {
            expect(isEquipmentResolved(c.state, key)).toBe(true);
            const expected = equipmentHealthState(c.state, key);
            expect(instance.health).toBe(expected);
            expect(instance.front.led.health).toBe(expected);
            expect(instance.rear.led.health).toBe(expected);
            expect(instance.front.led.blinks).toBe(expected === "Critical");
          }
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );
});

// ---- Property 4: the position readers ---------------------------------------------------------

/** A hall case of Property 4: geometry options, with or without a table, and every layer on. */
interface ReaderCase extends HallCase {
  withTable: boolean;
}

const ATLAS = fixedAtlasLayout();

const arbReaderCase = (): fc.Arbitrary<ReaderCase> =>
  arbPublicDeclarations().chain((set) =>
    fc
      .record({
        state: fc.oneof(
          { weight: 3, arbitrary: arbDisplayedState(set, { maxComponentsPerEntity: 6 }) },
          { weight: 1, arbitrary: arbDisplayedState(set, { dangling: true }) },
        ),
        parts: arbClientParts(set),
        options: arbGeometryOptions(),
        withTable: fc.boolean(),
        layers: fc.subarray(set.declarations.map((d) => d.name)),
      })
      .map(({ state, parts, options, withTable, layers }) => {
        const registry = buildAppearanceRegistry(parts).registry;
        const geometry = withTable
          ? placeWithTable(state.layout, set.declarations, registry, ATLAS, options)
          : placeHall(state.layout, options);
        return {
          state,
          declarations: set.declarations,
          registry,
          geometry,
          layersOn: new Set(layers),
          withTable,
        };
      }),
  );

/** Every Extension's View_Layer on. */
const allLayers = (c: HallCase): ReadonlySet<string> => new Set(c.declarations.map((d) => d.name));

/** Whether the Component_Kind is on: declared by an Extension whose View_Layer is on or that has none. */
function kindOn(
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
  kind: KindName,
): boolean {
  const owner = decls.find((d) => d.componentKinds.some((k) => k.name === kind));
  return owner !== undefined && (owner.viewLayer === undefined || layersOn.has(owner.name));
}

interface PlacedComponent {
  key: ComponentKey;
  kind: KindName;
  position: Vec3;
  face: PlaneRect;
  panelFace: PanelFace;
  entityKey: EntityKey;
}

/** The resolved Components on a placed, resolved Equipment item, with their positions. */
function placedComponents(c: HallCase): PlacedComponent[] {
  const out: PlacedComponent[] = [];
  for (const [key, component] of c.state.components) {
    if (!isEquipmentResolved(c.state, component.entityKey)) continue;
    const position = componentPosition(c.geometry, c.state, key);
    const placed = componentFace(c.geometry, c.state, key);
    if (position === undefined || placed === undefined) continue;
    out.push({
      key,
      kind: component.kind,
      position,
      face: placed.face,
      panelFace: placed.panelFace,
      entityKey: component.entityKey,
    });
  }
  return out;
}

/** A level camera `out` metres in front of the point, along the normal, looking at it. */
function cameraFacing(point: Vec3, normal: Vec3, out: number): Camera {
  const eye = add3(point, scale3(normal, out));
  const heading = Math.atan2(point.x - eye.x, point.z - eye.z);
  return { fovY: Math.PI / 3, aspect: 16 / 9, near: 0.05, far: 500, pose: poseOf(eye, heading) };
}

/** The world point of face-local (u, v), `offset` off the face. */
const facePoint = (face: PlaneRect, u: number, v: number, offset: number): Vec3 =>
  add3(
    add3(face.center, scale3(face.right, u)),
    add3(scale3(face.up, v), scale3(face.normal, offset)),
  );

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The centre of the bounding box of every segment end of a highlight: the outline's centre. */
function outlineCentre(segments: Float32Array): Vec3 {
  const lo = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const hi = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let o = 0; o < segments.length; o += HIGHLIGHT_SEGMENT_STRIDE) {
    for (const at of [HIGHLIGHT_OFFSETS.start, HIGHLIGHT_OFFSETS.end]) {
      for (let a = 0; a < 3; a++) {
        const value = segments[o + at + a] as number;
        lo[a] = Math.min(lo[a] as number, value);
        hi[a] = Math.max(hi[a] as number, value);
      }
    }
  }
  const mid = (a: number) => ((lo[a] as number) + (hi[a] as number)) / 2;
  return vec3(mid(0), mid(1), mid(2));
}

const expectNear = (actual: Vec3, expected: Vec3, digits: number, what: string) => {
  expect(actual.x, `${what} (x)`).toBeCloseTo(expected.x, digits);
  expect(actual.y, `${what} (y)`).toBeCloseTo(expected.y, digits);
  expect(actual.z, `${what} (z)`).toBeCloseTo(expected.z, digits);
};

const highlightInputOf = (c: HallCase, layersOn: ReadonlySet<string>): HighlightInput => ({
  state: c.state,
  geometry: c.geometry,
  declarations: c.declarations,
  layersOn,
  selection: { kind: "none" },
  associations: resolveAssociations(c.state, { kind: "none" }, layersOn, c.declarations),
  summary: summaryHighlight(c.state, c.geometry, null),
});

/** A fraction from 0 to 1 in millionths. */
const fraction = fc.integer({ min: 0, max: 1_000_000 }).map((n) => n / 1_000_000);
const EDGE = 1e-6;

/** The point `f` of the way from `lo + EDGE` to `hi - EDGE`, or undefined when that is empty. */
const inside = (lo: number, hi: number, f: number): number | undefined =>
  hi - lo <= 2 * EDGE ? undefined : lo + EDGE + f * (hi - lo - 2 * EDGE);

describe("Property 4: Preservation - Every position reader agrees with the drawn marker", () => {
  it(
    "gives one point per Component in every reader, with and without a table",
    () => {
      const seen = { components: 0, routes: 0, highlights: 0, table: 0 };
      fc.assert(
        fc.property(arbReaderCase(), (c) => {
          if (c.withTable) seen.table += 1;
          const layersOn = allLayers(c);
          const base = renderSettings(
            { componentDrawDistance: 10, reducedDetailMode: false },
            layersOn,
            c.declarations,
          );
          const input = highlightInputOf(c, layersOn);
          for (const p of placedComponents(c)) {
            seen.components += 1;
            const instance = componentInstance(c.state, c.geometry, p.key, contextOf(c));
            expect(instance?.center, `marker centre of ${p.key}`).toEqual(p.position);

            if (kindOn(c.declarations, layersOn, p.kind)) {
              const camera = cameraFacing(p.position, p.face.normal, 1);
              const d = distance3(camera.pose.position, p.position);
              const at = (distance: number): RenderSettings => ({
                ...base,
                effectiveDrawDistance: distance,
              });
              expect(
                visibleComponents(c.state, c.geometry, camera, at(d)).includes(p.key),
                `${p.key} is drawn at exactly its distance`,
              ).toBe(true);
              expect(
                visibleComponents(c.state, c.geometry, camera, at(d * (1 - 1e-9))).includes(p.key),
                `${p.key} is not drawn just inside its distance`,
              ).toBe(false);

              const highlight = highlightInstance(input, p.key, SELECTED_STYLE);
              expect(highlight, `highlight of ${p.key}`).toBeDefined();
              if (highlight !== undefined) {
                seen.highlights += 1;
                const centre = outlineCentre(highlight.segments);
                const back = add3(
                  centre,
                  scale3(p.face.normal, -(MARKER_DEPTH / 2 + COMPONENT_OUTLINE_STANDOFF)),
                );
                expectNear(back, p.position, 4, `outline centre of ${p.key}`);
                const cull = highlight.segments.subarray(
                  HIGHLIGHT_OFFSETS.cullPoint,
                  HIGHLIGHT_OFFSETS.cullPoint + 3,
                );
                expectNear(
                  vec3(cull[0] as number, cull[1] as number, cull[2] as number),
                  p.position,
                  4,
                  `highlight distance point of ${p.key}`,
                );
              }
            }
          }
          for (const link of c.state.links.values()) {
            const kind = linkKindOf(c.declarations, link.kind) ?? {
              route: "overhead-trays" as const,
            };
            const route = routeLink(c.geometry, c.state, link, kind);
            if (route === undefined) continue;
            seen.routes += 1;
            const [a, b] = link.endpoints;
            expect(route[0]).toEqual(componentPosition(c.geometry, c.state, a));
            expect(route[route.length - 1]).toEqual(componentPosition(c.geometry, c.state, b));
          }
        }),
        { numRuns: NUM_RUNS },
      );
      expect(seen.components).toBeGreaterThan(0);
      expect(seen.routes).toBeGreaterThan(0);
      expect(seen.highlights).toBeGreaterThan(0);
      expect(seen.table).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "picks the Component whose cell the ray meets, and the Equipment item outside every cell",
    () => {
      const seen = { component: 0, equipment: 0 };
      const arbPickCase = arbReaderCase()
        .map((c) => ({ c, placed: placedComponents(c) }))
        .filter(({ placed }) => placed.length > 0)
        .chain(({ c, placed }) =>
          fc
            .record({
              target: fc.constantFrom(...placed),
              fu: fraction,
              fv: fraction,
              gu: fraction,
              gv: fraction,
            })
            .map((r) => ({ c, ...r })),
        );
      fc.assert(
        fc.property(arbPickCase, ({ c, target, fu, fv, gu, gv }) => {
          const drawn = {
            components: new Set(c.state.components.keys()),
            links: new Map<never, readonly Vec3[]>(),
          };
          const screen = { viewProjection: IDENTITY, width: 1920, height: 1080 };
          const pickAt = (point: Vec3) => {
            const eye = add3(point, scale3(target.face.normal, 1));
            return pickRay(c.geometry, c.state, rayThrough(eye, point), eye, drawn, screen);
          };

          const cell = componentCellRect(c.geometry, c.state, target.key);
          expect(cell, `cell of ${target.key}`).toBeDefined();
          if (cell === undefined) return;
          const u = inside(cell.u0, cell.u1, fu);
          const v = inside(cell.v0, cell.v1, fv);
          if (u !== undefined && v !== undefined) {
            seen.component += 1;
            const hit = pickAt(facePoint(target.face, u, v, COMPONENT_FACE_OFFSET));
            expect(hit, `a ray into the cell of ${target.key}`).toMatchObject({
              kind: "component",
              componentKey: target.key,
              entityKey: target.entityKey,
              face: target.panelFace,
            });
          }

          // A point of the same face outside every cell of its Components.
          const cells: FaceRect[] = [];
          for (const key of faceComponents(c.state, target.entityKey, target.panelFace)) {
            const r = componentCellRect(c.geometry, c.state, key);
            if (r !== undefined) cells.push(r);
          }
          const w = target.face.width / 2;
          const h = target.face.height / 2;
          const ou = inside(-w, w, gu);
          const ov = inside(-h, h, gv);
          if (ou === undefined || ov === undefined) return;
          const inCell = cells.some(
            (r) => ou >= r.u0 - EDGE && ou <= r.u1 + EDGE && ov >= r.v0 - EDGE && ov <= r.v1 + EDGE,
          );
          if (inCell) return;
          seen.equipment += 1;
          const hit = pickAt(facePoint(target.face, ou, ov, 0));
          expect(hit, "a ray at the face outside every cell").toMatchObject({
            kind: "equipment",
            entityKey: target.entityKey,
            face: target.panelFace,
          });
        }),
        { numRuns: NUM_RUNS },
      );
      expect(seen.component).toBeGreaterThan(0);
      expect(seen.equipment).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "spreads the Components in key and reading order for any arrival order, and fits each marker to its cell",
    () => {
      const arbOrderCase = arbReaderCase().chain((c) => {
        const keys = [...c.state.components.keys()];
        return fc
          .shuffledSubarray(keys, { minLength: keys.length, maxLength: keys.length })
          .map((order) => ({ c, order }));
      });
      fc.assert(
        fc.property(arbOrderCase, ({ c, order }) => {
          const rank = new Map(order.map((key, i) => [key, i]));
          const byArrival = <K extends ComponentKey>(keys: Iterable<K>) =>
            [...keys].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
          const shuffled: DisplayedState = {
            ...c.state,
            components: new Map(
              [...c.state.components].sort(([a], [b]) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)),
            ),
            componentsByEntity: new Map(
              [...c.state.componentsByEntity].map(([entity, keys]) => [
                entity,
                new Set(byArrival(keys)),
              ]),
            ),
          };

          const faces = new Map<string, PlacedComponent[]>();
          for (const p of placedComponents(c)) {
            expect(componentCell(c.geometry, shuffled, p.key)).toEqual(
              componentCell(c.geometry, c.state, p.key),
            );
            expect(componentPosition(c.geometry, shuffled, p.key)).toEqual(p.position);
            expect(componentCellRect(c.geometry, shuffled, p.key)).toEqual(
              componentCellRect(c.geometry, c.state, p.key),
            );
            const id = `${p.entityKey}|${p.panelFace}`;
            faces.set(id, [...(faces.get(id) ?? []), p]);
          }

          for (const placed of faces.values()) {
            const [first] = placed;
            if (first === undefined) continue;
            const keys = faceComponents(c.state, first.entityKey, first.panelFace);
            const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
            expect(keys).toEqual(sorted);
            const local = new Map<ComponentKey, { u: number; v: number }>();
            const markers: { key: ComponentKey; rect: FaceRect }[] = [];
            for (const p of placed) {
              const cell = componentCell(c.geometry, c.state, p.key);
              expect(cell).toBeDefined();
              if (cell === undefined) continue;
              const index = keys.indexOf(p.key);
              expect(cell.index).toBe(index);
              expect(cell.column).toBe(index % cell.columns);
              expect(cell.row).toBe(Math.floor(index / cell.columns));
              const { u, v } = planeRectLocal(p.face, p.position);
              local.set(p.key, { u, v });

              const instance = componentInstance(c.state, c.geometry, p.key, contextOf(c));
              const rect = componentCellRect(c.geometry, c.state, p.key);
              expect(instance).toBeDefined();
              expect(rect).toBeDefined();
              if (instance === undefined || rect === undefined) continue;
              expect(instance.size).toBeGreaterThan(0);
              expect(instance.size).toBeLessThanOrEqual(MAX_MARKER_SIZE);
              const m = markerFootprint(instance, p.face);
              const tol = 1e-9;
              expect(m.u0, `marker of ${p.key} inside its cell`).toBeGreaterThanOrEqual(
                rect.u0 - tol,
              );
              expect(m.u1, `marker of ${p.key} inside its cell`).toBeLessThanOrEqual(rect.u1 + tol);
              expect(m.v0, `marker of ${p.key} inside its cell`).toBeGreaterThanOrEqual(
                rect.v0 - tol,
              );
              expect(m.v1, `marker of ${p.key} inside its cell`).toBeLessThanOrEqual(rect.v1 + tol);
              markers.push({ key: p.key, rect: m });
            }
            // Reading order: left to right along `right`, then top to bottom along `-up`.
            for (let i = 1; i < keys.length; i++) {
              const a = keys[i - 1];
              const b = keys[i];
              if (a === undefined || b === undefined) continue;
              const la = local.get(a);
              const lb = local.get(b);
              const ca = componentCell(c.geometry, c.state, a);
              const cb = componentCell(c.geometry, c.state, b);
              if (!la || !lb || !ca || !cb) continue;
              if (ca.row === cb.row) expect(lb.u).toBeGreaterThan(la.u);
              else expect(lb.v).toBeLessThan(la.v);
            }
            for (let i = 0; i < markers.length; i++) {
              for (let j = i + 1; j < markers.length; j++) {
                const a = markers[i];
                const b = markers[j];
                if (a === undefined || b === undefined) continue;
                expect(rectsOverlap(a.rect, b.rect), `markers of ${a.key} and ${b.key}`).toBe(
                  false,
                );
              }
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "draws every shown on-layer Component within the effective distance, single ones included, and none beyond it",
    () => {
      const seen = { expected: 0, single: 0, beyond: 0, reducedBeyond: 0 };
      const arbDrawCase = arbReaderCase().chain((c) => {
        const placed = placedComponents(c);
        const faceCounts = new Map<string, number>();
        for (const p of placed) {
          const id = `${p.entityKey}|${p.panelFace}`;
          faceCounts.set(id, (faceCounts.get(id) ?? 0) + 1);
        }
        // Weight the target toward on-layer Components that are alone on their
        // face, so that single Components are drawn in most runs.
        const lone = placed.filter(
          (p) =>
            faceCounts.get(`${p.entityKey}|${p.panelFace}`) === 1 &&
            kindOn(c.declarations, c.layersOn, p.kind),
        );
        const arbTarget =
          placed.length === 0
            ? undefined
            : lone.length === 0
              ? fc.constantFrom(...placed)
              : fc.oneof(
                  { weight: 3, arbitrary: fc.constantFrom(...lone) },
                  { weight: 1, arbitrary: fc.constantFrom(...placed) },
                );
        const near =
          arbTarget === undefined
            ? arbCamera(c.geometry)
            : fc.oneof(
                { weight: 1, arbitrary: arbCamera(c.geometry) },
                {
                  weight: 3,
                  arbitrary: fc
                    .record({
                      target: arbTarget,
                      out: fc.integer({ min: 100, max: 12_000 }).map((n) => n / 1000),
                      lateral: fc.integer({ min: -2000, max: 2000 }).map((n) => n / 1000),
                      lens: arbLens(),
                    })
                    .map(({ target, out, lateral, lens }) => {
                      const floor = add3(
                        add3(target.position, scale3(target.face.normal, out)),
                        scale3(target.face.right, lateral),
                      );
                      const eye = vec3(floor.x, 1.6, floor.z);
                      const heading = Math.atan2(
                        target.position.x - eye.x,
                        target.position.z - eye.z,
                      );
                      return { ...lens, pose: poseOf(eye, heading) };
                    }),
                },
              );
        return fc
          .record({
            camera: near,
            stored: fc.record({
              componentDrawDistance: fc.integer({ min: 2000, max: 40_000 }).map((n) => n / 1000),
              reducedDetailMode: fc.boolean(),
            }),
          })
          .map((r) => ({ c, placed, ...r }));
      });
      fc.assert(
        fc.property(arbDrawCase, ({ c, placed, camera, stored }) => {
          const settings = renderSettings(stored, c.layersOn, c.declarations);
          const maxDistance = stored.reducedDetailMode
            ? Math.min(stored.componentDrawDistance, REDUCED_DETAIL_DRAW_DISTANCE)
            : stored.componentDrawDistance;
          expect(settings.effectiveDrawDistance).toBe(maxDistance);
          const eye = camera.pose.position;
          const drawn = new Set(visibleComponents(c.state, c.geometry, camera, settings));
          const counts = new Map<string, number>();
          for (const p of placed) {
            const id = `${p.entityKey}|${p.panelFace}`;
            counts.set(id, (counts.get(id) ?? 0) + 1);
          }
          for (const p of placed) {
            const shown = facesCamera(p.face, eye) && isPointInView(camera, p.position);
            const on = kindOn(c.declarations, c.layersOn, p.kind);
            const distance = distance3(eye, p.position);
            if (shown && on && distance <= maxDistance) {
              seen.expected += 1;
              if (counts.get(`${p.entityKey}|${p.panelFace}`) === 1) seen.single += 1;
              expect(drawn.has(p.key), `missing ${p.key}`).toBe(true);
            }
            if (distance > maxDistance) {
              seen.beyond += 1;
              if (stored.reducedDetailMode && distance <= stored.componentDrawDistance) {
                seen.reducedBeyond += 1;
              }
              expect(drawn.has(p.key), `${p.key} is drawn beyond the distance`).toBe(false);
            }
            if (drawn.has(p.key)) {
              expect(on, `${p.key} is on an on View_Layer`).toBe(true);
            }
          }
          for (const key of drawn) {
            expect(
              placed.some((p) => p.key === key),
              `${key} is a placed Component`,
            ).toBe(true);
          }
        }),
        { numRuns: NUM_RUNS },
      );
      expect(seen.expected).toBeGreaterThan(0);
      expect(seen.single).toBeGreaterThan(0);
      expect(seen.beyond).toBeGreaterThan(0);
      expect(seen.reducedBeyond).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
