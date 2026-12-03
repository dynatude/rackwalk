// Unit tests of the Association_Panel model (hall-view tasks.md, tasks 7.3 and 7.7; Requirement 5,
// criteria 7, 8, 10, 11, 24, and 28).
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type KindName,
  type LayoutAndState,
  type LinkKey,
  type RackId,
  type RowId,
  type WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { buildAssociationPanel } from "./association-panel.js";
import { resolveAssociations, type Selection } from "./associations.js";

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;

const host = "c1:host-1" as EntityKey;
const idleHost = "c1:host-2" as EntityKey;
const vm1 = "c1:vm-1" as EntityKey;
const orphan = "c1:vm-2" as EntityKey;
const net = "c1:net-1" as EntityKey;
const nic = "c1:vm-1-nic0" as ComponentKey;

const NETWORK: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    {
      name: kind("Network"),
      fields: [{ name: "vlanId", label: "VLAN", searchField: true }],
      features: [feature],
    },
  ],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [
    {
      name: kind("Virtual_Interface"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "nic",
      fields: [],
      features: [feature],
    },
  ],
  linkKinds: [],
  associationKinds: [
    {
      name: kind("Network_Membership"),
      membershipGroupEntityKind: kind("Network"),
      features: [feature],
    },
  ],
  viewLayer: "Network",
  operations: [],
};
const DECLS = [COMPUTE_PUBLIC_DECLARATION, NETWORK];
const LAYERS: ReadonlySet<string> = new Set(["Network"]);

function entity(key: EntityKey, entityKind: string, extra: Partial<WireEntity> = {}): WireEntity {
  return {
    key,
    providerId: key.slice(3) as WireEntity["providerId"],
    kind: kind(entityKind),
    name: key.slice(3),
    region: "region-1",
    availabilityZone: "az-1",
    healthSignals: [],
    fields: {},
    ...extra,
  };
}

function hall(): DisplayedState {
  const placement = (entityKey: EntityKey, equipmentKind: string, firstSlot: number) => ({
    entityKey,
    equipmentKind: kind(equipmentKind),
    firstSlot,
    slotSpan: 1,
  });
  const response: LayoutAndState = {
    racksPerRow: 20,
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: [
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: "az-1",
          racks: [
            {
              id: "rack-h1" as RackId,
              position: 1,
              rackKind: COMPUTE_KINDS.hostRack,
              slotCount: 20,
              placements: [
                placement(host, COMPUTE_KINDS.hostServer, 1),
                placement(idleHost, COMPUTE_KINDS.hostServer, 2),
              ],
            },
            {
              id: "rack-v1" as RackId,
              position: 2,
              rackKind: COMPUTE_KINDS.vmRack,
              slotCount: 40,
              placements: [
                placement(vm1, COMPUTE_KINDS.vmServer, 3),
                placement(orphan, COMPUTE_KINDS.vmServer, 4),
              ],
            },
          ],
        },
      ],
    },
    entities: [
      entity(host, COMPUTE_KINDS.host),
      entity(idleHost, COMPUTE_KINDS.host),
      entity(vm1, COMPUTE_KINDS.vm, { fields: { powerState: "Running" } }),
      entity(orphan, COMPUTE_KINDS.vm, { fields: { powerState: "Stopped" } }),
      entity(net, "Network", { fields: { vlanId: 42 } }),
    ],
    components: [
      {
        key: nic,
        providerId: "vm-1-nic0" as WireEntity["providerId"],
        kind: kind("Virtual_Interface"),
        name: "nic0",
        entityKey: vm1,
        panelFace: "rear",
        healthSignals: [],
        fields: {},
        groupEntities: [net],
      },
    ],
    links: [],
    associations: [{ associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vm1, host] }],
    health: {
      dataHall: { state: "Healthy" },
      rows: {},
      racks: {},
      equipment: {
        [vm1]: { state: "Degraded", reason: { inputs: [] } },
        [host]: { state: "Healthy" },
      },
      items: { [net]: { state: "Healthy" }, [nic]: { state: "Healthy" } },
    },
    capabilitySet: [],
    operations: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
  return fromLayoutAndState(response);
}

