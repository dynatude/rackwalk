// Unit tests of the Confirmation_Dialog inputs read from the hall data (vm-operations tasks.md,
// task 9.12; Requirement 4, criteria 1, 2, and 9).
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type KindName,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { fixedComponent, fixedHallResponse } from "../../test/support/fixed-hall.js";
import type { DataHallListState } from "../state/data-hall-list.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  confirmationTargetOf,
  findOperationDecl,
  hostVmPowerStates,
  targetKindOf,
} from "./confirmation-target.js";

const host = "c1:host-1" as EntityKey;
const vm1 = "c1:vm-1" as EntityKey;
const vm2 = "c1:vm-2" as EntityKey;
const vm3 = "c1:vm-3" as EntityKey;
const nic = "c1:vm-1-nic0" as ComponentKey;
const net = "c1:net-1" as EntityKey;

function hall() {
  const response = fixedHallResponse(
    [
      {
        id: "row-a",
        racks: [{ id: "rack-h", position: 3, slotCount: 20, placements: [[host, 5, 2]] }],
      },
      {
        id: "row-b",
        racks: [
          {
            id: "rack-v",
            position: 7,
            slotCount: 40,
            placements: [
              [vm1, 12, 1],
              [vm2, 13, 1],
              [vm3, 14, 1],
            ],
          },
        ],
      },
    ],
    { components: [{ ...fixedComponent(nic, vm1, "rear"), name: "eth0", groupEntities: [net] }] },
  );
  const kinds: Record<string, KindName> = {
    [host]: COMPUTE_KINDS.host,
    [vm1]: COMPUTE_KINDS.vm,
    [vm2]: COMPUTE_KINDS.vm,
    [vm3]: COMPUTE_KINDS.vm,
  };
  const power: Record<string, string> = { [vm1]: "Running", [vm2]: "Stopped", [vm3]: "Running" };
  response.entities = response.entities.map((entity) => ({
    ...entity,
    kind: kinds[entity.key] ?? entity.kind,
    name: `${entity.key.slice(3)}-name`,
    providerId: `p-${entity.key.slice(3)}` as typeof entity.providerId,
    fields: power[entity.key] === undefined ? {} : { powerState: power[entity.key] as string },
  }));
  response.entities.push({
    key: net,
    providerId: "p-net-1" as (typeof response.entities)[number]["providerId"],
    kind: "Network" as KindName,
    name: "subnet-a",
    region: "region-1",
    healthSignals: [],
    fields: {},
  });
  // vm-1 and vm-2 run on the Host; vm-3 has no Hosting_Association.
  response.associations = [
    { associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vm1, host] },
    { associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vm2, host] },
  ];
  return fromLayoutAndState(response);
}

const LIST: DataHallListState = {
  dataHalls: new Map([
    [
      "c1:region-1" as DataHallId,
      {
        id: "c1:region-1" as DataHallId,
        regionName: "region-1",
        connectionId: "c1" as ConnectionId,
        connectionName: "Lab",
        health: "Healthy",
      },
    ],
  ]),
  declarations: [],
};

describe("confirmationTargetOf", () => {
  it("gives a VM's name, provider identifier, fields, and Server location", () => {
    expect(confirmationTargetOf(hall(), LIST, vm1)).toEqual({
      key: vm1,
      kind: COMPUTE_KINDS.vm,
      name: "vm-1-name",
      identifier: "p-vm-1",
      fields: { powerState: "Running" },
      groupEntities: [],
      location: { dataHall: "region-1 (Lab)", row: "Row 2", rack: "Rack 7", rackSlots: [12] },
    });
  });

  it("gives every Rack_Slot of a taller Equipment item", () => {
    expect(confirmationTargetOf(hall(), LIST, host)?.location.rackSlots).toEqual([5, 6]);
  });

  it("gives a Component's entity, Group_Entity names, and the entity's Equipment location", () => {
    const target = confirmationTargetOf(hall(), null, nic);
    expect(target?.name).toBe("eth0");
    expect(target?.entity).toEqual({ name: "vm-1-name", fields: { powerState: "Running" } });
    expect(target?.groupEntities).toEqual(["subnet-a"]);
    expect(target?.location).toEqual({
      dataHall: "c1:region-1",
      row: "Row 2",
      rack: "Rack 7",
      rackSlots: [12],
    });
  });

  it("is undefined for a target that the hall data lacks", () => {
    expect(confirmationTargetOf(hall(), LIST, "c1:gone" as EntityKey)).toBeUndefined();
  });
});

describe("hostVmPowerStates", () => {
  it("gives the Power_States of the Host's VMs by the Hosting_Associations", () => {
    expect(hostVmPowerStates(hall(), host).sort()).toEqual(["Running", "Stopped"]);
  });
});

describe("findOperationDecl and targetKindOf", () => {
  it("finds a declared Operation by target kind and name", () => {
    const state = hall();
    const kind = targetKindOf(state, vm1);
    expect(kind).toBe(COMPUTE_KINDS.vm);
    const first = COMPUTE_PUBLIC_DECLARATION.operations.find((op) => op.targetKind === kind);
    if (first === undefined || kind === undefined) return;
    expect(findOperationDecl([COMPUTE_PUBLIC_DECLARATION], kind, first.name)).toBe(first);
    expect(findOperationDecl([COMPUTE_PUBLIC_DECLARATION], COMPUTE_KINDS.host, first.name)).toBe(
      COMPUTE_PUBLIC_DECLARATION.operations.find(
        (op) => op.targetKind === COMPUTE_KINDS.host && op.name === first.name,
      ),
    );
  });
});
