// Unit tests of the panel content model (hall-view tasks.md, tasks 14.2 and 14.7; Requirement 3,
// criterion 6; Requirement 4, criteria 2 to 6 and 9 to 16; Requirement 5, criterion 30). The
// tooltip content is tested in `tooltip-content.test.ts`.
import {
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type FieldValues,
  type HealthRuleId,
  type KindName,
  type LayoutAndState,
  type LinkKey,
  type RackId,
  type RowId,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { fixedComponent, fixedHallResponse } from "../../test/support/fixed-hall.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  componentDetails,
  equipmentDetails,
  frontPanelContent,
  POWER_INDICATORS,
  POWER_STATES,
  powerStateOf,
  rearPanelContent,
  vmPowerIndicator,
} from "./panel-content.js";

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;
const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const net = "c1:net-1" as EntityKey;
const nic = "c1:vm-1-nic0" as ComponentKey;
const port = "c1:switch-1-p1" as ComponentKey;
const led = "c1:switch-1-led" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;

const NETWORK: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    {
      name: kind("Switch"),
      fields: [
        { name: "model", label: "Model", forDisplay: true },
        { name: "serial", label: "Serial" },
      ],
      features: [feature],
    },
    { name: kind("Network"), fields: [], features: [feature] },
  ],
  equipmentKinds: [{ name: kind("Switch_Equipment"), height: 1, appearanceId: "switch" }],
  rackKinds: [{ name: kind("Network_Rack"), overviewAppearanceId: "net-rack" }],
  componentKinds: [
    {
      name: kind("Network_Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [{ name: "speed", label: "Speed", forDisplay: true }],
      features: [feature],
    },
  ],
  linkKinds: [
    {
      name: kind("Network_Cable"),
      route: "overhead-trays",
      appearanceId: "cable",
      fields: [{ name: "length", label: "Length", forDisplay: true }],
      features: [feature],
    },
  ],
  associationKinds: [],
  viewLayer: "Network",
  operations: [],
};
const DECLS = [COMPUTE_PUBLIC_DECLARATION, NETWORK];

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

function component(
  key: ComponentKey,
  entityKey: EntityKey,
  componentKind: string,
  panelFace: "front" | "rear",
  extra: Partial<WireComponent> = {},
): WireComponent {
  return {
    key,
    providerId: key.slice(3) as WireComponent["providerId"],
    kind: kind(componentKind),
    name: key.slice(3),
    entityKey,
    panelFace,
    healthSignals: [],
    fields: {},
    groupEntities: [],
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
              placements: [placement(host, COMPUTE_KINDS.hostServer, 1)],
            },
            {
              id: "rack-v1" as RackId,
              position: 2,
              rackKind: COMPUTE_KINDS.vmRack,
              slotCount: 40,
              placements: [placement(vm, COMPUTE_KINDS.vmServer, 3)],
            },
            {
              id: "rack-n1" as RackId,
              position: 3,
              rackKind: kind("Network_Rack"),
              slotCount: 40,
              placements: [placement(sw, "Switch_Equipment", 5)],
            },
          ],
        },
      ],
    },
    entities: [
      entity(host, COMPUTE_KINDS.host, { fields: { maintenanceMode: true, cpuUtilization: 42 } }),
      entity(vm, COMPUTE_KINDS.vm, {
        fields: {
          powerState: "Running",
          vcpuCount: 4,
          memoryBytes: 8_589_934_592,
          ipAddresses: ["10.0.0.5"],
          lastPowerChange: 1_000,
        },
      }),
      entity(sw, "Switch", { availabilityZone: "none", fields: { model: "X1", serial: "S9" } }),
      {
        key: net,
        providerId: "net-1" as WireEntity["providerId"],
        kind: kind("Network"),
        name: "net-1",
        region: "region-1",
        healthSignals: [],
        fields: {},
      },
    ],
    components: [
      component(nic, vm, "Network_Port", "rear", { groupEntities: [net] }),
      component(port, sw, "Network_Port", "rear", { fields: { speed: 10 } }),
      component(led, sw, "Network_Port", "front"),
    ],
    links: [
      {
        key: cable,
        providerId: "cable-1" as WireEntity["providerId"],
        kind: kind("Network_Cable"),
        endpoints: [nic, port],
        healthSignals: [],
        fields: { length: 3 },
      },
    ],
    associations: [{ associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vm, host] }],
    health: {
      dataHall: { state: "Healthy" },
      rows: {},
      racks: {},
      equipment: {
        [host]: { state: "Healthy" },
        [vm]: { state: "Healthy" },
        [sw]: {
          state: "Critical",
          reason: {
            determinedBy: port,
            inputs: [{ itemKey: port, signal: "link", value: "down" }],
          },
        },
      },
      items: {
        [port]: {
          state: "Critical",
          reason: {
            rule: "port-down" as HealthRuleId,
            inputs: [{ itemKey: port, signal: "link", value: "down" }],
          },
        },
      },
    } as LayoutAndState["health"],
    capabilitySet: [COMPUTE_FEATURES.hostMaintenance],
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

