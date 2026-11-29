import { describe, expect, it } from "vitest";
import { COMPUTE_FEATURES } from "./capability.js";
import type { OperationPublic } from "./extension.js";
import { COMPUTE_KINDS } from "./inventory.js";
import type { ComponentKey, EntityKey, FeatureId, KindName, OperationName } from "./keys.js";
import {
  type ActiveOperationForDecision,
  type DecidableOperation,
  type DecisionInput,
  decideOperationRequest,
  isSelfLoop,
  type OperationId,
  offerOperation,
  operationInCapabilitySet,
  validFor,
} from "./operations.js";

const op = (name: string) => name as OperationName;
const feature = (id: string) => id as FeatureId;
const VM_KEY = "sim:vm-1" as EntityKey;
const NIC_KEY = "sim:vm-1/nic-0" as ComponentKey;
const NIC_KIND = "Virtual_Interface" as KindName;

function powerOp(
  name: string,
  validFrom: string[],
  expectedResult: string,
  disruptive: boolean,
): DecidableOperation {
  const common = {
    name: op(name),
    targetKind: COMPUTE_KINDS.vm,
    validity: { stateField: "powerState", validFrom, expectedResult },
    pendingValue: "Pending",
    feature: feature(name),
  };
  return disruptive
    ? { ...common, disruptive: true, requiresTypedName: false, impactStatement: "Stops." }
    : { ...common, disruptive: false };
}

const POWER_ON = powerOp("Power_On", ["Stopped"], "Running", false);
const POWER_OFF = powerOp("Power_Off", ["Running"], "Stopped", true);
const FORCE = powerOp("Force_Power_Off", ["Running", "Suspended", "Pending"], "Stopped", true);
const REBOOT = powerOp("Reboot", ["Running"], "Running", true);
const SUSPEND = powerOp("Suspend", ["Running"], "Suspended", true);
const ENTER_MAINTENANCE: DecidableOperation = {
  name: op("Enter_Maintenance"),
  targetKind: COMPUTE_KINDS.host,
  validity: { stateField: "maintenanceMode", validFrom: [false], expectedResult: true },
  feature: COMPUTE_FEATURES.enterMaintenance,
  disruptive: true,
  requiresTypedName: true,
  impactStatement: "The provider stops placing new VMs on the Host.",
};
const DISCONNECT: DecidableOperation = {
  name: op("Disconnect_Interface"),
  targetKind: NIC_KIND,
  validity: {
    stateField: "connectionState",
    validFrom: ["Connected"],
    expectedResult: "Disconnected",
    entityState: { field: "powerState", validFrom: ["Running", "Stopped"] },
  },
  pendingValue: "Pending",
  feature: feature("interface-operations"),
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "No new traffic.",
  conflictsWith: [op("Power_Off")],
};

const VM_CAPS = [
  COMPUTE_FEATURES.virtualMachines,
  ...[POWER_ON, POWER_OFF, FORCE, REBOOT, SUSPEND].map((d) => d.feature),
];

function vmInput(decl: DecidableOperation, overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    request: { operation: decl.name, target: VM_KEY, confirmed: true },
    decl,
    targetKind: COMPUTE_KINDS.vm,
    targetFields: { powerState: "Running", canSuspend: true },
    capabilitySet: VM_CAPS,
    targetKindFeatures: [COMPUTE_FEATURES.virtualMachines],
    hasCloudIdentity: true,
    active: [],
    ...overrides,
  };
}

function active(
  id: string,
  operation: string,
  target: EntityKey | ComponentKey,
  extra: Partial<ActiveOperationForDecision> = {},
): ActiveOperationForDecision {
  return {
    id: id as OperationId,
    operation: op(operation),
    target,
    targetName: String(target),
    submittedBy: "Ada",
    ...extra,
  };
}

const nicActive = active("op-nic", "Disconnect_Interface", NIC_KEY, {
  entityKey: VM_KEY,
  conflictsWith: [op("Power_Off")],
});

describe("validFor and isSelfLoop", () => {
  it("checks the target state and, where named, the entity state", () => {
    expect(validFor(POWER_ON, "Stopped", undefined)).toBe(true);
    expect(validFor(POWER_ON, "Pending", undefined)).toBe(false);
    expect(validFor(POWER_ON, undefined, undefined)).toBe(false);
    expect(validFor(DISCONNECT, "Connected", "Running")).toBe(true);
    expect(validFor(DISCONNECT, "Connected", "Suspended")).toBe(false);
  });

  it("marks Reboot as a self loop and Power_On as none", () => {
    expect(isSelfLoop(REBOOT)).toBe(true);
    expect(isSelfLoop(POWER_ON)).toBe(false);
  });
});

describe("operationInCapabilitySet", () => {
  it("needs host-maintenance for the Host Operations (Req 3.11)", () => {
    const hostFeatures = [COMPUTE_FEATURES.hosts];
    const caps = [COMPUTE_FEATURES.hosts, COMPUTE_FEATURES.enterMaintenance];
    expect(operationInCapabilitySet(ENTER_MAINTENANCE, hostFeatures, caps)).toBe(false);
    expect(
      operationInCapabilitySet(ENTER_MAINTENANCE, hostFeatures, [
        ...caps,
        COMPUTE_FEATURES.hostMaintenance,
      ]),
    ).toBe(true);
  });

  it("needs a feature of the target kind (Req 3.7)", () => {
    expect(operationInCapabilitySet(POWER_ON, [], VM_CAPS)).toBe(false);
  });
});

