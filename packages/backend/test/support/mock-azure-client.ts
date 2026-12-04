// A fake of the Azure SDK clients and the credential that `AzureClient` uses (administration
// tasks.md, task 7.9; design.md, "ProductionAdapter (backend)" and Testing Strategy; Req 2.5, 2.6,
// 2.14, 2.19, 2.23, 2.25).
//
// `mockAzureApis` gives a `createApis` function for `AzureClientInput.createApis`
// (src/adapters/azure/client.ts), so no test reaches Azure. The `AzureApis` it builds:
// - serve a given instance set: `virtualMachines.listAll` gives the virtual machines,
//   `virtualMachines.get` the one of a resource group and name (compared without case, as ARM
//   does), `virtualMachineSizes.list` the sizes of a location (by default one size for each
//   `vmSize` that a machine names, with 2 cores and 2,048 MB), and the Resource Health calls the
//   availability statuses; an unknown machine or status rejects with a 404 `ResourceNotFound`;
// - refuse chosen requests for lack of permission: a request for which `refuse` answers true
//   rejects with a 403 `AuthorizationFailed` answer;
// - fail authentication: while `failAuthentication` is set, `getToken` and every ARM call reject
//   with an `AuthenticationError`, as the SDK does when the credential cannot get a token;
// - answer `fail` with any other error, such as a 429 answer (`armError`);
// - record every request, with the API and the arguments, in `requests`, and every `createApis`
//   input in `built`.
//
// - list the subscription's resources (`resources.list`; generic-resources tasks.md, task 4.2): by
//   default the served virtual machines under `Microsoft.Compute/virtualMachines`, with the
//   resource group segment of each id in another casing; and answer the Resource Graph zones
//   query (`resourceGraph.resources`) from `zoneRows`, by default none, paged by the request's
//   `top` with the row offset as the skip token. `refuse` and `fail` make Resource Graph refuse
//   or fail as for any other request.
//
// - list the network resources (network-topology tasks.md, task 5.3): `networkInterfaces`,
//   `virtualNetworks` (with their subnets), `networkSecurityGroups`, and `publicIpAddresses` of the
//   world, each empty by default, so existing tests see no change. The ids are served as given, so a
//   test can give an interface's virtual machine or subnet id in another casing than the listed
//   machine or virtual network (`recasedResourceGroup`). The id builders and
//   `azureMockIsolationGroup` (an NSG with the Rackwalk isolation tag of `network-tags.ts`) help
//   build the lists. `refuse` and `fail` act on the network lists as on any other request.
//
// - serve batch metrics (hall-polish tasks.md, task 30.2): `metrics(endpoint).queryResources`
//   answers `metrics:getBatch` from `metrics`, by default none, one data point per served metric
//   and no data for a requested metric that is not served, records each request with the
//   endpoint, the resource ids, the metric names, the namespace, and the options, rejects a
//   request of more than 50 resources with a 400 answer, and acts on `refuse` and `fail` as any
//   other request (`armError(529, ...)` for a throttled one).
//
// A listing records its request when it is called and fails when it is first iterated, as the SDK's
// paged iterators do. The error messages carry `AZURE_MOCK_SECRET`, so a test can check that no SDK
// message reaches a problem text.
import type { TokenCredential } from "@azure/identity";
import type {
  AzureApiInput,
  AzureApis,
  AzureAvailabilityStatus,
  AzureGenericResource,
  AzureMetricsResult,
  AzureNetworkInterface,
  AzureNetworkSecurityGroup,
  AzurePublicIpAddress,
  AzureResourceGraphQuery,
  AzureServicePrincipal,
  AzureVirtualMachine,
  AzureVirtualMachineSize,
  AzureVirtualNetwork,
} from "../../src/adapters/azure/client.js";
import { azureIsolationGroupTags } from "../../src/adapters/azure/network-tags.js";

/** A value that every error message of the fake carries, and no problem text may. */
export const AZURE_MOCK_SECRET = "azure-mock-secret-client-value";

/** The subscription of the fake's resource identifiers. */
export const AZURE_MOCK_SUBSCRIPTION = "00000000-0000-0000-0000-00000000a2e0";

/** The calls of `AzureApis`. */
export type AzureMockApi =
  | "getToken"
  | "virtualMachines.listAll"
  | "virtualMachines.get"
  | "virtualMachineSizes.list"
  | "availabilityStatuses.listBySubscriptionId"
  | "availabilityStatuses.getByResource"
  | "resources.list"
  | "resourceGraph.resources"
  | "networkInterfaces.listAll"
  | "virtualNetworks.listAll"
  | "networkSecurityGroups.listAll"
  | "publicIPAddresses.listAll"
  | "metrics.queryResources";