// A second hall, built on the fixed hall of `test/support/fixed-hall.ts`: a Host with no VMs, a VM
// without a Host, and a Switch in an Availability_Zone with front and rear Components. The health
// is empty, so every item shows Unknown with no Health_State received.
const bareHost = "c1:host-2" as EntityKey;
const bareVm = "c1:vm-2" as EntityKey;
const bareSw = "c1:switch-2" as EntityKey;
const netA = "c1:net-a" as EntityKey;
const netB = "c1:net-b" as EntityKey;
const netMissing = "c1:net-missing" as EntityKey;
const vm2Nic = "c1:vm-2-nic0" as ComponentKey;
const sw2Fan = "c1:switch-2-fan" as ComponentKey;
const sw2P1 = "c1:switch-2-p1" as ComponentKey;
const sw2P2 = "c1:switch-2-p2" as ComponentKey;

function portOn(
  key: ComponentKey,
  entityKey: EntityKey,
  face: "front" | "rear",
  name: string,
  extra: Partial<WireComponent> = {},
): WireComponent {
  return { ...fixedComponent(key, entityKey, face), kind: kind("Network_Port"), name, ...extra };
}

function bareHall(
  options: { capabilitySet?: FeatureId[]; hostFields?: FieldValues; vmFields?: FieldValues } = {},
): DisplayedState {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 40,
            placements: [
              [bareHost, 1, 2],
              [bareVm, 3, 1],
              [bareSw, 4, 2],
            ],
          },
        ],
      },
    ],
    {
      components: [
        portOn(vm2Nic, bareVm, "rear", "nic0", { groupEntities: [netB, netMissing, netA] }),
        portOn(sw2P2, bareSw, "rear", "p2", { fields: { speed: 25 } }),
        portOn(sw2P1, bareSw, "rear", "p1", { fields: { speed: 10 } }),
        portOn(sw2Fan, bareSw, "front", "fan"),
      ],
    },
  );
  const overrides: Record<string, Partial<WireEntity>> = {
    [bareHost]: { kind: COMPUTE_KINDS.host, name: "host-2", fields: options.hostFields ?? {} },
    [bareVm]: {
      kind: COMPUTE_KINDS.vm,
      name: "vm-2",
      fields: options.vmFields ?? { powerState: "Stopped", ipAddresses: "10.0.0.9" },
    },
    [bareSw]: { kind: kind("Switch"), name: "switch-2", fields: { model: "Y2" } },
  };
  return fromLayoutAndState({
    ...response,
    entities: [
      ...response.entities.map((e) => ({ ...e, ...overrides[e.key] })),
      entity(netB, "Network", { name: "bravo" }),
      entity(netA, "Network", { name: "alpha" }),
    ],
    capabilitySet: options.capabilitySet ?? [],
  });
}

