// The interface-operation steps of the Azure operation client (network-topology design.md, design
// choice 11; the Azure column of the second table of network-topology Requirement 8, criteria 9 to
// 16). `azureInterfaceOperationSteps` gives the `AzureInterfaceOperationClient` steps over the ARM
// transport that `azureOperationClient` builds from the requesting User's Cloud_Identity token, so
// every step goes to the ARM endpoint only and with that token only (administration Req 2.8).
//
// - `describeNetworkInterface` reads the interface (`Network Interfaces - Get`): its subscription
//   and resource group from its id, its location, its network security group, and the record that
//   its tags hold (`network-tags.ts`).
// - `findIsolationGroup` lists the subscription's network security groups (`Network Security
//   Groups - List All`, paged) and gives the one in the region that carries the isolation tag, the
//   lowest id first where several do.
// - `createIsolationGroup` creates the isolation group in the resource group (`Network Security
//   Groups - Create Or Update`, with `If-None-Match: *` so that no existing group is overwritten):
//   the isolation tag and two rules at priority 100 that deny all inbound and all outbound traffic,
//   ahead of every default rule. It waits on ARM's asynchronous operation.
// - `writeRecord` and `removeRecord` read the interface's tags and write them back with the record
//   tags set or removed (`Network Interfaces - Update Tags`), keeping every other tag. The tags are
//   written with `Microsoft.Network/networkInterfaces/write`, the action of the association change.
// - `setNetworkSecurityGroup` reads the interface, sets or removes its network security group, and
//   writes it back (`Network Interfaces - Create Or Update`, with `If-Match` on the etag that the
//   read gave, so a concurrent change is not lost), waiting on ARM's asynchronous operation as
//   `runVmAction` does.
// - `permissionsForResource` is the operation client's own (`Permissions - List For Resource`).
//
// A step that ARM refuses or that fails rejects with the `AzureArmError` of ARM's answer.
import type {
  AzureInterfaceOperationClient,
  AzureNetworkInterfaceDescription,
  ProviderId,
} from "@rackwalk/contract";
import {
  azureIsolationGroupTags,
  azureRecordTags,
  isAzureIsolationGroup,
  isAzureRecordTag,
  readAzureRecord,
  withoutAzureRecordTags,
} from "./network-tags.js";
import type { AzureFetchResponse } from "./operation-client.js";

/** The Network API version of the network interface and network security group requests. */
export const AZURE_NETWORK_API_VERSION = "2024-05-01";

/** The priority of the isolation group's deny-all rules: the highest that Azure allows. */
const DENY_ALL_PRIORITY = 100;

/** The ARM requests that the steps send; `azureOperationClient` builds it. */
export interface AzureArmTransport {
  /** The ARM endpoint, without a trailing slash. */
  readonly arm: string;
  /**
   * Sends one request to the ARM endpoint with the User's token, the body as JSON; rejects with
   * an `AzureArmError` where ARM answers with an error or the URL is of another origin.
   */
  request(
    method: "GET" | "PUT" | "PATCH",
    url: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ): Promise<AzureFetchResponse>;
  /** Resolves once the asynchronous operation of ARM's answer, where it gives one, has succeeded. */
  awaitCompletion(first: AzureFetchResponse): Promise<void>;
  /** The error of a request that the steps refuse to send. */
  armError(code: string): Error;
}

/** The fields of an ARM network interface that the steps read. */
interface ArmNetworkInterface {
  id?: unknown;
  location?: unknown;
  etag?: unknown;
  tags?: unknown;
  properties?: { networkSecurityGroup?: { id?: unknown } | null; [key: string]: unknown };
  [key: string]: unknown;
}

/** The fields of an ARM network security group that the steps read. */
interface ArmNetworkSecurityGroup {
  id?: unknown;
  location?: unknown;
  tags?: unknown;
}

