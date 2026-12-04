// The AWS Cloud_Sign_In flow (administration design.md, design choice 10; Req 2.9, 2.21, 2.22;
// decisions item 50).
//
// The User signs in at the account's IAM Identity Center through the OAuth 2.0 device
// authorization grant (keyless-connections design choice 1), and enters no provider password,
// key, or token into Rackwalk:
// - `begin` registers a public client (OIDC `RegisterClient` with the device-code and
//   `refresh_token` grants and no redirect URI, which IAM Identity Center accepts on any
//   `publicUrl`), starts the device authorization (OIDC `StartDeviceAuthorization`), and answers a
//   `device` step with the verification URL that carries the user code.
// - `poll` asks for the token (OIDC `CreateToken` with the device-code grant). While the User has
//   not approved, it answers the same `device` step, with the interval raised by 5 seconds after
//   `SlowDownException`; a cancelled or expired approval fails. With the access token it lists the
//   roles that the User holds for the Cloud_Connection's account (SSO `ListAccountRoles`). One
//   role connects at once, several give a `choose` step, and none fails with a message (Req 2.22).
// - `callback` fails: no AWS step redirects back to Rackwalk.
// - `choose` connects with the role that the User picked.
// A `setup-aws` sign-in of a ConnectionDraft (keyless-connections design choice 5) knows no account
// yet: after the token it lists the User's accounts (SSO `ListAccounts`, paged) as a `choose`, then
// the roles of the chosen account as a second `choose`, and its `connected` step carries
// `selection: { accountId, roleName }`. In a `connect` sign-in of a Quick_Connect Cloud_Connection,
// the `choose` step labels the saved role "(reads this account for everyone)" (design choice 7).
// Connecting mints the role's temporary credentials with SSO `GetRoleCredentials`. The
// Cloud_Identity name includes the role (Req 2.21). Where IAM Identity Center issued a refresh
// token, `renew` uses it to get a new access token and mint new role credentials without the User.
//
// The settings come from `CloudSignInContext.settings.options` (`region`, `issuerUrl`,
// `accountId`), never from the read client. The provider endpoints default to the SDK's endpoints
// for the Region and can be replaced through `AwsCloudSignInFlowOptions.endpoints`, so tests point
// the flow at a fake authorization server. Nothing here logs; a failure reason carries the
// provider's message only, never a token or a key.
import {
  GetRoleCredentialsCommand,
  ListAccountRolesCommand,
  ListAccountsCommand,
  SSOClient,
} from "@aws-sdk/client-sso";
import {
  CreateTokenCommand,
  type CreateTokenCommandOutput,
  RegisterClientCommand,
  type RegisterClientCommandOutput,
  SSOOIDCClient,
  StartDeviceAuthorizationCommand,
  type StartDeviceAuthorizationCommandOutput,
} from "@aws-sdk/client-sso-oidc";
import type { CloudSignInDescriptor } from "@rackwalk/contract";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import type {
  CloudSignInContext,
  CloudSignInFlow,
  CloudSignInStep,
} from "../../auth/cloud-identity/flow.js";
import type { VaultRenewal } from "../../auth/cloud-identity/vault.js";
import { type Clock, SYSTEM_CLOCK } from "../runtime.js";

/** The Cloud_Sign_In of the AWS Production_Adapter. */
export const AWS_CLOUD_SIGN_IN: CloudSignInDescriptor = Object.freeze({
  method: "provider",
  displayName: "AWS IAM Identity Center",
});

/** The scope that lets the access token reach the SSO portal API (roles and credentials). */
export const AWS_SSO_ACCOUNT_ACCESS_SCOPE = "sso:account:access";

/** The name of the public client that the flow registers. */
const CLIENT_NAME = "Rackwalk";

/** The grant type of the OAuth 2.0 device authorization grant (RFC 8628). */
export const AWS_DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** How much a `SlowDownException` raises the polling interval (RFC 8628, section 3.5). */
export const AWS_SLOW_DOWN_STEP_MS = 5_000;

/** The polling interval where `StartDeviceAuthorization` names none (RFC 8628: 5 seconds). */
const DEFAULT_INTERVAL_SECONDS = 5;

/** The reason of a device approval that the User cancelled at IAM Identity Center. */
export const AWS_SIGN_IN_CANCELLED_REASON = "The sign-in at AWS IAM Identity Center was cancelled.";

/** The reason of a device approval that expired before the User approved it. */
export const AWS_SIGN_IN_EXPIRED_REASON =
  "The approval at AWS IAM Identity Center expired. Start the sign-in again.";

