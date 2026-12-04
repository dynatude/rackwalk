// Unit tests of the fake authorization server of the AWS and Azure Cloud_Sign_In tests
// (test/support/fake-authorization-server.ts; administration tasks.md, task 8.1).
import { constants, createHash, randomBytes, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ARM_SCOPE,
  CLIENT_ASSERTION_TYPE,
  DEVICE_CODE_GRANT,
  FakeAuthorizationServer,
  METRICS_SCOPE,
} from "./support/fake-authorization-server.js";
import { selfSignedCertificate } from "./support/self-signed-certificate.js";

// IAM Identity Center accepts a public authorization-code client with a loopback redirect only.
const CALLBACK = "http://127.0.0.1:8081/auth/cloud/callback";

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function postForm(url: string, body: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
}

let server: FakeAuthorizationServer;
let now = 1_800_000_000_000;

beforeEach(async () => {
  now = 1_800_000_000_000;
  server = await FakeAuthorizationServer.start({ now: () => now });
});

afterEach(async () => {
  await server.close();
});

describe("IAM Identity Center", () => {
  async function register() {
    const response = await postJson(`${server.awsOidcEndpoint}/client/register`, {
      clientName: "rackwalk",
      clientType: "public",
      grantTypes: ["authorization_code", "refresh_token"],
      redirectUris: [CALLBACK],
      scopes: ["sso:account:access"],
    });
    expect(response.status).toBe(200);
    return (await response.json()) as {
      clientId: string;
      clientSecret: string;
      authorizationEndpoint: string;
    };
  }

  async function authorize(clientId: string, authorizationEndpoint: string, challenge: string) {
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      state: "pending-1",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scopes: "sso:account:access",
    }).toString();
    return server.signIn(url.href);
  }

  it("refuses a public authorization_code client whose redirect is not on the loopback interface", async () => {
    const registerWith = (redirectUris: string[]) =>
      postJson(`${server.awsOidcEndpoint}/client/register`, {
        clientName: "rackwalk",
        clientType: "public",
        grantTypes: ["authorization_code", "refresh_token"],
        redirectUris,
        scopes: ["sso:account:access"],
      });
    for (const uri of [
      "https://rackwalk.example.com/auth/cloud/callback",
      "http://10.0.0.5:8081/auth/cloud/callback",
      "http://[2001:db8::1]/auth/cloud/callback",
    ]) {
      const refused = await registerWith([uri]);
      expect(refused.status).toBe(400);
      expect(refused.headers.get("x-amzn-errortype")).toBe("InvalidRedirectUriException");
      expect(await refused.json()).toMatchObject({
        error_description: "Requested client type must use loopback interface for redirect",
      });
    }
    for (const uri of [
      "http://127.0.0.1:8081/auth/cloud/callback",
      "http://127.9.8.7/cb",
      "http://[::1]:8081/cb",
      "http://localhost:8081/cb",
    ]) {
      expect((await registerWith([uri])).status).toBe(200);
    }
  });

  it("runs register, authorize, token, role list, and role credentials", async () => {
    server.config.aws.rolesByAccount = { "111122223333": ["ReadOnly", "Operator", "Admin"] };
    server.config.aws.rolesPageSize = 2;
    const client = await register();
    const { verifier, challenge } = pkce();
    const callback = await authorize(client.clientId, client.authorizationEndpoint, challenge);
    expect(callback.searchParams.get("state")).toBe("pending-1");
    const code = callback.searchParams.get("code") ?? "";

    const tokenResponse = await postJson(`${server.awsOidcEndpoint}/token`, {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      grantType: "authorization_code",
      code,
      redirectUri: CALLBACK,
      codeVerifier: verifier,
    });
    expect(tokenResponse.status).toBe(200);
    const tokens = (await tokenResponse.json()) as { accessToken: string; refreshToken?: string };
    expect(tokens.refreshToken).toBeDefined();

    const bearer = { "x-amz-sso_bearer_token": tokens.accessToken };
    const first = await fetch(
      `${server.awsPortalEndpoint}/assignment/roles?account_id=111122223333`,
      {
        headers: bearer,
      },
    );
    const firstPage = (await first.json()) as {
      roleList: { roleName: string }[];
      nextToken?: string;
    };
    expect(firstPage.roleList.map((role) => role.roleName)).toEqual(["ReadOnly", "Operator"]);
    const second = await fetch(
      `${server.awsPortalEndpoint}/assignment/roles?account_id=111122223333&next_token=${firstPage.nextToken}`,
      { headers: bearer },
    );
    const secondPage = (await second.json()) as {
      roleList: { roleName: string }[];
      nextToken?: string;
    };
    expect(secondPage.roleList.map((role) => role.roleName)).toEqual(["Admin"]);
    expect(secondPage.nextToken).toBeUndefined();

    const credentials = await fetch(
      `${server.awsPortalEndpoint}/federation/credentials?account_id=111122223333&role_name=Operator`,
      { headers: bearer },
    );
    expect(credentials.status).toBe(200);
    const roleCredentials = (
      (await credentials.json()) as { roleCredentials: { expiration: number } }
    ).roleCredentials;
    expect(roleCredentials.expiration).toBe(now + 3600 * 1000);

    expect(server.requestsTo("aws-list-account-roles")).toHaveLength(2);
    expect(server.requestsTo("aws-create-token")[0]?.body?.grantType).toBe("authorization_code");
  });

  it("refuses a wrong verifier, a reused code, a refused code, and an expired access token", async () => {
    server.config.aws.rolesByAccount = { "111122223333": ["ReadOnly"] };
    const client = await register();
    const { verifier, challenge } = pkce();
    const exchange = (code: string, codeVerifier: string) =>
      postJson(`${server.awsOidcEndpoint}/token`, {
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        grantType: "authorization_code",
        code,
        redirectUri: CALLBACK,
        codeVerifier,
      });

    const wrong = await authorize(client.clientId, client.authorizationEndpoint, challenge);
    const wrongAnswer = await exchange(wrong.searchParams.get("code") ?? "", pkce().verifier);
    expect(wrongAnswer.status).toBe(400);
    expect(wrongAnswer.headers.get("x-amzn-errortype")).toBe("InvalidGrantException");

    const refused = await authorize(client.clientId, client.authorizationEndpoint, challenge);
    server.refuseCode(refused.searchParams.get("code") ?? "");
    expect((await exchange(refused.searchParams.get("code") ?? "", verifier)).status).toBe(400);

    const good = await authorize(client.clientId, client.authorizationEndpoint, challenge);
    const goodCode = good.searchParams.get("code") ?? "";
    const tokens = (await (await exchange(goodCode, verifier)).json()) as { accessToken: string };
    expect((await exchange(goodCode, verifier)).status).toBe(400);

    now += 3600 * 1000;
    const expired = await fetch(
      `${server.awsPortalEndpoint}/assignment/roles?account_id=111122223333`,
      {
        headers: { "x-amz-sso_bearer_token": tokens.accessToken },
      },
    );
    expect(expired.status).toBe(401);
    expect(expired.headers.get("x-amzn-errortype")).toBe("UnauthorizedException");
  });
});

