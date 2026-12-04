// Unit tests of OpenIdClient against the in-process test issuer (access-and-audit tasks 8.8 and
// 8.11; design choice 1; Req 1.3, 1.6, 1.8).
import { beforeEach, describe, expect, it } from "vitest";
import {
  createTestIssuer,
  s256,
  type TestIssuer,
  type TestIssuerUser,
} from "../../test/support/test-issuer.js";
import { SecretText, SecretValue } from "../config/secrets.js";
import {
  isCognitoUserPoolIssuer,
  OpenIdClient,
  type PendingSignIn,
  PROVIDER_REASON_MAX_LENGTH,
  SIGN_IN_FAILURE_REASONS,
  type SignInCompletion,
} from "./identity-provider.js";

const REDIRECT_URI = "https://rackwalk.test/auth/callback";

let issuer: TestIssuer;
let client: OpenIdClient;

beforeEach(async () => {
  issuer = await createTestIssuer();
  client = new OpenIdClient({
    settings: {
      issuer: issuer.issuer,
      clientId: issuer.clientId,
      scopes: ["openid", "profile", "email"],
      groupsClaim: "roles",
      displayNameClaims: ["name", "preferred_username", "email"],
    },
    clientSecret: new SecretValue(issuer.clientSecret),
    fetchForTests: issuer.fetch,
  });
});

async function begin(): Promise<{ authorizationUrl: string; pending: PendingSignIn }> {
  const start = await client.beginSignIn({
    redirectUri: REDIRECT_URI,
    returnTo: "/halls",
    now: 1_000,
  });
  if (start.outcome !== "redirect") throw new Error(`beginSignIn failed: ${start.reason}`);
  return start;
}

async function signIn(user: TestIssuerUser): Promise<SignInCompletion> {
  const { authorizationUrl, pending } = await begin();
  const callbackUrl = issuer.authorize(authorizationUrl, user);
  return client.completeSignIn({ callbackUrl, pending });
}

function expectFailed(completion: SignInCompletion): string {
  if (completion.outcome !== "failed") throw new Error("Expected a failed sign-in.");
  expect(completion.reason).not.toContain(issuer.clientSecret);
  return completion.reason;
}

describe("OpenIdClient.beginSignIn", () => {
  it("builds an authorization URL with PKCE S256, state, and nonce", async () => {
    const { authorizationUrl, pending } = await begin();
    const query = new URL(authorizationUrl).searchParams;

    expect(authorizationUrl.startsWith(`${issuer.issuer}/authorize?`)).toBe(true);
    expect(query.get("response_type")).toBe("code");
    expect(query.get("client_id")).toBe(issuer.clientId);
    expect(query.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(query.get("scope")).toBe("openid profile email");
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("code_challenge")).toBe(s256(pending.codeVerifier.reveal()));
    expect(query.get("state")).toBe(pending.state);
    expect(query.get("nonce")).toBe(pending.nonce);
    expect(pending.state.length).toBeGreaterThan(20);
    expect(pending.nonce.length).toBeGreaterThan(20);
    expect(pending).toMatchObject({
      redirectUri: REDIRECT_URI,
      returnTo: "/halls",
      createdAt: 1_000,
    });

    // The verifier and the client secret never travel in the authorization URL.
    expect(authorizationUrl).not.toContain(pending.codeVerifier.reveal());
    expect(authorizationUrl).not.toContain(issuer.clientSecret);
  });

  it("draws a new state, nonce, and verifier for each sign-in", async () => {
    const first = await begin();
    const second = await begin();
    expect(second.pending.state).not.toBe(first.pending.state);
    expect(second.pending.nonce).not.toBe(first.pending.nonce);
    expect(second.pending.codeVerifier.reveal()).not.toBe(first.pending.codeVerifier.reveal());
  });
});

