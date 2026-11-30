// Unit tests of the interface-operation steps of the Azure operation client (network-topology
// tasks.md, task 5.8; design.md, design choice 11; Req 8.11, 8.12, 8.14, 8.16). The steps run
// through `azureOperationClient` over a fake `fetch` that plays the ARM endpoint, so each test
// sees the requests that ARM would receive with the User's Cloud_Identity token.
import type {
  AzureInterfaceOperationClient,
  ProviderId,
  ProviderOperationSupport,
} from "@rackwalk/contract";
import {
  AZURE_NETWORK_SUPPORT,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
} from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import { AZURE_NETWORK_API_VERSION } from "./interface-operations.js";
import {
  AzureArmError,
  type AzureFetch,
  type AzureFetchResponse,
  azureOperationClient,
} from "./operation-client.js";
import { AzureCloudCredentials } from "./sign-in-flow.js";

const TOKEN = "user-arm-token";
const ARM = "https://management.azure.com";
const QUERY = `api-version=${AZURE_NETWORK_API_VERSION}`;
const SUB = "sub-1";
const RG = "rg-app";
const NIC =
  `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Network/networkInterfaces/nic-1` as ProviderId;
const NIC_URL = `${ARM}${NIC}?${QUERY}`;
const VM =
  `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Compute/virtualMachines/vm-1` as ProviderId;
const APP_NSG =
  `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg-app` as ProviderId;
const NSG_LIST_URL = `${ARM}/subscriptions/${SUB}/providers/Microsoft.Network/networkSecurityGroups?${QUERY}`;
const ISOLATION_PATH = `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Network/networkSecurityGroups/rackwalk-isolation-westeurope`;
const ASYNC_URL = `${ARM}/subscriptions/${SUB}/providers/Microsoft.Network/locations/westeurope/operations/op-1?${QUERY}`;
const LOCATION_URL = `${ARM}/subscriptions/${SUB}/providers/Microsoft.Network/locations/westeurope/operationResults/op-2?${QUERY}`;

const IDENTITY = new AzureCloudCredentials({
  authorityHost: "https://login.microsoftonline.com",
  tenantId: "t",
  clientId: "c",
  scope: `${ARM}/.default`,
  accessToken: { token: TOKEN, expiresAt: 2_000_000_000_000, endpoint: ARM },
});

function response(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const answer: AzureFetchResponse = {
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    json: () => Promise.resolve(structuredClone(body)),
  };
  return answer;
}

/** One request as the fake ARM endpoint received it, its body parsed. */
interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** A fetch that answers each request through `route` and records it. */
function fakeFetch(route: (sent: Sent) => AzureFetchResponse) {
  const sent: Sent[] = [];
  const fetch: AzureFetch = async (url, init) => {
    const entry: Sent = {
      method: init.method,
      url,
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    };
    sent.push(entry);
    return route(entry);
  };
  return { fetch, sent };
}

/** A route that answers from a queue, in order. */
function queued(answers: AzureFetchResponse[]) {
  return () => {
    const next = answers.shift();
    if (next === undefined) throw new Error("no answer queued");
    return next;
  };
}

function clientOf(fetch: AzureFetch, time: FakeTime) {
  return azureOperationClient(IDENTITY, { endpoint: undefined, clock: time, timers: time, fetch });
}

/** Runs the promise to its end, moving the fake time on while it waits on a timer. */
async function drive<T>(time: FakeTime, promise: Promise<T>): Promise<T> {
  let done = false;
  const settled = promise.finally(() => {
    done = true;
  });
  // Handled by the caller once driven; this keeps the rejection from counting as unhandled.
  settled.catch(() => {});
  for (let round = 0; round < 100 && !done; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    time.advance(60_000);
  }
  return settled;
}

/** A network security group as `Network Security Groups - List All` gives it. */
function group(resourceGroup: string, name: string, location: string, tags: object = {}) {
  return {
    id: `/subscriptions/${SUB}/resourceGroups/${resourceGroup}/providers/Microsoft.Network/networkSecurityGroups/${name}`,
    location,
    tags,
  };
}

