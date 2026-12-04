// A fake authorization server for the AWS and Azure Cloud_Sign_In flows (administration
// design.md, design choices 10 and 11, and "Cloud_Sign_In flow with a fake provider"; tasks.md,
// task 8.1). It is an in-process `node:http` server on 127.0.0.1 that plays two providers:
//
// IAM Identity Center, in the wire format of `@aws-sdk/client-sso-oidc` and `@aws-sdk/client-sso`,
// so a flow can point those clients at `awsOidcEndpoint` and `awsPortalEndpoint`:
// - `POST {awsOidcEndpoint}/client/register` (OIDC `RegisterClient`): a public client with the
//   `authorization_code` grant and at least one redirect URI, or with the device-code grant
//   (`urn:ietf:params:oauth:grant-type:device_code`) and no redirect URI, else
//   `InvalidClientMetadataException`. As at IAM Identity Center, a public `authorization_code`
//   client whose redirect URIs are not all on the loopback interface (`127.0.0.0/8`, `[::1]`,
//   `localhost`) is refused with `InvalidRedirectUriException` and "Requested client type must use
//   loopback interface for redirect" (keyless-connections bugfix 1.1; decisions.md, regression
//   test 1).
// - `POST {awsOidcEndpoint}/device_authorization` (OIDC `StartDeviceAuthorization`): checks the
//   client, its secret, its device-code grant, and a `startUrl`, then answers `deviceCode`,
//   `userCode`, `verificationUri`, `verificationUriComplete`, `expiresIn`, and `interval`
//   (`config.aws.deviceExpiresInSeconds` and `config.aws.deviceIntervalSeconds`). A test plays the
//   User at the verification page through `approveDevice(userCode)` or `denyDevice(userCode)`
//   (keyless-connections design choice 1).
// - `GET {awsOidcEndpoint}/authorize`: the browser step. It checks the registered client and
//   redirect URI (400 page otherwise) and PKCE `code_challenge_method=S256` (an `invalid_request`
//   redirect otherwise), then signs the User in and redirects to the redirect URI with a one-time
//   `code` and the `state`, or with `error=access_denied` while `config.denySignIn` is on.
// - `POST {awsOidcEndpoint}/token` (OIDC `CreateToken`): the `authorization_code` grant checks the
//   client secret, the code (unknown, used, or refused: `InvalidGrantException`), the redirect URI,
//   and the PKCE S256 `codeVerifier`; the `refresh_token` grant needs a client registered for it.
//   The answer has `accessToken`, `tokenType`, `expiresIn`, and a `refreshToken` where the client
//   registered the `refresh_token` grant and `config.aws.issueRefreshToken` is on. No `idToken`.
//   The device-code grant answers, in this order: `SlowDownException` while
//   `config.aws.slowDowns` is above zero (each answer counts it down by one), an unknown or used
//   device code `InvalidGrantException`, a code past its `expiresIn` `ExpiredTokenException`, a
//   denied code `AccessDeniedException`, a code not yet approved `AuthorizationPendingException`,
//   and an approved code the tokens, once.
// - `GET {awsPortalEndpoint}/assignment/accounts` (SSO `ListAccounts`, paged by `max_result` and
//   `next_token` at most `config.aws.accountsPageSize` a page): the accounts of
//   `config.aws.rolesByAccount`, in order, named by `config.aws.accountNames`.
// - `GET {awsPortalEndpoint}/assignment/roles` (SSO `ListAccountRoles`, paged by `max_result` and
//   `next_token`) and `GET {awsPortalEndpoint}/federation/credentials` (SSO `GetRoleCredentials`),
//   both with the `x-amz-sso_bearer_token` header; a missing or expired access token answers
//   `UnauthorizedException`, a role the User does not hold `ResourceNotFoundException`.
//
// Microsoft Entra ID, with `azureAuthorityHost` in place of `https://login.microsoftonline.com`:
// - `GET {azureAuthorityHost}/{tenant}/v2.0/.well-known/openid-configuration`: the discovery
//   document. The tenant is `config.azure.tenantId`, `organizations`, or `common`.
// - `GET {azureAuthorityHost}/{tenant}/oauth2/v2.0/authorize`: checks `response_type=code`, PKCE
//   S256, and that `scope` holds `https://management.azure.com/.default` (`invalid_scope`
//   otherwise), then redirects with a one-time `code` and the `state`.
// - `POST {azureAuthorityHost}/{tenant}/oauth2/v2.0/token` (form-encoded): the
//   `authorization_code` grant checks the code, the client, the redirect URI, the PKCE S256
//   `code_verifier`, and the ARM scope; the `refresh_token` grant checks the refresh token and the
//   ARM scope. As at Entra ID, a `refresh_token` comes back only where `scope` holds
//   `offline_access` (and `config.azure.issueRefreshToken` is on). `id_token` and `access_token`
//   are unsigned JWTs whose claims carry the configured User (`name`, `preferred_username`, `upn`,
//   `oid`, `tid`); the access token's `aud` is `https://management.azure.com`. The `tid` is the
//   tenant of the path, or `config.azure.tenantId` at `organizations` and `common`.
// - Admin consent (keyless-connections design choice 13): while `config.azure.requireAdminConsent`
//   is on, the authorize endpoint redirects with `error=consent_required` (or `access_denied`, by
//   `config.azure.adminConsentError`) and an `AADSTS65001` description, and the `refresh_token`
//   grant answers `invalid_grant` with an `AADSTS65001` description.
// - The `client_credentials` grant of a Rackwalk_Entra_App (design choice 12) at a specific tenant:
//   the app of `config.azure.apps` authenticates with its `clientSecret` or with a client assertion
//   (`client_assertion_type` `urn:ietf:params:oauth:client-assertion-type:jwt-bearer`, a JWT whose
//   `iss` and `sub` are the client ID, whose `aud` is the token endpoint, and, where the app names a
//   `certificatePem`, whose RS256 or PS256 signature that certificate verifies); a wrong secret or
//   assertion answers `invalid_client` (`AADSTS7000215`), and an unknown app or a tenant outside
//   `config.azure.consentedTenants` `unauthorized_client` (`AADSTS700016`). The access token's
//   `aud` is ARM, its `tid` the tenant, and its `oid` the app's service principal; no refresh token.
// - The Azure Monitor metrics token (design choice 9): the `refresh_token` grant with the scope
//   `https://metrics.monitor.azure.com/.default` issues an access token of that audience while
//   `config.azure.issueMetricsToken` is on, and answers `invalid_resource` (`AADSTS500011`)
//   otherwise.
//
// Azure Resource Manager, with `armEndpoint` in place of `https://management.azure.com`; every
// request needs an `api-version` (`MissingApiVersionParameter`) and a bearer ARM token that the fake
// issued and that has not expired (401 `InvalidAuthenticationToken`); a token of another tenant than
// the subscription's answers 401 `InvalidAuthenticationTokenTenant`:
// - `GET {armEndpoint}/subscriptions` (paged through `nextLink`, `config.azure.subscriptionsPageSize`
//   a page): the subscriptions of `config.azure.subscriptions` in the token's tenant whose access is
//   200.
// - `GET {armEndpoint}/subscriptions/<id>`: 200 with the subscription, 403 `AuthorizationFailed`, or
//   404 `SubscriptionNotFound`, by `config.azure.subscriptionAccess` (default: 200 for a listed
//   subscription, 404 otherwise).
// - `GET {armEndpoint}/subscriptions/<id>/providers/Microsoft.Authorization/permissions`: the
//   access check above, then `config.azure.permissions[id]` (default one entry with `*`).
//
// A test configures the server through the mutable `config` (roles per account, the User, token
// and credential lifetimes, the clock, and a denied sign-in) and through `refuseCode` and
// `refuseRefreshToken`, drives the browser step with `signIn(authorizationUrl)`, and asserts on
// `requests`, which records every request with its parsed query and body and the answered status.
import {
  createHash,
  constants as cryptoConstants,
  randomBytes,
  verify as verifySignature,
  X509Certificate,
} from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** The scope that every Entra ID request of the Azure Cloud_Sign_In must hold. */
export const ARM_SCOPE = "https://management.azure.com/.default";

