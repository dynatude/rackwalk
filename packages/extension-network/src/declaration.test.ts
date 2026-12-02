// Unit tests of the Network_Extension's Extension_Declaration (network-topology Req 1 to 4, 6.8,
// 8.1 to 8.8, 9.1 to 9.6, 10.1, 10.8 to 10.11, 11.1, 11.16 to 11.18; design.md, "The
// Extension_Declaration", "The Operations", and "The simulation definition").
import {
  ACTIVITY_FEATURES,
  ACTIVITY_VALUE_FIELDS,
  type ActivityValueField,
  COMPUTE_KINDS,
  type FieldValue,
  type HealthConditionInput,
  type ItemKey,
  NETWORK_STATE,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FAULT_SPEED_MBPS,
  NETWORK_COUNTS,
  NETWORK_DECLARATION,
  NETWORK_EXTENSION_NAME,
  NETWORK_FEATURES,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
  NETWORK_SETTINGS,
  NETWORK_SIGNALS,
  NETWORK_VIEW_LAYER,
  PORT_ERROR_THRESHOLD,
} from "./declaration.js";
import { NETWORK_CONDITIONS } from "./health.js";

const decl = NETWORK_DECLARATION;

function entityKind(name: string) {
  const kind = decl.entityKinds.find((k) => k.name === name);
  if (kind === undefined) {
    throw new Error(`no entity kind ${name}`);
  }
  return kind;
}

function componentKind(name: string) {
  const kind = decl.componentKinds.find((k) => k.name === name);
  if (kind === undefined) {
    throw new Error(`no Component_Kind ${name}`);
  }
  return kind;
}

function operation(name: string) {
  const op = decl.operations.find((o) => o.name === name);
  if (op === undefined) {
    throw new Error(`no Operation ${name}`);
  }
  return op;
}

/** The names of the fields of a kind that carry a mark. */
function marked(
  fields: readonly { name: string; forDisplay?: boolean; searchField?: boolean }[],
  mark: "forDisplay" | "searchField",
): string[] {
  return fields.filter((field) => field[mark] === true).map((field) => field.name);
}