describe("decideOperationRequest", () => {
  it("accepts a valid request that passes every check", () => {
    expect(decideOperationRequest(vmInput(POWER_OFF))).toEqual({
      outcome: "accept",
      preempted: [],
    });
  });

  it("lists every failed check in one rejection (design choice 6)", () => {
    const decision = decideOperationRequest(
      vmInput(POWER_ON, {
        request: { operation: POWER_ON.name, target: VM_KEY },
        targetFields: { powerState: "Pending" },
        hasCloudIdentity: false,
        active: [active("op-1", "Power_Off", VM_KEY)],
      }),
    );
    expect(decision.outcome).toBe("reject");
    if (decision.outcome !== "reject") return;
    expect(decision.rejection.failures.map((f) => f.check)).toEqual([
      "no-cloud-identity",
      "invalid-state",
      "blocked",
    ]);
    expect(decision.rejection.failures[1]).toEqual({
      check: "invalid-state",
      currentState: "Pending",
    });
    expect(decision.rejection.message).toContain("Power_Off by Ada");
  });

  it("rejects an unconfirmed Disruptive_Operation and an unsuspendable Suspend (Req 4.8, 3.27)", () => {
    const decision = decideOperationRequest(
      vmInput(SUSPEND, {
        request: { operation: SUSPEND.name, target: VM_KEY },
        targetFields: { powerState: "Running", canSuspend: false },
      }),
    );
    expect(decision.outcome === "reject" && decision.rejection.failures).toEqual([
      { check: "cannot-suspend" },
      { check: "unconfirmed" },
    ]);
  });

  it("rejects an unknown Operation as unsupported without further checks", () => {
    const decision = decideOperationRequest(
      vmInput(POWER_ON, { decl: undefined, hasCloudIdentity: false }),
    );
    expect(decision.outcome === "reject" && decision.rejection.failures).toEqual([
      { check: "unsupported" },
    ]);
  });

  it("lets Force_Power_Off through other Operations and preempts them (Req 3.8, 3.12, 3.24)", () => {
    const decision = decideOperationRequest(
      vmInput(FORCE, {
        targetFields: { powerState: "Pending" },
        active: [active("op-1", "Reboot", VM_KEY), nicActive],
      }),
    );
    expect(decision).toEqual({ outcome: "accept", preempted: ["op-1", "op-nic"] });
  });

  it("blocks every request while a Force_Power_Off is active (Req 3.9)", () => {
    const decision = decideOperationRequest(
      vmInput(FORCE, {
        targetFields: { powerState: "Pending" },
        active: [active("op-f", "Force_Power_Off", VM_KEY)],
      }),
    );
    expect(
      decision.outcome === "reject" && decision.rejection.failures.map((f) => f.check),
    ).toEqual(["blocked"]);
  });

  it("rejects an entity request that a Component Operation conflicts with (Req 3.22)", () => {
    const decision = decideOperationRequest(vmInput(POWER_OFF, { active: [nicActive] }));
    expect(decision.outcome === "reject" && decision.rejection.failures).toEqual([
      {
        check: "conflict",
        by: {
          id: "op-nic",
          operation: "Disconnect_Interface",
          target: NIC_KEY,
          targetName: NIC_KEY,
          submittedBy: "Ada",
        },
      },
    ]);
    expect(decideOperationRequest(vmInput(REBOOT, { active: [nicActive] })).outcome).toBe("accept");
  });

  it("rejects a Component request that conflicts with an entity Operation (Req 3.21)", () => {
    const decision = decideOperationRequest({
      request: { operation: DISCONNECT.name, target: NIC_KEY, confirmed: true },
      decl: DISCONNECT,
      targetKind: NIC_KIND,
      targetFields: { connectionState: "Connected" },
      entityKey: VM_KEY,
      entityFields: { powerState: "Running" },
      capabilitySet: [DISCONNECT.feature],
      targetKindFeatures: [DISCONNECT.feature],
      hasCloudIdentity: true,
      active: [active("op-1", "Power_Off", VM_KEY)],
    });
    expect(
      decision.outcome === "reject" && decision.rejection.failures.map((f) => f.check),
    ).toEqual(["conflict"]);
  });
});

describe("offerOperation", () => {
  const offer = (
    permission?: "Permitted" | "Refused" | "Unknown",
    decl: OperationPublic = POWER_OFF,
  ) =>
    offerOperation({
      decl,
      targetFields: { powerState: "Running", canSuspend: false },
      capabilitySet: VM_CAPS,
      targetKindFeatures: [COMPUTE_FEATURES.virtualMachines],
      hasCloudIdentity: true,
      ...(permission === undefined ? {} : { permission }),
    });

  it("offers on Permitted or Unknown, shows Refused as not permitted, hides otherwise (Req 2.3, 2.9)", () => {
    expect(offer("Permitted")).toBe("offered");
    expect(offer("Unknown")).toBe("offered");
    expect(offer("Refused")).toBe("not-permitted");
    expect(offer(undefined)).toBe("hidden");
    expect(offer("Permitted", POWER_ON)).toBe("hidden");
    expect(offer("Permitted", SUSPEND)).toBe("hidden");
  });
});
