// The AWS Provider_Support of the Network_Extension (design.md, "The Provider_Supports" and
// design choice 10; Requirement 5 table and the AWS columns of the second table of Requirement 8).
//
// The reader reports Virtual_Interface, Network, and Network_Membership, and lists Network_Port
// among its kinds only so that it covers `network-interfaces` (see `NETWORK_READER_KINDS`). It lists the network
// interfaces and networks of the account through the backend's AWS read client, which holds the
// Cloud_Connection's credentials, and maps each record through `shared.ts`: each interface a
// Virtual_Interface of the instance it is attached to or, for a detached interface that carries
// the record, of the instance that the record names (Req 8.17); each subnet a Network of kind
// `subnet` in its zone; each VPC a Network of kind `virtual network` in no single zone. AWS exposes
// no Hosts, so the reader reports no Network_Port of a Host and no cabling (Req 5.15); its
// Switches, Network_Ports, and Network_Cables are the Virtual_Switches that it appends through
// `deriveVirtualSwitches` (Req 5.21, 14.1), which covers `virtual-switches`.
//
// The two Operation entries run under the operation client that the Production_Adapter builds
// from the requesting User's Cloud_Identity (`ProviderOperationContext.client`). The disconnect
// method follows from the interface's attachment: device index 0 (the primary interface) is
// `block`, any other `detach` (Req 5.18).
// - Disconnect_Interface, block: find the VPC's isolation group or create it (Req 8.16), record the
//   interface's security groups as tags (Req 8.14), then replace them with the isolation group.
//   An interface whose only security group is already the isolation group is left as it is, so
//   that its record is never overwritten with the isolation group.
// - Disconnect_Interface, detach: record the instance and the device index (Req 8.14), then detach.
// - Connect_Interface: put the recorded security groups back, or attach the interface to the
//   recorded instance at the recorded device index, then remove the record. Without a record it
//   rejects and changes nothing (Req 8.15). A refused attach rejects with the provider's error and
//   keeps the record (Req 8.18).
// - `checkPermission` dry-runs each request of the Operation (Req 8.11, second table): Permitted
//   only where every dry-run is Permitted, Refused where any is Refused.
// A step that AWS refuses rejects with the provider's error unchanged, so that the
// Production_Adapter classifies it. No credential reaches this module.
//
// `awsVirtualInterfaceConsoleLink` builds the Console_Link of a Virtual_Interface (hall-polish
// Req 19.9, design choice 20) from its network-interface ARN alone, without a provider request:
// the EC2 console's detail page of the network interface on the Region host,
// `https://<Region>.console.aws.amazon.com/ec2/home?region=<Region>#NetworkInterface:networkInterfaceId=<id>`.
// The AWS EC2 User Guide documents this page: in the EC2 console
// (https://console.aws.amazon.com/ec2/), "Network interfaces" lists the interfaces and the
// "Network interface ID" link opens the interface's detail page
// (https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ena-express-list-view.html). The guide
// does not write out the address of that page, so the fragment follows the form of the instance
// view of design choice 20 (`#InstanceDetails:instanceId=<id>`) and is still to be confirmed
// against a live console. An identifier that is no network-interface ARN, any other
// kind, and the Government and China partitions, whose consoles are on other hosts, get none
// (hall-polish decisions item 32).
import type {
  AwsInterfaceOperationClient,
  AwsInterfaceRequest,
  AwsNetworkInterfaceDescription,
  AwsNetworkReadClient,
  ConsoleLinkTarget,
  OperationPermission,
  ProviderKindReader,
  ProviderOperationResult,
  ProviderOperationSupport,
  ProviderSupport,
} from "@rackwalk/contract";
import { NETWORK_STATE } from "@rackwalk/contract";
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

/** The device index of an instance's primary network interface, which AWS never detaches. */
const PRIMARY_DEVICE_INDEX = 0;

/** AWS reports only that it accepted each request (as for the VM Operations). */
const ACCEPTED: ProviderOperationResult = { completion: "accepted" };

type Attachment = NonNullable<AwsNetworkInterfaceDescription["attachment"]>;

/** Whether the attachment is that of the instance's primary interface: the block method. */
function isPrimary(attachment: Attachment): boolean {
  return attachment.deviceIndex === PRIMARY_DEVICE_INDEX;
}

/** The interface is attached to no instance, so Disconnect_Interface has nothing to disconnect. */
function notAttached(): InterfaceOperationError {
  return new InterfaceOperationError(
    "Conflict",
    "The network interface is attached to no instance, so Disconnect_Interface changes nothing.",
  );
}

