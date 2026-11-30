// The Azure provider client (administration design.md, "ProductionAdapter (backend)" and design
// choices 12 and 18; administration Req 2.2, 2.7, 2.24, 2.25).
//
// `AzureClient` implements `ProviderClient` over Azure Resource Manager (ARM). It is built from the
// Cloud_Connection's service principal (`tenantId`, `clientId`, `clientSecret`) and `subscriptionId`,
// which it reads from the Cloud_Connection's `CredentialSource` at each request, and it talks to the
// public ARM endpoint unless the Cloud_Connection sets one for a sovereign cloud. It is used for read
// requests only (Req 2.7): its API surface holds reads only, and no Operation reaches it.
//
// Reads.
// - `listVirtualMachines` lists the subscription's virtual machines across all Regions in one
//   `Virtual Machines - List All` call with `statusOnly=true`, which gives each machine's run-time
//   status, and groups them by `location` (design choice 18). A Region appears only where it holds
//   a machine, so the readers report no Region without an entity (Req 2.24).
// - `listAvailabilityStatuses` reads the Resource Health availability statuses of the
//   subscription's virtual machines, keyed by the machine's resource identifier in lower case,
//   because ARM compares resource identifiers without case.
// - `vmSizes` reads the vCPU count and memory of each virtual machine size of one location, which
//   the machine record does not carry. The answer of each location is kept for the client's life.
// - `readOne` reads one virtual machine, its availability status, and its size, and maps them
//   through `azureRawVm`, with the Pending Power_State while an Azure VM Operation is between its
//   requests (`isTransitionPending`, Req 2.17).
// - `listResources` lists every resource of the subscription with Resource Manager `Resources -
//   List`, then reads the zones of the zonal resources from Azure Resource Graph, keyed by the
//   lower-cased resource id (generic-resources design.md, design choice 9; generic-resources Req
//   4.1, 4.3, 4.5, 4.7). A refused Resource Graph query leaves every resource without zones and
//   sets `zonesUnavailable`; every other error rejects.
// - `listNetworkInterfaces` and `listNetworks` read the network interfaces and networks of the
//   table of network-topology Requirement 5 (network-topology design.md, design choices 7 and 11):
//   ARM `Network Interfaces - List All`, `Virtual Networks - List All` (with their subnets),
//   `Network Security Groups - List All` (to find the isolation group by its Rackwalk tag,
//   `network-tags.ts`), and, only where an interface names a public IP address by id alone,
//   `Public IP Addresses - List All`. Each interface attached to a virtual machine gives one
//   `ProviderNetworkInterface` with the disconnect method `block`, Disconnected where its network
//   security group is an isolation group (Requirement 8, criterion 13). Ids stay as ARM gives them;
//   ARM compares them without case, and so do the readers. No `@azure/arm-network` SDK is a
//   dependency, so `createAzureSdkApis` builds these calls over the ARM REST API with the compute
//   client's credential, endpoint, and token scope (`createAzureNetworkRestApis`). A refused list
//   rejects, and `classifyAzureError` classifies it as for every other read.
//
// Authentication acquires an ARM token with the service principal (Req 1.4, 2.2).
//
// Errors. `classifyReadError` maps an ARM `AuthorizationFailed` answer to a refused read (Req 2.25),
// an identity error, a 401 answer, and missing credentials to an authentication error, a 429 answer
// to a rate-limit response with the provider's retry period, and every other ARM answer to a
// provider error. A problem text names the HTTP status and the ARM error code only, never the
// error's message, which can echo request details.
//
// The SDK clients and the credential reach the client through `AzureApis`, a narrow interface of
// the read calls it makes, so tests pass fakes and no test reaches Azure. `createAzureSdkApis`
// builds the real ones.
import { ComputeManagementClient } from "@azure/arm-compute";
import { ResourceGraphClient } from "@azure/arm-resourcegraph";
import { MicrosoftResourceHealth } from "@azure/arm-resourcehealth";
import { ResourceManagementClient } from "@azure/arm-resources";
import { ClientSecretCredential } from "@azure/identity";
import {
  type AdapterResult,
  type AuthResult,
  type AzureNetworkReadClient,
  type AzureResourceList,
  type AzureResourceReadClient,
  COMPUTE_KINDS,
  type ItemKey,
  NETWORK_STATE,
  type ProviderId,
  type ProviderNetwork,
  type ProviderNetworkInterface,
  ProviderOperationError,
  type ProviderResource,
  type RawVm,
  type ReadResult,
  STATUS_SIGNAL,
  type VmFields,
  zoneOrRegion,
} from "@rackwalk/contract";
import type { SecretValue } from "../../config/secrets.js";
import type { CredentialSource } from "../factory.js";
import type {
  ClassifiedOperationError,
  ClassifiedReadError,
  ProviderClient,
} from "../production-adapter.js";
import { type Clock, SYSTEM_CLOCK } from "../runtime.js";
import {
  InvalidVmTargetError,
  OperationCredentialsError,
  SuspendedPowerOffError,
} from "../vm-operation-support.js";
import { isAzureIsolationGroup } from "./network-tags.js";
import { AZURE_PENDING_TRANSITIONS, type AzurePendingTransitions } from "./pending-transitions.js";
import { azureInstanceViewState, azurePowerState } from "./power-state.js";
import { type AzureStatusInput, azureStatus } from "./status.js";

// ---------------------------------------------------------------------------------------------
// The narrow ARM interface
// ---------------------------------------------------------------------------------------------

/** One instance view status, as ARM gives it. */
export interface AzureInstanceViewStatus {
  readonly code?: string | undefined;
  readonly time?: Date | undefined;
}

/** The fields of an ARM virtual machine that the client reads. */
export interface AzureVirtualMachine {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly location?: string | undefined;
  readonly zones?: readonly string[] | undefined;
  readonly hardwareProfile?:
    | {
        readonly vmSize?: string | undefined;
        readonly vmSizeProperties?: { readonly vCPUsAvailable?: number | undefined } | undefined;
      }
    | undefined;
  readonly additionalCapabilities?:
    | { readonly hibernationEnabled?: boolean | undefined }
    | undefined;
  readonly instanceView?:
    | { readonly statuses?: readonly AzureInstanceViewStatus[] | undefined }
    | undefined;
  readonly timeCreated?: Date | undefined;
}

/** The fields of a Resource Health availability status that the client reads. */
export interface AzureAvailabilityStatus {
  readonly id?: string | undefined;
  readonly properties?:
    | {
        readonly availabilityState?: string | undefined;
        readonly reasonType?: string | undefined;
      }
    | undefined;
}