function panel(state: DisplayedState, selection: Selection) {
  return buildAssociationPanel(
    state,
    selection,
    resolveAssociations(state, selection, LAYERS, DECLS),
    DECLS,
  );
}

describe("buildAssociationPanel", () => {
  it("lists the VMs of a selected Host with their values and Go_To targets", () => {
    const model = panel(hall(), { kind: "item", key: host });
    expect(model.statements).toEqual([]);
    expect(model.groups).toEqual([
      {
        kind: COMPUTE_KINDS.hostingAssociation,
        category: "association",
        entries: [
          {
            type: "equipment",
            key: vm1,
            entityKind: COMPUTE_KINDS.vm,
            name: "vm-1",
            health: "Degraded",
            powerState: "Running",
            location: {
              row: "row-1",
              rowPosition: 1,
              rack: "rack-v1",
              rackPosition: 2,
              firstSlot: 3,
              slotSpan: 1,
            },
            goTo: { equipment: vm1, face: "front" },
          },
        ],
      },
    ]);
  });

  it("states that a Host runs no VMs and that no Host is reported for a VM", () => {
    const state = hall();
    expect(panel(state, { kind: "item", key: idleHost }).statements).toEqual(["host-runs-no-vms"]);
    expect(panel(state, { kind: "item", key: orphan }).statements).toEqual(["no-host-reported"]);
  });

  it("shows a Selected_Group_Entity's header and its members with a rear Go_To target", () => {
    const model = panel(hall(), { kind: "group", key: net });
    expect(model.groupEntity).toEqual({
      key: net,
      identifier: "net-1",
      name: "net-1",
      kind: "Network",
      health: "Healthy",
      reason: undefined,
      fields: [{ name: "vlanId", label: "VLAN", value: 42 }],
    });
    expect(model.groups).toHaveLength(1);
    const entry = model.groups[0]?.entries[0];
    expect(entry).toMatchObject({
      type: "component",
      key: nic,
      componentKind: "Virtual_Interface",
      entityName: "vm-1",
      goTo: { equipment: vm1, face: "rear" },
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Task 7.7: halls built with the shared fixed-hall support
// ---------------------------------------------------------------------------------------------

const hostA = "c1:host-a" as EntityKey;
const vmB = "c1:vm-b" as EntityKey;
const vmC = "c1:vm-c" as EntityKey;

/** A Host in Row 1 (two Rack_Slots high) running two VMs whose VM_Servers sit in Row 2. */
function hostingHall(): DisplayedState {
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [{ id: "rack-h", position: 1, slotCount: 20, placements: [[hostA, 1, 2]] }],
    },
    {
      id: "row-2",
      racks: [
        {
          id: "rack-v",
          position: 1,
          slotCount: 40,
          placements: [
            [vmB, 1, 1],
            [vmC, 2, 1],
          ],
        },
      ],
    },
  ]);
  const kinds: Record<string, KindName> = {
    [hostA]: COMPUTE_KINDS.host,
    [vmB]: COMPUTE_KINDS.vm,
    [vmC]: COMPUTE_KINDS.vm,
  };
  return fromLayoutAndState({
    ...response,
    entities: response.entities.map((e) => ({
      ...e,
      kind: kinds[e.key] ?? e.kind,
      fields: e.key === vmB ? { powerState: "Suspended" } : {},
    })),
    associations: [
      { associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vmB, hostA] },
      { associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vmC, hostA] },
    ],
    health: {
      ...response.health,
      equipment: {
        [hostA]: { state: "Healthy" },
        [vmB]: { state: "Critical", reason: { inputs: [] } },
      },
    },
  });
}

describe("buildAssociationPanel with the Hosting_Association", () => {
  it("lists every VM of a selected Host with name, Power_State, Health_State, and location (5.7)", () => {
    const model = panel(hostingHall(), { kind: "item", key: hostA });
    expect(model.groupEntity).toBeUndefined();
    expect(model.statements).toEqual([]);
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]).toMatchObject({
      kind: COMPUTE_KINDS.hostingAssociation,
      category: "association",
    });
    expect(model.groups[0]?.entries).toEqual([
      {
        type: "equipment",
        key: vmB,
        entityKind: COMPUTE_KINDS.vm,
        name: vmB,
        health: "Critical",
        powerState: "Suspended",
        location: {
          row: "row-2",
          rowPosition: 2,
          rack: "rack-v",
          rackPosition: 1,
          firstSlot: 1,
          slotSpan: 1,
        },
        goTo: { equipment: vmB, face: "front" },
      },
      {
        type: "equipment",
        key: vmC,
        entityKind: COMPUTE_KINDS.vm,
        name: vmC,
        health: "Unknown",
        powerState: "Unknown",
        location: {
          row: "row-2",
          rowPosition: 2,
          rack: "rack-v",
          rackPosition: 1,
          firstSlot: 2,
          slotSpan: 1,
        },
        goTo: { equipment: vmC, face: "front" },
      },
    ]);
  });

  it("shows the Host of a selected VM with its Health_State and Rack_Slots, and no statement (5.8)", () => {
    const model = panel(hostingHall(), { kind: "item", key: vmB });
    expect(model.statements).toEqual([]);
    expect(model.groups).toEqual([
      {
        kind: COMPUTE_KINDS.hostingAssociation,
        category: "association",
        entries: [
          {
            type: "equipment",
            key: hostA,
            entityKind: COMPUTE_KINDS.host,
            name: hostA,
            health: "Healthy",
            powerState: undefined,
            location: {
              row: "row-1",
              rowPosition: 1,
              rack: "rack-h",
              rackPosition: 1,
              firstSlot: 1,
              slotSpan: 2,
            },
            goTo: { equipment: hostA, face: "front" },
          },
        ],
      },
    ]);
  });

  it("makes no statement for no selection or for Equipment that is no Server (5.10, 5.11)", () => {
    const state = hostingHall();
    expect(panel(state, { kind: "none" })).toEqual({
      groupEntity: undefined,
      statements: [],
      groups: [],
    });
    const other = fromLayoutAndState(
      fixedHallResponse([
        {
          id: "row-1",
          racks: [
            { id: "r", position: 1, slotCount: 4, placements: [["c1:x" as EntityKey, 1, 1]] },
          ],
        },
      ]),
    );
    expect(panel(other, { kind: "item", key: "c1:x" as EntityKey }).statements).toEqual([]);
  });
});

