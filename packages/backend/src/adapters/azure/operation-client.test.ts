// Unit tests of the Azure operation client and the Azure Operation error classification
// (vm-operations tasks.md, task 5.5; Req 5.13, 6.1, 7.6, 7.7, 7.10; design.md, design choice 3 and
// Error Handling).
import { type ProviderId, ProviderOperationError } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../../test/support/fake-runtime.js";
import {
  InvalidVmTargetError,
  OperationCredentialsError,
  SuspendedPowerOffError,
} from "../vm-operation-support.js";
import { classifyAzureOperationError } from "./client.js";
import {
  AzureArmError,
  type AzureFetch,
  type AzureFetchResponse,
  azureOperationClient,
} from "./operation-client.js";
import { AzureCloudCredentials } from "./sign-in-flow.js";

const TOKEN = "user-arm-token";
const ARM = "https://management.azure.com";
const VM =
  "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm1" as ProviderId;
const ASYNC_URL = `${ARM}/subscriptions/s/providers/Microsoft.Compute/locations/westeurope/operations/op-42?api-version=2024-07-01`;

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
    json: () => Promise.resolve(body),
  };
  return answer;
}

/** A fetch that answers from a queue and records each request. */
function fakeFetch(answers: AzureFetchResponse[]) {
  const requests: { url: string; method: string; auth: string | undefined }[] = [];
  const fetch: AzureFetch = (url, init) => {
    requests.push({ url, method: init.method, auth: init.headers.Authorization });
    const next = answers.shift();
    return next === undefined ? Promise.reject(new Error("no answer")) : Promise.resolve(next);
  };
  return { fetch, requests };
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

describe("azureOperationClient", () => {
  it("acknowledges on the 202, polls the async operation with the User's token, and resolves on success", async () => {
    const time = new FakeTime(0);
    const { fetch, requests } = fakeFetch([
      response(202, {}, { "Azure-AsyncOperation": ASYNC_URL, "Retry-After": "5" }),
      response(200, { status: "InProgress" }),
      response(200, { status: "Succeeded" }),
    ]);
    const client = azureOperationClient(IDENTITY, {
      endpoint: undefined,
      clock: time,
      timers: time,
      fetch,
    });
    const accepted: (string | undefined)[] = [];
    const result = await drive(
      time,
      client.runVmAction(VM, { action: "deallocate", hibernate: true }, (id) => accepted.push(id)),
    );
    expect(accepted).toEqual(["op-42"]);
    expect(result).toEqual({ operationId: "op-42" });
    expect(requests.map((r) => r.method)).toEqual(["POST", "GET", "GET"]);
    expect(requests[0]?.url).toBe(`${ARM}${VM}/deallocate?api-version=2024-07-01&hibernate=true`);
    expect(requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("rejects with the ARM code of a failed async operation and of an error answer", async () => {
    const time = new FakeTime(0);
    const failed = fakeFetch([
      response(202, {}, { "Azure-AsyncOperation": ASYNC_URL }),
      response(200, { status: "Failed", error: { code: "OperationNotAllowed", message: "x" } }),
    ]);
    const client = azureOperationClient(IDENTITY, {
      endpoint: undefined,
      clock: time,
      timers: time,
      fetch: failed.fetch,
    });
    const error = await drive(time, client.runVmAction(VM, { action: "start" })).catch((e) => e);
    expect(error).toBeInstanceOf(AzureArmError);
    expect(classifyAzureOperationError(error).category).toBe("Conflict");

    const refused = fakeFetch([response(403, { error: { code: "AuthorizationFailed" } })]);
    const other = azureOperationClient(IDENTITY, {
      endpoint: undefined,
      clock: time,
      timers: time,
      fetch: refused.fetch,
    });
    const denial = await other.runVmAction(VM, { action: "restart" }).catch((e) => e);
    expect(classifyAzureOperationError(denial).category).toBe("Authorization");
  });

  it("does not send the token to a poll URL of another origin", async () => {
    const time = new FakeTime(0);
    const { fetch, requests } = fakeFetch([
      response(202, {}, { "Azure-AsyncOperation": "https://elsewhere.example/operations/op" }),
    ]);
    const client = azureOperationClient(IDENTITY, {
      endpoint: undefined,
      clock: time,
      timers: time,
      fetch,
    });
    const error = await drive(time, client.runVmAction(VM, { action: "start" })).catch((e) => e);
    expect(error).toMatchObject({ code: "UnexpectedPollingUrl" });
    expect(requests).toHaveLength(1);
  });

  it("lists the permissions at the VM's scope through every page", async () => {
    const time = new FakeTime(0);
    const { fetch, requests } = fakeFetch([
      response(200, { value: [{ actions: ["Microsoft.Compute/*"] }], nextLink: `${ARM}/next` }),
      response(200, {
        value: [{ actions: [], notActions: ["Microsoft.Compute/virtualMachines/start/action"] }],
      }),
    ]);
    const client = azureOperationClient(IDENTITY, {
      endpoint: undefined,
      clock: time,
      timers: time,
      fetch,
    });
    expect(await client.permissionsForResource(VM)).toEqual([
      { actions: ["Microsoft.Compute/*"], notActions: [] },
      { actions: [], notActions: ["Microsoft.Compute/virtualMachines/start/action"] },
    ]);
    expect(requests[0]?.url).toBe(
      `${ARM}${VM}/providers/Microsoft.Authorization/permissions?api-version=2022-04-01`,
    );
  });

  it("refuses credentials that are no Azure Cloud_Identity", () => {
    const time = new FakeTime(0);
    expect(() =>
      azureOperationClient(
        { reveal: () => ({}) },
        { endpoint: undefined, clock: time, timers: time },
      ),
    ).toThrow(OperationCredentialsError);
  });
});

describe("classifyAzureOperationError", () => {
  it("follows the Error Handling table for each listed status and code", () => {
    const table: [number | undefined, string | undefined, string][] = [
      [401, undefined, "Authentication"],
      [undefined, "ExpiredAuthenticationToken", "Authentication"],
      [undefined, "InvalidAuthenticationToken", "Authentication"],
      [403, "AuthorizationFailed", "Authorization"],
      [404, "ResourceNotFound", "Not_Found"],
      [409, "Conflict", "Conflict"],
      [undefined, "OperationNotAllowed", "Conflict"],
      [429, undefined, "Rate_Limited"],
      [500, "InternalServerError", "Provider_Error"],
    ];
    for (const [status, code, category] of table) {
      expect(
        classifyAzureOperationError(new AzureArmError(status, code)).category,
        `${status} ${code}`,
      ).toBe(category);
    }
    expect(classifyAzureOperationError(new InvalidVmTargetError("Azure")).category).toBe(
      "Not_Found",
    );
    expect(classifyAzureOperationError(new SuspendedPowerOffError()).category).toBe("Conflict");
    expect(classifyAzureOperationError(new Error("socket")).category).toBe("Provider_Error");
  });

  it("passes the category and message of a ProviderOperationError through", () => {
    const message = "The earlier traffic rules of the Virtual_Interface are not recorded.";
    expect(classifyAzureOperationError(new ProviderOperationError("Conflict", message))).toEqual({
      category: "Conflict",
      message,
    });
  });
});