describe("findIsolationGroup", () => {
  it("finds the group with the isolation tag in the subscription and region, through every page", async () => {
    const time = new FakeTime(0);
    const nextLink = `${NSG_LIST_URL}&$skiptoken=2`;
    const { fetch, sent } = fakeFetch(
      queued([
        response(200, {
          value: [
            group("rg-x", "other-region", "northeurope", { "rackwalk-isolation-group": "true" }),
            group("rg-x", "untagged", "westeurope"),
            group("rg-x", "other-value", "westeurope", { "rackwalk-isolation-group": "false" }),
            group("rg-b", "rackwalk-isolation-westeurope", "West Europe", {
              "Rackwalk-Isolation-Group": "true",
            }),
          ],
          nextLink,
        }),
        response(200, {
          value: [
            group("rg-a", "rackwalk-isolation-westeurope", "westeurope", {
              "rackwalk-isolation-group": "true",
            }),
          ],
        }),
      ]),
    );
    const found = await clientOf(fetch, time).findIsolationGroup(SUB, "westeurope");

    // The lowest id of the tagged groups in the region, its location compared without case or spaces.
    expect(found).toBe(group("rg-a", "rackwalk-isolation-westeurope", "westeurope").id);
    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ["GET", NSG_LIST_URL],
      ["GET", nextLink],
    ]);
    expect(sent.every((s) => s.headers.Authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("gives no group where the region holds none with the tag", async () => {
    const time = new FakeTime(0);
    const { fetch } = fakeFetch(
      queued([response(200, { value: [group("rg-x", "untagged", "westeurope")] })]),
    );
    expect(await clientOf(fetch, time).findIsolationGroup(SUB, "westeurope")).toBeUndefined();
  });
});

describe("createIsolationGroup", () => {
  it("creates the tagged group with deny-all rules in the resource group and waits for ARM to finish", async () => {
    const time = new FakeTime(0);
    const { fetch, sent } = fakeFetch(
      queued([
        response(201, { id: ISOLATION_PATH }, { "Azure-AsyncOperation": ASYNC_URL }),
        response(200, { status: "InProgress" }),
        response(200, { status: "Succeeded" }),
      ]),
    );
    const created = clientOf(fetch, time)
      .createIsolationGroup(SUB, RG, "West Europe")
      .then((id) => ({ id, requestsSent: sent.length }));
    const { id, requestsSent } = await drive(time, created);

    expect(id).toBe(ISOLATION_PATH);
    // It resolves only after the poll that reports success.
    expect(requestsSent).toBe(3);
    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ["PUT", `${ARM}${ISOLATION_PATH}?${QUERY}`],
      ["GET", ASYNC_URL],
      ["GET", ASYNC_URL],
    ]);
    const put = sent[0];
    expect(put?.headers).toMatchObject({
      "If-None-Match": "*",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    });
    const denyAll = (direction: string) => ({
      name: `rackwalk-deny-all-${direction.toLowerCase()}`,
      properties: {
        priority: 100,
        direction,
        access: "Deny",
        protocol: "*",
        sourceAddressPrefix: "*",
        sourcePortRange: "*",
        destinationAddressPrefix: "*",
        destinationPortRange: "*",
      },
    });
    expect(put?.body).toEqual({
      location: "westeurope",
      tags: { "rackwalk-isolation-group": "true" },
      properties: { securityRules: [denyAll("Inbound"), denyAll("Outbound")] },
    });
  });
});

