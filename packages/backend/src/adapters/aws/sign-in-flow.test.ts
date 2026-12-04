// Unit tests of the AWS Cloud_Sign_In flow against the fake authorization server (administration
// tasks.md, task 8.2; design choice 10; Req 2.9, 2.21, 2.22), rewritten for the device
// authorization grant (keyless-connections tasks.md, task 10.3; design choice 1; Req 2.1, 2.3,
// 2.6, 3.2; decisions.md, regression test 1).
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEVICE_CODE_GRANT,
  FakeAuthorizationServer,
} from "../../../test/support/fake-authorization-server.js";
import type {
  CloudSignInContext,
  CloudSignInDeviceStep,
  CloudSignInFlow,
  CloudSignInStep,
} from "../../auth/cloud-identity/flow.js";
import {
  AWS_CLOUD_SIGN_IN,
  AWS_DEVICE_CODE_GRANT,
  AWS_NO_ACCOUNT_REASON,
  AWS_QUICK_CONNECT_ROLE_SUFFIX,
  AWS_SIGN_IN_CANCELLED_REASON,
  AWS_SIGN_IN_EXPIRED_REASON,
  AWS_SLOW_DOWN_STEP_MS,
  AwsCloudCredentials,
  awsIdentityName,
  awsRoleCredentialsOf,
  createAwsCloudSignInFlow,
  noRoleReason,
} from "./sign-in-flow.js";

const ACCOUNT = "123456789012";
const ISSUER = "https://example.awsapps.com/start";
/** A non-loopback `publicUrl`, at which IAM Identity Center refused the old redirect client. */
const CALLBACK = "https://rackwalk.example.com/auth/cloud/callback";
const LOOPBACK_CALLBACK = "http://127.0.0.1:8080/auth/cloud/callback";
const START = Date.UTC(2026, 11, 3, 9, 0, 0);

