import type {
  ActiveOperation,
  AssociationRel,
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  FeatureId,
  HallChange,
  HallPart,
  HealthEntry,
  KindName,
  LayoutAndState,
  Link,
  LinkKey,
  OperationId,
  OperationName,
  RackId,
  RowId,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { applyHallPart } from "./apply-hall-part.js";
import {
  activeOperationsOn,
  type DisplayedState,
  emptyChangeSet,
  fromLayoutAndState,
  type HallChangeSet,
  isComponentResolved,
  isEquipmentResolved,
  isLinkResolved,
  pairKey,
} from "./displayed-state.js";

const hallId = "c1:region-1" as DataHallId;
const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;
const vm2 = "c1:vm-2" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const netA = "c1:net-a" as EntityKey;
const netB = "c1:net-b" as EntityKey;
const vmNic = "c1:vm-1-nic0" as ComponentKey;
const hostPort = "c1:host-1-eth0" as ComponentKey;
const swPort = "c1:switch-1-p1" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const row1 = "row-1" as RowId;
const row2 = "row-2" as RowId;
const hostRack = "rack-h1" as RackId;
const vmRack = "rack-v1" as RackId;
const vmRack2 = "rack-v2" as RackId;
const netRack = "rack-n1" as RackId;
const hosting = "Hosting_Association" as KindName;
const hostingRel: AssociationRel = { associationKind: hosting, keys: [vm, host] };
const noReason = { inputs: [] };
const degraded: HealthEntry = { state: "Degraded", reason: noReason };

function entity(key: EntityKey, kind: string, extra: Partial<WireEntity> = {}): WireEntity {
  return {
    key,
    providerId: key.slice(3),
    kind: kind as KindName,
    name: key.slice(3),
    region: "region-1",
    availabilityZone: "az-1",
    healthSignals: [],
    fields: {},
    ...extra,
  } as WireEntity;
}

function component(key: ComponentKey, owner: EntityKey, groups: EntityKey[] = []): WireComponent {
  return {
    key,
    providerId: key.slice(3),
    kind: "Network_Port" as KindName,
    name: key.slice(3),
    entityKey: owner,
    panelFace: "rear",
    healthSignals: [],
    fields: {},
    groupEntities: groups,
  };
}

const cableLink: Link = {
  key: cable,
  providerId: "cable-1",
  kind: "Network_Cable" as KindName,
  endpoints: [hostPort, swPort],
  healthSignals: [],
  fields: {},
};

/** S0: a Host and a VM in Row 1, a Network, and the VM's interface as a member of it. */
function s0(): LayoutAndState {
  return {
    racksPerRow: 20,
    dataHall: {
      id: hallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: [
        {
          id: row1,
          position: 1,
          availabilityZone: "az-1",
          racks: [
            {
              id: hostRack,
              position: 1,
              rackKind: "Host_Rack" as KindName,
              slotCount: 20,
              placements: [
                {
                  entityKey: host,
                  equipmentKind: "Host_Server" as KindName,
                  firstSlot: 1,
                  slotSpan: 1,
                },
              ],
            },
            {
              id: vmRack,
              position: 2,
              rackKind: "VM_Rack" as KindName,
              slotCount: 40,
              placements: [
                {
                  entityKey: vm,
                  equipmentKind: "VM_Server" as KindName,
                  firstSlot: 1,
                  slotSpan: 1,
                },
              ],
            },
          ],
        },
      ],
    },
    entities: [entity(host, "Host"), entity(vm, "VM"), entity(netA, "Network")],
    components: [component(vmNic, vm, [netA])],
    links: [],
    associations: [hostingRel],
    health: {
      dataHall: { state: "Healthy" },
      rows: { [row1]: { state: "Healthy" } },
      racks: { [hostRack]: { state: "Healthy" }, [vmRack]: { state: "Healthy" } },
      equipment: { [host]: { state: "Healthy" }, [vm]: { state: "Healthy" } },
      items: {
        [host]: { state: "Healthy" },
        [vm]: { state: "Healthy" },
        [netA]: { state: "Healthy" },
        [vmNic]: { state: "Healthy" },
      },
    },
    capabilitySet: ["hosts" as FeatureId],
    operations: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
}

/** S1: S0 plus a Switch in a Network_Rack of Row 2, a Host port, and the cable between them. */
function s1(): LayoutAndState {
  const state = s0();
  state.dataHall.rows.push({
    id: row2,
    position: 2,
    availabilityZone: null,
    racks: [
      {
        id: netRack,
        position: 1,
        rackKind: "Network_Rack" as KindName,
        slotCount: 40,
        placements: [
          {
            entityKey: sw,
            equipmentKind: "Switch_Equipment" as KindName,
            firstSlot: 1,
            slotSpan: 1,
          },
        ],
      },
    ],
  });
  state.entities.push(entity(sw, "Switch", { availabilityZone: "none" }));
  state.components.push(component(hostPort, host), component(swPort, sw));
  state.links.push(cableLink);
  Object.assign(state.health.rows, { [row2]: { state: "Healthy" } });
  Object.assign(state.health.racks, { [netRack]: { state: "Degraded", reason: { inputs: [] } } });
  Object.assign(state.health.equipment, { [sw]: { state: "Healthy" } });
  Object.assign(state.health.items, {
    [sw]: { state: "Healthy" },
    [hostPort]: { state: "Healthy" },
    [swPort]: { state: "Healthy" },
    [cable]: { state: "Healthy" },
  });
  return state;
}

/** The changes from S0 to S1, in the contract's fixed order. */
function addSwitchChanges(): HallChange[] {
  return [
    { change: "row", row: { id: row2, position: 2, availabilityZone: null } },
    {
      change: "rack",
      rack: {
        id: netRack,
        position: 1,
        rackKind: "Network_Rack" as KindName,
        slotCount: 40,
        row: row2,
      },
    },
    { change: "entity", entity: entity(sw, "Switch", { availabilityZone: "none" }) },
    {
      change: "placement",
      placement: {
        entityKey: sw,
        equipmentKind: "Switch_Equipment" as KindName,
        firstSlot: 1,
        slotSpan: 1,
        rack: netRack,
      },
    },
    { change: "component", component: component(hostPort, host) },
    { change: "component", component: component(swPort, sw) },
    { change: "link", link: cableLink },
    { change: "row-health", id: row2, health: { state: "Healthy" } },
    { change: "rack-health", id: netRack, health: { state: "Degraded", reason: { inputs: [] } } },
    { change: "equipment-health", entityKey: sw, health: { state: "Healthy" } },
    { change: "item-health", key: sw, health: { state: "Healthy" } },
    { change: "item-health", key: hostPort, health: { state: "Healthy" } },
    { change: "item-health", key: swPort, health: { state: "Healthy" } },
    { change: "item-health", key: cable, health: { state: "Healthy" } },
  ];
}

/** The changes from S1 back to S0, in the contract's fixed order. */
function removeSwitchChanges(): HallChange[] {
  return [
    { change: "link-removed", key: cable },
    { change: "component-removed", key: hostPort },
    { change: "component-removed", key: swPort },
    { change: "placement-removed", entityKey: sw },
    { change: "entity-removed", key: sw },
    { change: "rack-removed", id: netRack },
    { change: "row-removed", id: row2 },
  ];
}

function part(changes: HallChange[], added: AssociationRel[] = [], removed: AssociationRel[] = []) {
  const result: HallPart = {
    kind: "hall",
    dataHall: hallId,
    changes,
    associations: { added, removed },
  };
  return result;
}

/** The state without its update count, with each pair index list in a fixed order. */
function comparable(state: DisplayedState): unknown {
  const pairsByItem = new Map(
    [...state.pairsByItem].map(([key, list]) => [
      key,
      [...list].sort((a, b) => (a.kind + a.other < b.kind + b.other ? -1 : 1)),
    ]),
  );
  return { ...state, version: 0, pairsByItem };
}

describe("applyHallPart: records", () => {
  it("adds Rows, Racks, records, and Health_States so the state equals a fresh build", () => {
    const state = fromLayoutAndState(s0());
    const changes = applyHallPart(state, part(addSwitchChanges()));

    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s1())));
    expect(state.version).toBe(1);
    expect(changes.rows).toEqual(new Set([row2]));
    expect(changes.racks).toEqual(new Set([netRack]));
    expect(changes.equipment).toEqual(new Set([sw, host]));
    expect(changes.components).toEqual(new Set([hostPort, swPort]));
    expect(changes.links).toEqual(new Set([cable]));
    expect(changes.unresolved.components.size + changes.unresolved.links.size).toBe(0);
  });

  it("removes only the named records and their Health_States", () => {
    const state = fromLayoutAndState(s1());
    const changes = applyHallPart(state, part(removeSwitchChanges()));

    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s0())));
    expect(state.health.items[host]).toEqual({ state: "Healthy" });
    expect(state.health.items[sw]).toBeUndefined();
    expect(state.health.racks[netRack]).toBeUndefined();
    expect(state.health.equipment[sw]).toBeUndefined();
    expect(changes.links).toEqual(new Set([cable]));
    expect(changes.rows).toEqual(new Set([row2]));
  });

  it("replaces a record whole and names its Equipment item", () => {
    const state = fromLayoutAndState(s0());
    const replaced = entity(vm, "VM", { fields: { powerState: "Stopped" } });
    const changes = applyHallPart(state, part([{ change: "entity", entity: replaced }]));

    expect(state.entities.get(vm)).toBe(replaced);
    expect(changes.entities).toEqual(new Set([vm]));
    expect(changes.equipment).toEqual(new Set([vm]));
    expect(changes.components.size).toBe(0);
  });

  it("moves a placement to another Rack and keeps the Layout in canonical order", () => {
    const state = fromLayoutAndState(s0());
    const changes = applyHallPart(
      state,
      part([
        {
          change: "rack",
          rack: {
            id: vmRack2,
            position: 3,
            rackKind: "VM_Rack" as KindName,
            slotCount: 40,
            row: row1,
          },
        },
        {
          change: "placement",
          placement: {
            entityKey: vm,
            equipmentKind: "VM_Server" as KindName,
            firstSlot: 5,
            slotSpan: 1,
            rack: vmRack2,
          },
        },
        { change: "rack-removed", id: vmRack },
      ]),
    );

    const racks = state.layout.rows[0]?.racks ?? [];
    expect(racks.map((rack) => rack.id)).toEqual([hostRack, vmRack2]);
    expect(racks[1]?.placements).toEqual([
      { entityKey: vm, equipmentKind: "VM_Server", firstSlot: 5, slotSpan: 1 },
    ]);
    expect(state.placements.get(vm)?.rack).toBe(vmRack2);
    expect(state.health.racks[vmRack]).toBeUndefined();
    expect(changes.racks).toEqual(new Set([vmRack, vmRack2]));
    expect(isEquipmentResolved(state, vm)).toBe(true);
  });

  it("applies the changes in the fixed order whatever order the part lists them in", () => {
    const state = fromLayoutAndState(s0());
    applyHallPart(state, part([...addSwitchChanges()].reverse()));
    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s1())));
  });

  it("applies a part a second time without effect", () => {
    const state = fromLayoutAndState(s0());
    const twice = part(addSwitchChanges(), [], [hostingRel]);
    applyHallPart(state, twice);
    const once = structuredClone(state);
    applyHallPart(state, twice);
    expect(comparable(state)).toEqual(comparable(once));
  });

  it("names nothing new when a part applies a second time", () => {
    const state = fromLayoutAndState(s0());
    const membership = { change: "component", component: component(vmNic, vm, []) } as const;
    const twice = part([...addSwitchChanges(), membership], [], [hostingRel]);
    const first = applyHallPart(state, twice);
    const second = applyHallPart(state, twice);

    // The first application touched the memberships and the relationship; the second has nothing
    // left to change there, so it flags neither.
    expect(first.memberships).toEqual(new Set([vmNic]));
    expect(first.associations).toBe(true);
    expect(second.memberships.size).toBe(0);
    expect(second.associations).toBe(false);
    expect(second.hall).toBe(false);
    // Replaced records are named again, but only records the first application already named.
    const keyed = ["rows", "racks", "equipment", "entities", "components", "links"] as const;
    for (const field of keyed) {
      const named = first[field] as Set<string>;
      for (const key of second[field] as Set<string>) {
        expect(named.has(key), `${field} ${key}`).toBe(true);
      }
    }
    const unresolved = Object.values(second.unresolved).reduce((sum, set) => sum + set.size, 0);
    expect(unresolved).toBe(0);
  });

  it("names exactly the touched records of a mixed part and nothing else", () => {
    const state = fromLayoutAndState(s1());
    const changes = applyHallPart(
      state,
      part(
        [
          { change: "entity", entity: entity(vm, "VM", { fields: { powerState: "Stopped" } }) },
          { change: "entity", entity: entity(netB, "Network") },
          { change: "component", component: component(vmNic, vm, [netB]) },
          { change: "link-removed", key: cable },
          { change: "rack-health", id: hostRack, health: degraded },
          { change: "item-health", key: swPort, health: { state: "Critical", reason: noReason } },
          { change: "equipment-health", entityKey: host, health: degraded },
        ],
        [],
        [hostingRel],
      ),
    );

    const expected: HallChangeSet = emptyChangeSet();
    expected.racks.add(hostRack);
    expected.equipment.add(vm).add(host);
    expected.entities.add(vm).add(netB);
    expected.components.add(vmNic).add(swPort);
    expected.links.add(cable);
    expected.associations = true;
    expected.memberships.add(vmNic);
    expect(changes).toEqual(expected);
  });

  it("ignores a part for another Data_Hall", () => {
    const state = fromLayoutAndState(s0());
    const other: HallPart = { ...part(removeSwitchChanges()), dataHall: "c1:other" as DataHallId };
    const changes = applyHallPart(state, other);
    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s0())));
    expect(state.version).toBe(0);
    expect(changes.racks.size + changes.entities.size).toBe(0);
  });

  it("replaces the Cloud_Connection_Status and Capability_Set and flags the hall", () => {
    const state = fromLayoutAndState(s0());
    const status = { ...s0().connectionStatus, readRequestsFailing: true };
    const changes = applyHallPart(
      state,
      part([
        { change: "capability-set", capabilitySet: [] },
        { change: "connection-status", status },
        { change: "data-hall-health", health: { state: "Unknown", reason: { inputs: [] } } },
      ]),
    );
    expect(state.connectionStatus).toEqual(status);
    expect(state.connectionStatus).not.toBe(status);
    expect(state.capabilitySet).toEqual([]);
    expect(state.health.dataHall).toEqual({ state: "Unknown", reason: { inputs: [] } });
    expect(changes.hall).toBe(true);
  });
});

