// Feature: hall-polish, Property 23: The Filter dims exactly the non-matching Equipment.
// For all Inventories and Filters, an Equipment item matches when it matches at least one chosen
// value of every Filter group that has a chosen value, the set of Equipment items drawn as
// Dimmed_Items equals the Equipment items of the current Data_Hall that the Filter does not match,
// and the order of Tab and of the Next_Issue_Control is independent of the Filter; and for all
// colours that a Dimmed_Item draws (faces, Status_LEDs, Components, and Links) and frame tints,
// the dimmed colour, computed in floating point with `dimFactor` before the 8-bit output, has a
// luminance difference from the frame front of at most 35 percent of the usual one, so that the
// On_Screen_Contrast's excess over 1 falls to at most 35 percent of its usual value (decisions
// item 52), and, on the front and rear faces, for every colour with a CIELAB chroma of at least
// 2, the same CIELAB hue angle within 0.5 degrees.
//
// **Validates: Requirements 14.1, 14.2, 14.4, 14.5**
//
// The match oracle reads each group as the set of values that the Equipment item has in it and
// asks for a non-empty intersection with the chosen values of every group that has one. The
// Equipment items of the current Data_Hall are the drawable ones of `equipmentFocusOrder`. The
// states of `arbDisplayedState` carry no provider types or tags, so the test adds generated
// `providerType` and `tags` fields to the entities. The Tab and Next_Issue orders take no Filter
// input; the test checks that they are the same before and after the Filter is applied, and that
// every Dimmed_Item stays in the Tab order.
//
// The colours are the Equipment colours of the hall palette (`HALL_PALETTE`: face plates, the
// Status_LED bezel, Color_By and Availability_Zone face colours, Status_LED colours), the face
// label colour, and every hex colour in the registered client parts and the face furniture
// (Components, Links, plates, markers, text), each on every face under Base_Lighting (emissive
// palette entries on "emissive" only). The dim factor
// is clamped so that no linear channel exceeds 1, as the callers do (design choice 15). CIELAB is
// computed in floating point from linear RGB with the constants of `a11y/colour.ts`.
import type { EntityKey, FieldValue, HealthState, KindName, PowerState } from "@rackwalk/contract";
import { COMPUTE_KINDS } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { FRAME_TINTS, HALL_PALETTE } from "../../test/support/arb/hall-palette.js";
import { arbDisplayedState } from "../../test/support/arb/hall-state.js";
import { labOf } from "../a11y/colour.js";
import { equipmentFocusOrder } from "../a11y/focus-order.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { GENERIC_CLIENT_PART } from "../extensions/generic/appearances.js";
import { NETWORK_CLIENT_PART } from "../extensions/network/appearances.js";
import { placeHall } from "../geometry/place-hall.js";
import { issueOrder } from "../navigation/next-issue.js";
import { HALL_COLOURS, HALL_TEXT_COLOURS } from "../overlays/palette.js";
import * as EquipmentInstances from "../render-model/equipment-instances.js";
import {
  CUBE_FACES,
  DIM_CONTRAST_FRACTION,
  dimFactor,
  type LinearRgb,
  type ShadedFace,
  toLinearRgb,
} from "../render-model/shading.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { dimmedItems, type Filter, filterActive, filterMatches } from "./filter.js";

const NUM_RUNS = 200;
const TEST_TIMEOUT_MS = 120_000;

// ---- The Filter part ------------------------------------------------------------------------

const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];
const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];
const PROVIDER_TYPES = ["AWS::EC2::Volume", "Microsoft.Sql/servers", "AWS::S3::Bucket"] as const;
const TAGS = ["env:prod", "env:dev", "team:core", "owner"] as const;

