// Unit tests of the Azure Cloud_Sign_In flow against the fake authorization server (administration
// tasks.md, task 8.3; design choice 11; Req 2.9).
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ARM_SCOPE,
  CLIENT_ASSERTION_TYPE,
  FakeAuthorizationServer,
  METRICS_SCOPE,
} from "../../../test/support/fake-authorization-server.js";
import { selfSignedCertificate } from "../../../test/support/self-signed-certificate.js";
import type { CloudSignInContext, CloudSignInFlow } from "../../auth/cloud-identity/flow.js";
import type { ResolvedEntraApp } from "../../config/load-config.js";
import { SecretValue } from "../../config/secrets.js";
import { AZURE_CLOUD_SIGN_IN } from "./registration.js";
import {
  AzureCloudCredentials,
  azureAccessTokenOf,
  azureIdentityName,
  createAzureCloudSignInFlow,
} from "./sign-in-flow.js";

const TENANT = "00000000-0000-4000-8000-00000000a2e1";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const CALLBACK = "https://rackwalk.example.com/auth/cloud/callback";
const NOW = 1_800_000_000_000;

const CONNECTION: CloudConnection = {
  id: "azure-1" as ConnectionId,
  name: "Production",
  adapterType: "azure",
  credentials: {},
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

function context(
  options: Record<string, string> = {},
  credentials: Record<string, SecretValue> = {},
): CloudSignInContext {
  return {
    purpose: "connect",
    connection: CONNECTION,
    settings: { options: { tenantId: TENANT, clientId: CLIENT, ...options }, credentials },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups: [],
    pendingId: "pending-1",
    callbackUrl: CALLBACK,
  };
}

let fake: FakeAuthorizationServer;
let flow: CloudSignInFlow;

beforeEach(async () => {
  fake = await FakeAuthorizationServer.start({ now: () => NOW });
  flow = createAzureCloudSignInFlow({ authorityHost: fake.azureAuthorityHost, now: () => NOW });
});

afterEach(async () => {
  await fake.close();
});

/** Runs `begin`, the browser step at the fake, and `callback`. */
async function signIn(ctx = context()) {
  const begun = await flow.begin(ctx);
  if (begun.kind !== "redirect") throw new Error(`expected redirect, got ${JSON.stringify(begun)}`);
  const back = await fake.signIn(begun.url);
  return { begun, back, step: await flow.callback(ctx, begun.flowState, back.searchParams) };
}

describe("createAzureCloudSignInFlow", () => {
  it("names Microsoft Entra ID as a provider sign-in", () => {
    expect(flow.descriptor).toBe(AZURE_CLOUD_SIGN_IN);
    expect(AZURE_CLOUD_SIGN_IN.method).toBe("provider");
  });

  it("redirects to the tenant with PKCE S256, the ARM scope, and the pending state", async () => {
    const { begun, back } = await signIn();
    if (begun.kind !== "redirect") throw new Error("expected redirect");
    const url = new URL(begun.url);
    expect(url.pathname).toBe(`/azure/${TENANT}/oauth2/v2.0/authorize`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).not.toBe("");
    expect(url.searchParams.get("state")).toBe("pending-1");
    expect(url.searchParams.get("client_id")).toBe(CLIENT);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining([ARM_SCOPE, "offline_access"]),
    );
    expect(back.searchParams.get("state")).toBe("pending-1");
    expect(back.searchParams.get("code")).not.toBeNull();
  });

  it("connects with the ARM token and the signed-in user's name", async () => {
    const { step } = await signIn();
    if (step.kind !== "connected")
      throw new Error(`expected connected, got ${JSON.stringify(step)}`);
    expect(step.identityName).toBe("Azure User (azure.user@example.test)");
    expect(step.credentials).toBeInstanceOf(AzureCloudCredentials);
    expect(step.renewable).toBe(true);
    expect(step.expiresAt).toBe(NOW + 3600 * 1000);
    const token = azureAccessTokenOf(step.credentials);
    expect(token?.endpoint).toBe("https://management.azure.com");
    expect(token?.expiresAt).toBe(step.expiresAt);
    expect(JSON.stringify(step)).not.toContain(token?.token ?? "missing");
    expect(String(step.credentials)).toBe("[redacted]");
    const [exchange] = fake.requestsTo("azure-token");
    expect(exchange?.status).toBe(200);
    expect(exchange?.body).toMatchObject({ grant_type: "authorization_code", client_id: CLIENT });
  });

  it("sends the app's client secret where the settings hold one", async () => {
    const { step } = await signIn(context({}, { clientSecret: new SecretValue("app-secret") }));
    expect(step.kind).toBe("connected");
    expect(fake.requestsTo("azure-token")[0]?.body).toMatchObject({ client_secret: "app-secret" });
  });

  it("fails on a refused code and on a denied sign-in", async () => {
    const ctx = context();
    const begun = await flow.begin(ctx);
    if (begun.kind !== "redirect") throw new Error("expected redirect");
    const back = await fake.signIn(begun.url);
    fake.refuseCode(back.searchParams.get("code") ?? "");
    const refused = await flow.callback(ctx, begun.flowState, back.searchParams);
    expect(refused).toEqual({
      kind: "failed",
      reason: expect.stringContaining("AADSTS70008"),
    });

    fake.config.denySignIn = true;
    const again = await flow.begin(ctx);
    if (again.kind !== "redirect") throw new Error("expected redirect");
    const denied = await fake.signIn(again.url);
    expect((await flow.callback(ctx, again.flowState, denied.searchParams)).kind).toBe("failed");
  });

  it("fails without contacting the provider when the settings name no client", async () => {
    expect((await flow.begin(context({ clientId: "" }))).kind).toBe("failed");
    expect((await flow.begin(context({ tenantId: "../evil" }))).kind).toBe("failed");
    expect(fake.requests).toHaveLength(0);
  });

  it("renews with the refresh token", async () => {
    const { step } = await signIn();
    if (step.kind !== "connected") throw new Error("expected connected");
    const renewal = await flow.renew?.(step.credentials);
    if (renewal?.outcome !== "ok") throw new Error(`expected ok, got ${JSON.stringify(renewal)}`);
    const refresh = fake.requestsTo("azure-token").at(-1);
    expect(refresh?.body).toMatchObject({
      grant_type: "refresh_token",
      scope: expect.stringContaining(ARM_SCOPE),
    });
    expect(refresh?.status).toBe(200);
    const before = azureAccessTokenOf(step.credentials);
    const after = azureAccessTokenOf(renewal.credentials);
    expect(after?.token).not.toBe(before?.token);
    expect(renewal.expiresAt).toBe(after?.expiresAt);
  });

  it("fails renewal on a refused refresh token and where none was issued", async () => {
    const { step } = await signIn();
    if (step.kind !== "connected") throw new Error("expected connected");
    const refreshToken = (step.credentials as AzureCloudCredentials).reveal().renewal?.refreshToken;
    fake.refuseRefreshToken(refreshToken ?? "");
    expect((await flow.renew?.(step.credentials))?.outcome).toBe("failed");

    fake.config.azure.issueRefreshToken = false;
    const { step: second } = await signIn();
    if (second.kind !== "connected") throw new Error("expected connected");
    expect(second.renewable).toBe(false);
    expect((await flow.renew?.(second.credentials))?.outcome).toBe("failed");
  });
});

