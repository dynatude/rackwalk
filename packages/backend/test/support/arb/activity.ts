// fast-check arbitraries for measured activity (hall-polish task 29.7; design.md Property 36;
// Req 26.8 to 26.11).
//
// - `arbSeed`: a seed of the Simulated_Adapter, the unsigned 32-bit integers with both ends at
//   times. It is the seed arbitrary of `sim-settings.ts`, re-exported so the activity properties
//   draw seeds as every other Simulated_Adapter property does.
// - `arbActivityIntervalSeconds`: a Simulated_Adapter Activity_Interval above 0, 10 to 3,600 whole
//   seconds (hall-polish glossary), with both ends at times.
// - `arbActivityItems`: a few simulated items with distinct provider identifiers, each with a
//   non-empty set of Activity_Value fields in the order of `ACTIVITY_VALUE_FIELDS`.
// - `arbValueSequence`: one Activity_Value field and a sequence of measured values for it, finite
//   and at or above 0, percentages up to 100 and traffic up to 10^12 bits per second. The values
//   lean on the step boundaries and the margin boundaries of Req 26.10 (exactly at them and one
//   rounding step to either side), and part of the sequences walk in small moves, so that the
//   reported step holds and changes in turn.
// - `arbActivityReads`: M items (1 to 3,500 keys, with 999 to 1,001 and 2,000 to 2,001 at times)
//   and a sequence of reads, each offered at a whole second, with the changed stepped values of
//   some or all items. The values come from small sets of steps, so a read often repeats the value
//   last sent for an item. In a periodic case the reads come every T seconds, the Activity_Interval,
//   with M at most 1,000 × T and T from ceil(M / 1,000) up, so the bound of Req 26.11 is tight.
//   Otherwise the reads come 0 to 8 seconds apart, several at one second at times. The values of
//   a read are drawn from a seed through a small hash generator, so that thousands of items stay
//   cheap to generate; the read count, the times, the coverage, and the seeds shrink.
import {
  ACTIVITY_PERCENT_FIELDS,
  ACTIVITY_VALUE_FIELDS,
  type ActivityValueField,
  type ActivityValues,
  type ItemKey,
  type KindName,
  type ProviderId,
} from "@rackwalk/contract";
import fc from "fast-check";
import { arbSeed } from "./sim-settings.js";

export { arbSeed };

// ---------------------------------------------------------------------------------------------
// The Simulated_Adapter inputs
// ---------------------------------------------------------------------------------------------

/** The Simulated_Adapter Activity_Interval in whole seconds above 0 (hall-polish glossary). */
export const arbActivityIntervalSeconds: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.constantFrom(10, 3_600), weight: 1 },
  { arbitrary: fc.integer({ min: 10, max: 120 }), weight: 2 },
  { arbitrary: fc.integer({ min: 10, max: 3_600 }), weight: 2 },
);

/** One simulated item with its Activity_Value fields, as `measuredActivityAt` takes items. */
export interface ActivityItemCase {
  readonly category: "entity" | "component";
  readonly kind: KindName;
  readonly providerId: ProviderId;
  readonly fields: readonly ActivityValueField[];
}

/** One to eight items with distinct provider identifiers and non-empty ordered field sets. */
export const arbActivityItems: fc.Arbitrary<ActivityItemCase[]> = fc.uniqueArray(
  fc.record({
    category: fc.constantFrom("entity" as const, "component" as const),
    kind: fc
      .constantFrom("vm", "host", "network-port", "virtual-interface")
      .map((kind) => kind as KindName),
    providerId: fc
      .oneof(
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.nat({ max: 999 }).map((n) => `sim:vm:az-1:${n}`),
      )
      .map((id) => id as ProviderId),
    fields: fc
      .subarray([...ACTIVITY_VALUE_FIELDS], { minLength: 1 })
      .map((fields) =>
        [...fields].sort(
          (a, b) => ACTIVITY_VALUE_FIELDS.indexOf(a) - ACTIVITY_VALUE_FIELDS.indexOf(b),
        ),
      ),
  }),
  { minLength: 1, maxLength: 8, selector: (item) => item.providerId },
);

/** Epoch milliseconds from 2020 to 2035, as read times. */
export const arbEpochMs: fc.Arbitrary<number> = fc.integer({
  min: Date.UTC(2020, 0, 1),
  max: Date.UTC(2035, 0, 1),
});

