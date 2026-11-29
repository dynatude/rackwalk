import {
  type AdapterResult,
  CAN_SUSPEND_FIELD,
  type ChangeEvent,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type OperationName,
  type OperationTarget,
  type RawInventory,
  type SimSettings,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import { SimulatedCloudCredentials } from "../../auth/cloud-identity/simulated-flow.js";
import { SimulatedAdapter } from "./simulated-adapter.js";
import {
  DEFAULT_OPERATION_DELAY_MS,
  SIMULATED_PROVIDER_ERROR,
  type SimulationTimers,
  simulatedPermission,
} from "./simulated-operations.js";

const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const POWER_OFF = "Power_Off" as OperationName;

class FakeTimers implements SimulationTimers {
  readonly pending: { callback: () => void; delay: number }[] = [];
  setTimeout(callback: () => void, delay: number): void {
    this.pending.push({ callback, delay });
  }
  fireAll(): void {
    for (const timer of this.pending.splice(0)) timer.callback();
  }
}

function credentialsWith(groups: string[]): SimulatedCloudCredentials {
  return new SimulatedCloudCredentials({
    user: { issuer: "https://idp.example.com", subject: "u1", displayName: "Ana Ruiz" },
    groups,
  });
}

function setup(settings: Partial<SimSettings> = {}) {
  const timers = new FakeTimers();
  const adapter = new SimulatedAdapter({
    connection: {
      id: "sim-ops" as ConnectionId,
      simSettings: {
        seed: 7,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 2,
        vmsPerAvailabilityZone: 20,
        extensionCounts: {},
        ...settings,
      },
      capabilityRemovals: [],
      excludedResourceTypes: [],
    },
    registry: FIXTURE_REGISTRY,
    clock: { now: () => START },
    timers,
  });
  return { adapter, timers };
}

function ok<T>(result: AdapterResult<T>): T {
  if (result.outcome !== "ok") throw new Error(`Expected ok, got ${result.outcome}`);
  return result.value;
}

async function runningVm(adapter: SimulatedAdapter): Promise<OperationTarget> {
  const inventory: RawInventory = ok(await adapter.retrieveInventory());
  const vm = inventory.entities.find(
    (entity) => entity.kind === COMPUTE_KINDS.vm && entity.fields.powerState === "Running",
  );
  if (vm === undefined) throw new Error("No Running VM generated");
  return { kind: vm.kind, providerId: vm.providerId, fields: vm.fields };
}

describe("simulatedPermission (Req 1.2)", () => {
  it("permits everyone without a setting, and members of a permitted group only with one", () => {
    expect(simulatedPermission(undefined, credentialsWith([]))).toBe("Permitted");
    expect(simulatedPermission([], credentialsWith(["x"]))).toBe("Permitted");
    expect(simulatedPermission(["ops"], credentialsWith(["dev", "ops"]))).toBe("Permitted");
    expect(simulatedPermission(["ops"], credentialsWith(["dev"]))).toBe("Refused");
  });

  it("answers Unknown for credentials that are no simulated credentials", () => {
    expect(simulatedPermission(undefined, new CloudCredentials({ token: "t" }))).toBe("Unknown");
  });
});

describe("SimulatedAdapter.operations (Req 1.1, 1.3, 6.7)", () => {
  it("generates every VM with canSuspend true where Suspend is in the Capability_Set", async () => {
    const { adapter } = setup();
    expect(adapter.capabilitySet).toContain(COMPUTE_FEATURES.suspend);
    const vms = ok(await adapter.retrieveInventory()).entities.filter(
      (entity) => entity.kind === COMPUTE_KINDS.vm,
    );
    expect(vms.length).toBeGreaterThan(0);
    expect(vms.every((vm) => vm.fields[CAN_SUSPEND_FIELD] === true)).toBe(true);
  });

  it("answers a permission check without changing generated data", async () => {
    const { adapter } = setup({ operationPermittedGroups: ["ops"] });
    const target = await runningVm(adapter);
    const before = ok(await adapter.retrieveInventory());
    const answers = await adapter.operations?.checkPermissions(
      target,
      [POWER_OFF],
      credentialsWith(["dev"]),
    );
    expect(answers?.get(POWER_OFF)).toBe("Refused");
    expect(ok(await adapter.retrieveInventory())).toEqual(before);
  });

  it("accepts with sim-<n>, waits the default Operation_Delay, then applies the change", async () => {
    const { adapter, timers } = setup();
    const target = await runningVm(adapter);
    const events: ChangeEvent[] = [];
    adapter.subscribeChangeEvents?.((event) => events.push(event));

    const result = await adapter.operations?.submit({
      operation: POWER_OFF,
      target,
      credentials: credentialsWith([]),
    });
    if (result?.outcome !== "accepted") throw new Error("Expected acceptance");
    expect(result.requestId).toBe("sim-1");
    expect(timers.pending.map((timer) => timer.delay)).toEqual([DEFAULT_OPERATION_DELAY_MS]);
    expect(events).toEqual([]);

    timers.fireAll();
    expect(await result.completion).toEqual({ outcome: "completed" });
    expect(events).toHaveLength(1);
    const item = events[0]?.change === "values" ? events[0].item : undefined;
    expect(item?.providerId).toBe(target.providerId);
    expect(item?.fields.powerState).toBe("Stopped");
    const read = ok(await adapter.readOne(events[0]?.key ?? ("" as never)));
    expect(read.result === "found" && read.item.fields.powerState).toBe("Stopped");

    const second = await adapter.operations?.submit({
      operation: POWER_OFF,
      target,
      credentials: credentialsWith([]),
    });
    expect(second?.outcome === "accepted" && second.requestId).toBe("sim-2");
  });

  it("fails at Operation_Failure_Percentage 100 with Provider_Error and changes nothing", async () => {
    const { adapter, timers } = setup({ operationFailurePercentage: 100, operationDelay: 0 });
    const target = await runningVm(adapter);
    const before = ok(await adapter.retrieveInventory());
    const result = await adapter.operations?.submit({
      operation: POWER_OFF,
      target,
      credentials: credentialsWith([]),
    });
    if (result?.outcome !== "accepted") throw new Error("Expected acceptance");
    expect(timers.pending.map((timer) => timer.delay)).toEqual([0]);
    timers.fireAll();
    expect(await result.completion).toEqual({
      outcome: "failed",
      category: "Provider_Error",
      message: SIMULATED_PROVIDER_ERROR,
    });
    expect(ok(await adapter.retrieveInventory()).entities).toEqual(before.entities);
  });

  it("refuses a refused identity with Authorization and an unknown target with Not_Found", async () => {
    const { adapter, timers } = setup({ operationPermittedGroups: ["ops"] });
    const target = await runningVm(adapter);
    const refused = await adapter.operations?.submit({
      operation: POWER_OFF,
      target,
      credentials: credentialsWith(["dev"]),
    });
    expect(refused).toMatchObject({ outcome: "failed", category: "Authorization" });
    const missing = await adapter.operations?.submit({
      operation: POWER_OFF,
      target: { ...target, providerId: "no-such-vm" as OperationTarget["providerId"] },
      credentials: credentialsWith(["ops"]),
    });
    expect(missing).toMatchObject({ outcome: "failed", category: "Not_Found" });
    expect(timers.pending).toEqual([]);
  });
});
