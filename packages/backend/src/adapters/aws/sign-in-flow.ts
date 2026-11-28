// The AWS Cloud_Sign_In flow (administration design.md, design choice 10; Req 2.9, 2.21, 2.22;
// decisions item 50).
//
// The User signs in at the account's IAM Identity Center through the OAuth 2.0
// authorization-code flow with PKCE, and enters no provider password, key, or token into Rackwalk:
// - `begin` registers a public client (OIDC `RegisterClient` with the `authorization_code` and
//   `refresh_token` grants and the Rackwalk callback as redirect URI) and redirects the popup to
//   the returned authorization endpoint with a PKCE S256 challenge and the pending identifier as
//   the OAuth `state`.
// - `callback` exchanges the code at the token endpoint (OIDC `CreateToken`) and lists the roles
//   that the User holds for the Cloud_Connection's account (SSO `ListAccountRoles`). One role
//   connects at once, several give a `choose` step, and none fails with a message (Req 2.22).
// - `choose` connects with the role that the User picked.
// Connecting mints the role's temporary credentials with SSO `GetRoleCredentials`. The
// Cloud_Identity name includes the role (Req 2.21). Where IAM Identity Center issued a refresh
// token, `renew` uses it to get a new access token and mint new role credentials without the User.
//
// The settings come from `CloudSignInContext.settings.options` (`region`, `issuerUrl`,
// `accountId`), never from the read client. The provider endpoints default to the SDK's endpoints
// for the Region and can be replaced through `AwsCloudSignInFlowOptions.endpoints`, so tests point
// the flow at a fake authorization server. Nothing here logs; a failure reason carries the
// provider's message only, never a token or a key.
import { createHash, randomBytes } from "node:crypto";
import { GetRoleCredentialsCommand, ListAccountRolesCommand, SSOClient } from "@aws-sdk/client-sso";
import {
  CreateTokenCommand,
  type CreateTokenCommandOutput,
  RegisterClientCommand,
  type RegisterClientCommandOutput,
  SSOOIDCClient,
} from "@aws-sdk/client-sso-oidc";
import type { CloudSignInDescriptor } from "@rackwalk/contract";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import type {
  CloudSignInContext,
  CloudSignInFlow,
  CloudSignInStep,
} from "../../auth/cloud-identity/flow.js";
import type { VaultRenewal } from "../../auth/cloud-identity/vault.js";

/** The Cloud_Sign_In of the AWS Production_Adapter. */
export const AWS_CLOUD_SIGN_IN: CloudSignInDescriptor = Object.freeze({
  method: "provider",
  displayName: "AWS IAM Identity Center",
});

/** The scope that lets the access token reach the SSO portal API (roles and credentials). */
export const AWS_SSO_ACCOUNT_ACCESS_SCOPE = "sso:account:access";

/** The name of the public client that the flow registers. */
const CLIENT_NAME = "Rackwalk";

/** The temporary credentials of the role of an AWS Cloud_Identity. */
export interface AwsRoleCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
  /** When the credentials expire, in epoch milliseconds. */
  readonly expiration: number;
}

/** What renewing an AWS Cloud_Identity needs: the registered client and the refresh token. */
interface AwsRenewal {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
}

/** What the credentials of an AWS Cloud_Identity carry. */
export interface AwsCloudIdentity {
  /** The IAM Identity Center Region. */
  readonly region: string;
  readonly accountId: string;
  readonly roleName: string;
  readonly roleCredentials: AwsRoleCredentials;
  /** Present where IAM Identity Center issued a refresh token. */
  readonly renewal?: AwsRenewal;
}

/** The credentials of an AWS Cloud_Identity; they print as `[redacted]` like every other. */
export class AwsCloudCredentials extends CloudCredentials<AwsCloudIdentity> {}

/** The role credentials that AWS credentials carry, or none for other credentials. */
export function awsRoleCredentialsOf(
  credentials: CloudCredentials,
): (AwsRoleCredentials & { readonly region: string }) | undefined {
  if (!(credentials instanceof AwsCloudCredentials)) return undefined;
  const identity = credentials.reveal();
  return { ...identity.roleCredentials, region: identity.region };
}

/** The Cloud_Identity name for a role of an account. */
export function awsIdentityName(roleName: string, accountId: string): string {
  return `${roleName} in AWS account ${accountId}`;
}

