// Property test of the Azure Cloud_Sign_In through the Rackwalk_Entra_App (keyless-connections
// tasks.md, task 11.3; design choice 13).
//
// Feature: keyless-connections, Property 14: Azure sign-in through the Rackwalk_Entra_App
// **Validates: Requirements 2.7, 2.20, 2.21, 3.1**
//
// With the Rackwalk_Entra_App, the flow runs against the fake authorization server; without it,
// the flow is compared with the preservation golden data of task 2.
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AZURE_SIGN_IN_GOLDEN,
  azureSignInCaseArb,
  observeAzureSignIn,
} from "../../../test/support/azure-sign-in-observer.js";
import {
  CLIENT_ASSERTION_TYPE,
  FakeAuthorizationServer,
} from "../../../test/support/fake-authorization-server.js";
import { checkGolden } from "../../../test/support/preservation.js";
import { selfSignedCertificate } from "../../../test/support/self-signed-certificate.js";
import type { CloudSignInContext, CloudSignInStep } from "../../auth/cloud-identity/flow.js";
import type { ResolvedEntraApp } from "../../config/load-config.js";
import { SecretValue } from "../../config/secrets.js";
import { createAzureCloudSignInFlow } from "./sign-in-flow.js";

const APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
const APP_SECRET = "entra-app-secret";
const CALLBACK = "https://rackwalk.example.com/auth/cloud/callback";
const CONSENT_HOST = "https://login.microsoftonline.com";
const NOW = 1_800_000_000_000;

