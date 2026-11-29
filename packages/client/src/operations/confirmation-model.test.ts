import type {
  ComponentKey,
  EntityKey,
  KindName,
  OperationName,
  OperationPublic,
} from "@rackwalk/contract";
import { COMPUTE_FEATURES, COMPUTE_KINDS, NOT_REPORTED } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  acknowledgeStateChange,
  type ConfirmationDialogState,
  type ConfirmationTarget,
  cancelConfirmation,
  confirmOperation,
  countHostVms,
  onStateChange,
  requestOperation,
  typeTargetName,
} from "./confirmation-model.js";

const op = (name: string) => name as OperationName;

const POWER_OFF: OperationPublic = {
  name: op("Power_Off"),
  targetKind: COMPUTE_KINDS.vm,
  validity: { stateField: "powerState", validFrom: ["Running"], expectedResult: "Stopped" },
  pendingValue: "Pending",
  feature: COMPUTE_FEATURES.powerOff,
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "The guest operating system shuts down and every workload on the VM stops.",
};

const POWER_ON: OperationPublic = {
  name: op("Power_On"),
  targetKind: COMPUTE_KINDS.vm,
  validity: { stateField: "powerState", validFrom: ["Stopped"], expectedResult: "Running" },
  pendingValue: "Pending",
  feature: COMPUTE_FEATURES.powerOn,
  disruptive: false,
};

const ENTER_MAINTENANCE: OperationPublic = {
  name: op("Enter_Maintenance"),
  targetKind: COMPUTE_KINDS.host,
  validity: { stateField: "maintenanceMode", validFrom: [false], expectedResult: true },
  feature: COMPUTE_FEATURES.enterMaintenance,
  disruptive: true,
  requiresTypedName: true,
  impactStatement: "The provider stops placing new VMs on the Host.",
};

const DISCONNECT: OperationPublic = {
  name: op("Disconnect_Interface"),
  targetKind: "Virtual_Interface" as KindName,
  validity: {
    stateField: "connectionState",
    validFrom: ["Connected"],
    expectedResult: "Disconnected",
    entityState: { field: "powerState", validFrom: ["Running", "Stopped"] },
  },
  pendingValue: "Pending",
  feature: "network-interfaces" as OperationPublic["feature"],
  disruptive: true,
  requiresTypedName: true,
  impactStatement: "{target.mac} on {entity.name} leaves {groupEntities}; IP {target.ip}.",
};

const LOCATION = { dataHall: "eu-west-1", row: "Row 2", rack: "Rack 7", rackSlots: [12] };

const vm = (powerState: string): ConfirmationTarget => ({
  key: "c1:vm:i-1" as EntityKey,
  kind: COMPUTE_KINDS.vm,
  name: "web-01",
  identifier: "i-1",
  fields: { powerState },
  groupEntities: [],
  location: LOCATION,
});

const host: ConfirmationTarget = {
  key: "c1:host:h-1" as EntityKey,
  kind: COMPUTE_KINDS.host,
  name: "esx-01",
  identifier: "h-1",
  fields: { maintenanceMode: false },
  groupEntities: [],
  location: LOCATION,
};

const vif = (connectionState: string, powerState: string): ConfirmationTarget => ({
  key: "c1:vif:eni-1" as ComponentKey,
  kind: "Virtual_Interface" as KindName,
  name: "eth0",
  identifier: "eni-1",
  fields: { connectionState, mac: "02:00:00:00:00:01" },
  entity: { name: "web-01", fields: { name: "web-01", powerState } },
  groupEntities: ["subnet-a", "subnet-b"],
  location: { ...LOCATION, rackSlots: [12] },
});

function open(
  decl: OperationPublic,
  target: ConfirmationTarget,
  vms?: Parameters<typeof requestOperation>[2],
): ConfirmationDialogState {
  const route = requestOperation(decl, target, vms);
  if (route.action !== "confirm") throw new Error("expected a dialog");
  return route.dialog;
}

