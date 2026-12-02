// The simulation generator of the Network_Extension (design.md, "The simulation definition" and
// design choice 13; Requirement 11, criteria 2 to 15, 19 to 21, and 24; decisions items 31, 33,
// and 45). Pure: no I/O, no `Math.random`, no clock.
//
// The generator builds a leaf-and-spine fabric for each Data_Hall (one per Region) of the
// Cloud_Connection from the Hosts and VMs it receives as `compute` items:
// - Per Availability_Zone: `leafSwitchesPerZone` leaf Switches, reported with the zone, and
//   `networksPerZone` Networks of kind VLAN with distinct VLAN identifiers from 1 to 4,094.
// - Per Data_Hall: `spineSwitchesPerDataHall` spine Switches, reported with the zone "none".
// - Per Host: `networkPortsPerHost` Network_Ports, port k on leaf `(start + k) mod L` of the Host's
//   zone for a random `start`, so the ports of one Host sit on different leaf Switches while the
//   zone has at least as many leaf Switches as the Host has ports, and spread evenly otherwise.
//   Each Host port is cabled to a new port of its leaf Switch.
// - Per leaf Switch: one Network_Cable to each spine Switch of its Data_Hall, between a new port of
//   each. So every Switch has exactly the ports its cables need, one per cable.
// - Per VM: `virtualInterfacesPerVm` Virtual_Interfaces. The VM's IP address with index a goes to
//   interface `a mod V`, so each address is on exactly one interface and no other address is.
// - Memberships: within a zone, the n-th Host port goes to Network `(startP + n) mod N` and the n-th
//   Virtual_Interface to Network `(startV + n) mod N`, for random starts, so the per-Network counts
//   of each differ by at most one. A leaf-switch port cabled to a Host port is a member of that Host
//   port's Network; an uplink port is a member of none. A Network that ends up with no member is
//   left out (decisions item 31).
// - Since 2026-12-02 (Req 11.25 to 11.28): per Data_Hall `virtualNetworksPerDataHall` virtual
//   networks (zone "none"); where there is one, per zone `subnetsPerZone` subnets, given to the
//   virtual networks in turn; each Virtual_Interface of a zone with a subnet joins one subnet by a
//   third rotation (fork `subnets`) and that subnet's virtual network, after its VLAN. Every subnet
//   and virtual network is kept. Last, `deriveVirtualSwitches` adds the Virtual_Switches, their
//   ports, the uplink cables, and the Virtual_Links, also with hide-Hosts on.
//
// Every generated Network_Port reports `linkState` Up, `administrativeState` Up, `errorRate` 0, and
// `speed` equal to its cable's `speedMbps`; every cable speed lies above `FAULT_SPEED_MBPS`, so the
// declared cable fault, which sets one port's speed to it, always shows a speed mismatch
// (Requirement 11, criterion 17). Every Virtual_Interface reports `connectionState` Connected and
// `faultStatus` no-fault, every Switch `faultStatus` no-fault, and every Network no `faultStatus`.
//
// Rules where the requirements leave a choice open:
// - Hidden Hosts. The generator reads the Simulated_Adapter's hide-Hosts setting from
//   `input.hideHosts` (hall-model Req 1.14; absent means off). While it is on, the generator
//   generates no Switch, Network_Port, or Network_Cable, only Virtual_Interfaces, Networks, and
//   their memberships (Requirement 11, criterion 15). While it is off, every Data_Hall gets its
//   Switches and uplinks, also one whose zones hold no Host, or one of a Cloud_Connection with no
//   Host at all (Requirement 11, criteria 2 and 6).
// - Disconnect methods. Over the Virtual_Interfaces of the Cloud_Connection in generation order,
//   interface i takes block where floor((i+1)·p/100) > floor(i·p/100) for p = `percentBlock`, so
//   exactly floor(n·p/100) of n interfaces take block, spread evenly. The others take detach by the
//   same rule over their own order with `percentDetach`, and the rest take disconnect
//   (Requirement 11, criterion 24; decisions item 45).
// - Identifiers are structural, as the Compute_Extension's are (`sim:network:...` from the Region,
//   the zone, the Host or VM, and the position), so they are unique in the Cloud_Connection and stay
//   the same for an unchanged configuration whatever the seed, which keeps the Previous_Layout of the
//   Switch_Equipment. Every other free choice is drawn from `input.random`: the VLAN identifiers,
//   the MAC and management addresses, the Switch models, the cable speeds, the leaf of each Host's
//   first port, and the first Network of each zone's rotations.
// - MAC addresses are locally administered unicast addresses: two random prefix octets and a 32-bit
//   counter plus a random offset, modulo 2^32, so no two generated ports or interfaces share one.
//   Management addresses lie in 100.64.0.0/10: a counter plus a random offset, modulo 2^22, so no
//   two Switches share one. Both go through `addresses.ts`.
// - A VM's IP addresses are read from the VM's `fields.ipAddresses`, which the Simulated_Adapter's
//   `compute` items carry though `ComputeEntity` does not type them; an address that `canonicalIp`
//   rejects is left out, and an address listed twice is placed once.
// - Random sub-streams: the generator's source forks `addresses`, and one source per Region, which
//   forks `spines` and one source per zone, which forks `networks`, `memberships`, `leaves`,
//   `hosts`, and `uplinks`. Forks do not depend on each other's draws.
import {
  COMPUTE_KINDS,
  type ComputeEntity,
  type ComputeItems,
  type ConnectionState,
  NETWORK_STATE,
  type ProviderId,
  type RandomSource,
  type RawComponent,
  type RawEntity,
  type RawHealthSignal,
  type RawLink,
  type SimulatedItemChange,
  type SimulatedOperationTarget,
  type SimulatedRelatedChange,
  type SimulationGenerator,
  type SimulationInput,
  zoneOrRegion,
} from "@rackwalk/contract";
import { canonicalIp, canonicalMac } from "./addresses.js";
import {
  NETWORK_COUNTS,
  NETWORK_DECLARATION,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
  NETWORK_SIGNALS,
} from "./declaration.js";
import {
  accessPortProviderId,
  accessPortValues,
  deriveVirtualSwitches,
} from "./virtual-switches.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/**
 * The speeds, in megabits per second, of a cable between a Host and a leaf Switch. Each is above
 * `FAULT_SPEED_MBPS`, so the simulated cable fault shows a speed mismatch (Requirement 11, criterion 17).
 */
