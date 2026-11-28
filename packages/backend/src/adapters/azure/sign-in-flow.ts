// The Azure Cloud_Sign_In flow (administration design.md, design choices 11 and 18; Req 2.9).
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
// The settings come from `CloudSignInContext.settings` (`options.tenantId`, `options.clientId`,
// and the optional `credentials.clientSecret` of the Entra app registration), never from the read
// client. The ARM scope and the authority host follow the Cloud_Connection's endpoint, so a
// sovereign cloud signs in at its own authority (`azureEndpoint`). `AzureCloudSignInFlowOptions`
// can replace the authority host, so tests point the flow at a fake authorization server. Nothing
// here logs; a failure reason carries the provider's message only, never a token or a secret.
import { createHash, randomBytes } from "node:crypto";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import type {
  CloudSignInContext,
  CloudSignInFlow,
  CloudSignInStep,
} from "../../auth/cloud-identity/flow.js";
import type { VaultRenewal } from "../../auth/cloud-identity/vault.js";
import type { SecretValue } from "../../config/secrets.js";
import { azureEndpoint } from "./client.js";
import { AZURE_CLOUD_SIGN_IN } from "./registration.js";

/** The scopes that the flow asks for beside the ARM scope. */
const SIGN_IN_SCOPES = ["offline_access", "openid", "profile"] as const;

/** A tenant identifier or domain: it goes into the authority path, so nothing else passes. */
const TENANT = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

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