/** The aggregated values of one metric of one resource over the requested period. */
export interface AzureMockMetricValue {
  readonly average?: number;
  readonly total?: number;
}

/** One row of the Resource Graph zones query. */
export interface AzureMockZoneRow {
  readonly id: string;
  readonly zones: readonly string[];
}

/** One request that the fake received. */
export interface AzureMockRequest {
  readonly api: AzureMockApi;
  /** The arguments of the call. */
  readonly args: readonly unknown[];
}

/** The fake's state. Every field can be changed between requests through `MockAzureApis.world`. */
export interface AzureMockWorld {
  vms: readonly AzureVirtualMachine[];
  statuses?: readonly AzureAvailabilityStatus[];
  /** The sizes of each location; derived from the machines' `vmSize` where a location is absent. */
  sizes?: Readonly<Record<string, readonly AzureVirtualMachineSize[]>>;
  /** The resources of `resources.list`; by default the served virtual machines (`defaultResources`). */
  resources?: readonly AzureGenericResource[];
  /** The rows of the Resource Graph zones query; by default none. */
  zoneRows?: readonly AzureMockZoneRow[];
  /** The network interfaces of `Network Interfaces - List All`; by default none. */
  networkInterfaces?: readonly AzureNetworkInterface[];
  /**
   * The virtual networks, with their subnets, of `Virtual Networks - List All`; by default none.
   * Each subnet's `virtualNetworkId` is the id of the virtual network that lists it (network-topology
   * design choice 15).
   */
  virtualNetworks?: readonly AzureVirtualNetwork[];
  /** The network security groups of `Network Security Groups - List All`; by default none. */
  networkSecurityGroups?: readonly AzureNetworkSecurityGroup[];
  /** The public IP addresses of `Public IP Addresses - List All`; by default none. */
  publicIpAddresses?: readonly AzurePublicIpAddress[];
  /**
   * The metrics that `metrics:getBatch` serves, by resource id (compared without case), then by
   * metric name: one data point of the requested period each. By default none.
   */
  metrics?: Readonly<Record<string, Readonly<Record<string, AzureMockMetricValue>>>>;
  /** Refuses the request for lack of permission where it answers true. */
  refuse?: (request: AzureMockRequest) => boolean;
  /** While true, every request fails authentication. */
  failAuthentication?: boolean;
  /** Answers the request with this error instead, where it returns one. */
  fail?: (request: AzureMockRequest) => unknown;
}

export interface MockAzureApis {
  readonly createApis: (input: AzureApiInput) => AzureApis;
  /** Every request, in the order made. */
  readonly requests: AzureMockRequest[];
  /** Every input that `createApis` was called with. Holds credentials. */
  readonly built: AzureApiInput[];
  /**
   * For `AzureClientInput.servicePrincipalCredential`: records each service principal in
   * `servicePrincipals` and gives a credential that the fake never asks.
   */
  readonly servicePrincipalCredential: (sp: AzureServicePrincipal) => TokenCredential;
  /** Every service principal that the client built a credential of. Holds credential values. */
  readonly servicePrincipals: AzureServicePrincipal[];
  /** The fake's state; change it to change the next answers. */
  readonly world: AzureMockWorld;
  /** The requests of one API. */
  requestsOf(api: AzureMockApi): AzureMockRequest[];
}

/** An ARM error as the SDK's `RestError` gives it. */
export function armError(
  statusCode: number,
  code: string,
  headers: Readonly<Record<string, string>> = {},
): Error {
  return Object.assign(new Error(`ARM answered ${code} carrying ${AZURE_MOCK_SECRET}`), {
    name: "RestError",
    statusCode,
    code,
    response: { headers: { get: (name: string) => headers[name.toLowerCase()] } },
  });
}

/** An `@azure/identity` error for a credential that Microsoft Entra ID does not accept. */
export function identityError(): Error {
  return Object.assign(new Error(`AADSTS7000215 invalid secret ${AZURE_MOCK_SECRET}`), {
    name: "AuthenticationError",
    statusCode: 401,
  });
}

/** Refuses every request of the APIs. */
export function refuseApis(apis: readonly AzureMockApi[]): (request: AzureMockRequest) => boolean {
  return (request) => apis.includes(request.api);
}

/** The ARM resource identifier of a virtual machine. */
export function azureVmId(
  resourceGroup: string,
  name: string,
  subscriptionId: string = AZURE_MOCK_SUBSCRIPTION,
): string {
  return `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Compute/virtualMachines/${name}`;
}

/** The Resource Health availability status identifier of a resource. */
export function azureAvailabilityId(resourceId: string): string {
  return `${resourceId}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`;
}

