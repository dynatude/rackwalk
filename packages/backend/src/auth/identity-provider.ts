// The Identity_Provider client (access-and-audit design.md, design choice 1 and
// "IdentityProviderClient"; Req 1.3, 1.6, 4.5).
//
// The Auth_Service is a confidential OpenID Connect client of the Identity_Provider. It uses the
// authorization code flow with PKCE (S256), a random `state`, and a random `nonce`. The sign-in
// routes (task 8.2) depend only on the `IdentityProviderClient` interface, so tests and the
// benchmark run `test/support/fake-identity-provider.ts` in place of `OpenIdClient`.
//
// `OpenIdClient` implements the interface over `openid-client` 6, which performs the protocol
// checks of the callback and the token response: issuer, audience, expiry, signature, `state`,
// `nonce`, and PKCE.
// - Discovery runs at the first sign-in, not at startup, so the Rackwalk_Backend starts while the
//   Identity_Provider is unreachable. A successful discovery is cached for the life of the client.
//   A failed discovery fails that one sign-in with a fixed reason and is retried at the next one.
//   Concurrent sign-ins share one discovery request.
// - The client secret authenticates at the token endpoint with `client_secret_basic` where the
//   Identity_Provider lists it, or lists no method (the OpenID Connect Discovery default), and
//   with `client_secret_post` otherwise. The secret is revealed only inside that request.
// - The end-session URL is `buildEndSessionUrl` with `id_token_hint` and
//   `post_logout_redirect_uri`, except for an Amazon Cognito user pool issuer, whose `/logout`
//   endpoint needs `client_id` and `logout_uri` instead (`isCognitoUserPoolIssuer`).
// - The groups come from the ID token claim that `groupsClaim` names; the displayed name from the
//   first claim of `displayNameClaims` that holds a non-empty string, else the subject.
// - An `error` in the callback, an error response of the token endpoint, and a failed check of
//   the response become `failed` with the reason cleaned by `cleanProviderReason`: control
//   characters removed and cut to 500 characters (Req 1.6). Other faults, such as a network
//   error, become `failed` with a fixed reason, so no library or transport detail reaches the
//   denial page or the Audit_Log.
//
// Secrets: the client secret arrives as a SecretValue, and the PKCE code verifier and the ID
// token are held as SecretText, which print as `[redacted]`. This module logs nothing.
import type { IdentityProviderConfig } from "@rackwalk/contract";
import * as oidc from "openid-client";
import { SecretText, type SecretValue } from "../config/secrets.js";
import type { UserIdentity } from "./session-store.js";

// ---------------------------------------------------------------------------------------------
// The interface
// ---------------------------------------------------------------------------------------------

/**
 * A sign-in that the Auth_Service started and whose callback it awaits. The sign-in routes keep
 * it under its `state`, at most 10 minutes, and use it once.
 */
export interface PendingSignIn {
  /** The OAuth `state`, also the value of the `__Host-rackwalk-sign-in` cookie. */
  readonly state: string;
  /** The OpenID Connect `nonce` that the ID token must carry. */
  readonly nonce: string;
  /** The PKCE code verifier, sent to the token endpoint only. */
  readonly codeVerifier: SecretText;
  /**
   * The redirect URI sent in the authorization request. The token request sends the same value,
   * whatever URL the callback request reached the Rackwalk_Backend under.
   */
  readonly redirectUri: string;
  /** The same-origin path to return to after sign-in, already passed through `safeReturnTo`. */
  readonly returnTo: string;
  /** Epoch milliseconds. */
  readonly createdAt: number;
}

/** What `beginSignIn` takes. */
export interface BeginSignInInput {
  /** The absolute URL of `/auth/callback` on the `server.publicUrl` origin. */
  readonly redirectUri: string;
  readonly returnTo: string;
  /** Epoch milliseconds; becomes `createdAt` of the pending sign-in. */
  readonly now: number;
}

/**
 * The start of a sign-in: the authorization URL to redirect the browser to and the values that
 * the callback must check, or a failure where the Identity_Provider cannot be discovered.
 */
export type SignInStart =
  | {
      readonly outcome: "redirect";
      readonly authorizationUrl: string;
      readonly pending: PendingSignIn;
    }
  | { readonly outcome: "failed"; readonly reason: string };

/** What `completeSignIn` takes. */
export interface CompleteSignInInput {
  /** The URL of the callback request; only its query is read. */
  readonly callbackUrl: URL;
  /** The pending sign-in whose `state` the sign-in routes matched against the query and cookie. */
  readonly pending: PendingSignIn;
}

