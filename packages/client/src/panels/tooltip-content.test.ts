// Unit tests of the tooltip content model (hall-view tasks.md, tasks 14.2 and 14.7; Requirement 3,
// criteria 11, 20, and 21), on the fixed hall of `test/support/fixed-hall.ts`.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type HealthRuleId,
  type KindName,
  type LayoutAndState,
  type LinkKey,
  type WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import {
  GENERIC_PUBLIC_DECLARATION,
  SNAPSHOT,
  storageHallResponse,
  VOLUME,
} from "../../test/support/storage-hall.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { POWER_INDICATORS } from "./panel-content.js";
import {
  componentTooltip,
  equipmentTooltip,
  linkTooltip,
  tooltipContent,
} from "./tooltip-content.js";

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;
const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;
const lonelyVm = "c1:vm-2" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const nic = "c1:vm-1-nic0" as ComponentKey;
const p1 = "c1:switch-1-p1" as ComponentKey;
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
  ],
  equipmentKinds: [{ name: kind("Switch_Equipment"), height: 1, appearanceId: "switch" }],
  rackKinds: [{ name: kind("Network_Rack"), overviewAppearanceId: "net-rack" }],
  componentKinds: [
    {
      name: kind("Network_Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [
        { name: "speed", label: "Speed", forDisplay: true },
        { name: "mtu", label: "MTU" },
      ],
      features: [feature],
    },
  ],
  linkKinds: [
    {
      name: kind("Network_Cable"),
      route: "overhead-trays",
      appearanceId: "cable",
      fields: [
        { name: "length", label: "Length", forDisplay: true },
        { name: "vendor", label: "Vendor" },
      ],
      features: [feature],
    },
  ],
  associationKinds: [],
  viewLayer: "Network",
  operations: [],
};
const DECLS = [COMPUTE_PUBLIC_DECLARATION, NETWORK];

/**
 * A Host running one VM, a VM without a Host, and a Switch made Critical by its port, with a
 * Degraded cable from the VM's interface to the port. The Host has no Health_State entry.
 */
function hall(): DisplayedState {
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
              [host, 1, 1],
              [vm, 2, 1],
              [lonelyVm, 3, 1],
              [sw, 4, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [
        { ...fixedComponent(nic, vm, "rear"), kind: kind("Network_Port"), name: "nic0" },
        {
          ...fixedComponent(p1, sw, "rear"),
          kind: kind("Network_Port"),
          name: "p1",
          fields: { speed: 10, mtu: 9000 },
        },
      ],
      links: [
        {
          ...fixedLink(cable, nic, p1),
          kind: kind("Network_Cable"),
          fields: { length: 3, vendor: "Acme" },
        },
      ],
    },
  );
  const overrides: Record<string, Partial<WireEntity>> = {
    [host]: { kind: COMPUTE_KINDS.host, name: "host-1" },
    [vm]: { kind: COMPUTE_KINDS.vm, name: "vm-1", fields: { powerState: "Running" } },
    [lonelyVm]: { kind: COMPUTE_KINDS.vm, name: "vm-2", fields: { powerState: "Stopped" } },
    [sw]: { kind: kind("Switch"), name: "switch-1", fields: { model: "X1", serial: "S9" } },
  };
  const linkDown = { itemKey: p1, signal: "linkState", value: "Down" };
  return fromLayoutAndState({
    ...response,
    entities: response.entities.map((e) => ({ ...e, ...overrides[e.key] })),
    associations: [{ associationKind: COMPUTE_KINDS.hostingAssociation, keys: [vm, host] }],
    health: {
      ...response.health,
      equipment: {
        [vm]: { state: "Healthy" },
        [lonelyVm]: { state: "Healthy" },
        [sw]: { state: "Critical", reason: { determinedBy: p1, inputs: [linkDown] } },
      },
      items: {
        [nic]: { state: "Healthy" },
        [p1]: {
          state: "Critical",
          reason: { rule: "port-down" as HealthRuleId, inputs: [linkDown] },
        },
        [cable]: {
          state: "Degraded",
          reason: {
            rule: "cable-errors" as HealthRuleId,
            inputs: [{ itemKey: cable, signal: "errors", value: 5 }],
          },
        },
      },
    } as LayoutAndState["health"],
  });
}

