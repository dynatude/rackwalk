// Unit tests of the activity reads of the Inventory_Service (hall-polish task 29.6; Req 26.5,
// 26.13, 26.14): a scripted adapter under the `aws` adapter type with `readActivity`, a
// SecretResolver over an injected environment, and the fake runtime.
import {
  ACTIVITY_FEATURES,
  type ActivityRead,
  type ActivityValues,
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  type CloudAdapter,
  type CloudConnection,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type ItemKey,
  type KindName,
  type ProviderId,
  type RawInventory,
  type ReadResult,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  type AdapterConstructors,
  type AdapterContext,
  DEFAULT_ADAPTER_CONSTRUCTORS,
} from "../adapters/factory.js";
import { SIMULATED_CLOUD_SIGN_IN } from "../adapters/simulated/simulated-adapter.js";
import { SecretResolver } from "../config/secrets.js";
import { componentKey, entityKey } from "../core/keys.js";
import { buildExtensionRegistry } from "../extensions/registry.js";
import { type ActivitySink, InventoryService } from "./inventory-service.js";

const ID = "prod" as ConnectionId;
const TOKEN = "activity-token";
const INTERVAL = 300_000;
const START = 1_000;

type Answer = AdapterResult<ActivityRead> | "hang";

/** An adapter whose activity reads a test scripts; each read takes the next answer. */
class ActivityAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet = [
    COMPUTE_FEATURES.virtualMachines,
    ACTIVITY_FEATURES.vmActivity,
  ];
  readonly cloudSignIn = SIMULATED_CLOUD_SIGN_IN;
  readonly answers: Answer[] = [];
  readonly tokensSeen: (string | undefined)[] = [];
  readonly context: AdapterContext;
  hang: ((answer: AdapterResult<ActivityRead>) => void) | undefined;

  constructor(context: AdapterContext) {
    this.context = context;
  }

  authenticate(): Promise<AuthResult> {
    return Promise.resolve({ outcome: "ok" });
  }

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    return Promise.resolve({
      outcome: "ok",
      value: {
        order: { basis: "sequence", value: 1 },
        regions: [{ name: "eu-west-1" }],
        availabilityZones: [],
        entities: [],
        components: [],
        links: [],
        fallbackResources: [],
        incompleteReads: [],
      },
    });
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    return Promise.resolve({
      outcome: "ok",
      value: { result: "not-found", key, order: { basis: "sequence", value: 0 } },
    });
  }

  readActivity(): Promise<AdapterResult<ActivityRead>> {
    this.tokensSeen.push(this.context.credentials?.current()?.token?.reveal());
    const next = this.answers.shift() ?? { outcome: "ok", value: { items: [] } };
    if (next === "hang") {
      return new Promise((resolve) => {
        this.hang = resolve;
      });
    }
    return Promise.resolve(next);
  }
}

function vmActivity(providerId: string, values: ActivityValues) {
  return {
    category: "entity" as const,
    kind: COMPUTE_KINDS.vm,
    providerId: providerId as ProviderId,
    values,
  };
}

function connection(activityInterval: number): CloudConnection {
  return {
    id: ID,
    name: "Production",
    adapterType: "aws",
    credentials: { token: { env: "PROD_TOKEN" } },
    capabilityRemovals: [],
    excludedResourceTypes: [],
    activityInterval,
  };
}

interface SinkCall {
  readonly connectionId: ConnectionId;
  readonly values: ReadonlyMap<ItemKey, ActivityValues>;
  readonly at: number;
}

async function harness(activityInterval = INTERVAL) {
  const registry = buildExtensionRegistry({});
  if (!registry.ok) {
    throw new Error("expected the registry to build");
  }
  const { runtime, time } = fakeAdapterRuntime(START);
  let adapter: ActivityAdapter | undefined;
  const constructors: AdapterConstructors = {
    ...DEFAULT_ADAPTER_CONSTRUCTORS,
    aws: (_, context) => {
      adapter = new ActivityAdapter(context);
      return adapter;
    },
  };
  const service = new InventoryService({
    registry: registry.registry,
    runtime,
    secrets: new SecretResolver({ env: { PROD_TOKEN: TOKEN } }),
    constructors,
  });
  const loaded = await service.load([connection(activityInterval)]);
  if (!loaded.ok || adapter === undefined) {
    throw new Error("expected the Cloud_Connection to load");
  }
  const calls: SinkCall[] = [];
  const sink: ActivitySink = {
    read: (connectionId, values, at) => {
      calls.push({ connectionId, values, at });
    },
  };
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  /** Moves the clock to `START + ms` and lets the reads that fired return. */
  const at = async (ms: number) => {
    time.advanceTo(START + ms);
    await flush();
  };
  return { service, adapter, time, calls, sink, flush, at };
}