/** The fields of a virtual machine size that the client reads. */
export interface AzureVirtualMachineSize {
  readonly name?: string | undefined;
  readonly numberOfCores?: number | undefined;
  readonly memoryInMB?: number | undefined;
}

/** An ARM access token, as `@azure/identity` gives it. */
export interface AzureAccessToken {
  readonly token: string;
}

/** The fields of a Resource Manager `GenericResourceExpanded` that the client reads. */
export interface AzureGenericResource {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly type?: string | undefined;
  readonly location?: string | undefined;
  readonly tags?: Readonly<Record<string, string>> | undefined;
}

/** A Resource Graph query request, as `@azure/arm-resourcegraph` takes it. */
export interface AzureResourceGraphQuery {
  readonly subscriptions: string[];
  readonly query: string;
  readonly options: {
    readonly top: number;
    readonly skipToken?: string;
    readonly resultFormat: "objectArray";
  };
}

/** The fields of a Resource Graph query answer that the client reads. */
export interface AzureResourceGraphResponse {
  /** The token of the next page, where there is one. */
  readonly skipToken?: string | undefined;
  /** The rows of the page: with `objectArray`, one object per row. */
  readonly data: unknown;
}

/** A reference to another ARM resource, by its id. */
export interface AzureSubResource {
  readonly id?: string | undefined;
}

/** The fields of a public IP address that the client reads. */
export interface AzurePublicIpAddress {
  readonly id?: string | undefined;
  /** The address itself; ARM leaves it out of a reference inside a network interface. */
  readonly ipAddress?: string | undefined;
}

/** The fields of one IP configuration of a network interface that the client reads. */
export interface AzureNetworkInterfaceIpConfiguration {
  readonly primary?: boolean | undefined;
  readonly privateIPAddress?: string | undefined;
  readonly publicIPAddress?: AzurePublicIpAddress | undefined;
  readonly subnet?: AzureSubResource | undefined;
}

/**
 * The fields of an ARM network interface that the client reads, with the resource's `properties`
 * flattened into it, as `@azure/arm-network` gives it.
 */
export interface AzureNetworkInterface {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly location?: string | undefined;
  /** Such as `00-0D-3A-12-34-56`. */
  readonly macAddress?: string | undefined;
  /** The virtual machine that the interface is attached to; absent where it is attached to none. */
  readonly virtualMachine?: AzureSubResource | undefined;
  readonly networkSecurityGroup?: AzureSubResource | undefined;
  readonly ipConfigurations?: readonly AzureNetworkInterfaceIpConfiguration[] | undefined;
}

/** The fields of one subnet of a virtual network that the client reads. */
export interface AzureSubnet {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
}

/** The fields of an ARM virtual network that the client reads, with its subnets. */
export interface AzureVirtualNetwork {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly location?: string | undefined;
  readonly subnets?: readonly AzureSubnet[] | undefined;
}

/** The fields of an ARM network security group that the client reads. */
export interface AzureNetworkSecurityGroup {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly location?: string | undefined;
  readonly tags?: Readonly<Record<string, string>> | undefined;
}

/**
 * The network list calls, in the shapes of `@azure/arm-network`'s `NetworkManagementClient`
 * (`networkInterfaces.listAll()` and so on). Only reads.
 */
export interface AzureNetworkApis {
  /** `Network Interfaces - List All`. */
  readonly networkInterfaces: { listAll(): AsyncIterable<AzureNetworkInterface> };
  /** `Virtual Networks - List All`, each with its subnets. */
  readonly virtualNetworks: { listAll(): AsyncIterable<AzureVirtualNetwork> };
  /** `Network Security Groups - List All`. */
  readonly networkSecurityGroups: { listAll(): AsyncIterable<AzureNetworkSecurityGroup> };
  /** `Public IP Addresses - List All`. */
  readonly publicIPAddresses: { listAll(): AsyncIterable<AzurePublicIpAddress> };
}

/**
 * The read calls of the ARM SDK clients and the credential, in the shapes of `@azure/identity`,
 * `@azure/arm-compute`, `@azure/arm-resourcehealth`, `@azure/arm-resources`,
 * `@azure/arm-resourcegraph`, and `@azure/arm-network`. Only reads: the client makes no other call
 * (Req 2.7).
 */
export interface AzureApis {
  readonly credential: {
    getToken(scopes: string | string[]): Promise<AzureAccessToken | null>;
  };
  readonly compute: {
    readonly virtualMachines: {
      listAll(options: { statusOnly: string }): AsyncIterable<AzureVirtualMachine>;
      get(
        resourceGroupName: string,
        vmName: string,
        options: { expand: "instanceView" },
      ): Promise<AzureVirtualMachine>;
    };
    readonly virtualMachineSizes: {
      list(location: string): AsyncIterable<AzureVirtualMachineSize>;
    };
  };
  readonly resourceHealth: {
    readonly availabilityStatuses: {
      listBySubscriptionId(): AsyncIterable<AzureAvailabilityStatus>;
      getByResource(resourceUri: string): Promise<AzureAvailabilityStatus>;
    };
  };
  /** Resource Manager `Resources - List`, which pages through `nextLink`. */
  readonly resources: {
    readonly resources: {
      list(): AsyncIterable<AzureGenericResource>;
    };
  };
  /** Azure Resource Graph, which queries the resources that Resource Manager manages. */
  readonly resourceGraph: {
    resources(query: AzureResourceGraphQuery): Promise<AzureResourceGraphResponse>;
  };
  /** The network lists of network-topology Requirement 5 (design choice 11). */
  readonly network: AzureNetworkApis;
}

/** What the SDK clients are built from. Holds credential values: never log it. */
export interface AzureApiInput {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly subscriptionId: string;
  /** The ARM endpoint, without a trailing slash. */
  readonly endpoint: string;
  /** The ARM token scope of the endpoint. */
  readonly scope: string;
  /** The Microsoft Entra ID authority host of the endpoint's cloud. */
  readonly authorityHost: string;
}