const swA = "c1:sw-a" as EntityKey;
const swB = "c1:sw-b" as EntityKey;
const portA = "c1:port-a" as ComponentKey;
const portB = "c1:port-b" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const segment = "c1:seg-1" as EntityKey;

const SEGMENTS: ExtensionDeclarationPublic = {
  name: "Segments",
  entityKinds: [
    {
      name: kind("Segment"),
      fields: [
        { name: "zone", label: "Zone", searchField: false },
        { name: "owner", label: "Owner", searchField: false },
      ],
      features: [feature],
    },
  ],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [
    {
      name: kind("Segment_Membership"),
      membershipGroupEntityKind: kind("Segment"),
      features: [feature],
    },
  ],
  operations: [],
};

/**
 * Two Equipment items in one Row, each with a Port, and a Cable between the Ports. The Segment
 * group entity holds the first Equipment item, its Port, and the Cable as members.
 */
function cabledHall(): DisplayedState {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          { id: "rack-a", position: 1, slotCount: 10, placements: [[swA, 1, 1]] },
          { id: "rack-b", position: 2, slotCount: 10, placements: [[swB, 3, 2]] },
        ],
      },
    ],
    {
      components: [
        { ...fixedComponent(portA, swA, "rear"), groupEntities: [segment] },
        fixedComponent(portB, swB, "front"),
      ],
      links: [{ ...fixedLink(cable, portA, portB), groupEntities: [segment] }],
    },
  );
  return fromLayoutAndState({
    ...response,
    entities: [
      ...response.entities.map((e) => (e.key === swA ? { ...e, groupEntities: [segment] } : e)),
      entity(segment, "Segment", { fields: { zone: "blue" } }),
    ],
    health: {
      ...response.health,
      equipment: { [swA]: { state: "Healthy" } },
      items: {
        [portA]: { state: "Degraded", reason: { inputs: [] } },
        [cable]: { state: "Critical", reason: { inputs: [] } },
        [segment]: { state: "Degraded", reason: { inputs: [] } },
      },
    },
  });
}