/** The reason of a `callback` of the AWS flow, whose steps never redirect back. */
const NO_CALLBACK_REASON =
  "The AWS sign-in does not return to Rackwalk. Close the window and start the sign-in again.";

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

/** The message of a `setup-aws` sign-in by a User who holds no AWS account in IAM Identity Center. */
export const AWS_NO_ACCOUNT_REASON = "You hold no AWS account in IAM Identity Center.";

/** What the `choose` step of a Quick_Connect Cloud_Connection adds to the label of its saved role. */
export const AWS_QUICK_CONNECT_ROLE_SUFFIX = "(reads this account for everyone)";

export interface AwsCloudSignInFlowOptions {
  /**
   * Replaces the provider endpoints of every Region: `oidc` for IAM Identity Center OIDC
   * (`RegisterClient`, `CreateToken`, and the authorization endpoint where `RegisterClient` names
   * none) and `portal` for the SSO portal (`ListAccountRoles`, `GetRoleCredentials`).
   */
  readonly endpoints?: { readonly oidc?: string; readonly portal?: string };
  /** The clock of the device approval's expiry; the system clock by default. */
  readonly clock?: Clock;
}

/** The settings that the flow reads from `CloudSignInContext.settings.options`. */
interface AwsSignInSettings {
  readonly region: string;
  /** Absent for a `setup-aws` sign-in, which finds the account after the token. */
  readonly accountId?: string;
  readonly issuerUrl?: string;
}

/**
 * The flow's state while the User approves the device: the registered client and the device code
 * never leave the backend, and the `device` step is repeated from the rest.
 */
interface DeviceState {
  readonly stage: "device";
  readonly region: string;
  /** Absent for a `setup-aws` sign-in. */
  readonly accountId?: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly deviceCode: string;
  readonly url: string;
  readonly userCode: string;
  readonly intervalMs: number;
  readonly expiresAt: number;
}

/** The fields of a provider error that a failure reason or the error mapping reads. */
interface ProviderErrorFields {
  readonly name?: unknown;
  readonly message?: unknown;
  readonly error?: unknown;
  readonly error_description?: unknown;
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

/** The state of a `setup-aws` sign-in while the User chooses an account. */
interface ChoosingAccountState {
  readonly stage: "choosing-account";
  readonly region: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly accountIds: readonly string[];
}

/** What the flow keeps after the access token, before it knows the account. */
type SignedIn = Omit<ChoosingAccountState, "stage" | "accountIds">;

const MISSING_STATE_REASON =
  "The AWS sign-in lost its progress. Close the window and start the sign-in again.";

function settingsOf(ctx: CloudSignInContext): AwsSignInSettings | string {
  if (ctx.purpose === "setup-aws") {
    const region = ctx.draft?.region ?? ctx.settings.options.region;
    const issuerUrl = ctx.draft?.issuerUrl ?? ctx.settings.options.issuerUrl;
    if (typeof region !== "string" || region.trim() === "") {
      return "The Cloud_Connection names no IAM Identity Center Region for the AWS sign-in.";
    }
    return typeof issuerUrl === "string" && issuerUrl !== "" ? { region, issuerUrl } : { region };
  }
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
    const record = error as ProviderErrorFields;
    const description = record.error_description;
    const message = record.message;
    const name = record.name;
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

/** The OAuth error codes of RFC 8628 by the exception names of IAM Identity Center. */
const DEVICE_ERROR_CODES: Readonly<Record<string, string>> = Object.freeze({
  AuthorizationPendingException: "authorization_pending",
  SlowDownException: "slow_down",
  AccessDeniedException: "access_denied",
  ExpiredTokenException: "expired_token",
});

/** The RFC 8628 error code of a failed device-code `CreateToken`, or none for another error. */
function deviceErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { name, error: code } = error as ProviderErrorFields;
  if (typeof name === "string") {
    const mapped = DEVICE_ERROR_CODES[name];
    if (mapped !== undefined) return mapped;
  }
  return typeof code === "string" && Object.values(DEVICE_ERROR_CODES).includes(code)
    ? code
    : undefined;
}

function isDevice(value: unknown): value is DeviceState {
  return (
    typeof value === "object" && value !== null && (value as { stage?: unknown }).stage === "device"
  );
}

function deviceStep(state: DeviceState): CloudSignInStep {
  return {
    kind: "device",
    url: state.url,
    userCode: state.userCode,
    intervalMs: state.intervalMs,
    expiresAt: state.expiresAt,
    flowState: state,
  };
}

function isChoosing(value: unknown): value is ChoosingState {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { stage?: unknown }).stage === "choosing"
  );
}