export const HOST_CABLE_SPEEDS_MBPS = [10_000, 25_000] as const;

/** The speeds, in megabits per second, of a cable between a leaf and a spine Switch. */
export const UPLINK_CABLE_SPEEDS_MBPS = [40_000, 100_000] as const;

/** The models of the leaf Switches and the spine Switches. */
const LEAF_MODELS = ["Rackwalk SL-4810", "Rackwalk SL-4825"] as const;
const SPINE_MODELS = ["Rackwalk SS-3240", "Rackwalk SS-32100"] as const;

/** The highest VLAN identifier (Requirement 11, criterion 4). */
const VLAN_MAX = 4_094;

/** The number of values of the MAC counter. */
const MAC_SPAN = 2 ** 32;

/** 100.64.0.0, the first management address, and the size of 100.64.0.0/10. */
const MANAGEMENT_BASE = 100 * 2 ** 24 + 64 * 2 ** 16;
const MANAGEMENT_SPAN = 2 ** 22;

const UP = NETWORK_STATE.linkState.up;
const ADMIN_UP = NETWORK_STATE.administrativeState.up;
const NO_FAULT = NETWORK_STATE.faultStatus.noFault;
const CONNECTED = NETWORK_STATE.connectionState.connected;
const METHODS = NETWORK_STATE.disconnectMethod;

// ---------------------------------------------------------------------------------------------
// Counts and random choices
// ---------------------------------------------------------------------------------------------

/** The counts that the generator reads, as whole numbers. */
interface Counts {
  readonly leafSwitchesPerZone: number;
  readonly spineSwitchesPerDataHall: number;
  readonly networkPortsPerHost: number;
  readonly virtualInterfacesPerVm: number;
  readonly networksPerZone: number;
  readonly percentBlock: number;
  readonly percentDetach: number;
  readonly virtualNetworksPerDataHall: number;
  readonly subnetsPerZone: number;
}