function cabledPanel(selection: Selection) {
  const decls = [COMPUTE_PUBLIC_DECLARATION, SEGMENTS];
  const state = cabledHall();
  return buildAssociationPanel(
    state,
    selection,
    resolveAssociations(state, selection, new Set(), decls),
    decls,
  );
}

const portAEntry = {
  type: "component",
  key: portA,
  componentKind: "Port",
  name: portA,
  entityKey: swA,
  entityName: swA,
  health: "Degraded",
  location: {
    row: "row-1",
    rowPosition: 1,
    rack: "rack-a",
    rackPosition: 1,
    firstSlot: 1,
    slotSpan: 1,
  },
  goTo: { equipment: swA, face: "rear" },
} as const;

const portBEntry = {
  type: "component",
  key: portB,
  componentKind: "Port",
  name: portB,
  entityKey: swB,
  entityName: swB,
  health: "Unknown",
  location: {
    row: "row-1",
    rowPosition: 1,
    rack: "rack-b",
    rackPosition: 2,
    firstSlot: 3,
    slotSpan: 2,
  },
  goTo: { equipment: swB, face: "front" },
} as const;

const swAEntry = {
  type: "equipment",
  key: swA,
  entityKind: "Server_Entity",
  name: swA,
  health: "Healthy",
  powerState: undefined,
  location: portAEntry.location,
  goTo: { equipment: swA, face: "front" },
} as const;

describe("buildAssociationPanel with Links and group entities", () => {
  it("lists a selected Link's two Components and their Equipment under its Link_Kind (5.24)", () => {
    const model = cabledPanel({ kind: "item", key: cable });
    expect(model.groupEntity).toBeUndefined();
    expect(model.statements).toEqual([]);
    // The Cable is also a Segment member, so its fellow members come first, under their
    // Association_Kind; the Link_Kind group follows in declaration order.
    expect(model.groups).toEqual([
      { kind: "Segment_Membership", category: "association", entries: [portAEntry, swAEntry] },
      {
        kind: "Cable",
        category: "link",
        entries: [
          portAEntry,
          portBEntry,
          swAEntry,
          {
            ...swAEntry,
            key: swB,
            name: swB,
            health: "Unknown",
            location: portBEntry.location,
            goTo: { equipment: swB, face: "front" },
          },
        ],
      },
    ]);
  });

  it("lists the far end of a Link for a selected Component or Equipment item (5.24)", () => {
    const model = cabledPanel({ kind: "item", key: portB });
    const linkGroup = model.groups.find((g) => g.category === "link");
    expect(linkGroup?.entries).toEqual([portAEntry]);
    const selectedSwitch = cabledPanel({ kind: "item", key: swB });
    expect(selectedSwitch.groups.find((g) => g.category === "link")?.entries).toEqual([
      portAEntry,
      swAEntry,
    ]);
  });

  it("shows a Selected_Group_Entity's header and every member under its Association_Kind (5.28)", () => {
    const model = cabledPanel({ kind: "group", key: segment });
    expect(model.statements).toEqual([]);
    expect(model.groupEntity).toMatchObject({
      key: segment,
      identifier: "seg-1",
      name: "seg-1",
      kind: "Segment",
      health: "Degraded",
      reason: { state: "Degraded", determinedBy: segment, noHealthState: false },
      fields: [
        { name: "zone", label: "Zone", value: "blue" },
        { name: "owner", label: "Owner", value: undefined },
      ],
    });
    expect(model.groups).toEqual([
      {
        kind: "Segment_Membership",
        category: "association",
        entries: [
          {
            type: "link",
            key: cable,
            linkKind: "Cable",
            health: "Critical",
            endpoints: [portAEntry, portBEntry],
          },
          portAEntry,
          swAEntry,
        ],
      },
    ]);
  });
});
