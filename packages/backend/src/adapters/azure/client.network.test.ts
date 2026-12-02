// Unit tests of the Azure network reads (network-topology tasks.md, task 5.7; Req 5.2, 5.6, 5.7,
// 5.18, 5.19, 8.13): `AzureClient.listNetworkInterfaces` and `listNetworks` over the fake ARM APIs
// of `test/support/mock-azure-client.ts`, and the ARM REST layer of the network lists
// (`createAzureNetworkRestApis`) over a fake `fetch`.
import { NETWORK_STATE } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  AZURE_MOCK_SECRET,
  AZURE_MOCK_SUBSCRIPTION,
  type AzureMockApi,
  type AzureMockWorld,
  azureMockIsolationGroup,
  azureNetworkResourceId,
  azureSubnetId,
  azureVmId,
  mockAzureApis,
  recasedResourceGroup,
  refuseApis,
} from "../../../test/support/mock-azure-client.js";
import { SecretValue } from "../../config/secrets.js";
import {
  AZURE_NETWORK_API_VERSION,
  AzureClient,
  type AzureNetworkInterface,
  AzureRestError,
  type AzureRestFetch,
  type AzureRestResponse,
  classifyAzureError,
  createAzureNetworkRestApis,
} from "./client.js";
import { AZURE_ISOLATION_GROUP_TAG, AZURE_ISOLATION_GROUP_TAG_VALUE } from "./network-tags.js";

const VM_ID = azureVmId("rg-App", "web-1");
const VNET_ID = azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-a");
const SUBNET_ID = azureSubnetId("rg-Net", "vnet-a", "frontend");
const PUBLIC_IP_ID = azureNetworkResourceId("rg-App", "publicIPAddresses", "web-1-pip");

function nicId(name: string): string {
  return azureNetworkResourceId("rg-App", "networkInterfaces", name);
}

function clientOver(world: Omit<AzureMockWorld, "vms">) {
  const mock = mockAzureApis({ vms: [], ...world });
  const client = new AzureClient({
    credentials: {
      current: () => ({
        tenantId: new SecretValue("tenant"),
        clientId: new SecretValue("client"),
        clientSecret: new SecretValue("secret"),
        subscriptionId: new SecretValue(AZURE_MOCK_SUBSCRIPTION),
      }),
    },
    createApis: mock.createApis,
  });
  return { client, mock };
}

/** An interface attached to `VM_ID` in `SUBNET_ID` with one primary private address. */
function nic(name: string, extra: Partial<AzureNetworkInterface> = {}): AzureNetworkInterface {
  return {
    id: nicId(name),
    name,
    location: "westeurope",
    macAddress: "00-0D-3A-00-00-01",
    virtualMachine: { id: VM_ID },
    ipConfigurations: [{ primary: true, privateIPAddress: "10.0.1.4", subnet: { id: SUBNET_ID } }],
    ...extra,
  };
}

