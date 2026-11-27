// Feature: hall-model, Property 1: Simulated inventory determinism.
// For all Simulated_Adapter settings within their ranges, random seeds, enabled
// Extension_Declarations, and request sequences, generating twice with the same seed, settings,
// declarations, and request sequence produces identical Inventory (including Extension entities,
// Components, Links, and memberships) and an identical sequence of faults, recoveries, migrations,
// read failures, and rate-limit responses.
//
// **Validates: Requirements 1.6**
//
// Each case (`arbSimSettings` with `arbSimRegistry`) is run twice at two levels:
// - Through the `SimulatedAdapter`, with a fake clock set to each request's time before the request
//   and a Change_Event subscription opened at construction where the Capability_Set includes
//   Change_Events. The trace holds the seed and Capability_Set of the adapter, the answer to every
//   request (full reports with every entity, Component, Link, fallback-kind resource, and the
//   memberships and pair associations that the items carry; reads on request; authentication
//   answers; read failures and rate-limit responses), and every Change_Event received.
// - Through the pure pipeline (`generateWorld`, `createSchedule`, `advance`, `answerRead`,
//   `answerAuthentication`) at the same request times. This trace holds the world after each
//   request, so the Inventory is compared even where every read fails, and the typed migrations,
//   faults, and recoveries that the Change_Events do not name.
// Both runs of each level must give equal traces (`toStrictEqual`).
//
// Seeds. Where the settings configure a seed, the adapter must use it and never call `chooseSeed`;
// where they do not, it calls `chooseSeed` once, at construction, and uses that seed (the case's
// `seed` is the one that the Inventory_Service would choose). The coverage test checks that another
// seed changes the trace in some sampled cases, so the property does not hold only because the
// seed is ignored.
//
// Reads on request. A `readOne` request's `target` picks, modulo the item count plus one, one item
// of the generated world or a key that the world does not report.
//
// Runtime. The arbitrary's default bounds keep worlds small (at most 36 Hosts, 72 VMs, and the
// fixture Extension's counts up to 20), but its rates take the top of their ranges at times: 1,000
// migrations and faults per minute over the 20-minute request horizon give up to about 40,000
// schedule changes per run, and each case makes two runs per test. The arbitrary is used unchanged,
// so the property covers the whole ranges, and the tests get a 60-second timeout instead of
// Vitest's default of 5 seconds (see `TEST_TIMEOUT_MS`).
import type {
  AdapterResult,
  AuthResult,
  CapabilitySet,
  ChangeEvent,
  ConnectionId,
  ItemKey,
  ProviderId,
  RawInventory,
  ReadResult,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import {
  arbSimRegistry,
  arbSimSettings,
  type SimRequest,
  type SimSettingsCase,
} from "../../../test/support/arb/sim-settings.js";
import { entityKey } from "../../core/keys.js";
import { simulatedCapabilitySet } from "./capabilities.js";
import { generateWorld, type SimWorld } from "./generate.js";
import {
  advance,
  answerAuthentication,
  answerRead,
  createSchedule,
  itemKey,
  type ReadAnswer,
  type ScheduleChange,
  type SimCollection,
} from "./schedule.js";
import { SimulatedAdapter } from "./simulated-adapter.js";

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

const COLLECTIONS: readonly SimCollection[] = [
  "hosts",
  "vms",
  "entities",
  "components",
  "links",
  "fallbackResources",
];

/** A provider identifier that the Simulated_Adapter never generates. */
const MISSING_PROVIDER_ID = "sim:missing:no-such-item" as ProviderId;

/** The case's Cloud_Connection identifier, which `arbSimSettings` always sets. */
function connectionIdOf(c: SimSettingsCase): ConnectionId {
  const { id } = c.connectionConfig;
  if (id === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  return id;
}

function connectionOf(c: SimSettingsCase) {
  return {
    id: connectionIdOf(c),
    simSettings: c.settings,
    capabilityRemovals: [...c.capabilityRemovals],
    excludedResourceTypes: [] as string[],
  };
}

function capabilitySetOf(c: SimSettingsCase): CapabilitySet {
  return simulatedCapabilitySet(c.registry, connectionOf(c));
}

function worldOf(c: SimSettingsCase, seed: number): SimWorld {
  return generateWorld(c.settings, c.registry.declarations, seed, {
    capabilitySet: capabilitySetOf(c),
    excludedResourceTypes: [],
    startTime: c.loadedAt,
  });
}

/** The keys that `readOne` targets pick from: every item of the world, then a missing key. */
function readTargets(connectionId: ConnectionId, world: SimWorld): ItemKey[] {
  const keys: ItemKey[] = [];
  for (const collection of COLLECTIONS) {
    const list: readonly { providerId: ProviderId }[] = world[collection];
    for (const item of list) {
      keys.push(itemKey(connectionId, collection, item.providerId));
    }
  }
  keys.push(entityKey(connectionId, MISSING_PROVIDER_ID));
  return keys;
}

function targetKey(keys: readonly ItemKey[], request: { target: number }): ItemKey {
  const key = keys[request.target % keys.length];
  if (key === undefined) {
    throw new Error("No key for the target");
  }
  return key;
}

// ---------------------------------------------------------------------------------------------
// The run through the SimulatedAdapter
// ---------------------------------------------------------------------------------------------

class FakeClock {
  time: number;
  constructor(time: number) {
    this.time = time;
  }
  now(): number {
    return this.time;
  }
}

type AdapterAnswer =
  | { readonly kind: "authenticate"; readonly at: number; readonly result: AuthResult }
  | {
      readonly kind: "retrieveInventory";
      readonly at: number;
      readonly result: AdapterResult<RawInventory>;
    }
  | {
      readonly kind: "readOne";
      readonly at: number;
      readonly key: ItemKey;
      readonly result: AdapterResult<ReadResult>;
    };

interface AdapterTrace {
  readonly seed: number;
  readonly capabilitySet: CapabilitySet;
  readonly subscribed: boolean;
  readonly answers: readonly AdapterAnswer[];
  readonly events: readonly ChangeEvent[];
}

interface AdapterRun {
  readonly trace: AdapterTrace;
  /** How often the adapter called `chooseSeed`. */
  readonly seedChoices: number;
}

async function runAdapter(c: SimSettingsCase, keys: readonly ItemKey[]): Promise<AdapterRun> {
  const clock = new FakeClock(c.loadedAt);
  let seedChoices = 0;
  const adapter = new SimulatedAdapter({
    connection: connectionOf(c),
    registry: c.registry,
    clock,
    loadedAt: c.loadedAt,
    chooseSeed: () => {
      seedChoices += 1;
      return c.seed;
    },
    onSinkError: (error) => {
      throw error;
    },
  });
  const events: ChangeEvent[] = [];
  const unsubscribe = adapter.subscribeChangeEvents?.((event) => events.push(event));
  const answers: AdapterAnswer[] = [];
  for (const request of c.requests) {
    clock.time = request.at;
    answers.push(await answerAdapter(adapter, request, keys));
  }
  unsubscribe?.();
  return {
    trace: {
      seed: adapter.seed,
      capabilitySet: [...adapter.capabilitySet],
      subscribed: unsubscribe !== undefined,
      answers,
      events,
    },
    seedChoices,
  };
}

async function answerAdapter(
  adapter: SimulatedAdapter,
  request: SimRequest,
  keys: readonly ItemKey[],
): Promise<AdapterAnswer> {
  switch (request.kind) {
    case "authenticate":
      return { kind: request.kind, at: request.at, result: await adapter.authenticate() };
    case "retrieveInventory":
      return { kind: request.kind, at: request.at, result: await adapter.retrieveInventory() };
    case "readOne": {
      const key = targetKey(keys, request);
      return { kind: request.kind, at: request.at, key, result: await adapter.readOne(key) };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The run through the pure pipeline
// ---------------------------------------------------------------------------------------------

interface PureStep {
  readonly request: SimRequest;
  /** The migrations, faults, and recoveries due by the request time, in order. */
  readonly changes: readonly ScheduleChange[];
  /** The answer to the request: an authentication answer or a read answer. */
  readonly answer: AuthResult | ReadAnswer;
  /** The world after the request, which a successful full read reports. */
  readonly world: SimWorld;
}

interface PureTrace {
  readonly initial: SimWorld;
  readonly steps: readonly PureStep[];
}

function runPure(c: SimSettingsCase, seed: number): PureTrace {
  const initial = worldOf(c, seed);
  let state = createSchedule(initial, c.settings, c.registry.declarations, connectionIdOf(c));
  const steps: PureStep[] = [];
  for (const request of c.requests) {
    const advanced = advance(state, request.at);
    state = advanced.state;
    let answer: AuthResult | ReadAnswer;
    if (request.kind === "authenticate") {
      answer = answerAuthentication(state, request.at);
    } else {
      const decision = answerRead(state, request.at);
      state = decision.state;
      answer = decision.answer;
    }
    steps.push({ request, changes: advanced.changes, answer, world: state.world });
  }
  return { initial, steps };
}

/** The trace with the `seed` field of each world left out. */
function withoutSeeds(trace: PureTrace): unknown {
  const strip = ({ seed: _seed, ...world }: SimWorld) => world;
  return {
    initial: strip(trace.initial),
    steps: trace.steps.map((step) => ({ ...step, world: strip(step.world) })),
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * The three tests take about 1.2 seconds together when run alone, the cases with a rate of 1,000
 * per minute over the 20-minute horizon taking the most. While `npm test` runs every test file in
 * parallel they take several times that, which can pass Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

const NUM_RUNS = 100;

const arbCase = arbSimSettings({ registry: arbSimRegistry });

describe("Feature: hall-model, Property 1: Simulated inventory determinism", () => {
  it(
    "gives identical answers, reports, and Change_Events through the SimulatedAdapter for the same seed, settings, Extensions, and requests",
    async () => {
      await fc.assert(
        fc.asyncProperty(arbCase, async (c) => {
          const keys = readTargets(connectionIdOf(c), worldOf(c, c.seed));
          const first = await runAdapter(c, keys);
          const second = await runAdapter(c, keys);
          expect(second.trace).toStrictEqual(first.trace);

          // The configured seed, without a fresh choice; else one choice at construction.
          expect(first.trace.seed).toBe(c.seed);
          const expectedChoices = c.settings.seed === undefined ? 1 : 0;
          expect(first.seedChoices).toBe(expectedChoices);
          expect(second.seedChoices).toBe(expectedChoices);
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "gives identical worlds, migrations, faults, recoveries, and read answers through the pure schedule for the same inputs",
    () => {
      fc.assert(
        fc.property(arbCase, (c) => {
          const first = runPure(c, c.seed);
          const second = runPure(c, c.seed);
          expect(second).toStrictEqual(first);
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "samples configured and chosen seeds, all three registries, every kind of request and answer, every kind of change, and seeds that change the trace",
    () => {
      const cases = fc.sample(arbCase, { numRuns: 200, seed: 10_006 });
      const traced = cases.map((c) => ({ c, trace: runPure(c, c.seed) }));
      const has = (test: (t: (typeof traced)[number]) => boolean): boolean => traced.some(test);
      const steps = (t: (typeof traced)[number]) => t.trace.steps;
      const changes = (t: (typeof traced)[number]) => steps(t).flatMap((step) => step.changes);
      const outcomes = (t: (typeof traced)[number]) =>
        steps(t).map((step) => `${step.request.kind}:${step.answer.outcome}`);

      expect(has(({ c }) => c.settings.seed !== undefined)).toBe(true);
      expect(has(({ c }) => c.settings.seed === undefined)).toBe(true);
      expect(has(({ c }) => c.registry === FIXTURE_REGISTRY)).toBe(true);
      expect(has(({ c }) => c.registry.declarations.length === 0)).toBe(true);
      expect(has(({ c }) => c.registry.declarations.length === 1)).toBe(true);
      expect(
        has((t) => t.trace.initial.entities.length > 0 && t.trace.initial.links.length > 0),
      ).toBe(true);
      expect(has((t) => t.trace.initial.fallbackResources.length > 0)).toBe(true);
      for (const type of ["migration", "fault", "recovery"] as const) {
        expect(has((t) => changes(t).some((change) => change.type === type))).toBe(true);
      }
      for (const outcome of [
        "authenticate:ok",
        "authenticate:authentication-error",
        "retrieveInventory:ok",
        "retrieveInventory:provider-error",
        "retrieveInventory:rate-limited",
        "retrieveInventory:authentication-error",
        "readOne:ok",
      ]) {
        expect(has((t) => outcomes(t).includes(outcome))).toBe(true);
      }

      // Another seed changes the world or the schedule in some cases. The worlds record their seed,
      // so the comparison leaves that field out.
      const differs = traced.filter(({ c, trace }) => {
        const other = runPure(c, (c.seed + 1) % 0x1_0000_0000);
        return JSON.stringify(withoutSeeds(other)) !== JSON.stringify(withoutSeeds(trace));
      });
      expect(differs.length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
