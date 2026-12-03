// A fake authorization server for the AWS and Azure Cloud_Sign_In flows (administration
// design.md, design choices 10 and 11, and "Cloud_Sign_In flow with a fake provider"; tasks.md,
// task 8.1). It is an in-process `node:http` server on 127.0.0.1 that plays two providers:
//
// IAM Identity Center, in the wire format of `@aws-sdk/client-sso-oidc` and `@aws-sdk/client-sso`,
// so a flow can point those clients at `awsOidcEndpoint` and `awsPortalEndpoint`:
// - `POST {awsOidcEndpoint}/client/register` (OIDC `RegisterClient`): a public client with the
//   `authorization_code` grant and at least one redirect URI, else `InvalidClientMetadataException`.
// - `GET {awsOidcEndpoint}/authorize`: the browser step. It checks the registered client and
//   redirect URI (400 page otherwise) and PKCE `code_challenge_method=S256` (an `invalid_request`
//   redirect otherwise), then signs the User in and redirects to the redirect URI with a one-time
//   `code` and the `state`, or with `error=access_denied` while `config.denySignIn` is on.
// - `POST {awsOidcEndpoint}/token` (OIDC `CreateToken`): the `authorization_code` grant checks the
//   client secret, the code (unknown, used, or refused: `InvalidGrantException`), the redirect URI,
//   and the PKCE S256 `codeVerifier`; the `refresh_token` grant needs a client registered for it.
//   The answer has `accessToken`, `tokenType`, `expiresIn`, and a `refreshToken` where the client
//   registered the `refresh_token` grant and `config.aws.issueRefreshToken` is on. No `idToken`.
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
//   `oid`, `tid`); the access token's `aud` is `https://management.azure.com`.
//
// A test configures the server through the mutable `config` (roles per account, the User, token
// and credential lifetimes, the clock, and a denied sign-in) and through `refuseCode` and
// `refuseRefreshToken`, drives the browser step with `signIn(authorizationUrl)`, and asserts on
// `requests`, which records every request with its parsed query and body and the answered status.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** The scope that every Entra ID request of the Azure Cloud_Sign_In must hold. */
export const ARM_SCOPE = "https://management.azure.com/.default";

/** The audience of the Azure access tokens that the fake issues. */
export const ARM_AUDIENCE = "https://management.azure.com";

/** The operation that a recorded request was routed to. */
export type FakeOperation =
  | "aws-register-client"
  | "aws-authorize"
  | "aws-create-token"
  | "aws-list-account-roles"
  | "aws-get-role-credentials"
  | "azure-discovery"
  | "azure-authorize"
  | "azure-token"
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
}

/** The User who signs in at Entra ID. */
export interface FakeAzureUser {
  readonly oid: string;
  readonly name: string;
  readonly preferredUsername: string;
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
    accessTokenLifetimeSeconds: number;
    roleCredentialsLifetimeSeconds: number;
    issueRefreshToken: boolean;
  };
  readonly azure: {
    tenantId: string;
    user: FakeAzureUser;
    accessTokenLifetimeSeconds: number;
    issueRefreshToken: boolean;
  };
}

/** Overrides of the default configuration. */
export interface FakeAuthorizationServerOptions {
  readonly now?: () => number;
  readonly aws?: Partial<FakeAuthorizationServerConfig["aws"]>;
  readonly azure?: Partial<FakeAuthorizationServerConfig["azure"]>;
}

interface AwsClient {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUris: readonly string[];
  readonly grantTypes: readonly string[];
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
  readonly #azureCodes = new Map<string, PendingCode>();
  readonly #azureRefreshTokens = new Map<string, AzureRefreshToken>();
  readonly #refusedCodes = new Set<string>();
  readonly #refusedRefreshTokens = new Set<string>();

