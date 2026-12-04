// The Azure Cloud_Sign_In flow (administration design.md, design choices 11 and 18; Req 2.9;
// keyless-connections design.md, design choices 5, 9, and 13).
//
// The User signs in at Microsoft Entra ID through the OpenID Connect / OAuth 2.0
// authorization-code flow with PKCE, and enters no provider password, key, or token into Rackwalk:
// - `begin` redirects the popup to the tenant's authorize endpoint with a PKCE S256 challenge, the
//   pending identifier as the OAuth `state`, and the scopes `https://management.azure.com/.default`
//   (delegated access to Azure Resource Manager), `offline_access` (for a refresh token), and
//   `openid profile` (for the ID token that names the User).
// - `callback` exchanges the code at the tenant's token endpoint for the ARM access and refresh
//   tokens and answers `connected`. The Cloud_Identity name comes from the claims of the ID token,
//   or of the access token where Entra ID issued no ID token.
// - `renew` redeems the refresh token for new tokens without the User.
// The claims are read without checking the signature: the tokens come straight from the token
// endpoint, over TLS, in answer to a request of this flow (OpenID Connect Core, 3.1.3.7).
//
// Without a Rackwalk_Entra_App, the settings come from `CloudSignInContext.settings`
// (`options.tenantId`, `options.clientId`, and the optional `credentials.clientSecret` of the Entra
// app registration), never from the read client, and the flow is as it was before
// keyless-connections (criterion 3.1).
//
// Where the deployment names the Rackwalk_Entra_App (`options.entraApp`, design choice 13), every
// Azure Cloud_Sign_In runs through it: the client is the app, which authenticates at the token
// endpoint with its client secret or with a client assertion signed by its certificate; the tenant
// is `cloudSignIn.options.tenantId` (the saved tenant of a Quick_Connect or Always_On
// Cloud_Connection) or the draft's; the redirect URI is `<publicUrl>/auth/cloud/callback`. Then:
// - `setup-azure` signs in at the `organizations` authority, lists the subscriptions that the token
//   sees (`GET /subscriptions`) as a `choose`, takes the tenant from the token's `tid` claim, and,
//   on the choice, runs the permission check of design choice 6 at that subscription; the
//   `connected` step carries `selection: { tenantId, subscriptionId, qualifies }`.
// - `verify-azure` signs in at the draft's tenant and reads the draft's subscription with the
//   delegated token (`ownership-check.ts`); any answer but 200 fails with the provider's error code.
// - An answer that the tenant requires admin consent (`consent_required`, or `access_denied` or
//   `invalid_grant` with an `AADSTS65001`, `AADSTS65004`, `AADSTS90094`, or `AADSTS90008`
//   description) fails with the reason and the admin consent link of the tenant.
// - `tokenFor` redeems the refresh token for a token of another scope, such as the Azure Monitor
//   metrics scope, and hands back a rotated refresh token as a renewal (design choice 9).
//
// The ARM scope and the authority host follow the Cloud_Connection's endpoint, so a sovereign cloud
// signs in at its own authority (`azureEndpoint`). `AzureCloudSignInFlowOptions` can replace the
// authority host and the ARM endpoint, so tests point the flow at a fake authorization server.
// Nothing here logs; a failure reason carries the provider's message only, never a token or a
// secret.
import {
  createHash,
  createPrivateKey,
  randomBytes,
  randomUUID,
  sign,
  X509Certificate,
} from "node:crypto";
import type { ProviderId } from "@rackwalk/contract";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import type {
  CloudSignInContext,
  CloudSignInFlow,
  CloudSignInStep,
} from "../../auth/cloud-identity/flow.js";
import type { VaultRenewal, VaultScopedToken } from "../../auth/cloud-identity/vault.js";
import type { ResolvedEntraApp } from "../../config/load-config.js";
import type { SecretValue } from "../../config/secrets.js";
import { SYSTEM_TIMERS } from "../runtime.js";
import { azureEndpoint } from "./client.js";
import { entraAdminConsentUrl } from "./entra-app.js";
import { AzureArmError, azureOperationClient } from "./operation-client.js";
import { AZURE_SUBSCRIPTIONS_API_VERSION, checkAzureOwnership } from "./ownership-check.js";
import { permitsAllReads } from "./read-permissions.js";
import { AZURE_CLOUD_SIGN_IN } from "./registration.js";