/** The ARM resource identifier of a `Microsoft.Network` resource of a type, such as `networkInterfaces`. */
export function azureNetworkResourceId(
  resourceGroup: string,
  type: string,
  name: string,
  subscriptionId: string = AZURE_MOCK_SUBSCRIPTION,
): string {
  return `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Network/${type}/${name}`;
}

/** The ARM resource identifier of a subnet of a virtual network. */
export function azureSubnetId(
  resourceGroup: string,
  virtualNetwork: string,
  subnet: string,
  subscriptionId: string = AZURE_MOCK_SUBSCRIPTION,
): string {
  return `${azureNetworkResourceId(resourceGroup, "virtualNetworks", virtualNetwork, subscriptionId)}/subnets/${subnet}`;
}

/** A network security group that carries Rackwalk's isolation tag (`network-tags.ts`). */
export function azureMockIsolationGroup(
  resourceGroup: string,
  name: string,
  location: string,
): AzureNetworkSecurityGroup {
  return {
    id: azureNetworkResourceId(resourceGroup, "networkSecurityGroups", name),
    name,
    location,
    tags: azureIsolationGroupTags(),
  };
}

/** The resource type of a virtual machine in the Resource Manager list. */
export const AZURE_VM_RESOURCE_TYPE = "Microsoft.Compute/virtualMachines";

/** The id with its resource group segment in another casing, as ARM may list it. */
export function recasedResourceGroup(id: string): string {
  return id.replace(/(\/resourceGroups\/)([^/]+)/i, (_match, prefix: string, group: string) => {
    const upper = group.toUpperCase();
    return `${prefix}${upper === group ? group.toLowerCase() : upper}`;
  });
}

/** The default Resource Manager list: the served virtual machines, with recased resource groups. */
export function defaultResources(vms: readonly AzureVirtualMachine[]): AzureGenericResource[] {
  return vms.flatMap((vm) =>
    vm.id === undefined
      ? []
      : [
          {
            id: recasedResourceGroup(vm.id),
            name: vm.name,
            type: AZURE_VM_RESOURCE_TYPE,
            location: vm.location,
            tags: {},
          },
        ],
  );
}

const DEFAULT_SIZE = { numberOfCores: 2, memoryInMB: 2048 } as const;

const HEALTH_SUFFIX = /\/providers\/microsoft\.resourcehealth\/availabilitystatuses\/[^/]+$/i;

/** The error of the request, where the world gives one. */
function errorOf(world: AzureMockWorld, request: AzureMockRequest): unknown {
  if (world.failAuthentication === true) {
    return identityError();
  }
  if (world.refuse?.(request) === true) {
    return armError(403, "AuthorizationFailed");
  }
  return world.fail?.(request);
}

function sizesOf(world: AzureMockWorld, location: string): readonly AzureVirtualMachineSize[] {
  const given = world.sizes?.[location];
  if (given !== undefined) {
    return given;
  }
  const names = new Set<string>();
  for (const vm of world.vms) {
    const size = vm.hardwareProfile?.vmSize;
    if (vm.location === location && size !== undefined && size !== "") {
      names.add(size);
    }
  }
  return [...names].map((name) => ({ name, ...DEFAULT_SIZE }));
}

/**
 * The `metrics:getBatch` answer of the world: one result for each requested resource that the
 * world serves metrics for, with each requested metric that it serves as one data point at the
 * period's start, and each other requested metric with no data, as Azure answers.
 */
function batchAnswer(
  world: AzureMockWorld,
  resourceIds: readonly string[],
  metricNames: readonly string[],
): AzureMetricsResult[] {
  const served = new Map(
    Object.entries(world.metrics ?? {}).map(([id, metrics]) => [id.toLowerCase(), metrics]),
  );
  return resourceIds.flatMap((resourceId) => {
    const metrics = served.get(resourceId.toLowerCase());
    if (metrics === undefined) return [];
    return [
      {
        resourceId,
        metrics: metricNames.map((name) => {
          const value = metrics[name];
          return {
            name,
            errorCode: "Success",
            timeseries: value === undefined ? [] : [{ data: [{ ...value }] }],
          };
        }),
      },
    ];
  });
}

