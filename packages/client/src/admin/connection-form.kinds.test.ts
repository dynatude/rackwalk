// Unit tests of the Connection_Kind in the Cloud_Connection form model (keyless-connections
// tasks.md, task 18.1; design choice 16; Req 2.5, 2.9, 2.22): the offered kinds for each setup,
// the five who-sees texts, the issues and requests of each kind, and the two admin API calls.
import {
  ADMIN_ROUTES,
  type ConnectionId,
  type ConnectionSetupView,
  type ConnectionView,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { BackendClient } from "../transport/backend-client.js";
import { createAdminApi } from "./admin-api.js";
import {
  CONNECTION_KIND_FIELD,
  type ConnectionForm,
  CREDENTIALS_FIELD,
  changeConnectionForm,
  draftIssues,
  draftRequest,
  formIssues,
  newConnectionForm,
  offeredKinds,
  SIGN_IN_FIELD,
  STORED_KEY_WHO_SEES,
  STORED_KEYS_REFUSED_ISSUE,
  saveRequest,
  setText,
  type TextFieldId,
  whoSeesText,
  withConnectionKind,
  withDraft,
} from "./connection-form.js";

const ALWAYS_ON = {
  rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
  externalId: "x".repeat(43),
  quickCreateLink: "https://us-east-1.console.aws.amazon.com/cloudformation/home",
  trustPolicy: "{}",
  readPolicy: "{}",
};
const ENTRA_APP = {
  clientId: "app-1",
  redirectUri: "https://rackwalk.example/auth/cloud/callback",
};

function setupOf(
  storedKeysAllowed: boolean,
  alwaysOn: boolean,
  entraApp: boolean,
): ConnectionSetupView {
  return {
    storedKeysAllowed,
    aws: { alwaysOn: alwaysOn ? ALWAYS_ON : null },
    azure: { entraApp: entraApp ? ENTRA_APP : null },
  };
}

const FULL = setupOf(true, true, true);

function formOf(
  adapterType: "aws" | "azure",
  kind: "quick-connect" | "always-on" | "stored-key",
  fields: Readonly<Record<string, string>> = {},
  setup: ConnectionSetupView = FULL,
): ConnectionForm {
  let form = withConnectionKind(newConnectionForm(adapterType, []), kind, setup);
  form = setText(form, "name", "Prod");
  for (const [field, value] of Object.entries(fields)) {
    form = setText(form, field as TextFieldId, value);
  }
  return form;
}

const fieldsOf = (form: ConnectionForm) => formIssues(form, []).map((issue) => issue.field);

describe("offeredKinds (Req 2.5, 2.22)", () => {
  it.each([
    [setupOf(true, false, false), ["quick-connect", "stored-key"], ["stored-key"]],
    [setupOf(true, true, false), ["quick-connect", "always-on", "stored-key"], ["stored-key"]],
    [
      setupOf(true, false, true),
      ["quick-connect", "stored-key"],
      ["quick-connect", "always-on", "stored-key"],
    ],
    [setupOf(false, true, true), ["quick-connect", "always-on"], ["quick-connect", "always-on"]],
    [setupOf(false, false, false), ["quick-connect"], []],
  ])("offers the kinds of the setup %#", (setup, aws, azure) => {
    expect(offeredKinds("aws", setup)).toEqual(aws);
    expect(offeredKinds("azure", setup)).toEqual(azure);
    expect(offeredKinds("simulated", setup)).toEqual([]);
  });
});

describe("whoSeesText (Req 2.9)", () => {
  it("gives the five texts of design choice 16", () => {
    expect(
      whoSeesText("aws", "quick-connect", { accountId: "123456789012", roleName: "ReadOnly" }),
    ).toBe(
      "Every signed-in User sees everything that the role ReadOnly can read in AWS account 123456789012, and only while a User who holds that role is connected.",
    );
    expect(whoSeesText("azure", "quick-connect")).toBe(
      "Every signed-in User sees everything that a reader of the whole subscription can read, and only while such a User is connected.",
    );
    expect(whoSeesText("aws", "always-on")).toBe(
      "Every signed-in User sees everything that the role RackwalkReader can read, at all times.",
    );
    expect(whoSeesText("azure", "always-on")).toBe(
      "Every signed-in User sees everything that Rackwalk's app can read with the Reader role on the subscription, at all times.",
    );
    expect(whoSeesText("aws", "stored-key")).toBe(STORED_KEY_WHO_SEES);
    expect(whoSeesText("azure", "stored-key")).toBe(STORED_KEY_WHO_SEES);
  });

  it("keeps the text of before without a kind, and names the choice before the sign-in", () => {
    expect(whoSeesText("simulated", undefined)).toBe(STORED_KEY_WHO_SEES);
    expect(whoSeesText("aws", undefined)).toBe(STORED_KEY_WHO_SEES);
    expect(whoSeesText("aws", "quick-connect")).toContain(
      "the role you choose can read in the AWS account you choose",
    );
  });
});

describe("AWS Quick_Connect", () => {
  const ready = {
    "signInOption.region": "us-east-1",
    "signInOption.issuerUrl": "https://d.awsapps.com/start",
  };

  it("needs the Region and start URL to sign in, and the sign-in to save", () => {
    const blank = formOf("aws", "quick-connect");
    expect(fieldsOf(blank)).toEqual([
      SIGN_IN_FIELD,
      "signInOption.region",
      "signInOption.issuerUrl",
    ]);
    const form = formOf("aws", "quick-connect", ready);
    expect(draftIssues(form, [])).toEqual([]);
    expect(fieldsOf(form)).toEqual([SIGN_IN_FIELD]);
    expect(draftRequest(form)).toEqual({
      adapterType: "aws",
      connectionKind: "quick-connect",
      name: "Prod",
      region: "us-east-1",
      issuerUrl: "https://d.awsapps.com/start",
    });
  });

  it("saves with the draft and no credentials", () => {
    const form = withDraft(
      formOf("aws", "quick-connect", { ...ready, "credential.accessKeyId": "AKIA" }),
      "draft-1",
    );
    expect(formIssues(form, [])).toEqual([]);
    expect(saveRequest(form)).toEqual({
      adapterType: "aws",
      connectionKind: "quick-connect",
      draftId: "draft-1",
      name: "Prod",
      cloudSignIn: { options: { region: "us-east-1", issuerUrl: "https://d.awsapps.com/start" } },
    });
  });
});

describe("AWS Always_On", () => {
  const signIn = {
    "signInOption.region": "us-east-1",
    "signInOption.issuerUrl": "https://d.awsapps.com/start",
    "signInOption.accountId": "123456789012",
  };

  it("needs a roleArn that is an IAM role ARN, and no sign-in", () => {
    expect(fieldsOf(formOf("aws", "always-on", signIn))).toEqual(["credential.roleArn"]);
    const bad = formOf("aws", "always-on", { ...signIn, "credential.roleArn": "arn:aws:s3:::b" });
    expect(formIssues(bad, [])).toEqual([
      {
        field: "credential.roleArn",
        message: "The roleArn must be the ARN of an IAM role (arn:aws:iam::<account>:role/<name>)",
      },
    ]);
    const good = formOf("aws", "always-on", {
      ...signIn,
      "credential.roleArn": "arn:aws:iam::123456789012:role/RackwalkReader",
    });
    expect(formIssues(good, [])).toEqual([]);
    expect(draftRequest(good)).toBeUndefined();
    expect(saveRequest(good)).toMatchObject({
      connectionKind: "always-on",
      credentials: { roleArn: "arn:aws:iam::123456789012:role/RackwalkReader" },
    });
  });

  it("is refused where the deployment does not set it up", () => {
    const form = formOf(
      "aws",
      "always-on",
      { ...signIn, "credential.roleArn": "arn:aws:iam::123456789012:role/R" },
      setupOf(true, false, false),
    );
    expect(fieldsOf(form)).toEqual([CONNECTION_KIND_FIELD]);
  });
});

describe("Azure Quick_Connect", () => {
  it("needs only the name and the sign-in", () => {
    const form = formOf("azure", "quick-connect");
    expect(fieldsOf(form)).toEqual([SIGN_IN_FIELD]);
    expect(draftRequest(form)).toEqual({
      adapterType: "azure",
      connectionKind: "quick-connect",
      name: "Prod",
    });
    expect(saveRequest(withDraft(form, "d-2"))).toEqual({
      adapterType: "azure",
      connectionKind: "quick-connect",
      draftId: "d-2",
      name: "Prod",
    });
  });
});

describe("Azure Always_On (Req 2.19)", () => {
  const scope = { "credential.tenantId": "t-1", "credential.subscriptionId": "s-1" };

  it("needs the tenant, the subscription, and the verifying sign-in", () => {
    expect(fieldsOf(formOf("azure", "always-on"))).toEqual([
      SIGN_IN_FIELD,
      "credential.tenantId",
      "credential.subscriptionId",
    ]);
    const form = formOf("azure", "always-on", scope);
    expect(draftIssues(form, [])).toEqual([]);
    expect(draftRequest(form)).toEqual({
      adapterType: "azure",
      connectionKind: "always-on",
      name: "Prod",
      tenantId: "t-1",
      subscriptionId: "s-1",
    });
    expect(saveRequest(withDraft(form, "v-1"))).toEqual({
      adapterType: "azure",
      connectionKind: "always-on",
      draftId: "v-1",
      name: "Prod",
      credentials: { tenantId: "t-1", subscriptionId: "s-1" },
      cloudSignIn: { options: { tenantId: "t-1" } },
    });
  });

  it("needs a new sign-in on a change only where the tenant or subscription changes", () => {
    const view: ConnectionView = {
      id: "az-2" as ConnectionId,
      name: "Prod",
      adapterType: "azure",
      capabilityRemovals: [],
      excludedResourceTypes: [],
      credentialNames: ["tenantId", "subscriptionId"],
      cloudSignIn: { options: { tenantId: "t-1" }, secretNames: [] },
      definedInConfiguration: false,
      connectionKind: "always-on",
    };
    const form = changeConnectionForm(view, []);
    expect(saveRequest(setText(form, "name", "Prod 2"))).toEqual({
      adapterType: "azure",
      name: "Prod 2",
    });
    expect(formIssues(setText(form, "name", "Prod 2"), [])).toEqual([]);
    expect(fieldsOf(setText(form, "credential.subscriptionId", "s-2"))).toEqual([SIGN_IN_FIELD]);
  });
});

describe("Stored_Key (Req 2.22)", () => {
  const keys = {
    "credential.accessKeyId": "AKIA",
    "credential.secretAccessKey": "secret",
    "signInOption.region": "us-east-1",
    "signInOption.issuerUrl": "https://d.awsapps.com/start",
    "signInOption.accountId": "123456789012",
  };

  it("keeps the issues and request of before where stored keys are allowed", () => {
    const form = formOf("aws", "stored-key", keys);
    expect(formIssues(form, [])).toEqual([]);
    expect(saveRequest(form)).toMatchObject({
      connectionKind: "stored-key",
      credentials: { accessKeyId: "AKIA", secretAccessKey: "secret" },
    });
  });

  it("is refused, without the key in the message, where stored keys are refused", () => {
    const issues = formIssues(formOf("aws", "stored-key", keys, setupOf(false, true, true)), []);
    expect(issues).toContainEqual({ field: CREDENTIALS_FIELD, message: STORED_KEYS_REFUSED_ISSUE });
    expect(issues).toContainEqual(expect.objectContaining({ field: CONNECTION_KIND_FIELD }));
    expect(JSON.stringify(issues)).not.toContain("secret");
  });

  it("takes the Azure Cloud_Sign_In client from the Rackwalk_Entra_App", () => {
    const form = formOf("azure", "stored-key", {
      "credential.tenantId": "t",
      "credential.clientId": "c",
      "credential.clientSecret": "s",
      "credential.subscriptionId": "sub",
      "signInOption.tenantId": "t",
    });
    expect(formIssues(form, [])).toEqual([]);
    const without = formOf(
      "azure",
      "stored-key",
      {
        "credential.tenantId": "t",
        "credential.clientId": "c",
        "credential.clientSecret": "s",
        "credential.subscriptionId": "sub",
        "signInOption.tenantId": "t",
      },
      setupOf(true, false, false),
    );
    expect(fieldsOf(without)).toEqual(["signInOption.clientId"]);
  });
});

describe("a form without a Connection_Kind", () => {
  it("sends no connectionKind, as before", () => {
    const form = setText(newConnectionForm("azure", []), "name", "Prod");
    expect("connectionKind" in saveRequest(form)).toBe(false);
    expect(draftRequest(form)).toBeUndefined();
  });
});

describe("the admin API of the setup and the drafts", () => {
  it("reads the setup and posts the draft request", async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const created = { draftId: "d-1", connectionId: "aws-9" };
    const client = {
      get: async (path: string) => {
        calls.push({ method: "GET", path });
        return FULL;
      },
      post: async (path: string, body?: unknown) => {
        calls.push({ method: "POST", path, body });
        return { status: 201, body: created };
      },
    } as unknown as BackendClient;
    const api = createAdminApi(client);
    await expect(api.connectionSetup()).resolves.toEqual({ ok: true, value: FULL });
    const request = { adapterType: "azure", connectionKind: "quick-connect", name: "P" } as const;
    await expect(api.createDraft(request)).resolves.toEqual({ ok: true, value: created });
    expect(calls).toEqual([
      { method: "GET", path: ADMIN_ROUTES.connectionSetup },
      { method: "POST", path: ADMIN_ROUTES.connectionDrafts, body: request },
    ]);
  });
});
