// Link routing through the Cable_Trays (hall-view design.md, design choices 4 and 11; Requirement
// 10, criteria 7, 8, and 11). Pure: no `three`, no DOM.
//
// The Cable_Trays (`HallGeometry.cableTrays`) are one `row` tray over the centre line of each Row,
// from the Row's outer end to the centre of the cross aisle, and one `cross` tray along the centre
// of the cross aisle that joins the trays of every Row. Every Row tray meets the cross tray at the
// cross aisle's centre line (the "spine", x = spineX), so the trays form one connected network.
//
// The route `overhead-trays` (the one `LinkRoute` the contract declares) runs, for a Link whose
// endpoints are the Components A = endpoints[0] and B = endpoints[1]:
// 1. from A's position straight up along A's Equipment face to the tray height,
// 2. across, over the Rack top, into the tray above A's Row,
// 3. along that tray: to B's x when B is in the same Row; otherwise to the spine, along the cross
//    tray to the tray above B's Row, and along that tray to B's x (Requirement 10, criterion 8),
// 4. across out of the tray above B's Equipment face and straight down to B's position.
// The polyline runs on the trays' centre lines, halfway up the trays. Consecutive equal points are
// dropped, so a Link between Components in one vertical line has no zero-length segment.
//
// The positions come from `componentPosition`, whether or not the draw set draws the Components
// (Requirement 10, criterion 7). An unresolved Link, or one whose endpoint has no Equipment in the
// geometry, has no route: `routeLink` returns undefined and never throws.
import type { Link, LinkKindPublic, LinkRoute, RowId } from "@rackwalk/contract";
import type { DisplayedState } from "../state/displayed-state.js";
import { componentFace, componentPosition } from "./component-position.js";
import type { HallGeometry, TraySegment } from "./place-hall.js";
import { type Vec3, vec3 } from "./vec.js";

/**
 * The polyline of the Link through the Cable_Trays along the route that `linkKind`, the Link's
 * Link_Kind, declares, from the position of `link.endpoints[0]` to that of `link.endpoints[1]`. At
 * least two points. Undefined when either endpoint Component is unresolved or its entity has no
 * Equipment in the geometry.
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

/** One end of a Link: the Component position and the tray above the Component's Row. */
interface RouteEnd {
  position: Vec3;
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

  const yA = a.tray.from.y;
  const zA = a.tray.from.z;
  const yB = b.tray.from.y;
  const zB = b.tray.from.z;
  const points: Vec3[] = [
    a.position,
    vec3(a.position.x, yA, a.position.z),
    vec3(a.position.x, yA, zA),
  ];
  if (a.row !== b.row) {
    const cross = geometry.cableTrays.find((tray) => tray.kind === "cross");
    if (cross === undefined) return undefined;
    const spineX = cross.from.x;
    const yCross = cross.from.y;
    points.push(vec3(spineX, yA, zA), vec3(spineX, yCross, zA), vec3(spineX, yCross, zB));
    points.push(vec3(spineX, yB, zB));
  }
  points.push(vec3(b.position.x, yB, zB), vec3(b.position.x, yB, b.position.z), b.position);
  return withoutRepeats(points);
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
  const row = geometry.racks.get(placed.equipment.rack)?.row;
  const tray = row === undefined ? undefined : geometry.rows.get(row)?.tray;
  if (row === undefined || tray === undefined) return undefined;
  return { position, row, tray };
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
