// SDK-free records of the resources that a Production_Adapter lists for a cloud account, and
// the read-client interfaces that list them (generic-resources design.md, design choice 3).
// The network interfaces and networks of the table of network-topology Requirement 5, their
// read clients, and the interface-operation steps of the second table of network-topology
// Requirement 8 follow (network-topology design.md, design choices 3 and 7), with the shared
// network state values `NETWORK_STATE`.
// Extension packages type their provider readers and Operations against these, so they need not
// import the backend or any provider SDK. No I/O.
import type { OperationPermission } from "./extension.js";
import type { ProviderId } from "./keys.js";

/**
 * One resource of the provider's list of the resources of the account, as the table of
 * generic-resources Requirement 4 gives it (criterion 3).
 */
export interface ProviderResource {
  /** The Amazon Resource Name (AWS) or the resource ID (Azure). */
  id: ProviderId;
  /** The provider's resource type, such as `ec2:volume` (AWS) or `Microsoft.Compute/disks` (Azure). */
  providerType: string;
  /** The Region (AWS) or location (Azure). Absent or empty means the Region `global` (Requirement 4, criterion 4). */
  region?: string;
  /** The zones that Azure Resource Graph gives for the resource. AWS reads no zones and leaves this absent. */
  zones?: string[];
  /** The resource name (Azure). Absent for AWS, where the reader derives the name from the Name tag or the ARN. */
  name?: string;
  /** The tags of the resource. */
  tags: Record<string, string>;
}

/**
 * The tags as `name=value` entries in name order, by UTF-16 code units (generic-resources design
 * choice 5). The Generic_Extension's Provider_Supports and the Compute Provider_Supports share it
 * (hall-polish Req 25.2).
 */
export function tagEntries(tags: Record<string, string>): string[] {
  return Object.keys(tags)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => `${name}=${tags[name] ?? ""}`);
}

/** The Regions whose resource list may be incomplete (generic-resources Requirement 4, criterion 6). */
export interface IncompleteResourceRegion {
  region: string;
  /** Why the list may be incomplete, such as the Region having no Resource Explorer index of its own. */
  problem: string;
}

/** The result of listing the resources of an AWS account through AWS Resource Explorer. */
export interface AwsResourceList {
  resources: ProviderResource[];
  /**
   * The Regions in which the account has no AWS Resource Explorer index of its own, so that the
   * list of that Region may be incomplete (Requirement 4 table; criterion 6).
   */
  incompleteRegions: IncompleteResourceRegion[];
}

/** The read client that lists the resources of the AWS account of a Cloud_Connection. */
export interface AwsResourceReadClient {
  listResources(): Promise<AwsResourceList>;
}

/** The result of listing the resources of an Azure subscription through Azure Resource Manager. */
export interface AzureResourceList {
  /** The resources of the subscription. The Requirement 4 table gives that this list is never incomplete. */
  resources: ProviderResource[];
  /**
   * True where Azure Resource Graph refused the query for the zones of the resources. No resource
   * then has `zones`, and each is reported in the Availability_Zone named after its Region
   * (Requirement 4 table; criterion 7).
   */
  zonesUnavailable: boolean;
}

/** The read client that lists the resources of the Azure subscription of a Cloud_Connection. */
export interface AzureResourceReadClient {
  listResources(): Promise<AzureResourceList>;
}

// ---------------------------------------------------------------------------------------------
// Network state values (network-topology design.md, design choice 3)
// ---------------------------------------------------------------------------------------------

/**
 * The state values that the Network_Extension's declaration, its Health_Rule conditions, its
 * readers, and its simulation share, so that no value is spelled twice (network-topology
 * design choice 3). The Virtual_Interface's fault status takes `no-fault` and `fault` only; a
 * Switch's and a Network's take all three values.
 */