describe("AzureClient.listNetworkInterfaces", () => {
  it("gives each interface on a virtual machine with its private and public addresses", async () => {
    const recasedVm = recasedResourceGroup(VM_ID);
    const { client, mock } = clientOver({
      networkInterfaces: [
        nic("web-1-nic", {
          macAddress: "00-0D-3A-12-34-56",
          virtualMachine: { id: recasedVm },
          ipConfigurations: [
            // The secondary configuration is listed first; the primary one still comes first.
            {
              primary: false,
              privateIPAddress: "10.0.1.5",
              publicIPAddress: { id: "unused", ipAddress: "20.1.1.1" },
              subnet: { id: azureSubnetId("rg-Net", "vnet-a", "backend") },
            },
            {
              primary: true,
              privateIPAddress: "10.0.1.4",
              // Named by id alone: looked up in Public IP Addresses - List All.
              publicIPAddress: { id: PUBLIC_IP_ID },
              subnet: { id: SUBNET_ID },
            },
            // A repeated address is given once.
            { primary: false, privateIPAddress: "10.0.1.4", subnet: { id: SUBNET_ID } },
          ],
        }),
        // Attached to no virtual machine: no Virtual_Interface.
        nic("spare-nic", { virtualMachine: undefined }),
      ],
      publicIpAddresses: [
        { id: recasedResourceGroup(PUBLIC_IP_ID), ipAddress: "52.1.2.3" },
        {
          id: azureNetworkResourceId("rg-App", "publicIPAddresses", "other"),
          ipAddress: "9.9.9.9",
        },
      ],
    });

    const interfaces = await client.listNetworkInterfaces();

    expect(interfaces).toEqual([
      {
        id: nicId("web-1-nic"),
        name: "web-1-nic",
        vmProviderId: recasedVm,
        mac: "00:0d:3a:12:34:56",
        ipAddresses: ["10.0.1.4", "10.0.1.5", "52.1.2.3", "20.1.1.1"],
        connectionState: NETWORK_STATE.connectionState.connected,
        disconnectMethod: NETWORK_STATE.disconnectMethod.block,
        subnetId: SUBNET_ID,
        vpcId: VNET_ID,
      },
    ]);
    expect(mock.requestsOf("publicIPAddresses.listAll")).toHaveLength(1);
  });

  it("reads no public IP list where no interface names an address by id alone", async () => {
    const { client, mock } = clientOver({
      networkInterfaces: [
        nic("a", {
          ipConfigurations: [
            {
              primary: true,
              privateIPAddress: "10.0.1.4",
              publicIPAddress: { id: PUBLIC_IP_ID, ipAddress: "52.1.2.3" },
              subnet: { id: SUBNET_ID },
            },
          ],
        }),
      ],
    });

    const [only] = await client.listNetworkInterfaces();

    expect(only?.ipAddresses).toEqual(["10.0.1.4", "52.1.2.3"]);
    expect(mock.requestsOf("publicIPAddresses.listAll")).toHaveLength(0);
  });

  it("normalizes the MAC address and gives an empty one where ARM reports none", async () => {
    const { client } = clientOver({
      networkInterfaces: [
        nic("plain", { macAddress: "000D3A654321" }),
        nic("never-started", { macAddress: undefined }),
      ],
    });

    const macs = (await client.listNetworkInterfaces()).map((record) => record.mac);

    expect(macs).toEqual(["00:0d:3a:65:43:21", ""]);
  });

  it("gives Disconnected where the network security group is an isolation group", async () => {
    const isolation = azureMockIsolationGroup("rg-Net", "rackwalk-isolation", "westeurope");
    const otherCaseTag = {
      id: azureNetworkResourceId("rg-Net", "networkSecurityGroups", "iso-2"),
      name: "iso-2",
      location: "westeurope",
      tags: { [AZURE_ISOLATION_GROUP_TAG.toUpperCase()]: AZURE_ISOLATION_GROUP_TAG_VALUE },
    };
    const ordinary = {
      id: azureNetworkResourceId("rg-Net", "networkSecurityGroups", "web-nsg"),
      name: "web-nsg",
      location: "westeurope",
      tags: { [AZURE_ISOLATION_GROUP_TAG]: "false" },
    };
    const { client } = clientOver({
      networkSecurityGroups: [isolation, otherCaseTag, ordinary],
      networkInterfaces: [
        // The interface names the isolation group in another casing than the list.
        nic("isolated", {
          networkSecurityGroup: { id: recasedResourceGroup(isolation.id ?? "") },
        }),
        nic("isolated-2", { networkSecurityGroup: { id: otherCaseTag.id } }),
        nic("ordinary", { networkSecurityGroup: { id: ordinary.id } }),
        nic("no-group"),
      ],
    });

    const states = (await client.listNetworkInterfaces()).map((record) => [
      record.name,
      record.connectionState,
    ]);

    expect(states).toEqual([
      ["isolated", NETWORK_STATE.connectionState.disconnected],
      ["isolated-2", NETWORK_STATE.connectionState.disconnected],
      ["ordinary", NETWORK_STATE.connectionState.connected],
      ["no-group", NETWORK_STATE.connectionState.connected],
    ]);
  });

  it.each<AzureMockApi>([
    "networkInterfaces.listAll",
    "networkSecurityGroups.listAll",
    "publicIPAddresses.listAll",
  ])("rejects with a refused read where %s is refused", async (api) => {
    const { client } = clientOver({
      networkInterfaces: [
        nic("a", {
          ipConfigurations: [
            {
              primary: true,
              privateIPAddress: "10.0.1.4",
              publicIPAddress: { id: PUBLIC_IP_ID },
              subnet: { id: SUBNET_ID },
            },
          ],
        }),
      ],
      refuse: refuseApis([api]),
    });

    const error = await client.listNetworkInterfaces().then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    const classified = client.classifyReadError(error);
    expect(classified?.outcome).toBe("refused");
    expect(classified?.problem).not.toContain(AZURE_MOCK_SECRET);
  });
});