describe("Disconnect_Interface through the steps", () => {
  it("creates the missing isolation group and writes the record tags before the network security group changes", async () => {
    const time = new FakeTime(0);
    // A stateful ARM: one network interface, and a subscription without an isolation group.
    let etag = 1;
    let nic: Record<string, unknown> = {
      id: NIC,
      name: "nic-1",
      location: "westeurope",
      etag: `W/"${etag}"`,
      tags: { owner: "team-a" },
      properties: {
        ipConfigurations: [{ name: "ipconfig1" }],
        networkSecurityGroup: { id: APP_NSG },
      },
    };
    const groups: { id: string; location: string; tags: unknown }[] = [];
    const { fetch, sent } = fakeFetch((request) => {
      const path = new URL(request.url).pathname;
      if (request.url === ASYNC_URL) return response(200, { status: "Succeeded" });
      if (path === NIC && request.method === "GET") return response(200, nic);
      if (path === NIC && request.method === "PATCH") {
        etag += 1;
        nic = { ...nic, etag: `W/"${etag}"`, tags: (request.body as { tags: unknown }).tags };
        return response(200, nic);
      }
      if (path === NIC && request.method === "PUT") {
        etag += 1;
        nic = { ...(request.body as Record<string, unknown>), etag: `W/"${etag}"` };
        return response(200, nic, { "Azure-AsyncOperation": ASYNC_URL });
      }
      if (request.url === NSG_LIST_URL) return response(200, { value: groups });
      if (path === ISOLATION_PATH && request.method === "PUT") {
        const body = request.body as { location: string; tags: unknown };
        groups.push({ id: ISOLATION_PATH, location: body.location, tags: body.tags });
        return response(201, { id: ISOLATION_PATH });
      }
      return response(404, { error: { code: "ResourceNotFound" } });
    });
    const client = clientOf(fetch, time);
    // The Operation entries use the operation client only; the read client is for the reader.
    const entries = (AZURE_NETWORK_SUPPORT.operations ??
      []) as readonly ProviderOperationSupport<AzureInterfaceOperationClient>[];
    const disconnect = entries.find((entry) => entry.operation === NETWORK_OPERATIONS.disconnect);
    if (disconnect === undefined) throw new Error("no Disconnect_Interface entry");

    await drive(
      time,
      disconnect.run({
        client,
        target: {
          kind: NETWORK_KINDS.virtualInterface,
          providerId: NIC,
          entityProviderId: VM,
          fields: {},
        },
      }),
    );

    const label = (s: Sent) => {
      const path = new URL(s.url).pathname;
      if (path === NIC) return `${s.method} interface`;
      if (path === ISOLATION_PATH) return `${s.method} isolation group`;
      if (s.url === NSG_LIST_URL) return `${s.method} group list`;
      return `${s.method} poll`;
    };
    expect(sent.map(label)).toEqual([
      "GET interface",
      "GET group list",
      "PUT isolation group",
      "GET interface",
      "PATCH interface",
      "GET interface",
      "PUT interface",
      "GET poll",
    ]);

    // The record names the earlier network security group and keeps the interface's other tags.
    expect(sent[4]?.body).toEqual({
      tags: {
        owner: "team-a",
        "rackwalk-record": "block",
        "rackwalk-record-nsg-parts": "1",
        "rackwalk-record-nsg-1": APP_NSG,
      },
    });
    // The change puts the isolation group in place, keeps the other properties, and is
    // conditional on the etag of the interface as the record left it.
    const change = sent[6];
    expect(change?.headers["If-Match"]).toBe('W/"2"');
    expect(change?.body).toMatchObject({
      tags: { "rackwalk-record": "block" },
      properties: {
        ipConfigurations: [{ name: "ipconfig1" }],
        networkSecurityGroup: { id: ISOLATION_PATH },
      },
    });
    expect(await client.describeNetworkInterface(NIC)).toEqual({
      id: NIC,
      subscriptionId: SUB,
      resourceGroup: RG,
      region: "westeurope",
      networkSecurityGroupId: ISOLATION_PATH,
      record: { method: "block", networkSecurityGroupId: APP_NSG },
    });
  });
});

describe("asynchronous updates", () => {
  it("polls the Azure-AsyncOperation of a network security group change until it succeeds", async () => {
    const time = new FakeTime(0);
    const { fetch, sent } = fakeFetch(
      queued([
        response(200, {
          id: NIC,
          etag: 'W/"7"',
          properties: { ipConfigurations: [], networkSecurityGroup: { id: ISOLATION_PATH } },
        }),
        response(200, {}, { "Azure-AsyncOperation": ASYNC_URL, "Retry-After": "5" }),
        response(200, { status: "InProgress" }),
        response(200, { status: "InProgress" }),
        response(200, { status: "Succeeded" }),
      ]),
    );
    const done = clientOf(fetch, time)
      .setNetworkSecurityGroup(NIC, null)
      .then(() => sent.length);

    expect(await drive(time, done)).toBe(5);
    expect(sent.map((s) => s.method)).toEqual(["GET", "PUT", "GET", "GET", "GET"]);
    expect(sent.slice(2).every((s) => s.url === ASYNC_URL)).toBe(true);
    // `null` removes the network security group and keeps the other properties.
    expect(sent[1]?.body).toEqual({ id: NIC, etag: 'W/"7"', properties: { ipConfigurations: [] } });
  });

  it("polls the Location of an accepted tag update until ARM stops answering 202", async () => {
    const time = new FakeTime(0);
    const { fetch, sent } = fakeFetch(
      queued([
        response(200, { id: NIC, tags: {} }),
        response(202, {}, { Location: LOCATION_URL }),
        response(202),
        response(200),
      ]),
    );
    const done = clientOf(fetch, time)
      .writeRecord(NIC, { method: "block", networkSecurityGroupId: null })
      .then(() => sent.length);

    expect(await drive(time, done)).toBe(4);
    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ["GET", NIC_URL],
      ["PATCH", NIC_URL],
      ["GET", LOCATION_URL],
      ["GET", LOCATION_URL],
    ]);
    expect(sent[1]?.body).toEqual({
      tags: { "rackwalk-record": "block", "rackwalk-record-nsg-parts": "0" },
    });
  });
});

