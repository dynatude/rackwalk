import type { ProviderNetwork, RawComponent, RawEntity } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { NETWORK_KINDS } from "./declaration.js";
import {
  accessPortValues,
  deriveVirtualSwitches,
  UPLINK_PORT_VALUES,
  virtualNetworksOf,
} from "./virtual-switches.js";

const network = (id: string, kind: string, zone = "none"): RawEntity => ({
  providerId: id,
  kind: NETWORK_KINDS.network,
  name: id,
  region: "r",
  availabilityZone: zone,
  healthSignals: [],
  fields: { networkKind: kind },
});

const vif = (id: string, groups: string[], connectionState = "Connected"): RawComponent => ({
  providerId: id,
  kind: NETWORK_KINDS.virtualInterface,
  name: `${id}-name`,
  entityProviderId: "vm",
  healthSignals: [],
  fields: { connectionState },
  groupEntities: groups,
});

const ports = (linkState: string, administrativeState: string) => ({
  fields: { linkState, administrativeState },
  healthSignals: [
    { name: "linkState", value: linkState },
    { name: "administrativeState", value: administrativeState },
  ],
});

describe("accessPortValues", () => {
  it.each([
    ["Connected", "Up", "Up"],
    ["Pending", "Up", "Up"],
    ["Disconnected", "Down", "Down"],
    ["Unknown", "Unknown", "Down"],
    [undefined, "Unknown", "Down"],
  ])("maps %s to %s and %s", (state, link, admin) => {
    const values = accessPortValues(state);
    expect(values.fields).toEqual(ports(link, admin).fields);
    expect(values.healthSignals.map((s) => s.value)).toEqual([link, admin]);
  });
});

describe("UPLINK_PORT_VALUES", () => {
  it("is Up and Up without speed", () => {
    expect(UPLINK_PORT_VALUES.fields).toEqual({ linkState: "Up", administrativeState: "Up" });
    expect(UPLINK_PORT_VALUES.healthSignals.map((s) => s.value)).toEqual(["Up", "Up"]);
  });
});

describe("deriveVirtualSwitches", () => {
  it("derives a switch per subnet and virtual network, the access port, link, and uplink", () => {
    const result = deriveVirtualSwitches({
      networks: [
        network("vlan", "VLAN"),
        network("sub", "subnet", "z1"),
        network("vnet", "virtual network"),
      ],
      interfaces: [vif("vif", ["vlan", "sub", "vnet"], "Disconnected")],
      virtualNetworkOf: new Map([["sub", "vnet"]]),
    });
    expect(result.entities.map((e) => [e.providerId, e.availabilityZone, e.fields])).toEqual([
      ["rackwalk-derived:switch:sub", "z1", { represents: "subnet" }],
      ["rackwalk-derived:switch:vnet", "none", { represents: "virtual network" }],
    ]);
    expect(result.components.map((c) => [c.providerId, c.name, c.entityProviderId])).toEqual([
      ["rackwalk-derived:access-port:vif", "vif-name", "rackwalk-derived:switch:sub"],
      ["rackwalk-derived:uplink-port-subnet:sub", "vnet", "rackwalk-derived:switch:sub"],
      ["rackwalk-derived:uplink-port-vnet:sub", "sub", "rackwalk-derived:switch:vnet"],
    ]);
    expect(result.components[0]?.fields).toEqual({
      linkState: "Down",
      administrativeState: "Down",
    });
    expect(result.links.map((l) => [l.kind, l.endpoints])).toEqual([
      [
        "Network_Cable",
        ["rackwalk-derived:uplink-port-subnet:sub", "rackwalk-derived:uplink-port-vnet:sub"],
      ],
      ["Virtual_Link", ["vif", "rackwalk-derived:access-port:vif"]],
    ]);
  });

  it("derives no Virtual_Switch for a VLAN, a port group, or another Network", () => {
    const result = deriveVirtualSwitches({
      networks: [network("a", "VLAN"), network("b", "port group"), network("c", "other")],
      interfaces: [vif("vif", ["a", "b", "c"])],
      virtualNetworkOf: new Map(),
    });
    expect(result).toEqual({ entities: [], components: [], links: [] });
  });

  it("gives no uplink to a subnet whose virtual network is not reported", () => {
    const result = deriveVirtualSwitches({
      networks: [network("sub", "subnet")],
      interfaces: [],
      virtualNetworkOf: new Map([["sub", "missing"]]),
    });
    expect(result.entities.map((e) => e.providerId)).toEqual(["rackwalk-derived:switch:sub"]);
    expect(result.components).toEqual([]);
    expect(result.links).toEqual([]);
  });

  it("gives no access port to a Virtual_Interface without a subnet", () => {
    const result = deriveVirtualSwitches({
      networks: [network("vnet", "virtual network")],
      interfaces: [vif("vif", ["vnet"]), vif("bare", [])],
      virtualNetworkOf: new Map(),
    });
    expect(result.components).toEqual([]);
    expect(result.links).toEqual([]);
  });

  it("puts a Virtual_Interface in two subnets on the first", () => {
    const result = deriveVirtualSwitches({
      networks: [network("s1", "subnet"), network("s2", "subnet")],
      interfaces: [vif("vif", ["s2", "s1"])],
      virtualNetworkOf: new Map(),
    });
    expect(result.components.map((c) => c.entityProviderId)).toEqual([
      "rackwalk-derived:switch:s2",
    ]);
    expect(result.links).toHaveLength(1);
  });
});

describe("virtualNetworksOf", () => {
  it("maps each subnet to its virtual network through idOf", () => {
    const networks: ProviderNetwork[] = [
      { id: "sub-1", name: "s", region: "r", kind: "subnet", virtualNetworkId: "VNET-A" },
      { id: "sub-2", name: "s", region: "r", kind: "subnet" },
      { id: "vnet-a", name: "v", region: "r", kind: "virtual network" },
    ];
    expect([...virtualNetworksOf(networks, (id) => id.toLowerCase())]).toEqual([
      ["sub-1", "vnet-a"],
    ]);
    expect([...virtualNetworksOf(networks)]).toEqual([["sub-1", "VNET-A"]]);
  });
});
