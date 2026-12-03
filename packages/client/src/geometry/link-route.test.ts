import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  FeatureId,
  KindName,
  LayoutAndState,
  Link,
  LinkKey,
  RackId,
  Row,
  RowId,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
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
  trayLane,
} from "./link-route.js";
import {
  cableManagerLane,
  type HallGeometry,
  placeHall,
  RACK_HEIGHT,
  type RackPlacement,
  type RowPlacement,
  TRAY_BOTTOM_HEIGHT,
  type TraySegment,
} from "./place-hall.js";
import { type Box3, distance3, segmentCrossesBox, type Vec3, vec3 } from "./vec.js";

const hostA = "c1:host-a" as EntityKey;
const hostB = "c1:host-b" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const row1 = "row-1" as RowId;
const row2 = "row-2" as RowId;

function entity(key: EntityKey, kind: string): WireEntity {
  return {
    key,
    providerId: key.slice(3),
    kind: kind as KindName,
    name: key.slice(3),
    region: "region-1",
    availabilityZone: "az-1",
    healthSignals: [],
    fields: {},
  } as WireEntity;
}

function port(key: string, owner: EntityKey, face: "front" | "rear" = "rear"): WireComponent {
  return {
    key: key as ComponentKey,
    providerId: key.slice(3),
    kind: "Port" as KindName,
    name: key.slice(3),
    entityKey: owner,
    panelFace: face,
    healthSignals: [],
    fields: {},
    groupEntities: [],
  };
}

function cable(key: string, a: string, b: string): Link {
  return {
    key: key as LinkKey,
    providerId: key.slice(3),
    kind: "Cable" as KindName,
    endpoints: [a as ComponentKey, b as ComponentKey],
    healthSignals: [],
    fields: {},
  };
}

function rack(id: string, position: number, keys: EntityKey[]) {
  return {
    id: id as RackId,
    position,
    rackKind: "Host_Rack" as KindName,
    slotCount: 20,
    placements: keys.map((entityKey, i) => ({
      entityKey,
      equipmentKind: "Host_Server" as KindName,
      firstSlot: 1 + i,
      slotSpan: 1,
    })),
  };
}

function layoutAndState(
  rows: Row[],
  entities: WireEntity[],
  components: WireComponent[],
  links: Link[],
): LayoutAndState {
  return {
    racksPerRow: 20,
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows,
    },
    entities,
    components,
    links,
    associations: [],
    health: { dataHall: { state: "Healthy" }, rows: {}, racks: {}, equipment: {}, items: {} },
    capabilitySet: ["hosts" as FeatureId],
    operations: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
}

// Two Rows: Row 1 with two Hosts in the Zone_Block of az-1, Row 2 with a Switch in the
// Regional_Block behind it; each stands on the near side of its block.
const response = layoutAndState(
  [
    {
      id: row1,
      position: 1,
      availabilityZone: "az-1",
      racks: [rack("rack-1", 1, [hostA]), rack("rack-2", 2, [hostB])],
    },
    { id: row2, position: 2, availabilityZone: null, racks: [rack("rack-3", 1, [sw])] },
  ],
  [entity(hostA, "Host"), entity(hostB, "Host"), entity(sw, "Switch")],
  [
    port("c1:a-p0", hostA),
    port("c1:a-p1", hostA),
    port("c1:a-front", hostA, "front"),
    port("c1:b-p0", hostB),
    port("c1:sw-p0", sw),
    port("c1:orphan", "c1:gone" as EntityKey),
  ],
  [
    cable("c1:same-row", "c1:a-p0", "c1:b-p0"),
    cable("c1:cross-row", "c1:a-p1", "c1:sw-p0"),
    cable("c1:unresolved", "c1:a-p0", "c1:orphan"),
  ],
);

const state = fromLayoutAndState(response);
const geometry = placeHall(response.dataHall);
const overhead = { route: "overhead-trays" } as const;
const link = (key: string): Link => state.links.get(key as LinkKey) as Link;