const CONNECTION: CloudConnection = {
  id: "aws-1" as ConnectionId,
  name: "Production",
  adapterType: "aws",
  credentials: {},
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

function context(
  options: Record<string, string> = {},
  overrides: Partial<CloudSignInContext> = {},
): CloudSignInContext {
  return {
    purpose: "connect",
    connection: CONNECTION,
    settings: {
      options: { region: "eu-west-1", issuerUrl: ISSUER, accountId: ACCOUNT, ...options },
      credentials: {},
    },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups: [],
    pendingId: "pending-1",
    callbackUrl: CALLBACK,
    ...overrides,
  };
}

/** The context of a `setup-aws` sign-in of a ConnectionDraft, which knows no account yet. */
function setupContext(): CloudSignInContext {
  return context(
    {},
    {
      purpose: "setup-aws",
      settings: { options: {}, credentials: {} },
      draft: {
        draftId: "draft-1",
        connectionId: "aws-new" as ConnectionId,
        connectionKind: "quick-connect",
        region: "eu-west-1",
        issuerUrl: ISSUER,
      },
    },
  );
}

let fake: FakeAuthorizationServer;
let flow: CloudSignInFlow;
let now: number;

beforeEach(async () => {
  now = START;
  fake = await FakeAuthorizationServer.start({ now: () => now });
  flow = createAwsCloudSignInFlow({
    endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
    clock: { now: () => now },
  });
});

afterEach(async () => {
  await fake.close();
});

function expectDevice(step: CloudSignInStep): CloudSignInDeviceStep {
  if (step.kind !== "device") throw new Error(`expected device, got ${JSON.stringify(step)}`);
  return step;
}

async function poll(ctx: CloudSignInContext, step: CloudSignInDeviceStep) {
  if (flow.poll === undefined) throw new Error("the AWS flow has no poll");
  return flow.poll(ctx, step.flowState);
}

/** Runs `begin`, approves the user code at the fake as the User would, and polls once. */
async function signIn(ctx = context()) {
  const begun = expectDevice(await flow.begin(ctx));
  fake.approveDevice(begun.userCode);
  return { begun, step: await poll(ctx, begun) };
}

describe("createAwsCloudSignInFlow", () => {
  it("names IAM Identity Center as a provider sign-in", () => {
    expect(flow.descriptor).toBe(AWS_CLOUD_SIGN_IN);
    expect(AWS_CLOUD_SIGN_IN.method).toBe("provider");
    expect(AWS_DEVICE_CODE_GRANT).toBe(DEVICE_CODE_GRANT);
  });

  it.each([
    ["a non-loopback", CALLBACK],
    ["a loopback", LOOPBACK_CALLBACK],
  ])(
    "registers a device-grant client without redirect URIs on %s publicUrl",
    async (_where, callbackUrl) => {
      // Regression test 1 of decisions.md: the fake refuses a public authorization-code client whose
      // redirect is not on the loopback interface, so the old flow failed here on a non-loopback URL.
      const begun = expectDevice(await flow.begin(context({}, { callbackUrl })));

      const registrations = fake.requestsTo("aws-register-client");
      expect(registrations).toHaveLength(1);
      const [registration] = registrations;
      expect(registration?.status).toBe(200);
      expect(registration?.body).toEqual({
        clientName: "Rackwalk",
        clientType: "public",
        scopes: ["sso:account:access"],
        grantTypes: [DEVICE_CODE_GRANT, "refresh_token"],
        issuerUrl: ISSUER,
      });
      expect(registration?.body).not.toHaveProperty("redirectUris");

      const client = registration?.answered as { clientId: string; clientSecret: string };
      const [started] = fake.requestsTo("aws-start-device-authorization");
      expect(started?.status).toBe(200);
      expect(started?.body).toMatchObject({ clientId: client.clientId, startUrl: ISSUER });
      const answered = started?.answered as {
        userCode: string;
        verificationUriComplete: string;
        interval: number;
        expiresIn: number;
      };
      expect(begun.url).toBe(answered.verificationUriComplete);
      expect(begun.userCode).toBe(answered.userCode);
      expect(begun.intervalMs).toBe(answered.interval * 1000);
      expect(begun.expiresAt).toBe(START + answered.expiresIn * 1000);
      // The device code and the client secret stay in the flow state, never in the step's fields.
      const shown = JSON.stringify({ ...begun, flowState: undefined });
      expect(shown).not.toContain(client.clientSecret);
    },
  );

  it("registers a new client for every sign-in", async () => {
    await flow.begin(context());
    await flow.begin(context());
    const clients = fake
      .requestsTo("aws-register-client")
      .map(({ answered }) => (answered as { clientId: string }).clientId);
    expect(clients).toHaveLength(2);
    expect(new Set(clients).size).toBe(2);
  });

  it("maps the four CreateToken errors of the device-code grant", async () => {
    const ctx = context();
    fake.config.aws.rolesByAccount[ACCOUNT] = ["Admin"];

    // AuthorizationPendingException: the same device step.
    const begun = expectDevice(await flow.begin(ctx));
    const pending = expectDevice(await poll(ctx, begun));
    expect(pending).toEqual(begun);
    const [first] = fake.requestsTo("aws-create-token");
    expect(first?.body).toMatchObject({ grantType: DEVICE_CODE_GRANT });
    expect((first?.answered as { error?: string } | undefined)?.error).toBe(
      "authorization_pending",
    );

    // SlowDownException: the interval raised by 5 seconds, and again on the next one.
    fake.config.aws.slowDowns = 2;
    const slower = expectDevice(await poll(ctx, pending));
    expect(slower.intervalMs).toBe(begun.intervalMs + AWS_SLOW_DOWN_STEP_MS);
    expect({ ...slower, intervalMs: begun.intervalMs, flowState: undefined }).toEqual({
      ...begun,
      flowState: undefined,
    });
    const slowest = expectDevice(await poll(ctx, slower));
    expect(slowest.intervalMs).toBe(begun.intervalMs + 2 * AWS_SLOW_DOWN_STEP_MS);

    // AccessDeniedException: cancelled.
    const denied = expectDevice(await flow.begin(ctx));
    fake.denyDevice(denied.userCode);
    expect(await poll(ctx, denied)).toEqual({
      kind: "failed",
      reason: AWS_SIGN_IN_CANCELLED_REASON,
    });

    // ExpiredTokenException: expired, start again.
    const expiring = expectDevice(await flow.begin(ctx));
    now = expiring.expiresAt;
    expect(await poll(ctx, expiring)).toEqual({
      kind: "failed",
      reason: AWS_SIGN_IN_EXPIRED_REASON,
    });

    expect(
      fake
        .requestsTo("aws-create-token")
        .map(({ answered }) => (answered as { error?: string } | undefined)?.error),
    ).toEqual([
      "authorization_pending",
      "slow_down",
      "slow_down",
      "access_denied",
      "expired_token",
    ]);
    expect(fake.requestsTo("aws-list-account-roles")).toHaveLength(0);
  });

  it("fails a used device code and answers failed to a callback", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["Admin"];
    const ctx = context();
    const { begun, step } = await signIn(ctx);
    expect(step.kind).toBe("connected");
    const reused = await poll(ctx, begun);
    expect(reused.kind).toBe("failed");
    expect(fake.requestsTo("aws-get-role-credentials")).toHaveLength(1);

    const back = new URLSearchParams({ code: "code", state: "pending-1" });
    expect((await flow.callback(ctx, begun.flowState, back)).kind).toBe("failed");
  });

  it("connects a single role with the role in the name and its temporary credentials", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["PowerUser"];
    const { step } = await signIn();
    if (step.kind !== "connected") throw new Error(`expected connected, got ${step.kind}`);
    expect(step.identityName).toBe(awsIdentityName("PowerUser", ACCOUNT));
    expect(step.identityName).toContain("PowerUser");
    expect(step.credentials).toBeInstanceOf(AwsCloudCredentials);
    expect(step.renewable).toBe(true);
    expect(step).not.toHaveProperty("selection");
    const role = awsRoleCredentialsOf(step.credentials);
    expect(role?.region).toBe("eu-west-1");
    expect(role?.accessKeyId).toMatch(/^ASIA/);
    expect(step.expiresAt).toBe(role?.expiration);
    expect(JSON.stringify(step)).not.toContain(role?.secretAccessKey ?? "missing");
    expect(String(step.credentials)).toBe("[redacted]");
    const [mint] = fake.requestsTo("aws-get-role-credentials");
    expect(mint?.query).toMatchObject({ account_id: ACCOUNT, role_name: "PowerUser" });
  });

  it("asks the User to choose among several roles and connects the chosen one", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["ReadOnly", "Admin", "Operator"];
    fake.config.aws.rolesPageSize = 2;
    const ctx = context();
    const { step } = await signIn(ctx);
    if (step.kind !== "choose") throw new Error(`expected choose, got ${step.kind}`);
    expect(step.choices).toEqual(
      ["ReadOnly", "Admin", "Operator"].map((id) => ({
        id,
        label: awsIdentityName(id, ACCOUNT),
      })),
    );
    expect(fake.requestsTo("aws-list-account-roles")).toHaveLength(2);
    expect(fake.requestsTo("aws-get-role-credentials")).toHaveLength(0);

    const chosen = await flow.choose?.(ctx, step.flowState, "Operator");
    if (chosen?.kind !== "connected") throw new Error(`expected connected, got ${chosen?.kind}`);
    expect(chosen.identityName).toBe(awsIdentityName("Operator", ACCOUNT));

    const unknown = await flow.choose?.(ctx, step.flowState, "Root");
    expect(unknown?.kind).toBe("failed");
  });

  it("fails with the no-role message when the User holds no role for the account", async () => {
    fake.config.aws.rolesByAccount["999999999999"] = ["Admin"];
    const { step } = await signIn();
    expect(step).toEqual({ kind: "failed", reason: noRoleReason(ACCOUNT) });
    expect(noRoleReason(ACCOUNT)).toContain(ACCOUNT);
  });

  it("fails without contacting the provider when the settings name no account", async () => {
    const step = await flow.begin(context({ accountId: "" }));
    expect(step.kind).toBe("failed");
    expect(fake.requests).toHaveLength(0);
  });

  it("renews with the refresh token and mints new role credentials", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["Admin"];
    const { step } = await signIn();
    if (step.kind !== "connected") throw new Error("expected connected");
    const renewal = await flow.renew?.(step.credentials);
    if (renewal?.outcome !== "ok") throw new Error(`expected ok, got ${JSON.stringify(renewal)}`);
    const refresh = fake.requestsTo("aws-create-token").at(-1);
    expect(refresh?.body).toMatchObject({ grantType: "refresh_token" });
    expect(refresh?.status).toBe(200);
    const before = awsRoleCredentialsOf(step.credentials);
    const after = awsRoleCredentialsOf(renewal.credentials);
    expect(after?.accessKeyId).not.toBe(before?.accessKeyId);
    expect(renewal.expiresAt).toBe(after?.expiration);
  });

  it("is not renewable where no refresh token was issued", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["Admin"];
    fake.config.aws.issueRefreshToken = false;
    const { step } = await signIn();
    if (step.kind !== "connected") throw new Error("expected connected");
    expect(step.renewable).toBe(false);
    expect(step.expiresAt).toBe(awsRoleCredentialsOf(step.credentials)?.expiration);
    expect((await flow.renew?.(step.credentials))?.outcome).toBe("failed");
  });
});

