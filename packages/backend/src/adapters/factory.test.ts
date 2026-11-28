// Unit tests of the adapter factory (tasks.md, task 13.5; Req 6.2) with the Simulated_Adapter and
// the Compute_Extension, on a fake clock, fake timers, and a fake ticker.
import type { CloudAdapter, CloudConnection, ConnectionId, SimSettings } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { SIMULATED_CLOUD_SIGN_IN_FLOW } from "../auth/cloud-identity/simulated-flow.js";
import { startupFaultReport } from "../config/validate-config.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import {
  type AdapterConstructors,
  createCloudAdapter,
  createCloudAdapters,
  DEFAULT_ADAPTER_CONSTRUCTORS,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
  simulatedAdapterConstructor,
} from "./factory.js";
import { simulatedCapabilitySet } from "./simulated/capabilities.js";
import { SIMULATED_CLOUD_SIGN_IN } from "./simulated/simulated-adapter.js";

function computeRegistry(): ExtensionRegistry {
  const result = buildExtensionRegistry({});
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const SETTINGS: SimSettings = {
  seed: 7,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 2,
  extensionCounts: {},
};

function simulated(id: string, name: string): CloudConnection {
  return {
    id: id as ConnectionId,
    name,
    adapterType: "simulated",
    credentials: {},
    simSettings: SETTINGS,
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

function production(id: string, name: string, adapterType: "aws" | "azure"): CloudConnection {
  return {
    id: id as ConnectionId,
    name,
    adapterType,
    credentials: { accessKey: { env: "LAB_ACCESS_KEY" } },
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

describe("createCloudAdapters", () => {
  it("creates a Simulated_Adapter for each simulated Cloud_Connection, behind its own read gate", async () => {
    const registry = computeRegistry();
    const { runtime } = fakeAdapterRuntime(1_000);
    const connections = [simulated("sim-1", "Lab"), simulated("sim-2", "Demo")];
    const result = createCloudAdapters(connections, { registry, runtime });
    if (!result.ok) {
      throw new Error("expected adapters");
    }
    expect(result.adapters.map(({ connectionId }) => connectionId)).toEqual(["sim-1", "sim-2"]);
    const [first, second] = result.adapters;
    expect(first?.adapter.capabilitySet).toEqual(
      simulatedCapabilitySet(registry, simulated("sim-1", "Lab")),
    );
    expect((await first?.adapter.retrieveInventory())?.outcome).toBe("ok");
    expect(first?.readGate).not.toBe(second?.readGate);
    expect(first?.readGate.pausedUntil()).toBeUndefined();
  });

  it("gives the Simulated_Adapter the runtime's ticker for its Change_Events", () => {
    const { runtime, ticker } = fakeAdapterRuntime();
    const result = createCloudAdapter(simulated("sim-1", "Lab"), {
      registry: computeRegistry(),
      runtime,
    });
    if (!result.ok) {
      throw new Error("expected an adapter");
    }
    const unsubscribe = result.created.adapter.subscribeChangeEvents?.(() => {});
    expect(ticker.running()).toBe(1);
    unsubscribe?.();
    expect(ticker.running()).toBe(0);
  });

  it("aborts startup for an unregistered adapter type, naming the Cloud_Connection and the type", () => {
    const { runtime } = fakeAdapterRuntime();
    let constructed = 0;
    const constructors: AdapterConstructors = {
      simulated: (connection, context) => {
        constructed += 1;
        return DEFAULT_ADAPTER_CONSTRUCTORS.simulated?.(connection, context) as CloudAdapter;
      },
    };
    const result = createCloudAdapters(
      [simulated("sim-1", "Lab"), production("prod-1", "Production", "aws")],
      { registry: computeRegistry(), runtime, constructors },
    );
    if (result.ok) {
      throw new Error("expected a startup fault");
    }
    // No adapter is created where any Cloud_Connection has a fault.
    expect(constructed).toBe(0);
    expect(result.faults).toHaveLength(1);
    const [fault] = result.faults;
    expect(fault).toMatchObject({
      type: "unregistered-adapter-type",
      connection: { id: "prod-1", name: "Production" },
      adapterType: "aws",
      registeredTypes: ["simulated"],
    });
    expect(fault?.message).toContain('"Production"');
    expect(fault?.message).toContain('"prod-1"');
    expect(fault?.message).toContain('"aws"');
    expect(fault?.message).not.toContain("LAB_ACCESS_KEY");
    expect(startupFaultReport(result.faults)).toContain(fault?.message);
  });

  it("gives a simulated Cloud_Connection the simulated Cloud_Sign_In flow and its descriptor", () => {
    const { runtime } = fakeAdapterRuntime();
    const result = createCloudAdapters([simulated("sim-1", "Lab"), simulated("sim-2", "Demo")], {
      registry: computeRegistry(),
      runtime,
    });
    if (!result.ok) {
      throw new Error("expected adapters");
    }
    expect(DEFAULT_CLOUD_SIGN_IN_FLOWS.simulated).toBe(SIMULATED_CLOUD_SIGN_IN_FLOW);
    for (const created of result.adapters) {
      expect(created.cloudSignInFlow).toBe(SIMULATED_CLOUD_SIGN_IN_FLOW);
      expect(created.adapter.cloudSignIn).toBe(SIMULATED_CLOUD_SIGN_IN_FLOW.descriptor);
      expect(created.adapter.cloudSignIn).toEqual(SIMULATED_CLOUD_SIGN_IN);
    }
  });

  it("reports cloudSignIn null and no flow for an adapter type without a flow", async () => {
    const { runtime } = fakeAdapterRuntime();
    const registry = computeRegistry();
    // An `aws` constructor that builds an adapter which reports a Cloud_Sign_In of its own.
    const constructors: AdapterConstructors = {
      aws: (_connection, context) =>
        simulatedAdapterConstructor(simulated("inner", "Inner"), context),
    };
    const result = createCloudAdapter(production("prod-1", "Production", "aws"), {
      registry,
      runtime,
      constructors,
    });
    if (!result.ok) {
      throw new Error("expected an adapter");
    }
    expect(result.created.cloudSignInFlow).toBeNull();
    expect(result.created.adapter.cloudSignIn).toBeNull();
    // Every other member passes through unchanged.
    expect((await result.created.adapter.retrieveInventory()).outcome).toBe("ok");

    const withoutFlows = createCloudAdapter(simulated("sim-1", "Lab"), {
      registry,
      runtime,
      cloudSignInFlows: {},
    });
    if (!withoutFlows.ok) {
      throw new Error("expected an adapter");
    }
    expect(withoutFlows.created.cloudSignInFlow).toBeNull();
    expect(withoutFlows.created.adapter.cloudSignIn).toBeNull();
  });

  it("reports the fault of one Cloud_Connection through createCloudAdapter", () => {
    const { runtime } = fakeAdapterRuntime();
    const result = createCloudAdapter(production("prod-2", "West", "azure"), {
      registry: computeRegistry(),
      runtime,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fault.adapterType).toBe("azure");
      expect(result.fault.connection.name).toBe("West");
    }
  });
});