/** Adds generated `providerType` and `tags` fields to the entities of the state. */
function withExtraFields(state: DisplayedState): fc.Arbitrary<DisplayedState> {
  const keys = [...state.entities.keys()].sort();
  const extra = fc.record(
    {
      providerType: fc.constantFrom<FieldValue>(...PROVIDER_TYPES, 7),
      tags: fc.oneof(
        fc.subarray<string>([...TAGS]).map((v): FieldValue => v),
        fc.constantFrom<FieldValue>(...TAGS),
        fc.constant<FieldValue>([3, true]),
      ),
    },
    { requiredKeys: [] },
  );
  return fc.array(extra, { minLength: keys.length, maxLength: keys.length }).map((extras) => {
    const entities = new Map(state.entities);
    keys.forEach((key, i) => {
      const entity = entities.get(key);
      const add = extras[i];
      if (entity === undefined || add === undefined) return;
      const fields = { ...entity.fields };
      if (add.providerType !== undefined) fields.providerType = add.providerType;
      if (add.tags !== undefined) fields.tags = add.tags;
      entities.set(key, { ...entity, fields });
    });
    return { ...state, entities };
  });
}

/** A Filter over values that the state holds and values that it does not. */
function arbFilter(state: DisplayedState): fc.Arbitrary<Filter> {
  const kinds = [...new Set([...state.placements.values()].map((p) => p.equipmentKind))];
  const zones = [
    ...new Set(
      [...state.entities.values()].flatMap((e) =>
        e.availabilityZone === undefined ? [] : [e.availabilityZone],
      ),
    ),
  ];
  const group = <T>(pool: readonly T[]): fc.Arbitrary<Set<T>> =>
    fc.oneof(
      { weight: 2, arbitrary: fc.constant(new Set<T>()) },
      { weight: 1, arbitrary: fc.subarray([...pool]).map((v) => new Set(v)) },
    );
  return fc.record({
    equipmentKinds: group<KindName>([...kinds, "No_Such_Kind" as KindName]),
    health: group(HEALTH_STATES),
    power: group(POWER_STATES),
    zones: group([...zones, "none", "zone-elsewhere"]),
    providerTypes: group([...PROVIDER_TYPES, "Other::Type"]),
    tags: group([...TAGS, "unused"]),
  });
}