/** The result of a callback (Req 1.3, 1.6, 4.5). */
export type SignInCompletion =
  | {
      readonly outcome: "ok";
      readonly identity: UserIdentity;
      readonly groups: readonly string[];
      /** Kept in the Session for the end-session URL only. */
      readonly idToken: SecretText;
    }
  | {
      readonly outcome: "failed";
      /** The identity that the Identity_Provider returned, where it returned one (Req 4.5). */
      readonly identity?: UserIdentity;
      readonly reason: string;
    };

/** What `endSessionUrl` takes. */
export interface EndSessionInput {
  readonly idTokenHint: SecretText;
  /** The absolute URL of `/auth/signed-out` on the `server.publicUrl` origin. */
  readonly postLogoutRedirectUri: string;
}

/** The Auth_Service's view of the Identity_Provider (design.md, "IdentityProviderClient"). */
export interface IdentityProviderClient {
  /** The authorization URL and the values the callback must check (design choice 1). */
  beginSignIn(input: BeginSignInInput): Promise<SignInStart>;
  /** Exchanges the code; checks issuer, audience, expiry, state, nonce, and PKCE. Never throws. */
  completeSignIn(input: CompleteSignInInput): Promise<SignInCompletion>;
  /**
   * The RP-initiated logout URL where the Identity_Provider offers one, else `undefined`, also
   * where the Identity_Provider cannot be discovered. For a Cognito user pool issuer the URL
   * carries `client_id` and `logout_uri` in place of `id_token_hint` and
   * `post_logout_redirect_uri`. Never throws.
   */
  endSessionUrl(input: EndSessionInput): Promise<string | undefined>;
}

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/** The longest reason, in characters, that a failed sign-in shows and records (Req 1.6). */
export const PROVIDER_REASON_MAX_LENGTH = 500;

/** The reasons of failures that carry no text of the Identity_Provider. */
export const SIGN_IN_FAILURE_REASONS = {
  discovery: "The Identity_Provider could not be reached. Try to sign in again later.",
  exchange: "The sign-in could not be completed with the Identity_Provider.",
  noIdToken: "The Identity_Provider returned no ID token.",
  noReason: "The Identity_Provider reported an error without a reason.",
} as const;

// C0 controls, DEL, and C1 controls.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to remove them.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * A reason text of the Identity_Provider as the denial page shows it and the Audit_Log records
 * it: control characters removed, surrounding whitespace trimmed, and cut to
 * PROVIDER_REASON_MAX_LENGTH characters (code points, so no surrogate pair is split). An empty
 * result becomes the fixed `noReason` text. Pure.
 */
export function cleanProviderReason(text: string): string {
  const cleaned = text.replace(CONTROL_CHARACTERS, "").trim();
  if (cleaned === "") return SIGN_IN_FAILURE_REASONS.noReason;
  const characters = Array.from(cleaned);
  return characters.length <= PROVIDER_REASON_MAX_LENGTH
    ? cleaned
    : characters.slice(0, PROVIDER_REASON_MAX_LENGTH).join("");
}

/**
 * The reason of an OAuth error response, as a callback query or a token endpoint gives it: the
 * `error_description` where present, else the `error` code. Pure.
 */
export function oauthErrorReason(
  error: string | undefined,
  description: string | undefined,
): string {
  const text = description !== undefined && description.trim() !== "" ? description : (error ?? "");
  return cleanProviderReason(text);
}

/** The claims of a validated ID token that the Auth_Service reads. */
export type IdTokenClaims = Readonly<Record<string, unknown>> & {
  readonly iss: string;
  readonly sub: string;
};

/** The claim names that `identityFromClaims` and `groupsFromClaims` read. */
export interface ClaimNames {
  readonly groupsClaim: string;
  readonly displayNameClaims: readonly string[];
}

/**
 * The User identity of validated ID token claims: the issuer, the subject, and the displayed name
 * from the first of `displayNameClaims` that holds a non-empty string, else the subject. Pure.
 */
export function identityFromClaims(
  claims: IdTokenClaims,
  displayNameClaims: readonly string[],
): UserIdentity {
  let displayName = claims.sub;
  for (const name of displayNameClaims) {
    const value = claims[name];
    if (typeof value === "string" && value.trim() !== "") {
      displayName = value.trim();
      break;
    }
  }
  return { issuer: claims.iss, subject: claims.sub, displayName };
}

/**
 * The Identity_Provider groups of validated ID token claims: the strings of the array that
 * `groupsClaim` names, or the one string where the claim holds a single string, without
 * duplicates and in claim order; no groups where the claim is absent or of another type. Pure.
 */