describe("NETWORK_DECLARATION", () => {
  it("is the Network_Extension, enabled by default, with the Network_Layer and no fallback kind (Req 1.1, 1.2, 1.7)", () => {
    expect(NETWORK_EXTENSION_NAME).toBe("Network");
    expect(decl.name).toBe("Network");
    expect(decl.enabledByDefault).toBe(true);
    expect(NETWORK_VIEW_LAYER).toBe("Network");
    expect(decl.viewLayer).toBe("Network");
    expect(decl.fallbackKind).toBeUndefined();
  });

  it("declares the four features with their kinds and Operations, Network_Port in three of them (Req 1.3 to 1.6, 1.8)", () => {
    expect(NETWORK_FEATURES).toEqual({
      interfaces: "network-interfaces",
      cabling: "network-cabling",
      operations: "interface-operations",
      virtualSwitches: "virtual-switches",
    });
    expect(decl.capabilityFeatures).toEqual([
      {
        id: "network-interfaces",
        kinds: ["Network_Port", "Virtual_Interface", "Network", "Network_Membership"],
        operations: [],
      },
      { id: "network-cabling", kinds: ["Switch", "Network_Port", "Network_Cable"], operations: [] },
      {
        id: "interface-operations",
        kinds: [],
        operations: ["Connect_Interface", "Disconnect_Interface"],
      },
      {
        id: "virtual-switches",
        kinds: [
          "Switch",
          "Network_Port",
          "Network_Cable",
          "Virtual_Link",
          "Network_Representation",
        ],
        operations: [],
      },
      // The activity feature of hall-polish Req 26.4.
      { id: "interface-activity", kinds: [], operations: [] },
    ]);
    const withPort = decl.capabilityFeatures.filter((f) =>
      f.kinds.includes(NETWORK_KINDS.networkPort),
    );
    expect(withPort.map((f) => f.id)).toEqual([
      "network-interfaces",
      "network-cabling",
      "virtual-switches",
    ]);
  });

  it("declares the entity kinds Switch and Network with their health inputs (Req 2.1, 2.2, 7.1, 7.8)", () => {
    expect(decl.entityKinds.map((k) => k.name)).toEqual(["Switch", "Network"]);
    expect(entityKind(NETWORK_KINDS.switch).healthInputs).toEqual({
      componentKinds: ["Network_Port"],
      linkKinds: ["Network_Cable"],
    });
    // No memberAssociationKinds: the representing Virtual_Switch is an input too (Req 11.23).
    expect(entityKind(NETWORK_KINDS.network).healthInputs).toEqual({ members: true });
    // A Network is a Group_Entity: no Equipment_Kind represents it.
    expect(decl.equipmentKinds.map((k) => k.entityKind)).toEqual(["Switch"]);
  });

  it("declares Switch_Equipment one slot high in Network_Racks, with the default row placement (Req 2.3, 3.2, 10.1)", () => {
    expect(decl.equipmentKinds).toHaveLength(1);
    const equipment = decl.equipmentKinds[0];
    expect(equipment?.name).toBe("Switch_Equipment");
    expect(equipment?.entityKind).toBe("Switch");
    expect(equipment?.height).toBe(1);
    expect(equipment?.rackKinds).toEqual(["Network_Rack"]);
    expect(equipment?.rowPlacement).toBeUndefined();
    expect(equipment?.appearanceId).toBe("network-switch");
  });

  it("declares the Network_Rack with 40 slots, Switch_Equipment only, placed last in its Row (Req 2.4, 3.1)", () => {
    expect(decl.rackKinds).toHaveLength(1);
    const rack = decl.rackKinds[0];
    expect(rack?.name).toBe("Network_Rack");
    expect(rack?.declaredSlotCount).toBe(40);
    expect(rack?.equipmentKinds).toEqual(["Switch_Equipment"]);
    expect(rack?.position).toBe("last");
    expect(rack?.overviewAppearanceId).toBe("network-rack");
  });

  it("declares the fields of each kind with their value types (Req 2.5, 2.7, 4.2, 4.3, 4.5 to 4.7)", () => {
    const shape = (fields: readonly { name: string; valueType: string }[]) =>
      fields.map(({ name, valueType }) => [name, valueType]);
    expect(shape(entityKind(NETWORK_KINDS.switch).fields)).toEqual([
      ["model", "string"],
      ["managementAddress", "string"],
      ["represents", "string"],
    ]);
    expect(shape(entityKind(NETWORK_KINDS.network).fields)).toEqual([
      ["networkKind", "string"],
      ["vlanId", "number"],
    ]);
    expect(shape(componentKind(NETWORK_KINDS.networkPort).fields)).toEqual([
      ["mac", "string"],
      ["speedMbps", "number"],
      ["linkState", "string"],
      ["administrativeState", "string"],
      ["trafficInBitsPerSecond", "number"],
      ["trafficOutBitsPerSecond", "number"],
    ]);
    expect(shape(componentKind(NETWORK_KINDS.virtualInterface).fields)).toEqual([
      ["mac", "string"],
      ["ipAddresses", "string-list"],
      ["connectionState", "string"],
      ["disconnectMethod", "string"],
      ["trafficInBitsPerSecond", "number"],
      ["trafficOutBitsPerSecond", "number"],
    ]);
    expect(shape(decl.linkKinds[0]?.fields ?? [])).toEqual([["speedMbps", "number"]]);
    expect(Object.values(NETWORK_FIELDS)).toEqual([
      "model",
      "managementAddress",
      "represents",
      "networkKind",
      "vlanId",
      "mac",
      "speedMbps",
      "linkState",
      "administrativeState",
      "ipAddresses",
      "connectionState",
      "disconnectMethod",
      "trafficInBitsPerSecond",
      "trafficOutBitsPerSecond",
    ]);
  });

  it("declares the Health_Signals of each kind and their value sets (Req 2.6, 2.8, 4.2 to 4.6)", () => {
    expect(entityKind(NETWORK_KINDS.switch).healthSignals).toEqual([
      { name: "faultStatus", valueType: "string" },
    ]);
    expect(entityKind(NETWORK_KINDS.network).healthSignals).toEqual([
      { name: "faultStatus", valueType: "string" },
    ]);
    expect(componentKind(NETWORK_KINDS.networkPort).healthSignals).toEqual([
      { name: "linkState", valueType: "string" },
      { name: "administrativeState", valueType: "string" },
      { name: "speed", valueType: "number" },
      { name: "errorRate", valueType: "number" },
    ]);
    expect(componentKind(NETWORK_KINDS.virtualInterface).healthSignals).toEqual([
      { name: "connectionState", valueType: "string" },
      { name: "faultStatus", valueType: "string" },
    ]);
    expect(decl.linkKinds[0]?.healthSignals).toEqual([]);
    expect(NETWORK_SIGNALS).toEqual({
      faultStatus: "faultStatus",
      linkState: "linkState",
      administrativeState: "administrativeState",
      speed: "speed",
      errorRate: "errorRate",
      connectionState: "connectionState",
    });

    // The shared state values that the signals and fields take (design choice 3).
    expect(Object.values(NETWORK_STATE.linkState)).toEqual(["Up", "Down", "Unknown"]);
    expect(Object.values(NETWORK_STATE.administrativeState)).toEqual(["Up", "Down"]);
    expect(Object.values(NETWORK_STATE.connectionState)).toEqual([
      "Connected",
      "Disconnected",
      "Pending",
      "Unknown",
    ]);
    expect(Object.values(NETWORK_STATE.faultStatus)).toEqual(["no-fault", "warning", "fault"]);
    expect(Object.values(NETWORK_STATE.networkKind)).toEqual([
      "VLAN",
      "port group",
      "subnet",
      "virtual network",
      "other",
    ]);
  });

  it("marks the address fields with their text forms (Req 10.11)", () => {
    const forms = [
      ...decl.entityKinds.flatMap((k) => k.fields.map((f) => [k.name, f.name, f.textForm])),
      ...decl.componentKinds.flatMap((k) => k.fields.map((f) => [k.name, f.name, f.textForm])),
      ...decl.linkKinds.flatMap((k) => k.fields.map((f) => [k.name, f.name, f.textForm])),
    ].filter(([, , form]) => form !== undefined);
    expect(forms).toEqual([
      ["Switch", "managementAddress", "ip-address"],
      ["Network_Port", "mac", "mac-address"],
      ["Virtual_Interface", "mac", "mac-address"],
      ["Virtual_Interface", "ipAddresses", "ip-address"],
    ]);
  });

  it("marks the fields for display and as search fields (Req 10.8 to 10.10)", () => {
    expect(marked(componentKind(NETWORK_KINDS.networkPort).fields, "forDisplay")).toEqual([
      "speedMbps",
      "linkState",
    ]);
    expect(marked(componentKind(NETWORK_KINDS.virtualInterface).fields, "forDisplay")).toEqual([
      "ipAddresses",
      "connectionState",
    ]);
    // `represents` is the one display field of a Switch and no search field (Req 10.16).
    expect(marked(entityKind(NETWORK_KINDS.switch).fields, "forDisplay")).toEqual(["represents"]);
    expect(marked(entityKind(NETWORK_KINDS.network).fields, "forDisplay")).toEqual([]);

    expect(marked(componentKind(NETWORK_KINDS.networkPort).fields, "searchField")).toEqual(["mac"]);
    expect(marked(componentKind(NETWORK_KINDS.virtualInterface).fields, "searchField")).toEqual([
      "mac",
      "ipAddresses",
    ]);
    expect(marked(entityKind(NETWORK_KINDS.switch).fields, "searchField")).toEqual([
      "managementAddress",
    ]);
    expect(marked(entityKind(NETWORK_KINDS.network).fields, "searchField")).toEqual(["vlanId"]);
    expect(marked(decl.linkKinds[0]?.fields ?? [], "searchField")).toEqual([]);
  });

  it("declares the Component_Kinds on the rear, counted toward their Equipment, with the Network_Port opt-out (Req 4.1, 4.4, 4.11, 6.1)", () => {
    expect(decl.componentKinds.map((k) => k.name)).toEqual(["Network_Port", "Virtual_Interface"]);

    const port = componentKind(NETWORK_KINDS.networkPort);
    expect(port.equipmentKinds).toEqual([COMPUTE_KINDS.hostServer, "Switch_Equipment"]);
    expect(port.panelFace).toBe("rear");
    expect(port.countsTowardEquipment).toBe(true);
    expect(port.noDataOptOut).toBe(true);
    expect(port.healthInputs).toEqual({ linkKinds: ["Network_Cable"] });

    const vif = componentKind(NETWORK_KINDS.virtualInterface);
    expect(vif.equipmentKinds).toEqual([COMPUTE_KINDS.vmServer]);
    expect(vif.panelFace).toBe("rear");
    expect(vif.countsTowardEquipment).toBe(true);
    expect(vif.noDataOptOut).toBeUndefined();
  });

  it("declares the Network_Cable between Network_Ports through the overhead trays, rated by its ports (Req 4.7, 4.8, 6.12)", () => {
    expect(decl.linkKinds).toHaveLength(2);
    const cable = decl.linkKinds[0];
    expect(cable?.name).toBe("Network_Cable");
    expect(cable?.componentKinds).toEqual(["Network_Port"]);
    expect(cable?.route).toBe("overhead-trays");
    expect(cable?.healthInputs).toEqual({ connectedComponents: true });
  });

  it("declares the Virtual_Link between a Virtual_Interface and a Network_Port, rated by its ends (Req 4.13, 4.14, 6.18)", () => {
    expect(decl.linkKinds[1]).toEqual({
      name: "Virtual_Link",
      componentKinds: ["Virtual_Interface", "Network_Port"],
      route: "overhead-trays",
      fields: [],
      healthSignals: [],
      healthInputs: { connectedComponents: true },
      appearanceId: "virtual-link",
    });
    // Neither Virtual_Link nor Network_Representation has a Topology_Definition entry (Req 9.9).
    expect(decl.topologyEntries.map((e) => e.kind)).toEqual([
      "Switch",
      "Network_Port",
      "Network_Cable",
      "Network_Membership",
    ]);
    expect(decl.topologyEntries[0]?.fields.map((f) => f.name)).toEqual([
      "model",
      "managementAddress",
    ]);
  });

  it("declares Network_Membership as membership in a Network of ports and interfaces (Req 4.9, 4.10)", () => {
    expect(decl.associationKinds).toEqual([
      {
        name: "Network_Membership",
        membershipGroupEntityKind: "Network",
        memberKinds: ["Network_Port", "Virtual_Interface"],
      },
      // Network_Representation: the Virtual_Switch that represents a Network (Req 4.15).
      {
        name: "Network_Representation",
        membershipGroupEntityKind: "Network",
        memberKinds: ["Switch_Equipment"],
      },
    ]);
  });

  it("declares the disconnect-method values disconnect, block, and detach (Req 4.12)", () => {
    expect(NETWORK_STATE.disconnectMethod).toEqual({
      disconnect: "disconnect",
      block: "block",
      detach: "detach",
    });
    const field = componentKind(NETWORK_KINDS.virtualInterface).fields.find(
      (f) => f.name === NETWORK_FIELDS.disconnectMethod,
    );
    expect(field).toEqual({
      name: "disconnectMethod",
      label: "Disconnect method",
      valueType: "string",
    });
  });

  it("declares the Port_Error_Threshold from 0 to 100 with the default 0.1 (Req 6.8)", () => {
    expect(NETWORK_SETTINGS).toEqual({ portErrorThreshold: "portErrorThreshold" });
    expect(PORT_ERROR_THRESHOLD).toEqual({ min: 0, max: 100, default: 0.1 });
    expect(decl.settings).toEqual([{ name: "portErrorThreshold", min: 0, max: 100, default: 0.1 }]);
    const withSetting = decl.healthRules.filter((r) => r.settings !== undefined);
    expect(withSetting.map((r) => [r.id, r.settings])).toEqual([
      ["port-errors", ["portErrorThreshold"]],
      ["port-up", ["portErrorThreshold"]],
    ]);
  });

  it("declares the default Health_Rules of each kind in the design's order (Req 6.2 to 6.16, 7.2 to 7.15)", () => {
    expect(decl.healthRules.map((r) => [r.kinds, r.id, r.condition, r.result])).toEqual([
      [["Network_Port"], "port-admin-down", "portAdminDown", "Healthy"],
      [["Network_Port"], "port-down", "portDown", "Critical"],
      [["Network_Port"], "port-link-unknown", "portLinkUnknown", "Unknown"],
      [["Network_Port"], "port-errors", "portErrors", "Degraded"],
      [["Network_Port"], "port-up", "portUp", "Healthy"],
      [["Network_Port"], "port-derived-critical", "portDerivedCritical", "Critical"],
      [["Network_Port"], "port-derived-unknown", "portDerivedUnknown", "Unknown"],
      [["Network_Port"], "port-derived-healthy", "portDerivedHealthy", "Healthy"],
      [["Virtual_Interface"], "interface-fault", "interfaceFault", "Critical"],
      [["Virtual_Interface"], "interface-healthy", "interfaceHealthy", "Healthy"],
      [["Virtual_Interface"], "interface-unknown", "interfaceUnknown", "Unknown"],
      [["Network_Cable"], "cable-port-down", "cablePortDown", "Critical"],
      [["Network_Cable"], "cable-speed-mismatch", "cableSpeedMismatch", "Degraded"],
      [["Network_Cable"], "cable-healthy", "cableHealthy", "Healthy"],
      [["Network_Cable"], "cable-unknown", "cableUnknown", "Unknown"],
      [["Virtual_Link"], "vlink-critical", "virtualLinkCritical", "Critical"],
      [["Virtual_Link"], "vlink-healthy", "virtualLinkHealthy", "Healthy"],
      [["Virtual_Link"], "vlink-unknown", "virtualLinkUnknown", "Unknown"],
      [["Switch"], "switch-fault", "switchFault", "Critical"],
      [["Switch"], "switch-warning", "switchWarning", "Degraded"],
      [["Switch"], "switch-no-fault", "switchNoFault", "Healthy"],
      [["Switch"], "switch-up", "switchUp", "Healthy"],
      [["Switch"], "switch-down", "switchDown", "Critical"],
      [["Switch"], "switch-unknown", "switchUnknown", "Unknown"],
      [["Network"], "network-fault", "networkFault", "Critical"],
      [["Network"], "network-warning", "networkWarning", "Degraded"],
      [["Network"], "network-no-fault", "networkNoFault", "Healthy"],
      [["Network"], "network-critical", "networkCritical", "Critical"],
      [["Network"], "network-degraded", "networkDegraded", "Degraded"],
      [["Network"], "network-unknown", "networkUnknown", "Unknown"],
      [["Network"], "network-healthy", "networkHealthy", "Healthy"],
    ]);
  });

  describe("the Operations (Req 8.1 to 8.8)", () => {
    it("declares Connect_Interface and Disconnect_Interface on Virtual_Interfaces in the interface-operations feature", () => {
      expect(NETWORK_OPERATIONS).toEqual({
        connect: "Connect_Interface",
        disconnect: "Disconnect_Interface",
      });
      expect(decl.operations.map((o) => [o.name, o.targetKind, o.feature])).toEqual([
        ["Connect_Interface", "Virtual_Interface", "interface-operations"],
        ["Disconnect_Interface", "Virtual_Interface", "interface-operations"],
      ]);
    });

    it("gives each Operation its validity table, valid only while the VM is Running, and the pending value Pending", () => {
      expect(operation(NETWORK_OPERATIONS.connect).validity).toEqual({
        stateField: "connectionState",
        validFrom: ["Disconnected"],
        expectedResult: "Connected",
        entityState: { field: "powerState", validFrom: ["Running"] },
      });
      expect(operation(NETWORK_OPERATIONS.disconnect).validity).toEqual({
        stateField: "connectionState",
        validFrom: ["Connected"],
        expectedResult: "Disconnected",
        entityState: { field: "powerState", validFrom: ["Running"] },
      });
      expect(operation(NETWORK_OPERATIONS.connect).pendingValue).toBe("Pending");
      expect(operation(NETWORK_OPERATIONS.disconnect).pendingValue).toBe("Pending");
    });

    it("makes Disconnect_Interface disruptive without a typed name and Connect_Interface not disruptive", () => {
      const connect = operation(NETWORK_OPERATIONS.connect);
      const disconnect = operation(NETWORK_OPERATIONS.disconnect);
      expect(connect.disruptive).toBe(false);
      expect(connect.requiresTypedName).toBeUndefined();
      expect(disconnect.disruptive).toBe(true);
      expect(disconnect.requiresTypedName).toBe(false);
    });

    it("conflicts with Power_On, Power_Off, Reboot, Suspend, and Resume, not Force_Power_Off", () => {
      for (const op of decl.operations) {
        expect(op.conflictsWith).toEqual(["Power_On", "Power_Off", "Reboot", "Suspend", "Resume"]);
      }
    });

    it("states the impact of each Operation with its placeholders", () => {
      const connect = operation(NETWORK_OPERATIONS.connect).impactStatement ?? "";
      expect(connect).toContain("{groupEntities}");
      expect(connect).toContain("send and receive traffic");
      expect(connect).not.toContain("{target.");

      const disconnect = operation(NETWORK_OPERATIONS.disconnect).impactStatement ?? "";
      expect(disconnect).toContain("{target.ipAddresses}");
      expect(disconnect).toContain("{target.disconnectMethod}");
      expect(disconnect).toContain("{groupEntities}");
      expect(disconnect).toContain("with block, a connection that is already open can continue");
      expect(disconnect).toContain(
        "with detach, the operating system of the VM sees the interface removed",
      );
      // Every placeholder names a declared field of the target, or the group entities.
      const declared = componentKind(NETWORK_KINDS.virtualInterface).fields.map((f) => f.name);
      for (const statement of [connect, disconnect]) {
        for (const [, placeholder] of statement.matchAll(/\{([^}]+)\}/g)) {
          const field = placeholder?.replace(/^target\./, "");
          expect(placeholder === "groupEntities" || declared.includes(field ?? "")).toBe(true);
        }
      }
    });
  });

  it("declares the topology entries with the cloud-adapter-only state fields left out (Req 9.1 to 9.6)", () => {
    expect(decl.topologyEntries).toEqual([
      { kind: "Switch", fields: [{ name: "model" }, { name: "managementAddress" }] },
      { kind: "Network_Port", fields: [{ name: "mac" }, { name: "speedMbps" }] },
      { kind: "Network_Cable", fields: [{ name: "speedMbps" }] },
      { kind: "Network_Membership", fields: [] },
    ]);
    const portEntry = decl.topologyEntries.find((e) => e.kind === NETWORK_KINDS.networkPort);
    const portFields = portEntry?.fields.map((f) => f.name) ?? [];
    expect(portFields).not.toContain("linkState");
    expect(portFields).not.toContain("administrativeState");
    const entryKinds = decl.topologyEntries.map((e) => e.kind);
    expect(entryKinds).not.toContain("Network");
    expect(entryKinds).not.toContain("Virtual_Interface");
  });

  it("names the appearance identifiers of its kinds (Req 10.1)", () => {
    expect(decl.equipmentKinds.map((k) => [k.name, k.appearanceId])).toEqual([
      ["Switch_Equipment", "network-switch"],
    ]);
    expect(decl.rackKinds.map((k) => [k.name, k.overviewAppearanceId])).toEqual([
      ["Network_Rack", "network-rack"],
    ]);
    expect(decl.componentKinds.map((k) => [k.name, k.appearanceId])).toEqual([
      ["Network_Port", "network-port"],
      ["Virtual_Interface", "virtual-interface"],
    ]);
    expect(decl.linkKinds.map((k) => [k.name, k.appearanceId])).toEqual([
      ["Network_Cable", "network-cable"],
      ["Virtual_Link", "virtual-link"],
    ]);
  });

  it("declares the simulation counts with their defaults and ranges (Req 11.1)", () => {
    expect(decl.simulation?.counts).toEqual([
      { name: NETWORK_COUNTS.leafSwitchesPerZone, min: 1, max: 100, default: 2 },
      { name: NETWORK_COUNTS.spineSwitchesPerDataHall, min: 0, max: 16, default: 2 },
      { name: NETWORK_COUNTS.networkPortsPerHost, min: 0, max: 8, default: 2 },
      { name: NETWORK_COUNTS.virtualInterfacesPerVm, min: 0, max: 8, default: 1 },
      { name: NETWORK_COUNTS.networksPerZone, min: 1, max: 1_000, default: 4 },
      { name: NETWORK_COUNTS.percentBlock, min: 0, max: 100, default: 0 },
      { name: NETWORK_COUNTS.percentDetach, min: 0, max: 100, default: 0 },
      { name: NETWORK_COUNTS.virtualNetworksPerDataHall, min: 0, max: 100, default: 1 },
      { name: NETWORK_COUNTS.subnetsPerZone, min: 0, max: 1_000, default: 2 },
    ]);
  });

  it("declares the port-down, cable-speed, and interface faults (Req 11.16 to 11.18)", () => {
    expect(FAULT_SPEED_MBPS).toBe(100);
    expect(decl.simulation?.faults).toEqual([
      {
        kind: "Network_Port",
        degraded: { speed: 100 },
        critical: { linkState: "Down" },
        criticalSpreadsAlong: ["Network_Cable"],
      },
      { kind: "Virtual_Interface", critical: { faultStatus: "fault" } },
    ]);
  });
});

