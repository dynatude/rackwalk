// Requirement-level unit tests of the read gate and of Provider_Support coverage (tasks.md,
// task 13.8; Req 6.2, 9.28). Every adapter is created through the adapter factory, as the
// Inventory_Service creates it, on a fake clock and fake timers. A scripted Production_Adapter is
// registered for `aws` through `productionAdapterConstructor`, the registration path that
// administration's Production_Adapters use. The unit tests of `read-gate.test.ts`,
// `factory.test.ts`, and `provider-support.test.ts` cover the parts of each module on its own.
import {
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  type CloudAdapter,
  type CloudConnection,
  type CloudSignInDescriptor,
  COMPUTE_FEATURES,
  type ConnectionId,
  type ExtensionModule,
  type FeatureId,
  type ItemKey,
  type KindName,
  type ProductionAdapterType,
  type ProviderSupport,
  type RawInventory,
  type ReadResult,
  type SimSettings,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_AWS_COVERED_FEATURES,
  FIXTURE_AWS_UNCOVERED_FEATURES,
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import {
  type AdapterConstructors,
  type CreatedAdapter,
  createCloudAdapter,
  createCloudAdapters,
  DEFAULT_ADAPTER_CONSTRUCTORS,
} from "./factory.js";
import { productionAdapterConstructor } from "./provider-support.js";
import { DEFAULT_RATE_LIMIT_PAUSE_MS } from "./read-gate.js";
import { SIMULATED_RETRY_PERIOD_MS } from "./simulated/schedule.js";

const START = 5_000_000;

// ---------------------------------------------------------------------------------------------
// Registries, Cloud_Connections, and the scripted Production_Adapter
// ---------------------------------------------------------------------------------------------

/** The Extension_Registry of the Compute_Extension and, where given, a fixture module. */
function registryOf(fixture?: ExtensionModule): ExtensionRegistry {
  const result = buildExtensionRegistry(
    fixture !== undefined ? { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } } : {},
    fixture !== undefined ? [computeExtension, fixture] : [computeExtension],
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

function productionConnection(id: string, adapterType: ProductionAdapterType): CloudConnection {
  return {
    id: id as ConnectionId,
    name: `Connection ${id}`,
    adapterType,
    credentials: {},
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

const SIM_SETTINGS: SimSettings = {
  seed: 11,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 2,
  extensionCounts: {},
};

function simulatedConnection(id: string, settings: Partial<SimSettings> = {}): CloudConnection {
  return {
    id: id as ConnectionId,
    name: `Connection ${id}`,
    adapterType: "simulated",
    credentials: {},
    simSettings: { ...SIM_SETTINGS, ...settings },
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

const INVENTORY: RawInventory = {
  order: { basis: "sequence", value: 1 },
  regions: [],
  availabilityZones: [],
  entities: [],
  components: [],
  links: [],
  fallbackResources: [],
  incompleteReads: [],
};

const OK: AdapterResult<RawInventory> = { outcome: "ok", value: INVENTORY };

function rateLimited(retryPeriod?: number): AdapterResult<never> {
  return {
    outcome: "rate-limited",
    problem: "Too many requests",
    ...(retryPeriod !== undefined ? { retryPeriod } : {}),
  };
}

/**
 * A Production_Adapter that answers each request with the next scripted answer, else success, and
 * records every request that reaches the provider, in order. `powerOff` stands for an Operation,
 * which vm-operations adds to the interface.
 */
class ScriptedProvider implements CloudAdapter {
  readonly cloudSignIn: CloudSignInDescriptor = { method: "provider", displayName: "Scripted" };
  readonly inventoryAnswers: AdapterResult<RawInventory>[] = [];
  readonly readOneAnswers: AdapterResult<ReadResult>[] = [];
  readonly authAnswers: AuthResult[] = [];
  /** The requests that reached the provider, in the order they reached it. */
  readonly requests: string[] = [];

  readonly capabilitySet: CapabilitySet;

  constructor(capabilitySet: CapabilitySet) {
    this.capabilitySet = capabilitySet;
  }

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    this.requests.push("retrieveInventory");
    return Promise.resolve(this.inventoryAnswers.shift() ?? OK);
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    this.requests.push(`readOne ${key}`);
    return Promise.resolve(
      this.readOneAnswers.shift() ?? {
        outcome: "ok",
        value: { result: "not-found", key, order: { basis: "sequence", value: 1 } },
      },
    );
  }

  authenticate(): Promise<AuthResult> {
    this.requests.push("authenticate");
    return Promise.resolve(this.authAnswers.shift() ?? { outcome: "ok" });
  }

  powerOff(target: string): Promise<string> {
    this.requests.push(`powerOff ${target}`);
    return Promise.resolve("accepted");
  }
}

/** The adapter constructors with a scripted Production_Adapter registered for `adapterType`. */
function scriptedConstructors(
  adapterType: ProductionAdapterType,
  providers: Map<ConnectionId, ScriptedProvider>,
  changeEvents = false,
): AdapterConstructors {
  return {
    ...DEFAULT_ADAPTER_CONSTRUCTORS,
    [adapterType]: productionAdapterConstructor({
      adapterType,
      changeEvents,
      create: (connection, context) => {
        const provider = new ScriptedProvider(context.capabilitySet);
        providers.set(connection.id, provider);
        return changeEvents
          ? Object.assign(provider, { subscribeChangeEvents: () => () => {} })
          : provider;
      },
    }),
  };
}

/** Scripted `aws` adapters for the Cloud_Connections, behind their read gates. */
function awsSetup(...ids: string[]) {
  const providers = new Map<ConnectionId, ScriptedProvider>();
  const { runtime, time } = fakeAdapterRuntime(START);
  const result = createCloudAdapters(
    ids.map((id) => productionConnection(id, "aws")),
    { registry: registryOf(), runtime, constructors: scriptedConstructors("aws", providers) },
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  const of = (id: string): { created: CreatedAdapter; provider: ScriptedProvider } => {
    const created = result.adapters.find(({ connectionId }) => connectionId === id);
    const provider = providers.get(id as ConnectionId);
    if (created === undefined || provider === undefined) {
      throw new Error(`no adapter for ${id}`);
    }
    return { created, provider };
  };
  return { time, of };
}

/** Lets every settled promise run its continuations. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Tracks whether a promise has settled, and with what. */
function track<T>(promise: Promise<T>): { settled: () => boolean; value: () => T | undefined } {
  let done = false;
  let result: T | undefined;
  void promise.then((value) => {
    done = true;
    result = value;
  });
  return { settled: () => done, value: () => result };
}

const KEY_A = "aws-1:item-a" as ItemKey;
const KEY_B = "aws-1:item-b" as ItemKey;

// ---------------------------------------------------------------------------------------------
// Requirement 6.2
// ---------------------------------------------------------------------------------------------

describe("Requirement 6.2: a rate-limit response pauses the read requests to that provider", () => {
  it("6.2: pauses the later reads of the Cloud_Connection for exactly the retry period that the provider indicates", async () => {
    const { time, of } = awsSetup("aws-1");
    const { created, provider } = of("aws-1");
    provider.inventoryAnswers.push(rateLimited(7_000));

    // The rate-limited read itself comes back unchanged.
    expect(await created.adapter.retrieveInventory()).toEqual(rateLimited(7_000));
    expect(created.readGate.pausedUntil()).toBe(START + 7_000);

    const inventory = track(created.adapter.retrieveInventory());
    const one = track(created.adapter.readOne(KEY_A));
    time.advance(6_999);
    await flush();
    expect(provider.requests).toEqual(["retrieveInventory"]);
    expect(inventory.settled()).toBe(false);
    expect(one.settled()).toBe(false);
    expect(created.readGate.heldReads()).toBe(2);

    time.advance(1);
    await flush();
    expect(provider.requests).toEqual([
      "retrieveInventory",
      "retrieveInventory",
      `readOne ${KEY_A}`,
    ]);
    // Held, not refused: each caller receives the provider's answer.
    expect(inventory.value()).toEqual(OK);
    expect(one.value()?.outcome).toBe("ok");
    expect(created.readGate.pausedUntil()).toBeUndefined();
  });

  it("6.2: pauses the reads for 10 seconds where the provider indicates no retry period", async () => {
    const { time, of } = awsSetup("aws-1");
    const { created, provider } = of("aws-1");
    provider.readOneAnswers.push(rateLimited());

    expect(await created.adapter.readOne(KEY_A)).toEqual(rateLimited());
    expect(DEFAULT_RATE_LIMIT_PAUSE_MS).toBe(10_000);
    expect(created.readGate.pausedUntil()).toBe(START + 10_000);

    const held = track(created.adapter.retrieveInventory());
    time.advance(9_999);
    await flush();
    expect(held.settled()).toBe(false);
    expect(provider.requests).toEqual([`readOne ${KEY_A}`]);

    time.advance(1);
    await flush();
    expect(held.value()).toEqual(OK);
    expect(provider.requests).toEqual([`readOne ${KEY_A}`, "retrieveInventory"]);
  });

  it("6.2: lets the held reads resume in the order they were made, and later reads go through at once", async () => {
    const { time, of } = awsSetup("aws-1");
    const { created, provider } = of("aws-1");
    provider.inventoryAnswers.push(rateLimited(2_000));
    await created.adapter.retrieveInventory();

    const held = [
      track(created.adapter.readOne(KEY_A)),
      track(created.adapter.retrieveInventory()),
      track(created.adapter.readOne(KEY_B)),
    ];
    await flush();
    expect(created.readGate.heldReads()).toBe(3);

    time.advance(2_000);
    await flush();
    expect(held.every((read) => read.settled())).toBe(true);
    expect(provider.requests).toEqual([
      "retrieveInventory",
      `readOne ${KEY_A}`,
      "retrieveInventory",
      `readOne ${KEY_B}`,
    ]);
    expect(created.readGate.heldReads()).toBe(0);

    // With the pause over, a read reaches the provider without the clock moving.
    expect(await created.adapter.retrieveInventory()).toEqual(OK);
    expect(provider.requests).toHaveLength(5);
  });

  it("6.2: does not hold the reads of another Cloud_Connection", async () => {
    const { time, of } = awsSetup("aws-1", "aws-2");
    const first = of("aws-1");
    const second = of("aws-2");
    first.provider.inventoryAnswers.push(rateLimited(30_000));
    await first.created.adapter.retrieveInventory();

    const heldFirst = track(first.created.adapter.retrieveInventory());
    expect(await second.created.adapter.retrieveInventory()).toEqual(OK);
    expect(await second.created.adapter.readOne(KEY_A)).toMatchObject({ outcome: "ok" });
    expect(second.provider.requests).toEqual(["retrieveInventory", `readOne ${KEY_A}`]);
    expect(second.created.readGate.pausedUntil()).toBeUndefined();
    expect(heldFirst.settled()).toBe(false);

    time.advance(30_000);
    await flush();
    expect(heldFirst.value()).toEqual(OK);
  });

  it("6.2: never holds Operations or the other requests that are no reads", async () => {
    const { of } = awsSetup("aws-1");
    const { created, provider } = of("aws-1");
    provider.inventoryAnswers.push(rateLimited(60_000));
    await created.adapter.retrieveInventory();
    const held = track(created.adapter.retrieveInventory());

    // The gated adapter keeps the Operation of the scripted Production_Adapter.
    const gated = created.adapter as ScriptedProvider;
    expect(await gated.powerOff("vm-1")).toBe("accepted");
    expect(await gated.authenticate()).toEqual({ outcome: "ok" });
    expect(gated.capabilitySet).toBe(provider.capabilitySet);
    expect(provider.requests).toEqual(["retrieveInventory", "powerOff vm-1", "authenticate"]);
    expect(created.readGate.heldReads()).toBe(1);
    expect(held.settled()).toBe(false);
  });

  it("6.2: pauses the reads of a Simulated_Adapter after its simulated rate-limit response", async () => {
    const { runtime, time } = fakeAdapterRuntime(START);
    const result = createCloudAdapter(simulatedConnection("sim-1", { rateLimitRate: 1 }), {
      registry: registryOf(),
      runtime,
    });
    if (!result.ok) {
      throw new Error(result.fault.message);
    }
    const { adapter, readGate } = result.created;
    expect(await adapter.retrieveInventory()).toMatchObject({
      outcome: "rate-limited",
      retryPeriod: SIMULATED_RETRY_PERIOD_MS,
    });
    expect(readGate.pausedUntil()).toBe(START + SIMULATED_RETRY_PERIOD_MS);

    const held = track(adapter.retrieveInventory());
    time.advance(SIMULATED_RETRY_PERIOD_MS - 1);
    await flush();
    expect(held.settled()).toBe(false);
    time.advance(1);
    await flush();
    expect(held.value()?.outcome).toBe("ok");
  });
});

// ---------------------------------------------------------------------------------------------
// Requirement 9.28
// ---------------------------------------------------------------------------------------------

const ALL_FIXTURE_FEATURES: readonly FeatureId[] = Object.values(FIXTURE_FEATURES);

/** The features that the Compute_Extension's aws and azure Provider_Supports cover: VMs and the VM Operations. */
const COMPUTE_COVERED: readonly FeatureId[] = [
  COMPUTE_FEATURES.virtualMachines,
  COMPUTE_FEATURES.powerOn,
  COMPUTE_FEATURES.powerOff,
  COMPUTE_FEATURES.forcePowerOff,
  COMPUTE_FEATURES.reboot,
  COMPUTE_FEATURES.suspend,
  COMPUTE_FEATURES.resume,
];

function fixtureAwsSupport(): ProviderSupport {
  const support = fixtureExtension.providerSupports.aws;
  if (support === undefined) {
    throw new Error("expected the fixture's aws Provider_Support");
  }
  return support;
}

/** The fixture module with other Provider_Supports. */
function fixtureWith(providerSupports: ExtensionModule["providerSupports"]): ExtensionModule {
  return { ...fixtureExtension, providerSupports };
}

/** The fixture's aws Provider_Support without the reading of one kind. */
function withoutKind(kind: KindName): ProviderSupport {
  const support = fixtureAwsSupport();
  return {
    ...support,
    readers: support.readers.map((reader) => ({
      ...reader,
      kinds: reader.kinds.filter((name) => name !== kind),
    })),
  };
}

/** The fixture's aws Provider_Support with readers for every fixture kind. */
function coveringAll(): ProviderSupport {
  const support = fixtureAwsSupport();
  return {
    ...support,
    readers: [
      ...support.readers,
      {
        kinds: [FIXTURE_KINDS.segmentMembership, FIXTURE_KINDS.interface, FIXTURE_KINDS.dependency],
        read: () => Promise.resolve({}),
      },
    ],
  };
}

/** The Capability_Set of a Cloud_Connection of `adapterType`, created through the factory. */
function capabilitySetOf(
  registry: ExtensionRegistry,
  adapterType: ProductionAdapterType | "simulated",
  options: { changeEvents?: boolean } = {},
): CapabilitySet {
  const { runtime } = fakeAdapterRuntime(START);
  const connection =
    adapterType === "simulated"
      ? simulatedConnection("sim-1")
      : productionConnection(`${adapterType}-1`, adapterType);
  const constructors =
    adapterType === "simulated"
      ? DEFAULT_ADAPTER_CONSTRUCTORS
      : scriptedConstructors(adapterType, new Map(), options.changeEvents ?? false);
  const result = createCloudAdapter(connection, { registry, runtime, constructors });
  if (!result.ok) {
    throw new Error(result.fault.message);
  }
  return result.created.adapter.capabilitySet;
}

describe("Requirement 9.28: a feature of an Extension enters the Capability_Set of a Production_Adapter only where the Extension's Provider_Support covers it", () => {
  it("9.28: includes each fixture feature in the aws Capability_Set exactly when the fake Provider_Support covers it", () => {
    expect([...FIXTURE_AWS_COVERED_FEATURES, ...FIXTURE_AWS_UNCOVERED_FEATURES].sort()).toEqual(
      [...ALL_FIXTURE_FEATURES].sort(),
    );
    const capabilitySet = capabilitySetOf(registryOf(fixtureExtension), "aws");
    for (const feature of ALL_FIXTURE_FEATURES) {
      expect(capabilitySet.includes(feature), feature).toBe(
        FIXTURE_AWS_COVERED_FEATURES.includes(feature),
      );
    }
  });

  it("9.28: includes every feature where the Provider_Support reads every kind and carries out every Operation", () => {
    const capabilitySet = capabilitySetOf(registryOf(fixtureWith({ aws: coveringAll() })), "aws");
    expect([...capabilitySet].sort()).toEqual([...COMPUTE_COVERED, ...ALL_FIXTURE_FEATURES].sort());
  });

  it("9.28: leaves a feature out where the Provider_Support does not read one of its kinds", () => {
    for (const kind of [FIXTURE_KINDS.appliance, FIXTURE_KINDS.port, FIXTURE_KINDS.cable]) {
      const capabilitySet = capabilitySetOf(
        registryOf(fixtureWith({ aws: withoutKind(kind) })),
        "aws",
      );
      expect(capabilitySet, kind).not.toContain(FIXTURE_FEATURES.appliances);
      expect(capabilitySet, kind).toEqual([
        ...COMPUTE_COVERED,
        FIXTURE_FEATURES.resources,
        FIXTURE_FEATURES.isolate,
      ]);
    }
    // Reading Fixture_Segment_Membership as well brings fixture-segments in.
    const segmentsOnly: ProviderSupport = {
      ...fixtureAwsSupport(),
      readers: [
        ...fixtureAwsSupport().readers,
        { kinds: [FIXTURE_KINDS.segmentMembership], read: () => Promise.resolve({}) },
      ],
    };
    expect(capabilitySetOf(registryOf(fixtureWith({ aws: segmentsOnly })), "aws")).toContain(
      FIXTURE_FEATURES.segments,
    );
  });

  it("9.28: leaves a feature out where the Provider_Support does not carry out one of its Operations", () => {
    const capabilitySet = capabilitySetOf(
      registryOf(fixtureWith({ aws: { ...fixtureAwsSupport(), operations: [] } })),
      "aws",
    );
    expect(capabilitySet).not.toContain(FIXTURE_FEATURES.isolate);
    expect(capabilitySet).toEqual([
      ...COMPUTE_COVERED,
      FIXTURE_FEATURES.appliances,
      FIXTURE_FEATURES.resources,
    ]);
  });

  it("9.28: gives a Production_Adapter type without a Provider_Support no Extension feature", () => {
    // The fixture has no Provider_Support for azure; only the Compute_Extension's features enter.
    const registry = registryOf(fixtureExtension);
    expect(capabilitySetOf(registry, "azure")).toEqual(COMPUTE_COVERED);
    expect(capabilitySetOf(registry, "azure", { changeEvents: true })).toEqual([
      CHANGE_EVENTS_FEATURE,
      ...COMPUTE_COVERED,
    ]);
    // Without its aws Provider_Support, the fixture brings no feature to aws either.
    expect(capabilitySetOf(registryOf(fixtureWith({})), "aws")).toEqual(COMPUTE_COVERED);
  });

  it("9.28: leaves the Capability_Set of the Simulated_Adapter unchanged by the Provider_Supports", () => {
    const withAws = capabilitySetOf(registryOf(fixtureExtension), "simulated");
    for (const feature of ALL_FIXTURE_FEATURES) {
      expect(withAws, feature).toContain(feature);
    }
    expect(capabilitySetOf(registryOf(fixtureWith({})), "simulated")).toEqual(withAws);
    expect(capabilitySetOf(registryOf(fixtureWith({ aws: coveringAll() })), "simulated")).toEqual(
      withAws,
    );
  });
});