describe("requestOperation", () => {
  it("sends a non-disruptive Operation without a dialog (Req 4.6)", () => {
    expect(requestOperation(POWER_ON, vm("Stopped"))).toEqual({
      action: "send",
      request: { operation: "Power_On", target: "c1:vm:i-1" },
    });
  });

  it("opens the dialog with the content of Req 4.1 for a VM Operation", () => {
    const dialog = open(POWER_OFF, vm("Running"));
    expect(dialog).toMatchObject({
      operation: "Power_Off",
      targetKind: "VM",
      targetName: "web-01",
      targetIdentifier: "i-1",
      location: LOCATION,
      impactStatement: POWER_OFF.impactStatement,
      targetState: "Running",
      confirmEnabled: true,
    });
    expect(dialog.hostVms).toBeUndefined();
  });

  it("shows the Host's VM counts for Enter_Maintenance (Req 4.2)", () => {
    const dialog = open(ENTER_MAINTENANCE, host, ["Running", "Stopped", "Running", undefined]);
    expect(dialog.hostVms).toEqual({ total: 4, running: 2 });
  });

  it("names the entity, fills placeholders, and omits the identifier for an Extension Operation (Req 4.9)", () => {
    const dialog = open(DISCONNECT, vif("Connected", "Running"));
    expect(dialog.entityName).toBe("web-01");
    expect(dialog.targetIdentifier).toBeUndefined();
    expect(dialog.entityState).toBe("Running");
    expect(dialog.impactStatement).toBe(
      `02:00:00:00:00:01 on web-01 leaves subnet-a, subnet-b; IP ${NOT_REPORTED}.`,
    );
  });
});

describe("typed-name gate (Req 4.5)", () => {
  it("enables confirm only after the exact name is typed", () => {
    let dialog = open(ENTER_MAINTENANCE, host);
    expect(dialog.confirmEnabled).toBe(false);
    dialog = typeTargetName(dialog, "esx-0");
    expect(dialog.confirmEnabled).toBe(false);
    dialog = typeTargetName(dialog, "ESX-01");
    expect(dialog.confirmEnabled).toBe(false);
    dialog = typeTargetName(dialog, "esx-01");
    expect(dialog.confirmEnabled).toBe(true);
    expect(confirmOperation(dialog)).toEqual({
      action: "send",
      request: { operation: "Enter_Maintenance", target: "c1:host:h-1", confirmed: true },
    });
  });

  it("gives no request while confirm is disabled", () => {
    expect(confirmOperation(open(ENTER_MAINTENANCE, host))).toBeUndefined();
  });
});

describe("onStateChange (Req 4.7)", () => {
  it("keeps the dialog when the state is unchanged, but updates the counts", () => {
    let dialog = typeTargetName(open(ENTER_MAINTENANCE, host, ["Running"]), "esx-01");
    dialog = onStateChange(dialog, ENTER_MAINTENANCE, host, ["Running", "Stopped"]);
    expect(dialog.confirmEnabled).toBe(true);
    expect(dialog.hostVms).toEqual({ total: 2, running: 1 });
  });

  it("shows the new state and requires acknowledgement for a non-typed Operation", () => {
    let dialog = onStateChange(open(POWER_OFF, vm("Running")), POWER_OFF, vm("Pending"));
    expect(dialog.targetState).toBe("Pending");
    expect(dialog.stateChanged).toBe(true);
    expect(dialog.confirmEnabled).toBe(false);
    expect(confirmOperation(dialog)).toBeUndefined();
    dialog = acknowledgeStateChange(dialog);
    expect(dialog.confirmEnabled).toBe(true);
  });

  it("clears the typed name and refills the statement when the entity state changes", () => {
    const before = vif("Connected", "Running");
    let dialog = typeTargetName(open(DISCONNECT, before), "eth0");
    expect(dialog.confirmEnabled).toBe(true);
    const after = { ...vif("Connected", "Stopped"), groupEntities: [] };
    dialog = onStateChange(dialog, DISCONNECT, after);
    expect(dialog.entityState).toBe("Stopped");
    expect(dialog.typedName).toBe("");
    expect(dialog.confirmEnabled).toBe(false);
    expect(dialog.impactStatement).toContain(`leaves ${NOT_REPORTED}`);
    dialog = typeTargetName(dialog, "eth0");
    expect(dialog.confirmEnabled).toBe(true);
  });

  it("keeps the filled statement when only other values change", () => {
    const dialog = open(DISCONNECT, vif("Connected", "Running"));
    const next = onStateChange(dialog, DISCONNECT, {
      ...vif("Connected", "Running"),
      groupEntities: ["subnet-c"],
    });
    expect(next.impactStatement).toBe(dialog.impactStatement);
  });
});

describe("cancel and counts", () => {
  it("discards the request on cancel (Req 4.4)", () => {
    expect(cancelConfirmation(open(POWER_OFF, vm("Running")))).toEqual({ action: "discard" });
  });

  it("counts nothing for a Host without VMs", () => {
    expect(countHostVms([])).toEqual({ total: 0, running: 0 });
  });
});
