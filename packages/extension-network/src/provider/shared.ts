// Mapping rules and Operation helpers that the AWS and the Azure Provider_Supports share
// (design.md, "The Provider_Supports"; design choice 7). Pure, no I/O.
//
// - `virtualInterfaceComponent` maps one listed network interface to a Virtual_Interface of its
//   VM by the table of Requirement 5: the fields `mac`, `ipAddresses`, `connectionState`, and
//   `disconnectMethod`, the addresses in the text forms of `addresses.ts` (Req 10.11), the one
//   Health_Signal `connectionState` and no `faultStatus` (Req 5.19), and the memberships in its
//   subnet Network and that subnet's VPC or virtual-network Network (Req 5.7).
// - `networkEntity` maps one listed network to a Network of kind `subnet` or `virtual network`
//   (Req 5.6), in its zone where the provider gives one and in no single zone otherwise.
// - `combinePermissions` gives the Operation_Permission of an Operation from the answers of its
//   requests: Permitted only where every request is Permitted, Refused where any is Refused, and
//   Unknown otherwise (Req 8.11; decisions item 44).
// - `InterfaceOperationError` is the error that an interface-operation entry raises itself, before
//   it changes anything at the provider, such as a Connect_Interface with no record (Req 8.15).
//   It extends the contract's `ProviderOperationError`, whose category and message the backend's
//   operation-error classifiers pass through.
import type {
  FeatureId,
  KindName,
  OperationPermission,
  ProviderId,
  ProviderNetwork,
  ProviderNetworkInterface,
  RawComponent,
  RawEntity,
} from "@rackwalk/contract";
import { NETWORK_STATE, ProviderOperationError } from "@rackwalk/contract";
import { canonicalIp, canonicalMac } from "../addresses.js";
import {
  NETWORK_FEATURES,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_SIGNALS,
} from "../declaration.js";

/**
 * The kinds that the reader of each Provider_Support reads: every kind of the `network-interfaces`
 * and `virtual-switches` features, so that the Provider_Support covers both (Req 1.8, 5.1;
 * hall-model Req 9.28). Neither supported provider exposes Hosts, so the reader reports no
 * Network_Port of a Host: its Network_Ports, Switches, Network_Cables, Virtual_Links, and
 * Network_Representation are the derived items of `deriveVirtualSwitches` (Req 5.15, 5.21, 14.1).
 * The reader's `features` names the two features, so these kinds do not cover `network-cabling`.
 */
export const NETWORK_READER_KINDS: KindName[] = [
  NETWORK_KINDS.networkPort,
  NETWORK_KINDS.virtualInterface,
  NETWORK_KINDS.network,
  NETWORK_KINDS.networkMembership,
  NETWORK_KINDS.switch,
  NETWORK_KINDS.networkCable,
  NETWORK_KINDS.virtualLink,
  NETWORK_KINDS.networkRepresentation,
];

/** The features that the reader's kinds cover: never `network-cabling` (Req 5.15). */
export const NETWORK_READER_FEATURES: FeatureId[] = [
  NETWORK_FEATURES.interfaces,
  NETWORK_FEATURES.virtualSwitches,
];

/** The value of `availabilityZone` for an entity that belongs to no single Availability_Zone. */
const NO_ZONE = "none";

const CONNECTION = NETWORK_STATE.connectionState;

/** The record's Connection_State; any value that is no Connection_State reads as Unknown (Req 5.4). */
function connectionStateOf(record: ProviderNetworkInterface): string {
  const state: string = record.connectionState;
  return state === CONNECTION.connected || state === CONNECTION.disconnected
    ? state
    : CONNECTION.unknown;
}

/** The record's IP addresses in the `ip-address` text form, without text that is no IP address. */
function ipAddressesOf(record: ProviderNetworkInterface): string[] {
  const addresses: string[] = [];
  for (const text of record.ipAddresses) {
    const address = canonicalIp(text);
    if (address !== undefined && !addresses.includes(address)) {
      addresses.push(address);
    }
  }
  return addresses;
}

