// Feature: network-topology, Property 5: The simulation generates the configured leaf-and-spine network.
// For all simulation counts within their ranges and all `compute` inputs of Regions,
// Availability_Zones, Hosts, and VMs, the generator produces, in each Data_Hall, exactly
// `leafSwitchesPerZone` leaf Switches per Availability_Zone, `spineSwitchesPerDataHall` spine
// Switches, `networkPortsPerHost` Network_Ports per Host, `virtualInterfacesPerVm`
// Virtual_Interfaces per VM, and the non-empty zone Networks up to `networksPerZone`; cables each
// Host port to a leaf-switch port and each leaf Switch to each spine Switch, generating each Switch
// exactly the ports its cables need; reports every generated Network_Port with `linkState` Up,
// `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's, and every generated
// Virtual_Interface with `connectionState` Connected; makes each Virtual_Interface and each Host
// Network_Port a member of exactly one zone Network of kind VLAN with the per-Network counts
// differing by at most one; and gives the Virtual_Interfaces the disconnect methods block and
// detach in the configured percentages and the rest `disconnect`.
//
// **Validates: Requirements 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.11, 11.12, 11.13, 11.14, 11.24**
//
// The counts stay small so that inputs of several Regions and zones run fast; the rules do not
// depend on the size. The arbitraries generate 0 ports per Host, 0 interfaces per VM, 0 spine
// Switches, fewer leaf Switches than ports per Host, more Networks than members, and 0 and 100
// percent often, and the subnet and virtual-network counts of 2026-12-02 (0 included). `hideHosts`
// stays absent (Property 7 covers it). The test reads no structural identifier: it tells leaf and
// spine Switches apart by their Availability_Zone, and the zone of a Network by the zone of its
// members. The checks run over the generator's own items; the trailing items that
// `deriveVirtualSwitches` gives (Property 15 covers them) are checked to be exactly those.
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  type ComputeEntity,
  type ComputeItems,
  NETWORK_STATE,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawHealthSignal,
  type RawLink,
  type Region,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { splitDerived } from "../test/support/simulated-derived.js";
import { stubRandom } from "../test/support/stub-random.js";
import { canonicalIp } from "./addresses.js";
import {
  FAULT_SPEED_MBPS,
  NETWORK_COUNTS,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_SIGNALS,
} from "./declaration.js";
import { NETWORK_SIMULATION } from "./simulation.js";

// ---------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------

interface ZonePlan {
  readonly hosts: number;
  /** One entry per VM: the IP addresses that the VM's fields carry. */
  readonly vms: readonly (readonly string[])[];
}

interface RegionPlan {
  readonly zones: readonly ZonePlan[];
}

const arbZonePlan: fc.Arbitrary<ZonePlan> = fc.record({
  hosts: fc.integer({ min: 0, max: 4 }),
  vms: fc.array(fc.array(fc.oneof(fc.ipV4(), fc.ipV6()), { maxLength: 4 }), { maxLength: 5 }),
});

/** Several Regions, a Region without zones among them, and zones without Hosts or VMs. */
const arbPlans: fc.Arbitrary<RegionPlan[]> = fc.array(
  fc.record({ zones: fc.array(arbZonePlan, { maxLength: 3 }) }),
  { maxLength: 3 },
);

interface Counts {
  readonly leaf: number;
  readonly spine: number;
  readonly ports: number;
  readonly interfaces: number;
  readonly networks: number;
  readonly percentBlock: number;
  readonly percentDetach: number;
  readonly virtualNetworks: number;
  readonly subnets: number;
}

const arbPercent = fc.oneof(fc.constant(0), fc.constant(100), fc.integer({ min: 0, max: 100 }));

