import {
  ACTIVITY_FEATURE_IDS,
  type AdapterResult,
  CHANGE_EVENTS_FEATURE,
  type ChangeEvent,
  COMPUTE_KINDS,
  type ConnectionId,
  type FeatureId,
  type ItemKey,
  type ProviderId,
  type RawInventory,
  type ReadResult,
  type SimSettings,
} from "@rackwalk/contract";
import { NETWORK_KINDS } from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import { FIXTURE_FEATURES, FIXTURE_KINDS } from "../../../test/support/fixture-extension.js";
import { componentKey, entityKey } from "../../core/keys.js";
import { buildExtensionRegistry } from "../../extensions/registry.js";
import { normalize } from "../../inventory/normalize.js";
import { TRAFFIC_STEPS } from "../activity-steps.js";
import {
  createActivityWalk,
  MAX_ACTIVITY_PERCENT_CHANGE,
  measuredActivityAt,
  SIMULATED_RETRY_PERIOD_MS,
} from "./schedule.js";
import {
  SIMULATED_CLOUD_SIGN_IN,
  SimulatedAdapter,
  type SimulatedAdapterOptions,
  type SimulationTicker,
} from "./simulated-adapter.js";

const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const SECOND = 1_000;
const CONNECTION = "sim-1" as ConnectionId;
const HOSTING = COMPUTE_KINDS.hostingAssociation;

class FakeClock {
  time = START;
  now(): number {
    return this.time;
  }
}

interface Setup {
  readonly settings?: Partial<SimSettings>;
  /** Leaves the seed unset, so the adapter chooses one. */
  readonly noSeed?: boolean;
  readonly removals?: readonly FeatureId[];
  readonly options?: Partial<SimulatedAdapterOptions>;
}

function adapterOf(setup: Setup = {}): { adapter: SimulatedAdapter; clock: FakeClock } {
  const clock = new FakeClock();
  const settings: SimSettings = {
    ...(setup.noSeed === true ? {} : { seed: 20_261_125 }),
    regionCount: 1,
    availabilityZonesPerRegion: 2,
    hostsPerAvailabilityZone: 3,
    vmsPerAvailabilityZone: 4,
    extensionCounts: {},
    ...setup.settings,
  };
  const adapter = new SimulatedAdapter({
    connection: {
      id: CONNECTION,
      simSettings: settings,
      capabilityRemovals: [...(setup.removals ?? [])],
      excludedResourceTypes: [],
    },
    registry: FIXTURE_REGISTRY,
    clock,
    ...setup.options,
  });
  return { adapter, clock };
}

function ok<T>(result: AdapterResult<T>): T {
  if (result.outcome !== "ok") {
    throw new Error(`Expected a successful read, got ${result.outcome}`);
  }
  return result.value;
}

describe("SimulatedAdapter.retrieveInventory (Req 9.9)", () => {
  it("reports the Extension items of the features in the Capability_Set only", async () => {
    const full = ok(await adapterOf().adapter.retrieveInventory());
    const { adapter } = adapterOf({ removals: [FIXTURE_FEATURES.appliances] });
    expect(adapter.capabilitySet).not.toContain(FIXTURE_FEATURES.appliances);
    const reduced = ok(await adapter.retrieveInventory());

    const kindsOf = (raw: RawInventory) =>
      new Set([...raw.entities, ...raw.components, ...raw.links].map((item) => item.kind));
    expect(kindsOf(full)).toContain(FIXTURE_KINDS.appliance);
    expect(kindsOf(full)).toContain(FIXTURE_KINDS.port);
    expect(kindsOf(full)).toContain(FIXTURE_KINDS.cable);
    expect(kindsOf(reduced)).not.toContain(FIXTURE_KINDS.appliance);
    expect(kindsOf(reduced)).not.toContain(FIXTURE_KINDS.port);
    expect(kindsOf(reduced)).not.toContain(FIXTURE_KINDS.cable);
    expect(kindsOf(reduced)).toContain(COMPUTE_KINDS.vm);
    expect(reduced.incompleteReads).toEqual([]);
  });

  it("gives a report that normalization accepts without problems", async () => {
    const { adapter } = adapterOf();
    const raw = ok(await adapter.retrieveInventory());
    expect(raw.incompleteReads).toEqual([]);
    expect(raw.order).toEqual({ basis: "sequence", value: 0 });
    const { inventory, problems } = normalize({
      raw,
      topology: [],
      registry: FIXTURE_REGISTRY,
      capabilitySet: adapter.capabilitySet,
      connectionId: CONNECTION,
      receivedAt: START,
    });
    expect(problems).toEqual([]);
    expect(inventory.entities.length).toBe(raw.entities.length + raw.fallbackResources.length);
    expect(inventory.components).toHaveLength(raw.components.length);
    expect(inventory.links).toHaveLength(raw.links.length);
  });
});

