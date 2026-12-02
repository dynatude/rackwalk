// Feature: hall-polish, Property 13: Cable lanes are keyed, stable, and contained
// **Validates: Requirements 8.1, 8.2, 8.3, 8.4**
import type { Link, LinkKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbLinkKey,
  arbLinkSet,
  arbLinkSpec,
  type LinkSetCase,
  linkOf,
} from "../../test/support/arb/links.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { componentFace, componentPosition } from "./component-position.js";
import {
  CABLE_MANAGER_LANES_ACROSS,
  CABLE_MANAGER_LAYERS,
  LINK_SURFACE_STANDOFF,
  laneOf,
  routeLink,
  TRAY_LANES_ACROSS,
  TRAY_LAYERS,
} from "./link-route.js";
import { type HallGeometry, placeHall, RACK_HEIGHT, TRAY_BOTTOM_HEIGHT } from "./place-hall.js";
import { type Box3, segmentCrossesBox, type Vec3, vec3 } from "./vec.js";

const EPS = 1e-9;
const RUNS = { numRuns: 100 };
const overhead = { route: "overhead-trays" } as const;
/** The top of the cable manager: the lane continues through the top cap to just above it. */
const TOP_Y = RACK_HEIGHT + LINK_SURFACE_STANDOFF;

const close = (a: number, b: number): boolean => Math.abs(a - b) <= EPS;

function box(xs: number[], ys: number[], zs: number[]): Box3 {
  return {
    min: vec3(Math.min(...xs) - EPS, Math.min(...ys) - EPS, Math.min(...zs) - EPS),
    max: vec3(Math.max(...xs) + EPS, Math.max(...ys) + EPS, Math.max(...zs) + EPS),
  };
}

function inBox(p: Vec3, b: Box3): boolean {
  return (
    p.x >= b.min.x &&
    p.x <= b.max.x &&
    p.y >= b.min.y &&
    p.y <= b.max.y &&
    p.z >= b.min.z &&
    p.z <= b.max.z
  );
}