describe("componentPosition", () => {
  it("places Components on the face their Panel_Face names, spread apart", () => {
    const equipment = geometry.equipment.get(hostA);
    const p0 = componentPosition(geometry, state, "c1:a-p0" as ComponentKey);
    const p1 = componentPosition(geometry, state, "c1:a-p1" as ComponentKey);
    const front = componentPosition(geometry, state, "c1:a-front" as ComponentKey);
    expect(p0 && p1 && front && equipment).toBeTruthy();
    if (!p0 || !p1 || !front || !equipment) return;
    // Row 1 faces -z, so its rear face is at the larger z and its front face at the smaller z.
    expect(p0.z).toBeGreaterThan(equipment.rearFace.center.z);
    expect(front.z).toBeLessThan(equipment.frontFace.center.z);
    expect(p0.x).not.toBe(p1.x);
    expect(p0.y).toBeGreaterThanOrEqual(equipment.box.min.y);
    expect(p0.y).toBeLessThanOrEqual(equipment.box.max.y);
  });

  it("returns undefined for a Component whose entity is absent", () => {
    expect(componentPosition(geometry, state, "c1:orphan" as ComponentKey)).toBeUndefined();
  });
});

describe("routeLink", () => {
  it("runs from one Component up into the Row's tray, along it, and down to the other", () => {
    const route = routeLink(geometry, state, link("c1:same-row"), overhead);
    const a = componentPosition(geometry, state, "c1:a-p0" as ComponentKey);
    const b = componentPosition(geometry, state, "c1:b-p0" as ComponentKey);
    const tray = geometry.rows.get(row1)?.tray;
    expect(route && a && b && tray).toBeTruthy();
    if (!route || !a || !b || !tray) return;
    expect(route[0]).toEqual(a);
    expect(route[route.length - 1]).toEqual(b);
    const lane = trayLane(tray, laneOf("c1:same-row", TRAY_LANES_ACROSS, TRAY_LAYERS)).from;
    const inTray = route.filter((p) => p.y > TRAY_BOTTOM_HEIGHT);
    expect(inTray.length).toBeGreaterThanOrEqual(2);
    expect(inTray.every((p) => p.y === lane.y && p.z === lane.z)).toBe(true);
  });

  it("routes a Link between two Rows through the cross tray between them", () => {
    const route = routeLink(geometry, state, link("c1:cross-row"), overhead);
    const cross = geometry.cableTrays.find((t) => t.kind === "cross");
    const tray1 = geometry.rows.get(row1)?.tray;
    const tray2 = geometry.rows.get(row2)?.tray;
    expect(route && cross && tray1 && tray2).toBeTruthy();
    if (!route || !cross || !tray1 || !tray2) return;
    const lane = laneOf("c1:cross-row", TRAY_LANES_ACROSS, TRAY_LAYERS);
    const x = trayLane(cross, lane).from.x;
    const z1 = trayLane(tray1, lane).from.z;
    const z2 = trayLane(tray2, lane).from.z;
    expect(route.some((p) => p.x === x && p.z === z1)).toBe(true);
    expect(route.some((p) => p.x === x && p.z === z2)).toBe(true);
    expect(route[route.length - 1]).toEqual(
      componentPosition(geometry, state, "c1:sw-p0" as ComponentKey),
    );
  });

  it("returns undefined for an unresolved Link", () => {
    expect(routeLink(geometry, state, link("c1:unresolved"), overhead)).toBeUndefined();
  });
});

// ---- Task 4.8: Link routing through the Cable_Trays (Requirement 10, criteria 7 and 8) --------
//
// A hall of four Rows of 20 Racks each in two blocks (design choice 30). Rows r1 and r2 form the
// Zone_Block of az-1 at the near wall: r1 on its near side, r2 on its far side, in the same z
// band, both facing -z. Rows r3 and r4 form the Zone_Block of az-2 beyond a Block_Aisle, r3 on
// the near side and r4 on the far side. Rack 1 of a near-side Row and Rack 20 of a far-side Row
// stand at the outer ends, about 13 m from the cross aisle.

/** The default Component_Draw_Distance (glossary), in metres. */
const DEFAULT_COMPONENT_DRAW_DISTANCE = 10;
const EPS = 1e-9;

const r1 = "r1" as RowId;
const r2 = "r2" as RowId;
const r3 = "r3" as RowId;
const r4 = "r4" as RowId;
const h1 = "c1:h1" as EntityKey; // r1, Rack 1 (outer end)
const h1b = "c1:h1b" as EntityKey; // r1, Rack 10
const h2 = "c1:h2" as EntityKey; // r2, Rack 20 (outer end)
const h3 = "c1:h3" as EntityKey; // r3, Rack 1 (outer end)
const h4 = "c1:h4" as EntityKey; // r4, Rack 20 (outer end)