  private constructor(server: Server, config: FakeAuthorizationServerConfig) {
    this.#server = server;
    this.config = config;
    const address = server.address() as AddressInfo;
    this.#origin = `http://127.0.0.1:${address.port}`;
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
        accessTokenLifetimeSeconds: 3600,
        roleCredentialsLifetimeSeconds: 3600,
        issueRefreshToken: true,
        ...options.aws,
      },
      azure: {
        tenantId: "00000000-0000-4000-8000-00000000a2e1",
        user: {
          oid: "11111111-1111-4111-8111-111111111111",
          name: "Azure User",
          preferredUsername: "azure.user@example.test",
        },
        accessTokenLifetimeSeconds: 3600,
        issueRefreshToken: true,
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
    fake = new FakeAuthorizationServer(server, config);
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
    return `${this.#origin}${AZURE_PREFIX}`;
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
    if (method === "GET" && path === `${AWS_OIDC_PREFIX}/authorize`) {
      return ["aws-authorize", this.#awsAuthorize(params)];
    }
    if (method === "POST" && path === `${AWS_OIDC_PREFIX}/token`) {
      return ["aws-create-token", this.#awsCreateToken(body)];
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
        return [operation, this.#azureToken(body)];
      }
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
    if (!grantTypes.includes("authorization_code") || redirectUris.length === 0) {
      return awsError(
        400,
        "InvalidClientMetadataException",
        "invalid_client_metadata",
        "The authorization_code grant needs a redirect URI.",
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
      tokens["refreshToken"] = refreshToken;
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
    if (start + pageSize < roles.length) json["nextToken"] = String(start + pageSize);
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
    return (
      tenant === this.config.azure.tenantId || tenant === "organizations" || tenant === "common"
    );
  }

  #azureDiscovery(tenant: string): Answer {
    const base = `${this.azureAuthorityHost}/${tenant}`;
    return {
      status: 200,
      json: {
        issuer: `${this.azureAuthorityHost}/${this.config.azure.tenantId}/v2.0`,
        authorization_endpoint: `${base}/oauth2/v2.0/authorize`,
        token_endpoint: `${base}/oauth2/v2.0/token`,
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
    return this.#authorize(params, clientId, redirectUri, scope, this.#azureCodes, true);
  }

  #azureToken(body: Body): Answer {
    const clientId = stringField(body, "client_id") ?? "";
    const scope = stringField(body, "scope") ?? "";
    const grantType = stringField(body, "grant_type");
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
      return { status: 200, json: this.#azureTokens(clientId, scope) };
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
      if (!scopes(scope).includes(ARM_SCOPE)) {
        return entraError(400, "invalid_scope", `AADSTS70011: The scope must hold ${ARM_SCOPE}.`);
      }
      return { status: 200, json: this.#azureTokens(clientId, scope) };
    }
    return entraError(
      400,
      "unsupported_grant_type",
      "AADSTS70003: The grant type is not supported.",
    );
  }

  #azureTokens(clientId: string, scope: string): Record<string, unknown> {
    const { tenantId, user, accessTokenLifetimeSeconds: lifetime } = this.config.azure;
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
    const tokens: Record<string, unknown> = {
      token_type: "Bearer",
      scope: `${ARM_AUDIENCE}/user_impersonation`,
      expires_in: lifetime,
      ext_expires_in: lifetime,
      access_token: unsignedJwt({
        ...claims,
        aud: ARM_AUDIENCE,
        scp: "user_impersonation",
        jti: token("jti"),
      }),
      id_token: unsignedJwt({ ...claims, aud: clientId }),
    };
    if (this.config.azure.issueRefreshToken && scopes(scope).includes("offline_access")) {
      const refreshToken = token("azure-refresh");
      this.#azureRefreshTokens.set(refreshToken, { clientId });
      tokens["refresh_token"] = refreshToken;
    }
    return tokens;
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

function token(prefix: string): string {
  return `${prefix}-${randomBytes(18).toString("base64url")}`;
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
