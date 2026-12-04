// An in-process OpenID Connect issuer for the tests of `OpenIdClient` (access-and-audit
// tasks 8.8 and later). It answers through a `fetch` function that `OpenIdClient` takes as its
// test-only `fetchForTests`, so no socket is opened:
// - `GET <issuer>/.well-known/openid-configuration`: the discovery document;
// - `GET <issuer>/jwks`: the public key that signs the ID tokens;
// - `POST <issuer>/token`: the authorization code grant. It checks the client secret
//   (`client_secret_basic`), the code (single use), the redirect URI, and the PKCE S256 code
//   verifier, and answers an ID token signed with RS256 through `jose`.
//
// `authorize` plays the browser at the authorization endpoint: it reads the authorization URL
// that `beginSignIn` built and returns the callback URL with a fresh code and the `state`. The
// ID token claims can be overridden per sign-in, so a test can send a wrong `nonce`, `iss`, or
// `aud`. Every request is recorded in `requests`, and `failNextDiscoveries` makes the next
// discovery requests fail with a 503.
import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { CustomFetch } from "openid-client";

/** One request that reached the test issuer. */
export interface TestIssuerRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** The User that signs in at the authorization endpoint. */
export interface TestIssuerUser {
  readonly subject: string;
  /** Further ID token claims, such as `name` or `groups`. */
  readonly claims?: Readonly<Record<string, unknown>>;
  /** Overrides of the protocol claims, to make a check fail. */
  readonly override?: { readonly iss?: string; readonly aud?: string; readonly nonce?: string };
}

export interface TestIssuerOptions {
  readonly issuer?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  /**
   * The discovered `end_session_endpoint`: default `<issuer>/logout`; `null` leaves it out of the
   * discovery document.
   */
  readonly endSessionEndpoint?: string | null;
}

export interface TestIssuer {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetch: CustomFetch;
  readonly requests: readonly TestIssuerRequest[];
  /** The requests to one endpoint: `discovery`, `jwks`, or `token`. */
  requestsTo(endpoint: "discovery" | "jwks" | "token"): TestIssuerRequest[];
  /** The next `count` discovery requests answer 503. */
  failNextDiscoveries(count: number): void;
  /** Signs the User in for the authorization URL and returns the callback URL. */
  authorize(authorizationUrl: string, user: TestIssuerUser): URL;
}

interface IssuedCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly nonce: string | null;
  readonly user: TestIssuerUser;
}

const DEFAULTS = {
  issuer: "https://issuer.test/realms/ops",
  clientId: "rackwalk",
  clientSecret: "test-issuer-client-secret-Zq9vX",
} as const;