/** The `AzureApis` fakes over the given world. */
export function mockAzureApis(world: AzureMockWorld = { vms: [] }): MockAzureApis {
  const requests: AzureMockRequest[] = [];
  const built: AzureApiInput[] = [];

  const record = (api: AzureMockApi, args: readonly unknown[]): AzureMockRequest => {
    const request = { api, args };
    requests.push(request);
    return request;
  };

  /** A single-answer call: records, then rejects with the world's error or resolves. */
  const call = <T>(api: AzureMockApi, args: readonly unknown[], answer: () => T): Promise<T> => {
    const request = record(api, args);
    const error = errorOf(world, request);
    if (error !== undefined) {
      return Promise.reject(error);
    }
    try {
      return Promise.resolve(answer());
    } catch (thrown) {
      return Promise.reject(thrown);
    }
  };

  /** A listing: records when called, fails or yields when iterated. */
  const list = <T>(
    api: AzureMockApi,
    args: readonly unknown[],
    items: () => readonly T[],
  ): AsyncIterable<T> => {
    const request = record(api, args);
    return {
      async *[Symbol.asyncIterator]() {
        const error = errorOf(world, request);
        if (error !== undefined) {
          throw error;
        }
        yield* items();
      },
    };
  };

  const createApis = (input: AzureApiInput): AzureApis => {
    built.push(input);
    return {
      credential: {
        getToken: (scopes) => call("getToken", [scopes], () => ({ token: "mock-arm-token" })),
      },
      compute: {
        virtualMachines: {
          listAll: (options) => list("virtualMachines.listAll", [options], () => world.vms),
          get: (resourceGroupName, vmName, options) =>
            call("virtualMachines.get", [resourceGroupName, vmName, options], () => {
              const id = azureVmId(resourceGroupName, vmName, input.subscriptionId).toLowerCase();
              const vm = world.vms.find((candidate) => candidate.id?.toLowerCase() === id);
              if (vm === undefined) {
                throw armError(404, "ResourceNotFound");
              }
              return vm;
            }),
        },
        virtualMachineSizes: {
          list: (location) =>
            list("virtualMachineSizes.list", [location], () => sizesOf(world, location)),
        },
      },
      resourceHealth: {
        availabilityStatuses: {
          listBySubscriptionId: () =>
            list("availabilityStatuses.listBySubscriptionId", [], () => world.statuses ?? []),
          getByResource: (resourceUri) =>
            call("availabilityStatuses.getByResource", [resourceUri], () => {
              const resource = `/${resourceUri.replace(/^\/+/, "")}`.toLowerCase();
              const status = (world.statuses ?? []).find(
                (candidate) => candidate.id?.replace(HEALTH_SUFFIX, "").toLowerCase() === resource,
              );
              if (status === undefined) {
                throw armError(404, "ResourceNotFound");
              }
              return status;
            }),
        },
      },
      resources: {
        resources: {
          list: () =>
            list("resources.list", [], () => world.resources ?? defaultResources(world.vms)),
        },
      },
      resourceGraph: {
        resources: (query: AzureResourceGraphQuery) =>
          call("resourceGraph.resources", [query], () => {
            const rows = world.zoneRows ?? [];
            const offset = Number(query.options.skipToken ?? "0");
            const end = offset + query.options.top;
            return {
              data: rows.slice(offset, end).map((row) => ({ id: row.id, zones: [...row.zones] })),
              ...(end < rows.length ? { skipToken: String(end) } : {}),
            };
          }),
      },
      network: {
        networkInterfaces: {
          listAll: () => list("networkInterfaces.listAll", [], () => world.networkInterfaces ?? []),
        },
        virtualNetworks: {
          listAll: () => list("virtualNetworks.listAll", [], () => world.virtualNetworks ?? []),
        },
        networkSecurityGroups: {
          listAll: () =>
            list("networkSecurityGroups.listAll", [], () => world.networkSecurityGroups ?? []),
        },
        publicIPAddresses: {
          listAll: () => list("publicIPAddresses.listAll", [], () => world.publicIpAddresses ?? []),
        },
      },
      metrics: (endpoint) => ({
        queryResources: (resourceIds, metricNames, metricNamespace, options) =>
          call(
            "metrics.queryResources",
            [endpoint, [...resourceIds], [...metricNames], metricNamespace, options],
            () => {
              // The API's limit: at most 50 resources in one request.
              if (resourceIds.length > 50) {
                throw armError(400, "BadRequest");
              }
              return batchAnswer(world, resourceIds, metricNames);
            },
          ),
      }),
    };
  };

  const servicePrincipals: AzureServicePrincipal[] = [];
  const servicePrincipalCredential = (sp: AzureServicePrincipal): TokenCredential => {
    servicePrincipals.push(sp);
    // The fake's own `credential` answers the token requests; this one is never asked.
    return { getToken: () => Promise.resolve(null) };
  };

  return {
    createApis,
    servicePrincipalCredential,
    requests,
    built,
    servicePrincipals,
    world,
    requestsOf: (api) => requests.filter((request) => request.api === api),
  };
}