function isChoosingAccount(value: unknown): value is ChoosingAccountState {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { stage?: unknown }).stage === "choosing-account"
  );
}

/**
 * The label of a role in a `choose` step. In a `connect` sign-in of a Quick_Connect
 * Cloud_Connection, the saved role, the one that reads the account, says so (design choice 7).
 */
function roleLabel(ctx: CloudSignInContext, roleName: string, accountId: string): string {
  const label = awsIdentityName(roleName, accountId);
  return ctx.purpose === "connect" &&
    ctx.connection.connectionKind === "quick-connect" &&
    ctx.settings.options.roleName === roleName
    ? `${label} ${AWS_QUICK_CONNECT_ROLE_SUFFIX}`
    : label;
}

/** Creates the AWS Cloud_Sign_In flow; `options.endpoints` points it at other provider endpoints. */
export function createAwsCloudSignInFlow(options: AwsCloudSignInFlowOptions = {}): CloudSignInFlow {
  const oidcEndpoint = options.endpoints?.oidc;
  const portalEndpoint = options.endpoints?.portal;
  const clock = options.clock ?? SYSTEM_CLOCK;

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

  /** The accounts that the User can reach, with their names where IAM Identity Center has one. */
  async function listAccounts(
    region: string,
    accessToken: string,
  ): Promise<{ accountId: string; label: string }[]> {
    return withPortal(region, async (client) => {
      const accounts: { accountId: string; label: string }[] = [];
      let nextToken: string | undefined;
      do {
        const page = await client.send(
          new ListAccountsCommand(
            nextToken === undefined ? { accessToken } : { accessToken, nextToken },
          ),
        );
        for (const account of page.accountList ?? []) {
          const accountId = account.accountId;
          if (accountId === undefined || accounts.some((a) => a.accountId === accountId)) continue;
          const name = account.accountName;
          accounts.push({
            accountId,
            label:
              name === undefined || name === ""
                ? `AWS account ${accountId}`
                : `${name} (AWS account ${accountId})`,
          });
        }
        nextToken = page.nextToken === "" ? undefined : page.nextToken;
      } while (nextToken !== undefined);
      return accounts;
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

  async function connect(
    ctx: CloudSignInContext,
    state: Omit<ChoosingState, "stage" | "roleNames">,
    roleName: string,
  ): Promise<CloudSignInStep> {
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
      ...(ctx.purpose === "setup-aws"
        ? { selection: Object.freeze({ accountId: state.accountId, roleName }) }
        : {}),
    };
    return step;
  }

  /** Lists the roles of the account, then connects with the only one or lets the User choose. */
  async function rolesOf(
    ctx: CloudSignInContext,
    signedIn: SignedIn,
    accountId: string,
  ): Promise<CloudSignInStep> {
    let roleNames: string[];
    try {
      roleNames = await listRoles(signedIn.region, accountId, signedIn.accessToken);
    } catch (caught) {
      return failed(providerReason("Listing your roles", caught));
    }
    const withAccount = { ...signedIn, accountId };
    const [only] = roleNames;
    if (only === undefined) return failed(noRoleReason(accountId));
    if (roleNames.length === 1 && ctx.purpose !== "setup-aws") {
      return connect(ctx, withAccount, only);
    }
    const choosing: ChoosingState = Object.freeze({
      stage: "choosing",
      ...withAccount,
      roleNames: Object.freeze([...roleNames]),
    });
    return {
      kind: "choose",
      choices: roleNames.map((roleName) => ({
        id: roleName,
        label: roleLabel(ctx, roleName, accountId),
      })),
      flowState: choosing,
    };
  }

  /** The post-token part of the sign-in (criterion 3.2): list the roles, then connect or choose. */
  async function afterToken(
    ctx: CloudSignInContext,
    state: DeviceState,
    tokens: CreateTokenCommandOutput,
  ): Promise<CloudSignInStep> {
    const accessToken = tokens.accessToken;
    if (accessToken === undefined) {
      return failed("AWS IAM Identity Center answered without an access token.");
    }
    const signedIn: SignedIn = {
      region: state.region,
      clientId: state.clientId,
      clientSecret: state.clientSecret,
      accessToken,
      ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
    };
    if (ctx.purpose !== "setup-aws") {
      if (state.accountId === undefined) return failed(MISSING_STATE_REASON);
      return rolesOf(ctx, signedIn, state.accountId);
    }
    let accounts: { accountId: string; label: string }[];
    try {
      accounts = await listAccounts(state.region, accessToken);
    } catch (caught) {
      return failed(providerReason("Listing your accounts", caught));
    }
    if (accounts.length === 0) return failed(AWS_NO_ACCOUNT_REASON);
    const choosing: ChoosingAccountState = Object.freeze({
      stage: "choosing-account",
      ...signedIn,
      accountIds: Object.freeze(accounts.map((account) => account.accountId)),
    });
    return {
      kind: "choose",
      choices: accounts.map((account) => ({ id: account.accountId, label: account.label })),
      flowState: choosing,
    };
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
              grantTypes: [AWS_DEVICE_CODE_GRANT, "refresh_token"],
              ...(settings.issuerUrl === undefined ? {} : { issuerUrl: settings.issuerUrl }),
            }),
          ),
        );
      } catch (error) {
        return failed(providerReason("Registering Rackwalk", error));
      }
      const { clientId, clientSecret } = registered;
      if (clientId === undefined || clientSecret === undefined) {
        return failed("AWS IAM Identity Center registered Rackwalk without a client.");
      }
      let started: StartDeviceAuthorizationCommandOutput;
      try {
        started = await withOidc(settings.region, (client) =>
          client.send(
            new StartDeviceAuthorizationCommand({
              clientId,
              clientSecret,
              startUrl: settings.issuerUrl,
            }),
          ),
        );
      } catch (error) {
        return failed(providerReason("Starting the sign-in", error));
      }
      const url = started.verificationUriComplete ?? started.verificationUri;
      const { deviceCode, userCode, expiresIn } = started;
      if (
        deviceCode === undefined ||
        userCode === undefined ||
        url === undefined ||
        expiresIn === undefined
      ) {
        return failed("AWS IAM Identity Center started the sign-in without a device code.");
      }
      const state: DeviceState = Object.freeze({
        stage: "device",
        region: settings.region,
        ...(settings.accountId === undefined ? {} : { accountId: settings.accountId }),
        clientId,
        clientSecret,
        deviceCode,
        url,
        userCode,
        intervalMs: (started.interval ?? DEFAULT_INTERVAL_SECONDS) * 1000,
        expiresAt: clock.now() + expiresIn * 1000,
      });
      return deviceStep(state);
    },

    async callback(): Promise<CloudSignInStep> {
      return failed(NO_CALLBACK_REASON);
    },

    async poll(ctx: CloudSignInContext, flowState: unknown): Promise<CloudSignInStep> {
      if (!isDevice(flowState)) return failed(MISSING_STATE_REASON);
      let tokens: CreateTokenCommandOutput;
      try {
        tokens = await withOidc(flowState.region, (client) =>
          client.send(
            new CreateTokenCommand({
              clientId: flowState.clientId,
              clientSecret: flowState.clientSecret,
              grantType: AWS_DEVICE_CODE_GRANT,
              deviceCode: flowState.deviceCode,
            }),
          ),
        );
      } catch (caught) {
        switch (deviceErrorCode(caught)) {
          case "authorization_pending":
            return deviceStep(flowState);
          case "slow_down":
            return deviceStep(
              Object.freeze({
                ...flowState,
                intervalMs: flowState.intervalMs + AWS_SLOW_DOWN_STEP_MS,
              }),
            );
          case "access_denied":
            return failed(AWS_SIGN_IN_CANCELLED_REASON);
          case "expired_token":
            return failed(AWS_SIGN_IN_EXPIRED_REASON);
          default:
            return failed(providerReason("Signing in", caught));
        }
      }
      return afterToken(ctx, flowState, tokens);
    },

    async choose(
      ctx: CloudSignInContext,
      flowState: unknown,
      choiceId: string,
    ): Promise<CloudSignInStep> {
      if (isChoosingAccount(flowState)) {
        if (!flowState.accountIds.includes(choiceId)) {
          return failed(`You hold no AWS account ${choiceId} in IAM Identity Center.`);
        }
        const { stage: _stage, accountIds: _accountIds, ...signedIn } = flowState;
        return rolesOf(ctx, signedIn, choiceId);
      }
      if (!isChoosing(flowState)) return failed(MISSING_STATE_REASON);
      if (!flowState.roleNames.includes(choiceId)) {
        return failed(`You hold no role ${choiceId} for AWS account ${flowState.accountId}.`);
      }
      return connect(ctx, flowState, choiceId);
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