/** The audience of the Azure access tokens that the fake issues. */
export const ARM_AUDIENCE = "https://management.azure.com";

/** The audience of the Azure Monitor metrics tokens (keyless-connections design choice 9). */
export const METRICS_AUDIENCE = "https://metrics.monitor.azure.com";

/** The scope of a metrics token request. */
export const METRICS_SCOPE = `${METRICS_AUDIENCE}/.default`;

/** The `client_assertion_type` of a client assertion (RFC 7523). */
export const CLIENT_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

/** The description with which Entra ID answers that a tenant requires admin consent. */
export const ADMIN_CONSENT_DESCRIPTION =
  "AADSTS65001: The user or administrator has not consented to use the application. Send an interactive authorization request for this user and resource.";

/** The operation that a recorded request was routed to. */
export type FakeOperation =
  | "aws-register-client"
  | "aws-start-device-authorization"
  | "aws-authorize"
  | "aws-create-token"
  | "aws-list-accounts"
  | "aws-list-account-roles"
  | "aws-get-role-credentials"
  | "azure-discovery"
  | "azure-authorize"
  | "azure-token"
  | "arm-list-subscriptions"
  | "arm-get-subscription"
  | "arm-permissions"
  | "unknown";

/** One request that the fake received, with what it answered. */
export interface RecordedRequest {
  readonly operation: FakeOperation;
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  /** The JSON or form body, parsed; `undefined` for a request without a body. */
  readonly body: Readonly<Record<string, unknown>> | undefined;
  /** The HTTP status that the fake answered. */
  status: number;
  /** The JSON body that the fake answered; `undefined` for a redirect or a text answer. */
  answered?: unknown;
}

/** The User who signs in at Entra ID. */
export interface FakeAzureUser {
  readonly oid: string;
  readonly name: string;
  readonly preferredUsername: string;
}

/** A multi-tenant Entra app, such as the Rackwalk_Entra_App, for the `client_credentials` grant. */
export interface FakeEntraApp {
  /** The client secret; an app without one accepts no secret. */
  readonly clientSecret?: string;
  /** The PEM of the certificate whose key signs the app's client assertions. */
  readonly certificatePem?: string;
  /** The object ID of the app's service principal; default `sp-<clientId>`. */
  readonly servicePrincipalId?: string;
}

/** One subscription that the ARM stand-in holds. */
export interface FakeAzureSubscription {
  readonly subscriptionId: string;
  readonly displayName: string;
  /** The tenant of the subscription; default `config.azure.tenantId`. */
  readonly tenantId?: string;
}

/** One entry of a `Microsoft.Authorization/permissions` answer. */
export interface FakeAzurePermission {
  readonly actions: readonly string[];
  readonly notActions: readonly string[];
  readonly dataActions?: readonly string[];
  readonly notDataActions?: readonly string[];
}

/** The mutable configuration of the fake. Changes apply to the next request. */
export interface FakeAuthorizationServerConfig {
  /** The clock, in epoch milliseconds, for token and credential expiry. */
  now: () => number;
  /** While on, both authorize endpoints redirect with `error=access_denied`. */
  denySignIn: boolean;
  readonly aws: {
    /** The role names that the signed-in User holds in each account. */
    rolesByAccount: Record<string, readonly string[]>;
    /** The most roles that one `ListAccountRoles` page holds, whatever `max_result` asks. */
    rolesPageSize: number;
    /** The account names that `ListAccounts` gives; an account without one is `Account <id>`. */
    accountNames: Record<string, string>;
    /** The most accounts that one `ListAccounts` page holds, whatever `max_result` asks. */
    accountsPageSize: number;
    accessTokenLifetimeSeconds: number;
    roleCredentialsLifetimeSeconds: number;
    issueRefreshToken: boolean;
    /** The `expiresIn` of each device authorization, in seconds. */
    deviceExpiresInSeconds: number;
    /** The `interval` of each device authorization, in seconds. */
    deviceIntervalSeconds: number;
    /** The number of next device-code `CreateToken` requests answered with `SlowDownException`. */
    slowDowns: number;
  };
  readonly azure: {
    tenantId: string;
    user: FakeAzureUser;
    accessTokenLifetimeSeconds: number;
    issueRefreshToken: boolean;
    /** Further tenants that the fake knows, beside `tenantId` and `consentedTenants`. */
    otherTenants: string[];
    /** While on, the delegated grants answer that the tenant requires admin consent. */
    requireAdminConsent: boolean;
    /** The authorize error while `requireAdminConsent` is on. */
    adminConsentError: "consent_required" | "access_denied";
    /** The tenants in which the apps of `apps` have a service principal (admin consent given). */
    consentedTenants: string[];
    /** The apps that the `client_credentials` grant accepts, by client ID. */
    apps: Record<string, FakeEntraApp>;
    /** Whether the `refresh_token` grant issues Azure Monitor metrics tokens. */
    issueMetricsToken: boolean;
    /** The subscriptions of the ARM stand-in. */
    subscriptions: FakeAzureSubscription[];
    /** The most subscriptions that one `GET /subscriptions` page holds. */
    subscriptionsPageSize: number;
    /** The answer of `GET /subscriptions/<id>` and of its permissions, by subscription ID. */
    subscriptionAccess: Record<string, 200 | 403 | 404>;
    /** The `Microsoft.Authorization/permissions` answer at each subscription. */
    permissions: Record<string, readonly FakeAzurePermission[]>;
  };
}

/** Overrides of the default configuration. */
export interface FakeAuthorizationServerOptions {
  readonly now?: () => number;
  /**
   * The Entra ID authority host that the fake names in its discovery documents, token issuers,
   * and the expected audience of client assertions, in place of `{origin}/azure`. A test whose
   * client refuses an `http:` authority, as MSAL does under `@azure/identity`, names an `https:`
   * host here and sends `{host}/<path>` to `{origin}/azure/<path>` through its own HTTP client.
   */
  readonly azureAuthorityHost?: string;
  readonly aws?: Partial<FakeAuthorizationServerConfig["aws"]>;
  readonly azure?: Partial<FakeAuthorizationServerConfig["azure"]>;
}