describe("SimulatedAdapter.readOne (Req 8.16, 8.17)", () => {
  it("returns the current state with the relationships after a change", async () => {
    const { adapter, clock } = adapterOf({ settings: { migrationRate: 60 } });
    const before = ok(await adapter.retrieveInventory());
    clock.time = START + 30 * SECOND;
    const after = ok(await adapter.retrieveInventory());
    const moved = after.entities.find((entity) => {
      const earlier = before.entities.find((other) => other.providerId === entity.providerId);
      return (
        entity.kind === COMPUTE_KINDS.vm &&
        earlier?.pairAssociations?.[HOSTING]?.[0] !== entity.pairAssociations?.[HOSTING]?.[0]
      );
    });
    expect(moved).toBeDefined();
    if (moved === undefined) return;

    const key = entityKey(CONNECTION, moved.providerId);
    const read = ok(await adapter.readOne(key));
    expect(read).toEqual({
      result: "found",
      key,
      order: after.order,
      item: { ...moved, category: "entity" },
    });
  });

  it("returns not-found for an item that the provider does not report", async () => {
    const full = ok(await adapterOf().adapter.retrieveInventory());
    // A Fixture_Port is reported only with its feature; without it, nothing reports the port.
    const port = full.components.find((component) => component.kind === FIXTURE_KINDS.port);
    expect(port).toBeDefined();
    if (port === undefined) return;
    const { adapter } = adapterOf({ removals: [FIXTURE_FEATURES.appliances] });

    const keys: ItemKey[] = [
      componentKey(CONNECTION, port.providerId),
      entityKey(CONNECTION, "sim:vm:no-such-vm" as ProviderId),
      entityKey("other" as ConnectionId, full.entities[0]?.providerId ?? ("x" as ProviderId)),
    ];
    for (const key of keys) {
      const read: ReadResult = ok(await adapter.readOne(key));
      expect(read).toEqual({ result: "not-found", key, order: { basis: "sequence", value: 0 } });
    }
  });
});

describe("SimulatedAdapter Change_Events (Req 1.13)", () => {
  it("offers no subscription while Change_Events are not in the Capability_Set", () => {
    const { adapter } = adapterOf({ removals: [CHANGE_EVENTS_FEATURE] });
    expect(adapter.capabilitySet).not.toContain(CHANGE_EVENTS_FEATURE);
    expect(adapter.subscribeChangeEvents).toBeUndefined();
  });

  it("sends one Change_Event per change as the clock advances, until unsubscribed", async () => {
    const { adapter, clock } = adapterOf({ settings: { faultRate: 60 } });
    const received: ChangeEvent[] = [];
    const unsubscribe = adapter.subscribeChangeEvents?.((event) => received.push(event));
    expect(unsubscribe).toBeDefined();

    clock.time = START + 5 * SECOND;
    adapter.tick();
    expect(received.map((event) => event.order)).toEqual(
      [1, 2, 3, 4, 5].map((value) => ({ basis: "sequence", value })),
    );

    // The event's values agree with a read on request at the same time.
    const last = received.at(-1);
    if (last?.change !== "values") throw new Error("Expected a values Change_Event");
    const read = ok(await adapter.readOne(last.key));
    expect(read).toMatchObject({ result: "found", item: last.item });

    unsubscribe?.();
    clock.time = START + 10 * SECOND;
    adapter.tick();
    expect(received).toHaveLength(5);
  });

  it("runs the injected ticker only while a subscription is open", () => {
    let onTick: (() => void) | undefined;
    let stops = 0;
    const ticker: SimulationTicker = {
      start(callback) {
        onTick = callback;
        return () => {
          stops += 1;
          onTick = undefined;
        };
      },
    };
    const { adapter, clock } = adapterOf({ settings: { faultRate: 60 }, options: { ticker } });
    expect(onTick).toBeUndefined();
    const received: ChangeEvent[] = [];
    const first = adapter.subscribeChangeEvents?.((event) => received.push(event));
    const second = adapter.subscribeChangeEvents?.(() => undefined);
    clock.time = START + 2 * SECOND;
    onTick?.();
    expect(received).toHaveLength(2);
    first?.();
    expect(onTick).toBeDefined();
    second?.();
    second?.();
    expect(onTick).toBeUndefined();
    expect(stops).toBe(1);
  });

  it("passes the error of a throwing sink on and still serves the others", () => {
    const errors: unknown[] = [];
    const { adapter, clock } = adapterOf({
      settings: { faultRate: 60 },
      options: { onSinkError: (error) => errors.push(error) },
    });
    const received: ChangeEvent[] = [];
    adapter.subscribeChangeEvents?.(() => {
      throw new Error("sink failed");
    });
    adapter.subscribeChangeEvents?.((event) => received.push(event));
    clock.time = START + SECOND;
    adapter.tick();
    expect(received).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });
});

