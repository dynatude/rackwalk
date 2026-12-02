// A direct model of Requirement 14 (criteria 1 to 8, 10, 11) for Property 12. It is written from
// the criteria, switch by switch, and does not share code with `src/virtual-switches.ts`; only the
// identifiers come from `derivedProviderId`, whose rules Property 13 tests.
import {
  derivedProviderId,
  type FieldValue,
  NETWORK_STATE,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawLink,
} from "@rackwalk/contract";
import { NETWORK_KINDS } from "../../src/declaration.js";
import type { DerivedNetworkItems, VirtualSwitchSource } from "../../src/virtual-switches.js";

const SUBNET = NETWORK_STATE.networkKind.subnet;
const VNET = NETWORK_STATE.networkKind.virtualNetwork;

function unique<T extends { providerId: ProviderId }>(items: readonly T[]): T[] {
  return items.filter((item, i) => items.findIndex((o) => o.providerId === item.providerId) === i);
}

/** The table of criterion 6. */
function accessStates(connection: FieldValue | undefined): [string, string] {
  switch (connection) {
    case "Connected":
    case "Pending":
      return ["Up", "Up"];
    case "Disconnected":
      return ["Down", "Down"];
    default:
      return ["Unknown", "Down"];
  }
}

function portOf(id: ProviderId, name: string, owner: ProviderId, states: [string, string]) {
  const [link, admin] = states;
  return {
    providerId: id,
    kind: NETWORK_KINDS.networkPort,
    name,
    entityProviderId: owner,
    healthSignals: [
      { name: "linkState", value: link },
      { name: "administrativeState", value: admin },
    ],
    fields: { linkState: link, administrativeState: admin },
  } satisfies RawComponent;
}

/** The items that Requirement 14 states for `source`. */
export function modelVirtualSwitches(source: VirtualSwitchSource): DerivedNetworkItems {
  const networks = unique(source.networks);
  const interfaces = unique(source.interfaces);
  const kindOf = (id: ProviderId) => networks.find((n) => n.providerId === id)?.fields.networkKind;
  const switched = networks.filter(
    (n) => n.fields.networkKind === SUBNET || n.fields.networkKind === VNET,
  );
  const sw = (id: ProviderId) => derivedProviderId("switch", id);
  const subnetOf = (vif: RawComponent) =>
    (vif.groupEntities ?? []).find((id) => kindOf(id) === SUBNET);
  /** Criterion 5: the subnets whose virtual network has a Virtual_Switch. */
  const uplinked = switched.filter(
    (n) =>
      n.fields.networkKind === SUBNET &&
      kindOf(source.virtualNetworkOf.get(n.providerId) ?? "") === VNET,
  );
  const vnetName = (subnet: RawEntity) =>
    networks.find((n) => n.providerId === source.virtualNetworkOf.get(subnet.providerId))?.name ??
    "";

  const entities: RawEntity[] = [];
  const components: RawComponent[] = [];
  for (const n of switched) {
    const zone = n.availabilityZone;
    entities.push({
      providerId: sw(n.providerId),
      kind: NETWORK_KINDS.switch,
      name: n.name,
      region: n.region,
      availabilityZone:
        n.fields.networkKind === SUBNET && zone !== undefined && zone !== "" ? zone : "none",
      healthSignals: [{ name: "faultStatus", value: "no-fault" }],
      fields: { represents: n.fields.networkKind as FieldValue },
      groupEntities: [n.providerId],
    });
    for (const vif of interfaces) {
      if (subnetOf(vif) === n.providerId) {
        components.push(
          portOf(
            derivedProviderId("access-port", vif.providerId),
            vif.name,
            sw(n.providerId),
            accessStates(vif.fields.connectionState),
          ),
        );
      }
    }
    if (uplinked.includes(n)) {
      components.push(
        portOf(
          derivedProviderId("uplink-port-subnet", n.providerId),
          vnetName(n),
          sw(n.providerId),
          ["Up", "Up"],
        ),
      );
    }
    for (const s of uplinked) {
      if (source.virtualNetworkOf.get(s.providerId) === n.providerId) {
        components.push(
          portOf(derivedProviderId("uplink-port-vnet", s.providerId), s.name, sw(n.providerId), [
            "Up",
            "Up",
          ]),
        );
      }
    }
  }

  const links: RawLink[] = [
    ...uplinked.map((s) => ({
      providerId: derivedProviderId("uplink", s.providerId),
      kind: NETWORK_KINDS.networkCable,
      endpoints: [
        derivedProviderId("uplink-port-subnet", s.providerId),
        derivedProviderId("uplink-port-vnet", s.providerId),
      ] as [ProviderId, ProviderId],
      healthSignals: [],
      fields: {},
    })),
    ...interfaces
      .filter((vif) => subnetOf(vif) !== undefined)
      .map((vif) => ({
        providerId: derivedProviderId("virtual-link", vif.providerId),
        kind: NETWORK_KINDS.virtualLink,
        endpoints: [vif.providerId, derivedProviderId("access-port", vif.providerId)] as [
          ProviderId,
          ProviderId,
        ],
        healthSignals: [],
        fields: {},
      })),
  ];
  return { entities, components, links };
}