describe("Equipment tooltips", () => {
  const state = hall();

  it("shows a VM_Server's kind, name, Health_State, Power_State, and Host", () => {
    expect(equipmentTooltip(state, vm, DECLS)).toEqual({
      type: "equipment",
      entityKey: vm,
      entityKind: COMPUTE_KINDS.vm,
      name: "vm-1",
      health: "Healthy",
      reason: undefined,
      displayFields: [],
      vm: { power: POWER_INDICATORS.Running, host: { type: "host", key: host, name: "host-1" } },
    });
  });

  it("states that no Host is reported for a VM without a Host", () => {
    expect(equipmentTooltip(state, lonelyVm, DECLS)?.vm).toEqual({
      power: POWER_INDICATORS.Stopped,
      host: { type: "no-host-reported" },
    });
  });

  it("gives a Host_Server no VM part and the reason of its Unknown Health_State", () => {
    expect(equipmentTooltip(state, host, DECLS)).toMatchObject({
      entityKind: COMPUTE_KINDS.host,
      name: "host-1",
      health: "Unknown",
      reason: { determinedBy: host, noHealthState: true, text: "host-1: no Health_State received" },
      vm: undefined,
    });
  });

  it("shows Extension Equipment with its reason and only the fields marked for display", () => {
    expect(equipmentTooltip(state, sw, DECLS)).toMatchObject({
      entityKind: "Switch",
      name: "switch-1",
      health: "Critical",
      reason: {
        state: "Critical",
        determinedBy: p1,
        determinedByName: "p1",
        rule: "port-down",
        text: "p1: Health_Rule port-down; linkState = Down",
      },
      displayFields: [{ name: "model", label: "Model", value: "X1" }],
      vm: undefined,
    });
  });
});

describe("Component tooltips", () => {
  const state = hall();

  it("shows the Component_Kind, name, entity name, Health_State with reason, and marked fields", () => {
    expect(componentTooltip(state, p1, DECLS)).toEqual({
      type: "component",
      key: p1,
      componentKind: "Network_Port",
      name: "p1",
      entityKey: sw,
      entityName: "switch-1",
      health: "Critical",
      reason: expect.objectContaining({ determinedBy: p1, rule: "port-down" }),
      displayFields: [{ name: "speed", label: "Speed", value: 10 }],
    });
  });

  it("gives a Healthy Component no reason", () => {
    expect(componentTooltip(state, nic, DECLS)).toMatchObject({
      entityName: "vm-1",
      health: "Healthy",
      reason: undefined,
    });
  });
});

describe("Link tooltips", () => {
  const state = hall();

  it("names both Components with their entities, the Health_State with reason, and marked fields", () => {
    expect(linkTooltip(state, cable, DECLS)).toEqual({
      type: "link",
      key: cable,
      linkKind: "Network_Cable",
      name: "nic0 (vm-1) to p1 (switch-1)",
      endpoints: [
        { componentKey: nic, componentName: "nic0", entityName: "vm-1" },
        { componentKey: p1, componentName: "p1", entityName: "switch-1" },
      ],
      health: "Degraded",
      reason: expect.objectContaining({
        determinedBy: cable,
        rule: "cable-errors",
        text: "nic0 (vm-1) to p1 (switch-1): Health_Rule cable-errors; errors = 5",
      }),
      displayFields: [{ name: "length", label: "Length", value: 3 }],
    });
  });
});

describe("Storage_Equipment tooltips (generic-resources Req 12.7)", () => {
  const state = fromLayoutAndState(storageHallResponse());
  const decls = [GENERIC_PUBLIC_DECLARATION];

  it("shows the provider type of a Storage_Resource as it does for a Generic_Resource", () => {
    expect(equipmentTooltip(state, VOLUME, decls)).toMatchObject({
      entityKind: "Storage_Resource",
      health: "Critical",
      displayFields: [{ name: "providerType", label: "Provider type", value: "ec2:volume" }],
      vm: undefined,
    });
    expect(equipmentTooltip(state, SNAPSHOT, decls)).toMatchObject({
      entityKind: "Generic_Resource",
      displayFields: [{ name: "providerType", label: "Provider type", value: "ec2:snapshot" }],
    });
  });
});

describe("tooltipContent", () => {
  const state = hall();

  it("picks the tooltip by the kind of item the key names", () => {
    expect(tooltipContent(state, vm, DECLS)?.type).toBe("equipment");
    expect(tooltipContent(state, p1, DECLS)?.type).toBe("component");
    expect(tooltipContent(state, cable, DECLS)?.type).toBe("link");
  });

  it("returns undefined for a key that the state does not hold", () => {
    expect(tooltipContent(state, "c1:nothing" as LinkKey, DECLS)).toBeUndefined();
    expect(equipmentTooltip(state, "c1:nothing" as EntityKey, DECLS)).toBeUndefined();
    expect(componentTooltip(state, "c1:nothing" as ComponentKey, DECLS)).toBeUndefined();
  });
});