function fullRow(id: RowId, position: number, hosts: Record<number, EntityKey>): Row {
  const racks = Array.from({ length: 20 }, (_, i) => {
    const host = hosts[i + 1];
    return rack(`${id}-rack-${i + 1}`, i + 1, host === undefined ? [] : [host]);
  });
  return { id, position, availabilityZone: position <= 2 ? "az-1" : "az-2", racks };
}

const hallRows: Row[] = [
  fullRow(r1, 1, { 1: h1, 10: h1b }),
  fullRow(r2, 2, { 20: h2 }),
  fullRow(r3, 3, { 1: h3 }),
  fullRow(r4, 4, { 20: h4 }),
];
const hallEntities = [h1, h1b, h2, h3, h4].map((key) => entity(key, "Host"));
const hallComponents: WireComponent[] = [
  port("c1:h1-r0", h1),
  port("c1:h1-f0", h1, "front"),
  port("c1:h1b-r0", h1b),
  port("c1:h2-r0", h2),
  port("c1:h3-f0", h3, "front"),
  port("c1:h4-r0", h4),
];
const hallLinks: Link[] = [
  cable("c1:row-rear", "c1:h1-r0", "c1:h1b-r0"),
  cable("c1:row-front-rear", "c1:h1-f0", "c1:h1b-r0"),
  cable("c1:same-equipment", "c1:h1-f0", "c1:h1-r0"),
  cable("c1:both-sides", "c1:h1-r0", "c1:h2-r0"),
  cable("c1:across-blocks", "c1:h1-f0", "c1:h4-r0"),
  cable("c1:between-blocks", "c1:h1-r0", "c1:h3-f0"),
];
const hallResponse = layoutAndState(hallRows, hallEntities, hallComponents, hallLinks);
const hall = {
  geometry: placeHall(hallResponse.dataHall),
  state: fromLayoutAndState(hallResponse),
};

function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

/** The points of one riser: Component, out of the recess, across the post, into the channel,
 * top of the cable manager, across the top cap, in the tray lane. */
const RISER_POINTS = 7;

/**
 * The solid parts of a Rack that no segment of a route may pass through: the side panels, the
 * posts, the plinth, and the power strips. The cable managers hold the lanes, and the front
 * channels are open, so neither is solid; the top cap is solid except for the cable entry above
 * each cable-manager lane, which `checkRiser` allows for the lane segment only.
 */
function solidsOf(rack: RackPlacement): Box3[] {
  const { posts } = rack.frame;
  return [
    ...rack.frame.sidePanels,
    posts.frontLeft,
    posts.frontRight,
    posts.rearLeft,
    posts.rearRight,
    rack.frame.plinth,
    ...rack.rearFittings.powerStrips,
  ];
}

function within(p: Vec3, box: Box3): boolean {
  return (
    p.x >= box.min.x - EPS &&
    p.x <= box.max.x + EPS &&
    p.y >= box.min.y - EPS &&
    p.y <= box.max.y + EPS &&
    p.z >= box.min.z - EPS &&
    p.z <= box.max.z + EPS
  );
}

const trayLabel = (tray: TraySegment): string => tray.row ?? "cross";

/** The Row placement of the Equipment that holds the Component. */
function rowOf(g: HallGeometry, s: DisplayedState, key: ComponentKey): RowPlacement {
  const placed = defined(componentFace(g, s, key), `face of ${key}`);
  const row = defined(g.racks.get(placed.equipment.rack)?.row, `Row of ${key}`);
  return defined(g.rows.get(row), `placement of ${row}`);
}

interface CheckedRoute {
  route: Vec3[];
  /** The points in the tray lanes: the route without the two risers, from A's riser top on. */
  run: Vec3[];
  /** For each segment of the run, the labels of the trays whose boxes hold its midpoint. */
  holders: string[][];
  rowA: RowPlacement;
  rowB: RowPlacement;
  cross: TraySegment;
  /** The Panel_Face of the channel that each riser climbs in. */
  channelFaces: [string, string];
}

/**
 * Checks one riser, from the Component at `riser[0]` to the tray lane at `riser[6]`, against the
 * route of design choice 9 and decisions item 51, and returns the face of its channel.
 */
