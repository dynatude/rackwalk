// Feature: network-topology, Property 15: The simulation generates the configured subnets and virtual networks.
// For all simulation counts within their ranges, with hide-Hosts on or off, and all `compute`
// inputs, the generator produces in each Data_Hall exactly `virtualNetworksPerDataHall` Networks of
// kind virtual network in no single Availability_Zone; where that count is at least 1, exactly
// `subnetsPerZone` Networks of kind subnet in each Availability_Zone, each assigned to one virtual
// network with the subnet counts of any two virtual networks differing by at most one, and where it
// is 0, no subnet; makes each Virtual_Interface of a zone with a subnet a member of exactly one
// subnet of its zone and of that subnet's virtual network besides its VLAN, with the counts of any
// two subnets of a zone differing by at most one; generates no leaf or spine Switch that reports
// `represents`; and reports, of the derived kinds, exactly the items that `deriveVirtualSwitches`
// gives for the generated Networks and Virtual_Interfaces.
//
// **Validates: Requirements 11.25, 11.26, 11.27, 11.28, 2.9**
//
// The counts stay small so that several Regions and zones run fast. The arbitraries generate 0
// virtual networks, 0 subnets, and more subnets per zone than the zone has interfaces. The test
// builds the subnet-to-virtual-network map from the rule "in turn over the Data_Hall's zones in
// order" and checks it against the members and against `deriveVirtualSwitches`.
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  type ComputeEntity,
  NETWORK_STATE,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawLink,
  type Region,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stubRandom } from "../test/support/stub-random.js";
import { NETWORK_COUNTS, NETWORK_FIELDS, NETWORK_KINDS } from "./declaration.js";
import { NETWORK_SIMULATION } from "./simulation.js";
import { deriveVirtualSwitches } from "./virtual-switches.js";

const KIND = NETWORK_STATE.networkKind;

interface Counts {
  readonly vnets: number;
  readonly subnets: number;
  readonly interfaces: number;
  readonly networks: number;
  readonly leaf: number;
  readonly spine: number;
  readonly ports: number;
}

const arbCounts: fc.Arbitrary<Counts> = fc.record({
  vnets: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 4 })),
  // Up to 12 subnets per zone against at most 4 VMs × 2 interfaces, so often more than interfaces.
  subnets: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 12 })),
  interfaces: fc.integer({ min: 0, max: 2 }),
  networks: fc.integer({ min: 0, max: 3 }),
  leaf: fc.integer({ min: 0, max: 2 }),
  spine: fc.integer({ min: 0, max: 2 }),
  ports: fc.integer({ min: 0, max: 2 }),
});

/** Per Region, per zone: the number of Hosts and of VMs. */
const arbPlans = fc.array(
  fc.array(
    fc.record({ hosts: fc.integer({ min: 0, max: 2 }), vms: fc.integer({ min: 0, max: 4 }) }),
    {
      maxLength: 3,
    },
  ),
  { maxLength: 3 },
);

interface Built {
  readonly regions: Region[];
  readonly availabilityZones: AvailabilityZone[];
  readonly entities: ComputeEntity[];
  /** The zones of each Region, in order. */
  readonly zones: Map<string, string[]>;
  /** The zone of each VM. */
  readonly vmZone: Map<ProviderId, string>;
}

function build(plans: readonly (readonly { hosts: number; vms: number }[])[]): Built {
  const built: Built = {
    regions: [],
    availabilityZones: [],
    entities: [],
    zones: new Map(),
    vmZone: new Map(),
  };
  plans.forEach((zonePlans, r) => {
    const region = `r${r}`;
    built.regions.push({ name: region });
    const zones: string[] = [];
    built.zones.set(region, zones);
    zonePlans.forEach((plan, z) => {
      const zone = `${region}-z${z}`;
      zones.push(zone);
      built.availabilityZones.push({ name: zone, region });
      const add = (kind: ComputeEntity["kind"], index: number): ProviderId => {
        const providerId = `${kind}:${zone}:${index}`;
        built.entities.push({ providerId, kind, name: providerId, region, availabilityZone: zone });
        return providerId;
      };
      for (let h = 0; h < plan.hosts; h += 1) {
        add(COMPUTE_KINDS.host, h);
      }
      for (let v = 0; v < plan.vms; v += 1) {
        built.vmZone.set(add(COMPUTE_KINDS.vm, v), zone);
      }
    });
  });
  return built;
}

function spread(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}

