import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  ItemKey,
  KindName,
  LinkKey,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHall, fixedLink } from "../../test/support/fixed-hall.js";
import { routeLink } from "../geometry/link-route.js";
import { type Vec3, vec3 } from "../geometry/vec.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import { buildAppearanceRegistry, EMPTY_APPEARANCE_REGISTRY } from "./appearances.js";
import {
  buildLinkInstances,
  cumulativeLengths,
  LINK_HEALTH_PATTERNS,
  LINK_MIN_PIXEL_WIDTH,
  LINK_PATTERN_TABLE,
  LINK_RIBBON_WIDTH,
  LINK_SEGMENT_STRIDE,
  type LinkInstanceContext,
  linkInstance,
  linkSegmentArray,
  SEGMENT_OFFSETS,
} from "./link-instances.js";

const e1 = "c1:host-1" as EntityKey;
const e2 = "c1:host-2" as EntityKey;
const p1 = "c1:port-1" as ComponentKey;
const p2 = "c1:port-2" as ComponentKey;
const p3 = "c1:port-3" as ComponentKey;
const cableA = "c1:cable-a" as LinkKey;
const cableB = "c1:cable-b" as LinkKey;

const DECLS: ExtensionDeclarationPublic[] = [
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

const REGISTRY = buildAppearanceRegistry([
  { extension: "net", appearances: { link: [{ id: "cable", lineStyle: "patch" }] } },
]).registry;

const context = (overrides: Partial<LinkInstanceContext> = {}): LinkInstanceContext => ({
  declarations: DECLS,
  registry: REGISTRY,
  reducedDetail: false,
  ...overrides,
});

function hall() {
  const built = fixedHall(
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
    const link = built.state.links.get(key);
    const points =
      link && routeLink(built.geometry, built.state, link, { route: "overhead-trays" });
    if (points === undefined) throw new Error("no route");
    routes.set(key, points);
  }
  return { ...built, routes };
}

const CRITICAL: HealthEntry = { state: "Critical", reason: { inputs: [] } };

describe("link health patterns", () => {
  it("give each Health_State its own pattern, indexed in table order", () => {
    const names = Object.values(LINK_HEALTH_PATTERNS).map((p) => p.name);
    expect(new Set(names).size).toBe(4);
    expect(LINK_PATTERN_TABLE.map((p) => p.index)).toEqual([0, 1, 2, 3]);
    expect(LINK_HEALTH_PATTERNS.Healthy.dashes[1] + LINK_HEALTH_PATTERNS.Healthy.dashes[3]).toBe(0);
  });
});

describe("linkInstance", () => {
  it("runs along the route with one segment per pair of points and continuous distances", () => {
    const { state, routes } = hall();
    const points = routes.get(cableA) as readonly Vec3[];
    const instance = linkInstance(state, cableA, points, context());
    expect(instance?.points).toBe(points);
    const segments = instance?.segments ?? new Float32Array();
    expect(segments.length).toBe((points.length - 1) * LINK_SEGMENT_STRIDE);
    for (let i = 1; i < points.length - 1; i++) {
      const endOfPrevious = segments[(i - 1) * LINK_SEGMENT_STRIDE + SEGMENT_OFFSETS.along + 1];
      const startOfNext = segments[i * LINK_SEGMENT_STRIDE + SEGMENT_OFFSETS.along];
      expect(startOfNext).toBe(endOfPrevious);
    }
  });

  it("shows the Health_State colour and pattern, Unknown without an entry", () => {
    const { state, routes } = hall();
    state.health.items[cableA] = CRITICAL;
    const a = linkInstance(state, cableA, routes.get(cableA) ?? [], context());
    const b = linkInstance(state, cableB, routes.get(cableB) ?? [], context());
    expect(a).toMatchObject({ health: "Critical", colour: HEALTH_COLOURS.Critical });
    expect(a?.pattern).toBe(LINK_HEALTH_PATTERNS.Critical);
    expect(a?.segments[SEGMENT_OFFSETS.pattern]).toBe(LINK_HEALTH_PATTERNS.Critical.index);
    expect(b?.pattern).toBe(LINK_HEALTH_PATTERNS.Unknown);
  });

  it("writes the Health_State colour and pattern into every segment", () => {
    const { state, routes } = hall();
    state.health.items[cableA] = CRITICAL;
    const segments = linkInstance(state, cableA, routes.get(cableA) ?? [], context())?.segments;
    const colour = srgbHexToLinear(HEALTH_COLOURS.Critical).map((c) => Math.fround(c));
    const count = (segments?.length ?? 0) / LINK_SEGMENT_STRIDE;
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const o = i * LINK_SEGMENT_STRIDE;
      expect(
        Array.from(
          segments?.subarray(o + SEGMENT_OFFSETS.color, o + SEGMENT_OFFSETS.color + 3) ?? [],
        ),
      ).toEqual(colour);
      expect(segments?.[o + SEGMENT_OFFSETS.pattern]).toBe(LINK_HEALTH_PATTERNS.Critical.index);
    }
  });

  it("draws a ribbon in the appearance, a plain line without one, and pixel lines in reduced detail", () => {
    const { state, routes } = hall();
    const points = routes.get(cableA) ?? [];
    expect(linkInstance(state, cableA, points, context())).toMatchObject({
      style: "ribbon",
      worldWidth: LINK_RIBBON_WIDTH,
      minPixelWidth: LINK_MIN_PIXEL_WIDTH,
    });
    expect(
      linkInstance(state, cableA, points, context({ registry: EMPTY_APPEARANCE_REGISTRY })),
    ).toMatchObject({ style: "plain-line", worldWidth: 0, minPixelWidth: 1.5 });
    expect(linkInstance(state, cableA, points, context({ reducedDetail: true }))).toMatchObject({
      style: "pixel-line",
      worldWidth: 0,
      minPixelWidth: 1,
    });
  });

  it("measures the distance along a polyline", () => {
    expect(cumulativeLengths([vec3(0, 0, 0), vec3(3, 4, 0), vec3(3, 4, 2)])).toEqual([0, 5, 7]);
  });
});