describe("the setup-aws sign-in of a ConnectionDraft", () => {
  it("pages ListAccounts and ListAccountRoles, then connects with the selection", async () => {
    fake.config.aws.rolesByAccount = {
      "111111111111": ["Admin"],
      [ACCOUNT]: ["ReadOnly", "Admin", "Operator"],
      "333333333333": ["ReadOnly"],
    };
    // The fake names every other account `Account <id>`.
    fake.config.aws.accountNames = { [ACCOUNT]: "Production" };
    fake.config.aws.accountsPageSize = 1;
    fake.config.aws.rolesPageSize = 2;
    const ctx = setupContext();

    const { step: accounts } = await signIn(ctx);
    if (accounts.kind !== "choose") throw new Error(`expected choose, got ${accounts.kind}`);
    expect(accounts.choices).toEqual([
      { id: "111111111111", label: "Account 111111111111 (AWS account 111111111111)" },
      { id: ACCOUNT, label: `Production (AWS account ${ACCOUNT})` },
      { id: "333333333333", label: "Account 333333333333 (AWS account 333333333333)" },
    ]);
    expect(fake.requestsTo("aws-list-accounts")).toHaveLength(3);
    expect(fake.requestsTo("aws-list-account-roles")).toHaveLength(0);

    const roles = await flow.choose?.(ctx, accounts.flowState, ACCOUNT);
    if (roles?.kind !== "choose") throw new Error(`expected choose, got ${roles?.kind}`);
    expect(roles.choices.map(({ id }) => id)).toEqual(["ReadOnly", "Admin", "Operator"]);
    const roleRequests = fake.requestsTo("aws-list-account-roles");
    expect(roleRequests).toHaveLength(2);
    for (const request of roleRequests)
      expect(request.query).toMatchObject({ account_id: ACCOUNT });

    const connected = await flow.choose?.(ctx, roles.flowState, "ReadOnly");
    if (connected?.kind !== "connected")
      throw new Error(`expected connected, got ${connected?.kind}`);
    expect(connected.selection).toEqual({ accountId: ACCOUNT, roleName: "ReadOnly" });
    expect(connected.identityName).toBe(awsIdentityName("ReadOnly", ACCOUNT));
    const [mint] = fake.requestsTo("aws-get-role-credentials");
    expect(mint?.query).toMatchObject({ account_id: ACCOUNT, role_name: "ReadOnly" });
  });

  it("lets the User choose even one role, and refuses an account that was not offered", async () => {
    fake.config.aws.rolesByAccount = { [ACCOUNT]: ["ReadOnly"] };
    const ctx = setupContext();
    const { step: accounts } = await signIn(ctx);
    if (accounts.kind !== "choose") throw new Error(`expected choose, got ${accounts.kind}`);
    expect((await flow.choose?.(ctx, accounts.flowState, "999999999999"))?.kind).toBe("failed");
    const roles = await flow.choose?.(ctx, accounts.flowState, ACCOUNT);
    if (roles?.kind !== "choose") throw new Error(`expected choose, got ${roles?.kind}`);
    expect(roles.choices.map(({ id }) => id)).toEqual(["ReadOnly"]);
    expect(fake.requestsTo("aws-get-role-credentials")).toHaveLength(0);
  });

  it("fails with a message where the User holds no account", async () => {
    const { step } = await signIn(setupContext());
    expect(step).toEqual({ kind: "failed", reason: AWS_NO_ACCOUNT_REASON });
  });
});