/** The message of a Cloud_Sign_In for an account in which the User holds no role (Req 2.22). */
export function noRoleReason(accountId: string): string {
  return `You hold no role for AWS account ${accountId} in IAM Identity Center.`;
}

export interface AwsCloudSignInFlowOptions {
  /**
   * Replaces the provider endpoints of every Region: `oidc` for IAM Identity Center OIDC
   * (`RegisterClient`, `CreateToken`, and the authorization endpoint where `RegisterClient` names
   * none) and `portal` for the SSO portal (`ListAccountRoles`, `GetRoleCredentials`).
   */
  readonly endpoints?: { readonly oidc?: string; readonly portal?: string };
}

/** The settings that the flow reads from `CloudSignInContext.settings.options`. */
interface AwsSignInSettings {
  readonly region: string;
  readonly accountId: string;
  readonly issuerUrl?: string;
}

/** The flow's state after `begin`. */
interface BegunState {
  readonly stage: "begun";
  readonly region: string;
  readonly accountId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}

/** The flow's state while the User chooses a role. */
interface ChoosingState {
  readonly stage: "choosing";
  readonly region: string;
  readonly accountId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly roleNames: readonly string[];
}

const MISSING_STATE_REASON =
  "The AWS sign-in lost its progress. Close the window and start the sign-in again.";

function settingsOf(ctx: CloudSignInContext): AwsSignInSettings | string {
  const { region, accountId, issuerUrl } = ctx.settings.options;
  if (typeof region !== "string" || region.trim() === "") {
    return "The Cloud_Connection names no IAM Identity Center Region for the AWS sign-in.";
  }
  if (typeof accountId !== "string" || !/^\d{12}$/.test(accountId)) {
    return "The Cloud_Connection names no AWS account for the AWS sign-in.";
  }
  return typeof issuerUrl === "string" && issuerUrl !== ""
    ? { region, accountId, issuerUrl }
    : { region, accountId };
}

/** The provider's message of a failed request, without anything the request carried. */
function providerReason(action: string, error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    const description = record["error_description"];
    const message = record["message"];
    const name = record["name"];
    const text =
      typeof description === "string" && description !== ""
        ? description
        : typeof message === "string" && message !== "" && message !== "UnknownError"
          ? message
          : typeof name === "string"
            ? name
            : "";
    if (text !== "") return `${action} failed at AWS IAM Identity Center: ${text}`;
  }
  return `${action} failed at AWS IAM Identity Center.`;
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function isBegun(value: unknown): value is BegunState {
  return (
    typeof value === "object" && value !== null && (value as { stage?: unknown }).stage === "begun"
  );
}

function isChoosing(value: unknown): value is ChoosingState {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { stage?: unknown }).stage === "choosing"
  );
}