describe("applyHallPart: memberships and relationships", () => {
  it("replaces a member's group entities and updates both membership indices", () => {
    const state = fromLayoutAndState(s0());
    const changes = applyHallPart(
      state,
      part([
        { change: "entity", entity: entity(netB, "Network") },
        { change: "component", component: component(vmNic, vm, [netB]) },
      ]),
    );
    expect(state.groupsByMember.get(vmNic)).toEqual(new Set([netB]));
    expect(state.membersByGroup.get(netB)).toEqual(new Set([vmNic]));
    expect(state.membersByGroup.has(netA)).toBe(false);
    expect(changes.memberships).toEqual(new Set([vmNic]));
  });

  it("removes a member's memberships when its group entities become empty or it is removed", () => {
    const state = fromLayoutAndState(s0());
    applyHallPart(
      state,
      part([{ change: "entity", entity: entity(vm2, "VM", { groupEntities: [netA] }) }]),
    );
    expect(state.membersByGroup.get(netA)).toEqual(new Set([vmNic, vm2]));

    const changes = applyHallPart(
      state,
      part([
        { change: "component", component: component(vmNic, vm, []) },
        { change: "entity-removed", key: vm2 },
      ]),
    );
    expect(state.groupsByMember.has(vmNic)).toBe(false);
    expect(state.groupsByMember.has(vm2)).toBe(false);
    expect(state.membersByGroup.has(netA)).toBe(false);
    expect(changes.memberships).toEqual(new Set([vmNic, vm2]));
  });

  it("adds and removes pair relationships in both directions, once each", () => {
    const state = fromLayoutAndState(s0());
    applyHallPart(state, part([], [], [hostingRel]));
    expect(state.pairs.size).toBe(0);
    expect(state.pairsByItem.size).toBe(0);

    const changes = applyHallPart(state, part([], [hostingRel, { ...hostingRel }]));
    expect([...state.pairs.keys()]).toEqual([pairKey(hostingRel)]);
    expect(state.pairsByItem.get(vm)).toEqual([{ kind: hosting, other: host }]);
    expect(state.pairsByItem.get(host)).toEqual([{ kind: hosting, other: vm }]);
    expect(changes.associations).toBe(true);
    expect(changes.unresolved.pairs.size).toBe(0);
  });
});

