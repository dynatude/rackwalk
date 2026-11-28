// Unit tests of the fake authorization server of the AWS and Azure Cloud_Sign_In tests
// (test/support/fake-authorization-server.ts; administration tasks.md, task 8.1).
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ARM_SCOPE, FakeAuthorizationServer } from "./support/fake-authorization-server.js";

const CALLBACK = "https://rackwalk.test/auth/cloud/callback";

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
    expect(server.requestsTo("aws-create-token")[0]?.body?.["grantType"]).toBe(
      "authorization_code",
    );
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