describe("panel content", () => {
  const state = hall();

  it("builds the Front_Panel and details of a VM_Server with its Host", () => {
    const front = frontPanelContent(state, vm, DECLS);
    expect(front).toMatchObject({ type: "vm", name: "vm-1", power: POWER_INDICATORS.Running });
    const details = equipmentDetails(state, vm, DECLS);
    expect(details).toMatchObject({
      type: "vm",
      host: { type: "host", key: host, name: "host-1" },
      location: { rack: "rack-v1", firstSlot: 3 },
      vcpuCount: 4,
      ipAddresses: ["10.0.0.5"],
      rearPanelControl: true,
    });
  });

  it("builds a Host_Server's panel with Maintenance_Mode and utilization", () => {
    expect(frontPanelContent(state, host, DECLS)).toMatchObject({
      type: "host",
      vmCount: 1,
      maintenanceMode: "in-maintenance",
    });
    const details = equipmentDetails(state, host, DECLS);
    expect(details).toMatchObject({
      type: "host",
      vmPowerStates: { Running: 1, Stopped: 0 },
      vmHealthStates: { Healthy: 1 },
      utilization: { cpu: 42, memory: undefined },
    });
  });

  it("builds Extension Equipment panels with fields, faces, and the reason", () => {
    const front = frontPanelContent(state, sw, DECLS);
    expect(front).toMatchObject({
      type: "extension",
      health: "Critical",
      displayFields: [{ label: "Model", value: "X1" }],
    });
    expect(front?.components.map((c) => c.key)).toEqual([led]);
    const rear = rearPanelContent(state, sw, DECLS);
    expect(rear?.statusLed).toBe("Critical");
    expect(rear?.components).toMatchObject([{ key: port, displayFields: [{ value: 10 }] }]);
    const details = equipmentDetails(state, sw, DECLS);
    expect(details).toMatchObject({ type: "extension", zone: { type: "no-single-zone" } });
    expect(details?.reason?.determinedByName).toBe("switch-1-p1");
    expect(details?.components).toHaveLength(2);
  });

  it("lists a Component's Group_Entities in its details", () => {
    expect(componentDetails(state, nic, DECLS)?.groupEntities).toEqual([
      { key: net, name: "net-1", kind: "Network" },
    ]);
  });

  it("shows a VM's own Rear_Panel without fields and with its rear Components", () => {
    expect(rearPanelContent(state, vm, DECLS)).toMatchObject({
      entityKind: COMPUTE_KINDS.vm,
      name: "vm-1",
      statusLed: "Healthy",
      displayFields: [],
      components: [{ key: nic, panelFace: "rear" }],
    });
  });

  it("gives a selected Component's details with every declared field and its reason", () => {
    expect(componentDetails(state, port, DECLS)).toMatchObject({
      key: port,
      identifier: "switch-1-p1",
      name: "switch-1-p1",
      componentKind: "Network_Port",
      panelFace: "rear",
      entityKey: sw,
      entityName: "switch-1",
      fields: [{ name: "speed", label: "Speed", value: 10 }],
      health: "Critical",
      reason: { determinedBy: port, rule: "port-down" },
      groupEntities: [],
    });
    expect(componentDetails(state, "c1:nothing" as ComponentKey, DECLS)).toBeUndefined();
  });

  it("returns no content for an entity that the state does not hold", () => {
    const missing = "c1:nothing" as EntityKey;
    expect(frontPanelContent(state, missing, DECLS)).toBeUndefined();
    expect(rearPanelContent(state, missing, DECLS)).toBeUndefined();
    expect(equipmentDetails(state, missing, DECLS)).toBeUndefined();
  });
});