describe("requests to another origin", () => {
  it("does not follow a poll URL of another origin with the token", async () => {
    const time = new FakeTime(0);
    const { fetch, sent } = fakeFetch(
      queued([
        response(200, { id: NIC, properties: {} }),
        response(200, {}, { "Azure-AsyncOperation": "https://elsewhere.example/operations/op-1" }),
      ]),
    );
    const error = await drive(
      time,
      clientOf(fetch, time).setNetworkSecurityGroup(NIC, ISOLATION_PATH),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AzureArmError);
    expect(error).toMatchObject({ code: "UnexpectedPollingUrl" });
    expect(sent).toHaveLength(2);
    expect(sent.every((s) => new URL(s.url).origin === ARM)).toBe(true);
  });

  it("does not follow a next page of another origin", async () => {
    const time = new FakeTime(0);
    const { fetch, sent } = fakeFetch(
      queued([response(200, { value: [], nextLink: "https://elsewhere.example/page-2" })]),
    );
    const error = await clientOf(fetch, time)
      .findIsolationGroup(SUB, "westeurope")
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "UnexpectedPollingUrl" });
    expect(sent.map((s) => s.url)).toEqual([NSG_LIST_URL]);
  });

  it("sends nothing for an id that is no network interface", async () => {
    const time = new FakeTime(0);
    const { fetch, sent } = fakeFetch(queued([]));
    const error = await clientOf(fetch, time)
      .describeNetworkInterface(VM)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AzureArmError);
    expect(error).toMatchObject({ code: "InvalidResourceId" });
    expect(sent).toHaveLength(0);
  });
});

describe("ARM errors", () => {
  it("carries the status and the code of a refused step, without ARM's message", async () => {
    const time = new FakeTime(0);
    const armMessage =
      "The client 'alice@contoso.example' with object id '1234' does not have authorization to perform action 'Microsoft.Network/networkInterfaces/write'";
    const { fetch } = fakeFetch(
      queued([
        response(200, { id: NIC, tags: { owner: "team-a" } }),
        response(403, { error: { code: "AuthorizationFailed", message: armMessage } }),
      ]),
    );
    const error = await clientOf(fetch, time)
      .writeRecord(NIC, { method: "block", networkSecurityGroupId: APP_NSG })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AzureArmError);
    expect(error).toMatchObject({ statusCode: 403, code: "AuthorizationFailed" });
    const text = String((error as Error).message);
    expect(text).toBe("Azure Resource Manager answered with 403 AuthorizationFailed");
    expect(text).not.toContain("alice");
    expect(text).not.toContain(TOKEN);
  });

  it("carries the code of a failed asynchronous operation, without ARM's message", async () => {
    const time = new FakeTime(0);
    const { fetch } = fakeFetch(
      queued([
        response(201, { id: ISOLATION_PATH }, { "Azure-AsyncOperation": ASYNC_URL }),
        response(200, {
          status: "Failed",
          error: { code: "SecurityRuleInvalid", message: "rule detail from ARM" },
        }),
      ]),
    );
    const error = await drive(
      time,
      clientOf(fetch, time).createIsolationGroup(SUB, RG, "westeurope"),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AzureArmError);
    expect(error).toMatchObject({ statusCode: undefined, code: "SecurityRuleInvalid" });
    expect(String((error as Error).message)).not.toContain("rule detail");
  });
});