export const NETWORK_STATE = {
  /** The Link_State of a Network_Port. */
  linkState: { up: "Up", down: "Down", unknown: "Unknown" },
  /** The Administrative_State of a Network_Port. */
  administrativeState: { up: "Up", down: "Down" },
  /** The Connection_State of a Virtual_Interface. */
  connectionState: {
    connected: "Connected",
    disconnected: "Disconnected",
    pending: "Pending",
    unknown: "Unknown",
  },
  /** The fault status of a Switch, a Network, or (without `warning`) a Virtual_Interface. */
  faultStatus: { noFault: "no-fault", warning: "warning", fault: "fault" },
  /** The kind of a Network. */
  networkKind: {
    vlan: "VLAN",
    portGroup: "port group",
    subnet: "subnet",
    virtualNetwork: "virtual network",
    other: "other",
  },
  /** How a Disconnect_Interface acts on a Virtual_Interface at the provider (Requirement 4, criterion 12). */
  disconnectMethod: { disconnect: "disconnect", block: "block", detach: "detach" },
} as const;

type NetworkStateValue<Field extends keyof typeof NETWORK_STATE> =
  (typeof NETWORK_STATE)[Field][keyof (typeof NETWORK_STATE)[Field]];

/** `Up`, `Down`, or `Unknown`. */
export type LinkState = NetworkStateValue<"linkState">;
/** `Up` or `Down`. */
export type AdministrativeState = NetworkStateValue<"administrativeState">;
/** `Connected`, `Disconnected`, `Pending`, or `Unknown`. */
export type ConnectionState = NetworkStateValue<"connectionState">;
/** `no-fault`, `warning`, or `fault`: the fault status of a Switch or a Network. */
export type FaultStatus = NetworkStateValue<"faultStatus">;
/** `no-fault` or `fault`: the fault status of a Virtual_Interface. */
export type InterfaceFaultStatus = Exclude<FaultStatus, "warning">;
/** `VLAN`, `port group`, `subnet`, `virtual network`, or `other`. */
export type NetworkKind = NetworkStateValue<"networkKind">;
/** `disconnect`, `block`, or `detach`. */
export type DisconnectMethod = NetworkStateValue<"disconnectMethod">;

// ---------------------------------------------------------------------------------------------
// Network interfaces and networks (network-topology design.md, design choice 7)
// ---------------------------------------------------------------------------------------------

/**
 * One network interface that a Production_Adapter lists, as the table of network-topology
 * Requirement 5 gives it: each interface attached to a VM, and on AWS each detached interface
 * that carries the Rackwalk record of a Disconnect_Interface (Requirement 8, criterion 17).
 */
export interface ProviderNetworkInterface {
  /**
   * The provider identifier: the ARN of the elastic network interface (AWS) or the ARM resource id
   * of the network interface (Azure), as the provider's list of all resources gives it.
   */
  id: ProviderId;
  /** The interface's `Name` tag or interface id (AWS), or its resource name (Azure). */
  name: string;
  /** The VM that the interface is attached to or, for a detached AWS interface, the VM that the record names. */
  vmProviderId: ProviderId;
  /** Six lowercase two-digit hexadecimal numbers separated by colons (design choice 3). */
  mac: string;
  /** The private and public IP addresses: IPv4 in dotted-decimal notation or IPv6 in RFC 5952 form. */
  ipAddresses: string[];
  /**
   * Disconnected where the interface is in the state that the second table of Requirement 8 gives
   * for the Connection_State Disconnected, Connected otherwise (Requirement 8, criterion 13).
   */
  connectionState: Extract<ConnectionState, "Connected" | "Disconnected">;
  /**
   * `block` for an Azure interface and an AWS primary interface, `detach` for an AWS secondary
   * interface (Requirement 5, criterion 18; the second table of Requirement 8).
   */
  disconnectMethod: Extract<DisconnectMethod, "block" | "detach">;
  /** The subnet Network that the interface belongs to. */
  subnetId: ProviderId;
  /** The VPC (AWS) or virtual network (Azure) Network of that subnet. */
  vpcId: ProviderId;
}

/**
 * One network that a Production_Adapter lists, as the table of network-topology Requirement 5
 * gives it: each subnet, and each VPC (AWS) or virtual network (Azure).
 */