/** The value of one declared count: as given, else the declared default, else 0; whole, from 0. */
function countValue(counts: SimulationInput["counts"], name: string): number {
  const given =
    counts[name] ??
    NETWORK_DECLARATION.simulation?.counts.find((count) => count.name === name)?.default ??
    0;
  return Number.isFinite(given) ? Math.max(0, Math.floor(given)) : 0;
}

function readCounts(counts: SimulationInput["counts"]): Counts {
  const percent = (name: string) => Math.min(100, countValue(counts, name));
  return {
    leafSwitchesPerZone: countValue(counts, NETWORK_COUNTS.leafSwitchesPerZone),
    spineSwitchesPerDataHall: countValue(counts, NETWORK_COUNTS.spineSwitchesPerDataHall),
    networkPortsPerHost: countValue(counts, NETWORK_COUNTS.networkPortsPerHost),
    virtualInterfacesPerVm: countValue(counts, NETWORK_COUNTS.virtualInterfacesPerVm),
    networksPerZone: countValue(counts, NETWORK_COUNTS.networksPerZone),
    percentBlock: percent(NETWORK_COUNTS.percentBlock),
    percentDetach: percent(NETWORK_COUNTS.percentDetach),
    virtualNetworksPerDataHall: countValue(counts, NETWORK_COUNTS.virtualNetworksPerDataHall),
    subnetsPerZone: countValue(counts, NETWORK_COUNTS.subnetsPerZone),
  };
}

function pick<T>(random: RandomSource, items: readonly T[]): T {
  const item = items[random.integer(0, items.length - 1)];
  if (item === undefined) {
    throw new RangeError("pick needs a non-empty list");
  }
  return item;
}

/** `count` distinct VLAN identifiers from 1 to 4,094, by a partial Fisher-Yates shuffle. */
function drawVlanIds(count: number, random: RandomSource): number[] {
  const pool = Array.from({ length: VLAN_MAX }, (_, index) => index + 1);
  const drawn = Math.min(count, VLAN_MAX);
  for (let index = 0; index < drawn; index += 1) {
    const other = random.integer(index, VLAN_MAX - 1);
    const value = pool[other] ?? 0;
    pool[other] = pool[index] ?? 0;
    pool[index] = value;
  }
  return pool.slice(0, drawn);
}

/** Whether position `index` of a sequence is one of the floor(n·percent/100) chosen of n. */
function chosen(index: number, percent: number): boolean {
  return Math.floor(((index + 1) * percent) / 100) > Math.floor((index * percent) / 100);
}

/** The disconnect methods of the Cloud_Connection's Virtual_Interfaces, in generation order. */
class DisconnectMethods {
  readonly #percentBlock: number;
  readonly #percentDetach: number;
  #index = 0;
  #otherIndex = 0;

  constructor(percentBlock: number, percentDetach: number) {
    this.#percentBlock = percentBlock;
    this.#percentDetach = percentDetach;
  }