const arbCounts: fc.Arbitrary<Counts> = fc.record({
  // Up to 4 leaf Switches against up to 8 ports per Host, so fewer leaves than ports is common.
  leaf: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 4 })),
  spine: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 3 })),
  ports: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 8 })),
  interfaces: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 3 })),
  // Up to 12 Networks per zone, often more than a zone's members.
  networks: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 12 })),
  percentBlock: arbPercent,
  percentDetach: arbPercent,
  virtualNetworks: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 3 })),
  // Up to 20 subnets per zone, often more than a zone's Virtual_Interfaces.
  subnets: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 20 })),
});

// ---------------------------------------------------------------------------------------------
// The compute input and what the test knows of it
// ---------------------------------------------------------------------------------------------

interface ComputeInfo {
  readonly kind: "host" | "vm";
  readonly region: string;
  readonly zone: string;
  /** For a VM: its IP addresses in their canonical text form, each once. */
  readonly ips: readonly string[];
}

interface Built {
  readonly compute: ComputeItems;
  /** The zones of each Region, by Region name. */
  readonly zones: ReadonlyMap<string, readonly string[]>;
  readonly info: ReadonlyMap<ProviderId, ComputeInfo>;
}

function build(plans: readonly RegionPlan[]): Built {
  const regions: Region[] = [];
  const availabilityZones: AvailabilityZone[] = [];
  const entities: ComputeEntity[] = [];
  const zones = new Map<string, string[]>();
  const info = new Map<ProviderId, ComputeInfo>();
  plans.forEach((plan, r) => {
    const region = `r${r}`;
    regions.push({ name: region });
    const regionZones: string[] = [];
    zones.set(region, regionZones);
    plan.zones.forEach((zonePlan, z) => {
      const zone = `${region}-z${z}`;
      regionZones.push(zone);
      availabilityZones.push({ name: zone, region });
      for (let h = 0; h < zonePlan.hosts; h += 1) {
        const providerId = `host:${zone}:${h}`;
        entities.push({
          providerId,
          kind: COMPUTE_KINDS.host,
          name: `${zone}-host-${h}`,
          region,
          availabilityZone: zone,
        });
        info.set(providerId, { kind: "host", region, zone, ips: [] });
      }
      zonePlan.vms.forEach((ipAddresses, v) => {
        const providerId = `vm:${zone}:${v}`;
        // The Simulated_Adapter's `compute` items carry the VM's fields, though `ComputeEntity`
        // does not type them.
        const vm: ComputeEntity & { readonly fields: { ipAddresses: string[] } } = {
          providerId,
          kind: COMPUTE_KINDS.vm,
          name: `${zone}-vm-${v}`,
          region,
          availabilityZone: zone,
          fields: { ipAddresses: [...ipAddresses] },
        };
        entities.push(vm);
        const ips: string[] = [];
        for (const address of ipAddresses) {
          const text = canonicalIp(address);
          if (text !== undefined && !ips.includes(text)) {
            ips.push(text);
          }
        }
        info.set(providerId, { kind: "vm", region, zone, ips });
      });
    });
  });
  return { compute: { regions, availabilityZones, entities }, zones, info };
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

type SignalValue = RawHealthSignal["value"];

function signal(item: { healthSignals: RawHealthSignal[] }, name: string): SignalValue | undefined {
  return item.healthSignals.find((entry) => entry.name === name)?.value;
}

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`missing ${what}`);
  }
  return value;
}

function expectUnique(values: readonly unknown[], what: string): void {
  expect(new Set(values).size, `${what} are unique`).toBe(values.length);
}

/** `max - min` over the counts, where `withZero` adds a Network with no member. */
function spread(counts: readonly number[], withZero: boolean): number {
  const all = withZero ? [...counts, 0] : counts;
  return all.length === 0 ? 0 : Math.max(...all) - Math.min(...all);
}

