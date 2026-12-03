import type {
  AssociationRel,
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  FeatureId,
  KindName,
  LayoutAndState,
  LinkKey,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { emptyChangeSet, fromLayoutAndState, pairKey } from "./displayed-state.js";

const connection = "c1" as ConnectionId;
const hallId = "c1:region-1" as DataHallId;
const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const network = "c1:net-1" as EntityKey;
const hostPort = "c1:host-1-eth0" as ComponentKey;
const vmNic = "c1:vm-1-nic0" as ComponentKey;
const swPort = "c1:switch-1-p1" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const row1 = "row-1" as RowId;
const row2 = "row-2" as RowId;
const hostRack = "rack-h1" as RackId;
const vmRack = "rack-v1" as RackId;
const netRack = "rack-n1" as RackId;
const hosting = "Hosting_Association" as KindName;
const hostingRel: AssociationRel = { associationKind: hosting, keys: [vm, host] };

/** A Layout and state with its Rows, Racks, and placements listed out of order. */
function response(): LayoutAndState {
  return {
    racksPerRow: 20,
    dataHall: {
      id: hallId,
      connectionId: connection,
      regionName: "region-1",
      rows: [
        {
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
        },
        {
          id: row1,
          position: 1,
          availabilityZone: "az-1",
          racks: [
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
          ],
        },
      ],
    },
    entities: [
      {
        key: host,
        providerId: "host-1",
        kind: "Host" as KindName,
        name: "host-1",
        region: "region-1",
        availabilityZone: "az-1",
        healthSignals: [],
        fields: {},
      },
      {
        key: vm,
        providerId: "vm-1",
        kind: "VM" as KindName,
        name: "vm-1",
        region: "region-1",
        availabilityZone: "az-1",
        healthSignals: [],
        fields: { powerState: "Running" },
      },
      {
        key: sw,
        providerId: "switch-1",
        kind: "Switch" as KindName,
        name: "switch-1",
        region: "region-1",
        availabilityZone: "none",
        healthSignals: [],
        fields: {},
      },
      {
        key: network,
        providerId: "net-1",
        kind: "Network" as KindName,
        name: "net-1",
        region: "region-1",
        healthSignals: [],
        fields: {},
      },
    ],
    components: [
      {
        key: hostPort,
        providerId: "host-1-eth0",
        kind: "Network_Port" as KindName,
        name: "eth0",
        entityKey: host,
        panelFace: "rear",
        healthSignals: [],
        fields: {},
        groupEntities: [network],
      },
      {
        key: vmNic,
        providerId: "vm-1-nic0",
        kind: "Virtual_Interface" as KindName,
        name: "nic0",
        entityKey: vm,
        panelFace: "rear",
        healthSignals: [],
        fields: {},
        groupEntities: [network],
      },
      {
        key: swPort,
        providerId: "switch-1-p1",
        kind: "Network_Port" as KindName,
        name: "p1",
        entityKey: sw,
        panelFace: "rear",
        healthSignals: [],
        fields: {},
        groupEntities: [],
      },
    ],
    links: [
      {
        key: cable,
        providerId: "cable-1",
        kind: "Network_Cable" as KindName,
        endpoints: [hostPort, swPort],
        healthSignals: [],
        fields: {},
      },
    ],
    // The same relationship twice: it is stored and indexed once.
    associations: [hostingRel, { associationKind: hosting, keys: [vm, host] }],
    health: {
      dataHall: { state: "Healthy" },
      rows: { [row1]: { state: "Healthy" }, [row2]: { state: "Healthy" } },
      racks: { [hostRack]: { state: "Healthy" } },
      equipment: { [host]: { state: "Healthy" } },
      items: { [host]: { state: "Healthy" } },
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

describe("fromLayoutAndState", () => {
  it("keys the records and builds a new version-0 state", () => {
    const state = fromLayoutAndState(response());
    expect(state.dataHallId).toBe(hallId);
    expect(state.version).toBe(0);
    expect([...state.entities.keys()]).toEqual([host, vm, sw, network]);
    expect([...state.components.keys()]).toEqual([hostPort, vmNic, swPort]);
    expect([...state.links.keys()]).toEqual([cable]);
    expect(state.capabilitySet).toEqual(["hosts"]);
    expect(state.connectionStatus.lastSuccessfulRefresh).toBe(1_000);
  });

  it("places each Equipment item by entity key with its Rack", () => {
    const state = fromLayoutAndState(response());
    expect(state.placements.get(host)).toEqual({
      entityKey: host,
      equipmentKind: "Host_Server",
      firstSlot: 1,
      slotSpan: 1,
      rack: hostRack,
    });
    expect(state.placements.get(vm)?.rack).toBe(vmRack);
    expect(state.placements.get(sw)?.rack).toBe(netRack);
    expect(state.placements.has(network)).toBe(false);
  });

  it("orders the Layout canonically by position", () => {
    const state = fromLayoutAndState(response());
    expect(state.layout.rows.map((row) => row.id)).toEqual([row1, row2]);
    expect(state.layout.rows[0]?.racks.map((rack) => rack.id)).toEqual([hostRack, vmRack]);
  });

  it("indexes Components by entity and Links by both endpoints", () => {
    const state = fromLayoutAndState(response());
    expect(state.componentsByEntity.get(host)).toEqual(new Set([hostPort]));
    expect(state.componentsByEntity.get(vm)).toEqual(new Set([vmNic]));
    expect(state.componentsByEntity.get(sw)).toEqual(new Set([swPort]));
    expect(state.componentsByEntity.has(network)).toBe(false);
    expect(state.linksByComponent.get(hostPort)).toEqual(new Set([cable]));
    expect(state.linksByComponent.get(swPort)).toEqual(new Set([cable]));
    expect(state.linksByComponent.has(vmNic)).toBe(false);
  });

  it("stores each pair relationship once and indexes it in both directions", () => {
    const state = fromLayoutAndState(response());
    expect([...state.pairs.keys()]).toEqual([pairKey(hostingRel)]);
    expect(state.pairsByItem.get(vm)).toEqual([{ kind: hosting, other: host }]);
    expect(state.pairsByItem.get(host)).toEqual([{ kind: hosting, other: vm }]);
    expect(state.pairsByItem.has(sw)).toBe(false);
  });

  it("indexes group memberships both ways and leaves out empty entries", () => {
    const state = fromLayoutAndState(response());
    expect(state.membersByGroup.get(network)).toEqual(new Set([hostPort, vmNic]));
    expect(state.groupsByMember.get(hostPort)).toEqual(new Set([network]));
    expect(state.groupsByMember.get(vmNic)).toEqual(new Set([network]));
    expect(state.groupsByMember.has(swPort)).toBe(false);
    expect(state.membersByGroup.size).toBe(1);
  });

  it("indexes a record listed twice as its last listing gives it", () => {
    const input = response();
    const first = input.components[0];
    if (first === undefined) throw new Error("fixture has no Component");
    input.components.push({ ...first, entityKey: sw, groupEntities: [] });
    const state = fromLayoutAndState(input);
    expect(state.components.get(hostPort)?.entityKey).toBe(sw);
    expect(state.componentsByEntity.get(host)).toBeUndefined();
    expect(state.componentsByEntity.get(sw)).toEqual(new Set([hostPort, swPort]));
    expect(state.groupsByMember.has(hostPort)).toBe(false);
    expect(state.membersByGroup.get(network)).toEqual(new Set([vmNic]));
  });

  it("shares no mutable structure with the response", () => {
    const input = response();
    const before = structuredClone(input);
    const state = fromLayoutAndState(input);
    expect(input).toEqual(before);

    state.layout.rows[0]?.racks[0]?.placements.pop();
    state.layout.rows.pop();
    state.health.items[vm] = { state: "Healthy" };
    state.health.racks[vmRack] = { state: "Healthy" };
    expect(input).toEqual(before);
  });

  it("builds an empty state from an empty Data_Hall", () => {
    const input = response();
    const state = fromLayoutAndState({
      ...input,
      dataHall: { ...input.dataHall, rows: [] },
      entities: [],
      components: [],
      links: [],
      associations: [],
    });
    expect(state.layout.rows).toEqual([]);
    expect(state.placements.size).toBe(0);
    expect(state.pairsByItem.size).toBe(0);
    expect(state.membersByGroup.size).toBe(0);
  });
});

describe("emptyChangeSet", () => {
  it("names nothing", () => {
    const changes = emptyChangeSet();
    expect(changes.associations).toBe(false);
    expect(changes.racks.size + changes.equipment.size + changes.components.size).toBe(0);
    expect(changes.links.size + changes.memberships.size).toBe(0);
  });
});