export interface AzureCloudSignInFlowOptions {
  /**
   * Replaces the Entra ID authority host, such as `https://login.microsoftonline.com`, which
   * otherwise follows the Cloud_Connection's endpoint.
   */
  readonly authorityHost?: string;
  /** The clock for token expiry, in epoch milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

/** The settings that the flow reads from `CloudSignInContext.settings`. */
interface AzureSignInSettings {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret?: SecretValue;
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

/** The fields of a token endpoint answer that the flow reads. */
interface TokenAnswer {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly refreshToken?: string;
  readonly idToken?: string;
}

const MISSING_STATE_REASON =
  "The Azure sign-in lost its progress. Close the window and start the sign-in again.";

function settingsOf(ctx: CloudSignInContext): AzureSignInSettings | string {
  const { tenantId, clientId } = ctx.settings.options;
  if (typeof tenantId !== "string" || !TENANT.test(tenantId)) {
    return "The Cloud_Connection names no Microsoft Entra tenant for the Azure sign-in.";
  }
  if (typeof clientId !== "string" || clientId.trim() === "") {
    return "The Cloud_Connection names no Microsoft Entra app registration for the Azure sign-in.";
  }
  const clientSecret = ctx.settings.credentials["clientSecret"];
  return clientSecret === undefined ? { tenantId, clientId } : { tenantId, clientId, clientSecret };
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function isBegun(value: unknown): value is BegunState {
  return (
    typeof value === "object" && value !== null && (value as { stage?: unknown }).stage === "begun"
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

/** Posts a grant to the token endpoint; answers the tokens or a failure reason. */
async function redeem(
  endpoint: string,
  form: Readonly<Record<string, string>>,
  action: string,
): Promise<TokenAnswer | string> {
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
    return `${action} failed: Microsoft Entra ID could not be reached.`;
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const description = record["error_description"];
    const error = record["error"];
    const text =
      typeof description === "string" && description !== ""
        ? description
        : typeof error === "string" && error !== ""
          ? error
          : `HTTP ${response.status}`;
    return `${action} failed at Microsoft Entra ID: ${text}`;
  }
  const accessToken = record["access_token"];
  if (typeof accessToken !== "string" || accessToken === "") {
    return "Microsoft Entra ID answered without an access token.";
  }
  const expiresIn = Number(record["expires_in"]);
  const refreshToken = record["refresh_token"];
  const idToken = record["id_token"];
  return {
    accessToken,
    expiresInSeconds: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 0,
    ...(typeof refreshToken === "string" && refreshToken !== "" ? { refreshToken } : {}),
    ...(typeof idToken === "string" && idToken !== "" ? { idToken } : {}),
  };
}

/** Creates the Azure Cloud_Sign_In flow; `options.authorityHost` points it at another authority. */
export function createAzureCloudSignInFlow(
  options: AzureCloudSignInFlowOptions = {},
): CloudSignInFlow {
  const now = options.now ?? Date.now;
  const authorityOverride = options.authorityHost?.replace(/\/+$/, "");

  function credentialsOf(
    base: Omit<AzureCloudIdentity, "accessToken" | "renewal">,
    armEndpoint: string,
    tokens: TokenAnswer,
    clientSecret: SecretValue | undefined,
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
            }),
          }),
    });
    return new AzureCloudCredentials(identity);
  }

  return Object.freeze({
    descriptor: AZURE_CLOUD_SIGN_IN,

    async begin(ctx: CloudSignInContext): Promise<CloudSignInStep> {
      const settings = settingsOf(ctx);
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
      const flowState: BegunState = Object.freeze({
        stage: "begun",
        authorityHost,
        tenantId: settings.tenantId,
        clientId: settings.clientId,
        scope,
        armEndpoint: arm.endpoint,
        redirectUri: ctx.callbackUrl,
        codeVerifier,
      });
      return { kind: "redirect", url: authorize.href, flowState };
    },

    async callback(
      ctx: CloudSignInContext,
      flowState: unknown,
      query: URLSearchParams,
    ): Promise<CloudSignInStep> {
      if (!isBegun(flowState)) return failed(MISSING_STATE_REASON);
      const error = query.get("error");
      if (error !== null) {
        const description = query.get("error_description");
        return failed(
          `The sign-in at Microsoft Entra ID ended: ${description !== null && description !== "" ? description : error}`,
        );
      }
      const code = query.get("code");
      if (code === null || code === "") {
        return failed("Microsoft Entra ID returned no authorization code.");
      }
      const settings = settingsOf(ctx);
      const clientSecret = typeof settings === "string" ? undefined : settings.clientSecret;
      const tokens = await redeem(
        tokenEndpoint(flowState.authorityHost, flowState.tenantId),
        {
          client_id: flowState.clientId,
          grant_type: "authorization_code",
          code,
          redirect_uri: flowState.redirectUri,
          code_verifier: flowState.codeVerifier,
          scope: flowState.scope,
          ...(clientSecret === undefined ? {} : { client_secret: clientSecret.reveal() }),
        },
        "Signing in",
      );
      if (typeof tokens === "string") return failed(tokens);
      const identityName =
        azureIdentityName(claimsOf(tokens.idToken) ?? {}) ??
        azureIdentityName(claimsOf(tokens.accessToken) ?? {});
      if (identityName === undefined) {
        return failed("Microsoft Entra ID answered without naming the signed-in user.");
      }
      const credentials = credentialsOf(
        {
          authorityHost: flowState.authorityHost,
          tenantId: flowState.tenantId,
          clientId: flowState.clientId,
          scope: flowState.scope,
        },
        flowState.armEndpoint,
        tokens,
        clientSecret,
      );
      return {
        kind: "connected",
        identityName,
        credentials,
        expiresAt: credentials.reveal().accessToken.expiresAt,
        renewable: tokens.refreshToken !== undefined,
      };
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
      const tokens = await redeem(
        tokenEndpoint(identity.authorityHost, identity.tenantId),
        {
          client_id: identity.clientId,
          grant_type: "refresh_token",
          refresh_token: renewal.refreshToken,
          scope: identity.scope,
          ...(renewal.clientSecret === undefined
            ? {}
            : { client_secret: renewal.clientSecret.reveal() }),
        },
        "Renewing the sign-in",
      );
      if (typeof tokens === "string") return { outcome: "failed", reason: tokens };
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
      );
      return {
        outcome: "ok",
        credentials: renewed,
        expiresAt: renewed.reveal().accessToken.expiresAt,
      };
    },
  });
}

function failed(reason: string): CloudSignInStep {
  return { kind: "failed", reason };
}

/** The Azure Cloud_Sign_In flow against the authority of each Cloud_Connection's cloud. */
export const AZURE_CLOUD_SIGN_IN_FLOW: CloudSignInFlow = createAzureCloudSignInFlow();
