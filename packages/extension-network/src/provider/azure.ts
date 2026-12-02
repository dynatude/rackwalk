// The Azure Provider_Support of the Network_Extension (design.md, "The Provider_Supports" and
// design choice 11; the Azure columns of the Requirement 5 table and of the second table of
// Requirement 8).
//
// The reader reports Virtual_Interface, Network, and Network_Membership, and lists Network_Port
// among its kinds only so that it covers `network-interfaces` (see `NETWORK_READER_KINDS`). It
// lists the network interfaces and the virtual networks with their subnets through the backend's
// Azure read client, which holds the Cloud_Connection's credentials, and maps each record through
// `shared.ts`:
// - each interface attached to a virtual machine is a Virtual_Interface of that VM. ARM does not
//   keep the casing of ids alike across its APIs, so the VM is found among the read VMs
//   (`compute`) by its lower-cased id, and the Virtual_Interface names the VM by the provider
//   identifier with which the Cloud_Adapter reports the VM. Its subnet and virtual network are
//   found among the listed networks in the same way;
// - each subnet is a Network of kind `subnet` and each virtual network a Network of kind
//   `virtual network`, both in no single zone, because Azure subnets and virtual networks span the
//   zones of their Region.
// Azure exposes no Hosts, so the reader reports no Network_Port of a Host and no cabling (Req 5.15);
// its Switches, Network_Ports, and Network_Cables are the Virtual_Switches that it appends through
// `deriveVirtualSwitches` (Req 5.21, 14.1), which covers `virtual-switches`. An interface without a MAC address keeps its other fields (`shared.ts`).
// `features` names `interface-activity`: the backend's Azure read client reads the traffic of each
// Virtual_Interface's network interface through `metrics:getBatch` (hall-polish Req 26.7).
//
// The two Operation entries run under the operation client that the Production_Adapter builds
// from the requesting User's Cloud_Identity (`ProviderOperationContext.client`). Every Azure
// interface uses the block method (Req 5.18; decisions item 42).
// - Disconnect_Interface: find the isolation group of the interface's subscription and region or
//   create it in the interface's resource group (Req 8.16), record the interface's network
//   security group, or that it has none, as tags on the interface (Req 8.14), then put the
//   isolation group in its place. An interface whose network security group is already the
//   isolation group is left as it is, so that its record is never overwritten.
// - Connect_Interface: put the recorded network security group back, or none, then remove the
//   record. Without a record it rejects and changes nothing (Req 8.15).
// - `checkPermission` reads the caller's permitted actions at the interface's scope (`Permissions -
//   List For Resource`, which changes no resource) and tests every action that the Operation
//   needs: the association change and the tag (both `networkInterfaces/write`, because the record
//   is written by updating the interface's own tags), the use of the isolation group or of the
//   recorded group (`networkSecurityGroups/join/action`), and, where the subscription and region
//   hold no isolation group, its creation (`networkSecurityGroups/write`). Permitted only where
//   every action is granted, Refused where any is not (Req 8.11; decisions item 44).
// A step that ARM refuses rejects with ARM's error unchanged, so that the Production_Adapter
// classifies it. No credential reaches this module.
//
// `azureVirtualInterfaceConsoleLink` builds the Console_Link of a Virtual_Interface (hall-polish
// Req 19.9, design choice 20) from its resource identifier alone, without a provider request: the
// Azure portal's overview of the network interface resource,
// `https://portal.azure.com/#@/resource<resourceId>/overview`, with each segment of the identifier
// percent-encoded. An identifier that is no network interface resource identifier gets none.
import type {
  AzureInterfaceOperationClient,
  AzureNetworkInterfaceDescription,
  AzureNetworkReadClient,
  ComputeItems,
  ConsoleLinkTarget,
  OperationPermission,
  ProviderId,
  ProviderKindReader,
  ProviderNetwork,
  ProviderOperationResult,
  ProviderOperationSupport,
  ProviderPermission,
  ProviderSupport,
} from "@rackwalk/contract";
import { ACTIVITY_FEATURES, COMPUTE_KINDS } from "@rackwalk/contract";
import { NETWORK_KINDS, NETWORK_OPERATIONS } from "../declaration.js";
import { deriveVirtualSwitches, virtualNetworksOf } from "../virtual-switches.js";
import {
  combinePermissions,
  InterfaceOperationError,
  NETWORK_READER_FEATURES,
  NETWORK_READER_KINDS,
  networkEntity,
  trafficRulesNotRecorded,
  virtualInterfaceComponent,
} from "./shared.js";