function countsInput(counts: Counts): Record<string, number> {
  return {
    [NETWORK_COUNTS.leafSwitchesPerZone]: counts.leaf,
    [NETWORK_COUNTS.spineSwitchesPerDataHall]: counts.spine,
    [NETWORK_COUNTS.networkPortsPerHost]: counts.ports,
    [NETWORK_COUNTS.virtualInterfacesPerVm]: counts.interfaces,
    [NETWORK_COUNTS.networksPerZone]: counts.networks,
    [NETWORK_COUNTS.percentBlock]: counts.percentBlock,
    [NETWORK_COUNTS.percentDetach]: counts.percentDetach,
    [NETWORK_COUNTS.virtualNetworksPerDataHall]: counts.virtualNetworks,
    [NETWORK_COUNTS.subnetsPerZone]: counts.subnets,
  };
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

function checkGeneration(built: Built, counts: Counts, seed: number): void {
  const result = NETWORK_SIMULATION.generate({
    compute: built.compute,
    counts: countsInput(counts),
    random: stubRandom(seed),
  });
  // The trailing items are exactly those of `deriveVirtualSwitches`; the rest are the generator's own.
  const parts = splitDerived(result);
  expect(parts.derived).toEqual(parts.expected);
  const entities: RawEntity[] = parts.own.entities;
  const components: RawComponent[] = parts.own.components;
  const links: RawLink[] = parts.own.links;

  // Only the five generated kinds, each item once.
  for (const entity of entities) {
    expect([NETWORK_KINDS.switch, NETWORK_KINDS.network]).toContain(entity.kind);
  }
  for (const component of components) {
    expect([NETWORK_KINDS.networkPort, NETWORK_KINDS.virtualInterface]).toContain(component.kind);
  }
  for (const link of links) {
    expect(link.kind).toBe(NETWORK_KINDS.networkCable);
  }
  expectUnique(
    entities.map((entity) => entity.providerId),
    "entity identifiers",
  );
  expectUnique(
    components.map((component) => component.providerId),
    "component identifiers",
  );
  expectUnique(
    links.map((link) => link.providerId),
    "link identifiers",
  );

  const switches = entities.filter((entity) => entity.kind === NETWORK_KINDS.switch);
  // The membership clauses hold for the Networks of kind VLAN; the subnets and virtual networks are
  // Property 15's.
  const allNetworkIds = new Set(
    entities.filter((entity) => entity.kind === NETWORK_KINDS.network).map((n) => n.providerId),
  );
  const networks = entities.filter(
    (entity) =>
      entity.kind === NETWORK_KINDS.network &&
      entity.fields[NETWORK_FIELDS.networkKind] === NETWORK_STATE.networkKind.vlan,
  );
  const ports = components.filter((component) => component.kind === NETWORK_KINDS.networkPort);
  const interfaces = components.filter(
    (component) => component.kind === NETWORK_KINDS.virtualInterface,
  );
  const switchById = new Map(switches.map((entity) => [entity.providerId, entity]));
  const networkById = new Map(networks.map((entity) => [entity.providerId, entity]));
  const portById = new Map(ports.map((port) => [port.providerId, port]));
  const isLeaf = (entity: RawEntity): boolean => entity.availabilityZone !== "none";

  // Criterion 2: L leaf Switches per zone and S spine Switches per Data_Hall, and no other.
  let expectedSwitches = 0;
  for (const [region, zones] of built.zones) {
    for (const zone of zones) {
      const leaves = switches.filter((s) => s.region === region && s.availabilityZone === zone);
      expect(leaves, `leaf Switches of ${zone}`).toHaveLength(counts.leaf);
    }
    const spines = switches.filter((s) => s.region === region && s.availabilityZone === "none");
    expect(spines, `spine Switches of ${region}`).toHaveLength(counts.spine);
    expectedSwitches += zones.length * counts.leaf + counts.spine;
  }
  expect(switches).toHaveLength(expectedSwitches);

  // Criteria 2 and 3: P Network_Ports per Host and V Virtual_Interfaces per VM; every Network_Port
  // belongs to a Host or a Switch, and every Virtual_Interface to a VM.
  const portsOf = new Map<ProviderId, RawComponent[]>();
  for (const port of ports) {
    const owner = built.info.get(port.entityProviderId);
    expect(owner?.kind === "host" || switchById.has(port.entityProviderId)).toBe(true);
    portsOf.set(port.entityProviderId, [...(portsOf.get(port.entityProviderId) ?? []), port]);
  }
  const interfacesOf = new Map<ProviderId, RawComponent[]>();
  for (const vif of interfaces) {
    expect(built.info.get(vif.entityProviderId)?.kind).toBe("vm");
    interfacesOf.set(vif.entityProviderId, [
      ...(interfacesOf.get(vif.entityProviderId) ?? []),
      vif,
    ]);
  }
  for (const [providerId, entity] of built.info) {
    if (entity.kind === "host") {
      expect(portsOf.get(providerId) ?? [], `ports of ${providerId}`).toHaveLength(counts.ports);
    } else {
      expect(interfacesOf.get(providerId) ?? [], `interfaces of ${providerId}`).toHaveLength(
        counts.interfaces,
      );
    }
  }

  // Criteria 5 to 7: each Network_Port is in exactly one Network_Cable; a cable joins a Host port
  // to a port of a leaf Switch of the Host's zone, or a leaf-switch port to a spine-switch port of
  // the same Data_Hall, with one cable for each leaf and spine pair.
  const cableOf = new Map<ProviderId, RawLink>();
  for (const link of links) {
    for (const end of link.endpoints) {
      expect(portById.has(end), `cable end ${end} is a generated port`).toBe(true);
      expect(cableOf.has(end), `port ${end} is in one cable only`).toBe(false);
      cableOf.set(end, link);
    }
  }
  for (const port of ports) {
    expect(cableOf.has(port.providerId), `port ${port.providerId} is cabled`).toBe(true);
  }
  const uplinkPairs: string[] = [];
  const leafUse = new Map<ProviderId, Map<ProviderId, number>>();
  const hostPortOfLeafPort = new Map<ProviderId, RawComponent>();
  for (const link of links) {
    const [first, second] = link.endpoints.map((end) => must(portById.get(end), end));
    const a = must(first, "first end");
    const b = must(second, "second end");
    const hostEnd = [a, b].find((port) => built.info.has(port.entityProviderId));
    if (hostEnd !== undefined) {
      const switchEnd = hostEnd === a ? b : a;
      const host = must(built.info.get(hostEnd.entityProviderId), "host");
      const leaf = must(switchById.get(switchEnd.entityProviderId), "leaf Switch of a Host cable");
      expect(leaf.region).toBe(host.region);
      expect(leaf.availabilityZone).toBe(host.zone);
      hostPortOfLeafPort.set(switchEnd.providerId, hostEnd);
      const use = leafUse.get(hostEnd.entityProviderId) ?? new Map<ProviderId, number>();
      use.set(leaf.providerId, (use.get(leaf.providerId) ?? 0) + 1);
      leafUse.set(hostEnd.entityProviderId, use);
    } else {
      const ends = [a, b].map((port) => must(switchById.get(port.entityProviderId), "Switch"));
      const leaf = must(
        ends.find((entity) => isLeaf(entity)),
        "leaf end of an uplink",
      );
      const spine = must(
        ends.find((entity) => !isLeaf(entity)),
        "spine end of an uplink",
      );
      expect(leaf.region).toBe(spine.region);
      uplinkPairs.push(`${leaf.providerId}|${spine.providerId}`);
    }
  }
  expectUnique(uplinkPairs, "leaf and spine pairs of the uplinks");
  let expectedUplinks = 0;
  for (const zones of built.zones.values()) {
    expectedUplinks += zones.length * counts.leaf * counts.spine;
  }
  expect(uplinkPairs).toHaveLength(expectedUplinks);
  // The ports of one Host sit on different leaf Switches while there are enough of them.
  const perLeafLimit = Math.ceil(counts.ports / counts.leaf);
  for (const use of leafUse.values()) {
    for (const used of use.values()) {
      expect(used).toBeLessThanOrEqual(perLeafLimit);
    }
  }

  // Criterion 8: every Network_Port Up, administratively Up, error rate 0, at its cable's speed.
  for (const port of ports) {
    const link = must(cableOf.get(port.providerId), "cable");
    const speed = link.fields[NETWORK_FIELDS.speedMbps];
    expect(typeof speed === "number" && speed > FAULT_SPEED_MBPS).toBe(true);
    expect(signal(port, NETWORK_SIGNALS.linkState)).toBe(NETWORK_STATE.linkState.up);
    expect(port.fields[NETWORK_FIELDS.linkState]).toBe(NETWORK_STATE.linkState.up);
    expect(signal(port, NETWORK_SIGNALS.administrativeState)).toBe(
      NETWORK_STATE.administrativeState.up,
    );
    expect(port.fields[NETWORK_FIELDS.administrativeState]).toBe(
      NETWORK_STATE.administrativeState.up,
    );
    expect(signal(port, NETWORK_SIGNALS.errorRate)).toBe(0);
    expect(signal(port, NETWORK_SIGNALS.speed)).toBe(speed);
    expect(port.fields[NETWORK_FIELDS.speedMbps]).toBe(speed);
  }

  // Criterion 9: every Virtual_Interface Connected and without a fault.
  for (const vif of interfaces) {
    expect(signal(vif, NETWORK_SIGNALS.connectionState)).toBe(
      NETWORK_STATE.connectionState.connected,
    );
    expect(vif.fields[NETWORK_FIELDS.connectionState]).toBe(
      NETWORK_STATE.connectionState.connected,
    );
    expect(signal(vif, NETWORK_SIGNALS.faultStatus)).toBe(NETWORK_STATE.faultStatus.noFault);
  }

  // Criterion 11: unique MAC addresses and unique management addresses.
  expectUnique(
    components.map((component) => component.fields[NETWORK_FIELDS.mac]),
    "MAC addresses",
  );
  expectUnique(
    switches.map((entity) => entity.fields[NETWORK_FIELDS.managementAddress]),
    "management addresses",
  );

  // Criterion 12: each IP address of a VM on exactly one of its Virtual_Interfaces, and no other.
  for (const [providerId, entity] of built.info) {
    if (entity.kind !== "vm" || counts.interfaces === 0) {
      continue;
    }
    const placed = (interfacesOf.get(providerId) ?? []).flatMap((vif) => {
      const listed = vif.fields[NETWORK_FIELDS.ipAddresses];
      return Array.isArray(listed) ? listed : [];
    });
    expect([...placed].sort(), `IP addresses of ${providerId}`).toEqual([...entity.ips].sort());
  }

  // Criteria 4 and 13: each Virtual_Interface and Host port a member of exactly one Network of its
  // entity's zone; every reported Network has a member, its zone's Networks number at most N,
  // carry distinct VLAN identifiers from 1 to 4,094, and hold balanced numbers of each member kind.
  const zoneOfNetwork = new Map<ProviderId, string>();
  const vifCount = new Map<ProviderId, number>();
  const portCount = new Map<ProviderId, number>();
  const members = [
    ...interfaces.map((vif) => ({ component: vif, tally: vifCount })),
    ...ports
      .filter((port) => built.info.has(port.entityProviderId))
      .map((port) => ({ component: port, tally: portCount })),
  ];
  for (const { component, tally } of members) {
    for (const id of component.groupEntities ?? []) {
      expect(allNetworkIds.has(id), `Network ${id} is generated`).toBe(true);
    }
    const groups = (component.groupEntities ?? []).filter((id) => networkById.has(id));
    expect(groups, `VLAN Networks of ${component.providerId}`).toHaveLength(1);
    const networkId = must(groups[0], "Network");
    const network = must(networkById.get(networkId), `Network ${networkId}`);
    const owner = must(built.info.get(component.entityProviderId), "owner");
    expect(network.region).toBe(owner.region);
    const zone = zoneOfNetwork.get(networkId) ?? owner.zone;
    expect(zone, `zone of Network ${networkId}`).toBe(owner.zone);
    zoneOfNetwork.set(networkId, owner.zone);
    tally.set(networkId, (tally.get(networkId) ?? 0) + 1);
  }
  for (const network of networks) {
    expect(
      zoneOfNetwork.has(network.providerId),
      `Network ${network.providerId} has a member`,
    ).toBe(true);
  }
  for (const zones of built.zones.values()) {
    for (const zone of zones) {
      const zoneNetworks = networks.filter((n) => zoneOfNetwork.get(n.providerId) === zone);
      expect(zoneNetworks.length).toBeLessThanOrEqual(counts.networks);
      const vlanIds = zoneNetworks.map((n) => n.fields[NETWORK_FIELDS.vlanId]);
      for (const vlanId of vlanIds) {
        expect(typeof vlanId === "number" && Number.isInteger(vlanId)).toBe(true);
        expect(vlanId).toBeGreaterThanOrEqual(1);
        expect(vlanId).toBeLessThanOrEqual(4_094);
      }
      expectUnique(vlanIds, `VLAN identifiers of ${zone}`);
      // Networks left out for having no member count as Networks with 0 of each member kind.
      const leftOut = zoneNetworks.length < counts.networks;
      const ids = zoneNetworks.map((n) => n.providerId);
      const vifs = ids.map((id) => vifCount.get(id) ?? 0);
      const hostPorts = ids.map((id) => portCount.get(id) ?? 0);
      expect(
        spread(vifs, leftOut),
        `Virtual_Interfaces per Network in ${zone}`,
      ).toBeLessThanOrEqual(1);
      expect(spread(hostPorts, leftOut), `Host ports per Network in ${zone}`).toBeLessThanOrEqual(
        1,
      );
      const memberMax = Math.max(
        vifs.reduce((sum, n) => sum + n, 0),
        hostPorts.reduce((sum, n) => sum + n, 0),
      );
      expect(zoneNetworks.length).toBeGreaterThanOrEqual(Math.min(counts.networks, memberMax));
    }
  }

  // Criterion 14: a leaf-switch port cabled to a Host port is in that port's Network; every other
  // switch port is in none.
  for (const port of ports) {
    if (!switchById.has(port.entityProviderId)) {
      continue;
    }
    const hostPort = hostPortOfLeafPort.get(port.providerId);
    if (hostPort === undefined) {
      expect(port.groupEntities ?? [], `Networks of uplink port ${port.providerId}`).toEqual([]);
    } else {
      expect(port.groupEntities ?? []).toEqual(hostPort.groupEntities ?? []);
    }
  }

  // Criterion 24: floor(n·block/100) block, floor(rest·detach/100) detach, the rest disconnect.
  const methods = interfaces.map((vif) => vif.fields[NETWORK_FIELDS.disconnectMethod]);
  const n = methods.length;
  const block = Math.floor((n * counts.percentBlock) / 100);
  const detach = Math.floor(((n - block) * counts.percentDetach) / 100);
  const tally = (method: string): number => methods.filter((value) => value === method).length;
  expect(tally(NETWORK_STATE.disconnectMethod.block)).toBe(block);
  expect(tally(NETWORK_STATE.disconnectMethod.detach)).toBe(detach);
  expect(tally(NETWORK_STATE.disconnectMethod.disconnect)).toBe(n - block - detach);
}

describe("NETWORK_SIMULATION.generate", () => {
  it("Feature: network-topology, Property 5: The simulation generates the configured leaf-and-spine network", () => {
    fc.assert(
      fc.property(
        arbPlans,
        arbCounts,
        fc.integer({ min: 0, max: 2 ** 32 - 1 }),
        (plans, counts, seed) => {
          checkGeneration(build(plans), counts, seed);
        },
      ),
    );
  });
});