interface AwsClient {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUris: readonly string[];
  readonly grantTypes: readonly string[];
}

interface AwsDeviceAuthorization {
  readonly clientId: string;
  readonly userCode: string;
  readonly expiresAt: number;
  status: "pending" | "approved" | "denied" | "used";
}

interface PendingCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly scope: string;
}

interface AwsAccessToken {
  readonly expiresAt: number;
}

interface AzureRefreshToken {
  readonly clientId: string;
  readonly tenantId: string;
}

interface AzureAccessToken {
  readonly audience: string;
  readonly tenantId: string;
  readonly expiresAt: number;
}

type Body = Record<string, unknown> | undefined;

interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly text?: string;
}

/** The ports that `fetch` refuses ("bad ports" of the Fetch standard). */
const FETCH_BAD_PORTS: ReadonlySet<number> = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

const AWS_OIDC_PREFIX = "/aws/oidc";
const AWS_PORTAL_PREFIX = "/aws/portal";
const AZURE_PREFIX = "/azure";
const ARM_PREFIX = "/arm";
const DEFAULT_AZURE_TENANT = "00000000-0000-4000-8000-00000000a2e1";

/** The grant type of the OAuth 2.0 device authorization grant (RFC 8628). */
export const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export class FakeAuthorizationServer {
  readonly config: FakeAuthorizationServerConfig;
  /** Every request that the fake received, in order. */
  readonly requests: RecordedRequest[] = [];

  readonly #server: Server;
  readonly #origin: string;
  readonly #awsClients = new Map<string, AwsClient>();
  readonly #awsCodes = new Map<string, PendingCode>();
  readonly #awsAccessTokens = new Map<string, AwsAccessToken>();
  readonly #awsRefreshTokens = new Map<string, string>(); // refresh token -> client id
  readonly #awsDevices = new Map<string, AwsDeviceAuthorization>(); // device code -> state
  readonly #awsUserCodes = new Map<string, string>(); // user code -> device code
  readonly #azureCodes = new Map<string, PendingCode>();
  readonly #azureRefreshTokens = new Map<string, AzureRefreshToken>();
  readonly #azureAccessTokens = new Map<string, AzureAccessToken>();
  readonly #refusedCodes = new Set<string>();
  readonly #refusedRefreshTokens = new Set<string>();

  readonly #azureAuthorityHost: string | undefined;

  private constructor(
    server: Server,
    config: FakeAuthorizationServerConfig,
    azureAuthorityHost: string | undefined,
  ) {
    this.#server = server;
    this.config = config;
    const address = server.address() as AddressInfo;
    this.#origin = `http://127.0.0.1:${address.port}`;
    this.#azureAuthorityHost = azureAuthorityHost?.replace(/\/+$/, "");
  }

  /** Starts the fake on a free port of 127.0.0.1. */
  static async start(
    options: FakeAuthorizationServerOptions = {},
  ): Promise<FakeAuthorizationServer> {
    const config: FakeAuthorizationServerConfig = {
      now: options.now ?? Date.now,
      denySignIn: false,
      aws: {
        rolesByAccount: {},
        rolesPageSize: 100,
        accountNames: {},
        accountsPageSize: 100,
        accessTokenLifetimeSeconds: 3600,
        roleCredentialsLifetimeSeconds: 3600,
        issueRefreshToken: true,
        deviceExpiresInSeconds: 600,
        deviceIntervalSeconds: 5,
        slowDowns: 0,
        ...options.aws,
      },
      azure: {
        tenantId: DEFAULT_AZURE_TENANT,
        user: {
          oid: "11111111-1111-4111-8111-111111111111",
          name: "Azure User",
          preferredUsername: "azure.user@example.test",
        },
        accessTokenLifetimeSeconds: 3600,
        issueRefreshToken: true,
        otherTenants: [],
        requireAdminConsent: false,
        adminConsentError: "consent_required",
        consentedTenants: [options.azure?.tenantId ?? DEFAULT_AZURE_TENANT],
        apps: {},
        issueMetricsToken: true,
        subscriptions: [],
        subscriptionsPageSize: 100,
        subscriptionAccess: {},
        permissions: {},
        ...options.azure,
      },
    };
    let fake: FakeAuthorizationServer | undefined;
    const server = createServer((request, response) => {
      if (fake === undefined) {
        response.writeHead(503).end();
        return;
      }
      void fake.#handle(request, response);
    });
    // `fetch` refuses the Fetch standard's bad ports, which the OS can hand out for port 0.
    for (;;) {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      if (!FETCH_BAD_PORTS.has((server.address() as AddressInfo).port)) break;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    fake = new FakeAuthorizationServer(server, config, options.azureAuthorityHost);
    return fake;
  }

  /** The origin of the fake, such as `http://127.0.0.1:50123`. */
  get origin(): string {
    return this.#origin;
  }

  /** The endpoint of the IAM Identity Center OIDC service (`@aws-sdk/client-sso-oidc`). */
  get awsOidcEndpoint(): string {
    return `${this.#origin}${AWS_OIDC_PREFIX}`;
  }

  /** The endpoint of the IAM Identity Center portal service (`@aws-sdk/client-sso`). */
  get awsPortalEndpoint(): string {
    return `${this.#origin}${AWS_PORTAL_PREFIX}`;
  }

  /** The Entra ID authority host, in place of `https://login.microsoftonline.com`. */
  get azureAuthorityHost(): string {
    return this.#azureAuthorityHost ?? `${this.#origin}${AZURE_PREFIX}`;
  }

  /** Where the fake serves Entra ID: `{origin}/azure`, whatever `azureAuthorityHost` names. */
  get azureServedHost(): string {
    return `${this.#origin}${AZURE_PREFIX}`;
  }

  /** The Azure Resource Manager endpoint, in place of `https://management.azure.com`. */
  get armEndpoint(): string {
    return `${this.#origin}${ARM_PREFIX}`;
  }

  /** The recorded requests of one operation. */
  requestsTo(operation: FakeOperation): RecordedRequest[] {
    return this.requests.filter((request) => request.operation === operation);
  }

  /** The token endpoint refuses `code` with `invalid_grant`, as for a revoked or expired code. */
  refuseCode(code: string): this {
    this.#refusedCodes.add(code);
    return this;
  }

  /** The token endpoint refuses `refreshToken` with `invalid_grant`. */
  refuseRefreshToken(refreshToken: string): this {
    this.#refusedRefreshTokens.add(refreshToken);
    return this;
  }

  /** Plays the User who approves `userCode` at the verification page of IAM Identity Center. */
  approveDevice(userCode: string): this {
    this.#settleDevice(userCode, "approved");
    return this;
  }

  /** Plays the User who denies `userCode` at the verification page of IAM Identity Center. */
  denyDevice(userCode: string): this {
    this.#settleDevice(userCode, "denied");
    return this;
  }

  #settleDevice(userCode: string, status: "approved" | "denied"): void {
    const device = this.#awsDevices.get(this.#awsUserCodes.get(userCode) ?? "");
    if (device === undefined) throw new Error(`The fake issued no user code ${userCode}.`);
    if (device.status === "pending") device.status = status;
  }

  /**
   * Plays the browser at the provider: GETs `authorizationUrl` without following the redirect
   * and returns the URL that the provider redirected to, the Rackwalk callback with the `code`
   * and `state`, or with an `error`. Throws when the provider answered no redirect.
   */
  async signIn(authorizationUrl: string): Promise<URL> {
    const response = await fetch(authorizationUrl, { redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status !== 302 || location === null) {
      throw new Error(
        `The fake provider answered ${response.status} without a redirect: ${await response.text()}`,
      );
    }
    return new URL(location);
  }

  /** Stops the fake and closes every open connection. */
  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      this.#server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.#origin);
    const method = request.method ?? "GET";
    const body = parseBody(await readBody(request), request.headers["content-type"]);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(", ") : value;
    }
    const query = Object.fromEntries(url.searchParams);
    const [operation, answer] = this.#route(method, url, headers, body);
    this.requests.push({
      operation,
      method,
      path: url.pathname,
      query,
      headers,
      body,
      status: answer.status,
      ...(answer.json === undefined ? {} : { answered: answer.json }),
    });
    const responseHeaders: Record<string, string> = { ...answer.headers };
    let payload = "";
    if (answer.json !== undefined) {
      responseHeaders["content-type"] = "application/json";
      payload = JSON.stringify(answer.json);
    } else if (answer.text !== undefined) {
      responseHeaders["content-type"] = "text/plain; charset=utf-8";
      payload = answer.text;
    }
    response.writeHead(answer.status, responseHeaders).end(payload);
  }

  #route(
    method: string,
    url: URL,
    headers: Readonly<Record<string, string>>,
    body: Body,
  ): [FakeOperation, Answer] {
    const path = url.pathname;
    const params = url.searchParams;
    if (method === "POST" && path === `${AWS_OIDC_PREFIX}/client/register`) {
      return ["aws-register-client", this.#awsRegisterClient(body)];
    }
    if (method === "POST" && path === `${AWS_OIDC_PREFIX}/device_authorization`) {
      return ["aws-start-device-authorization", this.#awsStartDeviceAuthorization(body)];
    }
    if (method === "GET" && path === `${AWS_OIDC_PREFIX}/authorize`) {
      return ["aws-authorize", this.#awsAuthorize(params)];
    }
    if (method === "POST" && path === `${AWS_OIDC_PREFIX}/token`) {
      return ["aws-create-token", this.#awsCreateToken(body)];
    }
    if (method === "GET" && path === `${AWS_PORTAL_PREFIX}/assignment/accounts`) {
      return ["aws-list-accounts", this.#awsListAccounts(params, headers)];
    }
    if (method === "GET" && path === `${AWS_PORTAL_PREFIX}/assignment/roles`) {
      return ["aws-list-account-roles", this.#awsListAccountRoles(params, headers)];
    }
    if (method === "GET" && path === `${AWS_PORTAL_PREFIX}/federation/credentials`) {
      return ["aws-get-role-credentials", this.#awsGetRoleCredentials(params, headers)];
    }
    const azure =
      /^\/azure\/([^/]+)\/(v2\.0\/\.well-known\/openid-configuration|oauth2\/v2\.0\/authorize|oauth2\/v2\.0\/token)$/.exec(
        path,
      );
    if (azure !== null) {
      const tenant = azure[1] ?? "";
      const endpoint = azure[2] ?? "";
      const operation: FakeOperation = endpoint.endsWith("openid-configuration")
        ? "azure-discovery"
        : endpoint.endsWith("authorize")
          ? "azure-authorize"
          : "azure-token";
      if (!this.#knownTenant(tenant)) {
        return [
          operation,
          entraError(400, "invalid_request", `AADSTS90002: Tenant '${tenant}' not found.`),
        ];
      }
      if (operation === "azure-discovery" && method === "GET") {
        return [operation, this.#azureDiscovery(tenant)];
      }
      if (operation === "azure-authorize" && method === "GET") {
        return [operation, this.#azureAuthorize(params)];
      }
      if (operation === "azure-token" && method === "POST") {
        return [operation, this.#azureToken(tenant, body)];
      }
    }
    if (method === "GET" && path.startsWith(`${ARM_PREFIX}/`)) {
      const arm = this.#armRoute(path.slice(ARM_PREFIX.length));
      if (arm !== undefined) return [arm, this.#arm(arm, path, params, headers)];
    }
    return ["unknown", { status: 404, text: `No fake endpoint for ${method} ${path}.` }];
  }

  // ---- IAM Identity Center -------------------------------------------------------------------

  #awsRegisterClient(body: Body): Answer {
    const clientName = stringField(body, "clientName");
    const clientType = stringField(body, "clientType");
    const grantTypes = stringList(body, "grantTypes");
    const redirectUris = stringList(body, "redirectUris");
    if (clientName === undefined || clientType !== "public") {
      return awsError(
        400,
        "InvalidClientMetadataException",
        "invalid_client_metadata",
        "The client must be a public client with a name.",
      );
    }
    const authorizationCode = grantTypes.includes("authorization_code");
    if (!authorizationCode && !grantTypes.includes(DEVICE_CODE_GRANT)) {
      return awsError(
        400,
        "InvalidClientMetadataException",
        "invalid_client_metadata",
        "The client needs the authorization_code or the device_code grant.",
      );
    }
    if (authorizationCode && redirectUris.length === 0) {
      return awsError(
        400,
        "InvalidClientMetadataException",
        "invalid_client_metadata",
        "The authorization_code grant needs a redirect URI.",
      );
    }
    if (!redirectUris.every(isLoopbackRedirect)) {
      return awsError(
        400,
        "InvalidRedirectUriException",
        "invalid_redirect_uri",
        "Requested client type must use loopback interface for redirect",
      );
    }
    const client: AwsClient = {
      clientId: token("aws-client"),
      clientSecret: token("aws-client-secret"),
      redirectUris,
      grantTypes,
    };
    this.#awsClients.set(client.clientId, client);
    const nowSeconds = Math.floor(this.config.now() / 1000);
    return {
      status: 200,
      json: {
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        clientIdIssuedAt: nowSeconds,
        clientSecretExpiresAt: nowSeconds + 90 * 24 * 3600,
        authorizationEndpoint: `${this.awsOidcEndpoint}/authorize`,
        tokenEndpoint: `${this.awsOidcEndpoint}/token`,
      },
    };
  }

  #awsStartDeviceAuthorization(body: Body): Answer {
    const client = this.#awsClients.get(stringField(body, "clientId") ?? "");
    if (client === undefined || stringField(body, "clientSecret") !== client.clientSecret) {
      return awsError(
        401,
        "InvalidClientException",
        "invalid_client",
        "The client is not registered or its secret is wrong.",
      );
    }
    if (!client.grantTypes.includes(DEVICE_CODE_GRANT)) {
      return awsError(
        400,
        "UnauthorizedClientException",
        "unauthorized_client",
        "The client is not registered for the device_code grant.",
      );
    }
    if ((stringField(body, "startUrl") ?? "") === "") {
      return awsError(
        400,
        "InvalidRequestException",
        "invalid_request",
        "The startUrl is missing.",
      );
    }
    const deviceCode = token("aws-device");
    const userCode = newUserCode();
    const { deviceExpiresInSeconds: expiresIn, deviceIntervalSeconds: interval } = this.config.aws;
    this.#awsDevices.set(deviceCode, {
      clientId: client.clientId,
      userCode,
      expiresAt: this.config.now() + expiresIn * 1000,
      status: "pending",
    });
    this.#awsUserCodes.set(userCode, deviceCode);
    const verificationUri = `${this.awsOidcEndpoint}/device`;
    return {
      status: 200,
      json: {
        deviceCode,
        userCode,
        verificationUri,
        verificationUriComplete: `${verificationUri}?user_code=${encodeURIComponent(userCode)}`,
        expiresIn,
        interval,
      },
    };
  }

  #awsDeviceToken(client: AwsClient, body: Body): Answer {
    if (this.config.aws.slowDowns > 0) {
      this.config.aws.slowDowns -= 1;
      return awsError(400, "SlowDownException", "slow_down", "Client is polling too fast.");
    }
    const device = this.#awsDevices.get(stringField(body, "deviceCode") ?? "");
    if (device === undefined || device.clientId !== client.clientId || device.status === "used") {
      return awsError(400, "InvalidGrantException", "invalid_grant", "The device code is invalid.");
    }
    if (this.config.now() >= device.expiresAt) {
      return awsError(400, "ExpiredTokenException", "expired_token", "The device code expired.");
    }
    if (device.status === "denied") {
      return awsError(400, "AccessDeniedException", "access_denied", "The User denied access.");
    }
    if (device.status === "pending") {
      return awsError(
        400,
        "AuthorizationPendingException",
        "authorization_pending",
        "The User has not approved the device yet.",
      );
    }
    device.status = "used";
    return { status: 200, json: this.#awsTokens(client) };
  }

  #awsAuthorize(params: URLSearchParams): Answer {
    const client = this.#awsClients.get(params.get("client_id") ?? "");
    const redirectUri = params.get("redirect_uri") ?? "";
    if (client === undefined || !client.redirectUris.includes(redirectUri)) {
      return { status: 400, text: "The client or the redirect URI is not registered." };
    }
    return this.#authorize(
      params,
      client.clientId,
      redirectUri,
      params.get("scopes") ?? "",
      this.#awsCodes,
      false,
    );
  }

  #awsCreateToken(body: Body): Answer {
    const client = this.#awsClients.get(stringField(body, "clientId") ?? "");
    if (client === undefined || stringField(body, "clientSecret") !== client.clientSecret) {
      return awsError(
        401,
        "InvalidClientException",
        "invalid_client",
        "The client is not registered or its secret is wrong.",
      );
    }
    const grantType = stringField(body, "grantType");
    if (grantType === undefined || !client.grantTypes.includes(grantType)) {
      return awsError(
        400,
        "UnauthorizedClientException",
        "unauthorized_client",
        "The client is not registered for this grant.",
      );
    }
    if (grantType === "authorization_code") {
      const code = stringField(body, "code") ?? "";
      const pending = this.#awsCodes.get(code);
      this.#awsCodes.delete(code);
      if (
        pending === undefined ||
        this.#refusedCodes.has(code) ||
        pending.clientId !== client.clientId ||
        pending.redirectUri !== stringField(body, "redirectUri") ||
        !pkceMatches(stringField(body, "codeVerifier"), pending.codeChallenge)
      ) {
        return awsError(
          400,
          "InvalidGrantException",
          "invalid_grant",
          "The authorization code is invalid.",
        );
      }
      return { status: 200, json: this.#awsTokens(client) };
    }
    if (grantType === DEVICE_CODE_GRANT) {
      return this.#awsDeviceToken(client, body);
    }
    if (grantType === "refresh_token") {
      const refreshToken = stringField(body, "refreshToken") ?? "";
      if (
        this.#awsRefreshTokens.get(refreshToken) !== client.clientId ||
        this.#refusedRefreshTokens.has(refreshToken)
      ) {
        return awsError(
          400,
          "InvalidGrantException",
          "invalid_grant",
          "The refresh token is invalid.",
        );
      }
      return { status: 200, json: this.#awsTokens(client) };
    }
    return awsError(
      400,
      "UnsupportedGrantTypeException",
      "unsupported_grant_type",
      "The grant type is not supported.",
    );
  }

  #awsTokens(client: AwsClient): Record<string, unknown> {
    const accessToken = token("aws-access");
    const lifetime = this.config.aws.accessTokenLifetimeSeconds;
    this.#awsAccessTokens.set(accessToken, { expiresAt: this.config.now() + lifetime * 1000 });
    const tokens: Record<string, unknown> = {
      accessToken,
      tokenType: "Bearer",
      expiresIn: lifetime,
    };
    if (this.config.aws.issueRefreshToken && client.grantTypes.includes("refresh_token")) {
      const refreshToken = token("aws-refresh");
      this.#awsRefreshTokens.set(refreshToken, client.clientId);
      tokens.refreshToken = refreshToken;
    }
    return tokens;
  }

  #awsBearerValid(headers: Readonly<Record<string, string>>): boolean {
    const record = this.#awsAccessTokens.get(headers["x-amz-sso_bearer_token"] ?? "");
    return record !== undefined && this.config.now() < record.expiresAt;
  }

  #awsListAccountRoles(params: URLSearchParams, headers: Readonly<Record<string, string>>): Answer {
    if (!this.#awsBearerValid(headers)) {
      return awsError(
        401,
        "UnauthorizedException",
        undefined,
        "Session token not found or invalid",
      );
    }
    const accountId = params.get("account_id") ?? "";
    const roles = this.config.aws.rolesByAccount[accountId] ?? [];
    const asked = Number(params.get("max_result") ?? Number.POSITIVE_INFINITY);
    const pageSize = Math.max(
      1,
      Math.min(
        this.config.aws.rolesPageSize,
        Number.isFinite(asked) ? asked : Number.POSITIVE_INFINITY,
      ),
    );
    const start = Number(params.get("next_token") ?? "0") || 0;
    const page = roles.slice(start, start + pageSize);
    const json: Record<string, unknown> = {
      roleList: page.map((roleName) => ({ roleName, accountId })),
    };
    if (start + pageSize < roles.length) json.nextToken = String(start + pageSize);
    return { status: 200, json };
  }

  #awsListAccounts(params: URLSearchParams, headers: Readonly<Record<string, string>>): Answer {
    if (!this.#awsBearerValid(headers)) {
      return awsError(
        401,
        "UnauthorizedException",
        undefined,
        "Session token not found or invalid",
      );
    }
    const accounts = Object.keys(this.config.aws.rolesByAccount);
    const asked = Number(params.get("max_result") ?? Number.POSITIVE_INFINITY);
    const pageSize = Math.max(
      1,
      Math.min(
        this.config.aws.accountsPageSize,
        Number.isFinite(asked) ? asked : Number.POSITIVE_INFINITY,
      ),
    );
    const start = Number(params.get("next_token") ?? "0") || 0;
    const json: Record<string, unknown> = {
      accountList: accounts.slice(start, start + pageSize).map((accountId) => ({
        accountId,
        accountName: this.config.aws.accountNames[accountId] ?? `Account ${accountId}`,
        emailAddress: `aws+${accountId}@example.test`,
      })),
    };
    if (start + pageSize < accounts.length) json.nextToken = String(start + pageSize);
    return { status: 200, json };
  }

  #awsGetRoleCredentials(
    params: URLSearchParams,
    headers: Readonly<Record<string, string>>,
  ): Answer {
    if (!this.#awsBearerValid(headers)) {
      return awsError(
        401,
        "UnauthorizedException",
        undefined,
        "Session token not found or invalid",
      );
    }
    const accountId = params.get("account_id") ?? "";
    const roleName = params.get("role_name") ?? "";
    if (!(this.config.aws.rolesByAccount[accountId] ?? []).includes(roleName)) {
      return awsError(404, "ResourceNotFoundException", undefined, "No access");
    }
    return {
      status: 200,
      json: {
        roleCredentials: {
          accessKeyId: token("ASIA").slice(0, 20).toUpperCase(),
          secretAccessKey: token("secret"),
          sessionToken: token("session"),
          expiration: this.config.now() + this.config.aws.roleCredentialsLifetimeSeconds * 1000,
        },
      },
    };
  }

  // ---- Microsoft Entra ID --------------------------------------------------------------------

  #knownTenant(tenant: string): boolean {
    const { tenantId, otherTenants, consentedTenants } = this.config.azure;
    return (
      tenant === tenantId ||
      tenant === "organizations" ||
      tenant === "common" ||
      otherTenants.includes(tenant) ||
      consentedTenants.includes(tenant)
    );
  }

  /** The tenant of the tokens issued at the authority `tenant`. */
  #tokenTenant(tenant: string): string {
    return tenant === "organizations" || tenant === "common" ? this.config.azure.tenantId : tenant;
  }

  #azureDiscovery(tenant: string): Answer {
    const base = `${this.azureAuthorityHost}/${tenant}`;
    return {
      status: 200,
      json: {
        issuer: `${this.azureAuthorityHost}/${this.config.azure.tenantId}/v2.0`,
        authorization_endpoint: `${base}/oauth2/v2.0/authorize`,
        token_endpoint: `${base}/oauth2/v2.0/token`,
        // MSAL refuses a discovery document without `jwks_uri`; the fake serves no keys there.
        jwks_uri: `${base}/discovery/v2.0/keys`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["openid", "profile", "email", "offline_access"],
      },
    };
  }

  #azureAuthorize(params: URLSearchParams): Answer {
    const clientId = params.get("client_id") ?? "";
    const redirectUri = params.get("redirect_uri") ?? "";
    if (clientId === "" || redirectUri === "") {
      return {
        status: 400,
        text: "AADSTS900144: The request needs a client_id and a redirect_uri.",
      };
    }
    if (params.get("response_type") !== "code") {
      return redirectWith(redirectUri, params.get("state"), {
        error: "unsupported_response_type",
        error_description: "Only response_type=code is supported.",
      });
    }
    const scope = params.get("scope") ?? "";
    if (!scopes(scope).includes(ARM_SCOPE)) {
      return redirectWith(redirectUri, params.get("state"), {
        error: "invalid_scope",
        error_description: `The scope must hold ${ARM_SCOPE}.`,
      });
    }
    if (this.config.azure.requireAdminConsent) {
      return redirectWith(redirectUri, params.get("state"), {
        error: this.config.azure.adminConsentError,
        error_description: ADMIN_CONSENT_DESCRIPTION,
      });
    }
    return this.#authorize(params, clientId, redirectUri, scope, this.#azureCodes, true);
  }

  #azureToken(tenant: string, body: Body): Answer {
    const clientId = stringField(body, "client_id") ?? "";
    const scope = stringField(body, "scope") ?? "";
    const grantType = stringField(body, "grant_type");
    const tokenTenant = this.#tokenTenant(tenant);
    if (grantType === "client_credentials") {
      return this.#azureClientCredentials(tenant, clientId, scope, body);
    }
    if (grantType === "authorization_code") {
      const code = stringField(body, "code") ?? "";
      const pending = this.#azureCodes.get(code);
      this.#azureCodes.delete(code);
      if (
        pending === undefined ||
        this.#refusedCodes.has(code) ||
        pending.clientId !== clientId ||
        pending.redirectUri !== stringField(body, "redirect_uri") ||
        !pkceMatches(stringField(body, "code_verifier"), pending.codeChallenge)
      ) {
        return entraError(
          400,
          "invalid_grant",
          "AADSTS70008: The provided authorization code is invalid.",
        );
      }
      if (!scopes(scope).includes(ARM_SCOPE)) {
        return entraError(400, "invalid_scope", `AADSTS70011: The scope must hold ${ARM_SCOPE}.`);
      }
      return { status: 200, json: this.#azureTokens(clientId, scope, tokenTenant, ARM_AUDIENCE) };
    }
    if (grantType === "refresh_token") {
      const refreshToken = stringField(body, "refresh_token") ?? "";
      const record = this.#azureRefreshTokens.get(refreshToken);
      if (
        record === undefined ||
        record.clientId !== clientId ||
        this.#refusedRefreshTokens.has(refreshToken)
      ) {
        return entraError(400, "invalid_grant", "AADSTS70000: The refresh token is invalid.");
      }
      if (this.config.azure.requireAdminConsent) {
        return entraError(400, "invalid_grant", ADMIN_CONSENT_DESCRIPTION);
      }
      if (scopes(scope).includes(METRICS_SCOPE)) {
        if (!this.config.azure.issueMetricsToken) {
          return entraError(
            400,
            "invalid_resource",
            `AADSTS500011: The resource principal named ${METRICS_AUDIENCE} was not found in the tenant named ${record.tenantId}.`,
          );
        }
        return {
          status: 200,
          json: this.#azureTokens(clientId, scope, record.tenantId, METRICS_AUDIENCE),
        };
      }
      if (!scopes(scope).includes(ARM_SCOPE)) {
        return entraError(400, "invalid_scope", `AADSTS70011: The scope must hold ${ARM_SCOPE}.`);
      }
      return { status: 200, json: this.#azureTokens(clientId, scope, tokenTenant, ARM_AUDIENCE) };
    }
    return entraError(
      400,
      "unsupported_grant_type",
      "AADSTS70003: The grant type is not supported.",
    );
  }

  #azureTokens(
    clientId: string,
    scope: string,
    tenantId: string,
    audience: string,
  ): Record<string, unknown> {
    const { user, accessTokenLifetimeSeconds: lifetime } = this.config.azure;
    const nowSeconds = Math.floor(this.config.now() / 1000);
    const claims = {
      iss: `${this.azureAuthorityHost}/${tenantId}/v2.0`,
      tid: tenantId,
      oid: user.oid,
      sub: user.oid,
      name: user.name,
      preferred_username: user.preferredUsername,
      upn: user.preferredUsername,
      iat: nowSeconds,
      nbf: nowSeconds,
      exp: nowSeconds + lifetime,
    };
    const accessToken = unsignedJwt({
      ...claims,
      aud: audience,
      scp: "user_impersonation",
      jti: token("jti"),
    });
    this.#azureAccessTokens.set(accessToken, {
      audience,
      tenantId,
      expiresAt: this.config.now() + lifetime * 1000,
    });
    const tokens: Record<string, unknown> = {
      token_type: "Bearer",
      scope: `${audience}/user_impersonation`,
      expires_in: lifetime,
      ext_expires_in: lifetime,
      access_token: accessToken,
      id_token: unsignedJwt({ ...claims, aud: clientId }),
    };
    if (this.config.azure.issueRefreshToken && scopes(scope).includes("offline_access")) {
      const refreshToken = token("azure-refresh");
      this.#azureRefreshTokens.set(refreshToken, { clientId, tenantId });
      tokens.refresh_token = refreshToken;
    }
    return tokens;
  }

  /** The `client_credentials` grant of an app of `config.azure.apps` at `tenant`. */
  #azureClientCredentials(tenant: string, clientId: string, scope: string, body: Body): Answer {
    if (tenant === "organizations" || tenant === "common") {
      return entraError(
        400,
        "invalid_request",
        `The client_credentials grant needs a tenant-specific authority, not '${tenant}'.`,
      );
    }
    const app = this.config.azure.apps[clientId];
    if (app === undefined || !this.config.azure.consentedTenants.includes(tenant)) {
      return entraError(
        400,
        "unauthorized_client",
        `AADSTS700016: Application with identifier '${clientId}' was not found in the directory '${tenant}'.`,
      );
    }
    const tokenEndpoint = `${this.azureAuthorityHost}/${tenant}/oauth2/v2.0/token`;
    const secret = stringField(body, "client_secret");
    const assertion = stringField(body, "client_assertion");
    const authenticated =
      secret !== undefined
        ? app.clientSecret !== undefined && secret === app.clientSecret
        : assertion !== undefined &&
          stringField(body, "client_assertion_type") === CLIENT_ASSERTION_TYPE &&
          this.#assertionValid(assertion, clientId, tokenEndpoint, app);
    if (!authenticated) {
      return entraError(
        401,
        "invalid_client",
        `AADSTS7000215: Invalid client secret or client assertion provided for '${clientId}'.`,
      );
    }
    const scopeList = scopes(scope);
    if (scopeList.length !== 1 || scopeList[0] !== ARM_SCOPE) {
      return entraError(
        400,
        "invalid_scope",
        `AADSTS1002012: The client_credentials grant needs the scope ${ARM_SCOPE}.`,
      );
    }
    const lifetime = this.config.azure.accessTokenLifetimeSeconds;
    const nowSeconds = Math.floor(this.config.now() / 1000);
    const servicePrincipalId = app.servicePrincipalId ?? `sp-${clientId}`;
    const accessToken = unsignedJwt({
      iss: `${this.azureAuthorityHost}/${tenant}/v2.0`,
      aud: ARM_AUDIENCE,
      tid: tenant,
      oid: servicePrincipalId,
      sub: servicePrincipalId,
      appid: clientId,
      idtyp: "app",
      iat: nowSeconds,
      nbf: nowSeconds,
      exp: nowSeconds + lifetime,
      jti: token("jti"),
    });
    this.#azureAccessTokens.set(accessToken, {
      audience: ARM_AUDIENCE,
      tenantId: tenant,
      expiresAt: this.config.now() + lifetime * 1000,
    });
    return {
      status: 200,
      json: {
        token_type: "Bearer",
        expires_in: lifetime,
        ext_expires_in: lifetime,
        access_token: accessToken,
      },
    };
  }

  /** Whether `assertion` is a client assertion of `clientId` for `tokenEndpoint`. */
  #assertionValid(
    assertion: string,
    clientId: string,
    tokenEndpoint: string,
    app: FakeEntraApp,
  ): boolean {
    const [headerPart, claimsPart, signaturePart] = assertion.split(".");
    if (headerPart === undefined || claimsPart === undefined || signaturePart === undefined) {
      return false;
    }
    let header: { alg?: unknown };
    let claims: { iss?: unknown; sub?: unknown; aud?: unknown; exp?: unknown };
    try {
      header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8")) as typeof header;
      claims = JSON.parse(Buffer.from(claimsPart, "base64url").toString("utf8")) as typeof claims;
    } catch {
      return false;
    }
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      claims.iss !== clientId ||
      claims.sub !== clientId ||
      !audiences.includes(tokenEndpoint) ||
      typeof claims.exp !== "number" ||
      claims.exp * 1000 <= this.config.now()
    ) {
      return false;
    }
    if (app.certificatePem === undefined) return true;
    const certificate = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(
      app.certificatePem,
    )?.[0];
    if (certificate === undefined) return false;
    const key = new X509Certificate(certificate).publicKey;
    const data = Buffer.from(`${headerPart}.${claimsPart}`);
    const signature = Buffer.from(signaturePart, "base64url");
    if (header.alg === "RS256") return verifySignature("sha256", data, key, signature);
    if (header.alg === "PS256") {
      return verifySignature(
        "sha256",
        data,
        {
          key,
          padding: cryptoConstants.RSA_PKCS1_PSS_PADDING,
          saltLength: cryptoConstants.RSA_PSS_SALTLEN_DIGEST,
        },
        signature,
      );
    }
    return false;
  }

  // ---- Azure Resource Manager ----------------------------------------------------------------

  #armRoute(path: string): FakeOperation | undefined {
    if (path === "/subscriptions") return "arm-list-subscriptions";
    if (/^\/subscriptions\/[^/]+$/.test(path)) return "arm-get-subscription";
    if (/^\/subscriptions\/[^/]+\/providers\/Microsoft\.Authorization\/permissions$/i.test(path)) {
      return "arm-permissions";
    }
    return undefined;
  }

  #arm(
    operation: FakeOperation,
    path: string,
    params: URLSearchParams,
    headers: Readonly<Record<string, string>>,
  ): Answer {
    if ((params.get("api-version") ?? "") === "") {
      return armError(
        400,
        "MissingApiVersionParameter",
        "The api-version query parameter (?api-version=) is required for all requests.",
      );
    }
    const bearer = /^Bearer (.+)$/i.exec(headers.authorization ?? "")?.[1] ?? "";
    const record = this.#azureAccessTokens.get(bearer);
    if (
      record === undefined ||
      record.audience !== ARM_AUDIENCE ||
      this.config.now() >= record.expiresAt
    ) {
      return armError(
        401,
        "InvalidAuthenticationToken",
        "The access token is invalid, expired, or not for Azure Resource Manager.",
      );
    }
    if (operation === "arm-list-subscriptions") return this.#armListSubscriptions(params, record);
    const subscriptionId = path.split("/")[3] ?? "";
    const subscription = this.config.azure.subscriptions.find(
      (candidate) => candidate.subscriptionId === subscriptionId,
    );
    if (subscription !== undefined && this.#subscriptionTenant(subscription) !== record.tenantId) {
      return armError(
        401,
        "InvalidAuthenticationTokenTenant",
        `The access token is from the wrong issuer. It must match the tenant of subscription '${subscriptionId}'.`,
      );
    }
    const access = this.#subscriptionAccess(subscriptionId);
    if (access === 404) {
      return armError(
        404,
        "SubscriptionNotFound",
        `The subscription '${subscriptionId}' could not be found.`,
      );
    }
    if (access === 403) {
      return armError(
        403,
        "AuthorizationFailed",
        `The client does not have authorization to perform action over scope '/subscriptions/${subscriptionId}'.`,
      );
    }
    if (operation === "arm-get-subscription") {
      // A 200 access without a listed subscription answers a subscription without a name.
      return {
        status: 200,
        json: this.#subscriptionJson(
          subscription ?? { subscriptionId, displayName: subscriptionId },
        ),
      };
    }
    const permissions = this.config.azure.permissions[subscriptionId] ?? [
      { actions: ["*"], notActions: [] },
    ];
    return {
      status: 200,
      json: {
        value: permissions.map((entry) => ({
          actions: [...entry.actions],
          notActions: [...entry.notActions],
          dataActions: [...(entry.dataActions ?? [])],
          notDataActions: [...(entry.notDataActions ?? [])],
        })),
      },
    };
  }

  #armListSubscriptions(params: URLSearchParams, record: AzureAccessToken): Answer {
    const visible = this.config.azure.subscriptions.filter(
      (subscription) =>
        this.#subscriptionTenant(subscription) === record.tenantId &&
        this.#subscriptionAccess(subscription.subscriptionId) === 200,
    );
    const pageSize = Math.max(1, this.config.azure.subscriptionsPageSize);
    const start = Number(params.get("$skiptoken") ?? "0") || 0;
    const json: Record<string, unknown> = {
      value: visible.slice(start, start + pageSize).map((item) => this.#subscriptionJson(item)),
    };
    if (start + pageSize < visible.length) {
      const next = new URL(`${this.armEndpoint}/subscriptions`);
      next.searchParams.set("api-version", params.get("api-version") ?? "");
      next.searchParams.set("$skiptoken", String(start + pageSize));
      json.nextLink = next.href;
    }
    return { status: 200, json };
  }

  #subscriptionTenant(subscription: FakeAzureSubscription): string {
    return subscription.tenantId ?? this.config.azure.tenantId;
  }

  #subscriptionAccess(subscriptionId: string): 200 | 403 | 404 {
    const configured = this.config.azure.subscriptionAccess[subscriptionId];
    if (configured !== undefined) return configured;
    return this.config.azure.subscriptions.some((item) => item.subscriptionId === subscriptionId)
      ? 200
      : 404;
  }

  #subscriptionJson(subscription: FakeAzureSubscription): Record<string, unknown> {
    return {
      id: `/subscriptions/${subscription.subscriptionId}`,
      subscriptionId: subscription.subscriptionId,
      tenantId: this.#subscriptionTenant(subscription),
      displayName: subscription.displayName,
      state: "Enabled",
    };
  }

  // ---- Shared --------------------------------------------------------------------------------

  /** The browser step after the client checks: PKCE S256, then a code or a denial. */
  #authorize(
    params: URLSearchParams,
    clientId: string,
    redirectUri: string,
    scope: string,
    codes: Map<string, PendingCode>,
    azure: boolean,
  ): Answer {
    const state = params.get("state");
    const codeChallenge = params.get("code_challenge") ?? "";
    if (params.get("code_challenge_method") !== "S256" || codeChallenge === "") {
      return redirectWith(redirectUri, state, {
        error: "invalid_request",
        error_description: azure
          ? "AADSTS501491: PKCE with code_challenge_method=S256 is required."
          : "PKCE with code_challenge_method=S256 is required.",
      });
    }
    if (this.config.denySignIn) {
      return redirectWith(redirectUri, state, {
        error: "access_denied",
        error_description: "The User declined the sign-in.",
      });
    }
    const code = token(azure ? "azure-code" : "aws-code");
    codes.set(code, { clientId, redirectUri, codeChallenge, scope });
    return redirectWith(redirectUri, state, { code });
  }
}

