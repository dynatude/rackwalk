// Feature: vm-operations, Property 19: Enter_Maintenance counts
//
// *For any* hall data, the Enter_Maintenance dialog of a Host shows the number of VMs whose
// Hosting_Association names the Host and the number of those whose Power_State is Running.
//
// **Validates: Requirements 4.2**
//
// The model takes the Power_States of the Host's VMs, which the caller reads from the
// Hosting_Associations of the hall data. The test passes them as the caller does and checks the
// counts against an independent count over the whole hall, both when the dialog opens and after a
// State_Sync update while it is open.
import type { EntityKey, OperationName, OperationPublic } from "@rackwalk/contract";
import { COMPUTE_FEATURES, COMPUTE_KINDS } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbMaintenanceScenario,
  type MaintenanceHall,
} from "../../test/support/arb/maintenance-counts.js";
import { type ConfirmationTarget, onStateChange, requestOperation } from "./confirmation-model.js";

const ENTER_MAINTENANCE: OperationPublic = {
  name: "Enter_Maintenance" as OperationName,
  targetKind: COMPUTE_KINDS.host,
  validity: { stateField: "maintenanceMode", validFrom: [false], expectedResult: true },
  feature: COMPUTE_FEATURES.enterMaintenance,
  disruptive: true,
  requiresTypedName: true,
  impactStatement: "The provider stops placing new VMs on the Host.",
};

const hostTarget = (key: EntityKey): ConfirmationTarget => ({
  key,
  kind: COMPUTE_KINDS.host,
  name: key,
  identifier: key,
  fields: { maintenanceMode: false },
  groupEntities: [],
  location: { dataHall: "eu-west-1", row: "Row 1", rack: "Rack 1", rackSlots: [1] },
});

/** The caller's input: the Power_States of the VMs whose Hosting_Association names the Host. */
const powerStatesOf = (hall: MaintenanceHall, host: EntityKey) =>
  hall.vms.filter((vm) => vm.host === host).map((vm) => vm.powerState);

/** The expected counts, counted over every VM of the hall. */
function expectedCounts(hall: MaintenanceHall, host: EntityKey) {
  let total = 0;
  let running = 0;
  for (const vm of hall.vms) {
    if (vm.host !== host) continue;
    total += 1;
    if (vm.powerState === "Running") running += 1;
  }
  return { total, running };
}

describe("Property 19: Enter_Maintenance counts", () => {
  it("shows the Host's VMs and those Running, on open and after an update", () => {
    fc.assert(
      fc.property(arbMaintenanceScenario, ({ before, after, target }) => {
        const host = hostTarget(target);
        const route = requestOperation(ENTER_MAINTENANCE, host, powerStatesOf(before, target));
        expect(route.action).toBe("confirm");
        if (route.action !== "confirm") return;
        expect(route.dialog.hostVms).toEqual(expectedCounts(before, target));

        const updated = onStateChange(
          route.dialog,
          ENTER_MAINTENANCE,
          host,
          powerStatesOf(after, target),
        );
        expect(updated.hostVms).toEqual(expectedCounts(after, target));
      }),
      { numRuns: 100 },
    );
  });
});
