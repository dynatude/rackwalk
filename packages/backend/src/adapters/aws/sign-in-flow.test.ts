// Unit tests of the AWS Cloud_Sign_In flow against the fake authorization server (administration
// tasks.md, task 8.2; design choice 10; Req 2.9, 2.21, 2.22).
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAuthorizationServer } from "../../../test/support/fake-authorization-server.js";
import type { CloudSignInContext, CloudSignInFlow } from "../../auth/cloud-identity/flow.js";
import {
  AWS_CLOUD_SIGN_IN,
  AwsCloudCredentials,
  awsIdentityName,
  awsRoleCredentialsOf,
  createAwsCloudSignInFlow,
  noRoleReason,
} from "./sign-in-flow.js";

const ACCOUNT = "123456789012";
const CALLBACK = "https://rackwalk.example.com/auth/cloud/callback";

const CONNECTION: CloudConnection = {
  id: "aws-1" as ConnectionId,
  name: "Production",
  adapterType: "aws",
  credentials: {},
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

function context(options: Record<string, string> = {}): CloudSignInContext {
  return {
    connection: CONNECTION,
    settings: {
      options: {
        region: "eu-west-1",
        issuerUrl: "https://example.awsapps.com/start",
        accountId: ACCOUNT,
        ...options,
      },
      credentials: {},
    },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups: [],
    pendingId: "pending-1",
    callbackUrl: CALLBACK,
  };
}

let fake: FakeAuthorizationServer;
let flow: CloudSignInFlow;

beforeEach(async () => {
  fake = await FakeAuthorizationServer.start();
  flow = createAwsCloudSignInFlow({
    endpoints: { oidc: fake.awsOidcEndpoint, portal: fake.awsPortalEndpoint },
  });
});

afterEach(async () => {
  await fake.close();
});

/** Runs `begin`, the browser step at the fake, and `callback`. */
async function signIn(ctx = context()) {
  const begun = await flow.begin(ctx);
  if (begun.kind !== "redirect") throw new Error(`expected redirect, got ${JSON.stringify(begun)}`);
  const back = await fake.signIn(begun.url);
  return { begun, back, step: await flow.callback(ctx, begun.flowState, back.searchParams) };
}

describe("createAwsCloudSignInFlow", () => {
  it("names IAM Identity Center as a provider sign-in", () => {
    expect(flow.descriptor).toBe(AWS_CLOUD_SIGN_IN);
    expect(AWS_CLOUD_SIGN_IN.method).toBe("provider");
  });

  it("registers a public client and redirects with PKCE S256 and the pending state", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["ReadOnly"];
    const { begun, back } = await signIn();
    const [registration] = fake.requestsTo("aws-register-client");
    expect(registration?.body).toMatchObject({
      clientType: "public",
      grantTypes: ["authorization_code", "refresh_token"],
      redirectUris: [CALLBACK],
      issuerUrl: "https://example.awsapps.com/start",
    });
    if (begun.kind !== "redirect") throw new Error("expected redirect");
    const url = new URL(begun.url);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).not.toBe("");
    expect(url.searchParams.get("state")).toBe("pending-1");
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("pending-1");
    expect(back.searchParams.get("code")).not.toBeNull();
  });

  it("connects a single role with the role in the name and its temporary credentials", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["PowerUser"];
    const { step } = await signIn();
    if (step.kind !== "connected") throw new Error(`expected connected, got ${step.kind}`);
    expect(step.identityName).toBe(awsIdentityName("PowerUser", ACCOUNT));
    expect(step.identityName).toContain("PowerUser");
    expect(step.credentials).toBeInstanceOf(AwsCloudCredentials);
    expect(step.renewable).toBe(true);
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
    expect(step.choices.map(({ id }) => id)).toEqual(["ReadOnly", "Admin", "Operator"]);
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

  it("fails on a refused code and on a denied sign-in", async () => {
    fake.config.aws.rolesByAccount[ACCOUNT] = ["Admin"];
    const ctx = context();
    const begun = await flow.begin(ctx);
    if (begun.kind !== "redirect") throw new Error("expected redirect");
    const back = await fake.signIn(begun.url);
    fake.refuseCode(back.searchParams.get("code") ?? "");
    const refused = await flow.callback(ctx, begun.flowState, back.searchParams);
    expect(refused.kind).toBe("failed");

    fake.config.denySignIn = true;
    const again = await flow.begin(ctx);
    if (again.kind !== "redirect") throw new Error("expected redirect");
    const denied = await fake.signIn(again.url);
    expect((await flow.callback(ctx, again.flowState, denied.searchParams)).kind).toBe("failed");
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
    expect((await flow.renew?.(step.credentials))?.outcome).toBe("failed");
  });
});