describe("the activity fields of the Network_Extension (hall-polish Req 26.4, 26.16)", () => {
  const TRAFFIC = [
    "trafficInBitsPerSecond",
    "trafficOutBitsPerSecond",
  ] as const satisfies readonly ActivityValueField[];

  it("declares the two traffic fields last on Network_Port and Virtual_Interface, under interface-activity, with no mark", () => {
    for (const kind of [NETWORK_KINDS.networkPort, NETWORK_KINDS.virtualInterface]) {
      const fields = componentKind(kind).fields;
      const feature = "interface-activity";
      expect(fields.slice(-2), kind).toEqual([
        {
          name: "trafficInBitsPerSecond",
          label: "Traffic in (bit/s)",
          valueType: "number",
          feature,
        },
        {
          name: "trafficOutBitsPerSecond",
          label: "Traffic out (bit/s)",
          valueType: "number",
          feature,
        },
      ]);
    }
    expect([NETWORK_FIELDS.trafficInBitsPerSecond, NETWORK_FIELDS.trafficOutBitsPerSecond]).toEqual(
      TRAFFIC,
    );
    // Only Cloud_Adapters report them: no Topology_Definition entry gives them.
    for (const entry of decl.topologyEntries) {
      for (const name of TRAFFIC) {
        expect(entry.fields.map((f) => f.name)).not.toContain(name);
      }
    }
  });

  it("declares interface-activity with no kind and no Operation", () => {
    expect(
      decl.capabilityFeatures.find((f) => f.id === ACTIVITY_FEATURES.interfaceActivity),
    ).toEqual({ id: "interface-activity", kinds: [], operations: [] });
    expect(decl.operations.map((o) => o.feature)).not.toContain(
      ACTIVITY_FEATURES.interfaceActivity,
    );
  });

  it("declares no Health_Signal named as an Activity_Value", () => {
    const signals = [...decl.entityKinds, ...decl.componentKinds, ...decl.linkKinds].flatMap(
      (kind) => kind.healthSignals.map((s) => s.name),
    );
    for (const name of ACTIVITY_VALUE_FIELDS) {
      expect(signals).not.toContain(name);
    }
  });

  it("declares no default Health_Rule whose result changes with an Activity_Value (Req 26.16)", () => {
    const portSignals: Record<string, FieldValue>[] = [];
    for (const linkState of [undefined, "Up", "Down", "Unknown"]) {
      for (const administrativeState of [undefined, "Up", "Down"]) {
        for (const errorRate of [undefined, 0, 5]) {
          portSignals.push({
            ...(linkState === undefined ? {} : { linkState }),
            ...(administrativeState === undefined ? {} : { administrativeState }),
            ...(errorRate === undefined ? {} : { errorRate, speed: 1_000 }),
          });
        }
      }
    }
    const otherSignals: Record<string, FieldValue>[] = [
      {},
      ...["no-fault", "warning", "fault"].map((faultStatus) => ({ faultStatus })),
      ...["Connected", "Disconnected", "Pending", "Unknown"].map((connectionState) => ({
        connectionState,
      })),
      { connectionState: "Connected", faultStatus: "fault" },
    ];
    const owns = [...portSignals, ...otherSignals];
    const relatedSets: HealthConditionInput["related"][] = [
      [],
      [{ key: "r-up" as ItemKey, kind: NETWORK_KINDS.networkPort, signals: portSignals[4] ?? {} }],
      ...[NETWORK_KINDS.networkPort, NETWORK_KINDS.virtualInterface].map((kind) =>
        owns.slice(0, 6).map((signals, index) => ({ key: `r-${index}` as ItemKey, kind, signals })),
      ),
    ];
    const activityVariants: Record<string, FieldValue>[] = [
      { trafficInBitsPerSecond: 0, trafficOutBitsPerSecond: 0 },
      { trafficInBitsPerSecond: 1_000 },
      { trafficInBitsPerSecond: 100_000_000_000, trafficOutBitsPerSecond: 1_000_000 },
    ];
    const settings = { [NETWORK_SETTINGS.portErrorThreshold]: PORT_ERROR_THRESHOLD.default };
    const conditions: Record<string, (input: HealthConditionInput) => boolean> = NETWORK_CONDITIONS;

    for (const rule of decl.healthRules) {
      const evaluate = conditions[rule.condition];
      expect(evaluate, rule.condition).toBeDefined();
      if (evaluate === undefined) continue;
      for (const own of owns) {
        for (const related of relatedSets) {
          const base: HealthConditionInput = { own, fields: {}, related, settings };
          const without = evaluate(base);
          for (const activity of activityVariants) {
            // The Activity_Values as fields, where they arrive, and as signals of the same names,
            // on the item and on its related items.
            expect(evaluate({ ...base, fields: activity }), rule.id).toBe(without);
            expect(evaluate({ ...base, own: { ...own, ...activity } }), rule.id).toBe(without);
            const relatedWith = related.map((r) => ({
              ...r,
              signals: { ...r.signals, ...activity },
            }));
            expect(evaluate({ ...base, related: relatedWith }), rule.id).toBe(without);
          }
        }
      }
      for (const name of rule.settings ?? []) {
        expect(ACTIVITY_VALUE_FIELDS as readonly string[]).not.toContain(name);
      }
    }
  });
});

describe("the Network_Extension's Health_Rule summaries (hall-polish Req 11.17)", () => {
  it("declares a summary of 1 to 80 characters for every default Health_Rule", () => {
    expect(decl.healthRules.length).toBeGreaterThan(0);
    for (const { id, summary } of decl.healthRules) {
      expect(typeof summary, id).toBe("string");
      expect(summary?.length, id).toBeGreaterThanOrEqual(1);
      expect(summary?.length, id).toBeLessThanOrEqual(80);
    }
  });
});
