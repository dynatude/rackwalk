// The Off_Screen_Cues (hall-polish design.md, design choice 14; Requirement 13, criteria 1 to 4
// and 6). Pure: no `three`, no DOM.
//
// An item lies inside the camera's field of view when a part of it lies in the view frustum, by
// the exact tests of `render-model/field-of-view.ts`, not the draw set's culling, whose margin and
// corner leniency would pass items that lie outside the view and so leave them without a cue
// (criterion 6): an Equipment item by its box, a Component by its position, and a Link by its
// route through the Cable_Trays. An item that the geometry cannot place (no Equipment, no Component position, no
// route) is drawn nowhere, so it takes no cue.
//
// The cues:
// - `selected`: the Selected_Item when no part of it lies in the view, with its name and its
//   distance (criterion 1). A Selected_Group_Entity has no Equipment and takes no such cue.
// - `sector`: one cue for each 45-degree sector that holds out-of-view items of criterion 2 or
//   criterion 3, with two parts. The associated part counts the Associated_Items of the
//   Selected_Item, or the members of the Selected_Group_Entity (`AssociationResult.highlighted`),
//   outside the view in that sector (criterion 2). The Critical part counts the Critical
//   Equipment items of the Data_Hall outside the view in that sector (criterion 3). Either count
//   can be 0, and each part that is not empty names its nearest item. An item that is both
//   associated and Critical counts in both parts. The overlay draws the Critical part in a style
//   of its own that differs without colour (task 20.3).
//
// A sector is the horizontal direction from the camera to the item's centre relative to the
// camera's heading, measured clockwise as seen from above: sector 0 is ahead (from -22.5 to
// +22.5 degrees), 90 to the right, 180 behind, 270 to the left. `sectorDeg` is the sector's
// centre. The distance is the distance from the eye to the nearest point of the item.
//
// At most 9 cues (criterion 4; user decision, design choice 14): the `selected` cue first, then
// at most one `sector` cue for each of the 8 sectors, by sector. So no cue is ever left out.
import type { ComponentKey, EntityKey, ItemKey, LinkKey } from "@rackwalk/contract";
import { componentPosition } from "../geometry/component-position.js";
import { routeLink } from "../geometry/link-route.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import { type Box3, distance3, dot3, sub3, type Vec3, viewBasis } from "../geometry/vec.js";
import { itemName } from "../health/reasons.js";
import type { Camera } from "../render-model/draw-set.js";
import { fieldOfView } from "../render-model/field-of-view.js";
import type { AssociationResult } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import {
  type DisplayedState,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";

export type CueKind = OffScreenCue["kind"];

/** The cue of the Selected_Item outside the view (criterion 1). */
export interface SelectedCue {
  kind: "selected";
  /** The centre of the cue's 45-degree sector: 0, 45, ..., 315 degrees clockwise from ahead. */
  sectorDeg: number;
  /** The Selected_Item, which activating the cue faces. */
  nearestKey: ItemKey;
  /** The Selected_Item's name. */
  label: string;
  /** The Selected_Item's distance in metres. */
  distanceM: number;
}

/** The cue of one 45-degree sector (criteria 2 and 3). */
export interface SectorCue {
  kind: "sector";
  /** The centre of the cue's 45-degree sector: 0, 45, ..., 315 degrees clockwise from ahead. */
  sectorDeg: number;
  /** The Associated_Items or group members outside the view in the sector; possibly 0. */
  associatedCount: number;
  /** The Critical Equipment items outside the view in the sector; possibly 0. */
  criticalCount: number;
  /** The nearest item of the associated part; absent when `associatedCount` is 0. */
  nearestAssociatedKey?: ItemKey;
  /** The nearest item of the Critical part; absent when `criticalCount` is 0. */
  nearestCriticalKey?: ItemKey;
  /** The nearest item of either part, which activating the whole cue faces; ties by key. */
  nearestKey: ItemKey;
}

export type OffScreenCue = SelectedCue | SectorCue;

/**
 * The most Off_Screen_Cues shown at a time (Requirement 13, criterion 4): the `selected` cue and
 * one `sector` cue for each of the 8 sectors.
 */
export const MAX_OFF_SCREEN_CUES = 9;

/** The width of one direction sector, in degrees. */
export const SECTOR_DEG = 45;

/** Where one item lies, as the cues read it. */
export interface PlacedItem {
  key: ItemKey;
  /** Whether a part of the item lies in the camera's field of view. */
  inView: boolean;
  /** The centre of the item, which gives its direction. */
  center: Vec3;
  /** The distance from the eye to the nearest point of the item. */
  distance: number;
}

/** The Off_Screen_Cues for the camera pose and the selection (see the file header). */
export function offScreenCues(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  selection: Selection,
  associations: AssociationResult,
): OffScreenCue[] {
  const place = placer(state, geometry, camera);
  const cues: OffScreenCue[] = [];

  if (selection.kind === "item") {
    const item = place(selection.key);
    if (item !== undefined && !item.inView) {
      cues.push({
        kind: "selected",
        sectorDeg: sectorOf(camera, item.center),
        nearestKey: item.key,
        label: itemName(state, item.key),
        distanceM: item.distance,
      });
    }
  }

  const associated: PlacedItem[] = [];
  if (selection.kind !== "none") {
    for (const key of associations.highlighted) {
      const item = place(key);
      if (item !== undefined && !item.inView) associated.push(item);
    }
  }

  const critical: PlacedItem[] = [];
  for (const key of state.placements.keys()) {
    if (state.health.equipment[key]?.state !== "Critical") continue;
    const item = place(key);
    if (item !== undefined && !item.inView) critical.push(item);
  }

  cues.push(...sectorCues(camera, associated, critical));
  return cues;
}

/** The sector, by its centre in degrees, of the direction from the camera to `point`. */
export function sectorOf(camera: Camera, point: Vec3): number {
  const { forward, right } = viewBasis(camera.pose.heading, 0);
  const d = sub3(point, camera.pose.position);
  const bearing = (Math.atan2(dot3(d, right), dot3(d, forward)) * 180) / Math.PI;
  const index = Math.floor((bearing + SECTOR_DEG / 2) / SECTOR_DEG);
  return (((index % 8) + 8) % 8) * SECTOR_DEG;
}

/**
 * The placement of each Hall_Item for the camera: whether it lies in the view, its centre, and
 * its distance; undefined where the geometry cannot place the item.
 */
export function placer(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
): (key: ItemKey) => PlacedItem | undefined {
  const eye = camera.pose.position;
  const view = fieldOfView(camera);
  const boxInView = view.box;
  const pointsInView = view.polyline;
  return (key) => {
    const equipment = geometry.equipment.get(key as EntityKey);
    if (equipment !== undefined) {
      if (!isEquipmentResolved(state, key as EntityKey)) return undefined;
      const box = equipment.box;
      return {
        key,
        inView: boxInView(box),
        center: boxCenter(box),
        distance: distance3(eye, nearestInBox(box, eye)),
      };
    }
    if (state.components.has(key as ComponentKey)) {
      const position = componentPosition(geometry, state, key as ComponentKey);
      if (position === undefined) return undefined;
      return {
        key,
        inView: pointsInView([position]),
        center: position,
        distance: distance3(eye, position),
      };
    }
    const link = state.links.get(key as LinkKey);
    if (link !== undefined && isLinkResolved(state, key as LinkKey)) {
      const route = routeLink(geometry, state, link, { route: "overhead-trays" });
      if (route === undefined) return undefined;
      return {
        key,
        inView: pointsInView(route),
        center: boxCenter(boundsOf(route)),
        distance: distanceToPolyline(eye, route),
      };
    }
    return undefined;
  };
}

// ---- Sectors ----------------------------------------------------------------------------------

interface Part {
  count: number;
  nearest?: PlacedItem;
}

/** One `sector` cue for each sector that holds associated or Critical items, by sector. */
function sectorCues(
  camera: Camera,
  associated: readonly PlacedItem[],
  critical: readonly PlacedItem[],
): SectorCue[] {
  const bySector = new Map<number, { associated: Part; critical: Part }>();
  const add = (item: PlacedItem, part: "associated" | "critical"): void => {
    const sector = sectorOf(camera, item.center);
    let entry = bySector.get(sector);
    if (entry === undefined) {
      entry = { associated: { count: 0 }, critical: { count: 0 } };
      bySector.set(sector, entry);
    }
    const p = entry[part];
    p.count += 1;
    if (p.nearest === undefined || closer(item, p.nearest)) p.nearest = item;
  };
  for (const item of associated) add(item, "associated");
  for (const item of critical) add(item, "critical");

  return [...bySector]
    .sort(([sa], [sb]) => sa - sb)
    .map(([sectorDeg, { associated: a, critical: c }]) => {
      const nearest = nearestOf(a.nearest, c.nearest);
      const cue: SectorCue = {
        kind: "sector",
        sectorDeg,
        associatedCount: a.count,
        criticalCount: c.count,
        nearestKey: nearest.key,
      };
      if (a.nearest !== undefined) cue.nearestAssociatedKey = a.nearest.key;
      if (c.nearest !== undefined) cue.nearestCriticalKey = c.nearest.key;
      return cue;
    });
}

/** The nearer of two items, at least one of which is present. */
function nearestOf(a: PlacedItem | undefined, b: PlacedItem | undefined): PlacedItem {
  if (a === undefined) return b as PlacedItem;
  if (b === undefined) return a;
  return closer(b, a) ? b : a;
}

function closer(a: PlacedItem, b: PlacedItem): boolean {
  return a.distance < b.distance || (a.distance === b.distance && a.key < b.key);
}

// ---- Geometry helpers -------------------------------------------------------------------------

function boxCenter(box: Box3): Vec3 {
  return {
    x: (box.min.x + box.max.x) / 2,
    y: (box.min.y + box.max.y) / 2,
    z: (box.min.z + box.max.z) / 2,
  };
}

function nearestInBox(box: Box3, p: Vec3): Vec3 {
  const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
  return {
    x: clamp(p.x, box.min.x, box.max.x),
    y: clamp(p.y, box.min.y, box.max.y),
    z: clamp(p.z, box.min.z, box.max.z),
  };
}

function boundsOf(points: readonly Vec3[]): Box3 {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const zs = points.map((p) => p.z);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) },
    max: { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) },
  };
}

function distanceToPolyline(p: Vec3, points: readonly Vec3[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[i + 1] ?? a;
    if (a === undefined || b === undefined) continue;
    const ab = sub3(b, a);
    const len2 = dot3(ab, ab);
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, dot3(sub3(p, a), ab) / len2));
    const q = { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t };
    best = Math.min(best, distance3(p, q));
  }
  return best;
}