/** The interface steps wait until ARM reports each request completed. */
const COMPLETED: ProviderOperationResult = { completion: "completed" };

/** The ARM authorization actions of the requests of the two Operations. */
const ACTIONS = {
  /** Change the interface's network security group, and write or remove its record tags. */
  interfaceWrite: "Microsoft.Network/networkInterfaces/write",
  /** Associate a network security group with the interface. */
  groupJoin: "Microsoft.Network/networkSecurityGroups/join/action",
  /** Create the isolation group. */
  groupWrite: "Microsoft.Network/networkSecurityGroups/write",
} as const;

/** ARM reports no location for the interface, so no isolation group of its region can be found. */
function noLocation(): InterfaceOperationError {
  return new InterfaceOperationError(
    "Provider_Error",
    "Azure reports no location for the network interface, so Disconnect_Interface cannot find " +
      "or create the isolation group of its region. Nothing was changed at the provider.",
  );
}

/** Whether two ARM ids name the same resource: ARM compares ids without case. */
function sameId(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// The reader (Requirement 5 table)
// ---------------------------------------------------------------------------------------------

/** The provider identifier of each read VM, by its lower-cased id. */
function vmIdsOf(compute: ComputeItems): Map<string, ProviderId> {
  const ids = new Map<string, ProviderId>();
  for (const entity of compute.entities) {
    if (entity.kind === COMPUTE_KINDS.vm && !ids.has(entity.providerId.toLowerCase())) {
      ids.set(entity.providerId.toLowerCase(), entity.providerId);
    }
  }
  return ids;
}

/** The network as a Network of no single zone: Azure subnets and virtual networks span the Region. */
function regionWide(
  network: ProviderNetwork,
  networkId: (id: ProviderId) => ProviderId,
): ProviderNetwork {
  return {
    id: network.id,
    name: network.name,
    region: network.region,
    kind: network.kind,
    ...(network.vlanId === undefined ? {} : { vlanId: network.vlanId }),
    ...(network.virtualNetworkId === undefined
      ? {}
      : { virtualNetworkId: networkId(network.virtualNetworkId) }),
  };
}

/** The reader of Virtual_Interface, Network, and Network_Membership, and the derived items. */
export const AZURE_NETWORK_READER: ProviderKindReader<AzureNetworkReadClient> = {
  kinds: NETWORK_READER_KINDS,
  features: NETWORK_READER_FEATURES,
  async read({ client, compute }) {
    // A refused or failed list rejects here, so nothing is reported, derived items included.
    const [listedInterfaces, listed] = await Promise.all([
      client.listNetworkInterfaces(),
      client.listNetworks(),
    ]);
    // Each network once, by its lower-cased id, the first listing first.
    const firstListed = new Map<string, ProviderNetwork>();
    for (const network of listed) {
      const key = network.id.toLowerCase();
      if (!firstListed.has(key)) {
        firstListed.set(key, network);
      }
    }
    const networkId = (id: ProviderId): ProviderId => firstListed.get(id.toLowerCase())?.id ?? id;
    const regionWideNetworks = [...firstListed.values()].map((network) =>
      regionWide(network, networkId),
    );
    const vmIds = vmIdsOf(compute);
    const interfaces = listedInterfaces.map((record) =>
      virtualInterfaceComponent(
        { ...record, subnetId: networkId(record.subnetId), vpcId: networkId(record.vpcId) },
        // The VM as the Cloud_Adapter reports it; the interface's own id of the VM otherwise.
        vmIds.get(record.vmProviderId.toLowerCase()) ?? record.vmProviderId,
      ),
    );
    const networks = regionWideNetworks.map(networkEntity);
    // The Virtual_Switches of the subnets and virtual networks (Req 5.21, 14.1), with every
    // virtual network id in the casing of its Network.
    const derived = deriveVirtualSwitches({
      networks,
      interfaces,
      virtualNetworkOf: virtualNetworksOf(regionWideNetworks, networkId),
    });
    return {
      components: [...interfaces, ...derived.components],
      entities: [...networks, ...derived.entities],
      links: derived.links,
    };
  },
};

// ---------------------------------------------------------------------------------------------
// The permission check
// ---------------------------------------------------------------------------------------------

/** Whether an ARM action pattern, with `*` wildcards, matches the action, without case. */
function actionMatches(pattern: string, action: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "i").test(action);
}