/** Builds the real SDK clients and the service principal credential. */
export function createAzureSdkApis(input: AzureApiInput): AzureApis {
  const credential = new ClientSecretCredential(
    input.tenantId,
    input.clientId,
    input.clientSecret,
    { authorityHost: input.authorityHost },
  );
  const options = { endpoint: input.endpoint, credentials: { scopes: [input.scope] } };
  return {
    credential,
    compute: new ComputeManagementClient(credential, input.subscriptionId, options),
    resourceHealth: new MicrosoftResourceHealth(credential, input.subscriptionId, options),
    resources: new ResourceManagementClient(credential, input.subscriptionId, options),
    resourceGraph: new ResourceGraphClient(credential, input.subscriptionId, options),
    network: createAzureNetworkRestApis({
      credential,
      subscriptionId: input.subscriptionId,
      endpoint: input.endpoint,
      scope: input.scope,
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// The network lists over the ARM REST API
// ---------------------------------------------------------------------------------------------

/** The Network API version of the network lists. */
export const AZURE_NETWORK_API_VERSION = "2024-05-01";

/** How long one page request may take before it is abandoned, in milliseconds. */
const NETWORK_PAGE_TIMEOUT_MS = 60_000;

/** The part of a `fetch` response that the network lists read. */
export interface AzureRestResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/** The part of `fetch` that the network lists use: GET requests only. A test passes a fake. */
export type AzureRestFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; signal?: AbortSignal },
) => Promise<AzureRestResponse>;

/**
 * An ARM answer of a network list that is no success, in the shape that `classifyAzureError`
 * reads: the HTTP status, the ARM error code, and the response headers for `Retry-After`. The
 * message names the status and the code only, never ARM's message text.
 */
export class AzureRestError extends Error {
  override readonly name = "AzureRestError";
  readonly statusCode: number | undefined;
  readonly code: string | undefined;
  readonly response: { readonly headers: { get(name: string): string | null } };
  constructor(
    statusCode: number | undefined,
    code: string | undefined,
    headers: { get(name: string): string | null } = { get: () => null },
  ) {
    super(`Azure Resource Manager answered with ${describeAnswer(statusCode, code)}`);
    this.statusCode = statusCode;
    this.code = code;
    this.response = { headers };
  }
}

/** What the network lists are built from. */
export interface AzureNetworkRestInput {
  /** The credential of the compute client: the Cloud_Connection's service principal. */
  readonly credential: AzureApis["credential"];
  readonly subscriptionId: string;
  /** The ARM endpoint, without a trailing slash. */
  readonly endpoint: string;
  /** The ARM token scope of the endpoint. */
  readonly scope: string;
  /** Default the global `fetch`. */
  readonly fetch?: AzureRestFetch;
}

/**
 * The network lists as ARM REST `List All` calls of the subscription, each paged through
 * `nextLink`. Every request is a GET to the ARM endpoint with a token of the credential; a
 * `nextLink` of another origin is not followed, so the token reaches ARM only. Each item's
 * `properties` are flattened into it, as the SDK does.
 */
export function createAzureNetworkRestApis(input: AzureNetworkRestInput): AzureNetworkApis {
  const origin = new URL(input.endpoint).origin;
  const fetchArm: AzureRestFetch = input.fetch ?? ((url, init) => fetch(url, init));
  const base = `${input.endpoint}/subscriptions/${encodeURIComponent(input.subscriptionId)}/providers/Microsoft.Network`;

  async function* listAll(resourceType: string): AsyncGenerator<unknown> {
    let next: string | undefined =
      `${base}/${resourceType}?api-version=${AZURE_NETWORK_API_VERSION}`;
    while (next !== undefined) {
      if (originOf(next) !== origin) {
        throw new AzureRestError(undefined, "UnexpectedNextLink");
      }
      const token = await input.credential.getToken(input.scope);
      if (token === null) {
        throw new AzureRestError(401, "NoAccessToken");
      }
      const response = await fetchArm(next, {
        method: "GET",
        headers: { Authorization: `Bearer ${token.token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(NETWORK_PAGE_TIMEOUT_MS),
      });
      if (response.status >= 400) {
        throw new AzureRestError(response.status, await armErrorCode(response), response.headers);
      }
      const body = (await response.json()) as { value?: unknown; nextLink?: unknown } | null;
      for (const item of Array.isArray(body?.value) ? (body.value as unknown[]) : []) {
        yield flattenArm(item);
      }
      next = typeof body?.nextLink === "string" && body.nextLink !== "" ? body.nextLink : undefined;
    }
  }

  return {
    networkInterfaces: {
      listAll: () => listAll("networkInterfaces") as AsyncIterable<AzureNetworkInterface>,
    },
    virtualNetworks: {
      listAll: () => listAll("virtualNetworks") as AsyncIterable<AzureVirtualNetwork>,
    },
    networkSecurityGroups: {
      listAll: () => listAll("networkSecurityGroups") as AsyncIterable<AzureNetworkSecurityGroup>,
    },
    publicIPAddresses: {
      listAll: () => listAll("publicIPAddresses") as AsyncIterable<AzurePublicIpAddress>,
    },
  };
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** The ARM error code of an answer's body, where it has one. */
async function armErrorCode(response: AzureRestResponse): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An ARM resource with every `properties` object merged into its owner, recursively, as the SDK
 * flattens it. Fields of the owner win over fields of `properties`; tags stay as they are.
 */
export function flattenArm(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(flattenArm);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const flat: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (key !== "properties") {
      flat[key] = key === "tags" ? entry : flattenArm(entry);
    }
  }
  const properties = record.properties;
  if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
    for (const [key, entry] of Object.entries(properties as Record<string, unknown>)) {
      if (!(key in flat)) {
        flat[key] = key === "tags" ? entry : flattenArm(entry);
      }
    }
  }
  return flat;
}

// ---------------------------------------------------------------------------------------------
// Network interfaces and networks (network-topology Requirement 5 table)
// ---------------------------------------------------------------------------------------------

const SUBNET_ID =
  /^(\/subscriptions\/[^/]+\/resourcegroups\/[^/]+\/providers\/microsoft\.network\/virtualnetworks\/[^/]+)\/subnets\/[^/]+$/i;

/** The id of the virtual network of a subnet id, in the subnet id's casing, where it is one. */
export function azureVirtualNetworkIdOf(subnetId: string): string | undefined {
  return SUBNET_ID.exec(subnetId)?.[1];
}

/**
 * A MAC address as ARM gives it (`00-0D-3A-12-34-56`, or twelve hexadecimal digits without
 * separators), lowercase with colons; other text is lowercased and its dashes become colons.
 */
export function azureMac(text: string | undefined): string {
  const trimmed = (text ?? "").trim().toLowerCase();
  if (/^[0-9a-f]{12}$/.test(trimmed)) {
    return trimmed.replace(/(..)(?!$)/g, "$1:");
  }
  return trimmed.replaceAll("-", ":");
}

/**
 * The `ProviderNetworkInterface` of an ARM network interface (network-topology Req 5.2, 5.18,
 * 5.19, 8.13), or undefined where it is attached to no virtual machine or lacks an id, a name, or
 * a subnet in a virtual network:
 * - `vmProviderId` is the virtual machine's id as the interface names it;
 * - `ipAddresses` are the private addresses of its IP configurations, then their public ones, the
 *   primary configuration first, each once; a public address that the interface names by id alone
 *   is looked up in `publicIps`, keyed by the lower-cased id;
 * - `mac` is empty where ARM reports none, as for an interface whose machine never started;
 * - `disconnectMethod` is `block`, because Azure detaches no interface from a running VM;
 * - `connectionState` is Disconnected where its network security group is one of
 *   `isolationGroupIds` (lower-cased), Connected otherwise;
 * - `subnetId` is the subnet of the primary IP configuration, and `vpcId` its virtual network.
 */
export function azureProviderNetworkInterface(
  nic: AzureNetworkInterface,
  isolationGroupIds: ReadonlySet<string>,
  publicIps: ReadonlyMap<string, string>,
): ProviderNetworkInterface | undefined {
  const vmId = nic.virtualMachine?.id;
  if (!nonEmpty(nic.id) || !nonEmpty(nic.name) || !nonEmpty(vmId)) {
    return undefined;
  }
  const configurations = [...(nic.ipConfigurations ?? [])].sort(
    (a, b) => Number(b.primary === true) - Number(a.primary === true),
  );
  const subnetId = configurations.map((config) => config.subnet?.id).find(nonEmpty);
  const vpcId = subnetId === undefined ? undefined : azureVirtualNetworkIdOf(subnetId);
  if (subnetId === undefined || vpcId === undefined) {
    return undefined;
  }
  const addresses: string[] = [];
  const add = (address: string | undefined) => {
    const trimmed = address?.trim();
    if (nonEmpty(trimmed) && !addresses.includes(trimmed)) {
      addresses.push(trimmed);
    }
  };
  for (const config of configurations) {
    add(config.privateIPAddress);
  }
  for (const config of configurations) {
    const publicIp = config.publicIPAddress;
    add(
      publicIp?.ipAddress ??
        (publicIp?.id === undefined ? undefined : publicIps.get(publicIp.id.toLowerCase())),
    );
  }
  const nsgId = nic.networkSecurityGroup?.id;
  const isolated = nonEmpty(nsgId) && isolationGroupIds.has(nsgId.toLowerCase());
  return {
    id: nic.id as ProviderId,
    name: nic.name,
    vmProviderId: vmId as ProviderId,
    mac: azureMac(nic.macAddress),
    ipAddresses: addresses,
    connectionState: isolated
      ? NETWORK_STATE.connectionState.disconnected
      : NETWORK_STATE.connectionState.connected,
    disconnectMethod: NETWORK_STATE.disconnectMethod.block,
    subnetId: subnetId as ProviderId,
    vpcId: vpcId as ProviderId,
  };
}

/**
 * The `ProviderNetwork`s of an ARM virtual network (network-topology Req 5.6, 5.19): the virtual
 * network, then each of its subnets, all with the virtual network's location as the Region and no
 * zone, because Azure subnets and virtual networks span the zones of their Region. A virtual
 * network without an id, a name, or a location gives none; a subnet without a name is named by the
 * last segment of its id.
 */
export function azureProviderNetworks(vnet: AzureVirtualNetwork): ProviderNetwork[] {
  if (!nonEmpty(vnet.id) || !nonEmpty(vnet.name) || !nonEmpty(vnet.location)) {
    return [];
  }
  const networks: ProviderNetwork[] = [
    {
      id: vnet.id as ProviderId,
      name: vnet.name,
      region: vnet.location,
      kind: NETWORK_STATE.networkKind.virtualNetwork,
    },
  ];
  for (const subnet of vnet.subnets ?? []) {
    if (!nonEmpty(subnet.id)) {
      continue;
    }
    const name = nonEmpty(subnet.name) ? subnet.name : subnet.id.split("/").at(-1);
    if (!nonEmpty(name)) {
      continue;
    }
    networks.push({
      id: subnet.id as ProviderId,
      name,
      region: vnet.location,
      kind: NETWORK_STATE.networkKind.subnet,
    });
  }
  return networks;
}

// ---------------------------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------------------------

/** The Resource Graph query for the zones of the zonal resources (design choice 9). */
export const AZURE_ZONES_QUERY =
  "resources | where isnotnull(zones) and array_length(zones) > 0 | project id, zones";

/** The rows of each Resource Graph page (design choice 9). */
export const AZURE_ZONES_PAGE_SIZE = 1000;

/**
 * The `ProviderResource` of a Resource Manager resource, with the zones of its id, or undefined
 * where it lacks an id or a type (generic-resources Req 4.3).
 */
export function azureProviderResource(
  resource: AzureGenericResource,
  zones: readonly string[] | undefined,
): ProviderResource | undefined {
  if (!nonEmpty(resource.id) || !nonEmpty(resource.type)) {
    return undefined;
  }
  return {
    id: resource.id as ProviderId,
    providerType: resource.type,
    ...(resource.location !== undefined ? { region: resource.location } : {}),
    ...(zones !== undefined ? { zones: [...zones] } : {}),
    ...(resource.name !== undefined ? { name: resource.name } : {}),
    tags: { ...(resource.tags ?? {}) },
  };
}

/** The lower-cased id and the non-empty zones of one Resource Graph row, where it has both. */
function zoneRow(row: unknown): { id: string; zones: string[] } | undefined {
  if (typeof row !== "object" || row === null) {
    return undefined;
  }
  const { id, zones } = row as { id?: unknown; zones?: unknown };
  if (typeof id !== "string" || id === "" || !Array.isArray(zones)) {
    return undefined;
  }
  const named = zones.filter((zone): zone is string => typeof zone === "string" && zone !== "");
  return named.length === 0 ? undefined : { id: id.toLowerCase(), zones: named };
}

// ---------------------------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------------------------

/** The public ARM endpoint, used unless the Cloud_Connection sets one (design choice 18). */
export const AZURE_PUBLIC_ARM_ENDPOINT = "https://management.azure.com";

const PUBLIC_AUTHORITY_HOST = "https://login.microsoftonline.com";

/** The authority host of each sovereign cloud, by its ARM endpoint host. */
const SOVEREIGN_AUTHORITY_HOSTS: ReadonlyMap<string, string> = new Map([
  ["management.chinacloudapi.cn", "https://login.chinacloudapi.cn"],
  ["management.usgovcloudapi.net", "https://login.microsoftonline.us"],
]);

/** The ARM endpoint, token scope, and authority host of a Cloud_Connection's endpoint setting. */
export function azureEndpoint(endpoint: string | undefined): {
  endpoint: string;
  scope: string;
  authorityHost: string;
} {
  const given = endpoint?.trim();
  const arm = (given === undefined || given === "" ? AZURE_PUBLIC_ARM_ENDPOINT : given).replace(
    /\/+$/,
    "",
  );
  let host: string | undefined;
  try {
    host = new URL(arm).host.toLowerCase();
  } catch {
    host = undefined;
  }
  return {
    endpoint: arm,
    scope: `${arm}/.default`,
    authorityHost:
      (host === undefined ? undefined : SOVEREIGN_AUTHORITY_HOSTS.get(host)) ??
      PUBLIC_AUTHORITY_HOST,
  };
}

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

/** One virtual machine as the client reads it, without SDK types. */
export interface AzureVmRecord {
  /** The ARM resource identifier, as ARM gives it: the VM's provider identifier. */
  readonly id: ProviderId;
  readonly name: string;
  /** The ARM location, which is the Region. */
  readonly location: string;
  /** The availability zone, where the machine is in one. */
  readonly zone: string | undefined;
  readonly vmSize: string | undefined;
  /** The vCPUs that the machine's size settings make available, where set. */
  readonly vcpusAvailable: number | undefined;
  readonly hibernationEnabled: boolean;
  /** The instance view status codes, such as `PowerState/running`. */
  readonly statusCodes: readonly string[];
  /** Epoch ms of the power-state status, or of the provisioning status where that has none. */
  readonly statusTime: number | undefined;
  /** Epoch ms at which the machine was created, where ARM reports it. */
  readonly timeCreated: number | undefined;
}

/** The vCPU count and memory of one virtual machine size. */
export interface AzureVmSize {
  readonly vcpuCount: number;
  readonly memoryBytes: number;
}

/** The subscription's virtual machines by location. */
export type AzureVmsByLocation = ReadonlyMap<string, readonly AzureVmRecord[]>;

const MIB = 1024 * 1024;

const HEALTH_SUFFIX = /\/providers\/microsoft\.resourcehealth\/availabilitystatuses\/[^/]+$/i;

const VM_ID =
  /^\/subscriptions\/[^/]+\/resourcegroups\/([^/]+)\/providers\/microsoft\.compute\/virtualmachines\/([^/]+)$/i;

/** The record of an ARM virtual machine, or undefined where it lacks an id, name, or location. */
export function azureVmRecord(vm: AzureVirtualMachine): AzureVmRecord | undefined {
  if (!nonEmpty(vm.id) || !nonEmpty(vm.name) || !nonEmpty(vm.location)) {
    return undefined;
  }
  const statuses = vm.instanceView?.statuses ?? [];
  const timeOf = (prefix: string): number | undefined => {
    const time = statuses.find((status) => status.code?.startsWith(prefix))?.time;
    return time === undefined || Number.isNaN(time.getTime()) ? undefined : time.getTime();
  };
  const created = vm.timeCreated?.getTime();
  return {
    id: vm.id as ProviderId,
    name: vm.name,
    location: vm.location,
    zone: vm.zones?.find(nonEmpty),
    vmSize: vm.hardwareProfile?.vmSize,
    vcpusAvailable: vm.hardwareProfile?.vmSizeProperties?.vCPUsAvailable,
    hibernationEnabled: vm.additionalCapabilities?.hibernationEnabled === true,
    statusCodes: statuses.flatMap((status) => (nonEmpty(status.code) ? [status.code] : [])),
    statusTime: timeOf("PowerState/") ?? timeOf("ProvisioningState/"),
    timeCreated: created === undefined || Number.isNaN(created) ? undefined : created,
  };
}

/**
 * The lower-case resource identifier of the virtual machine that an availability status
 * describes, or undefined where it describes no virtual machine.
 */
export function availabilityResourceId(status: AzureAvailabilityStatus): string | undefined {
  if (!nonEmpty(status.id)) {
    return undefined;
  }
  const resource = status.id.replace(HEALTH_SUFFIX, "").toLowerCase();
  return VM_ID.test(resource) ? resource : undefined;
}

/** The resource group and name of a virtual machine resource identifier, where it is one. */
export function parseVmResourceId(id: string): { resourceGroup: string; name: string } | undefined {
  const match = VM_ID.exec(id);
  const resourceGroup = match?.[1];
  const name = match?.[2];
  return resourceGroup === undefined || name === undefined ? undefined : { resourceGroup, name };
}

/**
 * The RawVm of one Azure virtual machine (Req 2.2, 2.3, 2.5, 2.6, 2.14, 2.15, 2.19, 2.20): its
 * Region is its location, its Availability_Zone its zone or one named after the Region, its
 * Power_State and status come from `power-state.ts` and `status.ts`, it can be suspended exactly
 * when hibernation is enabled, and it has no Hosting_Association, because Azure exposes no Hosts.
 * The ARM compute API reports no IP addresses, so `ipAddresses` is empty; the vCPU count and
 * memory are 0 where the size is unknown. A VM with a VM Operation between its requests
 * (`pending`) reports the Pending Power_State whatever ARM reports (Req 2.17).
 */
export function azureRawVm(input: {
  readonly vm: AzureVmRecord;
  readonly availability: AzureStatusInput | undefined;
  readonly size: AzureVmSize | undefined;
  readonly pending?: boolean;
}): RawVm {
  const { vm, availability, size } = input;
  const view = azureInstanceViewState(vm.statusCodes);
  const fields: VmFields = {
    powerState:
      input.pending === true ? "Pending" : azurePowerState(view.powerStateCode, view.hibernated),
    vcpuCount: vm.vcpusAvailable ?? size?.vcpuCount ?? 0,
    memoryBytes: size?.memoryBytes ?? 0,
    ipAddresses: [],
    lastPowerChange: vm.statusTime ?? vm.timeCreated ?? 0,
    canSuspend: vm.hibernationEnabled,
  };
  return {
    providerId: vm.id,
    kind: COMPUTE_KINDS.vm,
    name: vm.name,
    region: vm.location,
    availabilityZone: zoneOrRegion(vm.location, vm.zone),
    healthSignals: [{ name: STATUS_SIGNAL, value: azureStatus(availability ?? {}) }],
    fields,
  };
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/** The Cloud_Connection lacks an Azure read credential. Names the setting only. */
export class AzureCredentialsMissingError extends Error {
  override readonly name = "AzureCredentialsMissingError";
  readonly setting: string;
  constructor(setting: string) {
    super(`The Cloud_Connection has no Azure credential "${setting}"`);
    this.setting = setting;
  }
}

const IDENTITY_ERROR_NAMES: ReadonlySet<string> = new Set([
  "AuthenticationError",
  "AggregateAuthenticationError",
  "CredentialUnavailableError",
  "AuthenticationRequiredError",
]);

const AUTHENTICATION_CODES: ReadonlySet<string> = new Set([
  "InvalidAuthenticationToken",
  "InvalidAuthenticationTokenTenant",
  "ExpiredAuthenticationToken",
  "AuthenticationFailed",
]);

const RATE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "TooManyRequests",
  "SubscriptionRequestsThrottled",
]);

/** The status, code, and retry header of an ARM error, read by shape. */
function restErrorParts(
  error: unknown,
):
  | { statusCode: number | undefined; code: string | undefined; retryAfter: string | undefined }
  | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const record = error as Record<string, unknown>;
  const statusCode = typeof record.statusCode === "number" ? record.statusCode : undefined;
  const code = typeof record.code === "string" ? record.code : undefined;
  if (statusCode === undefined && code === undefined) {
    return undefined;
  }
  return { statusCode, code, retryAfter: retryAfterOf(record.response) };
}

function retryAfterOf(response: unknown): string | undefined {
  if (typeof response !== "object" || response === null) {
    return undefined;
  }
  const headers = (response as { headers?: unknown }).headers;
  if (typeof headers !== "object" || headers === null) {
    return undefined;
  }
  const get = (headers as { get?: unknown }).get;
  const value =
    typeof get === "function"
      ? get.call(headers, "retry-after")
      : (headers as Record<string, unknown>)["retry-after"];
  return typeof value === "string" ? value : undefined;
}

/** The retry period of a `Retry-After` value in whole milliseconds, where it gives one. */
function retryPeriodOf(retryAfter: string | undefined): number | undefined {
  if (retryAfter === undefined || !/^\d+$/.test(retryAfter.trim())) {
    return undefined;
  }
  return Number(retryAfter.trim()) * 1000;
}

/** An ARM error code safe to show: an identifier, never free text. */
function safeCode(code: string | undefined): string | undefined {
  return code !== undefined && /^[A-Za-z0-9_.]{1,100}$/.test(code) ? code : undefined;
}

function describeAnswer(statusCode: number | undefined, code: string | undefined): string {
  const parts = [
    statusCode === undefined ? undefined : `HTTP ${statusCode}`,
    safeCode(code),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? "an error" : parts.join(" ");
}

/**
 * Classifies an error of an Azure read request (Req 2.25): `undefined` where it is no error that
 * the client recognizes. No problem text holds the error's message.
 */
export function classifyAzureError(error: unknown): ClassifiedReadError | undefined {
  if (error instanceof AzureCredentialsMissingError) {
    return {
      outcome: "authentication-error",
      problem: `The Cloud_Connection has no Azure credential "${error.setting}"`,
    };
  }
  const name =
    typeof error === "object" &&
    error !== null &&
    typeof (error as { name?: unknown }).name === "string"
      ? (error as { name: string }).name
      : undefined;
  const parts = restErrorParts(error);
  if (name !== undefined && IDENTITY_ERROR_NAMES.has(name)) {
    if (parts?.statusCode !== undefined && parts.statusCode >= 500) {
      return {
        outcome: "provider-error",
        problem: `Microsoft Entra ID answered the sign-in of the service principal with HTTP ${parts.statusCode}`,
      };
    }
    return {
      outcome: "authentication-error",
      problem: "Microsoft Entra ID did not accept the service principal of the Cloud_Connection",
    };
  }
  if (parts === undefined) {
    return undefined;
  }
  const { statusCode, code, retryAfter } = parts;
  if (code === "AuthorizationFailed") {
    return {
      outcome: "refused",
      problem:
        "Azure Resource Manager refused the read for lack of permission (AuthorizationFailed)",
    };
  }
  if (statusCode === 401 || (code !== undefined && AUTHENTICATION_CODES.has(code))) {
    return {
      outcome: "authentication-error",
      problem: `Azure Resource Manager did not accept the credentials (${describeAnswer(statusCode, code)})`,
    };
  }
  if (statusCode === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) {
    const retryPeriod = retryPeriodOf(retryAfter);
    return {
      outcome: "rate-limited",
      problem: "Azure Resource Manager limited the rate of read requests",
      ...(retryPeriod !== undefined ? { retryPeriod } : {}),
    };
  }
  return {
    outcome: "provider-error",
    problem: `Azure Resource Manager answered with ${describeAnswer(statusCode, code)}`,
  };
}

/**
 * The Error_Category and message of an error of an Azure VM Operation, by the Error Handling table
 * of vm-operations design.md (Req 7.6, 7.7, 7.10). The message names the HTTP status and the ARM
 * error code only, never the error's message.
 */
export function classifyAzureOperationError(error: unknown): ClassifiedOperationError {
  // An entry's own refusal, such as a Connect_Interface with no record: its category and its
  // message, which is safe to show, pass through.
  if (error instanceof ProviderOperationError) {
    return { category: error.category, message: error.message };
  }
  if (error instanceof InvalidVmTargetError) {
    return { category: "Not_Found", message: error.message };
  }
  if (error instanceof SuspendedPowerOffError) {
    return { category: "Conflict", message: error.message };
  }
  if (error instanceof OperationCredentialsError) {
    return { category: "Authentication", message: error.message };
  }
  const parts = restErrorParts(error);
  if (parts === undefined) {
    return {
      category: "Provider_Error",
      message: "Azure Resource Manager did not answer the Operation request",
    };
  }
  const { statusCode, code } = parts;
  const answer = describeAnswer(statusCode, code);
  if (
    statusCode === 401 ||
    code === "ExpiredAuthenticationToken" ||
    code === "InvalidAuthenticationToken"
  ) {
    return {
      category: "Authentication",
      message: `Azure Resource Manager did not accept the sign-in of your Cloud_Identity (${answer})`,
    };
  }
  if (statusCode === 403 || code === "AuthorizationFailed") {
    return {
      category: "Authorization",
      message: `Azure Resource Manager refused the Operation for your Cloud_Identity (${answer})`,
    };
  }
  if (statusCode === 404 || code === "ResourceNotFound") {
    return {
      category: "Not_Found",
      message: `Azure Resource Manager does not report the virtual machine (${answer})`,
    };
  }
  if (statusCode === 409 || code === "Conflict" || code === "OperationNotAllowed") {
    return {
      category: "Conflict",
      message: `Azure Resource Manager refused the Operation in the virtual machine's current state (${answer})`,
    };
  }
  if (statusCode === 429) {
    return {
      category: "Rate_Limited",
      message: `Azure Resource Manager limited the rate of requests (${answer})`,
    };
  }
  return {
    category: "Provider_Error",
    message: `Azure Resource Manager answered the Operation with ${answer}`,
  };
}

function isNotFound(error: unknown): boolean {
  const parts = restErrorParts(error);
  return (
    parts !== undefined &&
    (parts.statusCode === 404 || parts.code === "ResourceNotFound" || parts.code === "NotFound")
  );
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

const CREDENTIAL_SETTINGS = ["tenantId", "clientId", "clientSecret", "subscriptionId"] as const;

/** The constructor input of an `AzureClient`. */
export interface AzureClientInput {
  /** The Cloud_Connection's read credentials, read at each request (Req 2.7). */
  readonly credentials: CredentialSource;
  /** The Cloud_Connection's endpoint; the public ARM endpoint where unset. */
  readonly endpoint?: string | undefined;
  /** The clock of the provider order of a read on request. Default the system clock. */
  readonly clock?: Clock;
  /** Builds the ARM clients and the credential. Default `createAzureSdkApis`; tests pass fakes. */
  readonly createApis?: (input: AzureApiInput) => AzureApis;
  /**
   * The VMs whose VM Operation is between its requests, which `readOne` reports Pending
   * (Req 2.17). Default the set that the Azure VM Operation entries mark.
   */
  readonly pendingTransitions?: AzurePendingTransitions;
}

/** The ARM read client of one Azure Cloud_Connection. */
export class AzureClient
  implements ProviderClient, AzureResourceReadClient, AzureNetworkReadClient
{
  readonly #credentials: CredentialSource;
  readonly #endpoint: ReturnType<typeof azureEndpoint>;
  readonly #clock: Clock;
  readonly #createApis: (input: AzureApiInput) => AzureApis;
  readonly #pending: AzurePendingTransitions;
  /** The APIs of the credential values they were built from, and the subscription they read. */
  #built:
    | { values: Readonly<Record<string, SecretValue>>; apis: AzureApis; subscriptionId: string }
    | undefined;
  /** The sizes of each location that answered. */
  readonly #sizes = new Map<string, ReadonlyMap<string, AzureVmSize>>();

  constructor(input: AzureClientInput) {
    this.#credentials = input.credentials;
    this.#endpoint = azureEndpoint(input.endpoint);
    this.#clock = input.clock ?? SYSTEM_CLOCK;
    this.#createApis = input.createApis ?? createAzureSdkApis;
    this.#pending = input.pendingTransitions ?? AZURE_PENDING_TRANSITIONS;
  }

  /** Whether a VM Operation is between the requests of the VM (Req 2.17). */
  isTransitionPending(vmId: ProviderId): boolean {
    return this.#pending.has(vmId);
  }

  /** The ARM endpoint that the client reads. */
  get endpoint(): string {
    return this.#endpoint.endpoint;
  }

  async authenticate(): Promise<AuthResult> {
    try {
      const token = await this.#apis().credential.getToken(this.#endpoint.scope);
      if (token === null) {
        return {
          outcome: "authentication-error",
          problem:
            "Microsoft Entra ID gave no Azure Resource Manager token for the service principal",
        };
      }
      return { outcome: "ok" };
    } catch (error) {
      const classified = classifyAzureError(error);
      if (classified === undefined) {
        return {
          outcome: "provider-error",
          problem: "The Azure Resource Manager token request failed",
        };
      }
      return classified.outcome === "refused"
        ? { outcome: "authentication-error", problem: classified.problem }
        : classified;
    }
  }

  /**
   * The subscription's virtual machines, grouped by location, from one `Virtual Machines - List
   * All` call with `statusOnly=true` (design choice 18). Throws what ARM throws.
   */
  async listVirtualMachines(): Promise<AzureVmsByLocation> {
    const byLocation = new Map<string, AzureVmRecord[]>();
    for await (const vm of this.#apis().compute.virtualMachines.listAll({ statusOnly: "true" })) {
      const record = azureVmRecord(vm);
      if (record === undefined) {
        continue;
      }
      const list = byLocation.get(record.location) ?? [];
      list.push(record);
      byLocation.set(record.location, list);
    }
    return byLocation;
  }

  /**
   * The Resource Health availability status of each virtual machine of the subscription, keyed by
   * its resource identifier in lower case. Throws what ARM throws.
   */
  async listAvailabilityStatuses(): Promise<ReadonlyMap<string, AzureStatusInput>> {
    const statuses = new Map<string, AzureStatusInput>();
    for await (const status of this.#apis().resourceHealth.availabilityStatuses.listBySubscriptionId()) {
      const id = availabilityResourceId(status);
      if (id !== undefined) {
        statuses.set(id, statusInput(status));
      }
    }
    return statuses;
  }

  /**
   * The vCPU count and memory of each virtual machine size of a location, keyed by the size name
   * in lower case. A location's answer is kept once it is read. Throws what ARM throws.
   */
  async vmSizes(location: string): Promise<ReadonlyMap<string, AzureVmSize>> {
    const known = this.#sizes.get(location);
    if (known !== undefined) {
      return known;
    }
    const sizes = new Map<string, AzureVmSize>();
    for await (const size of this.#apis().compute.virtualMachineSizes.list(location)) {
      if (
        nonEmpty(size.name) &&
        size.numberOfCores !== undefined &&
        size.memoryInMB !== undefined
      ) {
        sizes.set(size.name.toLowerCase(), {
          vcpuCount: size.numberOfCores,
          memoryBytes: size.memoryInMB * MIB,
        });
      }
    }
    this.#sizes.set(location, sizes);
    return sizes;
  }

  async readOne(key: ItemKey, providerId: ProviderId): Promise<AdapterResult<ReadResult>> {
    const order = { basis: "timestamp", value: this.#clock.now() } as const;
    const notFound: AdapterResult<ReadResult> = {
      outcome: "ok",
      value: { result: "not-found", key, order },
    };
    const parsed = parseVmResourceId(providerId);
    if (parsed === undefined) {
      return notFound;
    }
    const apis = this.#apis();
    let machine: AzureVirtualMachine;
    try {
      machine = await apis.compute.virtualMachines.get(parsed.resourceGroup, parsed.name, {
        expand: "instanceView",
      });
    } catch (error) {
      if (isNotFound(error)) {
        return notFound;
      }
      throw error;
    }
    const vm = azureVmRecord(machine);
    if (vm === undefined) {
      return notFound;
    }
    let availability: AzureStatusInput | undefined;
    try {
      availability = statusInput(
        // The SDK expands the URI after a slash of its own, so the leading one goes.
        await apis.resourceHealth.availabilityStatuses.getByResource(vm.id.replace(/^\/+/, "")),
      );
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
    const size =
      vm.vmSize === undefined
        ? undefined
        : (await this.vmSizes(vm.location)).get(vm.vmSize.toLowerCase());
    return {
      outcome: "ok",
      value: {
        result: "found",
        key,
        order,
        item: {
          ...azureRawVm({ vm, availability, size, pending: this.#pending.has(vm.id) }),
          category: "entity",
        },
      },
    };
  }

  /**
   * Every resource of the subscription, from Resource Manager `Resources - List`, with the zones
   * that Resource Graph gives for its id (design choice 9; generic-resources Req 4.1, 4.3, 4.5,
   * 4.7). A refused list rejects before Resource Graph is asked. A Resource Graph query that
   * `classifyAzureError` classifies as refused gives every resource without zones and
   * `zonesUnavailable: true`; any other Resource Graph error rejects.
   */
  async listResources(): Promise<AzureResourceList> {
    const apis = this.#apis();
    const subscriptionId = this.#subscriptionId();
    const listed: AzureGenericResource[] = [];
    for await (const resource of apis.resources.resources.list()) {
      listed.push(resource);
    }
    let zones: ReadonlyMap<string, string[]> = new Map();
    let zonesUnavailable = false;
    try {
      zones = await this.#zonesById(apis, subscriptionId);
    } catch (error) {
      if (classifyAzureError(error)?.outcome !== "refused") {
        throw error;
      }
      zonesUnavailable = true;
    }
    const resources: ProviderResource[] = [];
    for (const resource of listed) {
      const record = azureProviderResource(
        resource,
        resource.id === undefined ? undefined : zones.get(resource.id.toLowerCase()),
      );
      if (record !== undefined) {
        resources.push(record);
      }
    }
    return { resources, zonesUnavailable };
  }

  /**
   * Each network interface of the subscription that is attached to a virtual machine
   * (network-topology Req 5.2, 5.18, 5.19, 8.13), from `Network Interfaces - List All`, with
   * Connection_State Disconnected where its network security group is an isolation group of
   * `Network Security Groups - List All` (found by its Rackwalk tag). `Public IP Addresses - List
   * All` is read only where an interface names a public IP address by id alone. A refused or
   * failed list rejects; `classifyReadError` classifies the error.
   */
  async listNetworkInterfaces(): Promise<ProviderNetworkInterface[]> {
    const network = this.#apis().network;
    const interfaces: AzureNetworkInterface[] = [];
    for await (const nic of network.networkInterfaces.listAll()) {
      if (nonEmpty(nic.virtualMachine?.id)) {
        interfaces.push(nic);
      }
    }
    const isolationGroupIds = new Set<string>();
    for await (const group of network.networkSecurityGroups.listAll()) {
      if (nonEmpty(group.id) && isAzureIsolationGroup(group.tags)) {
        isolationGroupIds.add(group.id.toLowerCase());
      }
    }
    const needsPublicIps = interfaces.some((nic) =>
      (nic.ipConfigurations ?? []).some(
        (config) =>
          nonEmpty(config.publicIPAddress?.id) && !nonEmpty(config.publicIPAddress?.ipAddress),
      ),
    );
    const publicIps = new Map<string, string>();
    if (needsPublicIps) {
      for await (const address of network.publicIPAddresses.listAll()) {
        if (nonEmpty(address.id) && nonEmpty(address.ipAddress)) {
          publicIps.set(address.id.toLowerCase(), address.ipAddress);
        }
      }
    }
    const records: ProviderNetworkInterface[] = [];
    for (const nic of interfaces) {
      const record = azureProviderNetworkInterface(nic, isolationGroupIds, publicIps);
      if (record !== undefined) {
        records.push(record);
      }
    }
    return records;
  }

  /**
   * Each virtual network of the subscription and each of its subnets, with the virtual network's
   * location as the Region (network-topology Req 5.6, 5.19), from `Virtual Networks - List All`.
   * A refused or failed list rejects; `classifyReadError` classifies the error.
   */
  async listNetworks(): Promise<ProviderNetwork[]> {
    const networks: ProviderNetwork[] = [];
    for await (const vnet of this.#apis().network.virtualNetworks.listAll()) {
      networks.push(...azureProviderNetworks(vnet));
    }
    return networks;
  }

  classifyReadError(error: unknown): ClassifiedReadError | undefined {
    return classifyAzureError(error);
  }

  classifyOperationError(error: unknown): ClassifiedOperationError {
    return classifyAzureOperationError(error);
  }

  /**
   * The ARM APIs of the current credential values, built again where the values changed. Throws
   * `AzureCredentialsMissingError` where a read credential is missing.
   */
  #apis(): AzureApis {
    const values = this.#credentials.current();
    if (this.#built !== undefined && this.#built.values === values) {
      return this.#built.apis;
    }
    const missing = CREDENTIAL_SETTINGS.find((setting) => values?.[setting] === undefined);
    if (values === undefined || missing !== undefined) {
      throw new AzureCredentialsMissingError(missing ?? CREDENTIAL_SETTINGS[0]);
    }
    const reveal = (setting: (typeof CREDENTIAL_SETTINGS)[number]): string =>
      (values[setting] as SecretValue).reveal();
    const subscriptionId = reveal("subscriptionId");
    const apis = this.#createApis({
      tenantId: reveal("tenantId"),
      clientId: reveal("clientId"),
      clientSecret: reveal("clientSecret"),
      subscriptionId,
      ...this.#endpoint,
    });
    this.#built = { values, apis, subscriptionId };
    this.#sizes.clear();
    return apis;
  }

  /** The subscription of the current APIs. Call after `#apis()`. */
  #subscriptionId(): string {
    if (this.#built === undefined) {
      throw new AzureCredentialsMissingError("subscriptionId");
    }
    return this.#built.subscriptionId;
  }

  /**
   * The zones of the subscription's zonal resources from Resource Graph, keyed by the lower-cased
   * resource id, read 1,000 rows a page through the skip token (design choice 9). Throws what
   * Resource Graph throws.
   */
  async #zonesById(apis: AzureApis, subscriptionId: string): Promise<Map<string, string[]>> {
    const zones = new Map<string, string[]>();
    let skipToken: string | undefined;
    do {
      const page = await apis.resourceGraph.resources({
        subscriptions: [subscriptionId],
        query: AZURE_ZONES_QUERY,
        options: {
          top: AZURE_ZONES_PAGE_SIZE,
          resultFormat: "objectArray",
          ...(skipToken !== undefined ? { skipToken } : {}),
        },
      });
      for (const row of Array.isArray(page.data) ? (page.data as unknown[]) : []) {
        const parsed = zoneRow(row);
        if (parsed !== undefined) {
          zones.set(parsed.id, parsed.zones);
        }
      }
      skipToken = nonEmpty(page.skipToken) ? page.skipToken : undefined;
    } while (skipToken !== undefined);
    return zones;
  }
}

function statusInput(status: AzureAvailabilityStatus): AzureStatusInput {
  return {
    availabilityState: status.properties?.availabilityState,
    reasonType: status.properties?.reasonType,
  };
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}
