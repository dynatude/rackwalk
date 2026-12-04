// Unit tests of the Azure ownership check against the fake authorization server
// (keyless-connections tasks.md, task 11.4; design choices 5 and 12; criterion 2.19; regression
// test 5 of decisions.md): the subscription read passes on 200 and fails on 403 and 404 with ARM's
// error code.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ARM_SCOPE,
  FakeAuthorizationServer,
} from "../../../test/support/fake-authorization-server.js";
import { AZURE_SUBSCRIPTIONS_API_VERSION, checkAzureOwnership } from "./ownership-check.js";

const TENANT = "3c9f1a2b-4d5e-4f60-8a71-b2c3d4e5f607";
const SUBSCRIPTION = "5b1e2c3d-4e5f-4a60-9b71-c2d3e4f5a6b7";
const CLIENT_ID = "6d7e8f90-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const CLIENT_SECRET = "fake-entra-app-secret";

let fake: FakeAuthorizationServer;

beforeEach(async () => {
  fake = await FakeAuthorizationServer.start({
    azure: {
      tenantId: TENANT,
      apps: { [CLIENT_ID]: { clientSecret: CLIENT_SECRET } },
      subscriptions: [{ subscriptionId: SUBSCRIPTION, displayName: "Production" }],
    },
  });
});

afterEach(async () => {
  await fake.close();
});

/** An ARM token that the fake issued for the tenant. */
async function armToken(): Promise<string> {
  const response = await fetch(`${fake.azureAuthorityHost}/${TENANT}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      scope: ARM_SCOPE,
    }),
  });
  const body = (await response.json()) as { access_token: string };
  return body.access_token;
}

async function check(subscriptionId = SUBSCRIPTION) {
  return checkAzureOwnership({
    armEndpoint: `${fake.armEndpoint}/`,
    subscriptionId,
    accessToken: await armToken(),
  });
}

describe("checkAzureOwnership", () => {
  it("passes where ARM answers 200 to the subscription read", async () => {
    expect(await check()).toEqual({ outcome: "passed" });
    const request = fake.requestsTo("arm-get-subscription").at(-1);
    expect(request).toMatchObject({
      method: "GET",
      query: { "api-version": AZURE_SUBSCRIPTIONS_API_VERSION },
      status: 200,
    });
    expect(request?.path).toContain(`/subscriptions/${SUBSCRIPTION}`);
  });

  it("fails with AuthorizationFailed where ARM answers 403", async () => {
    fake.config.azure.subscriptionAccess[SUBSCRIPTION] = 403;
    expect(await check()).toEqual({
      outcome: "failed",
      status: 403,
      errorCode: "AuthorizationFailed",
    });
  });

  it("fails with SubscriptionNotFound where ARM answers 404", async () => {
    expect(await check("9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d")).toEqual({
      outcome: "failed",
      status: 404,
      errorCode: "SubscriptionNotFound",
    });
  });

  it("fails with HTTP <status> where ARM gives no error code, and with NetworkError unreached", async () => {
    const noCode = await checkAzureOwnership({
      armEndpoint: "https://management.example",
      subscriptionId: SUBSCRIPTION,
      accessToken: "token",
      fetch: async () => new Response("busy", { status: 503 }),
    });
    expect(noCode).toEqual({ outcome: "failed", status: 503, errorCode: "HTTP 503" });

    const unreached = await checkAzureOwnership({
      armEndpoint: "https://management.example",
      subscriptionId: SUBSCRIPTION,
      accessToken: "token",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(unreached).toEqual({ outcome: "failed", errorCode: "NetworkError" });
  });
});
