// Feature: vm-operations, Property 16: Simulated delay and failure percentage
import {
  type AdapterResult,
  COMPUTE_KINDS,
  type CompletionReport,
  type ConnectionId,
  type OperationName,
  type OperationTarget,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import { SimulatedCloudCredentials } from "../../auth/cloud-identity/simulated-flow.js";
import { SimulatedAdapter } from "./simulated-adapter.js";
import { SIMULATED_PROVIDER_ERROR, type SimulationTimers } from "./simulated-operations.js";

const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const VM_OPERATIONS = [
  "Power_On",
  "Power_Off",
  "Force_Power_Off",
  "Reboot",
  "Suspend",
  "Resume",
] as OperationName[];

/** Timers on a virtual clock: a callback fires only when the clock reaches its due time. */
class ClockTimers implements SimulationTimers {
  now = 0;
  readonly #pending: { due: number; callback: () => void }[] = [];
  setTimeout(callback: () => void, delay: number): void {
    this.#pending.push({ due: this.now + delay, callback });
  }
  /** Moves the clock to `time`, firing each due timer at its due time and letting it settle. */
  async advanceTo(time: number): Promise<void> {
    for (;;) {
      this.#pending.sort((a, b) => a.due - b.due);
      const next = this.#pending[0];
      if (next === undefined || next.due > time) break;
      this.#pending.shift();
      this.now = next.due;
      next.callback();
      await settle();
    }
    this.now = Math.max(this.now, time);
    await settle();
  }
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function ok<T>(result: AdapterResult<T>): T {
  if (result.outcome !== "ok") throw new Error(`Expected ok, got ${result.outcome}`);
  return result.value;
}

interface Scenario {
  readonly seed: number;
  readonly delay: number;
  readonly percentage: number;
  /** Each Operation with the clock time that passes before its submission. */
  readonly steps: readonly { readonly operation: OperationName; readonly gap: number }[];
}

interface Observed {
  readonly submittedAt: number;
  settledAt: number | undefined;
  report: CompletionReport | undefined;
}

async function run(scenario: Scenario): Promise<Observed[]> {
  const timers = new ClockTimers();
  const adapter = new SimulatedAdapter({
    connection: {
      id: "sim-delay" as ConnectionId,
      simSettings: {
        seed: scenario.seed,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
        extensionCounts: {},
        operationDelay: scenario.delay,
        operationFailurePercentage: scenario.percentage,
      },
      capabilityRemovals: [],
      excludedResourceTypes: [],
    },
    registry: FIXTURE_REGISTRY,
    clock: { now: () => START },
    timers,
  });
  const vm = ok(await adapter.retrieveInventory()).entities.find(
    (entity) => entity.kind === COMPUTE_KINDS.vm,
  );
  if (vm === undefined) throw new Error("No VM generated");
  const target: OperationTarget = { kind: vm.kind, providerId: vm.providerId, fields: vm.fields };
  const credentials = new SimulatedCloudCredentials({
    user: { issuer: "https://idp.example.com", subject: "u1", displayName: "Ana Ruiz" },
    groups: [],
  });

  const observed: Observed[] = [];
  for (const step of scenario.steps) {
    await timers.advanceTo(timers.now + step.gap);
    const result = await adapter.operations?.submit({
      operation: step.operation,
      target,
      credentials,
    });
    if (result?.outcome !== "accepted") throw new Error(`Expected acceptance of ${step.operation}`);
    const entry: Observed = { submittedAt: timers.now, settledAt: undefined, report: undefined };
    observed.push(entry);
    void result.completion.then((report) => {
      entry.settledAt = timers.now;
      entry.report = report;
    });
  }
  await timers.advanceTo(Number.MAX_SAFE_INTEGER);
  return observed;
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  seed: fc.integer({ min: 0, max: 2 ** 31 - 1 }),
  delay: fc.integer({ min: 0, max: 600 }).map((seconds) => seconds * 1_000),
  percentage: fc.oneof(fc.constant(0), fc.constant(100), fc.integer({ min: 0, max: 100 })),
  steps: fc.array(
    fc.record({
      operation: fc.constantFrom(...VM_OPERATIONS),
      gap: fc.integer({ min: 0, max: 1_200_000 }),
    }),
    { minLength: 1, maxLength: 6 },
  ),
});

describe("Simulated_Adapter Operation_Delay and Operation_Failure_Percentage", () => {
  // **Validates: Requirements 1.1**
  it("Property 16: Simulated delay and failure percentage", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        const first = await run(scenario);

        for (const entry of first) {
          // Every completion settles, and no earlier than the Operation_Delay after submission.
          expect(entry.report).toBeDefined();
          expect(entry.settledAt).toBeDefined();
          expect((entry.settledAt ?? 0) - entry.submittedAt).toBeGreaterThanOrEqual(scenario.delay);
          if (entry.report?.outcome === "failed") {
            expect(entry.report).toEqual({
              outcome: "failed",
              category: "Provider_Error",
              message: SIMULATED_PROVIDER_ERROR,
            });
          } else {
            expect(entry.report).toEqual({ outcome: "completed" });
          }
        }

        const outcomes = first.map((entry) => entry.report?.outcome);
        if (scenario.percentage === 0) expect(outcomes.every((o) => o === "completed")).toBe(true);
        if (scenario.percentage === 100) expect(outcomes.every((o) => o === "failed")).toBe(true);

        // The same seed and settings give the same outcomes.
        const second = await run(scenario);
        expect(second.map((entry) => entry.report)).toEqual(first.map((entry) => entry.report));
      }),
      { numRuns: 100 },
    );
  });
});
