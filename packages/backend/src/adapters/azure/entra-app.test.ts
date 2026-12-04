// The Rackwalk_Entra_App credentials against the fake authorization server (keyless-connections
// tasks.md, task 11.1; design choice 12; decisions.md, regression test 2; Req 2.18, 2.21, 3.9).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ENTRA_TEST_AUTHORITY_HOST,
  entraTestCredentialOptions,
} from "../../../test/support/entra-http-client.js";
import {
  ARM_SCOPE,
  CLIENT_ASSERTION_TYPE,
  FakeAuthorizationServer,
} from "../../../test/support/fake-authorization-server.js";
import { selfSignedCertificate } from "../../../test/support/self-signed-certificate.js";
import type { ResolvedEntraApp } from "../../config/load-config.js";
import { SecretValue } from "../../config/secrets.js";
import { type AzureApis, AzureClient } from "./client.js";
import { EntraAppCredentials, entraAdminConsentUrl } from "./entra-app.js";

const APP = "6f1c2d3e-0000-4000-8000-00000000e1a0";
const CONSENTED = "6f1c2d3e-0000-4000-8000-0000000000c1";
const NOT_CONSENTED = "6f1c2d3e-0000-4000-8000-0000000000c2";
const SECRET = "entra-app-client-secret-value";
const SUBSCRIPTION = "6f1c2d3e-0000-4000-8000-0000000000a1";

let fake: FakeAuthorizationServer;

beforeAll(async () => {
  fake = await FakeAuthorizationServer.start({
    azureAuthorityHost: ENTRA_TEST_AUTHORITY_HOST,
    azure: { tenantId: CONSENTED, consentedTenants: [CONSENTED], otherTenants: [NOT_CONSENTED] },
  });
});

afterAll(async () => {
  await fake.close();
});

function secretApp(): ResolvedEntraApp {
  return {
    clientId: APP,
    credential: { kind: "client-secret", secret: new SecretValue(SECRET) },
  };
}

function credentialsOf(app: ResolvedEntraApp): EntraAppCredentials {
  return new EntraAppCredentials(app, entraTestCredentialOptions(fake));
}

/** The client_credentials requests that the fake answered for `tenant`. */
function tokenRequestsAt(tenant: string) {
  return fake
    .requestsTo("azure-token")
    .filter(
      (request) =>
        request.path === `/azure/${tenant}/oauth2/v2.0/token` &&
        request.body?.grant_type === "client_credentials",
    );
}

describe("EntraAppCredentials", () => {
  it("gets client credentials for the named tenant with the client secret", async () => {
    fake.config.azure.apps[APP] = { clientSecret: SECRET };
    const credential = credentialsOf(secretApp()).forTenant(CONSENTED, ENTRA_TEST_AUTHORITY_HOST);

    const token = await credential.getToken(ARM_SCOPE);

    expect(token?.token).toEqual(expect.any(String));
    const request = tokenRequestsAt(CONSENTED).at(-1);
    expect(request?.status).toBe(200);
    expect(request?.body).toMatchObject({
      client_id: APP,
      client_secret: SECRET,
      scope: ARM_SCOPE,
    });
  });

  it("gets client credentials for the named tenant with a certificate assertion", async () => {
    const certificate = selfSignedCertificate(Date.now(), "rsa");
    fake.config.azure.apps[APP] = { certificatePem: certificate.certificatePem };
    const app: ResolvedEntraApp = {
      clientId: APP,
      credential: {
        kind: "certificate",
        pem: new SecretValue(`${certificate.certificatePem}\n${certificate.privateKeyPem}`),
      },
    };

    const token = await credentialsOf(app)
      .forTenant(CONSENTED, ENTRA_TEST_AUTHORITY_HOST)
      .getToken(ARM_SCOPE);

    expect(token?.token).toEqual(expect.any(String));
    const request = tokenRequestsAt(CONSENTED).at(-1);
    expect(request?.status).toBe(200);
    expect(request?.body).toMatchObject({
      client_id: APP,
      client_assertion_type: CLIENT_ASSERTION_TYPE,
    });
    expect(request?.body).not.toHaveProperty("client_secret");
  });

  it("keeps one credential per tenant, comparing tenant IDs without case", () => {
    const credentials = credentialsOf(secretApp());
    const first = credentials.forTenant(CONSENTED, ENTRA_TEST_AUTHORITY_HOST);
    expect(credentials.forTenant(CONSENTED.toUpperCase(), `${ENTRA_TEST_AUTHORITY_HOST}/`)).toBe(
      first,
    );
    expect(credentials.forTenant(NOT_CONSENTED, ENTRA_TEST_AUTHORITY_HOST)).not.toBe(first);
  });

  it("is refused in a tenant that gave no admin consent", async () => {
    fake.config.azure.apps[APP] = { clientSecret: SECRET };
    const credential = credentialsOf(secretApp()).forTenant(
      NOT_CONSENTED,
      ENTRA_TEST_AUTHORITY_HOST,
    );

    // `@azure/identity` answers Entra ID's `unauthorized_client` with AuthenticationRequiredError.
    await expect(credential.getToken(ARM_SCOPE)).rejects.toMatchObject({
      name: "AuthenticationRequiredError",
    });
    expect(tokenRequestsAt(NOT_CONSENTED).at(-1)?.status).toBe(400);
  });

  it("gives the admin consent link of a tenant", () => {
    expect(entraAdminConsentUrl("https://login.microsoftonline.com/", NOT_CONSENTED, APP)).toBe(
      `https://login.microsoftonline.com/${NOT_CONSENTED}/adminconsent?client_id=${APP}`,
    );
  });
});

