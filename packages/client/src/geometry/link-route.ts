// Link routing through the cable managers and the Cable_Trays (hall-view design.md, design
// choices 4 and 11; hall-polish design.md, design choice 9; hall-polish Requirement 8, criteria 1
// to 4; decisions item 51, option A). Pure: no `three`, no DOM.
//
// The Cable_Trays (`HallGeometry.cableTrays`) are one `row` tray over the centre line of each Row,
// from the Row's outer end to the centre of the cross aisle (the "spine"), and one `cross` tray
// along the spine, from the centre line of the first block's first Row band to that of the last
// block's last Row band, through every block and Block_Aisle (`HallGeometry.blocks`,
// `blockAisles`). The Row trays of both sides of every block meet the cross tray at the spine, so
// the trays form one connected network (hall-view Requirement 11, criterion 11).
//
// Lanes. `laneOf(linkKey, lanesAcross, layers)` gives a lane `{ across, layer }` from a hash of the
// Link key alone. In every Cable_Tray a Link takes the tray lane `laneOf(key, TRAY_LANES_ACROSS,
// TRAY_LAYERS)`: `across` of 30 positions across the tray's width and `layer` of 3 in its depth
// (`trayLane`). In every cable manager it takes the lane `laneOf(key, CABLE_MANAGER_LANES_ACROSS,
// CABLE_MANAGER_LAYERS)` of `cableManagerLane` (2 across, 10 in the depth). Because the lanes
// depend on the key only, adding or removing one Link leaves every other route unchanged
// (Requirement 8, criterion 3).
//
// The route `overhead-trays` (the one `LinkRoute` the contract declares) runs, for a Link whose
// endpoints are the Components A = endpoints[0] and B = endpoints[1]:
// 1. the riser of A (`riser`):
//    a. from A's position straight out of the recess to `LINK_SURFACE_STANDOFF` in front of the
//       Rack's outer plane on A's Panel_Face,
//    b. along the face at A's height to the nearer side of the Rack on that face, across the
//       post's outer face, to the x of the cable-manager lane in the channel at that side,
//    c. into the channel to the lane's depth,
//    d. straight up the lane, through the top cap's cable entry, to `LINK_SURFACE_STANDOFF` above
//       the Rack top (the top of the cable manager),
//    e. across the top cap, at that height, to below the tray lane's position across the Row tray,
//    f. straight up, within the tray's width, into the tray lane's layer (decisions item 51);
// 2. along the tray lane of A's Row tray: to B's riser when B is in the same Row; otherwise to the
//    cross tray's lane at the spine, along that lane from the z of A's Row tray lane to the z of
//    B's, whether B's Row is on the other side of the same block or in another block, and along
//    B's Row tray lane to B's riser (hall-view Requirement 10, criterion 8);
// 3. the riser of B, reversed, down to B's position.
// A run along a face stays at its own Component's height, within its own Equipment item's Rack_Slots,
// so no Link runs across the face of another Equipment item (Requirement 8, criterion 2).
// Consecutive equal points are dropped. The route of the swapped Link is the reverse.
//
// The positions come from `componentPosition`, whether or not the draw set draws the Components
// (hall-view Requirement 10, criterion 7). An unresolved Link, or one whose endpoint has no
// Equipment in the geometry, has no route: `routeLink` returns undefined and never throws.
import type { Link, LinkKindPublic, LinkRoute, PanelFace, RowId } from "@rackwalk/contract";
import type { DisplayedState } from "../state/displayed-state.js";
import { componentFace, componentPosition } from "./component-position.js";
import {
  type CableChannel,
  cableManagerLane,
  type HallGeometry,
  RACK_FRAME,
  RACK_HEIGHT,
  type RackPlacement,
  type TraySegment,
} from "./place-hall.js";
import { type Vec3, vec3 } from "./vec.js";