export function groupsFromClaims(claims: IdTokenClaims, groupsClaim: string): string[] {
  const value = claims[groupsClaim];
  const values: unknown[] = Array.isArray(value) ? value : [value];
  const groups: string[] = [];
  for (const entry of values) {
    if (typeof entry === "string" && entry !== "" && !groups.includes(entry)) {
      groups.push(entry);
    }
  }
  return groups;
}

// The host of a Cognito user pool issuer; `URL` gives the host in lower case.
const COGNITO_USER_POOL_HOST = /^cognito-idp\.[a-z0-9-]+\.amazonaws\.com$/;
// One path segment, the pool id, with at most one trailing slash.
const COGNITO_USER_POOL_PATH = /^\/[^/]+\/?$/;

/**
 * Whether an issuer is an Amazon Cognito user pool: an `https` URL with the host
 * `cognito-idp.<region>.amazonaws.com`, no port, credentials, query, or fragment, and a path of
 * one segment, the pool id. The host is compared in lower case. Pure; false for no URL.
 */
export function isCognitoUserPoolIssuer(issuer: string): boolean {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    COGNITO_USER_POOL_HOST.test(url.hostname) &&
    COGNITO_USER_POOL_PATH.test(url.pathname)
  );
}

/**
 * Cognito's sign-out URL: the end-session endpoint with `client_id` and `logout_uri`.
 * [Cognito's `/logout` endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/logout-endpoint.html)
 * ignores `id_token_hint` and `post_logout_redirect_uri` and, without `logout_uri`, sends the
 * browser to its sign-in page. Pure; throws where the endpoint is no URL.
 */
export function cognitoLogoutUrl(
  endSessionEndpoint: string,
  clientId: string,
  logoutUri: string,
): string {
  const url = new URL(endSessionEndpoint);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("logout_uri", logoutUri);
  return url.href;
}

// ---------------------------------------------------------------------------------------------
// The openid-client implementation
// ---------------------------------------------------------------------------------------------

/** The Identity_Provider settings that OpenIdClient reads; the secret comes resolved. */
export type OpenIdClientSettings = Pick<
  IdentityProviderConfig,
  "issuer" | "clientId" | "scopes" | "groupsClaim" | "displayNameClaims"
>;

export interface OpenIdClientOptions {
  readonly settings: OpenIdClientSettings;
  /** The client secret, resolved through its Secret_Reference at startup (Req 5.3). */
  readonly clientSecret: SecretValue;
  /** Seconds for each request to the Identity_Provider. Default 30, the library default. */
  readonly timeoutSeconds?: number;
  /**
   * Test only: allows an `http:` issuer, such as an in-process test issuer. No
   * Backend_Configuration sets it.
   */
  readonly allowInsecureRequestsForTests?: boolean;
  /** Test only: the fetch implementation for every request to the Identity_Provider. */
  readonly fetchForTests?: oidc.CustomFetch;
}

/** The Identity_Provider client over `openid-client` 6 (design choice 1). */
export class OpenIdClient implements IdentityProviderClient {
  readonly #settings: OpenIdClientSettings;
  readonly #clientSecret: SecretValue;
  readonly #options: OpenIdClientOptions;
  #configuration: Promise<oidc.Configuration> | undefined;

  constructor(options: OpenIdClientOptions) {
    this.#settings = options.settings;
    this.#clientSecret = options.clientSecret;
    this.#options = options;
  }

