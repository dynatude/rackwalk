// Property 36 of the hall-polish design: Activity_Values step, hold, and stay deterministic
// (task 29.7; Req 26.8 to 26.11; decisions item 50). Over the real components:
// - the Simulated_Adapter's activity walks (`createActivityWalk`, `measuredActivityAt` in
//   `src/adapters/simulated/schedule.ts`) and `SimulatedAdapter.readActivity`;
// - the step function every Cloud_Adapter reports through (`stepActivity`,
//   `src/adapters/activity-steps.ts`);
// - the `ActivityQueue` (`src/sync/activity-queue.ts`) driven as the State_Sync drives it, with the
//   offers of each second followed by one `take(1000)`.
//
// The oracles are written out here from Req 26.8 to 26.11, independent of the code under test:
// - A percentage steps down to a multiple of 10, from 0 to 100; traffic steps to 0 below 1,000
//   bits per second, else to the power of ten at or below the value, up to 10^11. The reported
//   step [r, next) changes only when the measured value is at or below r - 2 points (r × 0.8 for
//   traffic) or at or above next + 2 points (next × 1.2 for traffic); the step 0 has no lower
//   boundary and the top step no upper one. As written, a reported 90 percent therefore never
//   rises to 100 (its upper boundary 100 cannot be passed by 2 points).
// - The State_Sync model holds the client's view (the fold of every update sent) and the current
//   values (the fold of every read offered). An item differs while the two disagree.
import {
  ACTIVITY_FEATURE_IDS,
  ACTIVITY_VALUE_FIELDS,
  type ActivityRead,
  type ActivityValueField,
  type ActivityValues,
  type AdapterResult,
  type ConnectionId,
  type ItemKey,
  type KindName,
  type SimSettings,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stepActivity } from "../src/adapters/activity-steps.js";
import { createActivityWalk, measuredActivityAt } from "../src/adapters/simulated/schedule.js";
import { SimulatedAdapter } from "../src/adapters/simulated/simulated-adapter.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { ActivityQueue } from "../src/sync/activity-queue.js";
import {
  type ActivityItemCase,
  arbActivityIntervalSeconds,
  arbActivityItems,
  arbActivityReads,
  arbEpochMs,
  arbSeed,
  arbValueSequence,
} from "./support/arb/activity.js";
import { arbSimSettings } from "./support/arb/sim-settings.js";

// ---------------------------------------------------------------------------------------------
// The oracle of the steps (Req 26.10), written out
// ---------------------------------------------------------------------------------------------

const PERCENT = new Set<ActivityValueField>(["cpuUtilization", "memoryUtilization"]);
/** 1,000 to 10^11 bits per second. */
const POWERS = [1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11];

function oracleStepOf(field: ActivityValueField, value: number): number {
  if (PERCENT.has(field)) return Math.min(100, Math.floor(value / 10) * 10);
  let step = 0;
  for (const power of POWERS) if (value >= power) step = power;
  return step;
}

/** The step above `reported`, or undefined for the top step. */
function oracleNextStep(field: ActivityValueField, reported: number): number | undefined {
  if (PERCENT.has(field)) return reported < 100 ? reported + 10 : undefined;
  if (reported === 0) return 1e3;
  const index = POWERS.indexOf(reported);
  return POWERS[index + 1];
}