/** Lanes across each Cable_Tray's width (Requirement 8, criterion 1). */
export const TRAY_LANES_ACROSS = 30;
/** Layers within each Cable_Tray's depth (Requirement 8, criterion 1). */
export const TRAY_LAYERS = 3;
/** Lanes across each cable manager (hall-polish design choice 11). */
export const CABLE_MANAGER_LANES_ACROSS = RACK_FRAME.cableManagerLanesAcross;
/** Layers in the depth of each cable manager (hall-polish design choice 11). */
export const CABLE_MANAGER_LAYERS = RACK_FRAME.cableManagerLanesDeep;
/**
 * How far the run along a face stands in front of the Rack's outer plane, and the run across the
 * top cap above the Rack top, in metres: half the 6 mm width of a drawn Link, so that a Link drawn
 * there is not half hidden in the post or the top cap.
 */
export const LINK_SURFACE_STANDOFF = 0.003;

/** A lane: `across` from 0 below `lanesAcross`, `layer` from 0 below `layers`. */
export interface Lane {
  across: number;
  layer: number;
}

/**
 * The lane of the Link with `linkKey` among `lanesAcross` × `layers` lanes, from a hash of the key
 * alone. Counts below 1 count as 1, and fractions are cut off.
 */
export function laneOf(linkKey: string, lanesAcross: number, layers: number): Lane {
  const across = countOf(lanesAcross);
  const deep = countOf(layers);
  const index = mixedHash(linkKey) % (across * deep);
  return { across: index % across, layer: Math.floor(index / across) };
}

/**
 * The centre line of `lane` in `tray`, from one end of the tray to the other: along x at a fixed
 * z for a Row tray, along z at a fixed x for the cross tray; at the lane's height among
 * `TRAY_LAYERS` layers of the tray's depth.
 */
export function trayLane(tray: TraySegment, lane: Lane): { from: Vec3; to: Vec3 } {
  const { min, max } = tray.box;
  const y = min.y + ((lane.layer + 0.5) / TRAY_LAYERS) * (max.y - min.y);
  if (tray.kind === "row") {
    const z = min.z + ((lane.across + 0.5) / TRAY_LANES_ACROSS) * (max.z - min.z);
    return { from: vec3(min.x, y, z), to: vec3(max.x, y, z) };
  }
  const x = min.x + ((lane.across + 0.5) / TRAY_LANES_ACROSS) * (max.x - min.x);
  return { from: vec3(x, y, min.z), to: vec3(x, y, max.z) };
}

/**
 * The polyline of the Link through the cable managers and the Cable_Trays along the route that
 * `linkKind`, the Link's Link_Kind, declares, from the position of `link.endpoints[0]` to that of
 * `link.endpoints[1]`. At least two points. Undefined when either endpoint Component is
 * unresolved or its entity has no Equipment in the geometry.
 */
export function routeLink(
  geometry: HallGeometry,
  state: DisplayedState,
  link: Link,
  linkKind: Pick<LinkKindPublic, "route">,
): Vec3[] | undefined {
  const route: LinkRoute = linkKind.route;
  switch (route) {
    case "overhead-trays":
      return routeOverheadTrays(geometry, state, link);
    default: {
      const unknown: never = route;
      return unknown;
    }
  }
}

/** One end of a Link: the Component position, its Panel_Face, its Rack, and its Row's tray. */
interface RouteEnd {
  position: Vec3;
  panelFace: PanelFace;
  rack: RackPlacement;
  row: RowId;
  tray: TraySegment;
}