/** Connect_Interface on a detached interface that carries no record (Req 8.15 for detach). */
function attachmentNotRecorded(): InterfaceOperationError {
  return new InterfaceOperationError(
    "Conflict",
    "The instance and device index from which the Virtual_Interface was detached are not " +
      "recorded, so Connect_Interface cannot attach it again. Nothing was changed at the provider.",
  );
}

// ---------------------------------------------------------------------------------------------
// The reader (Requirement 5 table)
// ---------------------------------------------------------------------------------------------

/** The reader of Virtual_Interface, Network, and Network_Membership. */
export const AWS_NETWORK_READER: ProviderKindReader<AwsNetworkReadClient> = {
  kinds: NETWORK_READER_KINDS,
  features: NETWORK_READER_FEATURES,
  async read({ client }) {
    // A refused or failed list rejects here, so nothing is reported, derived items included.
    const [listedInterfaces, listed] = await Promise.all([
      client.listNetworkInterfaces(),
      client.listNetworks(),
    ]);
    // The read client gives the instance ARN, which is the VM's provider identifier, and for a
    // detached interface the ARN of the instance that the record names (Req 8.17).
    const interfaces = listedInterfaces.map((record) =>
      virtualInterfaceComponent(record, record.vmProviderId),
    );
    const networks = listed.map(networkEntity);
    // The Virtual_Switches of the subnets and VPCs (Req 5.21, 14.1).
    const derived = deriveVirtualSwitches({
      networks,
      interfaces,
      virtualNetworkOf: virtualNetworksOf(listed),
    });
    return {
      components: [...interfaces, ...derived.components],
      entities: [...networks, ...derived.entities],
      links: derived.links,
    };
  },
};

// ---------------------------------------------------------------------------------------------
// Disconnect_Interface (the AWS columns of the second table of Requirement 8)
// ---------------------------------------------------------------------------------------------

/** Dry-runs each request and combines the answers. */
async function dryRunAll(
  client: AwsInterfaceOperationClient,
  interfaceId: AwsNetworkInterfaceDescription["id"],
  requests: readonly AwsInterfaceRequest[],
): Promise<OperationPermission> {
  const answers = await Promise.all(requests.map((request) => client.dryRun(interfaceId, request)));
  return combinePermissions(answers);
}

/** The entry of Disconnect_Interface. */
export const AWS_DISCONNECT_INTERFACE: ProviderOperationSupport<AwsInterfaceOperationClient> = {
  operation: NETWORK_OPERATIONS.disconnect,
  async run({ client, target }) {
    const interfaceId = target.providerId;
    const description = await client.describeNetworkInterface(interfaceId);
    const { attachment } = description;
    if (attachment === undefined) {
      throw notAttached();
    }
    if (isPrimary(attachment)) {
      // The isolation group exists before the interface changes (Req 8.16).
      const isolationGroup =
        (await client.findIsolationGroup(description.region, description.vpcId)) ??
        (await client.createIsolationGroup(description.region, description.vpcId));
      const securityGroupIds = description.securityGroupIds.filter(
        (groupId) => groupId !== isolationGroup,
      );
      if (securityGroupIds.length === 0) {
        // Already isolated: keep the record that names the earlier security groups.
        return ACCEPTED;
      }
      // The record is made before the interface changes (Req 8.14).
      await client.writeRecord(interfaceId, { method: "block", securityGroupIds });
      await client.replaceSecurityGroups(interfaceId, [isolationGroup]);
      return ACCEPTED;
    }
    await client.writeRecord(interfaceId, {
      method: "detach",
      instanceId: attachment.instanceId,
      deviceIndex: attachment.deviceIndex,
    });
    await client.detach(interfaceId, attachment.attachmentId);
    return ACCEPTED;
  },
  async checkPermission({ client, target }) {
    const interfaceId = target.providerId;
    const description = await client.describeNetworkInterface(interfaceId);
    const { attachment } = description;
    if (attachment === undefined) {
      return "Unknown";
    }
    if (isPrimary(attachment)) {
      const isolationGroup = await client.findIsolationGroup(description.region, description.vpcId);
      // The change of the security groups, the tag, and, where the VPC holds no isolation group,
      // its creation. Without the group, the change dry-runs with the current groups.
      return dryRunAll(client, interfaceId, [
        {
          step: "replaceSecurityGroups",
          securityGroupIds:
            isolationGroup === undefined ? description.securityGroupIds : [isolationGroup],
        },
        {
          step: "writeRecord",
          record: { method: "block", securityGroupIds: description.securityGroupIds },
        },
        ...(isolationGroup === undefined
          ? [{ step: "createIsolationGroup", vpcId: description.vpcId } as const]
          : []),
      ]);
    }
    return dryRunAll(client, interfaceId, [
      { step: "detach", attachmentId: attachment.attachmentId },
      {
        step: "writeRecord",
        record: {
          method: "detach",
          instanceId: attachment.instanceId,
          deviceIndex: attachment.deviceIndex,
        },
      },
    ]);
  },
};