describe("the Power_Indicator", () => {
  it("gives each Power_State a distinct symbol", () => {
    const symbols = POWER_STATES.map((s) => POWER_INDICATORS[s].symbol);
    expect(new Set(symbols).size).toBe(POWER_STATES.length);
    for (const s of POWER_STATES) expect(POWER_INDICATORS[s]).toMatchObject({ state: s, label: s });
  });

  it("shows Unknown for a missing or unrecognized powerState", () => {
    expect(powerStateOf(undefined)).toBe("Unknown");
    expect(powerStateOf("hibernating")).toBe("Unknown");
    expect(powerStateOf(3)).toBe("Unknown");
    for (const s of POWER_STATES) {
      expect(vmPowerIndicator(entity(vm, COMPUTE_KINDS.vm, { fields: { powerState: s } }))).toBe(
        POWER_INDICATORS[s],
      );
    }
  });
});

describe("a VM_Server without a Host", () => {
  const state = bareHall();

  it("shows the Power_Indicator, Health_State, and View_Details on its Front_Panel", () => {
    expect(frontPanelContent(state, bareVm, DECLS)).toMatchObject({
      type: "vm",
      entityKind: COMPUTE_KINDS.vm,
      name: "vm-2",
      health: "Unknown",
      power: POWER_INDICATORS.Stopped,
      components: [],
      offersViewDetails: true,
    });
  });

  it("states in its details that no Host is reported, with unreported values left out", () => {
    const details = equipmentDetails(state, bareVm, DECLS);
    expect(details).toMatchObject({
      type: "vm",
      identifier: "c1:vm-2",
      host: { type: "no-host-reported" },
      availabilityZone: "az-1",
      location: { row: "row-1", rack: "rack-1", firstSlot: 3, slotSpan: 1 },
      health: "Unknown",
      reason: { determinedBy: bareVm, noHealthState: true, text: "vm-2: no Health_State received" },
      ipAddresses: ["10.0.0.9"],
      rearPanelControl: true,
    });
    if (details?.type !== "vm") throw new Error("expected VM details");
    expect(details.vcpuCount).toBeUndefined();
    expect(details.memoryBytes).toBeUndefined();
    expect(details.lastPowerChange).toBeUndefined();
  });

  it("shows Unknown for an unrecognized Power_State", () => {
    const odd = bareHall({ vmFields: { powerState: "hibernating" } });
    expect(frontPanelContent(odd, bareVm, DECLS)).toMatchObject({
      power: POWER_INDICATORS.Unknown,
    });
  });
});

describe("a Host_Server without Host maintenance and utilization", () => {
  it("leaves out the Maintenance_Mode status and utilization and counts no VMs", () => {
    const state = bareHall();
    expect(frontPanelContent(state, bareHost, DECLS)).toMatchObject({
      type: "host",
      name: "host-2",
      health: "Unknown",
      vmCount: 0,
      maintenanceMode: undefined,
      offersViewDetails: true,
    });
    const details = equipmentDetails(state, bareHost, DECLS);
    expect(details).toMatchObject({
      type: "host",
      identifier: "c1:host-2",
      availabilityZone: "az-1",
      location: { row: "row-1", rowPosition: 1, rack: "rack-1", rackPosition: 1, firstSlot: 1 },
      vmCount: 0,
      vmPowerStates: { Running: 0, Stopped: 0, Suspended: 0, Pending: 0, Unknown: 0 },
      vmHealthStates: { Critical: 0, Degraded: 0, Unknown: 0, Healthy: 0 },
      utilization: undefined,
      maintenanceMode: undefined,
      components: [],
      rearPanelControl: false,
    });
  });

  it("shows the Maintenance_Mode status where the Capability_Set includes Host maintenance", () => {
    const capabilitySet = [COMPUTE_FEATURES.hostMaintenance];
    const unreported = bareHall({ capabilitySet });
    expect(frontPanelContent(unreported, bareHost, DECLS)).toMatchObject({
      maintenanceMode: "unknown",
    });
    const off = bareHall({ capabilitySet, hostFields: { maintenanceMode: false } });
    expect(frontPanelContent(off, bareHost, DECLS)).toMatchObject({
      maintenanceMode: "not-in-maintenance",
    });
    expect(equipmentDetails(off, bareHost, DECLS)).toMatchObject({
      maintenanceMode: "not-in-maintenance",
    });
  });

  it("ignores the maintenanceMode field where the Capability_Set lacks Host maintenance", () => {
    const state = bareHall({ hostFields: { maintenanceMode: true } });
    expect(frontPanelContent(state, bareHost, DECLS)).toMatchObject({ maintenanceMode: undefined });
  });

  it("shows memory utilization alone where only that is reported", () => {
    const state = bareHall({ hostFields: { memoryUtilization: 0.5 } });
    expect(equipmentDetails(state, bareHost, DECLS)).toMatchObject({
      utilization: { cpu: undefined, memory: 0.5 },
    });
  });
});

