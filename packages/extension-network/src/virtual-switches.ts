// The virtual-switch derivation (design.md, "The virtual-switch derivation"; design choices 15
// and 16). Pure: it reads only its arguments, with no client, clock, or random source, and imports
// only `@rackwalk/contract` and `declaration.ts`.
//
// From the Networks and Virtual_Interfaces that a reader or the generator has already built, it
// derives one Virtual_Switch per subnet and virtual network, an access port and a Virtual_Link per
// Virtual_Interface in a subnet, and an uplink port pair and an uplink Network_Cable per subnet
// whose virtual network is reported (Req 2.9, 5.21, 14.1 to 14.11).
import {
  derivedProviderId,
  type FieldValue,
  NETWORK_STATE,
  type ProviderId,
  type ProviderNetwork,
  type RawComponent,
  type RawEntity,
  type RawHealthSignal,
  type RawLink,
} from "@rackwalk/contract";
import { NETWORK_FIELDS, NETWORK_KINDS, NETWORK_SIGNALS } from "./declaration.js";

/** The input of `deriveVirtualSwitches` (design choice 15). */
export interface VirtualSwitchSource {
  /** The Networks that the caller reports. */
  networks: readonly RawEntity[];
  /** The Virtual_Interfaces that the caller reports. */
  interfaces: readonly RawComponent[];
  /** From each subnet's provider identifier to that of the virtual network that holds it. */
  virtualNetworkOf: ReadonlyMap<ProviderId, ProviderId>;
}

/** The derived items, which the caller appends to its own entities, Components, and Links. */
export interface DerivedNetworkItems {
  /** The Virtual_Switches, in the order of the Networks. */
  entities: RawEntity[];
  /** Per Virtual_Switch, its access ports in the order of the interfaces, then its uplink ports. */
  components: RawComponent[];
  /** The uplink Network_Cables, then the Virtual_Links. */
  links: RawLink[];
}

/** The fields and Health_Signals of a derived Network_Port. */
export interface PortValues {
  fields: Record<string, FieldValue>;
  healthSignals: RawHealthSignal[];
}

/** The roles of the derived identifiers (design choice 16). */
const ROLE = {
  switch: "switch",
  accessPort: "access-port",
  virtualLink: "virtual-link",
  uplinkPortSubnet: "uplink-port-subnet",
  uplinkPortVnet: "uplink-port-vnet",
  uplink: "uplink",
} as const;

const KIND = NETWORK_STATE.networkKind;
const LINK = NETWORK_STATE.linkState;
const ADMIN = NETWORK_STATE.administrativeState;
const CONNECTION = NETWORK_STATE.connectionState;
const NO_ZONE = "none";

function portValues(linkState: string, administrativeState: string): PortValues {
  return {
    fields: {
      [NETWORK_FIELDS.linkState]: linkState,
      [NETWORK_FIELDS.administrativeState]: administrativeState,
    },
    healthSignals: [
      { name: NETWORK_SIGNALS.linkState, value: linkState },
      { name: NETWORK_SIGNALS.administrativeState, value: administrativeState },
    ],
  };
}

/**
 * The fields and Health_Signals of an access port for the Connection_State of its
 * Virtual_Interface (Req 14.6): Connected or Pending give Up and Up, Disconnected gives Down and
 * Down, and Unknown or no value gives Unknown and Down. No speed, error rate, or MAC address.
 */
export function accessPortValues(connectionState: FieldValue | undefined): PortValues {
  if (connectionState === CONNECTION.connected || connectionState === CONNECTION.pending) {
    return portValues(LINK.up, ADMIN.up);
  }
  if (connectionState === CONNECTION.disconnected) {
    return portValues(LINK.down, ADMIN.down);
  }
  return portValues(LINK.unknown, ADMIN.down);
}

/** The provider identifier of the access port that a Virtual_Interface in a subnet gets (design choice 16). */
export function accessPortProviderId(interfaceId: ProviderId): ProviderId {
  return derivedProviderId(ROLE.accessPort, interfaceId);
}

/** The fields and Health_Signals of an uplink port: Up and Up, without speed (Req 14.7). */
export const UPLINK_PORT_VALUES: PortValues = portValues(LINK.up, ADMIN.up);

/**
 * The map from each listed subnet with a `virtualNetworkId` to that id, passed through `idOf` so
 * that a reader can give the ids in the casing of its Networks (design.md, "The virtual-switch
 * derivation").
 */
export function virtualNetworksOf(
  networks: readonly ProviderNetwork[],
  idOf: (id: ProviderId) => ProviderId = (id) => id,
): Map<ProviderId, ProviderId> {
  const map = new Map<ProviderId, ProviderId>();
  for (const network of networks) {
    if (
      network.kind === KIND.subnet &&
      network.virtualNetworkId !== undefined &&
      !map.has(network.id)
    ) {
      map.set(network.id, idOf(network.virtualNetworkId));
    }
  }
  return map;
}

function firstById<T extends { providerId: ProviderId }>(items: readonly T[]): T[] {
  const seen = new Set<ProviderId>();
  const result: T[] = [];
  for (const item of items) {
    if (!seen.has(item.providerId)) {
      seen.add(item.providerId);
      result.push(item);
    }
  }
  return result;
}