  next(): string {
    const block = chosen(this.#index, this.#percentBlock);
    this.#index += 1;
    if (block) {
      return METHODS.block;
    }
    const detach = chosen(this.#otherIndex, this.#percentDetach);
    this.#otherIndex += 1;
    return detach ? METHODS.detach : METHODS.disconnect;
  }
}

/** The MAC and management addresses of one Cloud_Connection, each unique in it. */
class AddressPool {
  readonly #macPrefix: readonly [number, number];
  readonly #macOffset: number;
  #macCount = 0;
  readonly #managementOffset: number;
  #managementCount = 0;

  constructor(random: RandomSource) {
    // A locally administered (bit 1) unicast (bit 0 clear) first octet.
    this.#macPrefix = [(random.integer(0, 63) << 2) | 0x02, random.integer(0, 255)];
    this.#macOffset = random.integer(0, MAC_SPAN - 1);
    this.#managementOffset = random.integer(0, MANAGEMENT_SPAN - 1);
  }

  nextMac(): string {
    if (this.#macCount >= MAC_SPAN) {
      throw new RangeError("The simulation needs more MAC addresses than the pool holds");
    }
    const value = (this.#macOffset + this.#macCount) % MAC_SPAN;
    this.#macCount += 1;
    const octets = [
      ...this.#macPrefix,
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    ];
    return canonical(canonicalMac(octets.map(hexOctet).join(":")), "MAC");
  }

  nextManagementAddress(): string {
    if (this.#managementCount >= MANAGEMENT_SPAN) {
      throw new RangeError("The simulation needs more management addresses than the pool holds");
    }
    const value =
      MANAGEMENT_BASE + ((this.#managementOffset + this.#managementCount) % MANAGEMENT_SPAN);
    this.#managementCount += 1;
    const dotted = [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
    return canonical(canonicalIp(dotted.join(".")), "management");
  }
}

function hexOctet(octet: number): string {
  return octet.toString(16).padStart(2, "0");
}

function canonical(address: string | undefined, what: string): string {
  if (address === undefined) {
    throw new RangeError(`The simulation formed an invalid ${what} address`);
  }
  return address;
}

// ---------------------------------------------------------------------------------------------
// Data_Halls, zones, Hosts, and VMs
// ---------------------------------------------------------------------------------------------

interface Hall {
  readonly region: string;
  /** The Availability_Zones of the Region, configured ones first, then those only entities name. */
  readonly zones: readonly string[];
}

/** The Availability_Zone of a Host or VM; one named after the Region where it reports none. */
function zoneOf(entity: ComputeEntity): string {
  const zone = entity.availabilityZone;
  return zoneOrRegion(entity.region, zone === "none" ? undefined : zone);
}

function zoneKey(region: string, zone: string): string {
  return JSON.stringify([region, zone]);
}

function hallsOf(compute: ComputeItems): Hall[] {
  const zonesByRegion = new Map<string, Set<string>>();
  const zonesOf = (region: string): Set<string> => {
    let zones = zonesByRegion.get(region);
    if (zones === undefined) {
      zones = new Set();
      zonesByRegion.set(region, zones);
    }
    return zones;
  };
  for (const region of compute.regions) {
    zonesOf(region.name);
  }
  for (const zone of compute.availabilityZones) {
    zonesOf(zone.region).add(zone.name);
  }
  for (const entity of compute.entities) {
    if (entity.kind === COMPUTE_KINDS.host || entity.kind === COMPUTE_KINDS.vm) {
      zonesOf(entity.region).add(zoneOf(entity));
    }
  }
  return [...zonesByRegion].map(([region, zones]) => ({ region, zones: [...zones] }));
}

/** The Hosts or the VMs of `compute`, by zone key, in their order. */
function byZone(compute: ComputeItems, kind: string): Map<string, ComputeEntity[]> {
  const result = new Map<string, ComputeEntity[]>();
  for (const entity of compute.entities) {
    if (entity.kind !== kind) {
      continue;
    }
    const key = zoneKey(entity.region, zoneOf(entity));
    const list = result.get(key) ?? [];
    list.push(entity);
    result.set(key, list);
  }
  return result;
}

/**
 * The IP addresses of a VM in their text form, each once. The Simulated_Adapter passes each VM
 * with its fields, though `ComputeEntity` does not type them.
 */
function vmIpAddresses(vm: ComputeEntity): string[] {
  if (!("fields" in vm)) {
    return [];
  }
  const fields: unknown = vm.fields;
  if (typeof fields !== "object" || fields === null || !("ipAddresses" in fields)) {
    return [];
  }
  const listed: unknown = fields.ipAddresses;
  if (!Array.isArray(listed)) {
    return [];
  }
  const addresses: string[] = [];
  for (const address of listed) {
    const text = typeof address === "string" ? canonicalIp(address) : undefined;
    if (text !== undefined && !addresses.includes(text)) {
      addresses.push(text);
    }
  }
  return addresses;
}

// ---------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------

/** A generated Switch and the ports that its cables have needed so far. */
interface SwitchPlan {
  readonly entity: RawEntity;
  readonly ports: RawComponent[];
}

/** A Network of one zone and its number of Host-port and Virtual_Interface members. */
interface NetworkPlan {
  readonly entity: RawEntity;
  members: number;
}

function networkPort(
  providerId: ProviderId,
  name: string,
  entityProviderId: ProviderId,
  mac: string,
  speed: number,
  network: ProviderId | undefined,
): RawComponent {
  return {
    providerId,
    kind: NETWORK_KINDS.networkPort,
    name,
    entityProviderId,
    healthSignals: [
      { name: NETWORK_SIGNALS.linkState, value: UP },
      { name: NETWORK_SIGNALS.administrativeState, value: ADMIN_UP },
      { name: NETWORK_SIGNALS.speed, value: speed },
      { name: NETWORK_SIGNALS.errorRate, value: 0 },
    ],
    fields: {
      [NETWORK_FIELDS.mac]: mac,
      [NETWORK_FIELDS.speedMbps]: speed,
      [NETWORK_FIELDS.linkState]: UP,
      [NETWORK_FIELDS.administrativeState]: ADMIN_UP,
    },
    ...(network === undefined ? {} : { groupEntities: [network] }),
  };
}

function switchPlan(
  providerId: ProviderId,
  name: string,
  region: string,
  availabilityZone: string,
  model: string,
  managementAddress: string,
): SwitchPlan {
  return {
    entity: {
      providerId,
      kind: NETWORK_KINDS.switch,
      name,
      region,
      availabilityZone,
      healthSignals: [{ name: NETWORK_SIGNALS.faultStatus, value: NO_FAULT }],
      fields: {
        [NETWORK_FIELDS.model]: model,
        [NETWORK_FIELDS.managementAddress]: managementAddress,
      },
    },
    ports: [],
  };
}

/** A new port of `plan` for one cable of the given speed. */
function addSwitchPort(
  plan: SwitchPlan,
  mac: string,
  speed: number,
  network: ProviderId | undefined,
): RawComponent {
  const number = plan.ports.length + 1;
  const port = networkPort(
    `${plan.entity.providerId}:port:${number}`,
    `Ethernet1/${number}`,
    plan.entity.providerId,
    mac,
    speed,
    network,
  );
  plan.ports.push(port);
  return port;
}

/** The Network_Cable between two ports; its identifier extends that of its first port. */
function cable(first: RawComponent, second: RawComponent, speed: number): RawLink {
  return {
    providerId: `${first.providerId}:cable`,
    kind: NETWORK_KINDS.networkCable,
    endpoints: [first.providerId, second.providerId],
    healthSignals: [],
    fields: { [NETWORK_FIELDS.speedMbps]: speed },
  };
}

function virtualInterface(
  vm: ComputeEntity,
  index: number,
  mac: string,
  ipAddresses: string[],
  disconnectMethod: string,
  networks: readonly ProviderId[],
): RawComponent {
  return {
    providerId: `sim:network:vif:${vm.providerId}:${index}`,
    kind: NETWORK_KINDS.virtualInterface,
    name: `eth${index}`,
    entityProviderId: vm.providerId,
    healthSignals: [
      { name: NETWORK_SIGNALS.connectionState, value: CONNECTED },
      { name: NETWORK_SIGNALS.faultStatus, value: NO_FAULT },
    ],
    fields: {
      [NETWORK_FIELDS.mac]: mac,
      [NETWORK_FIELDS.ipAddresses]: ipAddresses,
      [NETWORK_FIELDS.connectionState]: CONNECTED,
      [NETWORK_FIELDS.disconnectMethod]: disconnectMethod,
    },
    ...(networks.length === 0 ? {} : { groupEntities: [...networks] }),
  };
}

/** A Network of kind subnet or virtual network; zone `none` for a virtual network (Req 11.25, 11.26). */
function subnetOrVnet(
  providerId: ProviderId,
  name: string,
  region: string,
  availabilityZone: string,
  networkKind: string,
): NetworkPlan {
  return {
    entity: {
      providerId,
      kind: NETWORK_KINDS.network,
      name,
      region,
      availabilityZone,
      healthSignals: [],
      fields: { [NETWORK_FIELDS.networkKind]: networkKind },
    },
    members: 0,
  };
}

/** The Networks of one zone, before those without members are left out. */
function zoneNetworks(
  region: string,
  zone: string,
  count: number,
  random: RandomSource,
): NetworkPlan[] {
  return drawVlanIds(count, random).map((vlanId, index) => ({
    entity: {
      providerId: `sim:network:network:${region}:${zone}:${index}`,
      kind: NETWORK_KINDS.network,
      name: `${zone}-vlan-${vlanId}`,
      region,
      healthSignals: [],
      fields: {
        [NETWORK_FIELDS.networkKind]: NETWORK_STATE.networkKind.vlan,
        [NETWORK_FIELDS.vlanId]: vlanId,
      },
    },
    members: 0,
  }));
}

/** Gives the n-th member of a rotation its Network: `(start + n) mod N`, counting the member. */
class Rotation {
  readonly #networks: readonly NetworkPlan[];
  readonly #start: number;
  #next = 0;

  constructor(networks: readonly NetworkPlan[], random: RandomSource) {
    this.#networks = networks;
    this.#start = networks.length === 0 ? 0 : random.integer(0, networks.length - 1);
  }

  next(): ProviderId | undefined {
    const network = this.#networks[(this.#start + this.#next) % this.#networks.length];
    this.#next += 1;
    if (network === undefined) {
      return undefined;
    }
    network.members += 1;
    return network.entity.providerId;
  }
}

// ---------------------------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------------------------

interface Output {
  readonly entities: RawEntity[];
  readonly components: RawComponent[];
  readonly links: RawLink[];
}

/** What one Data_Hall's generation shares across its zones. */
interface HallContext {
  readonly hall: Hall;
  readonly counts: Counts;
  readonly cabling: boolean;
  readonly random: RandomSource;
  readonly addresses: AddressPool;
  readonly methods: DisconnectMethods;
  readonly hosts: ReadonlyMap<string, ComputeEntity[]>;
  readonly vms: ReadonlyMap<string, ComputeEntity[]>;
  readonly spines: readonly SwitchPlan[];
  /** The virtual networks of the Data_Hall (Req 11.25). */
  readonly virtualNetworks: readonly NetworkPlan[];
  /** The number of subnets of the Data_Hall generated so far, which picks each one's virtual network. */
  readonly subnetCount: { value: number };
  /** From each generated subnet to its virtual network, for `deriveVirtualSwitches`. */
  readonly virtualNetworkOf: Map<ProviderId, ProviderId>;
  readonly output: Output;
}

function generateZone(context: HallContext, zone: string): void {
  const { hall, counts, addresses, output } = context;
  const key = zoneKey(hall.region, zone);
  const zoneRandom = context.random.fork(`zone:${zone}`);
  const networks = zoneNetworks(
    hall.region,
    zone,
    counts.networksPerZone,
    zoneRandom.fork("networks"),
  );
  const memberships = zoneRandom.fork("memberships");
  const portNetworks = new Rotation(networks, memberships);
  const interfaceNetworks = new Rotation(networks, memberships);

  // Subnets, only where the Data_Hall has a virtual network, each given to the virtual networks
  // in turn over the Data_Hall (Req 11.26).
  const subnets: NetworkPlan[] = [];
  if (context.virtualNetworks.length > 0) {
    for (let index = 0; index < counts.subnetsPerZone; index += 1) {
      const subnet = subnetOrVnet(
        `sim:network:subnet:${hall.region}:${zone}:${index}`,
        `${zone}-subnet-${index + 1}`,
        hall.region,
        zone,
        NETWORK_STATE.networkKind.subnet,
      );
      const vnet =
        context.virtualNetworks[context.subnetCount.value % context.virtualNetworks.length];
      context.subnetCount.value += 1;
      if (vnet !== undefined) {
        context.virtualNetworkOf.set(subnet.entity.providerId, vnet.entity.providerId);
      }
      subnets.push(subnet);
    }
  }
  const interfaceSubnets =
    subnets.length === 0 ? undefined : new Rotation(subnets, zoneRandom.fork("subnets"));

  const leaves: SwitchPlan[] = [];
  if (context.cabling) {
    const leafRandom = zoneRandom.fork("leaves");
    for (let index = 0; index < counts.leafSwitchesPerZone; index += 1) {
      leaves.push(
        switchPlan(
          `sim:network:switch:${hall.region}:${zone}:leaf:${index}`,
          `${zone}-leaf-${index + 1}`,
          hall.region,
          zone,
          pick(leafRandom, LEAF_MODELS),
          addresses.nextManagementAddress(),
        ),
      );
    }

    // Host ports, each cabled to a new port of a leaf Switch of the Host's zone.
    const hostRandom = zoneRandom.fork("hosts");
    for (const host of context.hosts.get(key) ?? []) {
      if (leaves.length === 0) {
        break;
      }
      const start = hostRandom.integer(0, leaves.length - 1);
      for (let index = 0; index < counts.networkPortsPerHost; index += 1) {
        const leaf = leaves[(start + index) % leaves.length];
        if (leaf === undefined) {
          continue;
        }
        const speed = pick(hostRandom, HOST_CABLE_SPEEDS_MBPS);
        const network = portNetworks.next();
        const hostPort = networkPort(
          `sim:network:port:${host.providerId}:${index}`,
          `eth${index}`,
          host.providerId,
          addresses.nextMac(),
          speed,
          network,
        );
        const leafPort = addSwitchPort(leaf, addresses.nextMac(), speed, network);
        output.components.push(hostPort);
        output.links.push(cable(hostPort, leafPort, speed));
      }
    }

    // One uplink from each leaf Switch to each spine Switch of the Data_Hall.
    const uplinkRandom = zoneRandom.fork("uplinks");
    for (const leaf of leaves) {
      for (const spine of context.spines) {
        const speed = pick(uplinkRandom, UPLINK_CABLE_SPEEDS_MBPS);
        const leafPort = addSwitchPort(leaf, addresses.nextMac(), speed, undefined);
        const spinePort = addSwitchPort(spine, addresses.nextMac(), speed, undefined);
        output.links.push(cable(leafPort, spinePort, speed));
      }
    }
  }

  // Virtual_Interfaces, with the VM's IP addresses spread one per interface.
  const perVm = counts.virtualInterfacesPerVm;
  for (const vm of context.vms.get(key) ?? []) {
    const ipAddresses = vmIpAddresses(vm);
    for (let index = 0; index < perVm; index += 1) {
      const vlan = interfaceNetworks.next();
      const subnet = interfaceSubnets?.next();
      const vnet = subnet === undefined ? undefined : context.virtualNetworkOf.get(subnet);
      const memberOf = [vlan, subnet, vnet].filter((id): id is ProviderId => id !== undefined);
      output.components.push(
        virtualInterface(
          vm,
          index,
          addresses.nextMac(),
          ipAddresses.filter((_, position) => position % perVm === index),
          context.methods.next(),
          memberOf,
        ),
      );
    }
  }

  for (const leaf of leaves) {
    output.entities.push(leaf.entity);
    for (const port of leaf.ports) {
      output.components.push(port);
    }
  }
  for (const network of networks) {
    if (network.members > 0) {
      output.entities.push(network.entity);
    }
  }
  // Every subnet is kept, with or without members (decisions item 61).
  for (const subnet of subnets) {
    output.entities.push(subnet.entity);
  }
}

function generateNetwork({ compute, counts, random, hideHosts }: SimulationInput): Output {
  const configured = readCounts(counts);
  const hosts = byZone(compute, COMPUTE_KINDS.host);
  const output: Output = { entities: [], components: [], links: [] };
  const base = {
    counts: configured,
    cabling: hideHosts !== true,
    addresses: new AddressPool(random.fork("addresses")),
    methods: new DisconnectMethods(configured.percentBlock, configured.percentDetach),
    hosts,
    vms: byZone(compute, COMPUTE_KINDS.vm),
    virtualNetworkOf: new Map<ProviderId, ProviderId>(),
    output,
  };

  for (const hall of hallsOf(compute)) {
    const hallRandom = random.fork(`region:${hall.region}`);
    const spines: SwitchPlan[] = [];
    if (base.cabling) {
      const spineRandom = hallRandom.fork("spines");
      for (let index = 0; index < configured.spineSwitchesPerDataHall; index += 1) {
        spines.push(
          switchPlan(
            `sim:network:switch:${hall.region}:spine:${index}`,
            `${hall.region}-spine-${index + 1}`,
            hall.region,
            "none",
            pick(spineRandom, SPINE_MODELS),
            base.addresses.nextManagementAddress(),
          ),
        );
      }
    }
    // The virtual networks of the Data_Hall, in no single zone (Req 11.25). Their names and
    // identifiers are structural, so they draw nothing and leave every earlier draw as it was.
    const virtualNetworks = Array.from(
      { length: configured.virtualNetworksPerDataHall },
      (_, index) =>
        subnetOrVnet(
          `sim:network:vnet:${hall.region}:${index}`,
          `${hall.region}-vnet-${index + 1}`,
          hall.region,
          "none",
          NETWORK_STATE.networkKind.virtualNetwork,
        ),
    );
    const context: HallContext = {
      ...base,
      hall,
      random: hallRandom,
      spines,
      virtualNetworks,
      subnetCount: { value: 0 },
    };
    for (const zone of hall.zones) {
      generateZone(context, zone);
    }
    for (const spine of spines) {
      output.entities.push(spine.entity);
      for (const port of spine.ports) {
        output.components.push(port);
      }
    }
    // Every virtual network is kept, with or without members (decisions item 61).
    for (const vnet of virtualNetworks) {
      output.entities.push(vnet.entity);
    }
  }

  // Last, the Virtual_Switches and their items, also with hide-Hosts on (Req 11.15, 11.28).
  const derived = deriveVirtualSwitches({
    networks: output.entities.filter((entity) => entity.kind === NETWORK_KINDS.network),
    interfaces: output.components.filter(
      (component) => component.kind === NETWORK_KINDS.virtualInterface,
    ),
    virtualNetworkOf: base.virtualNetworkOf,
  });
  // Appended one by one: tens of thousands of items are too many for one spread call.
  for (const entity of derived.entities) {
    output.entities.push(entity);
  }
  for (const component of derived.components) {
    output.components.push(component);
  }
  for (const link of derived.links) {
    output.links.push(link);
  }
  return output;
}

// ---------------------------------------------------------------------------------------------
// Operation changes (Requirement 11, criteria 19 and 20; decisions item 33)
// ---------------------------------------------------------------------------------------------

/**
 * The change that sets a Virtual_Interface's Connection_State, as field and as Health_Signal, and
 * leaves every other value as it was. The Simulated_Adapter replaces the Health_Signals with the
 * list given, so the list repeats the target's other signals unchanged.
 */
function setConnectionState(value: ConnectionState) {
  return (target: SimulatedOperationTarget): SimulatedItemChange => {
    let found = false;
    const healthSignals: RawHealthSignal[] = target.healthSignals.map((signal) => {
      if (signal.name !== NETWORK_SIGNALS.connectionState) {
        return { ...signal };
      }
      found = true;
      return { name: signal.name, value };
    });
    if (!found) {
      healthSignals.push({ name: NETWORK_SIGNALS.connectionState, value });
    }
    return { fields: { [NETWORK_FIELDS.connectionState]: value }, healthSignals };
  };
}

/**
 * The related change that gives the target's access port the values of the new Connection_State
 * (Req 11.19; design choice 18). A target without an access port, such as a Virtual_Interface in a
 * zone without subnets, names an item the world does not report, which the Simulated_Adapter skips.
 */
function setAccessPort(value: ConnectionState) {
  return (target: SimulatedOperationTarget): SimulatedRelatedChange[] => {
    const values = accessPortValues(value);
    return [
      {
        providerId: accessPortProviderId(target.providerId),
        fields: { ...values.fields },
        healthSignals: values.healthSignals.map((signal) => ({ ...signal })),
      },
    ];
  };
}

/** The simulation generator of the Network_Extension. */
export const NETWORK_SIMULATION: SimulationGenerator = {
  generate: generateNetwork,
  operationChanges: [
    {
      operation: NETWORK_OPERATIONS.connect,
      apply: setConnectionState(CONNECTED),
      applyRelated: setAccessPort(CONNECTED),
    },
    {
      operation: NETWORK_OPERATIONS.disconnect,
      apply: setConnectionState(NETWORK_STATE.connectionState.disconnected),
      applyRelated: setAccessPort(NETWORK_STATE.connectionState.disconnected),
    },
  ],
};