/** Creates the AWS Cloud_Sign_In flow; `options.endpoints` points it at other provider endpoints. */
export function createAwsCloudSignInFlow(options: AwsCloudSignInFlowOptions = {}): CloudSignInFlow {
  const oidcEndpoint = options.endpoints?.oidc;
  const portalEndpoint = options.endpoints?.portal;

  async function withOidc<T>(region: string, run: (client: SSOOIDCClient) => Promise<T>) {
    const client = new SSOOIDCClient(
      oidcEndpoint === undefined ? { region } : { region, endpoint: oidcEndpoint },
    );
    try {
      return await run(client);
    } finally {
      client.destroy();
    }
  }

  async function withPortal<T>(region: string, run: (client: SSOClient) => Promise<T>) {
    const client = new SSOClient(
      portalEndpoint === undefined ? { region } : { region, endpoint: portalEndpoint },
    );
    try {
      return await run(client);
    } finally {
      client.destroy();
    }
  }

  async function listRoles(
    region: string,
    accountId: string,
    accessToken: string,
  ): Promise<string[]> {
    return withPortal(region, async (client) => {
      const roles: string[] = [];
      let nextToken: string | undefined;
      do {
        const page = await client.send(
          new ListAccountRolesCommand(
            nextToken === undefined
              ? { accessToken, accountId }
              : { accessToken, accountId, nextToken },
          ),
        );
        for (const role of page.roleList ?? []) {
          if (role.roleName !== undefined && !roles.includes(role.roleName)) {
            roles.push(role.roleName);
          }
        }
        nextToken = page.nextToken === "" ? undefined : page.nextToken;
      } while (nextToken !== undefined);
      return roles;
    });
  }

  async function mintRoleCredentials(
    region: string,
    accountId: string,
    roleName: string,
    accessToken: string,
  ): Promise<AwsRoleCredentials | string> {
    const answer = await withPortal(region, (client) =>
      client.send(new GetRoleCredentialsCommand({ accessToken, accountId, roleName })),
    );
    const credentials = answer.roleCredentials;
    if (
      credentials?.accessKeyId === undefined ||
      credentials.secretAccessKey === undefined ||
      credentials.sessionToken === undefined ||
      credentials.expiration === undefined
    ) {
      return "AWS IAM Identity Center answered without the credentials of the role.";
    }
    return Object.freeze({
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
      expiration: credentials.expiration,
    });
  }

  async function connect(state: Omit<ChoosingState, "stage" | "roleNames">, roleName: string) {
    let roleCredentials: AwsRoleCredentials | string;
    try {
      roleCredentials = await mintRoleCredentials(
        state.region,
        state.accountId,
        roleName,
        state.accessToken,
      );
    } catch (error) {
      return failed(providerReason("Getting the credentials of the role", error));
    }
    if (typeof roleCredentials === "string") return failed(roleCredentials);
    const identity: AwsCloudIdentity = Object.freeze({
      region: state.region,
      accountId: state.accountId,
      roleName,
      roleCredentials,
      ...(state.refreshToken === undefined
        ? {}
        : {
            renewal: Object.freeze({
              clientId: state.clientId,
              clientSecret: state.clientSecret,
              refreshToken: state.refreshToken,
            }),
          }),
    });
    const step: CloudSignInStep = {
      kind: "connected",
      identityName: awsIdentityName(roleName, state.accountId),
      credentials: new AwsCloudCredentials(identity),
      expiresAt: roleCredentials.expiration,
      renewable: state.refreshToken !== undefined,
    };
    return step;
  }

  return Object.freeze({
    descriptor: AWS_CLOUD_SIGN_IN,

    async begin(ctx: CloudSignInContext): Promise<CloudSignInStep> {
      const settings = settingsOf(ctx);
      if (typeof settings === "string") return failed(settings);
      let registered: RegisterClientCommandOutput;
      try {
        registered = await withOidc(settings.region, (client) =>
          client.send(
            new RegisterClientCommand({
              clientName: CLIENT_NAME,
              clientType: "public",
              scopes: [AWS_SSO_ACCOUNT_ACCESS_SCOPE],
              grantTypes: ["authorization_code", "refresh_token"],
              redirectUris: [ctx.callbackUrl],
              ...(settings.issuerUrl === undefined ? {} : { issuerUrl: settings.issuerUrl }),
            }),
          ),
        );
      } catch (error) {
        return failed(providerReason("Registering Rackwalk", error));
      }
      if (registered.clientId === undefined || registered.clientSecret === undefined) {
        return failed("AWS IAM Identity Center registered Rackwalk without a client.");
      }
      const codeVerifier = randomBytes(32).toString("base64url");
      const authorize = new URL(
        registered.authorizationEndpoint ??
          `${oidcEndpoint ?? `https://oidc.${settings.region}.amazonaws.com`}/authorize`,
      );
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("client_id", registered.clientId);
      authorize.searchParams.set("redirect_uri", ctx.callbackUrl);
      authorize.searchParams.set("state", ctx.pendingId);
      authorize.searchParams.set("code_challenge_method", "S256");
      authorize.searchParams.set("code_challenge", pkceChallenge(codeVerifier));
      authorize.searchParams.set("scopes", AWS_SSO_ACCOUNT_ACCESS_SCOPE);
      const flowState: BegunState = Object.freeze({
        stage: "begun",
        region: settings.region,
        accountId: settings.accountId,
        clientId: registered.clientId,
        clientSecret: registered.clientSecret,
        redirectUri: ctx.callbackUrl,
        codeVerifier,
      });
      return { kind: "redirect", url: authorize.href, flowState };
    },

    async callback(
      _ctx: CloudSignInContext,
      flowState: unknown,
      query: URLSearchParams,
    ): Promise<CloudSignInStep> {
      if (!isBegun(flowState)) return failed(MISSING_STATE_REASON);
      const error = query.get("error");
      if (error !== null) {
        const description = query.get("error_description");
        return failed(
          `The sign-in at AWS IAM Identity Center ended: ${description !== null && description !== "" ? description : error}`,
        );
      }
      const code = query.get("code");
      if (code === null || code === "") {
        return failed("AWS IAM Identity Center returned no authorization code.");
      }
      let tokens: CreateTokenCommandOutput;
      try {
        tokens = await withOidc(flowState.region, (client) =>
          client.send(
            new CreateTokenCommand({
              clientId: flowState.clientId,
              clientSecret: flowState.clientSecret,
              grantType: "authorization_code",
              code,
              redirectUri: flowState.redirectUri,
              codeVerifier: flowState.codeVerifier,
            }),
          ),
        );
      } catch (caught) {
        return failed(providerReason("Signing in", caught));
      }
      const accessToken = tokens.accessToken;
      if (accessToken === undefined) {
        return failed("AWS IAM Identity Center answered without an access token.");
      }
      const signedIn = {
        region: flowState.region,
        accountId: flowState.accountId,
        clientId: flowState.clientId,
        clientSecret: flowState.clientSecret,
        accessToken,
        ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
      };
      let roleNames: string[];
      try {
        roleNames = await listRoles(flowState.region, flowState.accountId, accessToken);
      } catch (caught) {
        return failed(providerReason("Listing your roles", caught));
      }
      const [only] = roleNames;
      if (only === undefined) return failed(noRoleReason(flowState.accountId));
      if (roleNames.length === 1) return connect(signedIn, only);
      const choosing: ChoosingState = Object.freeze({
        stage: "choosing",
        ...signedIn,
        roleNames: Object.freeze([...roleNames]),
      });
      return {
        kind: "choose",
        choices: roleNames.map((roleName) => ({
          id: roleName,
          label: awsIdentityName(roleName, flowState.accountId),
        })),
        flowState: choosing,
      };
    },

    async choose(
      _ctx: CloudSignInContext,
      flowState: unknown,
      choiceId: string,
    ): Promise<CloudSignInStep> {
      if (!isChoosing(flowState)) return failed(MISSING_STATE_REASON);
      if (!flowState.roleNames.includes(choiceId)) {
        return failed(`You hold no role ${choiceId} for AWS account ${flowState.accountId}.`);
      }
      return connect(flowState, choiceId);
    },

    async renew(credentials: CloudCredentials): Promise<VaultRenewal> {
      if (!(credentials instanceof AwsCloudCredentials)) {
        return { outcome: "failed", reason: "The credentials are not those of an AWS sign-in." };
      }
      const identity = credentials.reveal();
      const renewal = identity.renewal;
      if (renewal === undefined) {
        return {
          outcome: "failed",
          reason: "AWS IAM Identity Center issued no refresh token for this sign-in.",
        };
      }
      let tokens: CreateTokenCommandOutput;
      try {
        tokens = await withOidc(identity.region, (client) =>
          client.send(
            new CreateTokenCommand({
              clientId: renewal.clientId,
              clientSecret: renewal.clientSecret,
              grantType: "refresh_token",
              refreshToken: renewal.refreshToken,
            }),
          ),
        );
      } catch (error) {
        return { outcome: "failed", reason: providerReason("Renewing the sign-in", error) };
      }
      if (tokens.accessToken === undefined) {
        return {
          outcome: "failed",
          reason: "AWS IAM Identity Center answered without an access token.",
        };
      }
      let roleCredentials: AwsRoleCredentials | string;
      try {
        roleCredentials = await mintRoleCredentials(
          identity.region,
          identity.accountId,
          identity.roleName,
          tokens.accessToken,
        );
      } catch (error) {
        return {
          outcome: "failed",
          reason: providerReason("Getting the credentials of the role", error),
        };
      }
      if (typeof roleCredentials === "string")
        return { outcome: "failed", reason: roleCredentials };
      const renewed: AwsCloudIdentity = Object.freeze({
        ...identity,
        roleCredentials,
        renewal: Object.freeze({
          ...renewal,
          refreshToken: tokens.refreshToken ?? renewal.refreshToken,
        }),
      });
      return {
        outcome: "ok",
        credentials: new AwsCloudCredentials(renewed),
        expiresAt: roleCredentials.expiration,
      };
    },
  });
}

function failed(reason: string): CloudSignInStep {
  return { kind: "failed", reason };
}

/** The AWS Cloud_Sign_In flow against the provider's own endpoints. */
export const AWS_CLOUD_SIGN_IN_FLOW: CloudSignInFlow = createAwsCloudSignInFlow();