/** The value reported after `previous` for a measured value (Req 26.10, as written). */
function oracleReport(
  field: ActivityValueField,
  previous: number | undefined,
  measured: number,
): number {
  const step = oracleStepOf(field, measured);
  if (previous === undefined || step === previous) return step;
  const next = oracleNextStep(field, previous);
  // Exact thresholds: every step is a multiple of 10, so r / 10 × 8 and r / 10 × 12 are integers.
  const fallsBelow = PERCENT.has(field)
    ? previous > 0 && measured <= previous - 2
    : previous > 0 && measured <= (previous / 10) * 8;
  const risesAbove =
    next !== undefined &&
    (PERCENT.has(field) ? measured >= next + 2 : measured >= (next / 10) * 12);
  return fallsBelow || risesAbove ? step : previous;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const FULL_REGISTRY = (() => {
  const result = buildExtensionRegistry({});
  if (!result.ok) throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  return result.registry;
})();

/** The Simulated_Adapter settings that answer reads with failures. */
const NOISY = new Set(["readFailurePercentage", "rateLimitRate", "authenticationFailurePeriod"]);

class FakeClock {
  time: number;
  constructor(time: number) {
    this.time = time;
  }
  now(): number {
    return this.time;
  }
}

function fold(base: ActivityValues | undefined, over: ActivityValues): ActivityValues {
  const result: ActivityValues = { ...base };
  for (const field of ACTIVITY_VALUE_FIELDS) {
    const value = over[field];
    if (value !== undefined) result[field] = value;
  }
  return result;
}

function sameValues(a: ActivityValues | undefined, b: ActivityValues | undefined): boolean {
  return ACTIVITY_VALUE_FIELDS.every((field) => a?.[field] === b?.[field]);
}

const itemIdOf = (item: { category: string; providerId: string }) =>
  `${item.category}\u0000${item.providerId}`;

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 36: Activity values step, hold, and stay deterministic", () => {
  it("measures the same values for the same seed and read time, moving each percentage by at most 20 points per interval", () => {
    // Feature: hall-polish, Property 36: Activity values step, hold, and stay deterministic
    // **Validates: Requirements 26.8, 26.9**
    fc.assert(
      fc.property(
        arbSeed,
        arbActivityIntervalSeconds,
        arbActivityItems,
        arbEpochMs,
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 6 }),
        fc.array(arbEpochMs, { maxLength: 4 }),
        (seed, intervalSeconds, items, at, shares, otherTimes) => {
          const intervalMs = intervalSeconds * 1_000;
          const walk = createActivityWalk(seed, intervalMs);
          const first = measuredActivityAt(walk, items, at);

          // Each item once, in order, with exactly its fields; percentages within 0 to 100.
          expect(first.map(itemIdOf)).toEqual(items.map(itemIdOf));
          for (const [index, raw] of first.entries()) {
            const item = items[index] as ActivityItemCase;
            expect(Object.keys(raw.values)).toEqual([...item.fields]);
            for (const field of item.fields) {
              const value = raw.values[field] as number;
              expect(Number.isFinite(value)).toBe(true);
              expect(value).toBeGreaterThanOrEqual(0);
              if (PERCENT.has(field)) expect(value).toBeLessThanOrEqual(100);
            }
          }

          // The same values for the same read time, whatever was read before, from a new walk too.
          for (const other of otherTimes) measuredActivityAt(walk, items, other);
          expect(measuredActivityAt(walk, items, at)).toEqual(first);
          expect(measuredActivityAt(createActivityWalk(seed, intervalMs), items, at)).toEqual(
            first,
          );

          // At most 20 percentage points within one Activity_Interval of the read time.
          for (const share of shares) {
            const later = measuredActivityAt(walk, items, at + Math.round(share * intervalMs));
            for (const [index, raw] of later.entries()) {
              for (const field of items[index]?.fields ?? []) {
                if (!PERCENT.has(field)) continue;
                const before = first[index]?.values[field] as number;
                const after = raw.values[field] as number;
                expect(Math.abs(after - before)).toBeLessThanOrEqual(20);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("reports each measured value as its step and changes it only past the margin", () => {
    // Feature: hall-polish, Property 36: Activity values step, hold, and stay deterministic
    // **Validates: Requirements 26.10**
    fc.assert(
      fc.property(arbValueSequence, ({ field, values }) => {
        let previous: ActivityValues | undefined;
        let expected: number | undefined;
        for (const measured of values) {
          const reported = stepActivity(
            {
              category: "entity",
              kind: "vm" as KindName,
              providerId: "p",
              values: { [field]: measured },
            },
            previous,
          );
          expected = oracleReport(field, expected, measured);
          expect(reported, `measured ${measured}`).toEqual({ [field]: expected });
          previous = reported;
        }
      }),
      { numRuns: 300 },
    );
  });

  it("reads the same stepped values from twin Simulated_Adapters, as the steps of the walks at the read times", async () => {
    // Feature: hall-polish, Property 36: Activity values step, hold, and stay deterministic
    // **Validates: Requirements 26.8, 26.9, 26.10**
    await fc.assert(
      fc.asyncProperty(
        arbSimSettings({ registry: FULL_REGISTRY }),
        arbActivityIntervalSeconds,
        fc.boolean(),
        fc.array(fc.integer({ min: 0, max: 30 * 60_000 }), { minLength: 1, maxLength: 6 }),
        async (simCase, intervalSeconds, quiet, gaps) => {
          const intervalMs = intervalSeconds * 1_000;
          // A quiet case leaves out the settings that make reads fail, so most reads succeed.
          const settings = {
            ...Object.fromEntries(
              Object.entries(simCase.settings).filter(([key]) => !quiet || !NOISY.has(key)),
            ),
            activityInterval: intervalMs,
          } as SimSettings;
          const twin = () => {
            const clock = new FakeClock(simCase.loadedAt);
            const adapter = new SimulatedAdapter({
              connection: {
                id: "sim-activity" as ConnectionId,
                simSettings: settings,
                capabilityRemovals: [],
                excludedResourceTypes: [],
              },
              registry: FULL_REGISTRY,
              clock,
              loadedAt: simCase.loadedAt,
              chooseSeed: () => simCase.seed,
            });
            return { adapter, clock };
          };
          const a = twin();
          const b = twin();
          const readA = a.adapter.readActivity;
          const readB = b.adapter.readActivity;
          if (readA === undefined || readB === undefined) {
            // Only where no item kind of the world reports an activity feature.
            for (const id of ACTIVITY_FEATURE_IDS)
              expect(a.adapter.capabilitySet).not.toContain(id);
            return;
          }
          const walk = createActivityWalk(a.adapter.seed, intervalMs);
          const reported = new Map<string, ActivityValues>();
          let at = simCase.loadedAt;
          for (const gap of gaps) {
            at += gap;
            a.clock.time = at;
            b.clock.time = at;
            const resultA: AdapterResult<ActivityRead> = await readA();
            const resultB: AdapterResult<ActivityRead> = await readB();
            expect(resultB).toEqual(resultA);
            if (resultA.outcome !== "ok") continue;

            // The oracle: the steps of the walks at the read time, given what was reported before.
            const items = resultA.value.items.map((item) => ({
              category: item.category,
              kind: item.kind,
              providerId: item.providerId,
              fields: ACTIVITY_VALUE_FIELDS.filter((field) => item.values[field] !== undefined),
            }));
            const measured = measuredActivityAt(walk, items, at);
            for (const [index, item] of resultA.value.items.entries()) {
              const id = itemIdOf(item);
              const before = reported.get(id);
              const expected: ActivityValues = {};
              for (const field of items[index]?.fields ?? []) {
                expected[field] = oracleReport(
                  field,
                  before?.[field],
                  measured[index]?.values[field] as number,
                );
              }
              expect(item.values, id).toEqual(expected);
              reported.set(id, expected);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("sends at most 1,000 items per second, each with its latest value, every item within ceil(M / 1,000) seconds", () => {
    // Feature: hall-polish, Property 36: Activity values step, hold, and stay deterministic
    // **Validates: Requirements 26.11**
    fc.assert(
      fc.property(arbActivityReads, ({ keys, reads, periodSeconds }) => {
        const bound = Math.ceil(keys.length / 1_000);
        const queue = new ActivityQueue();
        const current = new Map<ItemKey, ActivityValues>();
        const client = new Map<ItemKey, ActivityValues>();
        /** The second since which each differing item has differed without a break. */
        const pendingSince = new Map<ItemKey, number>();
        const lastRead = (reads.at(-1)?.second ?? 0) as number;
        let next = 0;

        for (let second = 0; second <= lastRead + bound - 1; second += 1) {
          // The offers of this second.
          while (next < reads.length && (reads[next]?.second as number) === second) {
            const read = reads[next] as (typeof reads)[number];
            if (periodSeconds !== undefined && next > 0) {
              // Every change of the read before is sent before this read: M ≤ 1,000 × T.
              expect([...pendingSince.keys()], `before the read at ${second}`).toEqual([]);
            }
            queue.offer(read.changes, (key) => client.get(key));
            for (const [key, values] of read.changes) {
              current.set(key, fold(current.get(key), values));
              if (sameValues(current.get(key), client.get(key))) pendingSince.delete(key);
              else if (!pendingSince.has(key)) pendingSince.set(key, second);
            }
            next += 1;
          }

          // One update per second.
          const update = queue.take(1_000);
          expect(update.size).toBeLessThanOrEqual(1_000);
          for (const [key, values] of update) {
            // The sent value is the item's value in the latest read offered before the update.
            for (const field of ACTIVITY_VALUE_FIELDS) {
              if (values[field] !== undefined) {
                expect(values[field], `${key} ${field} at ${second}`).toBe(
                  current.get(key)?.[field],
                );
              }
            }
            client.set(key, fold(client.get(key), values));
            expect(client.get(key), `${key} at ${second}`).toEqual(current.get(key));
            pendingSince.delete(key);
          }

          // An item pending at a second is sent within ceil(M / 1,000) seconds of it.
          for (const [key, since] of pendingSince) {
            // Still pending after the update at `second`: it must have time left, so the update at
            // `since + bound - 1` is the latest one that may send it.
            expect(second - since, `${key} pending since ${since}, M ${keys.length}`).toBeLessThan(
              bound - 1,
            );
          }
        }

        // ceil(M / 1,000) seconds after the last read, every item's last sent value is its latest.
        expect([...pendingSince.keys()]).toEqual([]);
        for (const key of keys) {
          expect(sameValues(client.get(key), current.get(key)), key).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});