/** The values that the Equipment item of the entity has in each group of the Filter. */
function valuesOf(state: DisplayedState, key: EntityKey) {
  const entity = state.entities.get(key);
  const placement = state.placements.get(key);
  const strings = (v: FieldValue | undefined): string[] =>
    v === undefined ? [] : (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string");
  const power: PowerState[] = [];
  if (entity?.kind === COMPUTE_KINDS.vm) {
    const p = entity.fields.powerState;
    power.push(
      typeof p === "string" && (POWER_STATES as readonly string[]).includes(p)
        ? (p as PowerState)
        : "Unknown",
    );
  }
  return {
    equipmentKinds: placement === undefined ? [] : [placement.equipmentKind],
    health: [state.health.equipment[key]?.state ?? "Unknown"],
    power,
    zones: entity?.availabilityZone === undefined ? [] : [entity.availabilityZone],
    providerTypes: strings(entity?.fields.providerType).slice(0, 1),
    tags: strings(entity?.fields.tags),
  };
}

function oracleMatches(state: DisplayedState, key: EntityKey, filter: Filter): boolean {
  const values = valuesOf(state, key);
  const groups = Object.keys(values) as (keyof typeof values)[];
  return groups.every((g) => {
    const chosen = filter[g] as Set<string>;
    return chosen.size === 0 || (values[g] as string[]).some((v) => chosen.has(v));
  });
}

const arbCase = arbPublicDeclarations()
  .chain((set) => arbDisplayedState(set, { maxComponentsPerEntity: 1 }))
  .chain(withExtraFields)
  .chain((state) => fc.record({ state: fc.constant(state), filter: arbFilter(state) }));

describe("Property 23: The Filter dims exactly the non-matching Equipment", () => {
  it(
    "matches by every chosen group, dims exactly the non-matching Equipment, and keeps the orders",
    () => {
      let active = 0;
      let someDimmed = 0;
      let someMatched = 0;
      fc.assert(
        fc.property(arbCase, ({ state, filter }) => {
          const geometry = placeHall(state.layout);
          const tabBefore = equipmentFocusOrder(state);
          const issuesBefore = issueOrder(state, geometry).map((e) => e.entityKey);

          const hallItems = new Set(tabBefore);
          const isActive = filterActive(filter);
          const expected = new Set<EntityKey>();
          for (const key of hallItems) {
            const matches = filterMatches(state, key, filter);
            expect(matches).toBe(oracleMatches(state, key, filter));
            if (isActive && !matches) expected.add(key);
            if (matches) someMatched++;
          }
          const dimmed = dimmedItems(state, filter);
          expect([...dimmed].sort()).toEqual([...expected].sort());
          expect(isActive).toBe(Object.values(filter).some((s: Set<unknown>) => s.size > 0));

          // The Filter changes neither the Tab order nor the Next_Issue order, and every
          // Dimmed_Item stays in the Tab order.
          expect(equipmentFocusOrder(state)).toEqual(tabBefore);
          expect(issueOrder(state, geometry).map((e) => e.entityKey)).toEqual(issuesBefore);
          for (const key of dimmed) expect(hallItems.has(key)).toBe(true);

          if (isActive) active++;
          if (dimmed.size > 0) someDimmed++;
        }),
        { numRuns: NUM_RUNS },
      );
      expect(active).toBeGreaterThan(NUM_RUNS / 3);
      expect(someDimmed).toBeGreaterThan(NUM_RUNS / 5);
      expect(someMatched).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});

// ---- The colour part ------------------------------------------------------------------------

const HEX = /^#[0-9a-f]{6}$/i;

/** Every `#rrggbb` string reachable from the value, skipping functions and cycles. */
function hexColoursIn(value: unknown, seen = new WeakSet<object>(), out = new Set<string>()) {
  if (typeof value === "string") {
    if (HEX.test(value)) out.add(value.toLowerCase());
  } else if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    const items = value instanceof Map ? [...value.values()] : Object.values(value);
    for (const v of items) hexColoursIn(v, seen, out);
  }
  return out;
}

interface DrawnColour {
  readonly colour: string;
  readonly faces: readonly ShadedFace[];
}

const ALL_FACES: readonly ShadedFace[] = [...CUBE_FACES, "emissive"];

/**
 * The hall palette entries that Equipment draws: the face plates, the Status_LED bezel, the
 * Color_By face colours, the Availability_Zone tints, and the Status_LED colours. The Rack_Frame
 * tints, the Blanking_Panels, the trays and rear fittings, the Decoration, and the fog belong to
 * no Equipment item and are never dimmed.
 */
const EQUIPMENT_HALL_NAMES: ReadonlySet<string> = new Set([
  "hall.unitFace",
  "hall.unitFaceAlternate",
  "hall.unitFacePlain",
  "hall.unitFacePlainAlternate",
  "hall.statusLedBezel",
]);

const isEquipmentEntry = (name: string): boolean =>
  EQUIPMENT_HALL_NAMES.has(name) ||
  name.startsWith("stepPalette.") ||
  name.startsWith("availabilityZoneTint.") ||
  name.startsWith("health.");

const DRAWN_COLOURS: readonly DrawnColour[] = [
  { colour: HALL_TEXT_COLOURS.faceLabel, faces: CUBE_FACES },
  ...HALL_PALETTE.filter((e) => isEquipmentEntry(e.name)).map((e) => ({
    colour: e.colour,
    faces: e.emissive ? (["emissive"] as const) : CUBE_FACES,
  })),
  ...[
    ...hexColoursIn([
      COMPUTE_CLIENT_PART,
      GENERIC_CLIENT_PART,
      NETWORK_CLIENT_PART,
      { ...EquipmentInstances },
    ]),
  ].map((colour) => ({ colour, faces: ALL_FACES })),
];

const FRAME_COLOURS: readonly string[] = [
  ...new Set([...FRAME_TINTS.map((t) => t.colour), HALL_COLOURS.rackFrame]),
];

const SHADES: Readonly<Record<ShadedFace, number>> = {
  px: 0.25,
  nx: 0.25,
  py: 1.9,
  ny: 0.2,
  pz: 1.0,
  nz: 1.0,
  emissive: 1,
};

/** The faces on which the dimmed colour keeps its hue: the front and the rear. */
const HUE_FACES: ReadonlySet<ShadedFace> = new Set<ShadedFace>(["pz", "nz"]);

function luminanceOf(c: LinearRgb): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

// sRGB linear light to XYZ under D65, as `a11y/colour.ts` holds it.
const M = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
] as const;
const WHITE = M.map((row) => row[0] + row[1] + row[2]);
const EPSILON = (6 / 29) ** 3;
const SLOPE = 1 / (3 * (6 / 29) ** 2);
const f = (t: number) => (t > EPSILON ? Math.cbrt(t) : t * SLOPE + 4 / 29);

function labOfLinear(c: LinearRgb): { L: number; a: number; b: number } {
  const [fx, fy, fz] = M.map((row, i) =>
    f((row[0] * c.r + row[1] * c.g + row[2] * c.b) / (WHITE[i] ?? 1)),
  ) as [number, number, number];
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

function hueDifference(x: { a: number; b: number }, y: { a: number; b: number }): number {
  const d = ((Math.atan2(y.b, y.a) - Math.atan2(x.b, x.a)) * 180) / Math.PI;
  return Math.abs(((((d + 180) % 360) + 360) % 360) - 180);
}

const arbColourCase = fc.constantFrom(...DRAWN_COLOURS).chain((drawn) =>
  fc.record({
    colour: fc.constant(drawn.colour),
    face: fc.constantFrom(...drawn.faces),
    frame: fc.constantFrom(...FRAME_COLOURS),
  }),
);

describe("Property 23: a Dimmed_Item keeps at most 35 percent of its contrast and its hue", () => {
  it("dims every drawn colour toward the frame front within the contrast and hue bounds", () => {
    // The float CIELAB of this test agrees with `labOf`.
    for (const { colour } of DRAWN_COLOURS) {
      const x = labOf(colour);
      const y = labOfLinear(toLinearRgb(colour));
      expect(Math.abs(x.L - y.L) + Math.abs(x.a - y.a) + Math.abs(x.b - y.b)).toBeLessThan(1e-9);
    }
    fc.assert(
      fc.property(arbColourCase, ({ colour, face, frame }) => {
        const shade = SHADES[face];
        const base = toLinearRgb(colour);
        const c: LinearRgb = {
          r: Math.min(1, base.r * shade),
          g: Math.min(1, base.g * shade),
          b: Math.min(1, base.b * shade),
        };
        const Y = luminanceOf(c);
        const Yf = luminanceOf(toLinearRgb(frame));
        const maxChannel = Math.max(c.r, c.g, c.b);
        const k = Math.min(dimFactor(Y, Yf), maxChannel > 0 ? 1 / maxChannel : 1);
        const d: LinearRgb = { r: c.r * k, g: c.g * k, b: c.b * k };
        expect(Math.max(d.r, d.g, d.b)).toBeLessThanOrEqual(1 + 1e-12);
        const Yd = luminanceOf(d);

        expect(Math.abs(Yd - Yf)).toBeLessThanOrEqual(
          DIM_CONTRAST_FRACTION * Math.abs(Y - Yf) + 1e-12,
        );
        const excess = (a: number, b: number) =>
          (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) - 1;
        expect(excess(Yd, Yf)).toBeLessThanOrEqual(DIM_CONTRAST_FRACTION * excess(Y, Yf) + 1e-12);

        // The hue clause covers the front and rear faces, which are what a User reads; the
        // Equipment box sides sit recessed inside the Rack (user decision, decisions item 52).
        const before = labOfLinear(c);
        if (HUE_FACES.has(face) && Math.hypot(before.a, before.b) >= 2) {
          expect(hueDifference(before, labOfLinear(d))).toBeLessThanOrEqual(0.5);
        }
      }),
      { numRuns: Math.max(NUM_RUNS, DRAWN_COLOURS.length * 4) },
    );
  });
});