// ---------------------------------------------------------------------------------------------
// Measured value sequences
// ---------------------------------------------------------------------------------------------

/** One field and the measured values that a Cloud_Adapter reads for it, in read order. */
export interface ValueSequence {
  readonly field: ActivityValueField;
  readonly values: readonly number[];
}

const PERCENT_FIELDS: readonly ActivityValueField[] = ACTIVITY_PERCENT_FIELDS;
const TRAFFIC_FIELDS = ACTIVITY_VALUE_FIELDS.filter((field) => !PERCENT_FIELDS.includes(field));

/** The double just below and just above `x`, approximately one rounding step away. */
function neighbours(x: number): number[] {
  return [x * (1 - 2 ** -52), x, x * (1 + 2 ** -52)];
}

/** The percentage step boundaries and margin boundaries, and their neighbours, within [0, 100]. */
const PERCENT_EDGES: readonly number[] = (() => {
  const edges = new Set<number>();
  for (let r = 0; r <= 100; r += 10) {
    for (const x of [r - 2, r, r + 10, r + 12, r - 1.5, r + 11.5]) {
      for (const n of neighbours(x)) if (n >= 0 && n <= 100) edges.add(n);
    }
  }
  edges.add(0);
  edges.add(100);
  return [...edges];
})();

/** The traffic steps, 1,000 to 10^11, written out by multiplying by 10. */
const POWERS: readonly number[] = (() => {
  const powers: number[] = [];
  for (let p = 1_000; p <= 100_000_000_000; p *= 10) powers.push(p);
  return powers;
})();

/** The traffic step boundaries and margin boundaries, and their neighbours. */
const TRAFFIC_EDGES: readonly number[] = (() => {
  const edges = new Set<number>([0, 1, 999, 1e12]);
  for (const p of POWERS) {
    for (const x of [p, (p / 10) * 8, (p / 10) * 12, (p / 10) * 9, (p / 10) * 11]) {
      for (const n of neighbours(x)) edges.add(n);
    }
  }
  return [...edges];
})();

const arbPercent: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.constantFrom(...PERCENT_EDGES), weight: 3 },
  { arbitrary: fc.integer({ min: 0, max: 100 }), weight: 2 },
  { arbitrary: fc.double({ min: 0, max: 100, noNaN: true }).map((v) => v + 0), weight: 2 },
);

const arbTraffic: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.constantFrom(...TRAFFIC_EDGES), weight: 3 },
  { arbitrary: fc.integer({ min: 0, max: 2_000_000 }), weight: 1 },
  { arbitrary: fc.double({ min: 0, max: 12, noNaN: true }).map((x) => 10 ** x), weight: 2 },
);

/** A walk of small moves from a start value, clamped to the field's range. */
function arbWalk(
  start: fc.Arbitrary<number>,
  move: fc.Arbitrary<number>,
  apply: (value: number, move: number) => number,
): fc.Arbitrary<number[]> {
  return fc.tuple(start, fc.array(move, { minLength: 1, maxLength: 30 })).map(([first, moves]) => {
    const values = [first];
    let value = first;
    for (const m of moves) {
      value = apply(value, m);
      values.push(value);
    }
    return values;
  });
}

const arbPercentValues: fc.Arbitrary<number[]> = fc.oneof(
  fc.array(arbPercent, { minLength: 1, maxLength: 30 }),
  arbWalk(arbPercent, fc.double({ min: -15, max: 15, noNaN: true }), (value, m) =>
    Math.min(100, Math.max(0, value + m)),
  ),
);

const arbTrafficValues: fc.Arbitrary<number[]> = fc.oneof(
  fc.array(arbTraffic, { minLength: 1, maxLength: 30 }),
  arbWalk(arbTraffic, fc.double({ min: -0.3, max: 0.3, noNaN: true }), (value, m) =>
    value < 1 ? (m > 0 ? 1_000 : 0) : Math.min(1e12, value * 10 ** m),
  ),
);

/** One Activity_Value field and a sequence of 1 to 31 measured values for it. */
export const arbValueSequence: fc.Arbitrary<ValueSequence> = fc.oneof(
  fc.record({ field: fc.constantFrom(...PERCENT_FIELDS), values: arbPercentValues }),
  fc.record({ field: fc.constantFrom(...TRAFFIC_FIELDS), values: arbTrafficValues }),
);