describe("AzureClient through the Rackwalk_Entra_App", () => {
  /** A client in the entra-app mode whose token requests reach the fake. */
  function entraClient(tenant: string) {
    const credentials = credentialsOf(secretApp());
    const credential = credentials.forTenant(tenant, ENTRA_TEST_AUTHORITY_HOST);
    const createApis = (): AzureApis => ({ credential }) as unknown as AzureApis;
    return new AzureClient({
      auth: { kind: "entra-app", app: credentials, tenantId: tenant, subscriptionId: SUBSCRIPTION },
      createApis,
    });
  }

  it("authenticates in a tenant that gave admin consent", async () => {
    fake.config.azure.apps[APP] = { clientSecret: SECRET };
    expect(await entraClient(CONSENTED).authenticate()).toEqual({ outcome: "ok" });
  });

  it("reads the tenant and subscription from the saved read credentials where no option names them", async () => {
    fake.config.azure.apps[APP] = { clientSecret: SECRET };
    const credentials = credentialsOf(secretApp());
    const seen: string[] = [];
    const createApis = (input: { subscriptionId: string }): AzureApis => {
      seen.push(input.subscriptionId);
      return {
        credential: credentials.forTenant(CONSENTED, ENTRA_TEST_AUTHORITY_HOST),
      } as unknown as AzureApis;
    };
    const values = {
      tenantId: new SecretValue(CONSENTED),
      subscriptionId: new SecretValue(SUBSCRIPTION),
    };
    const client = new AzureClient({
      auth: {
        kind: "entra-app",
        app: credentials,
        tenantId: undefined,
        subscriptionId: undefined,
        credentials: { current: () => values },
      },
      createApis,
    });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
    expect(seen).toEqual([SUBSCRIPTION]);

    const missing = new AzureClient({
      auth: {
        kind: "entra-app",
        app: credentials,
        tenantId: undefined,
        subscriptionId: undefined,
        credentials: { current: () => ({ tenantId: values.tenantId }) },
      },
      createApis,
    });
    expect((await missing.authenticate()).outcome).toBe("authentication-error");
  });

  it("fails authentication before consent, naming the admin consent link", async () => {
    fake.config.azure.apps[APP] = { clientSecret: SECRET };
    const result = await entraClient(NOT_CONSENTED).authenticate();

    // An authentication error marks the Cloud_Connection Unavailable (Req 3.9).
    expect(result.outcome).toBe("authentication-error");
    const problem = result.outcome === "ok" ? "" : result.problem;
    expect(problem).toContain(
      `https://login.microsoftonline.com/${NOT_CONSENTED}/adminconsent?client_id=${APP}`,
    );
    expect(problem).not.toContain(SECRET);
  });
});