describe("AzureClient.listNetworks", () => {
  it("gives each virtual network and each subnet with the location as the Region and no zone", async () => {
    const frontend = azureSubnetId("rg-Net", "vnet-a", "frontend");
    const unnamed = azureSubnetId("rg-Net", "vnet-a", "unnamed");
    const { client } = clientOver({
      virtualNetworks: [
        {
          id: VNET_ID,
          name: "vnet-a",
          location: "westeurope",
          subnets: [{ id: frontend, name: "frontend" }, { id: unnamed }, { name: "no-id" }],
        },
        { id: azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-b"), name: "vnet-b" },
        {
          id: recasedResourceGroup(azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-c")),
          name: "vnet-c",
          location: "northeurope",
        },
      ],
    });

    const networks = await client.listNetworks();

    expect(networks).toEqual([
      { id: VNET_ID, name: "vnet-a", region: "westeurope", kind: "virtual network" },
      {
        id: frontend,
        name: "frontend",
        region: "westeurope",
        kind: "subnet",
        virtualNetworkId: VNET_ID,
      },
      {
        id: unnamed,
        name: "unnamed",
        region: "westeurope",
        kind: "subnet",
        virtualNetworkId: VNET_ID,
      },
      {
        id: recasedResourceGroup(azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-c")),
        name: "vnet-c",
        region: "northeurope",
        kind: "virtual network",
      },
    ]);
    for (const network of networks) {
      expect(network).not.toHaveProperty("zone");
    }
  });

  it("gives a virtual network no virtualNetworkId and reads nothing beyond the virtual network list", async () => {
    const { client, mock } = clientOver({
      virtualNetworks: [
        {
          id: VNET_ID,
          name: "vnet-a",
          location: "westeurope",
          subnets: [{ id: SUBNET_ID, name: "frontend" }],
        },
      ],
    });

    const networks = await client.listNetworks();

    for (const network of networks.filter((item) => item.kind === "virtual network")) {
      expect(network).not.toHaveProperty("virtualNetworkId");
    }
    expect(networks.find((item) => item.kind === "subnet")?.virtualNetworkId).toBe(VNET_ID);
    expect(mock.requests.map((request) => request.api)).toEqual(["virtualNetworks.listAll"]);
  });

  it("rejects with a refused read where the virtual network list is refused", async () => {
    const { client } = clientOver({
      virtualNetworks: [{ id: VNET_ID, name: "vnet-a", location: "westeurope" }],
      refuse: refuseApis(["virtualNetworks.listAll"]),
    });

    const error = await client.listNetworks().then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    const classified = client.classifyReadError(error);
    expect(classified?.outcome).toBe("refused");
    expect(classified?.problem).not.toContain(AZURE_MOCK_SECRET);
  });
});

describe("createAzureNetworkRestApis", () => {
  const ENDPOINT = "https://management.azure.com";
  const SCOPE = "https://management.azure.com/.default";

  function response(status: number, body: unknown, headers: Record<string, string> = {}) {
    return {
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: () => Promise.resolve(body),
    } satisfies AzureRestResponse;
  }

  function apisOver(pages: Record<string, AzureRestResponse>) {
    const requests: { url: string; init: Parameters<AzureRestFetch>[1] }[] = [];
    const fetch: AzureRestFetch = (url, init) => {
      requests.push({ url, init });
      const page = pages[url];
      return page === undefined
        ? Promise.reject(new Error(`unexpected request ${url}`))
        : Promise.resolve(page);
    };
    const apis = createAzureNetworkRestApis({
      credential: { getToken: () => Promise.resolve({ token: "arm-token" }) },
      subscriptionId: AZURE_MOCK_SUBSCRIPTION,
      endpoint: ENDPOINT,
      scope: SCOPE,
      fetch,
    });
    return { apis, requests };
  }

  const FIRST = `${ENDPOINT}/subscriptions/${AZURE_MOCK_SUBSCRIPTION}/providers/Microsoft.Network/networkInterfaces?api-version=${AZURE_NETWORK_API_VERSION}`;

  async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
    const all: T[] = [];
    for await (const item of items) {
      all.push(item);
    }
    return all;
  }

  it("pages through nextLink with GET requests and flattens the properties", async () => {
    const second = `${ENDPOINT}/page-2?$skiptoken=abc`;
    const { apis, requests } = apisOver({
      [FIRST]: response(200, {
        value: [
          {
            id: nicId("a"),
            name: "a",
            tags: { properties: "kept" },
            properties: {
              macAddress: "00-0D-3A-00-00-0A",
              virtualMachine: { id: VM_ID },
              ipConfigurations: [
                { name: "ipconfig1", properties: { primary: true, privateIPAddress: "10.0.0.4" } },
              ],
            },
          },
        ],
        nextLink: second,
      }),
      [second]: response(200, { value: [{ id: nicId("b"), name: "b", properties: {} }] }),
    });

    const items = await collect(apis.networkInterfaces.listAll());

    expect(items).toEqual([
      {
        id: nicId("a"),
        name: "a",
        tags: { properties: "kept" },
        macAddress: "00-0D-3A-00-00-0A",
        virtualMachine: { id: VM_ID },
        ipConfigurations: [{ name: "ipconfig1", primary: true, privateIPAddress: "10.0.0.4" }],
      },
      { id: nicId("b"), name: "b" },
    ]);
    expect(requests.map((request) => request.url)).toEqual([FIRST, second]);
    for (const { init } of requests) {
      expect(init.method).toBe("GET");
      expect(init.headers.Authorization).toBe("Bearer arm-token");
    }
  });

  it("does not follow a nextLink on another host", async () => {
    const { apis, requests } = apisOver({
      [FIRST]: response(200, { value: [], nextLink: "https://attacker.example/steal" }),
    });

    const error = await collect(apis.networkInterfaces.listAll()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AzureRestError);
    expect((error as AzureRestError).code).toBe("UnexpectedNextLink");
    expect(requests.map((request) => request.url)).toEqual([FIRST]);
  });

  it("throws an AzureRestError that is classified as a refused read on a 403 answer", async () => {
    const { apis } = apisOver({
      [FIRST]: response(403, {
        error: { code: "AuthorizationFailed", message: `no access ${AZURE_MOCK_SECRET}` },
      }),
    });

    const error = await collect(apis.networkInterfaces.listAll()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AzureRestError);
    expect((error as AzureRestError).statusCode).toBe(403);
    expect((error as AzureRestError).message).not.toContain(AZURE_MOCK_SECRET);
    expect(classifyAzureError(error)?.outcome).toBe("refused");
  });

  it("keeps the Retry-After header of a 429 answer for the rate-limit classification", async () => {
    const { apis } = apisOver({
      [FIRST]: response(429, { error: { code: "TooManyRequests" } }, { "retry-after": "7" }),
    });

    const error = await collect(apis.networkInterfaces.listAll()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(classifyAzureError(error)).toMatchObject({ outcome: "rate-limited", retryPeriod: 7000 });
  });
});
