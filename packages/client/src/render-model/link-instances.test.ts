import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  HealthState,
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
import type { DimSource } from "./dim.js";
import {
  associationStyle,
  PATTERN_UNIT,
  patternCode,
  patternLit,
  SELECTED_STYLE,
  SUMMARY_STYLE,
} from "./highlight-instances.js";
import {
  buildLinkInstances,
  cumulativeLengths,
  LINK_BEAD_GLSL,
  LINK_BRIGHTNESS_RANGE,
  LINK_DOWN_DASH,
  LINK_HEALTH_PATTERNS,
  LINK_MIN_PIXEL_WIDTH,
  LINK_PATTERN_TABLE,
  LINK_RIBBON_WIDTH,
  LINK_SEGMENT_STRIDE,
  LINK_SHADE,
  LINK_SHADE_GLSL,
  LINK_TIER_SLEEVE,
  type LinkInstance,
  type LinkInstanceContext,
  type LinkPattern,
  linkBeadLit,
  linkBrightness,
  linkDashed,
  linkDimTint,
  linkInstance,
  linkPatternLit,
  linkSegmentArray,
  linkShade,
  linkSleeveLit,
  SEGMENT_OFFSETS,
  scaledLinearColour,
} from "./link-instances.js";
import type { OverheadDim } from "./overhead-dim.js";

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

  it("writes the Health_State colour, at the Link's brightness, and pattern into every segment", () => {
    const { state, routes } = hall();
    state.health.items[cableA] = CRITICAL;
    const instance = linkInstance(state, cableA, routes.get(cableA) ?? [], context());
    const segments = instance?.segments;
    expect(instance?.brightness).toBe(linkBrightness(cableA));
    const colour = scaledLinearColour(HEALTH_COLOURS.Critical, linkBrightness(cableA)).map((c) =>
      Math.fround(c),
    );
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

  it("applies the same brightness in every draw style", () => {
    const { state, routes } = hall();
    const points = routes.get(cableA) ?? [];
    const colourOf = (c: LinkInstanceContext) =>
      Array.from(
        linkInstance(state, cableA, points, c)?.segments.subarray(
          SEGMENT_OFFSETS.color,
          SEGMENT_OFFSETS.color + 3,
        ) ?? [],
      );
    const ribbon = colourOf(context());
    expect(colourOf(context({ registry: EMPTY_APPEARANCE_REGISTRY }))).toEqual(ribbon);
    expect(colourOf(context({ reducedDetail: true }))).toEqual(ribbon);
    const expected = scaledLinearColour(HEALTH_COLOURS.Unknown, linkBrightness(cableA));
    expect(ribbon).toEqual(expected.map((c) => Math.fround(c)));
  });

  it("linkBrightness gives each key a factor in [0.85, 1.15] that depends on the key alone and varies", () => {
    const keys = Array.from({ length: 200 }, (_, i) => `c1:cable-${i}` as LinkKey);
    const factors = keys.map(linkBrightness);
    for (const f of factors) {
      expect(f).toBeGreaterThanOrEqual(LINK_BRIGHTNESS_RANGE.min);
      expect(f).toBeLessThanOrEqual(LINK_BRIGHTNESS_RANGE.max);
    }
    expect(keys.map(linkBrightness)).toEqual(factors);
    expect(Math.min(...factors)).toBeLessThan(0.9);
    expect(Math.max(...factors)).toBeGreaterThan(1.1);
  });

  it("scaledLinearColour scales all channels by one number, keeping the hue, and never past 1", () => {
    for (const hex of Object.values(HEALTH_COLOURS)) {
      const base = srgbHexToLinear(hex);
      for (const f of [0.85, 1, 1.15]) {
        const out = scaledLinearColour(hex, f);
        const peak = Math.max(...base);
        const scale = Math.min(f, 1 / peak);
        out.forEach((c, i) => {
          expect(c).toBeCloseTo((base[i] as number) * scale, 12);
          expect(c).toBeLessThanOrEqual(1);
        });
      }
    }
    // Healthy has headroom, so 1.15 brightens it by the whole factor.
    const healthy = srgbHexToLinear(HEALTH_COLOURS.Healthy);
    expect(scaledLinearColour(HEALTH_COLOURS.Healthy, 1.15)[1]).toBeCloseTo(healthy[1] * 1.15, 12);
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

// ---- The down-dash (network-topology task 9.6; Requirement 10, criteria 6 and 7) ---------------

/** A test appearance of its own, independent of the Network client part. */
const DOWN_REGISTRY = buildAppearanceRegistry([
  {
    extension: "net",
    appearances: {
      link: [{ id: "cable", lineStyle: "patch", downField: { field: "linkState", value: "Down" } }],
    },
  },
]).registry;

const downContext = (overrides: Partial<LinkInstanceContext> = {}): LinkInstanceContext =>
  context({ registry: DOWN_REGISTRY, ...overrides });

const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];

const healthEntry = (state: HealthState): HealthEntry =>
  state === "Healthy" ? { state } : { state, reason: { inputs: [] } };

/** Replaces the record of a Component with one that reports `linkState`. */
function reportLinkState(
  state: ReturnType<typeof hall>["state"],
  key: ComponentKey,
  linkState: string,
): void {
  const old = state.components.get(key);
  if (old === undefined) throw new Error(`no component ${key}`);
  state.components.set(key, { ...old, fields: { ...old.fields, linkState } });
}

/**
 * Samples whether a line is drawn every 2.5 mm over 2.4 m, which holds whole periods of the
 * down-dash, of every Health_State pattern, and of every rail pattern. Every pattern boundary is a
 * multiple of 5 mm, so the samples at the middle of each 2.5 mm step never fall on one.
 */
const SAMPLE_STEP = 0.0025;
const SAMPLE_COUNT = Math.round(2.4 / SAMPLE_STEP);
function drawing(lit: (along: number) => boolean): string {
  let out = "";
  for (let i = 0; i < SAMPLE_COUNT; i++) out += lit((i + 0.5) * SAMPLE_STEP) ? "#" : ".";
  return out;
}

const linkDrawing = (pattern: LinkPattern, dashed: boolean): string =>
  drawing((along) => linkPatternLit(pattern, dashed, along));

const instanceDrawing = (instance: LinkInstance | undefined): string => {
  if (instance === undefined) throw new Error("no instance");
  return linkDrawing(instance.pattern, instance.dashed);
};

/** The longest run of undrawn samples, in metres. */
function longestGap(sampled: string): number {
  const runs = sampled.match(/\.+/g) ?? [];
  return Math.max(0, ...runs.map((run) => run.length)) * SAMPLE_STEP;
}

/** The rail patterns of every highlight: the Selected_Item, the Health_Summary, and 8 kinds. */
const RAIL_PATTERNS = [
  SELECTED_STYLE.linkPattern,
  SUMMARY_STYLE.linkPattern,
  ...Array.from({ length: 8 }, (_, k) => associationStyle(k).linkPattern),
];
const railDrawing = (code: number): string =>
  drawing((along) => patternLit(code, along / PATTERN_UNIT));

describe("the down-dash", () => {
  it("dashes a Link while either connected Component reports linkState Down", () => {
    const { state, routes } = hall();
    const draw = (key: LinkKey) =>
      linkInstance(state, key, routes.get(key) ?? [], downContext())?.dashed;
    expect([draw(cableA), draw(cableB)]).toEqual([false, false]);

    reportLinkState(state, p1, "Up");
    reportLinkState(state, p2, "Up");
    reportLinkState(state, p3, "Up");
    expect([draw(cableA), draw(cableB)]).toEqual([false, false]);

    // The far end of cable A only: cable A is dashed, cable B (p1 to p3) stays solid.
    reportLinkState(state, p2, "Down");
    expect([draw(cableA), draw(cableB)]).toEqual([true, false]);

    // The shared near end: both Links are dashed.
    reportLinkState(state, p2, "Up");
    reportLinkState(state, p1, "Down");
    expect([draw(cableA), draw(cableB)]).toEqual([true, true]);
  });

  it("marks every segment of a dashed Link, and none of a solid one", () => {
    const { state, routes } = hall();
    reportLinkState(state, p2, "Down");
    const flags = (key: LinkKey) => {
      const segments = linkInstance(state, key, routes.get(key) ?? [], downContext())?.segments;
      const count = (segments?.length ?? 0) / LINK_SEGMENT_STRIDE;
      return Array.from(
        { length: count },
        (_, i) => segments?.[i * LINK_SEGMENT_STRIDE + SEGMENT_OFFSETS.dashed],
      );
    };
    const dashed = flags(cableA);
    expect(dashed.length).toBeGreaterThan(0);
    expect(dashed.every((f) => f === 1)).toBe(true);
    const solid = flags(cableB);
    expect(solid.length).toBeGreaterThan(0);
    expect(solid.every((f) => f === 0)).toBe(true);
  });

  it("stays solid without a downField, without an appearance, or without the field", () => {
    const { state, routes } = hall();
    reportLinkState(state, p1, "Down");
    const points = routes.get(cableA) ?? [];
    expect(linkInstance(state, cableA, points, context())?.dashed).toBe(false);
    expect(
      linkInstance(state, cableA, points, context({ registry: EMPTY_APPEARANCE_REGISTRY }))?.dashed,
    ).toBe(false);
    const downField = { field: "linkState", value: "Down" } as const;
    expect(linkDashed(downField, [undefined, undefined], false)).toBe(false);
    expect(
      linkDashed(
        downField,
        [fixedComponent(p1, e1, "rear"), fixedComponent(p2, e2, "rear")],
        false,
      ),
    ).toBe(false);
  });

  it("gives the eight combinations of Health_State and dashed or solid eight distinct drawings", () => {
    const { state, routes } = hall();
    const points = routes.get(cableA) ?? [];
    const drawings = new Set<string>();
    const pairs = new Set<string>();
    for (const health of HEALTH_STATES) {
      state.health.items[cableA] = healthEntry(health);
      for (const down of [false, true]) {
        reportLinkState(state, p2, down ? "Down" : "Up");
        const instance = linkInstance(state, cableA, points, downContext());
        expect(instance).toMatchObject({ health, dashed: down });
        expect(instance?.pattern).toBe(LINK_HEALTH_PATTERNS[health]);
        drawings.add(instanceDrawing(instance));
        pairs.add(
          `${instance?.segments[SEGMENT_OFFSETS.pattern]}/${instance?.segments[SEGMENT_OFFSETS.dashed]}`,
        );
      }
    }
    expect(drawings.size).toBe(8);
    expect(pairs.size).toBe(8);
  });

  it("draws a dash that differs from every highlight rail, with a longer gap than any rail", () => {
    const railDrawings = RAIL_PATTERNS.map((p) => railDrawing(patternCode(p)));
    const longestRailGap = Math.max(...railDrawings.map(longestGap));
    expect(longestRailGap).toBeLessThan(LINK_DOWN_DASH.off);
    for (const health of HEALTH_STATES) {
      const dashed = linkDrawing(LINK_HEALTH_PATTERNS[health], true);
      for (const rail of railDrawings) expect(dashed).not.toBe(rail);
      expect(longestGap(dashed)).toBeGreaterThanOrEqual(LINK_DOWN_DASH.off);
      expect(longestGap(dashed)).toBeGreaterThan(longestRailGap);
      // Each run of the down-dash starts drawn: the Health_State pattern starts again at the run.
      expect(linkPatternLit(LINK_HEALTH_PATTERNS[health], true, 0.001)).toBe(true);
    }
  });

  it("drops the down-dash in the Reduced_Detail_Mode and shows the Health_State pattern alone", () => {
    const { state, routes } = hall();
    reportLinkState(state, p1, "Down");
    const points = routes.get(cableA) ?? [];
    for (const health of HEALTH_STATES) {
      state.health.items[cableA] = healthEntry(health);
      const instance = linkInstance(state, cableA, points, downContext({ reducedDetail: true }));
      expect(instance).toMatchObject({ style: "pixel-line", dashed: false });
      expect(instance?.segments[SEGMENT_OFFSETS.dashed]).toBe(0);
      expect(instanceDrawing(instance)).toBe(linkDrawing(LINK_HEALTH_PATTERNS[health], false));
    }
    expect(
      linkDashed({ field: "linkState", value: "Down" }, [state.components.get(p1)], true),
    ).toBe(false);
  });

  it("rebuilds a Link's dashed flag when an endpoint's linkState changes", () => {
    const { state, routes } = hall();
    reportLinkState(state, p2, "Up");
    const first = buildLinkInstances(state, routes, downContext());
    const ctx = first.context;
    expect(first.byKey.get(cableA)?.dashed).toBe(false);

    // The change set names neither Link: the replaced Component record alone rebuilds cable A.
    reportLinkState(state, p2, "Down");
    const down = buildLinkInstances(state, routes, ctx, first, new Set<ItemKey>([p2]));
    expect(down.byKey.get(cableA)).not.toBe(first.byKey.get(cableA));
    expect(down.byKey.get(cableA)?.dashed).toBe(true);
    expect(down.byKey.get(cableB)).toBe(first.byKey.get(cableB));

    reportLinkState(state, p2, "Up");
    const up = buildLinkInstances(state, routes, ctx, down);
    expect(up.byKey.get(cableA)?.dashed).toBe(false);
    expect(up.byKey.get(cableB)).toBe(down.byKey.get(cableB));
  });
});

// ---- The tier cue (hall-polish task 9.7; Requirement 8, criterion 9) ---------------------------

/** The fixture's Equipment_Kind takes the appearance that the tier cue names. */
const TIER_DECLS: ExtensionDeclarationPublic[] = DECLS.map((decl) => ({
  ...decl,
  equipmentKinds: [{ name: "Server" as KindName, height: 1, appearanceId: "tier-switch" }],
}));

const tierRegistry = (tier: boolean) =>
  buildAppearanceRegistry([
    {
      extension: "net",
      appearances: {
        link: [
          {
            id: "cable",
            lineStyle: "patch",
            downField: { field: "linkState", value: "Down" },
            ...(tier ? { tierCue: { betweenEquipment: ["tier-switch"] } } : {}),
          },
        ],
      },
    },
  ]).registry;

const tierContext = (tier: boolean): LinkInstanceContext =>
  context({ declarations: TIER_DECLS, registry: tierRegistry(tier) });

/** The sleeve bands alone along the route, with or without the down-dash. */
const sleeveDrawing = (dashed: boolean): string => drawing((along) => linkSleeveLit(dashed, along));

/**
 * The whole drawing of a Link at each sample: its own line (`#` or `.`), its sleeve flanks
 * (`s` or `.`), and the highlight rails beside it (`r` or `.`, `rail` absent for none).
 */
function cableDrawing(instance: LinkInstance | undefined, rail?: number): string {
  if (instance === undefined) throw new Error("no instance");
  const out: string[] = [];
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const along = (i + 0.5) * SAMPLE_STEP;
    const core = linkPatternLit(instance.pattern, instance.dashed, along) ? "#" : ".";
    const sleeve = instance.tier && linkSleeveLit(instance.dashed, along) ? "s" : ".";
    const rails = rail !== undefined && patternLit(rail, along / PATTERN_UNIT) ? "r" : ".";
    out.push(`${core}${sleeve}${rails}`);
  }
  return out.join("");
}

describe("the tier cue", () => {
  it("draws a cable with the tier cue differently for each Health_State, dashed or solid, and highlight", () => {
    const { state, routes } = hall();
    const points = routes.get(cableA) ?? [];
    const highlights: (number | undefined)[] = [undefined, ...RAIL_PATTERNS.map(patternCode)];
    for (const health of HEALTH_STATES) {
      state.health.items[cableA] = healthEntry(health);
      for (const down of [false, true]) {
        reportLinkState(state, p2, down ? "Down" : "Up");
        const withCue = linkInstance(state, cableA, points, tierContext(true));
        const without = linkInstance(state, cableA, points, tierContext(false));
        expect(withCue).toMatchObject({ health, dashed: down, tier: true });
        expect(without).toMatchObject({ health, dashed: down, tier: false });
        expect(withCue?.segments[SEGMENT_OFFSETS.tier]).toBe(1);
        expect(without?.segments[SEGMENT_OFFSETS.tier]).toBe(0);
        for (const rail of highlights) {
          expect(cableDrawing(withCue, rail)).not.toBe(cableDrawing(without, rail));
        }
      }
    }
  });

  it("differs from every Health_State pattern, the down-dash, and every highlight pattern", () => {
    const others = [
      ...HEALTH_STATES.flatMap((health) => [
        linkDrawing(LINK_HEALTH_PATTERNS[health], false),
        linkDrawing(LINK_HEALTH_PATTERNS[health], true),
      ]),
      ...RAIL_PATTERNS.map((p) => railDrawing(patternCode(p))),
    ];
    for (const dashed of [false, true]) {
      const sleeve = sleeveDrawing(dashed);
      expect(sleeve).toContain("#");
      for (const other of others) expect(sleeve).not.toBe(other);
    }
    // The bands widen the line on both sides by at least a pixel, where the Health_State
    // patterns and the down-dash cut it and the rails run beside it.
    expect(LINK_TIER_SLEEVE.flankRatio).toBeGreaterThan(0);
    expect(LINK_TIER_SLEEVE.minFlankPixels).toBeGreaterThanOrEqual(1);
    // No band is drawn in a gap of the down-dash: the band at 8.5 m reaches into the gap from
    // 8.52 m to 8.64 m (the 18th period of 0.48 m), and is drawn there only on a solid Link.
    const period = LINK_DOWN_DASH.on + LINK_DOWN_DASH.off;
    const gapStart = 17 * period + LINK_DOWN_DASH.on;
    expect(linkSleeveLit(false, gapStart + 0.005)).toBe(true);
    for (let along = gapStart + 0.0025; along < 18 * period; along += 0.005) {
      expect(linkSleeveLit(true, along)).toBe(false);
    }
  });
});

describe("linkShade (hall-polish Requirement 8, criteria 6 and 11)", () => {
  it("keeps the edge luminance between 55 and 80 percent of the centre's", () => {
    expect(LINK_SHADE.edge).toBeGreaterThanOrEqual(0.55);
    expect(LINK_SHADE.edge).toBeLessThanOrEqual(0.8);
    for (const core of [1.5, 2, 3, 5, 12]) {
      expect(linkShade(0, core)).toBe(1);
      // The centre of the outermost pixel, half a pixel inside each edge.
      expect(linkShade(core - 0.5, core)).toBeCloseTo(LINK_SHADE.edge, 10);
      expect(linkShade(-(core - 0.5), core)).toBeCloseTo(LINK_SHADE.edge, 10);
      expect(linkShade(core, core)).toBeCloseTo(LINK_SHADE.edge, 10);
    }
  });

  it("darkens steadily from the centre to each edge", () => {
    const core = 4;
    let last = 1;
    for (let side = 0; side <= core; side += 0.25) {
      const f = linkShade(side, core);
      expect(f).toBeLessThanOrEqual(last);
      expect(f).toBeGreaterThanOrEqual(LINK_SHADE.edge);
      last = f;
    }
  });

  it("leaves Links under 3 px wide and Reduced_Detail_Mode lines unshaded", () => {
    expect(linkShade(0.7, 0.75)).toBe(1);
    expect(linkShade(0.5, 0.5)).toBe(1);
    expect(linkShade(2, 3, false)).toBe(1);
  });

  it("states the same profile in GLSL", () => {
    expect(LINK_SHADE_GLSL).toContain(
      "float linkShade(float sidePixels, float corePixels, float shading)",
    );
    expect(LINK_SHADE_GLSL).toContain("0.35 * s * s");
    expect(LINK_SHADE_GLSL).toContain("< 3.0");
  });
});

// ---- Beads (network-topology task 18.2; design choice 22) --------------------------------------

const BEAD_REGISTRY = buildAppearanceRegistry([
  {
    extension: "net",
    appearances: {
      link: [
        {
          id: "cable",
          lineStyle: "patch",
          downField: { field: "linkState", value: "Down" },
          beads: { spacing: 0.15, radius: 2 },
        },
      ],
    },
  },
]).registry;

describe("Link beads (network-topology design choice 22)", () => {
  it("passes the bead spacing and radius per segment, and drops them in the Reduced_Detail_Mode", () => {
    const { state, routes } = hall();
    const points = routes.get(cableA) ?? [];
    const read = (instance: LinkInstance | undefined) => {
      const segments = instance?.segments ?? new Float32Array();
      const count = segments.length / LINK_SEGMENT_STRIDE;
      expect(count).toBeGreaterThan(0);
      return Array.from({ length: count }, (_, i) => [
        segments[i * LINK_SEGMENT_STRIDE + SEGMENT_OFFSETS.beadSpacing],
        segments[i * LINK_SEGMENT_STRIDE + SEGMENT_OFFSETS.beadRadius],
      ]);
    };
    const beaded = linkInstance(state, cableA, points, context({ registry: BEAD_REGISTRY }));
    expect(beaded?.beads).toEqual({ spacing: 0.15, radius: 2 });
    for (const [s, r] of read(beaded)) {
      expect(s).toBeCloseTo(0.15, 6);
      expect(r).toBe(2);
    }
    const reduced = linkInstance(
      state,
      cableA,
      points,
      context({ registry: BEAD_REGISTRY, reducedDetail: true }),
    );
    expect(reduced?.beads).toBeUndefined();
    for (const pair of read(reduced)) expect(pair).toEqual([0, 0]);
    const plain = linkInstance(state, cableA, points, downContext());
    for (const pair of read(plain)) expect(pair).toEqual([0, 0]);
  });

  it("lights a bead inside its disc only where the line itself is lit", () => {
    const solid = LINK_HEALTH_PATTERNS.Healthy;
    // Centres at 0.075 + k·0.15; radius 2 × half width 0.003 = 0.006 m.
    expect(linkBeadLit(solid, false, 0.15, 2, 0.075, 0, 0.003)).toBe(true);
    expect(linkBeadLit(solid, false, 0.15, 2, 0.075, 0.0055, 0.003)).toBe(true);
    expect(linkBeadLit(solid, false, 0.15, 2, 0.075, 0.0065, 0.003)).toBe(false);
    expect(linkBeadLit(solid, false, 0.15, 2, 0.1, 0.004, 0.003)).toBe(false);
    expect(linkBeadLit(solid, false, 0, 2, 0.075, 0, 0.003)).toBe(false);
    // In a gap of the down-dash (0.36 on, 0.12 off) the bead at 0.375 is dark.
    expect(linkPatternLit(solid, true, 0.375)).toBe(false);
    expect(linkBeadLit(solid, true, 0.15, 2, 0.375, 0, 0.003)).toBe(false);
    expect(linkBeadLit(solid, true, 0.15, 2, 0.225, 0, 0.003)).toBe(true);
    // Every lit bead point is a lit line point, for every Health_State pattern.
    for (const pattern of LINK_PATTERN_TABLE) {
      for (const dashed of [false, true]) {
        for (let along = 0; along < 1; along += 0.0013) {
          if (linkBeadLit(pattern, dashed, 0.15, 2, along, 0.002, 0.003)) {
            expect(linkPatternLit(pattern, dashed, along)).toBe(true);
          }
        }
      }
    }
  });

  it("keeps a dashed beaded Link dashed: line and beads together draw as the line alone", () => {
    const { state, routes } = hall();
    reportLinkState(state, p2, "Down");
    const instance = linkInstance(
      state,
      cableA,
      routes.get(cableA) ?? [],
      context({ registry: BEAD_REGISTRY }),
    );
    if (instance?.beads === undefined) throw new Error("no beads");
    expect(instance.dashed).toBe(true);
    const { spacing, radius } = instance.beads;
    const halfWidth = 0.003;
    const withBeads = drawing(
      (along) =>
        linkPatternLit(instance.pattern, instance.dashed, along) ||
        linkBeadLit(instance.pattern, instance.dashed, spacing, radius, along, 0, halfWidth),
    );
    expect(withBeads).toBe(instanceDrawing(instance));
    expect(longestGap(withBeads)).toBeGreaterThan(0);
    // Some bead centres fall in the down-dash's gaps and stay dark there.
    const dark = Array.from({ length: 16 }, (_, k) => spacing * (k + 0.5)).filter(
      (c) => !linkBeadLit(instance.pattern, true, spacing, radius, c, 0, halfWidth),
    );
    expect(dark.length).toBeGreaterThan(0);
  });

  it("states the same bead function in GLSL", () => {
    expect(LINK_BEAD_GLSL).toContain(
      "bool linkBeadLit(vec4 p, float dashed, float spacing, float radius, float along, float side, float halfWidth)",
    );
    expect(LINK_BEAD_GLSL).toContain("spacing * (floor(along / spacing) + 0.5)");
    expect(LINK_BEAD_GLSL).toContain("return linkPatternLit(p, dashed, along);");
  });
});

// ---- linkDimTint with the Overhead_View (hall-polish task 43.5; Req 28.15 to 28.17) -----------

describe("linkDimTint with the Overhead_View", () => {
  const FILTER_TINT: Record<string, string> = { [e1]: "#203040", [e2]: "#405060" };
  const OVERHEAD_TINT: Record<string, string> = { [e1]: "#506070", [e2]: "#708090" };

  const filter = (active: boolean, dimmed: readonly EntityKey[]): DimSource => ({
    active,
    dimmed: new Set(dimmed),
    matchingRacks: new Set(),
    matching: 0,
    frameTintOf: (key) => FILTER_TINT[key] ?? "#000000",
  });
  const overhead = (active: boolean, kept: readonly LinkKey[] = []): OverheadDim => ({
    active,
    kept: new Set(kept),
    frameTintOf: (key) => OVERHEAD_TINT[key] ?? "#000000",
  });

  const cable = (health?: HealthEntry) => {
    const { state, routes } = hall();
    if (health !== undefined) state.health.items[cableA] = health;
    const instance = linkInstance(state, cableA, routes.get(cableA) ?? [], context());
    if (instance === undefined) throw new Error("no instance");
    return { instance, routes, state };
  };

  it("keeps the Filter results with no OverheadDim and with an inactive one", () => {
    const { instance } = cable();
    const cases: [DimSource | undefined, string | undefined][] = [
      [undefined, undefined],
      [filter(false, [e1, e2]), undefined],
      [filter(true, [e1]), undefined],
      [filter(true, [e2]), undefined],
      [filter(true, [e1, e2]), FILTER_TINT[e1]],
    ];
    for (const [dim, expected] of cases) {
      expect(linkDimTint(instance, dim)).toBe(expected);
      expect(linkDimTint(instance, dim, overhead(false))).toBe(expected);
    }
  });

  it("dims a Link that is not kept against its first Component's Rack, and leaves a kept one", () => {
    const { instance } = cable();
    expect(linkDimTint(instance, undefined, overhead(true))).toBe(OVERHEAD_TINT[e1]);
    expect(linkDimTint(instance, filter(true, [e1]), overhead(true))).toBe(OVERHEAD_TINT[e1]);
    expect(linkDimTint(instance, undefined, overhead(true, [cableA]))).toBeUndefined();
    expect(linkDimTint(instance, filter(false, []), overhead(true, [cableA]))).toBeUndefined();
  });

  it("gives a Filter-dimmed Link the Filter's tint alone, kept and Critical or not", () => {
    const { instance } = cable(CRITICAL);
    const dim = filter(true, [e1, e2]);
    expect(linkDimTint(instance, dim, overhead(true, [cableA]))).toBe(FILTER_TINT[e1]);
    expect(linkDimTint(instance, dim, overhead(true))).toBe(FILTER_TINT[e1]);
  });

  it("scales a Link's colour once where both dims apply", () => {
    const { state, routes } = cable();
    const set = buildLinkInstances(state, routes, context());
    const dim = filter(true, [e1, e2]);
    const filterOnly = Array.from(linkSegmentArray(set, undefined, dim));
    expect(Array.from(linkSegmentArray(set, undefined, dim, overhead(true)))).toEqual(filterOnly);
    expect(filterOnly).not.toEqual(Array.from(linkSegmentArray(set)));
    // Kept Links are drawn at full strength while the Overhead_View is active.
    const kept = overhead(true, [cableA, cableB]);
    expect(Array.from(linkSegmentArray(set, undefined, undefined, kept))).toEqual(
      Array.from(linkSegmentArray(set)),
    );
  });
});