/** The parameter interval [t0, t1] of the segment a→b that lies inside `b`, if any. */
function clip(a: Vec3, b: Vec3, region: Box3): [number, number] | undefined {
  let t0 = 0;
  let t1 = 1;
  for (const axis of ["x", "y", "z"] as const) {
    const d = b[axis] - a[axis];
    const lo = region.min[axis];
    const hi = region.max[axis];
    if (d === 0) {
      if (a[axis] < lo || a[axis] > hi) return undefined;
      continue;
    }
    const u = (lo - a[axis]) / d;
    const v = (hi - a[axis]) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 <= t1 ? [t0, t1] : undefined;
}

/** Whether every point of the segment a→b lies in the union of `regions`. */
function segmentCovered(a: Vec3, b: Vec3, regions: readonly Box3[]): boolean {
  const spans = regions
    .map((r) => clip(a, b, r))
    .filter((s): s is [number, number] => s !== undefined)
    .sort((p, q) => p[0] - q[0]);
  let reached = 0;
  for (const [t0, t1] of spans) {
    if (t0 > reached + 1e-12) return false;
    reached = Math.max(reached, t1);
  }
  return reached >= 1 - 1e-12;
}

/** The places of Requirement 8, criterion 4 for one end of a Link, as boxes. */
interface EndPlaces {
  faceRun: Box3;
  managers: Box3[];
  topCapRun: Box3;
  rise: Box3;
  /** The key's lane centre (x, z) in each cable manager on the end's face, with its box. */
  managerLanes: { region: Box3; x: number; z: number }[];
  position: Vec3;
}

function endPlaces(
  g: HallGeometry,
  s: DisplayedState,
  link: Link,
  end: 0 | 1,
): EndPlaces | undefined {
  const key = link.endpoints[end];
  const p = componentPosition(g, s, key);
  const placed = componentFace(g, s, key);
  if (p === undefined || placed === undefined) return undefined;
  const rack = g.racks.get(placed.equipment.rack);
  const tray = rack === undefined ? undefined : g.rows.get(rack.row)?.tray;
  if (rack === undefined || tray === undefined) return undefined;
  const face = placed.panelFace;
  const outward = face === "front" ? rack.facing : -rack.facing;
  const outerZ = (face === "front" ? rack.frontFace : rack.rearFace).center.z;
  const fp = rack.footprint;
  const eq = placed.equipment.box;
  const lane = laneOf(link.key, CABLE_MANAGER_LANES_ACROSS, CABLE_MANAGER_LAYERS);
  const channels = rack.cableManagerLanes.channels.filter((c) => c.face === face);
  const managerLanes = channels.map((c) => ({
    region: box([c.acrossFrom, c.acrossTo], [c.bottom, TOP_Y], [c.deepFrom, c.deepTo]),
    x:
      c.acrossFrom +
      ((lane.across + 0.5) / CABLE_MANAGER_LANES_ACROSS) * (c.acrossTo - c.acrossFrom),
    z: c.deepFrom + ((lane.layer + 0.5) / CABLE_MANAGER_LAYERS) * (c.deepTo - c.deepFrom),
  }));
  return {
    // Along the face, within the Component's own Equipment item's height, from the Component to
    // just in front of the Rack's outer plane on that face.
    faceRun: box(
      [fp.minX, fp.maxX],
      [eq.min.y, eq.max.y],
      [p.z, outerZ + outward * LINK_SURFACE_STANDOFF],
    ),
    managers: managerLanes.map((m) => m.region),
    // Across the top cap, just above it, over the Rack's own footprint (decisions item 51).
    topCapRun: box([fp.minX, fp.maxX], [RACK_HEIGHT, TOP_Y], [fp.minZ, fp.maxZ]),
    // Up from the top cap into the Row's tray, within the tray's width.
    rise: box([fp.minX, fp.maxX], [RACK_HEIGHT, tray.box.min.y], [tray.box.min.z, tray.box.max.z]),
    managerLanes,
    position: p,
  };
}

/** The tray lane of the key in a tray: the height and the coordinate across the tray. */
function trayLaneOf(tray: HallGeometry["cableTrays"][number], key: LinkKey) {
  const lane = laneOf(key, TRAY_LANES_ACROSS, TRAY_LAYERS);
  const { min, max } = tray.box;
  const y = min.y + ((lane.layer + 0.5) / TRAY_LAYERS) * (max.y - min.y);
  const across = tray.kind === "row" ? [min.z, max.z] : [min.x, max.x];
  const [lo = 0, hi = 0] = across;
  return { y, across: lo + ((lane.across + 0.5) / TRAY_LANES_ACROSS) * (hi - lo) };
}

function hallOf(c: LinkSetCase): { g: HallGeometry; s: DisplayedState } {
  return { g: placeHall(c.response.dataHall), s: fromLayoutAndState(c.response) };
}

/** Checks lanes and containment of one Link's route; returns false where it has no route. */
function checkRoute(g: HallGeometry, s: DisplayedState, link: Link): boolean {
  const route = routeLink(g, s, link, overhead);
  const a = endPlaces(g, s, link, 0);
  const b = endPlaces(g, s, link, 1);
  // A route exists exactly when both endpoint Components have a position on their Equipment.
  expect(route === undefined).toBe(a === undefined || b === undefined);
  if (route === undefined || a === undefined || b === undefined) return false;

  expect(route[0]).toEqual(a.position);
  expect(route[route.length - 1]).toEqual(b.position);

  const regions = [
    ...g.cableTrays.map((t) =>
      box([t.box.min.x, t.box.max.x], [t.box.min.y, t.box.max.y], [t.box.min.z, t.box.max.z]),
    ),
    ...[a, b].flatMap((e) => [e.faceRun, ...e.managers, e.topCapRun, e.rise]),
  ];
  const managerHits = [0, 0];
  for (let i = 0; i + 1 < route.length; i += 1) {
    const p = route[i] as Vec3;
    const q = route[i + 1] as Vec3;
    // Containment (Requirement 8, criterion 4).
    expect(segmentCovered(p, q, regions), `segment ${i} ${JSON.stringify([p, q])}`).toBe(true);
    // No run crosses the face of an Equipment item (Requirement 8, criterion 2).
    for (const e of g.equipment.values()) expect(segmentCrossesBox(p, q, e.box)).toBe(false);

    // Tray lanes (criterion 1): every part of a run at tray height that runs along a tray's length
    // lies on the key's lane of that tray; a part that only crosses a tray, where the route turns
    // from one tray into another, runs along the other tray.
    if (p.y >= TRAY_BOTTOM_HEIGHT - EPS && q.y >= TRAY_BOTTOM_HEIGHT - EPS) {
      const dir = p.x !== q.x ? "x" : "z";
      expect(p.y === q.y && (p.x === q.x || p.z === q.z), `tray segment ${i} is straight`).toBe(
        true,
      );
      let along = 0;
      g.cableTrays.forEach((t, k) => {
        const span = clip(p, q, regions[k] as Box3);
        if (span === undefined || span[1] - span[0] <= 1e-9) return;
        if ((t.kind === "row" ? "x" : "z") !== dir) return;
        along += 1;
        const lane = trayLaneOf(t, link.key);
        const across = (v: Vec3) => (t.kind === "row" ? v.z : v.x);
        expect(
          close(p.y, lane.y) && close(across(p), lane.across) && close(across(q), lane.across),
          `tray segment ${i} in the key's lane of ${t.row ?? "cross"}`,
        ).toBe(true);
      });
      expect(along, `tray segment ${i} runs along a tray`).toBeGreaterThan(0);
    }

    // Cable-manager lanes (criterion 2): a vertical run inside a cable manager is the key's lane,
    // from the Component's height to the top of the cable manager.
    // Both ends can share a Rack face, so the segment belongs to the end at its lower height.
    if (p.x === q.x && p.z === q.z && p.y !== q.y) {
      const inManager = [a, b].some((e) =>
        e.managerLanes.some((m) => inBox(p, m.region) && inBox(q, m.region)),
      );
      if (inManager) {
        const lowY = Math.min(p.y, q.y);
        const owners = [a, b].flatMap((e, n) =>
          close(lowY, e.position.y) &&
          e.managerLanes.some((m) => inBox(p, m.region) && inBox(q, m.region))
            ? [{ e, n }]
            : [],
        );
        expect(owners.length, `manager segment ${i} rises from an end`).toBeGreaterThan(0);
        expect(close(Math.max(p.y, q.y), TOP_Y)).toBe(true);
        for (const { e, n } of owners) {
          const m = e.managerLanes.find((r) => inBox(p, r.region) && inBox(q, r.region));
          expect(m && close(p.x, m.x) && close(p.z, m.z), `manager lane of segment ${i}`).toBe(
            true,
          );
          managerHits[n] = (managerHits[n] ?? 0) + 1;
        }
      }
    }
  }
  // Each end climbs one cable manager.
  expect(managerHits[0]).toBeGreaterThanOrEqual(1);
  expect(managerHits[1]).toBeGreaterThanOrEqual(1);

  // The rise ends in the key's lane of the end's Row tray.
  for (const [e, top] of [
    [link.endpoints[0], route.find((v) => v.y >= TRAY_BOTTOM_HEIGHT)],
    [link.endpoints[1], [...route].reverse().find((v) => v.y >= TRAY_BOTTOM_HEIGHT)],
  ] as const) {
    const placed = componentFace(g, s, e);
    const rack = placed && g.racks.get(placed.equipment.rack);
    const tray = rack && g.rows.get(rack.row)?.tray;
    expect(tray && top).toBeTruthy();
    if (!tray || !top) continue;
    const lane = trayLaneOf(tray, link.key);
    expect(close(top.y, lane.y) && close(top.z, lane.across)).toBe(true);
  }
  return true;
}

describe("Property 13: Cable lanes are keyed, stable, and contained", () => {
  it("laneOf gives a lane within the counts from the key and the counts alone", () => {
    const count = fc.oneof(
      { weight: 4, arbitrary: fc.integer({ min: 1, max: 64 }) },
      { weight: 1, arbitrary: fc.integer({ min: -5, max: 0 }) },
      { weight: 1, arbitrary: fc.double() },
    );
    fc.assert(
      fc.property(arbLinkKey, count, count, arbLinkKey, (key, across, layers, other) => {
        const lane = laneOf(key, across, layers);
        const n = (c: number) => (Number.isFinite(c) ? Math.max(1, Math.floor(c)) : 1);
        expect(Number.isInteger(lane.across) && Number.isInteger(lane.layer)).toBe(true);
        expect(lane.across).toBeGreaterThanOrEqual(0);
        expect(lane.across).toBeLessThan(n(across));
        expect(lane.layer).toBeGreaterThanOrEqual(0);
        expect(lane.layer).toBeLessThan(n(layers));
        laneOf(other, layers, across);
        expect(laneOf(key, across, layers)).toEqual(lane);
      }),
      RUNS,
    );
  });

  it("keeps each route in its keyed lanes and within the places of criterion 4", () => {
    let routed = 0;
    let crossRow = 0;
    fc.assert(
      fc.property(arbLinkSet(), (c) => {
        const { g, s } = hallOf(c);
        for (const link of c.response.links) {
          const held = s.links.get(link.key) ?? link;
          if (checkRoute(g, s, held)) {
            routed += 1;
            if (c.rowOf.get(link.endpoints[0]) !== c.rowOf.get(link.endpoints[1])) crossRow += 1;
          }
        }
      }),
      RUNS,
    );
    // The draws cover Links within one Row and across Rows.
    expect(routed).toBeGreaterThan(crossRow);
    expect(crossRow).toBeGreaterThan(0);
  });

  it("leaves every other route unchanged when one Link is added or removed", () => {
    fc.assert(
      fc.property(arbLinkSet(), arbLinkSpec, fc.nat(), (c, spare, removeAt) => {
        fc.pre(!c.response.links.some((l) => l.key === spare.key));
        const extra = linkOf(c, spare);
        if (extra === undefined) return;
        const { g, s } = hallOf(c);
        const routes = new Map(
          c.response.links.map((l) => [l.key, routeLink(g, s, l, overhead)] as const),
        );
        const removed = c.response.links[removeAt % c.response.links.length]?.key;
        for (const links of [
          [...c.response.links, extra],
          c.response.links.filter((l) => l.key !== removed),
        ]) {
          const changed = { ...c.response, links };
          const after = fromLayoutAndState(changed);
          const g2 = placeHall(changed.dataHall);
          for (const l of links) {
            if (l.key === extra.key) continue;
            const held = after.links.get(l.key) ?? l;
            expect(routeLink(g2, after, held, overhead)).toEqual(routes.get(l.key));
          }
        }
      }),
      RUNS,
    );
  });
});