function isSwitchKind(kind: FieldValue | undefined): kind is "subnet" | "virtual network" {
  return kind === KIND.subnet || kind === KIND.virtualNetwork;
}

function virtualSwitch(network: RawEntity, kind: "subnet" | "virtual network"): RawEntity {
  const zone =
    kind === KIND.subnet &&
    network.availabilityZone !== undefined &&
    network.availabilityZone !== "" &&
    network.availabilityZone !== NO_ZONE
      ? network.availabilityZone
      : NO_ZONE;
  return {
    providerId: derivedProviderId(ROLE.switch, network.providerId),
    kind: NETWORK_KINDS.switch,
    name: network.name,
    region: network.region,
    availabilityZone: zone,
    healthSignals: [
      { name: NETWORK_SIGNALS.faultStatus, value: NETWORK_STATE.faultStatus.noFault },
    ],
    fields: { [NETWORK_FIELDS.represents]: kind },
    groupEntities: [network.providerId],
  };
}

function port(
  providerId: ProviderId,
  name: string,
  switchId: ProviderId,
  values: PortValues,
): RawComponent {
  return {
    providerId,
    kind: NETWORK_KINDS.networkPort,
    name,
    entityProviderId: switchId,
    healthSignals: values.healthSignals.map((signal) => ({ ...signal })),
    fields: { ...values.fields },
  };
}

/**
 * Derives the Virtual_Switches, their access and uplink ports, the uplink Network_Cables, and the
 * Virtual_Links from the Networks and Virtual_Interfaces of `source` (design choice 15), with the
 * identifiers of design choice 16. Repeated provider identifiers count once, the first first.
 */
export function deriveVirtualSwitches(source: VirtualSwitchSource): DerivedNetworkItems {
  const networks = firstById(source.networks);
  const interfaces = firstById(source.interfaces);

  /** The Networks that get a Virtual_Switch, by provider identifier, with their kind. */
  const switchNetworks = new Map<
    ProviderId,
    { network: RawEntity; kind: "subnet" | "virtual network" }
  >();
  for (const network of networks) {
    const kind = network.fields[NETWORK_FIELDS.networkKind];
    if (isSwitchKind(kind)) {
      switchNetworks.set(network.providerId, { network, kind });
    }
  }

  /** Per Virtual_Switch (by Network identifier), its access ports and then its uplink ports. */
  const accessPorts = new Map<ProviderId, RawComponent[]>();
  const uplinkPorts = new Map<ProviderId, RawComponent[]>();
  const pushTo = (map: Map<ProviderId, RawComponent[]>, key: ProviderId, item: RawComponent) => {
    const list = map.get(key);
    if (list === undefined) {
      map.set(key, [item]);
    } else {
      list.push(item);
    }
  };

  const virtualLinks: RawLink[] = [];
  for (const vif of interfaces) {
    const subnetId = (vif.groupEntities ?? []).find(
      (id) => switchNetworks.get(id)?.kind === KIND.subnet,
    );
    if (subnetId === undefined) {
      continue;
    }
    const portId = accessPortProviderId(vif.providerId);
    const values = accessPortValues(vif.fields[NETWORK_FIELDS.connectionState]);
    pushTo(
      accessPorts,
      subnetId,
      port(portId, vif.name, derivedProviderId(ROLE.switch, subnetId), values),
    );
    virtualLinks.push({
      providerId: derivedProviderId(ROLE.virtualLink, vif.providerId),
      kind: NETWORK_KINDS.virtualLink,
      endpoints: [vif.providerId, portId],
      healthSignals: [],
      fields: {},
    });
  }

  const uplinkCables: RawLink[] = [];
  for (const { network, kind } of switchNetworks.values()) {
    if (kind !== KIND.subnet) {
      continue;
    }
    const vnetId = source.virtualNetworkOf.get(network.providerId);
    const vnet = vnetId === undefined ? undefined : switchNetworks.get(vnetId);
    if (vnet === undefined || vnet.kind !== KIND.virtualNetwork) {
      continue;
    }
    const subnetPortId = derivedProviderId(ROLE.uplinkPortSubnet, network.providerId);
    const vnetPortId = derivedProviderId(ROLE.uplinkPortVnet, network.providerId);
    pushTo(
      uplinkPorts,
      network.providerId,
      port(
        subnetPortId,
        vnet.network.name,
        derivedProviderId(ROLE.switch, network.providerId),
        UPLINK_PORT_VALUES,
      ),
    );
    pushTo(
      uplinkPorts,
      vnet.network.providerId,
      port(
        vnetPortId,
        network.name,
        derivedProviderId(ROLE.switch, vnet.network.providerId),
        UPLINK_PORT_VALUES,
      ),
    );
    uplinkCables.push({
      providerId: derivedProviderId(ROLE.uplink, network.providerId),
      kind: NETWORK_KINDS.networkCable,
      endpoints: [subnetPortId, vnetPortId],
      healthSignals: [],
      fields: {},
    });
  }

  const entities: RawEntity[] = [];
  const components: RawComponent[] = [];
  for (const { network, kind } of switchNetworks.values()) {
    entities.push(virtualSwitch(network, kind));
    components.push(
      ...(accessPorts.get(network.providerId) ?? []),
      ...(uplinkPorts.get(network.providerId) ?? []),
    );
  }

  return { entities, components, links: [...uplinkCables, ...virtualLinks] };
}