/** The scopes that the flow asks for beside the ARM scope. */
const SIGN_IN_SCOPES = ["offline_access", "openid", "profile"] as const;

/** A tenant identifier or domain: it goes into the authority path, so nothing else passes. */
const TENANT = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

/** A subscription identifier: it goes into an ARM path, so nothing else passes. */
const SUBSCRIPTION = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** The authority of a `setup-azure` sign-in, which knows no tenant yet. */
const ORGANIZATIONS = "organizations";

/** The `client_assertion_type` of a client assertion (RFC 7523). */
const CLIENT_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

/** How long a client assertion is valid, in seconds. */
const ASSERTION_LIFETIME_SECONDS = 600;

/** The Entra ID error descriptions that mean the tenant requires admin consent. */
const ADMIN_CONSENT_CODES = /AADSTS(?:65001|65004|90094|90008)\b/;

/** The ARM access token of an Azure Cloud_Identity. */
export interface AzureArmAccessToken {
  readonly token: string;
  /** When the token expires, in epoch milliseconds. */
  readonly expiresAt: number;
  /** The ARM endpoint that the token reaches. */
  readonly endpoint: string;
}

/** What renewing an Azure Cloud_Identity needs beside the tenant and the client. */
interface AzureRenewal {
  readonly refreshToken: string;
  /** The client secret of the Entra app registration, where it uses one. */
  readonly clientSecret?: SecretValue;
  /** Present where the client is the Rackwalk_Entra_App, which authenticates with its credential. */
  readonly viaEntraApp?: true;
}

/** What the credentials of an Azure Cloud_Identity carry. */
export interface AzureCloudIdentity {
  readonly authorityHost: string;
  readonly tenantId: string;
  readonly clientId: string;
  /** The ARM scope that the tokens were issued for. */
  readonly scope: string;
  readonly accessToken: AzureArmAccessToken;
  /** Present where Entra ID issued a refresh token. */
  readonly renewal?: AzureRenewal;
}

/** The credentials of an Azure Cloud_Identity; they print as `[redacted]` like every other. */
export class AzureCloudCredentials extends CloudCredentials<AzureCloudIdentity> {}

/** The ARM access token that Azure credentials carry, or none for other credentials. */
export function azureAccessTokenOf(credentials: CloudCredentials): AzureArmAccessToken | undefined {
  return credentials instanceof AzureCloudCredentials
    ? credentials.reveal().accessToken
    : undefined;
}

/**
 * The Cloud_Identity name of the User whom the token claims name: the display name with the
 * sign-in name, or whichever of them is present, or the object identifier.
 */