function checkRiser(
  g: HallGeometry,
  s: DisplayedState,
  riser: readonly Vec3[],
  key: ComponentKey,
  linkKey: string,
): string {
  const placed = defined(componentFace(g, s, key), `face of ${key}`);
  const rack = defined(g.racks.get(placed.equipment.rack), `Rack of ${key}`);
  const row = defined(g.rows.get(rack.row), `Row of ${key}`);
  const p = defined(componentPosition(g, s, key), `position of ${key}`);
  const [r0, r1, r2, r3, r4, r5, r6] = riser.map((q) => defined(q, "riser point"));
  if (!r0 || !r1 || !r2 || !r3 || !r4 || !r5 || !r6) throw new Error("short riser");
  const face = placed.panelFace;
  const outward = face === "front" ? rack.facing : -rack.facing;
  const outerZ = (face === "front" ? rack.frontFace : rack.rearFace).center.z;
  const cx = rack.frontFace.center.x;

  expect(r0).toEqual(p);
  // a. Straight out of the recess to just in front of the face's outer plane.
  expect([r1.x, r1.y]).toEqual([p.x, p.y]);
  expect((r1.z - outerZ) * outward).toBeCloseTo(LINK_SURFACE_STANDOFF, 9);
  // b. Along the face at the Component's own height, across the post, to the nearer side.
  expect([r2.y, r2.z]).toEqual([p.y, r1.z]);
  const channel = defined(
    rack.cableManagerLanes.channels.find(
      (c) =>
        c.face === face &&
        r2.x >= Math.min(c.acrossFrom, c.acrossTo) &&
        r2.x <= Math.max(c.acrossFrom, c.acrossTo),
    ),
    `channel of ${key}`,
  );
  if (p.x !== cx) expect(Math.sign(r2.x - cx)).toBe(Math.sign(p.x - cx));
  // The face run stays within the Component's own Equipment item's height.
  expect(p.y).toBeGreaterThan(placed.equipment.box.min.y);
  expect(p.y).toBeLessThan(placed.equipment.box.max.y);
  // c. Into the channel to the lane that the key gives; d. up the lane to above the Rack top.
  const managerLane = laneOf(linkKey, CABLE_MANAGER_LANES_ACROSS, CABLE_MANAGER_LAYERS);
  const lane = cableManagerLane(
    rack.cableManagerLanes,
    channel,
    managerLane.across,
    managerLane.layer,
  ).from;
  expect(r3).toEqual(vec3(lane.x, p.y, lane.z));
  expect(r4).toEqual(vec3(lane.x, RACK_HEIGHT + LINK_SURFACE_STANDOFF, lane.z));
  // e. Across the top cap, over the Rack's own footprint; f. straight up into the tray lane.
  const trayPoint = trayLane(row.tray, laneOf(linkKey, TRAY_LANES_ACROSS, TRAY_LAYERS)).from;
  expect(r5).toEqual(vec3(lane.x, r4.y, trayPoint.z));
  expect(r6).toEqual(vec3(lane.x, trayPoint.y, trayPoint.z));
  for (const q of [r4, r5]) {
    expect(q.x).toBeGreaterThan(rack.footprint.minX);
    expect(q.x).toBeLessThan(rack.footprint.maxX);
    expect(q.z).toBeGreaterThanOrEqual(rack.footprint.minZ);
    expect(q.z).toBeLessThanOrEqual(rack.footprint.maxZ);
  }
  expect(r5.z).toBeGreaterThan(row.tray.box.min.z);
  expect(r5.z).toBeLessThan(row.tray.box.max.z);
  expect(within(r6, row.tray.box)).toBe(true);

  // No segment of the riser passes through an Equipment box, a solid part of its Rack, another
  // Rack, or the top cap other than through the cable entry above its lane (segment c→d).
  for (let i = 0; i + 1 < RISER_POINTS; i += 1) {
    const a = defined(riser[i], "riser point");
    const b = defined(riser[i + 1], "riser point");
    for (const e of g.equipment.values()) expect(segmentCrossesBox(a, b, e.box)).toBe(false);
    for (const other of g.racks.values()) {
      if (other.id !== rack.id) {
        expect(segmentCrossesBox(a, b, other.box)).toBe(false);
        continue;
      }
      for (const solid of solidsOf(rack)) expect(segmentCrossesBox(a, b, solid)).toBe(false);
      if (i !== 3) expect(segmentCrossesBox(a, b, rack.frame.topCap)).toBe(false);
    }
  }
  return channel.face;
}