const NIC_ID =
  /^\/subscriptions\/([^/?#]+)\/resourceGroups\/([^/?#]+)\/providers\/Microsoft\.Network\/networkInterfaces\/([^/?#]+)$/i;

/** An Azure location without case or spaces, as ARM compares it. */
function normalLocation(location: string): string {
  return location.replace(/\s+/g, "").toLowerCase();
}

/** The string tags of an ARM resource. */
function tagsOf(value: unknown): Record<string, string> {
  const tags: Record<string, string> = {};
  if (typeof value !== "object" || value === null) return tags;
  for (const [key, tag] of Object.entries(value)) {
    if (typeof tag === "string") tags[key] = tag;
  }
  return tags;
}

/** The query of the Network API version. */
function networkQuery(): string {
  return new URLSearchParams({ "api-version": AZURE_NETWORK_API_VERSION }).toString();
}

/**
 * The `AzureInterfaceOperationClient` steps over the transport, but for `permissionsForResource`,
 * which the operation client gives.
 */
export function azureInterfaceOperationSteps(
  transport: AzureArmTransport,
): Omit<AzureInterfaceOperationClient, "permissionsForResource"> {
  const { arm } = transport;

  /** The parts of a network interface id; rejects an id of any other shape before any request. */
  const nicParts = (interfaceId: ProviderId) => {
    const match = NIC_ID.exec(interfaceId);
    if (match === null) throw transport.armError("InvalidResourceId");
    return { subscriptionId: match[1] as string, resourceGroup: match[2] as string };
  };
  const nicUrl = (interfaceId: ProviderId) => {
    nicParts(interfaceId);
    return `${arm}${interfaceId}?${networkQuery()}`;
  };
  const readNic = async (interfaceId: ProviderId): Promise<ArmNetworkInterface> => {
    const response = await transport.request("GET", nicUrl(interfaceId));
    const body = (await response.json()) as ArmNetworkInterface | null;
    return typeof body === "object" && body !== null ? body : {};
  };
  const writeTags = async (interfaceId: ProviderId, tags: Record<string, string>) => {
    const response = await transport.request("PATCH", nicUrl(interfaceId), { tags });
    await transport.awaitCompletion(response);
  };

  return {
    async describeNetworkInterface(interfaceId) {
      const { subscriptionId, resourceGroup } = nicParts(interfaceId);
      const nic = await readNic(interfaceId);
      const nsgId = nic.properties?.networkSecurityGroup?.id;
      const record = readAzureRecord(tagsOf(nic.tags));
      const description: AzureNetworkInterfaceDescription = {
        id: (typeof nic.id === "string" && nic.id !== "" ? nic.id : interfaceId) as ProviderId,
        subscriptionId,
        resourceGroup,
        region: typeof nic.location === "string" ? nic.location : "",
        ...(typeof nsgId === "string" && nsgId !== ""
          ? { networkSecurityGroupId: nsgId as ProviderId }
          : {}),
        ...(record !== undefined ? { record } : {}),
      };
      return description;
    },

    async findIsolationGroup(subscriptionId, region) {
      const wanted = normalLocation(region);
      const found: string[] = [];
      let next: string | undefined =
        `${arm}/subscriptions/${encodeURIComponent(subscriptionId)}/providers/Microsoft.Network/networkSecurityGroups?${networkQuery()}`;
      while (next !== undefined) {
        const response = await transport.request("GET", next);
        const body = (await response.json()) as {
          value?: ArmNetworkSecurityGroup[];
          nextLink?: unknown;
        } | null;
        for (const group of body?.value ?? []) {
          if (
            typeof group.id === "string" &&
            group.id !== "" &&
            typeof group.location === "string" &&
            normalLocation(group.location) === wanted &&
            isAzureIsolationGroup(tagsOf(group.tags))
          ) {
            found.push(group.id);
          }
        }
        next =
          typeof body?.nextLink === "string" && body.nextLink !== "" ? body.nextLink : undefined;
      }
      found.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      return found[0] as ProviderId | undefined;
    },

    async createIsolationGroup(subscriptionId, resourceGroup, region) {
      const location = normalLocation(region);
      const name = `rackwalk-isolation-${location.replace(/[^a-z0-9]/g, "")}`;
      const path = `/subscriptions/${encodeURIComponent(subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Network/networkSecurityGroups/${name}`;
      const rule = (direction: "Inbound" | "Outbound") => ({
        name: `rackwalk-deny-all-${direction.toLowerCase()}`,
        properties: {
          priority: DENY_ALL_PRIORITY,
          direction,
          access: "Deny",
          protocol: "*",
          sourceAddressPrefix: "*",
          sourcePortRange: "*",
          destinationAddressPrefix: "*",
          destinationPortRange: "*",
        },
      });
      const response = await transport.request(
        "PUT",
        `${arm}${path}?${networkQuery()}`,
        {
          location,
          tags: azureIsolationGroupTags(),
          properties: { securityRules: [rule("Inbound"), rule("Outbound")] },
        },
        { "If-None-Match": "*" },
      );
      const body = (await response.json().catch(() => undefined)) as
        | ArmNetworkSecurityGroup
        | undefined;
      await transport.awaitCompletion(response);
      return (typeof body?.id === "string" && body.id !== "" ? body.id : path) as ProviderId;
    },

    async writeRecord(interfaceId, record) {
      const nic = await readNic(interfaceId);
      await writeTags(interfaceId, {
        ...withoutAzureRecordTags(tagsOf(nic.tags)),
        ...azureRecordTags(record),
      });
    },

    async removeRecord(interfaceId) {
      const nic = await readNic(interfaceId);
      const tags = tagsOf(nic.tags);
      if (!Object.keys(tags).some(isAzureRecordTag)) return;
      await writeTags(interfaceId, withoutAzureRecordTags(tags));
    },

    async setNetworkSecurityGroup(interfaceId, networkSecurityGroupId) {
      const nic = await readNic(interfaceId);
      // Without `networkSecurityGroup`, the write removes the interface's network security group.
      const properties: Record<string, unknown> = Object.fromEntries(
        Object.entries(nic.properties ?? {}).filter(([key]) => key !== "networkSecurityGroup"),
      );
      if (networkSecurityGroupId !== null) {
        properties.networkSecurityGroup = { id: networkSecurityGroupId };
      }
      const response = await transport.request(
        "PUT",
        nicUrl(interfaceId),
        { ...nic, properties },
        typeof nic.etag === "string" && nic.etag !== "" ? { "If-Match": nic.etag } : {},
      );
      await transport.awaitCompletion(response);
    },
  };
}