  async beginSignIn(input: BeginSignInInput): Promise<SignInStart> {
    const configuration = await this.#discover();
    if (configuration === undefined) {
      return { outcome: "failed", reason: SIGN_IN_FAILURE_REASONS.discovery };
    }
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    let authorizationUrl: URL;
    try {
      const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
      authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
        redirect_uri: input.redirectUri,
        scope: this.#settings.scopes.join(" "),
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
        nonce,
      });
    } catch {
      // The discovered metadata holds no usable authorization endpoint.
      return { outcome: "failed", reason: SIGN_IN_FAILURE_REASONS.discovery };
    }
    return {
      outcome: "redirect",
      authorizationUrl: authorizationUrl.href,
      pending: {
        state,
        nonce,
        codeVerifier: new SecretText(codeVerifier),
        redirectUri: input.redirectUri,
        returnTo: input.returnTo,
        createdAt: input.now,
      },
    };
  }

  async completeSignIn(input: CompleteSignInInput): Promise<SignInCompletion> {
    const query = input.callbackUrl.searchParams;
    const error = query.get("error");
    if (error !== null) {
      return {
        outcome: "failed",
        reason: oauthErrorReason(error, query.get("error_description") ?? undefined),
      };
    }
    const configuration = await this.#discover();
    if (configuration === undefined) {
      return { outcome: "failed", reason: SIGN_IN_FAILURE_REASONS.discovery };
    }
    // The token request sends the redirect URI of the authorization request, which
    // openid-client derives from this URL without its query.
    const currentUrl = new URL(input.pending.redirectUri);
    currentUrl.search = input.callbackUrl.search;
    currentUrl.hash = "";
    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
    try {
      tokens = await oidc.authorizationCodeGrant(configuration, currentUrl, {
        pkceCodeVerifier: input.pending.codeVerifier.reveal(),
        expectedState: input.pending.state,
        expectedNonce: input.pending.nonce,
        idTokenExpected: true,
      });
    } catch (cause) {
      return { outcome: "failed", reason: exchangeFailureReason(cause) };
    }
    const claims = tokens.claims();
    const idToken = tokens.id_token;
    if (claims === undefined || idToken === undefined) {
      return { outcome: "failed", reason: SIGN_IN_FAILURE_REASONS.noIdToken };
    }
    const checked: IdTokenClaims = claims;
    return {
      outcome: "ok",
      identity: identityFromClaims(checked, this.#settings.displayNameClaims),
      groups: groupsFromClaims(checked, this.#settings.groupsClaim),
      idToken: new SecretText(idToken),
    };
  }

  async endSessionUrl(input: EndSessionInput): Promise<string | undefined> {
    const configuration = await this.#discover();
    const endpoint = configuration?.serverMetadata().end_session_endpoint;
    if (configuration === undefined || endpoint === undefined) {
      return undefined;
    }
    try {
      if (isCognitoUserPoolIssuer(this.#settings.issuer)) {
        return cognitoLogoutUrl(endpoint, this.#settings.clientId, input.postLogoutRedirectUri);
      }
      return oidc.buildEndSessionUrl(configuration, {
        id_token_hint: input.idTokenHint.reveal(),
        post_logout_redirect_uri: input.postLogoutRedirectUri,
      }).href;
    } catch {
      return undefined;
    }
  }

  /** The cached configuration, discovering it where no discovery succeeded yet. */
  async #discover(): Promise<oidc.Configuration | undefined> {
    if (this.#configuration === undefined) {
      const attempt = this.#runDiscovery();
      this.#configuration = attempt;
      // A failed discovery is forgotten, so the next sign-in tries again.
      attempt.catch(() => {
        if (this.#configuration === attempt) this.#configuration = undefined;
      });
    }
    try {
      return await this.#configuration;
    } catch {
      return undefined;
    }
  }

  #runDiscovery(): Promise<oidc.Configuration> {
    const options: oidc.DiscoveryRequestOptions = {};
    if (this.#options.timeoutSeconds !== undefined) {
      options.timeout = this.#options.timeoutSeconds;
    }
    if (this.#options.allowInsecureRequestsForTests === true) {
      options.execute = [oidc.allowInsecureRequests];
    }
    if (this.#options.fetchForTests !== undefined) {
      options[oidc.customFetch] = this.#options.fetchForTests;
    }
    return oidc.discovery(
      new URL(this.#settings.issuer),
      this.#settings.clientId,
      undefined,
      clientSecretAuth(this.#clientSecret),
      options,
    );
  }
}

/**
 * Client authentication with the secret: `client_secret_basic` where the Identity_Provider lists
 * it or lists no method, `client_secret_post` otherwise. The secret is revealed per request.
 */
function clientSecretAuth(secret: SecretValue): oidc.ClientAuth {
  return (server, client, body, headers) => {
    const methods = server.token_endpoint_auth_methods_supported;
    const basic = methods === undefined || methods.includes("client_secret_basic");
    const authenticate = basic
      ? oidc.ClientSecretBasic(secret.reveal())
      : oidc.ClientSecretPost(secret.reveal());
    authenticate(server, client, body, headers);
  };
}

/** The reason of a failed callback or token exchange (Req 1.6). */
function exchangeFailureReason(cause: unknown): string {
  if (cause instanceof oidc.AuthorizationResponseError || cause instanceof oidc.ResponseBodyError) {
    return oauthErrorReason(cause.error, cause.error_description);
  }
  if (cause instanceof oidc.ClientError) {
    // openid-client's own messages are fixed texts that name the failed check, such as
    // "unexpected JWT claim value encountered"; they hold no token or secret.
    return cleanProviderReason(
      `The sign-in response of the Identity_Provider failed a check: ${cause.message}`,
    );
  }
  return SIGN_IN_FAILURE_REASONS.exchange;
}