describe("applyHallPart: unresolved references", () => {
  it("keeps a Component and a Link whose entity is absent and resolves them when it arrives", () => {
    const state = fromLayoutAndState(s0());
    const first = applyHallPart(
      state,
      part([
        { change: "component", component: component(swPort, sw) },
        { change: "component", component: component(hostPort, host) },
        { change: "link", link: cableLink },
      ]),
    );
    expect(state.components.has(swPort)).toBe(true);
    expect(isComponentResolved(state, swPort)).toBe(false);
    expect(isLinkResolved(state, cable)).toBe(false);
    expect(first.unresolved.components).toEqual(new Set([swPort]));
    expect(first.unresolved.links).toEqual(new Set([cable]));

    const second = applyHallPart(
      state,
      part([{ change: "entity", entity: entity(sw, "Switch", { availabilityZone: "none" }) }]),
    );
    expect(isComponentResolved(state, swPort)).toBe(true);
    expect(isLinkResolved(state, cable)).toBe(true);
    expect(second.components).toEqual(new Set([swPort]));
    expect(second.links).toEqual(new Set([cable]));
    expect(second.unresolved.components.size + second.unresolved.links.size).toBe(0);
  });

  it("holds an orphan Component out until its entity arrives, then names it resolved", () => {
    const state = fromLayoutAndState(s0());
    const orphan = applyHallPart(
      state,
      part([{ change: "component", component: component(swPort, sw) }]),
    );
    expect(state.components.has(swPort)).toBe(true);
    expect(isComponentResolved(state, swPort)).toBe(false);
    expect(orphan.components).toEqual(new Set([swPort]));
    expect(orphan.unresolved.components).toEqual(new Set([swPort]));
    expect(orphan.equipment.size).toBe(0);

    // A part that does not bring the entity leaves the Component unresolved, and reports it again
    // when the part touches it.
    const untouched = applyHallPart(state, part([{ change: "entity", entity: entity(vm2, "VM") }]));
    expect(isComponentResolved(state, swPort)).toBe(false);
    expect(untouched.components.size).toBe(0);
    expect(untouched.unresolved.components.size).toBe(0);
    const touched = applyHallPart(
      state,
      part([{ change: "item-health", key: swPort, health: degraded }]),
    );
    expect(isComponentResolved(state, swPort)).toBe(false);
    expect(touched.unresolved.components).toEqual(new Set([swPort]));

    const arrived = applyHallPart(
      state,
      part([{ change: "entity", entity: entity(sw, "Switch", { availabilityZone: "none" }) }]),
    );
    expect(isComponentResolved(state, swPort)).toBe(true);
    expect(arrived.entities).toEqual(new Set([sw]));
    expect(arrived.components).toEqual(new Set([swPort]));
    expect(arrived.unresolved.components.size).toBe(0);
    expect(state.health.items[swPort]).toEqual(degraded);

    // Removing the entity again makes the Component stop resolving, and the change set says so.
    const left = applyHallPart(state, part([{ change: "entity-removed", key: sw }]));
    expect(state.components.has(swPort)).toBe(true);
    expect(isComponentResolved(state, swPort)).toBe(false);
    expect(left.components).toEqual(new Set([swPort]));
    expect(left.unresolved.components).toEqual(new Set([swPort]));
  });

  it("holds a placement whose Rack is absent out of the Layout until the Rack arrives", () => {
    const state = fromLayoutAndState(s0());
    const changes = addSwitchChanges();
    const placementFirst = applyHallPart(
      state,
      part(changes.filter((change) => change.change !== "rack" && change.change !== "row")),
    );
    expect(state.placements.get(sw)?.rack).toBe(netRack);
    expect(state.unresolvedPlacements.get(netRack)).toEqual(new Set([sw]));
    expect(isEquipmentResolved(state, sw)).toBe(false);
    expect(placementFirst.unresolved.equipment).toEqual(new Set([sw]));

    const rackFirst = applyHallPart(
      state,
      part(changes.filter((change) => change.change === "rack")),
    );
    expect(state.unresolvedPlacements.size).toBe(0);
    expect(state.unresolvedRacks.get(netRack)?.rack.placements).toHaveLength(1);
    expect(rackFirst.unresolved.racks).toEqual(new Set([netRack]));
    expect(rackFirst.unresolved.equipment).toEqual(new Set([sw]));

    const rowLast = applyHallPart(state, part(changes.filter((change) => change.change === "row")));
    expect(state.unresolvedRacks.size).toBe(0);
    expect(isEquipmentResolved(state, sw)).toBe(true);
    expect(rowLast.racks).toEqual(new Set([netRack]));
    expect(rowLast.equipment).toEqual(new Set([sw]));
    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s1())));
  });

  it("keeps the Racks of a removed Row until a Row with that identifier returns", () => {
    const state = fromLayoutAndState(s1());
    const removed = applyHallPart(state, part([{ change: "row-removed", id: row2 }]));
    expect(state.layout.rows.map((row) => row.id)).toEqual([row1]);
    expect(state.unresolvedRacks.has(netRack)).toBe(true);
    expect(removed.unresolved.racks).toEqual(new Set([netRack]));

    applyHallPart(
      state,
      part([
        { change: "row", row: { id: row2, position: 2, availabilityZone: null } },
        { change: "row-health", id: row2, health: { state: "Healthy" } },
      ]),
    );
    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s1())));
  });

  it("removes absent records without throwing", () => {
    const state = fromLayoutAndState(s0());
    expect(() => applyHallPart(state, part(removeSwitchChanges(), [], [hostingRel]))).not.toThrow();
    expect(state.entities.size).toBe(3);
  });
});

