// Property 15: Network_Cable width, tier cue, and dash length (hall-polish design.md; task 9.6).
//
// Over generated Network_Cables, with and without `speedMbps`, between Switch_Equipment items and
// Equipment of other kinds, at generated distances and fields of view, built through
// `linkInstance` with the Network client part:
// - the world width follows the `speedMbps` thresholds of Requirement 8, criterion 7, and the
//   drawn width (as the Link layer's vertex shader takes it) is never under 1.5 pixels;
// - the tier cue is on exactly when both ends are Switch_Equipment (criterion 8);
// - each dash and each gap of the drawing, the core line (Health_State pattern under the
//   down-dash) and the sleeve bands of the tier cue alike, is at least 3 pixels long once the
//   Link layer lengthens the whole drawing by `linkPatternScale`, and the drawing is lengthened
//   only where its lengths in metres would give less (criterion 10; decisions item 3).
//
// The dash runs are measured exactly: every length of the patterns is a whole number of `CELL`
// metres (checked below), so each drawing is constant on each cell, and one common period of
// cells holds every run of the drawing, wrapped at its ends.
import {
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldValue,
  type HealthState,
  type KindName,
  type Link,
  type LinkKey,
  NETWORK_STATE,
  type WireComponent,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHall } from "../../test/support/fixed-hall.js";
import { NETWORK_APPEARANCE_IDS, NETWORK_CLIENT_PART } from "../extensions/network/appearances.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "./appearances.js";
import {
  LINK_DOWN_DASH,
  LINK_HEALTH_PATTERNS,
  LINK_TIER_SLEEVE,
  type LinkInstance,
  type LinkInstanceContext,
  linkInstance,
  linkPatternLit,
  linkPatternScale,
  linkSleeveLit,
  SEGMENT_OFFSETS,
} from "./link-instances.js";

const RUNS = { numRuns: 150 };

const KINDS = {
  switchEquipment: "Switch_Equipment" as KindName,
  hostServer: "Host_Server" as KindName,
  genericEquipment: "Generic_Equipment" as KindName,
  networkCable: "Network_Cable" as KindName,
  networkPort: "Network_Port" as KindName,
};

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  {
    name: "Network",
    entityKinds: [],
    equipmentKinds: [
      {
        name: KINDS.switchEquipment,
        height: 1,
        appearanceId: NETWORK_APPEARANCE_IDS.switchEquipment,
      },
      { name: KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
      { name: KINDS.genericEquipment, height: 1, appearanceId: "generic-unit" },
    ],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [
      {
        name: KINDS.networkCable,
        route: "overhead-trays",
        appearanceId: NETWORK_APPEARANCE_IDS.networkCable,
        fields: [],
        features: [],
      },
    ],
    associationKinds: [],
    viewLayer: "Network",
    operations: [],
  },
];

const CONTEXT: LinkInstanceContext = {
  declarations: DECLARATIONS,
  registry: buildAppearanceRegistry([NETWORK_CLIENT_PART]).registry,
  reducedDetail: false,
};

/** The placed entities, by the Equipment_Kind of their Rack. */
const ENTITIES: readonly { key: EntityKey; kind: KindName }[] = [
  { key: "c1:sw-1" as EntityKey, kind: KINDS.switchEquipment },
  { key: "c1:sw-2" as EntityKey, kind: KINDS.switchEquipment },
  { key: "c1:sw-3" as EntityKey, kind: KINDS.switchEquipment },
  { key: "c1:host-1" as EntityKey, kind: KINDS.hostServer },
  { key: "c1:host-2" as EntityKey, kind: KINDS.hostServer },
  { key: "c1:res-1" as EntityKey, kind: KINDS.genericEquipment },
  { key: "c1:res-2" as EntityKey, kind: KINDS.genericEquipment },
];

const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];
const LINK_STATES = [
  NETWORK_STATE.linkState.up,
  NETWORK_STATE.linkState.down,
  NETWORK_STATE.linkState.unknown,
  undefined,
] as const;

/** The width of Requirement 8, criterion 7, in metres, restated from the criterion. */
function expectedWidth(speed: FieldValue | undefined): number {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return 0.006;
  if (speed <= 1_000) return 0.004;
  if (speed <= 10_000) return 0.006;
  if (speed <= 25_000) return 0.008;
  return 0.01;
}