function check(built: Built, counts: Counts, hideHosts: boolean, seed: number): void {
  const result = NETWORK_SIMULATION.generate({
    compute: {
      regions: built.regions,
      availabilityZones: built.availabilityZones,
      entities: built.entities,
    },
    counts: {
      [NETWORK_COUNTS.virtualNetworksPerDataHall]: counts.vnets,
      [NETWORK_COUNTS.subnetsPerZone]: counts.subnets,
      [NETWORK_COUNTS.virtualInterfacesPerVm]: counts.interfaces,
      [NETWORK_COUNTS.networksPerZone]: counts.networks,
      [NETWORK_COUNTS.leafSwitchesPerZone]: counts.leaf,
      [NETWORK_COUNTS.spineSwitchesPerDataHall]: counts.spine,
      [NETWORK_COUNTS.networkPortsPerHost]: counts.ports,
    },
    random: stubRandom(seed),
    hideHosts,
  });
  const entities: RawEntity[] = result.entities ?? [];
  const components: RawComponent[] = result.components ?? [];
  const links: RawLink[] = result.links ?? [];

  const networks = entities.filter((entity) => entity.kind === NETWORK_KINDS.network);
  const kindOf = (entity: RawEntity) => entity.fields?.[NETWORK_FIELDS.networkKind];
  const vnets = networks.filter((network) => kindOf(network) === KIND.virtualNetwork);
  const subnets = networks.filter((network) => kindOf(network) === KIND.subnet);
  const byId = new Map(networks.map((network) => [network.providerId, network]));

  // Virtual networks and subnets per Data_Hall and zone, and the assignment in turn.
  const virtualNetworkOf = new Map<ProviderId, ProviderId>();
  for (const [region, zones] of built.zones) {
    const hallVnets = vnets.filter((vnet) => vnet.region === region);
    expect(hallVnets).toHaveLength(counts.vnets);
    for (const vnet of hallVnets) {
      expect(vnet.availabilityZone).toBe("none");
    }
    let turn = 0;
    const perVnet = new Map(hallVnets.map((vnet) => [vnet.providerId, 0]));
    for (const zone of zones) {
      const zoneSubnets = subnets.filter((s) => s.region === region && s.availabilityZone === zone);
      expect(zoneSubnets).toHaveLength(counts.vnets > 0 ? counts.subnets : 0);
      for (const subnet of zoneSubnets) {
        const vnet = hallVnets[turn % hallVnets.length];
        turn += 1;
        if (vnet !== undefined) {
          virtualNetworkOf.set(subnet.providerId, vnet.providerId);
          perVnet.set(vnet.providerId, (perVnet.get(vnet.providerId) ?? 0) + 1);
        }
      }
    }
    expect(spread([...perVnet.values()])).toBeLessThanOrEqual(1);
  }
  // No subnet or virtual network outside the Data_Halls and zones above.
  expect(vnets).toHaveLength(counts.vnets * built.zones.size);
  expect(subnets).toHaveLength(virtualNetworkOf.size);

  // Each Virtual_Interface: one subnet of its zone and that subnet's virtual network, or neither.
  const interfaces = components.filter((c) => c.kind === NETWORK_KINDS.virtualInterface);
  const subnetMembers = new Map(subnets.map((subnet) => [subnet.providerId, 0]));
  for (const vif of interfaces) {
    const zone = built.vmZone.get(vif.entityProviderId);
    const groups = (vif.groupEntities ?? []).map((id) => byId.get(id));
    const inSubnets = groups.filter((g) => g !== undefined && kindOf(g) === KIND.subnet);
    const inVnets = groups.filter((g) => g !== undefined && kindOf(g) === KIND.virtualNetwork);
    const zoneHasSubnet = counts.vnets > 0 && counts.subnets > 0;
    expect(inSubnets).toHaveLength(zoneHasSubnet ? 1 : 0);
    expect(inVnets).toHaveLength(zoneHasSubnet ? 1 : 0);
    const subnet = inSubnets[0];
    if (subnet !== undefined) {
      expect(subnet.availabilityZone).toBe(zone);
      expect(inVnets[0]?.providerId).toBe(virtualNetworkOf.get(subnet.providerId));
      subnetMembers.set(subnet.providerId, (subnetMembers.get(subnet.providerId) ?? 0) + 1);
    }
  }
  for (const zones of built.zones.values()) {
    for (const zone of zones) {
      const zoneCounts = subnets
        .filter((subnet) => subnet.availabilityZone === zone)
        .map((subnet) => subnetMembers.get(subnet.providerId) ?? 0);
      expect(spread(zoneCounts)).toBeLessThanOrEqual(1);
    }
  }

  // The derived items come last and are exactly those of `deriveVirtualSwitches`.
  const derived = deriveVirtualSwitches({ networks, interfaces, virtualNetworkOf });
  const own = {
    entities: entities.slice(0, entities.length - derived.entities.length),
    components: components.slice(0, components.length - derived.components.length),
    links: links.slice(0, links.length - derived.links.length),
  };
  expect(entities.slice(own.entities.length)).toEqual(derived.entities);
  expect(components.slice(own.components.length)).toEqual(derived.components);
  expect(links.slice(own.links.length)).toEqual(derived.links);
  const derivedIds = new Set(
    [...derived.entities, ...derived.components, ...derived.links].map((item) => item.providerId),
  );
  for (const item of [...own.entities, ...own.components, ...own.links]) {
    expect(derivedIds.has(item.providerId)).toBe(false);
  }

  // The generated leaf and spine Switches never report `represents`; with hide-Hosts on, none.
  const ownSwitches = own.entities.filter((entity) => entity.kind === NETWORK_KINDS.switch);
  for (const sw of ownSwitches) {
    expect(sw.fields?.[NETWORK_FIELDS.represents]).toBeUndefined();
  }
  if (hideHosts) {
    expect(ownSwitches).toHaveLength(0);
    expect(own.links).toHaveLength(0);
    for (const component of own.components) {
      expect(component.kind).toBe(NETWORK_KINDS.virtualInterface);
    }
  }
}

describe("Property 15: the simulation generates the configured subnets and virtual networks", () => {
  it("holds for all counts, hide-Hosts on and off, and compute inputs", () => {
    fc.assert(
      fc.property(
        arbPlans,
        arbCounts,
        fc.boolean(),
        fc.integer({ min: 0, max: 2 ** 31 - 1 }),
        (plans, counts, hideHosts, seed) => {
          check(build(plans), counts, hideHosts, seed);
        },
      ),
      { numRuns: 100 },
    );
  });
});
