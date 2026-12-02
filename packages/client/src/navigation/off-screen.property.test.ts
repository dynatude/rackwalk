// Feature: hall-polish, Property 21: Off_Screen_Cues are the out-of-view items of interest.
// For all Data_Halls, camera poses, and selections, the items that Requirement 13, criteria 1 to 3
// give a cue are exactly the Selected_Item, the Associated_Items and group members, and the
// Critical Equipment items that lie outside the camera's field of view, grouped by 45-degree
// sector: the `selected` cue plus at most one sector cue per sector, whose associated and Critical
// counts are exactly the out-of-view items of criteria 2 and 3 in that sector, so at most 9 cues
// and no item left out (design choice 14, one cue per sector).
//
// **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.6**
//
// The halls come from `arbDisplayedState` (sometimes with dangling references), the cameras from
// `arbCamera` in the hall's geometry, and the selections from every Equipment item, Component,
// Link, and entity of the hall as a Selected_Item, every entity as a Selected_Group_Entity, a key
// the hall does not hold, and no selection. The Associated_Items come from `resolveAssociations`
// with a random set of View_Layers on; they are an input here, checked by their own property.
//
// The reference decides "in the field of view" with the exact separating-axis view model of
// `test/support/arb/geometry.ts`, independent of the draw set's conservative culling: an Equipment
// item by its box (`isBoxInView`), a Component by its position (`isPointInView`), and a Link by its
// route (`isPolylineInView`). It computes the sector of each item from the camera's heading and
// the distance from the eye to the nearest point of each item itself.
import type { ComponentKey, EntityKey, ItemKey, LinkKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import {
  arbCamera,
  isBoxInView,
  isPointInView,
  isPolylineInView,
} from "../../test/support/arb/geometry.js";
import { arbDisplayedState } from "../../test/support/arb/hall-state.js";
import { componentPosition } from "../geometry/component-position.js";
import { routeLink } from "../geometry/link-route.js";
import { type HallGeometry, placeHall } from "../geometry/place-hall.js";
import type { Box3, Vec3 } from "../geometry/vec.js";
import { itemName } from "../health/reasons.js";
import type { Camera } from "../render-model/draw-set.js";
import { resolveAssociations } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import {
  type DisplayedState,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import {
  MAX_OFF_SCREEN_CUES,
  type OffScreenCue,
  offScreenCues,
  type SectorCue,
  type SelectedCue,
} from "./off-screen.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 180_000;
/** Floating-point slack for distances, in metres. */
const EPS = 1e-9;

interface Case {
  state: DisplayedState;
  geometry: HallGeometry;
  camera: Camera;
  selection: Selection;
  layersOn: ReadonlySet<string>;
  decls: Parameters<typeof resolveAssociations>[3];
}

/** Every selection of the hall (see the header). */
function selectionsOf(state: DisplayedState): Selection[] {
  const missing = `${state.dataHallId}:not-held` as EntityKey;
  return [
    ...[...state.placements.keys()].map((key): Selection => ({ kind: "item", key })),
    ...[...state.components.keys()].map((key): Selection => ({ kind: "item", key })),
    ...[...state.links.keys()].map((key): Selection => ({ kind: "item", key })),
    ...[...state.entities.keys()].map((key): Selection => ({ kind: "item", key })),
    ...[...state.entities.keys()].map((key): Selection => ({ kind: "group", key })),
    { kind: "item", key: missing },
    { kind: "group", key: missing },
    { kind: "none" },
  ];
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations().chain((set) =>
  fc
    .boolean()
    .chain((dangling) => arbDisplayedState(set, { dangling, maxComponentsPerEntity: 3 }))
    .chain((state) => {
      const geometry = placeHall(state.layout);
      const groups = [...state.membersByGroup.keys()].map(
        (key): Selection => ({ kind: "group", key }),
      );
      const all = selectionsOf(state);
      const selection =
        groups.length > 0
          ? fc.oneof(
              { weight: 3, arbitrary: fc.constantFrom(...all) },
              { weight: 1, arbitrary: fc.constantFrom(...groups) },
            )
          : fc.constantFrom(...all);
      const names = set.declarations.map((d) => d.name);
      return fc.record({
        state: fc.constant(state),
        geometry: fc.constant(geometry),
        camera: arbCamera(geometry),
        selection,
        layersOn: fc.subarray(names).map((n) => new Set(n) as ReadonlySet<string>),
        decls: fc.constant(set.declarations),
      });
    }),
);

// ---------------------------------------------------------------------------------------------
// The reference
// ---------------------------------------------------------------------------------------------

interface RefItem {
  key: ItemKey;
  inView: boolean;
  sector: number;
  distance: number;
}

function center(box: Box3): Vec3 {
  return {
    x: (box.min.x + box.max.x) / 2,
    y: (box.min.y + box.max.y) / 2,
    z: (box.min.z + box.max.z) / 2,
  };
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function boxDistance(box: Box3, p: Vec3): number {
  const dx = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
  const dy = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
  const dz = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
  return Math.hypot(dx, dy, dz);
}

function polylineDistance(p: Vec3, points: readonly Vec3[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Vec3;
    const b = points[i + 1] ?? a;
    const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const len2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
    const ap = { x: p.x - a.x, y: p.y - a.y, z: p.z - a.z };
    const t =
      len2 === 0 ? 0 : Math.min(1, Math.max(0, (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / len2));
    best = Math.min(best, dist(p, { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t }));
  }
  return best;
}

function bounds(points: readonly Vec3[]): Box3 {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const zs = points.map((p) => p.z);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) },
    max: { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) },
  };
}

/** The sector centre of the horizontal bearing from the camera, clockwise from its heading. */
function refSector(cam: Camera, p: Vec3): number {
  const h = cam.pose.heading;
  const dx = p.x - cam.pose.position.x;
  const dz = p.z - cam.pose.position.z;
  const ahead = dx * Math.sin(h) + dz * Math.cos(h);
  const right = -dx * Math.cos(h) + dz * Math.sin(h);
  const bearing = (Math.atan2(right, ahead) * 180) / Math.PI;
  const index = Math.floor((bearing + 22.5) / 45);
  return (((index % 8) + 8) % 8) * 45;
}

function refPlace(c: Case, key: ItemKey): RefItem | undefined {
  const { state, geometry, camera } = c;
  const eye = camera.pose.position;
  const equipment = geometry.equipment.get(key as EntityKey);
  if (equipment !== undefined) {
    if (!isEquipmentResolved(state, key as EntityKey)) return undefined;
    return {
      key,
      inView: isBoxInView(camera, equipment.box),
      sector: refSector(camera, center(equipment.box)),
      distance: boxDistance(equipment.box, eye),
    };
  }
  if (state.components.has(key as ComponentKey)) {
    const p = componentPosition(geometry, state, key as ComponentKey);
    if (p === undefined) return undefined;
    return {
      key,
      inView: isPointInView(camera, p),
      sector: refSector(camera, p),
      distance: dist(eye, p),
    };
  }
  const link = state.links.get(key as LinkKey);
  if (link !== undefined && isLinkResolved(state, key as LinkKey)) {
    const route = routeLink(geometry, state, link, { route: "overhead-trays" });
    if (route === undefined || route.length === 0) return undefined;
    return {
      key,
      inView: isPolylineInView(camera, route),
      sector: refSector(camera, center(bounds(route))),
      distance: polylineDistance(eye, route),
    };
  }
  return undefined;
}

/** The out-of-view items of criteria 2 and 3, by sector. */
function refParts(
  c: Case,
  highlighted: ReadonlySet<ItemKey>,
): Map<number, { associated: RefItem[]; critical: RefItem[] }> {
  const bySector = new Map<number, { associated: RefItem[]; critical: RefItem[] }>();
  const add = (item: RefItem, part: "associated" | "critical"): void => {
    let entry = bySector.get(item.sector);
    if (entry === undefined) {
      entry = { associated: [], critical: [] };
      bySector.set(item.sector, entry);
    }
    entry[part].push(item);
  };
  if (c.selection.kind !== "none") {
    for (const key of highlighted) {
      const item = refPlace(c, key);
      if (item !== undefined && !item.inView) add(item, "associated");
    }
  }
  for (const key of c.state.placements.keys()) {
    if (c.state.health.equipment[key]?.state !== "Critical") continue;
    const item = refPlace(c, key);
    if (item !== undefined && !item.inView) add(item, "critical");
  }
  return bySector;
}

function expectNearest(key: ItemKey | undefined, items: readonly RefItem[], what: string): void {
  if (items.length === 0) {
    expect(key, `${what}: no nearest item for an empty part`).toBeUndefined();
    return;
  }
  const chosen = items.find((i) => i.key === key);
  expect(chosen, `${what}: nearest ${String(key)} is not an item of the part`).toBeDefined();
  const min = Math.min(...items.map((i) => i.distance));
  expect(
    chosen?.distance ?? Number.POSITIVE_INFINITY,
    `${what}: ${String(key)} is not nearest`,
  ).toBeLessThanOrEqual(min + EPS);
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 21: Off_Screen_Cues are the out-of-view items of interest", () => {
  it(
    "gives a cue to exactly the out-of-view Selected_Item, Associated_Items, and Critical Equipment",
    () => {
      const covered = { selected: 0, associated: 0, critical: 0, inViewItem: 0 };
      fc.assert(
        fc.property(arbCase, (c) => {
          const associations = resolveAssociations(c.state, c.selection, c.layersOn, c.decls);
          const cues: OffScreenCue[] = offScreenCues(
            c.state,
            c.geometry,
            c.camera,
            c.selection,
            associations,
          );

          // Criterion 4: at most 9, the `selected` cue first and at most once.
          expect(cues.length).toBeLessThanOrEqual(MAX_OFF_SCREEN_CUES);
          const selectedCues = cues.filter((q): q is SelectedCue => q.kind === "selected");
          const sectorCues = cues.filter((q): q is SectorCue => q.kind === "sector");
          expect(selectedCues.length).toBeLessThanOrEqual(1);
          if (selectedCues.length === 1) expect(cues[0]?.kind).toBe("selected");

          // Criterion 1: the Selected_Item outside the view, with its name and distance.
          const sel = c.selection.kind === "item" ? refPlace(c, c.selection.key) : undefined;
          if (sel !== undefined && !sel.inView) {
            expect(selectedCues.length, `selected ${sel.key} is out of view`).toBe(1);
            const cue = selectedCues[0] as SelectedCue;
            expect(cue.nearestKey).toBe(sel.key);
            expect(cue.sectorDeg).toBe(sel.sector);
            expect(cue.label).toBe(itemName(c.state, sel.key));
            expect(Math.abs(cue.distanceM - sel.distance)).toBeLessThanOrEqual(EPS);
          } else {
            expect(selectedCues, "no selected cue for a selection in view or unplaced").toEqual([]);
          }

          // Criteria 2, 3, and 6: one sector cue per sector that holds out-of-view items, with
          // exactly their counts and nearest items.
          const parts = refParts(c, associations.highlighted);
          const sectors = sectorCues.map((q) => q.sectorDeg);
          expect(sectors).toEqual([...parts.keys()].sort((a, b) => a - b));
          for (const cue of sectorCues) {
            const part = parts.get(cue.sectorDeg) ?? { associated: [], critical: [] };
            const where = `sector ${cue.sectorDeg}`;
            expect(cue.associatedCount, `${where} associated count`).toBe(part.associated.length);
            expect(cue.criticalCount, `${where} Critical count`).toBe(part.critical.length);
            expectNearest(cue.nearestAssociatedKey, part.associated, `${where} associated`);
            expectNearest(cue.nearestCriticalKey, part.critical, `${where} Critical`);
            expectNearest(cue.nearestKey, [...part.associated, ...part.critical], `${where} cue`);
          }

          if (selectedCues.length > 0) covered.selected++;
          if (sel?.inView === true) covered.inViewItem++;
          if (sectorCues.some((q) => q.associatedCount > 0)) covered.associated++;
          if (sectorCues.some((q) => q.criticalCount > 0)) covered.critical++;
        }),
        { numRuns: NUM_RUNS },
      );
      // The runs exercised each kind of cue and a Selected_Item in view.
      for (const [what, n] of Object.entries(covered)) {
        expect(n, `no run covered ${what}`).toBeGreaterThan(0);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