describe("the role label of a Quick_Connect Cloud_Connection", () => {
  it("labels the saved role in a connect sign-in of a Quick_Connect Cloud_Connection", async () => {
    // Regression test 1 of decisions.md: the role that reads the account for everyone says so.
    fake.config.aws.rolesByAccount[ACCOUNT] = ["ReadOnly", "Admin"];
    const ctx = context(
      { roleName: "ReadOnly" },
      { connection: { ...CONNECTION, connectionKind: "quick-connect" } },
    );
    const { step } = await signIn(ctx);
    if (step.kind !== "choose") throw new Error(`expected choose, got ${step.kind}`);
    expect(step.choices).toEqual([
      {
        id: "ReadOnly",
        label: `${awsIdentityName("ReadOnly", ACCOUNT)} ${AWS_QUICK_CONNECT_ROLE_SUFFIX}`,
      },
      { id: "Admin", label: awsIdentityName("Admin", ACCOUNT) },
    ]);
    expect(AWS_QUICK_CONNECT_ROLE_SUFFIX).toBe("(reads this account for everyone)");
  });

  it("adds no label for a Stored_Key Cloud_Connection", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["ReadOnly", "Admin"];
    const ctx = context(
      { roleName: "ReadOnly" },
      { connection: { ...CONNECTION, connectionKind: "stored-key" } },
    );
    const { step } = await signIn(ctx);
    if (step.kind !== "choose") throw new Error(`expected choose, got ${step.kind}`);
    expect(step.choices.map(({ label }) => label)).toEqual([
      awsIdentityName("ReadOnly", ACCOUNT),
      awsIdentityName("Admin", ACCOUNT),
    ]);
  });
});