// ---------------------------------------------------------------------------------------------
// Connect_Interface (the AWS columns of the second table of Requirement 8)
// ---------------------------------------------------------------------------------------------

/** The entry of Connect_Interface. */
export const AWS_CONNECT_INTERFACE: ProviderOperationSupport<AwsInterfaceOperationClient> = {
  operation: NETWORK_OPERATIONS.connect,
  async run({ client, target }) {
    const interfaceId = target.providerId;
    const description = await client.describeNetworkInterface(interfaceId);
    const { attachment, record } = description;
    if (record === undefined) {
      // Nothing is sent: the earlier state is unknown (Req 8.15).
      throw attachment === undefined || !isPrimary(attachment)
        ? attachmentNotRecorded()
        : trafficRulesNotRecorded();
    }
    if (record.method === NETWORK_STATE.disconnectMethod.block) {
      await client.replaceSecurityGroups(interfaceId, record.securityGroupIds);
    } else if (attachment === undefined) {
      // A refused attach rejects here, before the record is removed (Req 8.18).
      await client.attach(interfaceId, record.instanceId, record.deviceIndex);
    }
    await client.removeRecord(interfaceId);
    return ACCEPTED;
  },
  async checkPermission({ client, target }) {
    const interfaceId = target.providerId;
    const description = await client.describeNetworkInterface(interfaceId);
    const { attachment, record } = description;
    if (record === undefined) {
      // No request would be sent, so there is nothing to ask AWS about.
      return "Unknown";
    }
    const restore: AwsInterfaceRequest[] =
      record.method === NETWORK_STATE.disconnectMethod.block
        ? [{ step: "replaceSecurityGroups", securityGroupIds: record.securityGroupIds }]
        : attachment === undefined
          ? [{ step: "attach", instanceId: record.instanceId, deviceIndex: record.deviceIndex }]
          : [];
    return dryRunAll(client, interfaceId, [...restore, { step: "removeRecord" }]);
  },
};

/** The two interface-operation entries, which cover the `interface-operations` feature. */
export const AWS_INTERFACE_OPERATION_ENTRIES: readonly ProviderOperationSupport<AwsInterfaceOperationClient>[] =
  Object.freeze([AWS_DISCONNECT_INTERFACE, AWS_CONNECT_INTERFACE]);

// ---------------------------------------------------------------------------------------------
// The Console_Link (hall-polish Req 19.9)
// ---------------------------------------------------------------------------------------------

/** An EC2 network-interface ARN in the commercial partition: its Region and interface id. */
const COMMERCIAL_INTERFACE_ARN =
  /^arn:aws:ec2:([a-z0-9]+(?:-[a-z0-9]+)*):\d*:network-interface\/(eni-[0-9a-zA-Z]+)$/;

/**
 * The Console_Link of a Virtual_Interface: the EC2 console's detail page of the network interface
 * that its ARN names, on the Region host, or undefined for any other kind, for an identifier that
 * is no network-interface ARN, and outside the commercial partition. Pure.
 */
export function awsVirtualInterfaceConsoleLink(target: ConsoleLinkTarget): string | undefined {
  if (target.kind !== NETWORK_KINDS.virtualInterface) return undefined;
  const match = COMMERCIAL_INTERFACE_ARN.exec(target.providerId);
  const region = match?.[1];
  const interfaceId = match?.[2];
  if (region === undefined || interfaceId === undefined) return undefined;
  const regionValue = encodeURIComponent(region);
  return (
    `https://${region}.console.aws.amazon.com/ec2/home?region=${regionValue}` +
    `#NetworkInterface:networkInterfaceId=${encodeURIComponent(interfaceId)}`
  );
}

/**
 * The AWS Provider_Support: it covers `network-interfaces` through its reader's kinds and
 * `interface-operations` through its two entries, and not `network-cabling`.
 * The reader uses the Cloud_Connection's read client and the entries the User's Cloud_Identity
 * client. `consoleLink` builds the Console_Link of each Virtual_Interface.
 */
export const AWS_NETWORK_SUPPORT: ProviderSupport<
  AwsNetworkReadClient & AwsInterfaceOperationClient
> = {
  readers: [AWS_NETWORK_READER],
  operations: [...AWS_INTERFACE_OPERATION_ENTRIES],
  consoleLink: awsVirtualInterfaceConsoleLink,
};
