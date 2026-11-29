// Unit tests of the Production_Adapter's Operations (vm-operations tasks.md, task 5.5; Req 5.13,
// 5.19, 6.1, 6.4, 6.7, 7.1, 7.9) with a stub ProviderClient and stub Operation entries.
import {
  type CapabilitySet,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type OpaqueCredentials,
  type OperationName,
  type OperationTarget,
  type ProviderId,
  type ProviderOperationContext,
  type ProviderOperationSupport,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry } from "../extensions/registry.js";
import { ProductionAdapter, type ProviderClient } from "./production-adapter.js";
import { gateReads } from "./read-gate.js";
import type { AdapterRuntime } from "./runtime.js";

const POWER_ON = "Power_On" as OperationName;
const REBOOT = "Reboot" as OperationName;
const RESUME = "Resume" as OperationName;

const TARGET: OperationTarget = {
  kind: COMPUTE_KINDS.vm,
  providerId: "vm-1" as ProviderId,
  fields: {},
};

class Refused extends Error {}

const CLIENT: ProviderClient = {
  authenticate: () => Promise.resolve({ outcome: "ok" }),
  readOne: () => Promise.reject(new Error("no reads")),
  classifyReadError: () => undefined,
  classifyOperationError: (error) =>
    error instanceof Refused
      ? { category: "Authorization", message: "Refused for the identity" }
      : { category: "Provider_Error", message: "The provider failed" },
};

/** Credentials whose operation client is the string they hold. */
function credentials(name: string): OpaqueCredentials {
  return { reveal: () => name };
}

function adapterOf(
  entries: ProviderOperationSupport<unknown>[],
  options: {
    capabilitySet?: CapabilitySet;
    clientFor?: boolean;
    client?: ProviderClient;
    runtime?: AdapterRuntime;
  } = {},
): ProductionAdapter {
  const built = buildExtensionRegistry({}, [computeExtension]);
  if (!built.ok) throw new Error("registry");
  return new ProductionAdapter({
    connection: { id: "aws-1" as ConnectionId, excludedResourceTypes: [] },
    context: {
      registry: built.registry,
      runtime: options.runtime ?? fakeAdapterRuntime(0).runtime,
      capabilitySet: options.capabilitySet ?? [
        COMPUTE_FEATURES.powerOn,
        COMPUTE_FEATURES.reboot,
        COMPUTE_FEATURES.resume,
      ],
      providerSupports: [
        { extension: COMPUTE_EXTENSION_NAME, support: { readers: [], operations: entries } },
      ],
    },
    client: options.client ?? CLIENT,
    cloudSignIn: { method: "provider", displayName: "Test" },
    ...(options.clientFor === false
      ? {}
      : { operationClientFor: (c: OpaqueCredentials) => `client:${String(c.reveal())}` }),
  });
}