const arbSpeed: fc.Arbitrary<FieldValue | undefined> = fc.oneof(
  { weight: 2, arbitrary: fc.constant(undefined) },
  {
    weight: 3,
    arbitrary: fc.constantFrom(0, 1_000, 1_001, 10_000, 10_001, 25_000, 25_001, 100_000),
  },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 400_000 }) },
  { weight: 2, arbitrary: fc.double({ min: 0, max: 400_000, noNaN: true }) },
  { weight: 1, arbitrary: fc.constantFrom("10G", "", Number.NaN, true) },
);

interface CableSpec {
  a: number;
  b: number;
  speed: FieldValue | undefined;
  health: HealthState;
  stateA: (typeof LINK_STATES)[number];
  stateB: (typeof LINK_STATES)[number];
}

const arbCable: fc.Arbitrary<CableSpec> = fc
  .record({
    a: fc.nat({ max: ENTITIES.length - 1 }),
    b: fc.nat({ max: ENTITIES.length - 2 }),
    speed: arbSpeed,
    health: fc.constantFrom(...HEALTH_STATES),
    stateA: fc.constantFrom(...LINK_STATES),
    stateB: fc.constantFrom(...LINK_STATES),
  })
  // Two different entities: `b` skips `a`.
  .map((c) => ({ ...c, b: c.b >= c.a ? c.b + 1 : c.b }));

/** A view: camera distance to the Link, vertical field of view, and viewport height. */
const arbView = fc.record({
  distance: fc.double({ min: 0.2, max: 80, noNaN: true }),
  fovDegrees: fc.double({ min: 20, max: 100, noNaN: true }),
  viewportHeight: fc.integer({ min: 360, max: 2160 }),
});

/** Pixels per metre at `distance`, as the Link layer's shaders measure it. */
function pixelsPerMetre(view: { distance: number; fovDegrees: number; viewportHeight: number }) {
  const focal = 1 / Math.tan((view.fovDegrees * Math.PI) / 360);
  return (focal * (view.viewportHeight / 2)) / view.distance;
}

function portState(state: (typeof LINK_STATES)[number]): Record<string, FieldValue> {
  return state === undefined ? {} : { linkState: state };
}

/** The instances of the generated cables, each in a hall of its placed entities. */
function buildCables(specs: readonly CableSpec[]): { spec: CableSpec; instance: LinkInstance }[] {
  const components: WireComponent[] = [];
  const links: Link[] = [];
  specs.forEach((spec, i) => {
    const pa = `c1:port-${i}-a` as ComponentKey;
    const pb = `c1:port-${i}-b` as ComponentKey;
    const ea = ENTITIES[spec.a]?.key as EntityKey;
    const eb = ENTITIES[spec.b]?.key as EntityKey;
    components.push(
      {
        ...fixedComponent(pa, ea, "rear"),
        kind: KINDS.networkPort,
        fields: portState(spec.stateA),
      },
      {
        ...fixedComponent(pb, eb, "rear"),
        kind: KINDS.networkPort,
        fields: portState(spec.stateB),
      },
    );
    links.push({
      key: `c1:cable-${i}` as LinkKey,
      providerId: `cable-${i}`,
      kind: KINDS.networkCable,
      endpoints: [pa, pb],
      healthSignals: [],
      fields: spec.speed === undefined ? {} : { speedMbps: spec.speed },
    });
  });
  const rackOf = (kind: KindName, id: string) => {
    const keys = ENTITIES.filter((e) => e.kind === kind).map((e) => e.key);
    return {
      id,
      position: id === "rack-sw" ? 1 : id === "rack-host" ? 2 : 3,
      slotCount: 20,
      equipmentKind: kind,
      placements: keys.map((key, i) => [key, i + 1, 1] as const),
    };
  };
  const { state } = fixedHall(
    [
      {
        id: "row-1",
        racks: [
          rackOf(KINDS.switchEquipment, "rack-sw"),
          rackOf(KINDS.hostServer, "rack-host"),
          rackOf(KINDS.genericEquipment, "rack-gen"),
        ],
      },
    ],
    { components, links },
  );
  const points = [vec3(0, 2.4, 0), vec3(0, 2.4, 3), vec3(4, 2.4, 3)];
  return specs.map((spec, i) => {
    const key = `c1:cable-${i}` as LinkKey;
    state.health.items[key] =
      spec.health === "Healthy"
        ? { state: spec.health }
        : { state: spec.health, reason: { inputs: [] } };
    const instance = linkInstance(state, key, points, CONTEXT);
    if (instance === undefined) throw new Error(`no instance of ${key}`);
    return { spec, instance };
  });
}

// ---- Exact runs of a drawing ------------------------------------------------------------------

/** The cell, in metres, of which every pattern length is a whole number. */
const CELL = 0.005;