describe("buildLinkInstances", () => {
  it("holds one instance per routed Link and packs every segment", () => {
    const { state, routes } = hall();
    const set = buildLinkInstances(state, routes, context());
    expect(set.instances.map((i) => i.key)).toEqual([cableA, cableB]);
    const segments = [...routes.values()].reduce((n, points) => n + points.length - 1, 0);
    expect(set.segmentCount).toBe(segments);
    const packed = linkSegmentArray(set);
    expect(packed.length).toBe(segments * LINK_SEGMENT_STRIDE);
    const target = new Float32Array(packed.length + LINK_SEGMENT_STRIDE);
    expect(linkSegmentArray(set, target)).toBe(target);
    expect(Array.from(target.subarray(0, packed.length))).toEqual(Array.from(packed));
  });

  it("rebuilds only the named instances and those whose records changed", () => {
    const { state, routes } = hall();
    const first = buildLinkInstances(state, routes, context());
    const ctx = first.context;
    const named = buildLinkInstances(state, routes, ctx, first, new Set<ItemKey>([cableA]));
    expect(named.byKey.get(cableA)).not.toBe(first.byKey.get(cableA));
    expect(named.byKey.get(cableB)).toBe(first.byKey.get(cableB));

    state.health.items[cableB] = CRITICAL;
    const health = buildLinkInstances(state, routes, ctx, named);
    expect(health.byKey.get(cableB)?.health).toBe("Critical");
    expect(health.byKey.get(cableA)).toBe(named.byKey.get(cableA));

    const reduced = buildLinkInstances(state, routes, { ...ctx, reducedDetail: true }, health);
    expect(reduced.byKey.get(cableA)?.style).toBe("pixel-line");
  });

  it("rebuilds a Link on a new route and drops a Link that the state no longer holds", () => {
    const { state, routes } = hall();
    const first = buildLinkInstances(state, routes, context());
    const ctx = first.context;
    const rerouted = new Map(routes);
    rerouted.set(cableA, [...(routes.get(cableA) ?? [])]);
    const moved = buildLinkInstances(state, rerouted, ctx, first);
    expect(moved.byKey.get(cableA)).not.toBe(first.byKey.get(cableA));
    expect(moved.byKey.get(cableB)).toBe(first.byKey.get(cableB));

    state.links.delete(cableB);
    const removed = buildLinkInstances(state, rerouted, ctx, moved, new Set<ItemKey>([cableB]));
    expect(removed.instances.map((i) => i.key)).toEqual([cableA]);
    expect(removed.byKey.get(cableA)).toBe(moved.byKey.get(cableA));
    expect(removed.segmentCount).toBe((rerouted.get(cableA)?.length ?? 0) - 1);
  });
});