/** A promise with its settle functions. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ProductionAdapter.operations", () => {
  it("is present exactly where the Capability_Set holds an Operation and a client can be built", () => {
    const entry: ProviderOperationSupport<unknown> = {
      operation: POWER_ON,
      run: () => Promise.resolve({}),
    };
    expect(adapterOf([entry]).operations).toBeDefined();
    expect(
      adapterOf([entry], { capabilitySet: [COMPUTE_FEATURES.virtualMachines] }).operations,
    ).toBeUndefined();
    expect("operations" in adapterOf([entry], { clientFor: false })).toBe(false);
  });

  it("acknowledges on the entry's accepted call and completes when run resolves", async () => {
    const done = deferred<{ completion: "completed" }>();
    const seen: unknown[] = [];
    const entry: ProviderOperationSupport<unknown> = {
      operation: POWER_ON,
      run: (context: ProviderOperationContext<unknown>) => {
        seen.push(context.client);
        context.accepted?.("op-7");
        return done.promise;
      },
    };
    const result = await adapterOf([entry]).operations?.submit({
      operation: POWER_ON,
      target: TARGET,
      credentials: credentials("alice"),
    });
    expect(seen).toEqual(["client:alice"]);
    expect(result).toMatchObject({ outcome: "accepted", requestId: "op-7" });
    done.resolve({ completion: "completed" });
    if (result?.outcome !== "accepted") throw new Error("not accepted");
    await expect(result.completion).resolves.toEqual({ outcome: "completed" });
  });

  it("treats run's resolution as the acknowledgement and reports acceptance only", async () => {
    const entry: ProviderOperationSupport<unknown> = {
      operation: REBOOT,
      run: () => Promise.resolve({ requestId: "r-1", completion: "accepted" }),
    };
    const result = await adapterOf([entry]).operations?.submit({
      operation: REBOOT,
      target: TARGET,
      credentials: credentials("bob"),
    });
    if (result?.outcome !== "accepted") throw new Error("not accepted");
    expect(result.requestId).toBe("r-1");
    await expect(result.completion).resolves.toEqual({ outcome: "accepted" });
  });

  it("fails with the client's category before acceptance and in completion after it", async () => {
    let calls = 0;
    const refused: ProviderOperationSupport<unknown> = {
      operation: POWER_ON,
      run: () => {
        calls += 1;
        return Promise.reject(new Refused("secret"));
      },
    };
    const late: ProviderOperationSupport<unknown> = {
      operation: REBOOT,
      run: (context) => {
        context.accepted?.();
        return Promise.reject(new Error("boom"));
      },
    };
    const operations = adapterOf([refused, late]).operations;
    const request = { target: TARGET, credentials: credentials("c") };
    await expect(operations?.submit({ ...request, operation: POWER_ON })).resolves.toEqual({
      outcome: "failed",
      category: "Authorization",
      message: "Refused for the identity",
    });
    expect(calls).toBe(1); // never retried (Req 7.1)
    const result = await operations?.submit({ ...request, operation: REBOOT });
    if (result?.outcome !== "accepted") throw new Error("not accepted");
    await expect(result.completion).resolves.toEqual({
      outcome: "failed",
      category: "Provider_Error",
      message: "The provider failed",
    });
  });

  it("answers each permission from the entry's check, and Unknown without one or on a rejection", async () => {
    const clients: unknown[] = [];
    const entries: ProviderOperationSupport<unknown>[] = [
      {
        operation: POWER_ON,
        run: () => Promise.resolve({}),
        checkPermission: (context) => {
          clients.push(context.client);
          return Promise.resolve("Permitted");
        },
      },
      { operation: REBOOT, run: () => Promise.resolve({}) },
      {
        operation: RESUME,
        run: () => Promise.resolve({}),
        checkPermission: () => Promise.reject(new Error("no answer")),
      },
    ];
    const answers = await adapterOf(entries).operations?.checkPermissions(
      TARGET,
      [POWER_ON, REBOOT, RESUME],
      credentials("dana"),
    );
    expect(Object.fromEntries(answers ?? [])).toEqual({
      Power_On: "Permitted",
      Reboot: "Unknown",
      Resume: "Unknown",
    });
    expect(clients).toEqual(["client:dana"]);
  });

  it("submits Operations and permission checks while the read gate pauses reads (Req 7.9)", async () => {
    const { runtime, time } = fakeAdapterRuntime(0);
    const rateLimited: ProviderClient = {
      ...CLIENT,
      authenticate: () =>
        Promise.resolve({ outcome: "rate-limited", problem: "Slow down", retryPeriod: 60_000 }),
    };
    let runs = 0;
    const entry: ProviderOperationSupport<unknown> = {
      operation: POWER_ON,
      run: () => {
        runs += 1;
        return Promise.resolve({ requestId: "r-9" });
      },
      checkPermission: () => Promise.resolve("Permitted"),
    };
    const { adapter, gate } = gateReads(adapterOf([entry], { client: rateLimited, runtime }), {
      clock: time,
      timers: time,
    });
    await adapter.authenticate();
    expect(gate.pausedUntil()).toBe(60_000);

    const result = await adapter.operations?.submit({
      operation: POWER_ON,
      target: TARGET,
      credentials: credentials("erin"),
    });
    expect(result).toMatchObject({ outcome: "accepted", requestId: "r-9" });
    expect(runs).toBe(1);
    const answers = await adapter.operations?.checkPermissions(
      TARGET,
      [POWER_ON],
      credentials("erin"),
    );
    expect(Object.fromEntries(answers ?? [])).toEqual({ Power_On: "Permitted" });
    // Time never moved: the Operation went to the provider while the pause still held reads.
    expect(gate.pausedUntil()).toBe(60_000);
  });
});