describe("OpenIdClient.completeSignIn", () => {
  it("exchanges the code and reads the identity, the groups, and the displayed name", async () => {
    const completion = await signIn({
      subject: "user-8d1f",
      claims: {
        preferred_username: "ana.ruiz",
        email: "ana@example.com",
        roles: ["rackwalk-users", "rackwalk-admins", "rackwalk-users"],
        groups: ["not-the-configured-claim"],
      },
    });

    if (completion.outcome !== "ok") throw new Error(`Sign-in failed: ${completion.reason}`);
    expect(completion.identity).toEqual({
      issuer: issuer.issuer,
      subject: "user-8d1f",
      displayName: "ana.ruiz",
    });
    expect(completion.groups).toEqual(["rackwalk-users", "rackwalk-admins"]);
    expect(completion.idToken.reveal().split(".")).toHaveLength(3);

    // The token request authenticated with the client secret and sent the PKCE verifier.
    const [token] = issuer.requestsTo("token");
    expect(token?.method).toBe("POST");
    expect(token?.headers.authorization?.startsWith("Basic ")).toBe(true);
    expect(new URLSearchParams(token?.body).get("code_verifier")).toBeTruthy();
    expect(new URLSearchParams(token?.body).get("redirect_uri")).toBe(REDIRECT_URI);
  });

  it("takes the displayed name from the first present claim and falls back to the subject", async () => {
    const named = await signIn({
      subject: "s1",
      claims: { name: "Ana Ruiz", preferred_username: "ana.ruiz" },
    });
    expect(named.outcome === "ok" && named.identity.displayName).toBe("Ana Ruiz");

    const unnamed = await signIn({ subject: "s2", claims: { name: "  " } });
    expect(unnamed.outcome === "ok" && unnamed.identity.displayName).toBe("s2");
    expect(unnamed.outcome === "ok" && unnamed.groups).toEqual([]);
  });

  it("fails an ID token with a wrong nonce", async () => {
    const reason = expectFailed(
      await signIn({ subject: "s", override: { nonce: "another-nonce" } }),
    );
    expect(reason).toMatch(/failed a check/);
  });

  it("fails an ID token from a wrong issuer", async () => {
    const reason = expectFailed(
      await signIn({ subject: "s", override: { iss: "https://evil.test/realms/ops" } }),
    );
    expect(reason).toMatch(/failed a check/);
  });

  it("fails an ID token for a wrong audience", async () => {
    const reason = expectFailed(
      await signIn({ subject: "s", override: { aud: "another-client" } }),
    );
    expect(reason).toMatch(/failed a check/);
  });

  it("fails a callback whose state differs from the pending sign-in", async () => {
    const { authorizationUrl, pending } = await begin();
    const callbackUrl = issuer.authorize(authorizationUrl, { subject: "s" });
    callbackUrl.searchParams.set("state", "forged-state");
    expectFailed(await client.completeSignIn({ callbackUrl, pending }));
    expect(issuer.requestsTo("token")).toHaveLength(0);
  });

  it("fails with the provider's error text, cleaned and cut, before any token request", async () => {
    const { pending } = await begin();
    const description = `Access\u0000 denied\u001b[31m by\u007f policy ${"x".repeat(600)}`;
    const callbackUrl = new URL(REDIRECT_URI);
    callbackUrl.searchParams.set("error", "access_denied");
    callbackUrl.searchParams.set("error_description", description);
    callbackUrl.searchParams.set("state", pending.state);

    const reason = expectFailed(await client.completeSignIn({ callbackUrl, pending }));

    expect(Array.from(reason)).toHaveLength(PROVIDER_REASON_MAX_LENGTH);
    expect(reason.startsWith("Access denied[31m by policy x")).toBe(true);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: checks that none remain.
    expect(reason).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(issuer.requestsTo("token")).toHaveLength(0);
  });

  it("fails with the error code where the provider gives no description", async () => {
    const { pending } = await begin();
    const callbackUrl = new URL(`${REDIRECT_URI}?error=login_required&state=${pending.state}`);
    expect(expectFailed(await client.completeSignIn({ callbackUrl, pending }))).toBe(
      "login_required",
    );
  });

  it("fails a code that the issuer refuses with the issuer's reason", async () => {
    const { authorizationUrl, pending } = await begin();
    const callbackUrl = issuer.authorize(authorizationUrl, { subject: "s" });
    callbackUrl.searchParams.set("code", "unknown-code");
    expect(expectFailed(await client.completeSignIn({ callbackUrl, pending }))).toBe(
      "Unknown or used code.",
    );
  });

  it("never puts the client secret into the reason of a refused client authentication", async () => {
    const wrongSecret = "wrong-secret-value-7Hq2";
    const misconfigured = new OpenIdClient({
      settings: {
        issuer: issuer.issuer,
        clientId: issuer.clientId,
        scopes: ["openid"],
        groupsClaim: "groups",
        displayNameClaims: ["name"],
      },
      clientSecret: new SecretValue(wrongSecret),
      fetchForTests: issuer.fetch,
    });
    const start = await misconfigured.beginSignIn({
      redirectUri: REDIRECT_URI,
      returnTo: "/",
      now: 0,
    });
    if (start.outcome !== "redirect") throw new Error("beginSignIn failed");
    const callbackUrl = issuer.authorize(start.authorizationUrl, { subject: "s" });

    const completion = await misconfigured.completeSignIn({ callbackUrl, pending: start.pending });

    const reason = expectFailed(completion);
    expect(reason).not.toContain(wrongSecret);
    expect(JSON.stringify(completion)).not.toContain(wrongSecret);
    expect(JSON.stringify(start)).not.toContain(wrongSecret);
  });
});