export interface ProviderNetwork {
  /** The ARN (AWS) or the ARM resource id (Azure). */
  id: ProviderId;
  /** The `Name` tag or id (AWS), or the resource name (Azure). */
  name: string;
  /** The Region (AWS) or location (Azure). */
  region: string;
  /** The Availability_Zone where the provider gives one, as for an AWS subnet. */
  zone?: string;
  kind: Extract<NetworkKind, "subnet" | "virtual network">;
  /** The VLAN number, only where the provider reports one (neither AWS nor Azure does for these). */
  vlanId?: number;
  /**
   * For a subnet, the provider identifier of the virtual network (the VPC on AWS, the virtual
   * network on Azure) that holds it, as the provider reports it; absent for a virtual network
   * (network-topology design choice 15).
   */
  virtualNetworkId?: ProviderId;
}

/**
 * The read client that lists the network interfaces and networks of the AWS account of a
 * Cloud_Connection, with the Cloud_Connection's credentials (Requirement 5 table).
 */
export interface AwsNetworkReadClient {
  listNetworkInterfaces(): Promise<ProviderNetworkInterface[]>;
  listNetworks(): Promise<ProviderNetwork[]>;
}

/**
 * The read client that lists the network interfaces and networks of the Azure subscription of a
 * Cloud_Connection, with the Cloud_Connection's credentials (Requirement 5 table).
 */
export interface AzureNetworkReadClient {
  listNetworkInterfaces(): Promise<ProviderNetworkInterface[]>;
  listNetworks(): Promise<ProviderNetwork[]>;
}

// ---------------------------------------------------------------------------------------------
// Interface-operation steps (the second table of network-topology Requirement 8)
// ---------------------------------------------------------------------------------------------
//
// The operation clients below hold the steps through which a Provider_Support carries out
// Disconnect_Interface and Connect_Interface and checks their permission, as the second table of
// Requirement 8 gives them. The Production_Adapter builds each client from the requesting User's
// Cloud_Identity only, never from the Cloud_Connection's credentials. Every step that the
// provider refuses or that fails rejects with the provider's error unchanged, so that the
// Production_Adapter classifies it; only the AWS dry-run turns the refusal into an answer.

/**
 * The record of a Disconnect_Interface on an AWS network interface, written as tags on the
 * interface before the interface changes (Requirement 8, criterion 14).
 */
export type AwsInterfaceRecord =
  | {
      /** Primary interface: the security groups that the isolation group replaced. */
      method: "block";
      securityGroupIds: string[];
    }
  | {
      /** Secondary interface: the instance and device index that it was detached from. */
      method: "detach";
      /** The EC2 instance id, such as `i-0123456789abcdef0`. */
      instanceId: string;
      deviceIndex: number;
    };

/** What `describeNetworkInterface` gives for an AWS network interface. */
export interface AwsNetworkInterfaceDescription {
  /** The interface's ARN. */
  id: ProviderId;
  /** The Region that the ARN names. */
  region: string;
  /** The VPC id, such as `vpc-0123456789abcdef0`. */
  vpcId: string;
  /** The ids of the interface's current security groups. */
  securityGroupIds: string[];
  /** The interface's attachment; absent while the interface is attached to no instance. */
  attachment?: {
    attachmentId: string;
    /** The EC2 instance id. */
    instanceId: string;
    /** 0 for the primary interface. */
    deviceIndex: number;
  };
  /** The record of an earlier Disconnect_Interface; absent where the interface carries none. */
  record?: AwsInterfaceRecord;
}

/** One request of an AWS interface Operation, as a dry-run sends it with `DryRun`. */
export type AwsInterfaceRequest =
  | { step: "replaceSecurityGroups"; securityGroupIds: string[] }
  | { step: "writeRecord"; record: AwsInterfaceRecord }
  | { step: "removeRecord" }
  | { step: "createIsolationGroup"; vpcId: string }
  | { step: "detach"; attachmentId: string }
  | { step: "attach"; instanceId: string; deviceIndex: number };

/**
 * The steps of the AWS columns of the second table of Requirement 8: the isolation group (a
 * security group without rules in the interface's VPC) for a primary interface, the detach for a
 * secondary one, the record as tags on the interface, and the permission check as dry-runs.
 * `interfaceId` is always the interface's ARN, and each request goes to the Region it names.
 */