/**
 * Whether the permissions grant the action: one permission matches it in `actions` and not in its
 * own `notActions`, as ARM evaluates the permissions of a role.
 */
function grants(permissions: readonly ProviderPermission[], action: string): boolean {
  return permissions.some(
    (permission) =>
      (permission.actions ?? []).some((pattern) => actionMatches(pattern, action)) &&
      !(permission.notActions ?? []).some((pattern) => actionMatches(pattern, action)),
  );
}

/** Tests each action against the caller's permitted actions at the interface's scope. */
async function testActions(
  client: AzureInterfaceOperationClient,
  interfaceId: ProviderId,
  actions: readonly string[],
): Promise<OperationPermission> {
  let permissions: readonly ProviderPermission[];
  try {
    permissions = await client.permissionsForResource(interfaceId);
  } catch {
    // ARM gave no answer, so neither permitted nor refused.
    return "Unknown";
  }
  return combinePermissions(
    actions.map(
      (action): OperationPermission => (grants(permissions, action) ? "Permitted" : "Refused"),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Disconnect_Interface (the Azure column of the second table of Requirement 8)
// ---------------------------------------------------------------------------------------------

/** The isolation group of the interface's subscription and region, or `undefined` where there is none. */
function findIsolationGroup(
  client: AzureInterfaceOperationClient,
  description: AzureNetworkInterfaceDescription,
): Promise<ProviderId | undefined> {
  return client.findIsolationGroup(description.subscriptionId, description.region);
}

/** The entry of Disconnect_Interface. */
export const AZURE_DISCONNECT_INTERFACE: ProviderOperationSupport<AzureInterfaceOperationClient> = {
  operation: NETWORK_OPERATIONS.disconnect,
  async run({ client, target }) {
    const interfaceId = target.providerId;
    const description = await client.describeNetworkInterface(interfaceId);
    if (description.region === "") {
      throw noLocation();
    }
    // The isolation group exists before the interface changes (Req 8.16).
    const isolationGroup =
      (await findIsolationGroup(client, description)) ??
      (await client.createIsolationGroup(
        description.subscriptionId,
        description.resourceGroup,
        description.region,
      ));
    const current = description.networkSecurityGroupId;
    if (sameId(current, isolationGroup)) {
      // Already isolated: keep the record that names the earlier network security group.
      return COMPLETED;
    }
    // The record is made before the interface changes (Req 8.14).
    await client.writeRecord(interfaceId, {
      method: "block",
      networkSecurityGroupId: current ?? null,
    });
    await client.setNetworkSecurityGroup(interfaceId, isolationGroup);
    return COMPLETED;
  },
  async checkPermission({ client, target }) {
    const interfaceId = target.providerId;
    const description = await client.describeNetworkInterface(interfaceId);
    if (description.region === "") {
      return "Unknown";
    }
    const isolationGroup = await findIsolationGroup(client, description);
    return testActions(client, interfaceId, [
      // The association change, and the record tags.
      ACTIONS.interfaceWrite,
      // The use of the isolation group, and, where there is none, its creation.
      ACTIONS.groupJoin,
      ...(isolationGroup === undefined ? [ACTIONS.groupWrite] : []),
    ]);
  },
};

// ---------------------------------------------------------------------------------------------
// Connect_Interface (the Azure column of the second table of Requirement 8)
// ---------------------------------------------------------------------------------------------

/** The entry of Connect_Interface. */
export const AZURE_CONNECT_INTERFACE: ProviderOperationSupport<AzureInterfaceOperationClient> = {
  operation: NETWORK_OPERATIONS.connect,
  async run({ client, target }) {
    const interfaceId = target.providerId;
    const { record } = await client.describeNetworkInterface(interfaceId);
    if (record === undefined) {
      // Nothing is sent: the earlier traffic rules are unknown (Req 8.15).
      throw trafficRulesNotRecorded();
    }
    await client.setNetworkSecurityGroup(interfaceId, record.networkSecurityGroupId);
    await client.removeRecord(interfaceId);
    return COMPLETED;
  },
  async checkPermission({ client, target }) {
    const interfaceId = target.providerId;
    const { record } = await client.describeNetworkInterface(interfaceId);
    if (record === undefined) {
      // No request would be sent, so there is nothing to ask Azure about.
      return "Unknown";
    }
    return testActions(client, interfaceId, [
      // The association change, and the removal of the record tags.
      ACTIONS.interfaceWrite,
      // The use of the recorded network security group, where there was one.
      ...(record.networkSecurityGroupId === null ? [] : [ACTIONS.groupJoin]),
    ]);
  },
};

/** The two interface-operation entries, which cover the `interface-operations` feature. */
export const AZURE_INTERFACE_OPERATION_ENTRIES: readonly ProviderOperationSupport<AzureInterfaceOperationClient>[] =
  Object.freeze([AZURE_DISCONNECT_INTERFACE, AZURE_CONNECT_INTERFACE]);

// ---------------------------------------------------------------------------------------------
// The Console_Link (hall-polish Req 19.9)
// ---------------------------------------------------------------------------------------------

/** An ARM network interface resource identifier, without case. */
const NETWORK_INTERFACE_ID =
  /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.Network\/networkInterfaces\/[^/]+$/i;

/**
 * The Console_Link of a Virtual_Interface: the Azure portal's overview of the network interface
 * resource, with each segment of the identifier percent-encoded, or undefined for any other kind
 * and for an identifier that is no network interface resource identifier. Pure.
 */
export function azureVirtualInterfaceConsoleLink(target: ConsoleLinkTarget): string | undefined {
  if (target.kind !== NETWORK_KINDS.virtualInterface) return undefined;
  const id = target.providerId;
  if (!NETWORK_INTERFACE_ID.test(id)) return undefined;
  const segments = id.slice(1).split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return undefined;
  const path = segments.map((segment) => `/${encodeURIComponent(segment)}`).join("");
  return `https://portal.azure.com/#@/resource${path}/overview`;
}

/**
 * The Azure Provider_Support: it covers `network-interfaces` through its reader's kinds,
 * `interface-operations` through its two entries, and `interface-activity` through `features`,
 * because the backend's Azure read client reads the traffic of each network interface through
 * `metrics:getBatch` (hall-polish Req 26.7); not `network-cabling`.
 * The reader uses the Cloud_Connection's read client and the entries the User's Cloud_Identity
 * client. `consoleLink` builds the Console_Link of each Virtual_Interface.
 */
export const AZURE_NETWORK_SUPPORT: ProviderSupport<
  AzureNetworkReadClient & AzureInterfaceOperationClient
> = {
  readers: [AZURE_NETWORK_READER],
  operations: [...AZURE_INTERFACE_OPERATION_ENTRIES],
  features: [ACTIVITY_FEATURES.interfaceActivity],
  consoleLink: azureVirtualInterfaceConsoleLink,
};