describe("azureIdentityName", () => {
  it("prefers the display name with the sign-in name and falls back to the object id", () => {
    expect(azureIdentityName({ name: "Ana", preferred_username: "ana@x.test" })).toBe(
      "Ana (ana@x.test)",
    );
    expect(azureIdentityName({ upn: "ana@x.test" })).toBe("ana@x.test");
    expect(azureIdentityName({ oid: "1234" })).toBe("1234");
    expect(azureIdentityName({})).toBeUndefined();
  });
});

// keyless-connections tasks.md, task 11.2; design choices 5, 9, and 13; Req 2.7, 2.13, 2.19 to
// 2.21, 3.1, 3.7.
describe("createAzureCloudSignInFlow through the Rackwalk_Entra_App", () => {
  const APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
  const SUBSCRIPTION = "6f1c2d3e-0000-4000-8000-0000000000a1";
  const OTHER_SUBSCRIPTION = "6f1c2d3e-0000-4000-8000-0000000000a2";
  const APP_SECRET = "entra-app-secret";
  const secretApp: ResolvedEntraApp = {
    clientId: APP,
    credential: { kind: "client-secret", secret: new SecretValue(APP_SECRET) },
  };

  function appFlow(entraApp: ResolvedEntraApp = secretApp): CloudSignInFlow {
    return createAzureCloudSignInFlow({
      authorityHost: fake.azureAuthorityHost,
      armEndpoint: fake.armEndpoint,
      entraApp,
      now: () => NOW,
    });
  }

  /** A context without `clientId`, for `purpose`, with the draft values given. */
  function appContext(
    purpose: CloudSignInContext["purpose"],
    options: Record<string, string> = {},
    draft: { tenantId?: string; subscriptionId?: string } = {},
  ): CloudSignInContext {
    return {
      purpose,
      ...(purpose === "connect"
        ? {}
        : {
            draft: {
              draftId: "draft-1",
              connectionId: CONNECTION.id,
              connectionKind: purpose === "setup-azure" ? "quick-connect" : "always-on",
              ...draft,
            },
          }),
      connection: CONNECTION,
      settings: { options, credentials: {} },
      user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
      groups: [],
      pendingId: "pending-1",
      callbackUrl: CALLBACK,
    };
  }

  async function run(appSignIn: CloudSignInFlow, ctx: CloudSignInContext) {
    const begun = await appSignIn.begin(ctx);
    if (begun.kind !== "redirect")
      throw new Error(`expected redirect, got ${JSON.stringify(begun)}`);
    const back = await fake.signIn(begun.url);
    return { begun, step: await appSignIn.callback(ctx, begun.flowState, back.searchParams) };
  }

  beforeEach(() => {
    fake.config.azure.subscriptions = [
      { subscriptionId: SUBSCRIPTION, displayName: "Production" },
      { subscriptionId: OTHER_SUBSCRIPTION, displayName: "Staging" },
    ];
  });

  it("signs in at the saved tenant with the app's client and secret, without clientId", async () => {
    const { begun, step } = await run(appFlow(), appContext("connect", { tenantId: TENANT }));
    if (begun.kind !== "redirect") throw new Error("expected redirect");
    const url = new URL(begun.url);
    expect(url.pathname).toBe(`/azure/${TENANT}/oauth2/v2.0/authorize`);
    expect(url.searchParams.get("client_id")).toBe(APP);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(step.kind).toBe("connected");
    expect(fake.requestsTo("azure-token")[0]?.body).toMatchObject({
      client_id: APP,
      client_secret: APP_SECRET,
    });
    expect(JSON.stringify(step)).not.toContain(APP_SECRET);
  });

  it("authenticates with a client assertion where the app holds a certificate", async () => {
    const certificate = selfSignedCertificate(NOW, "rsa");
    const app: ResolvedEntraApp = {
      clientId: APP,
      credential: {
        kind: "certificate",
        pem: new SecretValue(`${certificate.certificatePem}\n${certificate.privateKeyPem}`),
      },
    };
    const { step } = await run(appFlow(app), appContext("connect", { tenantId: TENANT }));
    expect(step.kind).toBe("connected");
    const body = fake.requestsTo("azure-token")[0]?.body;
    expect(body).toMatchObject({ client_assertion_type: CLIENT_ASSERTION_TYPE });
    expect(body).not.toHaveProperty("client_secret");
    const [, claims] = String(body?.client_assertion).split(".");
    expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString("utf8"))).toMatchObject({
      iss: APP,
      sub: APP,
      aud: `${fake.azureAuthorityHost}/${TENANT}/oauth2/v2.0/token`,
    });
  });

  it("runs setup-azure at the organizations authority and offers the subscriptions", async () => {
    const appSignIn = appFlow();
    const ctx = appContext("setup-azure");
    const { begun, step } = await run(appSignIn, ctx);
    if (begun.kind !== "redirect") throw new Error("expected redirect");
    expect(new URL(begun.url).pathname).toBe("/azure/organizations/oauth2/v2.0/authorize");
    if (step.kind !== "choose") throw new Error(`expected choose, got ${JSON.stringify(step)}`);
    expect(step.choices).toEqual([
      { id: SUBSCRIPTION, label: `Production (${SUBSCRIPTION})` },
      { id: OTHER_SUBSCRIPTION, label: `Staging (${OTHER_SUBSCRIPTION})` },
    ]);

    const chosen = await appSignIn.choose?.(ctx, step.flowState, SUBSCRIPTION);
    if (chosen?.kind !== "connected")
      throw new Error(`expected connected, got ${JSON.stringify(chosen)}`);
    // The tenant is the token's `tid`, the fake's tenant at `organizations`.
    expect(chosen.selection).toEqual({
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION,
      qualifies: true,
    });
    expect((chosen.credentials as AzureCloudCredentials).reveal().tenantId).toBe(TENANT);
    expect(fake.requestsTo("arm-permissions").at(-1)?.path).toBe(
      `/arm/subscriptions/${SUBSCRIPTION}/providers/Microsoft.Authorization/permissions`,
    );
  });

  it("marks a setup-azure selection that excludes a read as not qualifying", async () => {
    fake.config.azure.permissions[SUBSCRIPTION] = [
      { actions: ["*/read"], notActions: ["Microsoft.Compute/virtualMachines/read"] },
    ];
    const appSignIn = appFlow();
    const ctx = appContext("setup-azure");
    const { step } = await run(appSignIn, ctx);
    if (step.kind !== "choose") throw new Error("expected choose");
    const chosen = await appSignIn.choose?.(ctx, step.flowState, SUBSCRIPTION);
    expect(chosen).toMatchObject({ kind: "connected", selection: { qualifies: false } });
    expect((await appSignIn.choose?.(ctx, step.flowState, "not-listed"))?.kind).toBe("failed");
  });

  it("runs verify-azure at the draft's tenant and fails with ARM's error code", async () => {
    const draft = { tenantId: TENANT, subscriptionId: SUBSCRIPTION };
    const passed = await run(appFlow(), appContext("verify-azure", {}, draft));
    expect(passed.step.kind).toBe("connected");
    expect(fake.requestsTo("arm-get-subscription").at(-1)).toMatchObject({
      path: `/arm/subscriptions/${SUBSCRIPTION}`,
      query: { "api-version": "2022-12-01" },
      status: 200,
    });

    fake.config.azure.subscriptionAccess[SUBSCRIPTION] = 403;
    const refused = await run(appFlow(), appContext("verify-azure", {}, draft));
    expect(refused.step).toMatchObject({ kind: "failed", errorCode: "AuthorizationFailed" });
  });

  it("fails with the admin consent link where the tenant requires admin consent", async () => {
    fake.config.azure.requireAdminConsent = true;
    const { step } = await run(appFlow(), appContext("connect", { tenantId: TENANT }));
    expect(step).toEqual({
      kind: "failed",
      reason: expect.stringContaining("AADSTS65001"),
      adminConsentUrl: `https://login.microsoftonline.com/${TENANT}/adminconsent?client_id=${APP}`,
    });
  });

  it("gives no consent link without the Rackwalk_Entra_App", async () => {
    fake.config.azure.requireAdminConsent = true;
    const { step } = await signIn();
    expect(step).toEqual({ kind: "failed", reason: expect.stringContaining("AADSTS65001") });
  });

  it("issues a metrics token through tokenFor and hands back the rotated refresh token", async () => {
    const appSignIn = appFlow();
    const { step } = await run(appSignIn, appContext("connect", { tenantId: TENANT }));
    if (step.kind !== "connected") throw new Error("expected connected");
    const before = (step.credentials as AzureCloudCredentials).reveal();

    const issued = await appSignIn.tokenFor?.(step.credentials, METRICS_SCOPE);
    if (issued?.outcome !== "ok") throw new Error(`expected ok, got ${JSON.stringify(issued)}`);
    const request = fake.requestsTo("azure-token").at(-1);
    expect(request?.path).toBe(`/azure/${TENANT}/oauth2/v2.0/token`);
    expect(request?.body).toMatchObject({
      grant_type: "refresh_token",
      client_secret: APP_SECRET,
      scope: expect.stringContaining(METRICS_SCOPE),
    });
    expect(request?.status).toBe(200);
    expect(issued.token).not.toBe(before.accessToken.token);
    if (issued.renewal === undefined) throw new Error("expected a rotated refresh token");
    const rotated = (issued.renewal.credentials as AzureCloudCredentials).reveal();
    expect(rotated.renewal?.refreshToken).not.toBe(before.renewal?.refreshToken);
    expect(rotated.accessToken).toEqual(before.accessToken);
    expect(issued.renewal?.expiresAt).toBe(before.accessToken.expiresAt);
  });

  it("answers Entra ID's refusal of a metrics token through tokenFor", async () => {
    const appSignIn = appFlow();
    const { step } = await run(appSignIn, appContext("connect", { tenantId: TENANT }));
    if (step.kind !== "connected") throw new Error("expected connected");
    fake.config.azure.issueMetricsToken = false;
    expect(await appSignIn.tokenFor?.(step.credentials, METRICS_SCOPE)).toEqual({
      outcome: "failed",
      reason: expect.stringContaining("AADSTS500011"),
      error: "invalid_resource",
    });
  });
});