describe("SimulatedAdapter failures (Req 1.10, 1.11, 1.25)", () => {
  it("answers rate-limited reads with a retry period", async () => {
    const { adapter } = adapterOf({ settings: { rateLimitRate: 1 } });
    expect(await adapter.retrieveInventory()).toEqual({
      outcome: "rate-limited",
      problem: expect.any(String),
      retryPeriod: SIMULATED_RETRY_PERIOD_MS,
    });
    expect((await adapter.readOne(entityKey(CONNECTION, "x" as ProviderId))).outcome).toBe("ok");
  });

  it("answers every read with a provider error at a Read_Failure_Percentage of 100", async () => {
    const { adapter } = adapterOf({ settings: { readFailurePercentage: 100 } });
    expect((await adapter.retrieveInventory()).outcome).toBe("provider-error");
    expect((await adapter.readOne(entityKey(CONNECTION, "x" as ProviderId))).outcome).toBe(
      "provider-error",
    );
  });

  it("fails authentication and reads during the Authentication_Failure_Period only", async () => {
    const { adapter, clock } = adapterOf({
      settings: { authenticationFailurePeriod: { start: 10 * SECOND, length: 5 * SECOND } },
    });
    const key = entityKey(CONNECTION, "x" as ProviderId);
    expect(await adapter.authenticate()).toEqual({ outcome: "ok" });
    expect((await adapter.retrieveInventory()).outcome).toBe("ok");

    clock.time = START + 12 * SECOND;
    expect((await adapter.authenticate()).outcome).toBe("authentication-error");
    expect((await adapter.retrieveInventory()).outcome).toBe("authentication-error");
    expect((await adapter.readOne(key)).outcome).toBe("authentication-error");

    clock.time = START + 15 * SECOND;
    expect(await adapter.authenticate()).toEqual({ outcome: "ok" });
    expect((await adapter.readOne(key)).outcome).toBe("ok");
  });

  it("counts the Authentication_Failure_Period from the given load time", async () => {
    const { adapter } = adapterOf({
      settings: { authenticationFailurePeriod: { start: 0, length: SECOND } },
      options: { loadedAt: START - 2 * SECOND },
    });
    expect(await adapter.authenticate()).toEqual({ outcome: "ok" });
  });
});

describe("SimulatedAdapter identity", () => {
  it("offers the simulated Cloud_Sign_In", () => {
    const { adapter } = adapterOf();
    expect(adapter.cloudSignIn).toEqual({ method: "simulated", displayName: expect.any(String) });
    expect(adapter.cloudSignIn).toBe(SIMULATED_CLOUD_SIGN_IN);
  });

  it("uses the configured seed, else the chosen one", () => {
    expect(adapterOf().adapter.seed).toBe(20_261_125);
    let calls = 0;
    const chooseSeed = () => {
      calls += 1;
      return 42;
    };
    const { adapter } = adapterOf({ noSeed: true, options: { chooseSeed } });
    expect(adapter.seed).toBe(42);
    expect(calls).toBe(1);
  });
});