/**
 * One listed network interface as a Virtual_Interface of the VM `entityProviderId`, which is the
 * VM's provider identifier as the Cloud_Adapter reports the VM (Req 5.2, 5.7, 5.18, 5.19, 8.13).
 * A MAC address that is no MAC address is left out, so that every reported value has the declared
 * text form (Req 10.11).
 */
export function virtualInterfaceComponent(
  record: ProviderNetworkInterface,
  entityProviderId: ProviderId,
): RawComponent {
  const connectionState = connectionStateOf(record);
  const mac = canonicalMac(record.mac);
  return {
    providerId: record.id,
    kind: NETWORK_KINDS.virtualInterface,
    name: record.name,
    entityProviderId,
    // Neither provider reports a fault status of an interface (Req 5 table, Req 5.19).
    healthSignals: [{ name: NETWORK_SIGNALS.connectionState, value: connectionState }],
    fields: {
      ...(mac === undefined ? {} : { [NETWORK_FIELDS.mac]: mac }),
      [NETWORK_FIELDS.ipAddresses]: ipAddressesOf(record),
      [NETWORK_FIELDS.connectionState]: connectionState,
      [NETWORK_FIELDS.disconnectMethod]: record.disconnectMethod,
    },
    groupEntities:
      record.subnetId === record.vpcId ? [record.subnetId] : [record.subnetId, record.vpcId],
  };
}

/**
 * One listed network as a Network (Req 5.6): a subnet of kind `subnet` in its zone where the
 * provider gives one, a VPC or virtual network of kind `virtual network` in no single zone. The
 * VLAN identifier is set only where the provider reports one. Neither provider reports a fault
 * status of a Network (Req 5 table, Req 5.19), so the Network reports no Health_Signal.
 */
export function networkEntity(network: ProviderNetwork): RawEntity {
  const zone =
    network.kind === NETWORK_STATE.networkKind.subnet &&
    network.zone !== undefined &&
    network.zone !== ""
      ? network.zone
      : NO_ZONE;
  return {
    providerId: network.id,
    kind: NETWORK_KINDS.network,
    name: network.name,
    region: network.region,
    availabilityZone: zone,
    healthSignals: [],
    fields: {
      [NETWORK_FIELDS.networkKind]: network.kind,
      ...(network.vlanId === undefined ? {} : { [NETWORK_FIELDS.vlanId]: network.vlanId }),
    },
  };
}

/**
 * The Operation_Permission of an Operation from the answers for each of its requests (Req 8.11;
 * decisions item 44): Permitted only where every answer is Permitted, Refused where any answer is
 * Refused, and Unknown otherwise, also where there is no answer.
 */
export function combinePermissions(answers: readonly OperationPermission[]): OperationPermission {
  if (answers.length === 0) {
    return "Unknown";
  }
  if (answers.includes("Refused")) {
    return "Refused";
  }
  return answers.every((answer) => answer === "Permitted") ? "Permitted" : "Unknown";
}

/**
 * An interface Operation that the entry refuses itself, before it changes anything at the
 * provider. `category` is the Error_Category under which the Operation fails. It is a
 * `ProviderOperationError`, so the Production_Adapter's classifier passes its category and its
 * message to the User unchanged.
 */
export class InterfaceOperationError extends ProviderOperationError {
  override readonly name: string = "InterfaceOperationError";
}

/**
 * Connect_Interface on a block-method interface that carries no record: the earlier traffic
 * rules are unknown, so nothing is changed (Req 8.15).
 */
export function trafficRulesNotRecorded(): InterfaceOperationError {
  return new InterfaceOperationError(
    "Conflict",
    "The earlier traffic rules of the Virtual_Interface are not recorded, so Connect_Interface " +
      "cannot restore them. Nothing was changed at the provider.",
  );
}