describe("InventoryService activity reads (hall-polish Req 26.5, 26.13, 26.14)", () => {
  it("reads once per Activity_Interval after authenticating, keys and folds the values", async () => {
    const h = await harness();
    h.adapter.answers.push(
      {
        outcome: "ok",
        value: {
          items: [
            vmActivity("i-1", { cpuUtilization: 40, memoryUtilization: 60 }),
            {
              category: "component",
              kind: "virtual-interface" as KindName,
              providerId: "eni-1" as ProviderId,
              values: { trafficInBitsPerSecond: 1_000 },
            },
          ],
        },
      },
      { outcome: "ok", value: { items: [vmActivity("i-1", { cpuUtilization: 50 })] } },
    );
    h.service.startActivity(h.sink);

    // No read before the Cloud_Connection has authenticated in a refresh step.
    await h.at(INTERVAL);
    expect(h.adapter.tokensSeen).toEqual([]);
    await h.service.tick(ID);

    await h.at(2 * INTERVAL - 1);
    expect(h.calls).toEqual([]);
    await h.at(2 * INTERVAL);
    expect(h.adapter.tokensSeen).toEqual([TOKEN]);
    expect(h.calls).toEqual([
      {
        connectionId: ID,
        values: new Map<ItemKey, ActivityValues>([
          [entityKey(ID, "i-1"), { cpuUtilization: 40, memoryUtilization: 60 }],
          [componentKey(ID, "eni-1"), { trafficInBitsPerSecond: 1_000 }],
        ]),
        at: START + 2 * INTERVAL,
      },
    ]);

    // A field that a read leaves out keeps its last value.
    await h.at(3 * INTERVAL);
    expect(h.calls[1]?.values).toEqual(
      new Map([[entityKey(ID, "i-1"), { cpuUtilization: 50, memoryUtilization: 60 }]]),
    );
    expect(h.service.activityProblems(ID)).toEqual([]);
    await h.service.stopActivity();
    expect(h.time.pendingTimers()).toBe(0);
  });

  it("records a failed read, keeps the values, and leaves the availability unchanged", async () => {
    const h = await harness();
    h.adapter.answers.push(
      { outcome: "ok", value: { items: [vmActivity("i-1", { cpuUtilization: 40 })] } },
      { outcome: "authentication-error", problem: "The token expired." },
      { outcome: "provider-error", problem: "The provider answered 503." },
      { outcome: "ok", value: { items: [vmActivity("i-1", { memoryUtilization: 20 })] } },
    );
    await h.service.tick(ID);
    h.service.startActivity(h.sink);
    await h.at(INTERVAL);
    await h.at(2 * INTERVAL);
    await h.at(3 * INTERVAL);

    expect(h.calls).toHaveLength(1);
    expect(h.service.activityProblems(ID)).toEqual([
      {
        kind: "activity-read-failed",
        connectionId: ID,
        outcome: "provider-error",
        failures: 2,
        at: START + 3 * INTERVAL,
        problem:
          "A read of the Activity_Values failed with a provider error: The provider answered 503. The last Activity_Values are kept.",
      },
    ]);
    // Not marked Unavailable, even after the authentication error, and no recorded error.
    expect(h.service.connection(ID)?.availability).toEqual({
      unavailable: false,
      connectionErrors: [],
    });
    expect(h.service.recordedProblems(ID)).toEqual([]);

    await h.at(4 * INTERVAL);
    expect(h.service.activityProblems(ID)).toEqual([]);
    expect(h.calls[1]?.values).toEqual(
      new Map([[entityKey(ID, "i-1"), { cpuUtilization: 40, memoryUtilization: 20 }]]),
    );
    await h.service.stopActivity();
  });

  it("reads nothing while the Activity_Interval is 0", async () => {
    const h = await harness(0);
    await h.service.tick(ID);
    h.service.startActivity(h.sink);
    await h.at(10 * INTERVAL);
    expect(h.adapter.tokensSeen).toEqual([]);
    expect(h.time.pendingTimers()).toBe(0);
  });

  it("stops with remove, and drops the result of a read in flight at stopActivity", async () => {
    const removed = await harness();
    await removed.service.tick(ID);
    removed.service.startActivity(removed.sink);
    removed.service.remove(ID);
    await removed.at(3 * INTERVAL);
    expect(removed.adapter.tokensSeen).toEqual([]);

    const h = await harness();
    h.adapter.answers.push("hang");
    await h.service.tick(ID);
    h.service.startActivity(h.sink);
    await h.at(INTERVAL);
    expect(h.adapter.tokensSeen).toEqual([TOKEN]);
    const stopped = h.service.stopActivity();
    h.adapter.hang?.({
      outcome: "ok",
      value: { items: [vmActivity("i-1", { cpuUtilization: 10 })] },
    });
    await stopped;
    expect(h.calls).toEqual([]);
    expect(h.time.pendingTimers()).toBe(0);
  });
});