export interface AwsInterfaceOperationClient {
  /** The interface's VPC, security groups, attachment, and record. */
  describeNetworkInterface(interfaceId: ProviderId): Promise<AwsNetworkInterfaceDescription>;
  /** The id of the VPC's isolation group, found by its Rackwalk tag, or `undefined` where the VPC holds none. */
  findIsolationGroup(region: string, vpcId: string): Promise<string | undefined>;
  /**
   * Creates the VPC's isolation group with its Rackwalk tag and revokes the default allow-all
   * egress rule, so that the group lets no traffic pass (Requirement 8, criterion 16); gives its id.
   */
  createIsolationGroup(region: string, vpcId: string): Promise<string>;
  /** Writes the record as tags on the interface. */
  writeRecord(interfaceId: ProviderId, record: AwsInterfaceRecord): Promise<void>;
  /** Removes the record tags from the interface. */
  removeRecord(interfaceId: ProviderId): Promise<void>;
  /** Replaces the interface's security groups with the given ones. */
  replaceSecurityGroups(interfaceId: ProviderId, securityGroupIds: string[]): Promise<void>;
  /** Detaches the interface from its instance. */
  detach(interfaceId: ProviderId, attachmentId: string): Promise<void>;
  /** Attaches the interface to the instance at the device index. */
  attach(interfaceId: ProviderId, instanceId: string, deviceIndex: number): Promise<void>;
  /**
   * Sends the request with `DryRun`, which changes no resource: `DryRunOperation` gives
   * Permitted, `UnauthorizedOperation` Refused, and any other answer Unknown.
   */
  dryRun(interfaceId: ProviderId, request: AwsInterfaceRequest): Promise<OperationPermission>;
}

/**
 * The record of a Disconnect_Interface on an Azure network interface, written as tags on the
 * interface before the interface changes (Requirement 8, criterion 14).
 */
export interface AzureInterfaceRecord {
  method: "block";
  /** The network security group that the isolation group replaced, or `null` where it had none. */
  networkSecurityGroupId: ProviderId | null;
}

/** What `describeNetworkInterface` gives for an Azure network interface. */
export interface AzureNetworkInterfaceDescription {
  /** The interface's ARM resource id. */
  id: ProviderId;
  subscriptionId: string;
  resourceGroup: string;
  /** The interface's location. */
  region: string;
  /** The interface's network security group; absent where it has none. */
  networkSecurityGroupId?: ProviderId;
  /** The record of an earlier Disconnect_Interface; absent where the interface carries none. */
  record?: AzureInterfaceRecord;
}

/** One permission that the provider grants the caller at a scope: the actions and the actions excluded from them. */
export interface ProviderPermission {
  readonly actions?: readonly string[] | undefined;
  readonly notActions?: readonly string[] | undefined;
}

/**
 * The steps of the Azure column of the second table of Requirement 8: the isolation group (a
 * network security group, in the interface's subscription and region, whose rules deny all
 * inbound and all outbound traffic), the record as tags on the interface, and the permission
 * check as the permitted actions at a scope. `interfaceId` is the interface's ARM resource id.
 */
export interface AzureInterfaceOperationClient {
  /** The interface's network security group and record. */
  describeNetworkInterface(interfaceId: ProviderId): Promise<AzureNetworkInterfaceDescription>;
  /** The id of the isolation group of the subscription and region, found by its Rackwalk tag, or `undefined` where there is none. */
  findIsolationGroup(subscriptionId: string, region: string): Promise<ProviderId | undefined>;
  /**
   * Creates the isolation group of the subscription and region in the resource group, with its
   * Rackwalk tag and rules that deny all inbound and all outbound traffic (Requirement 8,
   * criterion 16); gives its id.
   */
  createIsolationGroup(
    subscriptionId: string,
    resourceGroup: string,
    region: string,
  ): Promise<ProviderId>;
  /** Writes the record as tags on the interface. */
  writeRecord(interfaceId: ProviderId, record: AzureInterfaceRecord): Promise<void>;
  /** Removes the record tags from the interface. */
  removeRecord(interfaceId: ProviderId): Promise<void>;
  /** Sets the interface's network security group, or removes it where `networkSecurityGroupId` is `null`. */
  setNetworkSecurityGroup(
    interfaceId: ProviderId,
    networkSecurityGroupId: ProviderId | null,
  ): Promise<void>;
  /** The permitted actions of the caller at the scope, through `Permissions - List For Resource`. */
  permissionsForResource(scope: ProviderId): Promise<readonly ProviderPermission[]>;
}