// ---------------------------------------------------------------------------------------------
// Reads offered to the ActivityQueue
// ---------------------------------------------------------------------------------------------

/** One read offered to the `ActivityQueue` at a whole second, with its changed items. */
export interface OfferedRead {
  /** Seconds from the start of the run, nondecreasing over the reads. */
  readonly second: number;
  readonly changes: ReadonlyMap<ItemKey, ActivityValues>;
}

/** M items and the reads offered for them. */
export interface ActivityReadsCase {
  /** The M distinct keys of the items with Activity_Values. */
  readonly keys: readonly ItemKey[];
  readonly reads: readonly OfferedRead[];
  /** The Activity_Interval in seconds where the reads come every T seconds, else undefined. */
  readonly periodSeconds: number | undefined;
}

/** The stepped percentages and traffic values that a read carries. */
const PERCENT_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;
const TRAFFIC_STEPS = [0, ...POWERS] as const;

/** A 32-bit hash generator (mulberry32), for the values of thousands of items from one seed. */
function generatorOf(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

interface ReadDraw {
  readonly gap: number;
  /** The share of the items that the read changes, 0 to 1; 1 for every item. */
  readonly coverage: number;
  /** How many values of each field the read draws from: few values repeat the last sent value. */
  readonly spread: number;
  readonly seed: number;
}

const arbReadDraw = (gap: fc.Arbitrary<number>): fc.Arbitrary<ReadDraw> =>
  fc.record({
    gap,
    coverage: fc.oneof(
      fc.constantFrom(0, 1),
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 0, max: 0.05, noNaN: true }),
    ),
    spread: fc.integer({ min: 1, max: 11 }),
    seed: fc.integer(),
  });

function changesOf(
  keys: readonly ItemKey[],
  fieldsOf: readonly (readonly ActivityValueField[])[],
  draw: ReadDraw,
): Map<ItemKey, ActivityValues> {
  const next = generatorOf(draw.seed);
  const changes = new Map<ItemKey, ActivityValues>();
  for (const [index, key] of keys.entries()) {
    if (draw.coverage < 1 && next() >= draw.coverage) continue;
    const values: ActivityValues = {};
    for (const field of fieldsOf[index] ?? []) {
      // At times a read leaves a field out, which keeps the field's earlier value.
      if (next() < 0.1) continue;
      const steps: readonly number[] = PERCENT_FIELDS.includes(field)
        ? PERCENT_STEPS
        : TRAFFIC_STEPS;
      values[field] = steps[Math.floor(next() * Math.min(draw.spread, steps.length))] as number;
    }
    changes.set(key, values);
  }
  return changes;
}

const arbItemCount: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 20 }), weight: 3 },
  { arbitrary: fc.constantFrom(999, 1_000, 1_001, 2_000, 2_001), weight: 2 },
  { arbitrary: fc.integer({ min: 1, max: 3_500 }), weight: 3 },
);

/**
 * M items with Activity_Values and the reads offered for them, periodic every T seconds with
 * M ≤ 1,000 × T at times, else at generated seconds (file header).
 */
export const arbActivityReads: fc.Arbitrary<ActivityReadsCase> = fc
  .record({
    count: arbItemCount,
    fieldsSeed: fc.integer(),
    periodic: fc.boolean(),
    slack: fc.integer({ min: 0, max: 2 }),
  })
  .chain(({ count, fieldsSeed, periodic, slack }) => {
    const keys = Array.from({ length: count }, (_, index) => `item:${index}` as ItemKey);
    const pick = generatorOf(fieldsSeed);
    const fieldsOf = keys.map((): readonly ActivityValueField[] => {
      const fields = ACTIVITY_VALUE_FIELDS.filter(() => pick() < 0.5);
      return fields.length > 0 ? fields : [ACTIVITY_VALUE_FIELDS[0]];
    });
    const period = Math.ceil(count / 1_000) + slack;
    const gap = periodic
      ? fc.constant(period)
      : fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 0, max: 8 }));
    return fc
      .array(arbReadDraw(gap), { minLength: 1, maxLength: 6 })
      .map((draws): ActivityReadsCase => {
        let second = 0;
        const reads = draws.map((draw, index): OfferedRead => {
          if (index > 0) second += draw.gap;
          return { second, changes: changesOf(keys, fieldsOf, draw) };
        });
        return { keys, reads, periodSeconds: periodic ? period : undefined };
      });
  });
