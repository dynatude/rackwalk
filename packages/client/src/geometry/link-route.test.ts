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
import { routeLink } from "./link-route.js";
import {
  type HallGeometry,
  placeHall,
  type RowPlacement,
  TRAY_BOTTOM_HEIGHT,
  type TraySegment,
} from "./place-hall.js";
import {
  type Box3,
  distance3,
  rectContains,
  segmentCrossesBox,
  toFloor,
  type Vec3,
  vec3,
} from "./vec.js";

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

// Two Rows: Row 1 in the near column with two Hosts, Row 2 in the far column with a Switch.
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
    const inner = route.slice(1, -1);
    expect(inner.every((p) => p.y > TRAY_BOTTOM_HEIGHT)).toBe(true);
    expect(inner.some((p) => p.z === tray.from.z)).toBe(true);
  });

  it("routes a Link between two Rows through the cross tray between them", () => {
    const route = routeLink(geometry, state, link("c1:cross-row"), overhead);
    const cross = geometry.cableTrays.find((t) => t.kind === "cross");
    const tray1 = geometry.rows.get(row1)?.tray;
    const tray2 = geometry.rows.get(row2)?.tray;
    expect(route && cross && tray1 && tray2).toBeTruthy();
    if (!route || !cross || !tray1 || !tray2) return;
    expect(route.some((p) => p.x === cross.from.x && p.z === tray1.from.z)).toBe(true);
    expect(route.some((p) => p.x === cross.from.x && p.z === tray2.from.z)).toBe(true);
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
// A hall of four Rows of 20 Racks each, two Rows per column. Rows r1 and r2 fill the near column
// (r1 at the near wall, facing -z; r2 behind it, facing +z), Rows r3 and r4 the far column in the
// same z bands. Rack 1 of a near-column Row and Rack 20 of a far-column Row stand at the outer
// ends, about 13 m from the Hall_Entrance on the cross aisle.

/** The default Component_Draw_Distance (glossary), in metres. */
const DEFAULT_COMPONENT_DRAW_DISTANCE = 10;
const EPS = 1e-9;

const r1 = "r1" as RowId;
const r2 = "r2" as RowId;
const r3 = "r3" as RowId;
const r4 = "r4" as RowId;
const h1 = "c1:h1" as EntityKey; // r1, Rack 1 (outer end)
const h1b = "c1:h1b" as EntityKey; // r1, Rack 10
const h2 = "c1:h2" as EntityKey; // r2, Rack 1 (outer end)
const h3 = "c1:h3" as EntityKey; // r3, Rack 20 (outer end)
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
  fullRow(r2, 2, { 1: h2 }),
  fullRow(r3, 3, { 20: h3 }),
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
  cable("c1:same-column", "c1:h1-r0", "c1:h2-r0"),
  cable("c1:cross-column", "c1:h1-f0", "c1:h4-r0"),
  cable("c1:cross-same-band", "c1:h1-r0", "c1:h3-f0"),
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
  /** The points on the trays' centre lines: the route without the rise and the descent. */
  run: Vec3[];
  /** For each segment of the run, the labels of the trays whose boxes hold the whole segment. */
  holders: string[][];
  rowA: RowPlacement;
  rowB: RowPlacement;
  cross: TraySegment;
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
  expect(n).toBeGreaterThanOrEqual(5);

  // Starts and ends at the Component positions (criterion 7).
  expect(route[0]).toEqual(a);
  expect(route[n - 1]).toEqual(b);

  // Straight up from A to the tray height, then over to A's Row tray centre line.
  expect(route[1]).toEqual(vec3(a.x, rowA.tray.from.y, a.z));
  expect(route[2]).toEqual(vec3(a.x, rowA.tray.from.y, rowA.tray.from.z));
  // Out of B's Row tray centre line, then straight down to B.
  expect(route[n - 3]).toEqual(vec3(b.x, rowB.tray.from.y, rowB.tray.from.z));
  expect(route[n - 2]).toEqual(vec3(b.x, rowB.tray.from.y, b.z));
  expect(defined(route[1], "rise").y).toBeGreaterThan(a.y);
  expect(defined(route[n - 2], "descent").y).toBeGreaterThan(b.y);

  // Between the rise and the descent the route never runs below the tray bottom (2.8 m).
  for (const p of route.slice(1, -1)) expect(p.y).toBeGreaterThanOrEqual(TRAY_BOTTOM_HEIGHT);

  // Along the trays, every point and every segment lies inside a tray box.
  const run = route.slice(2, -2);
  expect(within(defined(run[0], "run start"), rowA.tray.box)).toBe(true);
  expect(within(defined(run[run.length - 1], "run end"), rowB.tray.box)).toBe(true);
  for (const p of run) expect(g.cableTrays.some((t) => within(p, t.box))).toBe(true);
  const holders: string[][] = [];
  for (let i = 0; i + 1 < run.length; i += 1) {
    const p = defined(run[i], "run point");
    const q = defined(run[i + 1], "run point");
    holders.push(g.cableTrays.filter((t) => within(p, t.box) && within(q, t.box)).map(trayLabel));
  }

  // No segment passes through a Rack.
  for (let i = 0; i + 1 < n; i += 1) {
    const p = defined(route[i], "route point");
    const q = defined(route[i + 1], "route point");
    for (const placed of g.racks.values()) expect(segmentCrossesBox(p, q, placed.box)).toBe(false);
  }

  return { route, run, holders, rowA, rowB, cross };
}

describe("routeLink through the Cable_Trays (Requirement 10, criteria 7 and 8)", () => {
  const { geometry: g, state: s } = hall;

  it("lays out the four Rows in two columns, so the cross tray joins Rows in different z bands", () => {
    const zOf = (row: RowId) => defined(g.rows.get(row), row).tray.from.z;
    expect(zOf(r1)).toBe(zOf(r3));
    expect(zOf(r2)).toBe(zOf(r4));
    expect(zOf(r1)).not.toBe(zOf(r2));
  });

  it("raises a Link within one Row into that Row's tray and lowers it at the other Component", () => {
    const { run, holders, rowA, rowB, cross, route } = checkRoute(g, s, "c1:row-rear");
    expect(rowA.id).toBe(r1);
    expect(rowB.id).toBe(r1);
    // Along r1's tray only, on its centre line, and never into the cross tray.
    expect(holders).toEqual([[r1]]);
    for (const p of run) {
      expect(within(p, rowA.tray.box)).toBe(true);
      expect(p.z).toBe(rowA.tray.from.z);
    }
    expect(route.some((p) => within(p, cross.box))).toBe(false);
    expect(route).toHaveLength(6);
  });

  it("rises and descends in the rear aisle for Components on the rear face", () => {
    const { route, rowA } = checkRoute(g, s, "c1:row-rear");
    const rise = defined(route[1], "rise");
    const descent = defined(route[route.length - 2], "descent");
    expect(rectContains(rowA.rearAisle.rect, toFloor(rise))).toBe(true);
    expect(rectContains(rowA.rearAisle.rect, toFloor(descent))).toBe(true);
  });

  it("routes a Link from a front-face Component to a rear-face Component in one Row", () => {
    const { route, holders, rowA } = checkRoute(g, s, "c1:row-front-rear");
    expect(holders).toEqual([[r1]]);
    const rise = defined(route[1], "rise");
    const descent = defined(route[route.length - 2], "descent");
    expect(rectContains(rowA.frontAisle.rect, toFloor(rise))).toBe(true);
    expect(rectContains(rowA.rearAisle.rect, toFloor(descent))).toBe(true);
  });

  it("routes a Link between the front and the rear face of one Equipment item over its Rack", () => {
    const { route, run, rowA } = checkRoute(g, s, "c1:same-equipment");
    // Up the front, over the Rack top through the tray, down the rear. The front and the rear
    // Component areas sit at different x, so the route runs along the tray centre line from the
    // front Component's x to the rear Component's x: two points in the tray.
    expect(route).toHaveLength(6);
    expect(run).toHaveLength(2);
    for (const p of run) expect(within(p, rowA.tray.box)).toBe(true);
    const [p, q] = [defined(run[0], "tray point"), defined(run[1], "tray point")];
    expect([q.y, q.z]).toEqual([p.y, p.z]);
    expect(rectContains(rowA.frontAisle.rect, toFloor(defined(route[1], "rise")))).toBe(true);
    expect(rectContains(rowA.rearAisle.rect, toFloor(defined(route[4], "descent")))).toBe(true);
  });

  it("routes a Link between two Rows of one column through the cross tray between them", () => {
    const { run, holders, rowA, rowB, cross } = checkRoute(g, s, "c1:same-column");
    expect([rowA.id, rowB.id]).toEqual([r1, r2]);
    // Along r1's tray to the spine, along the cross tray, then along r2's tray.
    expect(holders).toEqual([[r1], ["cross"], [r2]]);
    const y = cross.from.y;
    expect(run).toContainEqual(vec3(cross.from.x, y, rowA.tray.from.z));
    expect(run).toContainEqual(vec3(cross.from.x, y, rowB.tray.from.z));
  });

  it("routes a Link between Rows of different columns through both Row trays and the cross tray", () => {
    const { run, holders, rowA, rowB, cross } = checkRoute(g, s, "c1:cross-column");
    expect([rowA.id, rowB.id]).toEqual([r1, r4]);
    expect(holders).toEqual([[r1], ["cross"], [r4]]);
    expect(run.filter((p) => within(p, cross.box))).toHaveLength(2);
  });

  it("routes a Link between Rows in the same z band of both columns via the cross tray's spine", () => {
    const { run, holders, rowA, rowB, cross } = checkRoute(g, s, "c1:cross-same-band");
    expect([rowA.id, rowB.id]).toEqual([r1, r3]);
    // r1's tray meets r3's tray at the cross tray; the route turns there without running along it.
    expect(holders).toEqual([[r1], [r3]]);
    expect(run).toContainEqual(vec3(cross.from.x, cross.from.y, rowA.tray.from.z));
    expect(run.some((p) => within(p, cross.box))).toBe(true);
  });

  it("reverses the route when the Link's endpoints are swapped", () => {
    const l = defined(s.links.get("c1:cross-column" as LinkKey), "link");
    const forward = defined(routeLink(g, s, l, overhead), "forward route");
    const swapped: Link = { ...l, endpoints: [l.endpoints[1], l.endpoints[0]] };
    expect(routeLink(g, s, swapped, overhead)).toEqual([...forward].reverse());
  });

  it("gives the same route whether or not the Components are drawn", () => {
    // routeLink takes no camera, View_Layer setting, or Component_Draw_Distance: its only inputs
    // are the geometry, the state, the Link, and the Link_Kind's route.
    expect(routeLink.length).toBe(4);

    const l = defined(s.links.get("c1:cross-column" as LinkKey), "link");
    const a = defined(componentPosition(g, s, l.endpoints[0]), "endpoint 0");
    const b = defined(componentPosition(g, s, l.endpoints[1]), "endpoint 1");
    // From the Hall_Entrance both Components lie beyond the default Component_Draw_Distance, so
    // criterion 1 draws neither of them; the Link still has its full route (criteria 6 and 7).
    const eye = g.entrance.position;
    expect(distance3(eye, a)).toBeGreaterThan(DEFAULT_COMPONENT_DRAW_DISTANCE);
    expect(distance3(eye, b)).toBeGreaterThan(DEFAULT_COMPONENT_DRAW_DISTANCE);

    const geometryBefore = structuredClone(g);
    const stateBefore = structuredClone(s);
    const route = checkRoute(g, s, "c1:cross-column").route;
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