describe("SimulatedAdapter.readActivity (hall-polish Req 26.5, 26.8 to 26.10)", () => {
  const MINUTE = 60 * SECOND;
  const fullRegistry = (() => {
    const result = buildExtensionRegistry({});
    if (!result.ok) throw new Error(result.faults.map((fault) => fault.message).join("\n"));
    return result.registry;
  })();

  function activityAdapter(settings: Partial<SimSettings> = {}) {
    return adapterOf({ settings, options: { registry: fullRegistry } });
  }

  it("is absent, with both activity features, while the Activity_Interval is 0", () => {
    const { adapter } = activityAdapter({ activityInterval: 0 });
    expect(adapter.readActivity).toBeUndefined();
    for (const id of ACTIVITY_FEATURE_IDS) expect(adapter.capabilitySet).not.toContain(id);
    const { adapter: on } = activityAdapter();
    expect(on.readActivity).toBeDefined();
    for (const id of ACTIVITY_FEATURE_IDS) expect(on.capabilitySet).toContain(id);
  });

  it("reports every Host, VM, Virtual_Interface, and Network_Port with stepped values", async () => {
    const { adapter } = activityAdapter();
    const inventory = ok(await adapter.retrieveInventory());
    const read = adapter.readActivity;
    expect(read).toBeDefined();
    if (read === undefined) return;
    const { items } = ok(await read());

    const keyOf = (item: { kind: string; providerId: ProviderId }) =>
      `${item.kind}:${item.providerId}`;
    const expected = [
      ...inventory.entities.filter(
        (entity) => entity.kind === COMPUTE_KINDS.host || entity.kind === COMPUTE_KINDS.vm,
      ),
      ...inventory.components.filter(
        (component) =>
          component.kind === NETWORK_KINDS.networkPort ||
          component.kind === NETWORK_KINDS.virtualInterface,
      ),
    ].map(keyOf);
    expect(expected.length).toBeGreaterThan(0);
    expect(items.map(keyOf).sort()).toEqual(expected.sort());

    const fieldsOf: Record<string, readonly string[]> = {
      [COMPUTE_KINDS.host]: ["cpuUtilization", "memoryUtilization"],
      [COMPUTE_KINDS.vm]: [
        "cpuUtilization",
        "memoryUtilization",
        "networkInBitsPerSecond",
        "networkOutBitsPerSecond",
      ],
      [NETWORK_KINDS.networkPort]: ["trafficInBitsPerSecond", "trafficOutBitsPerSecond"],
      [NETWORK_KINDS.virtualInterface]: ["trafficInBitsPerSecond", "trafficOutBitsPerSecond"],
    };
    for (const item of items) {
      expect(Object.keys(item.values), item.kind).toEqual(fieldsOf[item.kind]);
      for (const [field, value] of Object.entries(item.values)) {
        if (field.endsWith("Utilization")) {
          expect(value % 10).toBe(0);
        } else {
          expect(TRAFFIC_STEPS).toContain(value);
        }
      }
    }
  });

  it("measures the same values for the same seed and read time, whatever came before", () => {
    const walk = createActivityWalk(20_261_125, MINUTE);
    const items = [
      {
        category: "entity" as const,
        kind: COMPUTE_KINDS.vm,
        providerId: "sim:vm:a:0" as ProviderId,
        fields: ["cpuUtilization", "networkInBitsPerSecond"] as const,
      },
    ];
    const at = START + 17 * MINUTE + 123;
    const first = measuredActivityAt(walk, items, at);
    measuredActivityAt(walk, items, at + 5 * MINUTE);
    expect(measuredActivityAt(createActivityWalk(20_261_125, MINUTE), items, at)).toEqual(first);
    expect(measuredActivityAt(walk, items, at)).toEqual(first);
    expect(measuredActivityAt(createActivityWalk(7, MINUTE), items, at)).not.toEqual(first);
  });

  it("moves each percentage by at most 20 points per Activity_Interval", () => {
    const interval = 10 * SECOND;
    const walk = createActivityWalk(42, interval);
    const items = Array.from({ length: 50 }, (_, index) => ({
      category: "entity" as const,
      kind: COMPUTE_KINDS.host,
      providerId: `sim:host:z:${index}` as ProviderId,
      fields: ["cpuUtilization", "memoryUtilization"] as const,
    }));
    let previous = measuredActivityAt(walk, items, START);
    let moved = 0;
    for (let step = 1; step <= 100; step += 1) {
      const next = measuredActivityAt(walk, items, START + step * interval);
      for (const [index, item] of next.entries()) {
        for (const field of ["cpuUtilization", "memoryUtilization"] as const) {
          const before = previous[index]?.values[field] ?? Number.NaN;
          const after = item.values[field] ?? Number.NaN;
          expect(after).toBeGreaterThanOrEqual(0);
          expect(after).toBeLessThanOrEqual(100);
          expect(Math.abs(after - before)).toBeLessThanOrEqual(MAX_ACTIVITY_PERCENT_CHANGE);
          if (after !== before) moved += 1;
        }
      }
      previous = next;
    }
    expect(moved).toBeGreaterThan(0);
  });

  it("is a read request that takes the schedule's simulated failures", async () => {
    const { adapter, clock } = activityAdapter({ readFailurePercentage: 100 });
    const read = adapter.readActivity;
    if (read === undefined) throw new Error("expected readActivity");
    clock.time = START + MINUTE;
    expect((await read()).outcome).toBe("provider-error");
  });
});