const CONNECTION: CloudConnection = {
  id: "azure-entra" as ConnectionId,
  name: "Azure through the Rackwalk_Entra_App",
  adapterType: "azure",
  credentials: {},
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

type Purpose = "connect" | "verify-azure" | "setup-azure";

/** How the fake answers the sign-in. */
type Answer = "grant" | "consent_required" | "access_denied-consent" | "denied" | "refused-code";

interface EntraCase {
  readonly tenantId: string;
  readonly subscriptionId: string;
  readonly purpose: Purpose;
  readonly credential: "client-secret" | "certificate";
  readonly answer: Answer;
}

const entraCaseArb: fc.Arbitrary<EntraCase> = fc.record({
  tenantId: fc.oneof(
    { arbitrary: fc.uuid({ version: 4 }), weight: 3 },
    { arbitrary: fc.constantFrom("contoso.onmicrosoft.com", "fabrikam.example"), weight: 1 },
  ),
  subscriptionId: fc.uuid({ version: 4 }),
  purpose: fc.constantFrom<Purpose>("connect", "verify-azure", "setup-azure"),
  credential: fc.constantFrom("client-secret" as const, "certificate" as const),
  answer: fc.constantFrom<Answer>(
    "grant",
    "grant",
    "grant",
    "consent_required",
    "access_denied-consent",
    "denied",
    "refused-code",
  ),
});

/** A context without `cloudSignIn.options.clientId`. */
function contextOf(input: EntraCase): CloudSignInContext {
  const { purpose, tenantId, subscriptionId } = input;
  return {
    purpose,
    ...(purpose === "connect"
      ? {}
      : {
          draft: {
            draftId: "draft-1",
            connectionId: CONNECTION.id,
            connectionKind: purpose === "setup-azure" ? "quick-connect" : "always-on",
            ...(purpose === "verify-azure" ? { tenantId, subscriptionId } : {}),
          },
        }),
    connection: CONNECTION,
    settings: { options: purpose === "connect" ? { tenantId } : {}, credentials: {} },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups: [],
    pendingId: "pending-1",
    callbackUrl: CALLBACK,
  };
}

let fake: FakeAuthorizationServer;
let apps: Record<EntraCase["credential"], ResolvedEntraApp>;

beforeAll(async () => {
  fake = await FakeAuthorizationServer.start({ now: () => NOW });
  const certificate = selfSignedCertificate(NOW, "rsa");
  apps = {
    "client-secret": {
      clientId: APP,
      credential: { kind: "client-secret", secret: new SecretValue(APP_SECRET) },
    },
    certificate: {
      clientId: APP,
      credential: {
        kind: "certificate",
        pem: new SecretValue(`${certificate.certificatePem}\n${certificate.privateKeyPem}`),
      },
    },
  };
});

afterAll(async () => {
  await fake.close();
});

/** Every request to the fake's token endpoint names the app and authenticates as it. */
function expectAppTokenRequest(
  body: Readonly<Record<string, unknown>> | undefined,
  credential: EntraCase["credential"],
): void {
  expect(body).toMatchObject({ client_id: APP });
  if (credential === "client-secret") {
    expect(body).toMatchObject({ client_secret: APP_SECRET });
    expect(body).not.toHaveProperty("client_assertion");
  } else {
    expect(body).toMatchObject({ client_assertion_type: CLIENT_ASSERTION_TYPE });
    expect(body).not.toHaveProperty("client_secret");
  }
}

describe("Property 14: Azure sign-in through the Rackwalk_Entra_App", () => {
  it("names the app's client and the Cloud_Connection's tenant, and links admin consent exactly where the tenant requires it", async () => {
    await fc.assert(
      fc.asyncProperty(entraCaseArb, async (input) => {
        fake.requests.length = 0;
        fake.config.denySignIn = input.answer === "denied";
        fake.config.azure.tenantId = input.tenantId;
        fake.config.azure.requireAdminConsent =
          input.answer === "consent_required" || input.answer === "access_denied-consent";
        fake.config.azure.adminConsentError =
          input.answer === "access_denied-consent" ? "access_denied" : "consent_required";
        fake.config.azure.subscriptions = [
          { subscriptionId: input.subscriptionId, displayName: "Production" },
        ];

        const flow = createAzureCloudSignInFlow({
          authorityHost: fake.azureAuthorityHost,
          armEndpoint: fake.armEndpoint,
          entraApp: apps[input.credential],
          now: () => NOW,
        });
        const ctx = contextOf(input);
        const authorityTenant = input.purpose === "setup-azure" ? "organizations" : input.tenantId;

        const begun = await flow.begin(ctx);
        if (begun.kind !== "redirect") {
          throw new Error(`expected redirect, got ${JSON.stringify(begun)}`);
        }
        const authorize = new URL(begun.url);
        expect(authorize.pathname).toBe(`/azure/${authorityTenant}/oauth2/v2.0/authorize`);
        expect(authorize.searchParams.get("client_id")).toBe(APP);
        expect(authorize.searchParams.get("redirect_uri")).toBe(CALLBACK);

        const back = await fake.signIn(begun.url);
        if (input.answer === "refused-code") fake.refuseCode(back.searchParams.get("code") ?? "");
        const step: CloudSignInStep = await flow.callback(ctx, begun.flowState, back.searchParams);

        for (const request of fake.requestsTo("azure-token")) {
          expect(request.path).toBe(`/azure/${authorityTenant}/oauth2/v2.0/token`);
          expectAppTokenRequest(request.body, input.credential);
        }

        if (fake.config.azure.requireAdminConsent) {
          expect(step).toEqual({
            kind: "failed",
            reason: expect.stringContaining("AADSTS65001"),
            adminConsentUrl: `${CONSENT_HOST}/${authorityTenant}/adminconsent?client_id=${APP}`,
          });
          return;
        }
        expect(step).not.toHaveProperty("adminConsentUrl");
        if (input.answer !== "grant") {
          expect(step.kind).toBe("failed");
          return;
        }

        let connected: CloudSignInStep | undefined = step;
        if (input.purpose === "setup-azure") {
          if (step.kind !== "choose") throw new Error(`expected choose, got ${step.kind}`);
          connected = await flow.choose?.(ctx, step.flowState, input.subscriptionId);
          expect(connected).toMatchObject({
            kind: "connected",
            selection: { tenantId: input.tenantId, subscriptionId: input.subscriptionId },
          });
        }
        if (connected?.kind !== "connected") {
          throw new Error(`expected connected, got ${JSON.stringify(connected)}`);
        }

        // The renewal redeems at the Cloud_Connection's tenant, as the app.
        const renewed = await flow.renew?.(connected.credentials);
        expect(renewed?.outcome).toBe("ok");
        const renewal = fake.requestsTo("azure-token").at(-1);
        expect(renewal?.path).toBe(`/azure/${input.tenantId}/oauth2/v2.0/token`);
        expect(renewal?.body).toMatchObject({ grant_type: "refresh_token" });
        expectAppTokenRequest(renewal?.body, input.credential);
      }),
      { numRuns: 100 },
    );
  });

  it("sends the requests of the preservation golden data where no Rackwalk_Entra_App is named", async () => {
    await checkGolden({
      ...AZURE_SIGN_IN_GOLDEN,
      arbitrary: azureSignInCaseArb,
      observe: (input) => observeAzureSignIn(input, { entraApp: undefined }),
    });
  });
});