/** Starts a test issuer with a fresh RS256 key pair. */
export async function createTestIssuer(options: TestIssuerOptions = {}): Promise<TestIssuer> {
  const issuer = options.issuer ?? DEFAULTS.issuer;
  const clientId = options.clientId ?? DEFAULTS.clientId;
  const clientSecret = options.clientSecret ?? DEFAULTS.clientSecret;
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const publicJwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };

  const endpoints = {
    discovery: `${issuer}/.well-known/openid-configuration`,
    authorization: `${issuer}/authorize`,
    token: `${issuer}/token`,
    jwks: `${issuer}/jwks`,
  };
  const endSessionEndpoint =
    options.endSessionEndpoint === undefined ? `${issuer}/logout` : options.endSessionEndpoint;
  const metadata = {
    issuer,
    authorization_endpoint: endpoints.authorization,
    token_endpoint: endpoints.token,
    jwks_uri: endpoints.jwks,
    ...(endSessionEndpoint === null ? {} : { end_session_endpoint: endSessionEndpoint }),
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic"],
    code_challenge_methods_supported: ["S256"],
  };

  const requests: TestIssuerRequest[] = [];
  const codes = new Map<string, IssuedCode>();
  let discoveryFailures = 0;

  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });

  const tokenResponse = async (form: URLSearchParams, authorization: string | undefined) => {
    if (!clientAuthenticated(authorization, clientId, clientSecret)) {
      return json(401, {
        error: "invalid_client",
        error_description: "Client authentication failed.",
      });
    }
    if (form.get("grant_type") !== "authorization_code") {
      return json(400, { error: "unsupported_grant_type" });
    }
    const code = form.get("code") ?? "";
    const issued = codes.get(code);
    codes.delete(code);
    if (issued === undefined || issued.clientId !== clientId) {
      return json(400, { error: "invalid_grant", error_description: "Unknown or used code." });
    }
    if (form.get("redirect_uri") !== issued.redirectUri) {
      return json(400, { error: "invalid_grant", error_description: "The redirect_uri differs." });
    }
    const verifier = form.get("code_verifier") ?? "";
    if (s256(verifier) !== issued.codeChallenge) {
      return json(400, { error: "invalid_grant", error_description: "PKCE verification failed." });
    }
    const now = Math.floor(Date.now() / 1000);
    const override = issued.user.override ?? {};
    const nonce = override.nonce ?? issued.nonce;
    const idToken = await new SignJWT({
      ...issued.user.claims,
      ...(nonce === null ? {} : { nonce }),
    })
      .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
      .setIssuer(override.iss ?? issuer)
      .setSubject(issued.user.subject)
      .setAudience(override.aud ?? clientId)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey);
    return json(200, {
      access_token: randomBytes(16).toString("base64url"),
      token_type: "Bearer",
      expires_in: 300,
      id_token: idToken,
    });
  };

  const fetch: CustomFetch = async (url, init) => {
    const body = await bodyText(init.body);
    const headers = lowerCaseHeaders(init.headers);
    requests.push({ method: init.method, url, headers, body });
    const path = new URL(url);
    path.search = "";
    switch (path.href) {
      case endpoints.discovery:
        if (discoveryFailures > 0) {
          discoveryFailures -= 1;
          return json(503, { error: "temporarily_unavailable" });
        }
        return json(200, metadata);
      case endpoints.jwks:
        return json(200, { keys: [publicJwk] });
      case endpoints.token:
        return tokenResponse(new URLSearchParams(body), headers.authorization);
      default:
        return json(404, { error: "not_found" });
    }
  };

  return {
    issuer,
    clientId,
    clientSecret,
    fetch,
    requests,
    requestsTo(endpoint) {
      const target = endpoints[endpoint];
      return requests.filter((request) => request.url.split("?")[0] === target);
    },
    failNextDiscoveries(count) {
      discoveryFailures = count;
    },
    authorize(authorizationUrl, user) {
      const url = new URL(authorizationUrl);
      const query = url.searchParams;
      if (`${url.origin}${url.pathname}` !== endpoints.authorization) {
        throw new Error(`Not the authorization endpoint: ${url.origin}${url.pathname}`);
      }
      if (query.get("response_type") !== "code" || query.get("code_challenge_method") !== "S256") {
        throw new Error("The test issuer accepts only the code flow with PKCE S256.");
      }
      const redirectUri = query.get("redirect_uri");
      const codeChallenge = query.get("code_challenge");
      if (redirectUri === null || codeChallenge === null) {
        throw new Error("The authorization URL lacks redirect_uri or code_challenge.");
      }
      const code = randomBytes(16).toString("base64url");
      codes.set(code, {
        clientId: query.get("client_id") ?? "",
        redirectUri,
        codeChallenge,
        nonce: query.get("nonce"),
        user,
      });
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      const state = query.get("state");
      if (state !== null) callback.searchParams.set("state", state);
      return callback;
    },
  };
}

/** The PKCE S256 code challenge of a verifier. */
export function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function clientAuthenticated(
  authorization: string | undefined,
  clientId: string,
  clientSecret: string,
): boolean {
  if (authorization === undefined || !authorization.startsWith("Basic ")) return false;
  const decoded = Buffer.from(authorization.slice("Basic ".length), "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const formDecode = (text: string) => decodeURIComponent(text.replace(/\+/g, " "));
  return (
    formDecode(decoded.slice(0, separator)) === clientId &&
    formDecode(decoded.slice(separator + 1)) === clientSecret
  );
}

function lowerCaseHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) result[name.toLowerCase()] = value;
  return result;
}

async function bodyText(body: unknown): Promise<string> {
  if (body === undefined || body === null) return "";
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  return new Response(body as ConstructorParameters<typeof Response>[0]).text();
}