export function azureIdentityName(claims: Readonly<Record<string, unknown>>): string | undefined {
  const text = (name: string): string | undefined => {
    const value = claims[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  const username =
    text("preferred_username") ?? text("upn") ?? text("unique_name") ?? text("email");
  const displayName = text("name");
  if (username !== undefined && displayName !== undefined && displayName !== username) {
    return `${displayName} (${username})`;
  }
  return username ?? displayName ?? text("oid");
}

/**
 * Whether Entra ID answered that the tenant requires admin consent (design choice 13):
 * `consent_required`, or `access_denied` or `invalid_grant` with an `AADSTS65001`, `AADSTS65004`,
 * `AADSTS90094`, or `AADSTS90008` description.
 */
export function requiresAdminConsent(
  error: string | undefined,
  description: string | undefined,
): boolean {
  if (error === "consent_required") return true;
  return (
    (error === "access_denied" || error === "invalid_grant") &&
    ADMIN_CONSENT_CODES.test(description ?? "")
  );
}

export interface AzureCloudSignInFlowOptions {
  /**
   * Replaces the Entra ID authority host, such as `https://login.microsoftonline.com`, which
   * otherwise follows the Cloud_Connection's endpoint.
   */
  readonly authorityHost?: string;
  /**
   * Replaces the ARM endpoint of the subscription and permission reads of `setup-azure` and
   * `verify-azure`, which otherwise is the Cloud_Connection's endpoint. The ARM scope still follows
   * the Cloud_Connection's endpoint.
   */
  readonly armEndpoint?: string;
  /**
   * The Rackwalk_Entra_App, where the Backend_Configuration names one (design choice 13): every
   * Azure Cloud_Sign_In then runs through it.
   */
  readonly entraApp?: ResolvedEntraApp | undefined;
  /** The clock for token expiry, in epoch milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

/** The settings that the flow runs with. */
interface AzureSignInSettings {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret?: SecretValue;
  /** Whether the client is the Rackwalk_Entra_App. */
  readonly viaEntraApp: boolean;
  /** The subscription that a `verify-azure` sign-in reads. */
  readonly subscriptionId?: string;
}

/** The flow's state after `begin`. */
interface BegunState {
  readonly stage: "begun";
  readonly authorityHost: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly scope: string;
  readonly armEndpoint: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}

/** What `begin` adds to the state of a sign-in through the Rackwalk_Entra_App. */
interface EntraAppBegunState extends BegunState {
  readonly viaEntraApp: true;
  /** The ARM endpoint of the subscription reads. */
  readonly readEndpoint: string;
  /** The authority host of the admin consent link. */
  readonly consentHost: string;
  readonly subscriptionId?: string;
}

/** The state of a `setup-azure` sign-in while the User chooses a subscription. */
interface ChoosingSubscriptionState {
  readonly stage: "choosing-subscription";
  readonly credentials: AzureCloudCredentials;
  readonly identityName: string;
  readonly renewable: boolean;
  readonly readEndpoint: string;
  readonly subscriptionIds: readonly string[];
}

/** The fields of a token endpoint answer that the flow reads. */
interface TokenAnswer {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly refreshToken?: string;
  readonly idToken?: string;
}

/** A refused or failed token request: the reason, with Entra ID's error and description. */
interface TokenFailure {
  readonly failed: string;
  readonly error?: string;
  readonly description?: string;
}

const MISSING_STATE_REASON =
  "The Azure sign-in lost its progress. Close the window and start the sign-in again.";

/** A text option of the Cloud_Sign_In settings, where it is a non-empty string. */
function textOption(ctx: CloudSignInContext, name: string): string | undefined {
  const value = ctx.settings.options[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function settingsOf(
  ctx: CloudSignInContext,
  entraApp: ResolvedEntraApp | undefined,
): AzureSignInSettings | string {
  if (entraApp === undefined) {
    const { tenantId, clientId } = ctx.settings.options;
    if (typeof tenantId !== "string" || !TENANT.test(tenantId)) {
      return "The Cloud_Connection names no Microsoft Entra tenant for the Azure sign-in.";
    }
    if (typeof clientId !== "string" || clientId.trim() === "") {
      return "The Cloud_Connection names no Microsoft Entra app registration for the Azure sign-in.";
    }
    const clientSecret = ctx.settings.credentials.clientSecret;
    return clientSecret === undefined
      ? { tenantId, clientId, viaEntraApp: false }
      : { tenantId, clientId, clientSecret, viaEntraApp: false };
  }
  const base = { clientId: entraApp.clientId, viaEntraApp: true } as const;
  if (ctx.purpose === "setup-azure") return { ...base, tenantId: ORGANIZATIONS };
  const tenantId =
    ctx.purpose === "verify-azure"
      ? (ctx.draft?.tenantId ?? textOption(ctx, "tenantId"))
      : textOption(ctx, "tenantId");
  if (tenantId === undefined || !TENANT.test(tenantId)) {
    return "The Cloud_Connection names no Microsoft Entra tenant for the Azure sign-in.";
  }
  if (ctx.purpose !== "verify-azure") return { ...base, tenantId };
  const subscriptionId = ctx.draft?.subscriptionId ?? textOption(ctx, "subscriptionId");
  if (subscriptionId === undefined || !SUBSCRIPTION.test(subscriptionId)) {
    return "The Cloud_Connection names no Azure subscription to verify.";
  }
  return { ...base, tenantId, subscriptionId };
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function isBegun(value: unknown): value is BegunState {
  return (
    typeof value === "object" && value !== null && (value as { stage?: unknown }).stage === "begun"
  );
}

function isEntraAppBegun(value: BegunState): value is EntraAppBegunState {
  return (value as Partial<EntraAppBegunState>).viaEntraApp === true;
}

function isChoosingSubscription(value: unknown): value is ChoosingSubscriptionState {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { stage?: unknown }).stage === "choosing-subscription"
  );
}

function requestScope(armScope: string): string {
  return [armScope, ...SIGN_IN_SCOPES].join(" ");
}

function tokenEndpoint(authorityHost: string, tenantId: string): string {
  return `${authorityHost}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
}

/** The claims of a JWT, or none where it is no JWT. */
function claimsOf(jwt: string | undefined): Record<string, unknown> | undefined {
  const payload = jwt?.split(".")[1];
  if (payload === undefined || payload === "") return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof claims === "object" && claims !== null && !Array.isArray(claims)
      ? (claims as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The `tid` claim of the access token, else of the ID token. */
function tenantOf(tokens: TokenAnswer): string | undefined {
  for (const jwt of [tokens.accessToken, tokens.idToken]) {
    const tid = claimsOf(jwt)?.tid;
    if (typeof tid === "string" && TENANT.test(tid)) return tid;
  }
  return undefined;
}

/**
 * A client assertion (RFC 7523) of `clientId` for `audience`, signed RS256 with the private key
 * of `pem`, which holds the certificate and its private key; `x5t` is the certificate's SHA-1
 * thumbprint, as Entra ID expects. Undefined where the PEM holds no certificate or key.
 */
function clientAssertion(
  pem: string,
  clientId: string,
  audience: string,
  nowMs: number,
): string | undefined {
  const certificate = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)?.[0];
  const key =
    /-----BEGIN ((?:RSA |EC |ENCRYPTED )?)PRIVATE KEY-----[\s\S]+?-----END \1PRIVATE KEY-----/.exec(
      pem,
    )?.[0];
  if (certificate === undefined || key === undefined) return undefined;
  try {
    const x5t = createHash("sha1").update(new X509Certificate(certificate).raw).digest("base64url");
    const seconds = Math.floor(nowMs / 1000);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const signed = `${encode({ alg: "RS256", typ: "JWT", x5t })}.${encode({
      aud: audience,
      iss: clientId,
      sub: clientId,
      jti: randomUUID(),
      iat: seconds,
      nbf: seconds,
      exp: seconds + ASSERTION_LIFETIME_SECONDS,
    })}`;
    const signature = sign("sha256", Buffer.from(signed), createPrivateKey(key));
    return `${signed}.${signature.toString("base64url")}`;
  } catch {
    return undefined;
  }
}

/** Posts a grant to the token endpoint; answers the tokens or a failure. */
async function redeem(
  endpoint: string,
  form: Readonly<Record<string, string>>,
  action: string,
): Promise<TokenAnswer | TokenFailure> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { accept: "application/json" },
      body: new URLSearchParams(form),
    });
    body = await response.json().catch(() => undefined);
  } catch {
    return { failed: `${action} failed: Microsoft Entra ID could not be reached.` };
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const description = record.error_description;
    const error = record.error;
    const text =
      typeof description === "string" && description !== ""
        ? description
        : typeof error === "string" && error !== ""
          ? error
          : `HTTP ${response.status}`;
    return {
      failed: `${action} failed at Microsoft Entra ID: ${text}`,
      ...(typeof error === "string" && error !== "" ? { error } : {}),
      ...(typeof description === "string" && description !== "" ? { description } : {}),
    };
  }
  const accessToken = record.access_token;
  if (typeof accessToken !== "string" || accessToken === "") {
    return { failed: "Microsoft Entra ID answered without an access token." };
  }
  const expiresIn = Number(record.expires_in);
  const refreshToken = record.refresh_token;
  const idToken = record.id_token;
  return {
    accessToken,
    expiresInSeconds: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 0,
    ...(typeof refreshToken === "string" && refreshToken !== "" ? { refreshToken } : {}),
    ...(typeof idToken === "string" && idToken !== "" ? { idToken } : {}),
  };
}

function isFailure(answer: TokenAnswer | TokenFailure): answer is TokenFailure {
  return "failed" in answer;
}

/** One subscription that the signed-in User sees. */
interface ListedSubscription {
  readonly subscriptionId: string;
  readonly displayName: string;
}

/**
 * The subscriptions that the delegated token sees (`GET /subscriptions`, paged through
 * `nextLink`), or a failure reason. A `nextLink` of another origin is not followed.
 */
async function listSubscriptions(
  readEndpoint: string,
  accessToken: string,
): Promise<ListedSubscription[] | string> {
  const origin = new URL(readEndpoint).origin;
  const subscriptions: ListedSubscription[] = [];
  let next: string | undefined =
    `${readEndpoint}/subscriptions?api-version=${AZURE_SUBSCRIPTIONS_API_VERSION}`;
  while (next !== undefined) {
    if (new URL(next).origin !== origin) {
      return "Azure Resource Manager answered the subscription list with a link to another host.";
    }
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(next, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      body = await response.json().catch(() => undefined);
    } catch {
      return "Listing the Azure subscriptions failed: Azure Resource Manager could not be reached.";
    }
    const record = (typeof body === "object" && body !== null ? body : {}) as {
      value?: unknown;
      nextLink?: unknown;
      error?: { code?: unknown };
    };
    if (!response.ok) {
      const code = record.error?.code;
      return `Listing the Azure subscriptions failed at Azure Resource Manager: ${
        typeof code === "string" && code !== "" ? code : `HTTP ${response.status}`
      }`;
    }
    for (const item of Array.isArray(record.value) ? record.value : []) {
      const { subscriptionId, displayName } = (item ?? {}) as {
        subscriptionId?: unknown;
        displayName?: unknown;
      };
      if (typeof subscriptionId !== "string" || !SUBSCRIPTION.test(subscriptionId)) continue;
      subscriptions.push({
        subscriptionId,
        displayName:
          typeof displayName === "string" && displayName.trim() !== ""
            ? displayName.trim()
            : subscriptionId,
      });
    }
    next =
      typeof record.nextLink === "string" && record.nextLink !== "" ? record.nextLink : undefined;
  }
  return subscriptions;
}

/**
 * Creates the Azure Cloud_Sign_In flow; `options.entraApp` runs it through the
 * Rackwalk_Entra_App, and `options.authorityHost` and `options.armEndpoint` point it elsewhere.
 */
export function createAzureCloudSignInFlow(
  options: AzureCloudSignInFlowOptions = {},
): CloudSignInFlow {
  const now = options.now ?? Date.now;
  const authorityOverride = options.authorityHost?.replace(/\/+$/, "");
  const armOverride = options.armEndpoint?.replace(/\/+$/, "");
  const entraApp = options.entraApp;

  /**
   * The token endpoint fields by which the Rackwalk_Entra_App authenticates at `endpoint`: its
   * client secret or a client assertion. A string where the certificate cannot sign.
   */
  function entraAppAuth(endpoint: string): Record<string, string> | string {
    if (entraApp === undefined) return {};
    const given = entraApp.credential;
    if (given.kind === "client-secret") return { client_secret: given.secret.reveal() };
    const assertion = clientAssertion(given.pem.reveal(), entraApp.clientId, endpoint, now());
    return assertion === undefined
      ? "The certificate of Rackwalk's Microsoft Entra app holds no usable certificate and private key."
      : { client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: assertion };
  }

  /** The failed step of an answer that the tenant requires admin consent. */
  function consentFailed(consentHost: string, tenantId: string, text: string): CloudSignInStep {
    return {
      kind: "failed",
      reason: `The Microsoft Entra tenant must give admin consent to Rackwalk's app first: ${text}`,
      adminConsentUrl: entraAdminConsentUrl(consentHost, tenantId, entraApp?.clientId ?? ""),
    };
  }

  function credentialsOf(
    base: Omit<AzureCloudIdentity, "accessToken" | "renewal">,
    armEndpoint: string,
    tokens: TokenAnswer,
    clientSecret: SecretValue | undefined,
    viaEntraApp = false,
  ): AzureCloudCredentials {
    const identity: AzureCloudIdentity = Object.freeze({
      ...base,
      accessToken: Object.freeze({
        token: tokens.accessToken,
        expiresAt: now() + tokens.expiresInSeconds * 1000,
        endpoint: armEndpoint,
      }),
      ...(tokens.refreshToken === undefined
        ? {}
        : {
            renewal: Object.freeze({
              refreshToken: tokens.refreshToken,
              ...(clientSecret === undefined ? {} : { clientSecret }),
              ...(viaEntraApp ? { viaEntraApp: true as const } : {}),
            }),
          }),
    });
    return new AzureCloudCredentials(identity);
  }

  /** The client authentication of a refresh token grant of `identity`. */
  function renewalAuth(
    identity: AzureCloudIdentity,
    renewal: AzureRenewal,
  ): Record<string, string> | string {
    if (renewal.viaEntraApp === true) {
      return entraAppAuth(tokenEndpoint(identity.authorityHost, identity.tenantId));
    }
    return renewal.clientSecret === undefined
      ? {}
      : { client_secret: renewal.clientSecret.reveal() };
  }

  /** The `setup-azure` step after the User chose a subscription: the permission check. */
  async function connectSubscription(
    state: ChoosingSubscriptionState,
    subscriptionId: string,
  ): Promise<CloudSignInStep> {
    const identity = state.credentials.reveal();
    let qualifies: boolean;
    try {
      const permissions = await azureOperationClient(state.credentials, {
        endpoint: state.readEndpoint,
        clock: { now },
        timers: SYSTEM_TIMERS,
      }).permissionsForResource(`/subscriptions/${subscriptionId}` as ProviderId);
      qualifies = permitsAllReads(permissions);
    } catch (error) {
      if (
        error instanceof AzureArmError &&
        (error.statusCode === 403 || error.statusCode === 404)
      ) {
        qualifies = false;
      } else {
        const code = error instanceof AzureArmError ? error.code : undefined;
        return failed(
          `Checking your permissions at the subscription ${subscriptionId} failed at Azure Resource Manager${
            code === undefined ? "." : `: ${code}`
          }`,
        );
      }
    }
    return {
      kind: "connected",
      identityName: state.identityName,
      credentials: state.credentials,
      expiresAt: identity.accessToken.expiresAt,
      renewable: state.renewable,
      selection: Object.freeze({ tenantId: identity.tenantId, subscriptionId, qualifies }),
    };
  }

  return Object.freeze({
    descriptor: AZURE_CLOUD_SIGN_IN,

    async begin(ctx: CloudSignInContext): Promise<CloudSignInStep> {
      const settings = settingsOf(ctx, entraApp);
      if (typeof settings === "string") return failed(settings);
      const arm = azureEndpoint(ctx.connection.endpoint);
      const authorityHost = authorityOverride ?? arm.authorityHost;
      const scope = requestScope(arm.scope);
      const codeVerifier = randomBytes(32).toString("base64url");
      const authorize = new URL(
        `${authorityHost}/${encodeURIComponent(settings.tenantId)}/oauth2/v2.0/authorize`,
      );
      authorize.searchParams.set("client_id", settings.clientId);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("response_mode", "query");
      authorize.searchParams.set("redirect_uri", ctx.callbackUrl);
      authorize.searchParams.set("scope", scope);
      authorize.searchParams.set("state", ctx.pendingId);
      authorize.searchParams.set("code_challenge_method", "S256");
      authorize.searchParams.set("code_challenge", pkceChallenge(codeVerifier));
      const begun: BegunState = {
        stage: "begun",
        authorityHost,
        tenantId: settings.tenantId,
        clientId: settings.clientId,
        scope,
        armEndpoint: arm.endpoint,
        redirectUri: ctx.callbackUrl,
        codeVerifier,
      };
      const flowState: BegunState = Object.freeze(
        settings.viaEntraApp
          ? ({
              ...begun,
              viaEntraApp: true,
              readEndpoint: armOverride ?? arm.endpoint,
              consentHost: arm.authorityHost,
              ...(settings.subscriptionId === undefined
                ? {}
                : { subscriptionId: settings.subscriptionId }),
            } satisfies EntraAppBegunState)
          : begun,
      );
      return { kind: "redirect", url: authorize.href, flowState };
    },

    async callback(
      ctx: CloudSignInContext,
      flowState: unknown,
      query: URLSearchParams,
    ): Promise<CloudSignInStep> {
      if (!isBegun(flowState)) return failed(MISSING_STATE_REASON);
      const viaApp = isEntraAppBegun(flowState) ? flowState : undefined;
      const error = query.get("error");
      if (error !== null) {
        const description = query.get("error_description");
        const text = description !== null && description !== "" ? description : error;
        if (viaApp !== undefined && requiresAdminConsent(error, description ?? undefined)) {
          return consentFailed(viaApp.consentHost, viaApp.tenantId, text);
        }
        return failed(`The sign-in at Microsoft Entra ID ended: ${text}`);
      }
      const code = query.get("code");
      if (code === null || code === "") {
        return failed("Microsoft Entra ID returned no authorization code.");
      }
      const endpoint = tokenEndpoint(flowState.authorityHost, flowState.tenantId);
      let clientAuth: Record<string, string>;
      let clientSecret: SecretValue | undefined;
      if (viaApp === undefined) {
        const settings = settingsOf(ctx, undefined);
        clientSecret = typeof settings === "string" ? undefined : settings.clientSecret;
        clientAuth = clientSecret === undefined ? {} : { client_secret: clientSecret.reveal() };
      } else {
        const auth = entraAppAuth(endpoint);
        if (typeof auth === "string") return failed(auth);
        clientAuth = auth;
      }
      const tokens = await redeem(
        endpoint,
        {
          client_id: flowState.clientId,
          grant_type: "authorization_code",
          code,
          redirect_uri: flowState.redirectUri,
          code_verifier: flowState.codeVerifier,
          scope: flowState.scope,
          ...clientAuth,
        },
        "Signing in",
      );
      if (isFailure(tokens)) {
        if (viaApp !== undefined && requiresAdminConsent(tokens.error, tokens.description)) {
          return consentFailed(
            viaApp.consentHost,
            viaApp.tenantId,
            tokens.description ?? tokens.error ?? tokens.failed,
          );
        }
        return failed(tokens.failed);
      }
      const identityName =
        azureIdentityName(claimsOf(tokens.idToken) ?? {}) ??
        azureIdentityName(claimsOf(tokens.accessToken) ?? {});
      if (identityName === undefined) {
        return failed("Microsoft Entra ID answered without naming the signed-in user.");
      }
      // A `setup-azure` sign-in at `organizations` takes its tenant from the token's `tid`.
      let tenantId = flowState.tenantId;
      if (viaApp !== undefined && ctx.purpose === "setup-azure") {
        const tid = tenantOf(tokens);
        if (tid === undefined) {
          return failed("Microsoft Entra ID answered without naming the tenant of the sign-in.");
        }
        tenantId = tid;
      }
      const credentials = credentialsOf(
        {
          authorityHost: flowState.authorityHost,
          tenantId,
          clientId: flowState.clientId,
          scope: flowState.scope,
        },
        flowState.armEndpoint,
        tokens,
        clientSecret,
        viaApp !== undefined,
      );
      const connected: CloudSignInStep = {
        kind: "connected",
        identityName,
        credentials,
        expiresAt: credentials.reveal().accessToken.expiresAt,
        renewable: tokens.refreshToken !== undefined,
      };
      if (viaApp === undefined) return connected;

      if (ctx.purpose === "setup-azure") {
        const subscriptions = await listSubscriptions(viaApp.readEndpoint, tokens.accessToken);
        if (typeof subscriptions === "string") return failed(subscriptions);
        if (subscriptions.length === 0) {
          return failed(`${identityName} sees no Azure subscription in the tenant ${tenantId}.`);
        }
        const state: ChoosingSubscriptionState = Object.freeze({
          stage: "choosing-subscription",
          credentials,
          identityName,
          renewable: tokens.refreshToken !== undefined,
          readEndpoint: viaApp.readEndpoint,
          subscriptionIds: Object.freeze(subscriptions.map((item) => item.subscriptionId)),
        });
        return {
          kind: "choose",
          choices: subscriptions.map((item) => ({
            id: item.subscriptionId,
            label:
              item.displayName === item.subscriptionId
                ? item.subscriptionId
                : `${item.displayName} (${item.subscriptionId})`,
          })),
          flowState: state,
        };
      }

      if (ctx.purpose === "verify-azure") {
        const subscriptionId = viaApp.subscriptionId;
        if (subscriptionId === undefined) return failed(MISSING_STATE_REASON);
        const check = await checkAzureOwnership({
          armEndpoint: viaApp.readEndpoint,
          subscriptionId,
          accessToken: tokens.accessToken,
        });
        if (check.outcome === "failed") {
          return {
            kind: "failed",
            reason: `${identityName} cannot read the Azure subscription ${subscriptionId}: Azure Resource Manager answered ${check.errorCode}.`,
            errorCode: check.errorCode,
            identityName,
          };
        }
      }
      return connected;
    },

    async choose(
      _ctx: CloudSignInContext,
      flowState: unknown,
      choiceId: string,
    ): Promise<CloudSignInStep> {
      if (!isChoosingSubscription(flowState)) return failed(MISSING_STATE_REASON);
      if (!flowState.subscriptionIds.includes(choiceId)) {
        return failed("The chosen subscription is not one that the sign-in sees.");
      }
      return connectSubscription(flowState, choiceId);
    },

    async renew(credentials: CloudCredentials): Promise<VaultRenewal> {
      if (!(credentials instanceof AzureCloudCredentials)) {
        return { outcome: "failed", reason: "The credentials are not those of an Azure sign-in." };
      }
      const identity = credentials.reveal();
      const renewal = identity.renewal;
      if (renewal === undefined) {
        return {
          outcome: "failed",
          reason: "Microsoft Entra ID issued no refresh token for this sign-in.",
        };
      }
      const auth = renewalAuth(identity, renewal);
      if (typeof auth === "string") return { outcome: "failed", reason: auth };
      const tokens = await redeem(
        tokenEndpoint(identity.authorityHost, identity.tenantId),
        {
          client_id: identity.clientId,
          grant_type: "refresh_token",
          refresh_token: renewal.refreshToken,
          scope: identity.scope,
          ...auth,
        },
        "Renewing the sign-in",
      );
      if (isFailure(tokens)) return { outcome: "failed", reason: tokens.failed };
      const renewed = credentialsOf(
        {
          authorityHost: identity.authorityHost,
          tenantId: identity.tenantId,
          clientId: identity.clientId,
          scope: identity.scope,
        },
        identity.accessToken.endpoint,
        // Entra ID may rotate the refresh token; keep the old one where it sends none.
        { ...tokens, refreshToken: tokens.refreshToken ?? renewal.refreshToken },
        renewal.clientSecret,
        renewal.viaEntraApp === true,
      );
      return {
        outcome: "ok",
        credentials: renewed,
        expiresAt: renewed.reveal().accessToken.expiresAt,
      };
    },

    async tokenFor(credentials: CloudCredentials, scope: string): Promise<VaultScopedToken> {
      if (!(credentials instanceof AzureCloudCredentials)) {
        return { outcome: "failed", reason: "The credentials are not those of an Azure sign-in." };
      }
      const identity = credentials.reveal();
      const renewal = identity.renewal;
      if (renewal === undefined) {
        return {
          outcome: "failed",
          reason: "Microsoft Entra ID issued no refresh token for this sign-in.",
        };
      }
      const auth = renewalAuth(identity, renewal);
      if (typeof auth === "string") return { outcome: "failed", reason: auth };
      const tokens = await redeem(
        tokenEndpoint(identity.authorityHost, identity.tenantId),
        {
          client_id: identity.clientId,
          grant_type: "refresh_token",
          refresh_token: renewal.refreshToken,
          scope: `${scope} offline_access`,
          ...auth,
        },
        "Getting a token",
      );
      if (isFailure(tokens)) {
        return {
          outcome: "failed",
          reason: tokens.failed,
          ...(tokens.error === undefined ? {} : { error: tokens.error }),
        };
      }
      const expiresAt = now() + tokens.expiresInSeconds * 1000;
      if (tokens.refreshToken === undefined || tokens.refreshToken === renewal.refreshToken) {
        return { outcome: "ok", token: tokens.accessToken, expiresAt };
      }
      // The ARM access token stays; only the refresh token is rotated.
      const rotated = new AzureCloudCredentials(
        Object.freeze({
          ...identity,
          renewal: Object.freeze({ ...renewal, refreshToken: tokens.refreshToken }),
        }),
      );
      return {
        outcome: "ok",
        token: tokens.accessToken,
        expiresAt,
        renewal: { credentials: rotated, expiresAt: identity.accessToken.expiresAt },
      };
    },
  });
}

function failed(reason: string): CloudSignInStep {
  return { kind: "failed", reason };
}

/** The Azure Cloud_Sign_In flow against the authority of each Cloud_Connection's cloud. */
export const AZURE_CLOUD_SIGN_IN_FLOW: CloudSignInFlow = createAzureCloudSignInFlow();