/**
 * Whether a redirect URI is on the loopback interface, as IAM Identity Center requires of a public
 * `authorization_code` client: a host in `127.0.0.0/8`, `[::1]`, or `localhost`.
 */
export function isLoopbackRedirect(uri: string): boolean {
  let host: string;
  try {
    host = new URL(uri).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host === "[::1]") return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return octets !== null && octets[1] === "127";
}

function token(prefix: string): string {
  return `${prefix}-${randomBytes(18).toString("base64url")}`;
}

/** A user code in the `XXXX-XXXX` form of IAM Identity Center, from letters without I and O. */
function newUserCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = randomBytes(8);
  const code = Array.from(bytes, (byte) => letters[byte % letters.length]).join("");
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function scopes(scope: string): string[] {
  return scope.split(/[\s,]+/).filter((part) => part !== "");
}

function pkceMatches(verifier: string | undefined, challenge: string): boolean {
  if (verifier === undefined || verifier === "") return false;
  return createHash("sha256").update(verifier).digest("base64url") === challenge;
}

function unsignedJwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none", typ: "JWT" })}.${part(claims)}.`;
}

function redirectWith(
  redirectUri: string,
  state: string | null,
  values: Readonly<Record<string, string>>,
): Answer {
  const target = new URL(redirectUri);
  for (const [name, value] of Object.entries(values)) target.searchParams.set(name, value);
  if (state !== null) target.searchParams.set("state", state);
  return { status: 302, headers: { location: target.href } };
}

/** An error in the restJson format that the AWS SDK clients read through `x-amzn-errortype`. */
function awsError(
  status: number,
  errorType: string,
  oauthError: string | undefined,
  description: string,
): Answer {
  return {
    status,
    headers: { "x-amzn-errortype": errorType },
    json:
      oauthError === undefined
        ? { message: description }
        : { error: oauthError, error_description: description },
  };
}

function entraError(status: number, error: string, description: string): Answer {
  return { status, json: { error, error_description: description, error_codes: [] } };
}

function armError(status: number, code: string, message: string): Answer {
  return { status, json: { error: { code, message } } };
}

function stringField(body: Body, name: string): string | undefined {
  const value = body?.[name];
  return typeof value === "string" ? value : undefined;
}

function stringList(body: Body, name: string): string[] {
  const value = body?.[name];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function parseBody(text: string, contentType: string | undefined): Body {
  if (text === "") return undefined;
  if (contentType?.includes("application/x-www-form-urlencoded") === true) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { text };
  }
}