describe("applyHallPart: active Operations (vm-operations Req 5.2, 5.17)", () => {
  const opA = "op-a" as OperationId;
  const opB = "op-b" as OperationId;
  const powerOff = (id: OperationId, target: EntityKey | ComponentKey, startedAt: number) =>
    ({
      id,
      operation: "Power_Off" as OperationName,
      target,
      submittedBy: "Ada",
      startedAt,
    }) satisfies ActiveOperation;

  it("keeps the active Operations of the Layout and state, indexed by target", () => {
    const response = s0();
    response.operations = [
      powerOff(opB, vm, 20),
      powerOff(opA, vm, 10),
      powerOff("op-c" as OperationId, vmNic, 5),
    ];
    const state = fromLayoutAndState(response);

    expect(state.operations.size).toBe(3);
    expect(activeOperationsOn(state, vm).map((op) => op.id)).toEqual([opA, opB]);
    expect(activeOperationsOn(state, vmNic).map((op) => op.id)).toEqual(["op-c"]);
    expect(activeOperationsOn(state, host)).toEqual([]);
  });

  it("adds, replaces, and ends Operations, naming each target, and equals a fresh build", () => {
    const state = fromLayoutAndState(s0());
    const added = applyHallPart(
      state,
      part([{ change: "operation", operation: powerOff(opA, vm, 10) }]),
    );
    expect(added.operationTargets).toEqual(new Set([vm]));
    const withA = s0();
    withA.operations = [powerOff(opA, vm, 10)];
    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(withA)));

    // A replacement that moves the Operation names both targets and leaves no index entry behind.
    const moved = applyHallPart(
      state,
      part([{ change: "operation", operation: powerOff(opA, host, 10) }]),
    );
    expect(moved.operationTargets).toEqual(new Set([vm, host]));
    expect(state.operationsByTarget.has(vm)).toBe(false);
    expect(activeOperationsOn(state, host).map((op) => op.id)).toEqual([opA]);

    const ended = applyHallPart(state, part([{ change: "operation-ended", id: opA }]));
    expect(ended.operationTargets).toEqual(new Set([host]));
    expect(comparable(state)).toEqual(comparable(fromLayoutAndState(s0())));
  });

  it("ends an absent Operation without effect and replays a part without effect", () => {
    const state = fromLayoutAndState(s0());
    const none = applyHallPart(state, part([{ change: "operation-ended", id: opB }]));
    expect(none.operationTargets.size).toBe(0);

    const replay = part([
      { change: "operation", operation: powerOff(opA, vm, 10) },
      { change: "operation-ended", id: opB },
    ]);
    applyHallPart(state, replay);
    const once = comparable(state);
    applyHallPart(state, replay);
    expect(comparable(state)).toEqual(once);
  });

  it("applies an Operation on a Component added in the same part, listed before it", () => {
    const state = fromLayoutAndState(s0());
    applyHallPart(
      state,
      part([
        { change: "operation", operation: powerOff(opA, hostPort, 10) },
        { change: "component", component: component(hostPort, host) },
      ]),
    );
    expect(activeOperationsOn(state, hostPort).map((op) => op.id)).toEqual([opA]);
    expect(isComponentResolved(state, hostPort)).toBe(true);
  });
});