describe("IAM Identity Center device authorization grant", () => {
  const START_URL = "https://d-1234567890.awsapps.com/start";

  async function registerDevice(grantTypes = [DEVICE_CODE_GRANT, "refresh_token"]) {
    const response = await postJson(`${server.awsOidcEndpoint}/client/register`, {
      clientName: "Rackwalk",
      clientType: "public",
      grantTypes,
      scopes: ["sso:account:access"],
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { clientId: string; clientSecret: string };
  }

  async function startDevice(client: { clientId: string; clientSecret: string }) {
    const response = await postJson(`${server.awsOidcEndpoint}/device_authorization`, {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      startUrl: START_URL,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as {
      deviceCode: string;
      userCode: string;
      verificationUri: string;
      verificationUriComplete: string;
      expiresIn: number;
      interval: number;
    };
  }

  function poll(client: { clientId: string; clientSecret: string }, deviceCode: string) {
    return postJson(`${server.awsOidcEndpoint}/token`, {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      grantType: DEVICE_CODE_GRANT,
      deviceCode,
    });
  }

  it("registers a device-grant client without redirect URIs and starts a device authorization", async () => {
    server.config.aws.deviceExpiresInSeconds = 300;
    server.config.aws.deviceIntervalSeconds = 2;
    const client = await registerDevice();
    const device = await startDevice(client);
    expect(device.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
    expect(device.verificationUri).toBe(`${server.awsOidcEndpoint}/device`);
    expect(new URL(device.verificationUriComplete).searchParams.get("user_code")).toBe(
      device.userCode,
    );
    expect(device).toMatchObject({ expiresIn: 300, interval: 2 });
    expect(server.requestsTo("aws-start-device-authorization")[0]?.body?.startUrl).toBe(START_URL);
  });

  it("refuses a device authorization for a wrong secret, an authorization-code client, and no startUrl", async () => {
    const client = await registerDevice();
    const wrongSecret = await postJson(`${server.awsOidcEndpoint}/device_authorization`, {
      clientId: client.clientId,
      clientSecret: "wrong",
      startUrl: START_URL,
    });
    expect(wrongSecret.headers.get("x-amzn-errortype")).toBe("InvalidClientException");
    const noStart = await postJson(`${server.awsOidcEndpoint}/device_authorization`, {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
    });
    expect(noStart.headers.get("x-amzn-errortype")).toBe("InvalidRequestException");
    const codeClient = (await (
      await postJson(`${server.awsOidcEndpoint}/client/register`, {
        clientName: "rackwalk",
        clientType: "public",
        grantTypes: ["authorization_code"],
        redirectUris: [CALLBACK],
      })
    ).json()) as { clientId: string; clientSecret: string };
    const unauthorized = await postJson(`${server.awsOidcEndpoint}/device_authorization`, {
      ...codeClient,
      startUrl: START_URL,
    });
    expect(unauthorized.headers.get("x-amzn-errortype")).toBe("UnauthorizedClientException");
  });

  it("answers pending, slow down, then the tokens once after approval", async () => {
    server.config.aws.slowDowns = 2;
    const client = await registerDevice();
    const device = await startDevice(client);
    const errorType = async (response: Response) => response.headers.get("x-amzn-errortype");
    expect(await errorType(await poll(client, device.deviceCode))).toBe("SlowDownException");
    expect(await errorType(await poll(client, device.deviceCode))).toBe("SlowDownException");
    expect(server.config.aws.slowDowns).toBe(0);
    const pending = await poll(client, device.deviceCode);
    expect(pending.status).toBe(400);
    expect(await errorType(pending)).toBe("AuthorizationPendingException");
    server.approveDevice(device.userCode);
    const granted = await poll(client, device.deviceCode);
    expect(granted.status).toBe(200);
    const tokens = (await granted.json()) as { accessToken: string; refreshToken?: string };
    expect(tokens.refreshToken).toBeDefined();
    expect(await errorType(await poll(client, device.deviceCode))).toBe("InvalidGrantException");
  });

  it("issues no refresh token where the client or the configuration has none", async () => {
    const withoutGrant = await registerDevice([DEVICE_CODE_GRANT]);
    const first = await startDevice(withoutGrant);
    server.approveDevice(first.userCode);
    const firstTokens = (await (await poll(withoutGrant, first.deviceCode)).json()) as object;
    expect(firstTokens).not.toHaveProperty("refreshToken");

    server.config.aws.issueRefreshToken = false;
    const client = await registerDevice();
    const second = await startDevice(client);
    server.approveDevice(second.userCode);
    const secondTokens = (await (await poll(client, second.deviceCode)).json()) as object;
    expect(secondTokens).toHaveProperty("accessToken");
    expect(secondTokens).not.toHaveProperty("refreshToken");
  });

  it("answers access denied for a denied code and expired token past expiresIn", async () => {
    const client = await registerDevice();
    const denied = await startDevice(client);
    server.denyDevice(denied.userCode);
    const deniedAnswer = await poll(client, denied.deviceCode);
    expect(deniedAnswer.headers.get("x-amzn-errortype")).toBe("AccessDeniedException");

    const expiring = await startDevice(client);
    now += expiring.expiresIn * 1000;
    server.approveDevice(expiring.userCode);
    const expired = await poll(client, expiring.deviceCode);
    expect(expired.headers.get("x-amzn-errortype")).toBe("ExpiredTokenException");
    expect(() => server.approveDevice("NONE-NONE")).toThrow();
  });

  it("pages ListAccounts with the account names and refuses a missing access token", async () => {
    server.config.aws.rolesByAccount = {
      "111122223333": ["ReadOnly"],
      "444455556666": ["Admin"],
      "777788889999": ["Operator"],
    };
    server.config.aws.accountNames = { "111122223333": "Production" };
    server.config.aws.accountsPageSize = 2;
    const client = await registerDevice();
    const device = await startDevice(client);
    server.approveDevice(device.userCode);
    const { accessToken } = (await (await poll(client, device.deviceCode)).json()) as {
      accessToken: string;
    };
    const bearer = { "x-amz-sso_bearer_token": accessToken };
    type Page = { accountList: { accountId: string; accountName: string }[]; nextToken?: string };
    const first = (await (
      await fetch(`${server.awsPortalEndpoint}/assignment/accounts?max_result=10`, {
        headers: bearer,
      })
    ).json()) as Page;
    expect(first.accountList).toEqual([
      expect.objectContaining({ accountId: "111122223333", accountName: "Production" }),
      expect.objectContaining({ accountId: "444455556666", accountName: "Account 444455556666" }),
    ]);
    const second = (await (
      await fetch(`${server.awsPortalEndpoint}/assignment/accounts?next_token=${first.nextToken}`, {
        headers: bearer,
      })
    ).json()) as Page;
    expect(second.accountList.map((account) => account.accountId)).toEqual(["777788889999"]);
    expect(second.nextToken).toBeUndefined();

    const unauthorized = await fetch(`${server.awsPortalEndpoint}/assignment/accounts`);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("x-amzn-errortype")).toBe("UnauthorizedException");
    expect(server.requestsTo("aws-list-accounts")).toHaveLength(3);
  });
});

describe("Microsoft Entra ID", () => {
  const tenant = () => server.config.azure.tenantId;

  function authorizeUrl(challenge: string, scope: string, method = "S256"): string {
    const url = new URL(`${server.azureAuthorityHost}/${tenant()}/oauth2/v2.0/authorize`);
    url.search = new URLSearchParams({
      client_id: "rackwalk-azure",
      response_type: "code",
      redirect_uri: CALLBACK,
      scope,
      state: "pending-2",
      code_challenge: challenge,
      code_challenge_method: method,
    }).toString();
    return url.href;
  }

  it("exchanges a code for ARM tokens and refreshes them", async () => {
    const { verifier, challenge } = pkce();
    const scope = `${ARM_SCOPE} offline_access`;
    const callback = await server.signIn(authorizeUrl(challenge, scope));
    expect(callback.searchParams.get("state")).toBe("pending-2");
    const tokenUrl = `${server.azureAuthorityHost}/${tenant()}/oauth2/v2.0/token`;
    const response = await postForm(tokenUrl, {
      grant_type: "authorization_code",
      client_id: "rackwalk-azure",
      code: callback.searchParams.get("code") ?? "",
      redirect_uri: CALLBACK,
      code_verifier: verifier,
      scope,
    });
    expect(response.status).toBe(200);
    const tokens = (await response.json()) as { access_token: string; refresh_token: string };
    const claims = JSON.parse(
      Buffer.from(tokens.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { aud: string; name: string };
    expect(claims).toMatchObject({ aud: "https://management.azure.com", name: "Azure User" });

    server.refuseRefreshToken("not-this-one");
    const refreshed = await postForm(tokenUrl, {
      grant_type: "refresh_token",
      client_id: "rackwalk-azure",
      refresh_token: tokens.refresh_token,
      scope,
    });
    expect(refreshed.status).toBe(200);
    server.refuseRefreshToken(tokens.refresh_token);
    const refused = await postForm(tokenUrl, {
      grant_type: "refresh_token",
      client_id: "rackwalk-azure",
      refresh_token: tokens.refresh_token,
      scope,
    });
    expect(refused.status).toBe(400);
    expect(server.requestsTo("azure-token").map((request) => request.status)).toEqual([
      200, 200, 400,
    ]);
  });

  it("refuses a scope without ARM, plain PKCE, and a denied sign-in", async () => {
    const { challenge } = pkce();
    const noArm = await server.signIn(authorizeUrl(challenge, "openid offline_access"));
    expect(noArm.searchParams.get("error")).toBe("invalid_scope");
    const plain = await server.signIn(authorizeUrl(challenge, ARM_SCOPE, "plain"));
    expect(plain.searchParams.get("error")).toBe("invalid_request");
    server.config.denySignIn = true;
    const denied = await server.signIn(authorizeUrl(challenge, ARM_SCOPE));
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("state")).toBe("pending-2");
  });
});

// keyless-connections tasks.md, task 4.2: Entra ID for the Rackwalk_Entra_App and an ARM stand-in.

const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const APP = "rackwalk-entra-app";

function claimsOf(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

function authorizeAt(tenant: string, challenge: string, scope: string): string {
  const url = new URL(`${server.azureAuthorityHost}/${tenant}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({
    client_id: APP,
    response_type: "code",
    redirect_uri: CALLBACK,
    scope,
    state: "pending-3",
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

/** A delegated sign-in at `tenant`: the token answer of the authorization-code grant. */
async function delegatedTokens(
  tenant: string,
): Promise<{ access_token: string; refresh_token: string }> {
  const { verifier, challenge } = pkce();
  const scope = `${ARM_SCOPE} offline_access`;
  const callback = await server.signIn(authorizeAt(tenant, challenge, scope));
  const response = await postForm(`${server.azureAuthorityHost}/${tenant}/oauth2/v2.0/token`, {
    grant_type: "authorization_code",
    client_id: APP,
    code: callback.searchParams.get("code") ?? "",
    redirect_uri: CALLBACK,
    code_verifier: verifier,
    scope,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { access_token: string; refresh_token: string };
}

async function armGet(path: string, accessToken?: string, apiVersion = "2022-12-01") {
  const url = new URL(`${server.armEndpoint}${path}`);
  if (apiVersion !== "") url.searchParams.set("api-version", apiVersion);
  const response = await fetch(
    url,
    accessToken === undefined ? {} : { headers: { authorization: `Bearer ${accessToken}` } },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A client assertion of `APP` for the token endpoint of `tenant`, signed with `privateKeyPem`. */
function clientAssertion(tenant: string, privateKeyPem: string, alg: "RS256" | "PS256"): string {
  const nowSeconds = Math.floor(now / 1000);
  const signingInput = `${base64urlJson({ alg, typ: "JWT" })}.${base64urlJson({
    iss: APP,
    sub: APP,
    aud: `${server.azureAuthorityHost}/${tenant}/oauth2/v2.0/token`,
    jti: randomBytes(8).toString("hex"),
    nbf: nowSeconds,
    exp: nowSeconds + 600,
  })}`;
  const signature = sign(
    "sha256",
    Buffer.from(signingInput),
    alg === "RS256"
      ? privateKeyPem
      : {
          key: privateKeyPem,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
        },
  );
  return `${signingInput}.${signature.toString("base64url")}`;
}

async function clientCredentials(tenant: string, credential: Record<string, string>) {
  const response = await postForm(`${server.azureAuthorityHost}/${tenant}/oauth2/v2.0/token`, {
    grant_type: "client_credentials",
    client_id: APP,
    scope: ARM_SCOPE,
    ...credential,
  });
  return { status: response.status, body: (await response.json()) as Record<string, string> };
}

describe("Microsoft Entra ID for the Rackwalk_Entra_App", () => {
  it("signs in at the organizations authority with the User's own tenant", async () => {
    const discovery = await fetch(
      `${server.azureAuthorityHost}/organizations/v2.0/.well-known/openid-configuration`,
    );
    expect(discovery.status).toBe(200);
    const tokens = await delegatedTokens("organizations");
    expect(claimsOf(tokens.access_token)).toMatchObject({
      tid: server.config.azure.tenantId,
      aud: "https://management.azure.com",
    });
  });

  it("answers that the tenant requires admin consent", async () => {
    const { refresh_token } = await delegatedTokens(server.config.azure.tenantId);
    server.config.azure.requireAdminConsent = true;
    const { challenge } = pkce();
    const consent = await server.signIn(authorizeAt("organizations", challenge, ARM_SCOPE));
    expect(consent.searchParams.get("error")).toBe("consent_required");
    expect(consent.searchParams.get("error_description")).toMatch(/^AADSTS65001:/);
    expect(consent.searchParams.get("state")).toBe("pending-3");

    server.config.azure.adminConsentError = "access_denied";
    const denied = await server.signIn(authorizeAt("organizations", challenge, ARM_SCOPE));
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("error_description")).toMatch(/^AADSTS65001:/);

    const refreshed = await postForm(
      `${server.azureAuthorityHost}/${server.config.azure.tenantId}/oauth2/v2.0/token`,
      { grant_type: "refresh_token", client_id: APP, refresh_token, scope: ARM_SCOPE },
    );
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({
      error: "invalid_grant",
      error_description: expect.stringMatching(/^AADSTS65001:/),
    });
  });

  it("issues client credentials for a consented tenant with a client secret", async () => {
    server.config.azure.apps[APP] = { clientSecret: "app-secret" };
    server.config.azure.consentedTenants.push(OTHER_TENANT);
    const granted = await clientCredentials(OTHER_TENANT, { client_secret: "app-secret" });
    expect(granted.status).toBe(200);
    expect(granted.body.refresh_token).toBeUndefined();
    expect(claimsOf(granted.body.access_token ?? "")).toMatchObject({
      aud: "https://management.azure.com",
      tid: OTHER_TENANT,
      oid: `sp-${APP}`,
      idtyp: "app",
    });

    const wrong = await clientCredentials(OTHER_TENANT, { client_secret: "not-it" });
    expect(wrong).toMatchObject({ status: 401, body: { error: "invalid_client" } });
    expect(wrong.body.error_description).toMatch(/^AADSTS7000215:/);
  });

  it("refuses client credentials outside the consented tenants and at organizations", async () => {
    server.config.azure.apps[APP] = { clientSecret: "app-secret" };
    server.config.azure.otherTenants.push(OTHER_TENANT);
    const unconsented = await clientCredentials(OTHER_TENANT, { client_secret: "app-secret" });
    expect(unconsented).toMatchObject({ status: 400, body: { error: "unauthorized_client" } });
    expect(unconsented.body.error_description).toMatch(/^AADSTS700016:/);
    const organizations = await clientCredentials("organizations", {
      client_secret: "app-secret",
    });
    expect(organizations).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    const unknownTenant = await clientCredentials("33333333-3333-4333-8333-333333333333", {
      client_secret: "app-secret",
    });
    expect(unknownTenant.body.error_description).toMatch(/^AADSTS90002:/);
  });

  it("issues client credentials for a client assertion signed with the app's certificate", async () => {
    const certificate = selfSignedCertificate(now, "rsa");
    const other = selfSignedCertificate(now, "rsa");
    server.config.azure.apps[APP] = { certificatePem: certificate.certificatePem };
    const tenant = server.config.azure.tenantId;
    for (const alg of ["RS256", "PS256"] as const) {
      const granted = await clientCredentials(tenant, {
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        client_assertion: clientAssertion(tenant, certificate.privateKeyPem, alg),
      });
      expect(granted.status).toBe(200);
    }
    const wrongKey = await clientCredentials(tenant, {
      client_assertion_type: CLIENT_ASSERTION_TYPE,
      client_assertion: clientAssertion(tenant, other.privateKeyPem, "RS256"),
    });
    expect(wrongKey).toMatchObject({ status: 401, body: { error: "invalid_client" } });
    const noSecret = await clientCredentials(tenant, { client_secret: "anything" });
    expect(noSecret.status).toBe(401);
  });

  it("issues a metrics token from a refresh token only while issueMetricsToken is on", async () => {
    const { refresh_token } = await delegatedTokens(server.config.azure.tenantId);
    const tokenUrl = `${server.azureAuthorityHost}/${server.config.azure.tenantId}/oauth2/v2.0/token`;
    const metrics = await postForm(tokenUrl, {
      grant_type: "refresh_token",
      client_id: APP,
      refresh_token,
      scope: `${METRICS_SCOPE} offline_access`,
    });
    expect(metrics.status).toBe(200);
    const metricsToken = ((await metrics.json()) as { access_token: string }).access_token;
    expect(claimsOf(metricsToken).aud).toBe("https://metrics.monitor.azure.com");
    expect((await armGet("/subscriptions", metricsToken)).status).toBe(401);

    server.config.azure.issueMetricsToken = false;
    const refused = await postForm(tokenUrl, {
      grant_type: "refresh_token",
      client_id: APP,
      refresh_token,
      scope: METRICS_SCOPE,
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: "invalid_resource",
      error_description: expect.stringMatching(/^AADSTS500011:/),
    });
  });
});

describe("Azure Resource Manager stand-in", () => {
  beforeEach(() => {
    server.config.azure.subscriptions.push(
      { subscriptionId: "sub-a", displayName: "Alpha" },
      { subscriptionId: "sub-b", displayName: "Bravo" },
      { subscriptionId: "sub-c", displayName: "Charlie" },
      { subscriptionId: "sub-x", displayName: "Elsewhere", tenantId: OTHER_TENANT },
    );
  });

  it("lists the subscriptions of the token's tenant, paged through nextLink", async () => {
    const { access_token } = await delegatedTokens("organizations");
    server.config.azure.subscriptionsPageSize = 2;
    server.config.azure.subscriptionAccess["sub-b"] = 403;
    const first = await armGet("/subscriptions", access_token);
    expect(first.status).toBe(200);
    const firstPage = first.body.value as { subscriptionId: string; tenantId: string }[];
    expect(firstPage.map((item) => item.subscriptionId)).toEqual(["sub-a", "sub-c"]);
    expect(first.body.nextLink).toBeUndefined();

    server.config.azure.subscriptionAccess["sub-b"] = 200;
    const paged = await armGet("/subscriptions", access_token);
    const ids = (paged.body.value as { subscriptionId: string }[]).map((s) => s.subscriptionId);
    expect(ids).toEqual(["sub-a", "sub-b"]);
    const next = await fetch(String(paged.body.nextLink), {
      headers: { authorization: `Bearer ${access_token}` },
    });
    const rest = (await next.json()) as { value: { subscriptionId: string }[] };
    expect(rest.value.map((item) => item.subscriptionId)).toEqual(["sub-c"]);
  });

  it("answers a subscription with 200, 403, or 404 by configuration", async () => {
    const { access_token } = await delegatedTokens(server.config.azure.tenantId);
    expect(await armGet("/subscriptions/sub-a", access_token)).toMatchObject({
      status: 200,
      body: {
        id: "/subscriptions/sub-a",
        subscriptionId: "sub-a",
        tenantId: server.config.azure.tenantId,
        displayName: "Alpha",
      },
    });
    server.config.azure.subscriptionAccess["sub-a"] = 403;
    expect(await armGet("/subscriptions/sub-a", access_token)).toMatchObject({
      status: 403,
      body: { error: { code: "AuthorizationFailed" } },
    });
    expect(await armGet("/subscriptions/sub-unknown", access_token)).toMatchObject({
      status: 404,
      body: { error: { code: "SubscriptionNotFound" } },
    });
    expect(await armGet("/subscriptions/sub-x", access_token)).toMatchObject({
      status: 401,
      body: { error: { code: "InvalidAuthenticationTokenTenant" } },
    });
  });

  it("answers the permissions at a subscription", async () => {
    const { access_token } = await delegatedTokens(server.config.azure.tenantId);
    const path = "/subscriptions/sub-a/providers/Microsoft.Authorization/permissions";
    expect(await armGet(path, access_token, "2022-04-01")).toMatchObject({
      status: 200,
      body: { value: [{ actions: ["*"], notActions: [], dataActions: [], notDataActions: [] }] },
    });
    server.config.azure.permissions["sub-a"] = [
      { actions: ["*/read"], notActions: ["Microsoft.Storage/*/read"] },
    ];
    expect((await armGet(path, access_token, "2022-04-01")).body).toEqual({
      value: [
        {
          actions: ["*/read"],
          notActions: ["Microsoft.Storage/*/read"],
          dataActions: [],
          notDataActions: [],
        },
      ],
    });
    server.config.azure.subscriptionAccess["sub-a"] = 404;
    expect((await armGet(path, access_token, "2022-04-01")).status).toBe(404);
  });

  it("reads with an app token in a consented tenant", async () => {
    server.config.azure.apps[APP] = { clientSecret: "app-secret" };
    server.config.azure.consentedTenants.push(OTHER_TENANT);
    const granted = await clientCredentials(OTHER_TENANT, { client_secret: "app-secret" });
    const appToken = granted.body.access_token ?? "";
    expect((await armGet("/subscriptions/sub-x", appToken)).status).toBe(200);
    expect((await armGet("/subscriptions/sub-a", appToken)).body).toMatchObject({
      error: { code: "InvalidAuthenticationTokenTenant" },
    });
  });

  it("needs an api-version and a valid, unexpired ARM token", async () => {
    const { access_token } = await delegatedTokens(server.config.azure.tenantId);
    expect(await armGet("/subscriptions", access_token, "")).toMatchObject({
      status: 400,
      body: { error: { code: "MissingApiVersionParameter" } },
    });
    expect(await armGet("/subscriptions")).toMatchObject({
      status: 401,
      body: { error: { code: "InvalidAuthenticationToken" } },
    });
    now += server.config.azure.accessTokenLifetimeSeconds * 1000;
    expect((await armGet("/subscriptions", access_token)).status).toBe(401);
    expect(server.requestsTo("arm-list-subscriptions").map((request) => request.status)).toEqual([
      400, 401, 401,
    ]);
  });
});