describe("OpenIdClient discovery", () => {
  it("fails one sign-in when discovery fails and retries at the next one", async () => {
    issuer.failNextDiscoveries(1);

    const failed = await client.beginSignIn({ redirectUri: REDIRECT_URI, returnTo: "/", now: 0 });
    expect(failed).toEqual({ outcome: "failed", reason: SIGN_IN_FAILURE_REASONS.discovery });
    expect(issuer.requestsTo("discovery")).toHaveLength(1);

    const retried = await client.beginSignIn({ redirectUri: REDIRECT_URI, returnTo: "/", now: 0 });
    expect(retried.outcome).toBe("redirect");
    expect(issuer.requestsTo("discovery")).toHaveLength(2);

    // A successful discovery is cached.
    await client.beginSignIn({ redirectUri: REDIRECT_URI, returnTo: "/", now: 0 });
    expect(issuer.requestsTo("discovery")).toHaveLength(2);
  });

  it("shares one discovery request between concurrent sign-ins", async () => {
    const starts = await Promise.all([begin(), begin(), begin()]);
    expect(starts.map((start) => start.authorizationUrl.length > 0)).toEqual([true, true, true]);
    expect(issuer.requestsTo("discovery")).toHaveLength(1);
  });
});

// Task 8.11: Cognito's own sign-out parameters (design choice 1; Req 1.8).
describe("OpenIdClient.endSessionUrl", () => {
  const SIGNED_OUT = "https://rackwalk.test/auth/signed-out";
  const ID_TOKEN = "header.payload.signature";
  const COGNITO_ISSUER = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_AbC123xyz";
  const COGNITO_LOGOUT = "https://rackwalk-ops.auth.us-east-1.amazoncognito.com/logout";

  async function endSessionUrlFor(
    issuerUrl: string,
    endSessionEndpoint?: string | null,
  ): Promise<string | undefined> {
    const testIssuer = await createTestIssuer({
      issuer: issuerUrl,
      ...(endSessionEndpoint === undefined ? {} : { endSessionEndpoint }),
    });
    const testClient = new OpenIdClient({
      settings: {
        issuer: testIssuer.issuer,
        clientId: testIssuer.clientId,
        scopes: ["openid"],
        groupsClaim: "groups",
        displayNameClaims: ["name"],
      },
      clientSecret: new SecretValue(testIssuer.clientSecret),
      allowInsecureRequestsForTests: issuerUrl.startsWith("http:"),
      fetchForTests: testIssuer.fetch,
    });
    return testClient.endSessionUrl({
      idTokenHint: new SecretText(ID_TOKEN),
      postLogoutRedirectUri: SIGNED_OUT,
    });
  }

  function expectStandardForm(url: string | undefined, endpoint: string): void {
    if (url === undefined) throw new Error("Expected an end-session URL.");
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(endpoint);
    expect(parsed.searchParams.get("id_token_hint")).toBe(ID_TOKEN);
    expect(parsed.searchParams.get("post_logout_redirect_uri")).toBe(SIGNED_OUT);
    expect(parsed.searchParams.has("logout_uri")).toBe(false);
  }

  it("gives a Cognito user pool issuer client_id and logout_uri and no id_token_hint", async () => {
    const url = await endSessionUrlFor(COGNITO_ISSUER, COGNITO_LOGOUT);
    if (url === undefined) throw new Error("Expected an end-session URL.");
    const parsed = new URL(url);

    expect(`${parsed.origin}${parsed.pathname}`).toBe(COGNITO_LOGOUT);
    expect(parsed.searchParams.get("client_id")).toBe("rackwalk");
    expect(parsed.searchParams.get("logout_uri")).toBe(SIGNED_OUT);
    expect(parsed.searchParams.has("id_token_hint")).toBe(false);
    expect(parsed.searchParams.has("post_logout_redirect_uri")).toBe(false);
    expect(url).not.toContain(ID_TOKEN);
  });

  it("keeps id_token_hint and post_logout_redirect_uri for other issuers", async () => {
    expectStandardForm(
      await client.endSessionUrl({
        idTokenHint: new SecretText(ID_TOKEN),
        postLogoutRedirectUri: SIGNED_OUT,
      }),
      `${issuer.issuer}/logout`,
    );
  });

  it("keeps the standard form for issuers that only resemble Cognito", async () => {
    const lookalike = "https://cognito-idp.us-east-1.amazonaws.com.example.com/us-east-1_AbC123xyz";
    expectStandardForm(await endSessionUrlFor(lookalike), `${lookalike}/logout`);

    const insecure = "http://cognito-idp.us-east-1.amazonaws.com/us-east-1_AbC123xyz";
    expectStandardForm(await endSessionUrlFor(insecure), `${insecure}/logout`);
  });

  it("answers undefined where the Cognito discovery lists no end-session endpoint", async () => {
    expect(await endSessionUrlFor(COGNITO_ISSUER, null)).toBeUndefined();
  });

  it("answers undefined, without throwing, where discovery fails", async () => {
    issuer.failNextDiscoveries(1);
    await expect(
      client.endSessionUrl({
        idTokenHint: new SecretText(ID_TOKEN),
        postLogoutRedirectUri: SIGNED_OUT,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("isCognitoUserPoolIssuer", () => {
  it("accepts a user pool URL, in any letter case of the host and with a trailing slash", () => {
    expect(
      isCognitoUserPoolIssuer("https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_Xy"),
    ).toBe(true);
    expect(
      isCognitoUserPoolIssuer("https://COGNITO-IDP.us-east-1.AmazonAWS.com/us-east-1_Xy/"),
    ).toBe(true);
  });

  it("rejects other schemes, hosts, ports, and paths", () => {
    for (const issuerUrl of [
      "http://cognito-idp.us-east-1.amazonaws.com/us-east-1_Xy",
      "https://cognito-idp.us-east-1.amazonaws.com.example.com/us-east-1_Xy",
      "https://evil-cognito-idp.us-east-1.amazonaws.com/us-east-1_Xy",
      "https://cognito-idp.us-east-1.amazonaws.com:8443/us-east-1_Xy",
      "https://cognito-idp.us-east-1.amazonaws.com/",
      "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Xy/extra",
      "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Xy?x=1",
      "https://issuer.test/realms/ops",
      "not a url",
    ]) {
      expect(isCognitoUserPoolIssuer(issuerUrl), issuerUrl).toBe(false);
    }
  });
});