function routeOverheadTrays(
  geometry: HallGeometry,
  state: DisplayedState,
  link: Link,
): Vec3[] | undefined {
  const a = routeEnd(geometry, state, link, 0);
  const b = routeEnd(geometry, state, link, 1);
  if (a === undefined || b === undefined) return undefined;

  const trayLaneIndex = laneOf(link.key, TRAY_LANES_ACROSS, TRAY_LAYERS);
  const managerLane = laneOf(link.key, CABLE_MANAGER_LANES_ACROSS, CABLE_MANAGER_LAYERS);
  const riserA = riser(a, managerLane, trayLaneIndex);
  const riserB = riser(b, managerLane, trayLaneIndex);
  if (riserA === undefined || riserB === undefined) return undefined;

  const points: Vec3[] = [...riserA];
  if (a.row !== b.row) {
    const cross = geometry.cableTrays.find((tray) => tray.kind === "cross");
    if (cross === undefined) return undefined;
    const crossLane = trayLane(cross, trayLaneIndex).from;
    const laneA = trayLane(a.tray, trayLaneIndex).from;
    const laneB = trayLane(b.tray, trayLaneIndex).from;
    points.push(vec3(crossLane.x, laneA.y, laneA.z), vec3(crossLane.x, laneB.y, laneB.z));
  }
  points.push(...[...riserB].reverse());
  return withoutRepeats(points);
}

/**
 * The riser of one end: from the Component along its face to the nearer side of the Rack, into
 * the channel, up the cable-manager lane to above the Rack top, across the top cap, and up into
 * the tray lane. Ends on the tray lane of the end's Row tray.
 */
function riser(end: RouteEnd, managerLane: Lane, trayLaneIndex: Lane): Vec3[] | undefined {
  const { position: p, rack } = end;
  const channel = nearerChannel(rack, end.panelFace, p.x);
  if (channel === undefined) return undefined;
  const lane = cableManagerLane(
    rack.cableManagerLanes,
    channel,
    managerLane.across,
    managerLane.layer,
  ).from;
  // The outer plane of the face, and the direction out of the Rack on that face.
  const outward = Math.sign(channel.deepFrom - channel.deepTo);
  const faceZ = channel.deepFrom + outward * LINK_SURFACE_STANDOFF;
  const topY = RACK_HEIGHT + LINK_SURFACE_STANDOFF;
  const inTray = trayLane(end.tray, trayLaneIndex).from;
  return [
    p,
    vec3(p.x, p.y, faceZ),
    vec3(lane.x, p.y, faceZ),
    vec3(lane.x, p.y, lane.z),
    vec3(lane.x, topY, lane.z),
    vec3(lane.x, topY, inTray.z),
    vec3(lane.x, inTray.y, inTray.z),
  ];
}

/**
 * The cable-manager channel on `face` of `rack` nearer to `x`, by the channel's centre across;
 * the first listed (the left) on a tie.
 */
function nearerChannel(rack: RackPlacement, face: PanelFace, x: number): CableChannel | undefined {
  let best: CableChannel | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const channel of rack.cableManagerLanes.channels) {
    if (channel.face !== face) continue;
    const distance = Math.abs((channel.acrossFrom + channel.acrossTo) / 2 - x);
    if (distance < bestDistance) {
      best = channel;
      bestDistance = distance;
    }
  }
  return best;
}

function routeEnd(
  geometry: HallGeometry,
  state: DisplayedState,
  link: Link,
  end: 0 | 1,
): RouteEnd | undefined {
  const key = link.endpoints[end];
  const position = componentPosition(geometry, state, key);
  const placed = componentFace(geometry, state, key);
  if (position === undefined || placed === undefined) return undefined;
  const rack = geometry.racks.get(placed.equipment.rack);
  const tray = rack === undefined ? undefined : geometry.rows.get(rack.row)?.tray;
  if (rack === undefined || tray === undefined) return undefined;
  return { position, panelFace: placed.panelFace, rack, row: rack.row, tray };
}

function withoutRepeats(points: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last === undefined || last.x !== p.x || last.y !== p.y || last.z !== p.z) out.push(p);
  }
  // A Link between two Components at the same position still has a two-point polyline.
  const first = out[0];
  if (out.length === 1 && first !== undefined) out.push(first);
  return out;
}

function countOf(n: number): number {
  return Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1;
}

/**
 * FNV-1a, 32 bits, over the UTF-16 code units of `text`, followed by the MurmurHash3 finaliser,
 * so the lanes do not follow the per-Link brightness, which takes plain FNV-1a of the same key.
 */
function mixedHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