describe("Extension Equipment with front and rear Components", () => {
  const state = bareHall();

  it("shows the front Components on the Front_Panel and the rear ones on the Rear_Panel", () => {
    const front = frontPanelContent(state, bareSw, DECLS);
    expect(front).toMatchObject({
      type: "extension",
      entityKind: "Switch",
      name: "switch-2",
      health: "Unknown",
      displayFields: [{ name: "model", label: "Model", value: "Y2" }],
      offersViewDetails: true,
    });
    expect(front?.components).toMatchObject([{ key: sw2Fan, name: "fan", panelFace: "front" }]);
    const rear = rearPanelContent(state, bareSw, DECLS);
    expect(rear).toMatchObject({
      name: "switch-2",
      statusLed: "Unknown",
      displayFields: [{ label: "Model", value: "Y2" }],
    });
    expect(rear?.components).toEqual([
      {
        key: sw2P1,
        componentKind: "Network_Port",
        name: "p1",
        panelFace: "rear",
        health: "Unknown",
        displayFields: [{ name: "speed", label: "Speed", value: 10 }],
      },
      {
        key: sw2P2,
        componentKind: "Network_Port",
        name: "p2",
        panelFace: "rear",
        health: "Unknown",
        displayFields: [{ name: "speed", label: "Speed", value: 25 }],
      },
    ]);
  });

  it("gives every declared field, the zone, and every Component in the details", () => {
    expect(equipmentDetails(state, bareSw, DECLS)).toEqual({
      type: "extension",
      entityKey: bareSw,
      identifier: "c1:switch-2",
      name: "switch-2",
      entityKind: "Switch",
      location: {
        row: "row-1",
        rowPosition: 1,
        rack: "rack-1",
        rackPosition: 1,
        firstSlot: 4,
        slotSpan: 2,
      },
      health: "Unknown",
      reason: expect.objectContaining({ determinedBy: bareSw, noHealthState: true }),
      zone: { type: "zone", name: "az-1" },
      fields: [
        { name: "model", label: "Model", value: "Y2" },
        { name: "serial", label: "Serial", value: undefined },
      ],
      components: [
        {
          key: sw2Fan,
          name: "fan",
          componentKind: "Network_Port",
          panelFace: "front",
          health: "Unknown",
        },
        {
          key: sw2P1,
          name: "p1",
          componentKind: "Network_Port",
          panelFace: "rear",
          health: "Unknown",
        },
        {
          key: sw2P2,
          name: "p2",
          componentKind: "Network_Port",
          panelFace: "rear",
          health: "Unknown",
        },
      ],
      rearPanelControl: true,
    });
  });
});

describe("a Component's details with its Group_Entities", () => {
  it("lists each held Group_Entity by name with its kind, leaving out one not held", () => {
    const details = componentDetails(bareHall(), vm2Nic, DECLS);
    expect(details).toMatchObject({
      name: "nic0",
      entityKey: bareVm,
      entityName: "vm-2",
      fields: [{ name: "speed", label: "Speed", value: undefined }],
      health: "Unknown",
      reason: { determinedBy: vm2Nic, noHealthState: true },
    });
    expect(details?.groupEntities).toEqual([
      { key: netA, name: "alpha", kind: "Network" },
      { key: netB, name: "bravo", kind: "Network" },
    ]);
  });
});