const PATTERN_LENGTHS = [
  ...Object.values(LINK_HEALTH_PATTERNS).flatMap((p) => p.dashes),
  LINK_DOWN_DASH.on,
  LINK_DOWN_DASH.off,
  LINK_TIER_SLEEVE.band,
  LINK_TIER_SLEEVE.spacing,
];

const cells = (metres: number): number => Math.round(metres / CELL);
const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const lcm = (a: number, b: number): number => (a === 0 || b === 0 ? a || b : (a / gcd(a, b)) * b);

/** One period, in cells, of every drawing: the down-dash, the sleeve, and every pattern. */
const PERIOD_CELLS = [
  cells(LINK_DOWN_DASH.on + LINK_DOWN_DASH.off),
  cells(LINK_TIER_SLEEVE.spacing),
  ...Object.values(LINK_HEALTH_PATTERNS).map((p) => cells(p.dashes.reduce((s, d) => s + d, 0))),
].reduce(lcm, 1);

/**
 * The lengths, in metres before the scale, of the runs of `lit` over one period, wrapped at the
 * ends; empty where `lit` does not change.
 */
function runLengths(lit: (along: number) => boolean): number[] {
  const samples: boolean[] = [];
  for (let i = 0; i < PERIOD_CELLS; i++) samples.push(lit((i + 0.5) * CELL));
  const start = samples.findIndex((s, i) => s !== samples[(i + PERIOD_CELLS - 1) % PERIOD_CELLS]);
  if (start < 0) return [];
  const runs: number[] = [];
  let length = 0;
  for (let k = 0; k < PERIOD_CELLS; k++) {
    const i = (start + k) % PERIOD_CELLS;
    if (k > 0 && samples[i] !== samples[(i + PERIOD_CELLS - 1) % PERIOD_CELLS]) {
      runs.push(length * CELL);
      length = 0;
    }
    length++;
  }
  runs.push(length * CELL);
  return runs;
}

/** The runs of the core line and, with the tier cue, of the sleeve bands of an instance. */
function drawingRuns(instance: LinkInstance): number[] {
  const core = runLengths((a) => linkPatternLit(instance.pattern, instance.dashed, a));
  const sleeve = instance.tier ? runLengths((a) => linkSleeveLit(instance.dashed, a)) : [];
  return [...core, ...sleeve];
}

describe("Property 15: Network_Cable width, tier cue, and dash length", () => {
  it("measures every pattern length in whole cells", () => {
    for (const length of PATTERN_LENGTHS) {
      expect(Math.abs(length / CELL - cells(length))).toBeLessThan(1e-9);
    }
  });

  // **Validates: Requirements 8.7, 8.8, 8.10**
  it("follows the speed thresholds, the tier rule, and the 3-pixel dash", () => {
    fc.assert(
      fc.property(fc.array(arbCable, { minLength: 1, maxLength: 6 }), arbView, (specs, view) => {
        const ppm = pixelsPerMetre(view);
        for (const { spec, instance } of buildCables(specs)) {
          // Criterion 7: the width by speed, never under 1.5 pixels on screen.
          expect(instance.style).toBe("ribbon");
          expect(instance.worldWidth).toBeCloseTo(expectedWidth(spec.speed), 12);
          const drawnPixels = Math.max(instance.worldWidth * ppm, instance.minPixelWidth);
          expect(drawnPixels).toBeGreaterThanOrEqual(1.5);

          // Criterion 8: the tier cue exactly between two Switch_Equipment items.
          const bothSwitches =
            ENTITIES[spec.a]?.kind === KINDS.switchEquipment &&
            ENTITIES[spec.b]?.kind === KINDS.switchEquipment;
          expect(instance.tier).toBe(bothSwitches);
          expect(instance.segments[SEGMENT_OFFSETS.tier]).toBe(bothSwitches ? 1 : 0);

          // Criterion 10: every dash and gap at least 3 pixels after the whole drawing is
          // lengthened by one factor, and lengthened only where the metres give less.
          const runs = drawingRuns(instance);
          const scale = linkPatternScale(instance.shortestDash, ppm);
          for (const run of runs) {
            // Relative tolerance for floating-point rounding only (cell sums against metres).
            expect(run * scale * ppm).toBeGreaterThanOrEqual(3 * (1 - 1e-9));
          }
          const shortestRun = Math.min(Infinity, ...runs);
          if (shortestRun * ppm >= 3) expect(scale).toBe(1);
        }
      }),
      RUNS,
    );
    // About 4 s alone, as every dash and gap of each pattern is measured cell by cell; more under
    // the load of the full suite, so the 5 s default is too short.
  }, 60_000);
});