/**
 * Checks what every overhead-trays route satisfies and returns its parts: it starts at the first
 * Component and ends at the second, rises straight up from the first to tray height, crosses over
 * to the centre line of its Row's tray, runs only inside tray boxes, crosses out of the second
 * Component's Row tray, descends straight down to the second, never runs below the tray bottom
 * between the rise and the descent, and passes through no Rack.
 */
function checkRoute(g: HallGeometry, s: DisplayedState, linkKey: string): CheckedRoute {
  const l = defined(s.links.get(linkKey as LinkKey), linkKey);
  const route = defined(routeLink(g, s, l, overhead), `route of ${linkKey}`);
  const a = defined(componentPosition(g, s, l.endpoints[0]), "position of endpoint 0");
  const b = defined(componentPosition(g, s, l.endpoints[1]), "position of endpoint 1");
  const rowA = rowOf(g, s, l.endpoints[0]);
  const rowB = rowOf(g, s, l.endpoints[1]);
  const cross = defined(
    g.cableTrays.find((t) => t.kind === "cross"),
    "cross tray",
  );
  const n = route.length;
  // Two risers of seven points; they share the top point when both rise at one x in one tray.
  expect(n).toBeGreaterThanOrEqual(2 * RISER_POINTS - 1);

  // Starts and ends at the Component positions (criterion 7).
  expect(route[0]).toEqual(a);
  expect(route[n - 1]).toEqual(b);

  // Each end rises along its face, up a cable-manager lane, across the top cap, and up into the
  // tray lane (hall-polish Requirement 8, criterion 2; decisions item 51).
  const faceA = checkRiser(g, s, route.slice(0, RISER_POINTS), l.endpoints[0], linkKey);
  const faceB = checkRiser(g, s, route.slice(-RISER_POINTS).reverse(), l.endpoints[1], linkKey);

  // Between the risers the route never runs below the tray bottom (2.8 m) and keeps its tray
  // lane: its height and its position across each tray are the lane's (criterion 1).
  const run = route.slice(RISER_POINTS - 1, n - (RISER_POINTS - 1));
  const lane = laneOf(linkKey, TRAY_LANES_ACROSS, TRAY_LAYERS);
  const laneY = trayLane(rowA.tray, lane).from.y;
  for (const p of run) {
    expect(p.y).toBeGreaterThanOrEqual(TRAY_BOTTOM_HEIGHT);
    expect(p.y).toBe(laneY);
  }
  expect(within(defined(run[0], "run start"), rowA.tray.box)).toBe(true);
  expect(within(defined(run[run.length - 1], "run end"), rowB.tray.box)).toBe(true);

  // Along the trays, every point of every segment lies inside a tray box, and no segment passes
  // through a Rack or an Equipment item.
  const holders: string[][] = [];
  for (let i = 0; i + 1 < run.length; i += 1) {
    const p = defined(run[i], "run point");
    const q = defined(run[i + 1], "run point");
    for (let k = 0; k <= 10; k += 1) {
      const t = k / 10;
      const m = vec3(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, p.z + (q.z - p.z) * t);
      expect(g.cableTrays.some((tray) => within(m, tray.box))).toBe(true);
    }
    const mid = vec3((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
    holders.push(g.cableTrays.filter((t) => within(mid, t.box)).map(trayLabel));
    for (const placed of g.racks.values()) expect(segmentCrossesBox(p, q, placed.box)).toBe(false);
  }

  return { route, run, holders, rowA, rowB, cross, channelFaces: [faceA, faceB] };
}

describe("routeLink through the Cable_Trays (Requirement 10, criteria 7 and 8)", () => {
  const { geometry: g, state: s } = hall;

  it("lays out the four Rows in two blocks, each with one Row on either side, so the cross tray joins the blocks", () => {
    const placed = (row: RowId) => defined(g.rows.get(row), row);
    const zOf = (row: RowId) => placed(row).tray.from.z;
    expect([r1, r2, r3, r4].map((row) => placed(row).side)).toEqual(["near", "far", "near", "far"]);
    expect(placed(r1).block).toBe(placed(r2).block);
    expect(placed(r3).block).toBe(placed(r4).block);
    expect(placed(r1).block).not.toBe(placed(r3).block);
    expect(zOf(r1)).toBe(zOf(r2));
    expect(zOf(r3)).toBe(zOf(r4));
    expect(zOf(r1)).toBeLessThan(zOf(r3));
    // The cross tray runs along the spine through the Block_Aisle between the two blocks.
    const cross = defined(
      g.cableTrays.find((t) => t.kind === "cross"),
      "cross tray",
    );
    const aisle = defined(g.blockAisles[0], "Block_Aisle");
    expect(g.blockAisles).toHaveLength(1);
    expect(cross.box.min.z).toBeLessThan(aisle.rect.minZ);
    expect(cross.box.max.z).toBeGreaterThan(aisle.rect.maxZ);
  });

  it("raises a Link within one Row into that Row's tray and lowers it at the other Component", () => {
    const { run, holders, rowA, rowB, cross, route } = checkRoute(g, s, "c1:row-rear");
    expect(rowA.id).toBe(r1);
    expect(rowB.id).toBe(r1);
    // Along r1's tray only, in its lane, and never into the cross tray.
    expect(holders).toEqual([[r1]]);
    const lane = trayLane(rowA.tray, laneOf("c1:row-rear", TRAY_LANES_ACROSS, TRAY_LAYERS)).from;
    for (const p of run) {
      expect(within(p, rowA.tray.box)).toBe(true);
      expect(p.z).toBe(lane.z);
    }
    expect(route.some((p) => within(p, cross.box))).toBe(false);
    expect(route).toHaveLength(2 * RISER_POINTS);
  });

  it("climbs the rear cable managers for Components on the rear face", () => {
    expect(checkRoute(g, s, "c1:row-rear").channelFaces).toEqual(["rear", "rear"]);
  });

  it("routes a Link from a front-face Component to a rear-face Component in one Row", () => {
    const { holders, channelFaces } = checkRoute(g, s, "c1:row-front-rear");
    expect(holders).toEqual([[r1]]);
    expect(channelFaces).toEqual(["front", "rear"]);
  });

  it("routes a Link between the front and the rear face of one Equipment item over its Rack", () => {
    const { run, rowA, channelFaces } = checkRoute(g, s, "c1:same-equipment");
    // Up a front channel, over the top cap into the tray, along the tray lane to above a rear
    // channel, and down it: one or two points in the tray, both in r1's tray lane.
    expect(channelFaces).toEqual(["front", "rear"]);
    expect(run.length).toBeGreaterThanOrEqual(1);
    expect(run.length).toBeLessThanOrEqual(2);
    for (const p of run) expect(within(p, rowA.tray.box)).toBe(true);
  });

  it("routes a Link between the two sides of one block via the cross tray's spine", () => {
    const { run, holders, rowA, rowB, cross } = checkRoute(g, s, "c1:both-sides");
    expect([rowA.id, rowB.id]).toEqual([r1, r2]);
    // r1's tray meets r2's tray at the cross tray; the route turns there without running along it.
    expect(holders).toEqual([[r1], [r2]]);
    const lane = laneOf("c1:both-sides", TRAY_LANES_ACROSS, TRAY_LAYERS);
    const turn = trayLane(cross, lane).from;
    expect(run).toContainEqual(vec3(turn.x, turn.y, trayLane(rowA.tray, lane).from.z));
    expect(run.some((p) => within(p, cross.box))).toBe(true);
  });

  it("routes a Link between two blocks along the cross tray through the Block_Aisle", () => {
    const { run, holders, rowA, rowB, cross } = checkRoute(g, s, "c1:between-blocks");
    expect([rowA.id, rowB.id]).toEqual([r1, r3]);
    // Along r1's tray to the cross tray's lane, along it, then along r3's tray.
    expect(holders).toEqual([[r1], ["cross"], [r3]]);
    const lane = laneOf("c1:between-blocks", TRAY_LANES_ACROSS, TRAY_LAYERS);
    const { x, y } = trayLane(cross, lane).from;
    const zA = trayLane(rowA.tray, lane).from.z;
    const zB = trayLane(rowB.tray, lane).from.z;
    expect(run).toContainEqual(vec3(x, y, zA));
    expect(run).toContainEqual(vec3(x, y, zB));
    const aisle = defined(g.blockAisles[0], "Block_Aisle");
    expect(zA).toBeLessThan(aisle.rect.minZ);
    expect(zB).toBeGreaterThan(aisle.rect.maxZ);
  });

  it("routes a Link between the near side of one block and the far side of another through both Row trays and the cross tray", () => {
    const { run, holders, rowA, rowB, cross } = checkRoute(g, s, "c1:across-blocks");
    expect([rowA.id, rowB.id]).toEqual([r1, r4]);
    expect(holders).toEqual([[r1], ["cross"], [r4]]);
    expect(run.filter((p) => within(p, cross.box))).toHaveLength(2);
  });

  it("reverses the route when the Link's endpoints are swapped", () => {
    const l = defined(s.links.get("c1:across-blocks" as LinkKey), "link");
    const forward = defined(routeLink(g, s, l, overhead), "forward route");
    const swapped: Link = { ...l, endpoints: [l.endpoints[1], l.endpoints[0]] };
    expect(routeLink(g, s, swapped, overhead)).toEqual([...forward].reverse());
  });

  it("gives the same route whether or not the Components are drawn", () => {
    // routeLink takes no camera, View_Layer setting, or Component_Draw_Distance: its only inputs
    // are the geometry, the state, the Link, and the Link_Kind's route.
    expect(routeLink.length).toBe(4);

    const l = defined(s.links.get("c1:across-blocks" as LinkKey), "link");
    const a = defined(componentPosition(g, s, l.endpoints[0]), "endpoint 0");
    const b = defined(componentPosition(g, s, l.endpoints[1]), "endpoint 1");
    // From the Hall_Entrance both Components lie beyond the default Component_Draw_Distance, so
    // criterion 1 draws neither of them; the Link still has its full route (criteria 6 and 7).
    const eye = g.entrance.position;
    expect(distance3(eye, a)).toBeGreaterThan(DEFAULT_COMPONENT_DRAW_DISTANCE);
    expect(distance3(eye, b)).toBeGreaterThan(DEFAULT_COMPONENT_DRAW_DISTANCE);

    const geometryBefore = structuredClone(g);
    const stateBefore = structuredClone(s);
    const route = checkRoute(g, s, "c1:across-blocks").route;
    expect(route[0]).toEqual(a);
    expect(route[route.length - 1]).toEqual(b);

    // Deterministic: the same route again, and from a geometry and state rebuilt from the same
    // response; computing it changes neither input.
    expect(routeLink(g, s, l, overhead)).toEqual(route);
    const rebuilt = fromLayoutAndState(hallResponse);
    expect(routeLink(placeHall(hallResponse.dataHall), rebuilt, l, overhead)).toEqual(route);
    expect(g).toEqual(geometryBefore);
    expect(s).toEqual(stateBefore);
  });

  it("keeps a rear-face route when more Components appear on the front faces of its Equipment", () => {
    const before = defined(
      routeLink(g, s, defined(s.links.get("c1:row-rear" as LinkKey), "link"), overhead),
      "route",
    );
    const more = layoutAndState(
      hallRows,
      hallEntities,
      [...hallComponents, port("c1:h1-f1", h1, "front"), port("c1:h1b-f1", h1b, "front")],
      hallLinks,
    );
    const moreState = fromLayoutAndState(more);
    const l = defined(moreState.links.get("c1:row-rear" as LinkKey), "link");
    expect(routeLink(placeHall(more.dataHall), moreState, l, overhead)).toEqual(before);
  });
});

describe("laneOf (hall-polish design choice 9)", () => {
  it("gives a lane within the counts from the key alone", () => {
    for (const key of ["c1:row-rear", "c1:both-sides", "", "c1:é"]) {
      const lane = laneOf(key, TRAY_LANES_ACROSS, TRAY_LAYERS);
      expect(Number.isInteger(lane.across) && Number.isInteger(lane.layer)).toBe(true);
      expect(lane.across).toBeGreaterThanOrEqual(0);
      expect(lane.across).toBeLessThan(TRAY_LANES_ACROSS);
      expect(lane.layer).toBeGreaterThanOrEqual(0);
      expect(lane.layer).toBeLessThan(TRAY_LAYERS);
      expect(laneOf(key, TRAY_LANES_ACROSS, TRAY_LAYERS)).toEqual(lane);
    }
    expect(laneOf("c1:x", 0, -3)).toEqual({ across: 0, layer: 0 });
  });

  it("spreads Links over the tray lanes", () => {
    const lanes = new Set(
      Array.from({ length: 200 }, (_, i) => {
        const lane = laneOf(`c1:cable-${i}`, TRAY_LANES_ACROSS, TRAY_LAYERS);
        return `${lane.across}/${lane.layer}`;
      }),
    );
    expect(lanes.size).toBeGreaterThan(60);
  });
});
