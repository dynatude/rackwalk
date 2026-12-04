// @vitest-environment happy-dom
// DOM tests of the ConnectionsPanel (administration tasks.md, task 14.6; Req 1.8, 1.10, 1.16,
// 1.17): the list shows each identifier and the names of the stored credentials, never a value;
// a Backend_Configuration Cloud_Connection offers no change or delete; the create and change forms
// show the notice that every signed-in User sees what the credentials can read; results are
// announced for the Screen_Reader_Live_Region; and the panel passes an axe check.
//
// The panel runs on the real `createAdminApi` over a fake BackendClient.
import type {
  ConnectionId,
  ConnectionSaved,
  ConnectionSetupView,
  ConnectionView,
} from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  mount,
  query,
  textOf,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import type { CloudSignInProgress, DraftSignInOutcome } from "../access/cloud-sign-in.js";
import type { BackendClient } from "../transport/backend-client.js";
import { createAdminApi } from "./admin-api.js";
import {
  ConnectionsPanel,
  type DraftSignInRunner,
  CONNECTIONS_PANEL_TEXTS as T,
} from "./ConnectionsPanel.js";
import { STORED_KEY_WHO_SEES } from "./connection-form.js";

const SAVED = "azure-lab" as ConnectionId;
const CONFIGURED = "aws-prod" as ConnectionId;

/** A saved Azure Cloud_Connection with every read credential stored. */
const savedView: ConnectionView = {
  id: SAVED,
  name: "Azure lab",
  adapterType: "azure",
  capabilityRemovals: [],
  excludedResourceTypes: [],
  credentialNames: ["tenantId", "clientId", "clientSecret", "subscriptionId"],
  cloudSignIn: { options: { tenantId: "t-1", clientId: "c-1" }, secretNames: [] },
  definedInConfiguration: false,
};

/** An AWS Cloud_Connection of the Backend_Configuration. */
const configuredView: ConnectionView = {
  id: CONFIGURED,
  name: "AWS production",
  adapterType: "aws",
  capabilityRemovals: [],
  excludedResourceTypes: [],
  credentialNames: ["roleArn"],
  cloudSignIn: {
    options: {
      region: "us-east-1",
      issuerUrl: "https://example.awsapps.com/start",
      accountId: "123456789012",
    },
    secretNames: [],
  },
  definedInConfiguration: true,
};

interface Call {
  method: "get" | "post" | "put" | "delete";
  path: string;
  body?: unknown;
}

/**
 * A fake BackendClient: `get` lists `views`, or answers `setupView` for the connection setup;
 * `post` and `put` answer through `answer`.
 */
function fakeClient(
  views: ConnectionView[],
  answer: (call: Call) => unknown,
  setupView?: ConnectionSetupView,
) {
  const calls: Call[] = [];
  const unused = () => Promise.reject(new Error("unused"));
  const client = {
    get: async (path: string) => {
      calls.push({ method: "get", path });
      if (path === "/api/admin/connection-setup" && setupView !== undefined) return setupView;
      return views;
    },
    post: async (path: string, body?: unknown) => {
      const call: Call = { method: "post", path, body };
      calls.push(call);
      return { status: 200, body: answer(call) };
    },
    put: async (path: string, body: unknown) => {
      const call: Call = { method: "put", path, body };
      calls.push(call);
      return { status: 200, body: answer(call) };
    },
    delete: unused,
    postText: unused,
    getText: unused,
  } as unknown as BackendClient;
  return { client, calls };
}

/** Lets the pending requests answer and flushes the renders that follow. */
async function settle(): Promise<void> {
  await updateAsync(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

async function setup(answer: (call: Call) => unknown = () => undefined) {
  const announced: string[] = [];
  const { client, calls } = fakeClient([savedView, configuredView], answer);
  const root = mount(
    h(ConnectionsPanel, { api: createAdminApi(client), announce: (text) => announced.push(text) }),
  );
  await settle();
  return { root, announced, calls };
}

/** The list item of the Cloud_Connection whose heading is `name`. */
function itemOf(root: HTMLElement, name: string): HTMLElement {
  const item = [...root.querySelectorAll<HTMLElement>("li")].find(
    (li) => li.querySelector("h3")?.textContent === name,
  );
  if (item === undefined) throw new Error(`no list item "${name}"`);
  return item;
}

/** The value that a listed Cloud_Connection shows beside `label`. */
function detail(item: HTMLElement, label: string): string | undefined {
  const term = [...item.querySelectorAll("dt")].find((dt) => textOf(dt) === label);
  const value = term?.nextElementSibling;
  return value === null || value === undefined ? undefined : textOf(value);
}

function buttonTexts(root: ParentNode): string[] {
  return [...root.querySelectorAll("button")].map(textOf);
}

/** Types `value` into the field labelled `label`. */
function type(root: HTMLElement, label: string, value: string): void {
  const labelElement = [...root.querySelectorAll("label")].find((l) => textOf(l) === label);
  if (labelElement === undefined) throw new Error(`no label "${label}"`);
  const input = query<HTMLInputElement>(root, `#${labelElement.htmlFor}`);
  update(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function saved(view: ConnectionView, authentication: ConnectionSaved["authentication"]) {
  return { connection: view, authentication } satisfies ConnectionSaved;
}

afterEach(() => {
  cleanUpOverlays();
});

describe("ConnectionsPanel list", () => {
  it("shows each identifier and the stored credential names, and passes axe", async () => {
    const { root, calls } = await setup();
    expect(calls).toEqual([{ method: "get", path: "/api/admin/cloud-connections" }]);
    const listed = itemOf(root, "Azure lab");
    expect(detail(listed, "Identifier")).toBe(SAVED);
    expect(detail(listed, "Credentials")).toBe(
      "Stored: tenantId, clientId, clientSecret, subscriptionId",
    );
    const configured = itemOf(root, "AWS production");
    expect(detail(configured, "Identifier")).toBe(CONFIGURED);
    expect(detail(configured, "Credentials")).toBe("Stored: roleArn");
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("offers no change or delete for a Backend_Configuration Cloud_Connection", async () => {
    const { root, announced, calls } = await setup(() => ({ ok: true }));
    const configured = itemOf(root, "AWS production");
    expect(textOf(configured)).toContain(T.configured);
    expect(buttonTexts(configured)).toEqual([T.test]);
    expect(buttonTexts(itemOf(root, "Azure lab"))).toEqual([T.change, T.test, T.delete]);

    update(() => buttonByText(configured, T.test).click());
    await settle();
    expect(calls.at(-1)).toEqual({
      method: "post",
      path: `/api/admin/cloud-connections/${CONFIGURED}/test`,
      body: { adapterType: "aws" },
    });
    expect(announced).toEqual([
      "Test of AWS production: authentication with the provider succeeded.",
    ]);
  });
});

describe("ConnectionsPanel forms", () => {
  it("shows the notice on create and announces the saved result", async () => {
    const created: ConnectionView = {
      ...savedView,
      id: "sim-1" as ConnectionId,
      name: "Demo",
      adapterType: "simulated",
      credentialNames: [],
    };
    const { root, announced, calls } = await setup(() => saved(created, { ok: true }));
    update(() => buttonByText(root, T.create).click());
    expect(textOf(query(root, "form"))).toContain(T.readNotice);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    type(root, "Name", "Demo");
    update(() => buttonByText(root, T.save).click());
    await settle();
    const post = calls.find((call) => call.method === "post");
    expect(post?.path).toBe("/api/admin/cloud-connections");
    expect(post?.body).toMatchObject({ adapterType: "simulated", name: "Demo" });
    expect(announced).toEqual(["Saved Demo: authentication with the provider succeeded."]);
    expect(root.querySelector("form")).toBeNull();
    expect(calls.filter((call) => call.method === "get")).toHaveLength(2);
  });

  it("shows the notice on change, fills in no secret, and never shows a typed one", async () => {
    const { root, announced, calls } = await setup(() =>
      saved({ ...savedView, name: "Azure lab 2" }, { ok: false, providerError: "Bad secret." }),
    );
    update(() => buttonByText(itemOf(root, "Azure lab"), T.change).click());
    const form = query(root, "form");
    expect(textOf(form)).toContain(T.readNotice);
    expect(textOf(form)).toContain(`Identifier: ${SAVED}`);
    const secrets = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(secrets.length).toBeGreaterThan(0);
    expect(secrets.every((input) => input.value === "")).toBe(true);
    expect(textOf(form)).toContain(T.storedHint);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    type(root, "Name", "Azure lab 2");
    type(root, "Client secret", "s3cr3t-value");
    update(() => buttonByText(root, T.save).click());
    await settle();
    const put = calls.find((call) => call.method === "put");
    expect(put?.path).toBe(`/api/admin/cloud-connections/${SAVED}`);
    expect(put?.body).toEqual({
      adapterType: "azure",
      name: "Azure lab 2",
      credentials: { clientSecret: "s3cr3t-value" },
    });
    const message = "Saved Azure lab 2: authentication with the provider failed. Bad secret.";
    expect(announced).toEqual([message]);
    expect(textOf(root)).toContain(message);
    expect(textOf(root)).not.toContain("s3cr3t-value");
  });
});

// ---- keyless-connections task 18.2: the Connection_Kind -------------------------------------

/** A deployment that offers every Connection_Kind. */
const FULL_SETUP: ConnectionSetupView = {
  storedKeysAllowed: true,
  aws: {
    alwaysOn: {
      rackwalkRoleArn: "arn:aws:iam::111122223333:role/Rackwalk",
      externalId: "rw-ext-1234",
      quickCreateLink: "https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate",
      trustPolicy: '{"Statement":"trust"}',
      readPolicy: '{"Statement":"read"}',
    },
  },
  azure: {
    entraApp: { clientId: "app-1", redirectUri: "https://rackwalk.example/auth/cloud/callback" },
  },
};

const DRAFT = { draftId: "draft-1", connectionId: "new-1" };

/** A DraftSignInRunner that records each start and choice and lets the test drive the attempt. */
function fakeRunner() {
  const started: {
    draftId: string;
    onOutcome(outcome: DraftSignInOutcome): void;
    onProgress(progress: CloudSignInProgress): void;
  }[] = [];
  const chosen: [string, string][] = [];
  const runner: DraftSignInRunner = {
    start: (draftId, handlers) => {
      started.push({ draftId, ...handlers });
      return { cancel: () => {} };
    },
    choose: async (pendingId, choiceId) => {
      chosen.push([pendingId, choiceId]);
      return { kind: "submitted" };
    },
  };
  return { runner, started, chosen };
}

async function setupKinds(
  options: {
    setupView?: ConnectionSetupView;
    views?: ConnectionView[];
    answer?: (call: Call) => unknown;
  } = {},
) {
  const announced: string[] = [];
  const { client, calls } = fakeClient(
    options.views ?? [],
    options.answer ??
      ((call) => (call.path === "/api/admin/connection-drafts" ? DRAFT : { ok: true })),
    options.setupView ?? FULL_SETUP,
  );
  const fake = fakeRunner();
  const root = mount(
    h(ConnectionsPanel, {
      api: createAdminApi(client),
      announce: (text) => announced.push(text),
      draftSignIn: fake.runner,
    }),
  );
  await settle();
  return { root, announced, calls, ...fake };
}

/** Opens a create form of the adapter type and lets the setup load. */
async function createForm(root: HTMLElement, adapterType: "aws" | "azure"): Promise<void> {
  update(() => buttonByText(root, T.create).click());
  const select = query<HTMLSelectElement>(root, "#rw-connection-adapterType");
  update(() => {
    select.value = adapterType;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

function chooseKind(root: HTMLElement, kind: string): void {
  update(() => query<HTMLInputElement>(root, `#rw-connection-connectionKind-${kind}`).click());
}

function kindLabels(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((input) =>
    textOf(query(root, `label[for="${input.id}"]`)),
  );
}

function saveButton(root: HTMLElement): HTMLButtonElement {
  return buttonByText(root, T.save) as HTMLButtonElement;
}

describe("ConnectionsPanel Connection_Kinds", () => {
  it("offers the kind choice first, and only the kinds that the deployment offers", async () => {
    const { root, calls } = await setupKinds({
      setupView: { storedKeysAllowed: false, aws: { alwaysOn: null }, azure: { entraApp: null } },
    });
    await createForm(root, "aws");
    expect(calls.some((call) => call.path === "/api/admin/connection-setup")).toBe(true);
    expect(kindLabels(root)).toEqual(["Quick_Connect"]);
    expect(textOf(query(root, "form"))).toContain(T.kindChoose);
    expect(root.querySelector("#rw-connection-name")).toBeNull();

    const select = query<HTMLSelectElement>(root, "#rw-connection-adapterType");
    update(() => {
      select.value = "azure";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(kindLabels(root)).toEqual([]);
    expect(textOf(query(root, "form"))).toContain(T.kindNone);
  });

  it("runs AWS Quick_Connect: Sign in, the user code, the role choice, and Save", async () => {
    const created: ConnectionView = {
      id: "new-1" as ConnectionId,
      name: "AWS lab",
      adapterType: "aws",
      connectionKind: "quick-connect",
      capabilityRemovals: [],
      excludedResourceTypes: [],
      credentialNames: [],
      definedInConfiguration: false,
    };
    const { root, announced, calls, started, chosen } = await setupKinds({
      answer: (call) =>
        call.path === "/api/admin/connection-drafts" ? DRAFT : saved(created, { ok: true }),
    });
    await createForm(root, "aws");
    expect(kindLabels(root)).toEqual(["Quick_Connect", "Always_On", "Stored_Key"]);
    chooseKind(root, "quick-connect");
    expect(buttonTexts(root)).not.toContain(T.test);
    expect(saveButton(root).disabled).toBe(true);

    type(root, "Name", "AWS lab");
    type(root, "IAM Identity Center Region", "eu-west-1");
    type(root, "IAM Identity Center start URL", "https://lab.awsapps.com/start");
    update(() => buttonByText(root, T.signIn).click());
    await settle();
    expect(calls.find((call) => call.path === "/api/admin/connection-drafts")?.body).toEqual({
      adapterType: "aws",
      connectionKind: "quick-connect",
      name: "AWS lab",
      region: "eu-west-1",
      issuerUrl: "https://lab.awsapps.com/start",
    });
    const attempt = started[0];
    expect(attempt?.draftId).toBe("draft-1");
    if (attempt === undefined) throw new Error("no sign-in started");

    update(() => attempt.onProgress({ stage: "approve", userCode: "WXYZ-1234", expiresAt: 0 }));
    expect(textOf(root)).toContain("WXYZ-1234");
    expect(textOf(root)).toContain("Approve only where AWS shows the code WXYZ-1234.");

    update(() =>
      attempt.onProgress({
        stage: "choose",
        pendingId: "p-1",
        choices: [{ id: "c-1", label: "ReadOnly in AWS account 123456789012" }],
      }),
    );
    expect(textOf(root)).toContain(T.chooseAws);
    update(() => buttonByText(root, "ReadOnly in AWS account 123456789012").click());
    await settle();
    expect(chosen).toEqual([["p-1", "c-1"]]);

    update(() =>
      attempt.onOutcome({
        draftId: "draft-1",
        kind: "connected",
        selectionLabel: "ReadOnly in AWS account 123456789012",
      }),
    );
    expect(textOf(root)).toContain("Chosen: ReadOnly in AWS account 123456789012.");
    expect(textOf(root)).toContain(
      "Every signed-in User sees everything that the role ReadOnly can read in AWS account 123456789012, and only while a User who holds that role is connected.",
    );
    expect(saveButton(root).disabled).toBe(false);

    update(() => saveButton(root).click());
    await settle();
    const post = calls.find(
      (call) => call.method === "post" && call.path === "/api/admin/cloud-connections",
    );
    expect(post?.body).toMatchObject({
      adapterType: "aws",
      connectionKind: "quick-connect",
      draftId: "draft-1",
      name: "AWS lab",
    });
    expect(announced.at(-1)).toBe("Saved AWS lab: authentication with the provider succeeded.");
  });

  it("shows AWS Always_On with the ExternalId, policies, link, roleArn, and Test", async () => {
    const { root, calls } = await setupKinds();
    await createForm(root, "aws");
    chooseKind(root, "always-on");
    const form = query(root, "form");
    expect(textOf(form)).toContain("rw-ext-1234");
    expect(textOf(form)).toContain('{"Statement":"trust"}');
    expect(textOf(form)).toContain('{"Statement":"read"}');
    expect(textOf(form)).toContain(
      "Every signed-in User sees everything that the role RackwalkReader can read, at all times.",
    );
    const link = [...form.querySelectorAll("a")].find((a) => textOf(a) === T.quickCreateLink);
    expect(link?.getAttribute("href")).toBe(FULL_SETUP.aws.alwaysOn?.quickCreateLink);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    type(root, "Name", "AWS prod");
    type(
      root,
      "Role ARN of the RackwalkReader role",
      "arn:aws:iam::123456789012:role/RackwalkReader",
    );
    type(root, "IAM Identity Center Region", "eu-west-1");
    type(root, "IAM Identity Center start URL", "https://prod.awsapps.com/start");
    type(root, "AWS account ID", "123456789012");
    update(() => buttonByText(root, T.test).click());
    await settle();
    expect(
      calls.find((call) => call.path === "/api/admin/cloud-connections/test")?.body,
    ).toMatchObject({
      adapterType: "aws",
      connectionKind: "always-on",
      name: "AWS prod",
      credentials: { roleArn: "arn:aws:iam::123456789012:role/RackwalkReader" },
    });
  });

  it("enables Azure Always_On Save once verified, and drops the check on a scope change", async () => {
    const { root, calls, started } = await setupKinds();
    await createForm(root, "azure");
    chooseKind(root, "always-on");
    type(root, "Name", "Azure prod");
    type(root, "Tenant ID", "tenant-9");
    type(root, "Subscription ID", "sub-7");
    const form = query(root, "form");
    expect(textOf(form)).toContain(
      "az role assignment create --assignee app-1 --role Reader --scope /subscriptions/sub-7",
    );
    const consent = [...form.querySelectorAll("a")].find((a) => textOf(a) === T.consentLink);
    expect(consent?.getAttribute("href")).toBe(
      "https://login.microsoftonline.com/tenant-9/adminconsent?client_id=app-1",
    );
    expect(saveButton(root).disabled).toBe(true);

    update(() => buttonByText(root, T.verify).click());
    await settle();
    expect(calls.find((call) => call.path === "/api/admin/connection-drafts")?.body).toEqual({
      adapterType: "azure",
      connectionKind: "always-on",
      name: "Azure prod",
      tenantId: "tenant-9",
      subscriptionId: "sub-7",
    });
    update(() => started[0]?.onOutcome({ draftId: "draft-1", kind: "connected" }));
    expect(textOf(root)).toContain(T.verified);
    expect(saveButton(root).disabled).toBe(false);

    type(root, "Subscription ID", "sub-8");
    expect(textOf(root)).not.toContain(T.verified);
    expect(saveButton(root).disabled).toBe(true);
  });

  it("shows the consent link of a failed Azure Quick_Connect sign-in", async () => {
    const { root, started } = await setupKinds();
    await createForm(root, "azure");
    chooseKind(root, "quick-connect");
    expect(textOf(query(root, "form"))).toContain(
      "Every signed-in User sees everything that a reader of the whole subscription can read, and only while such a User is connected.",
    );
    type(root, "Name", "Azure lab");
    update(() => buttonByText(root, T.signIn).click());
    await settle();
    const url = "https://login.microsoftonline.com/t-1/adminconsent?client_id=app-1";
    update(() =>
      started[0]?.onOutcome({
        draftId: "draft-1",
        kind: "failed",
        reason: "Admin consent is required.",
        adminConsentUrl: url,
      }),
    );
    expect(textOf(root)).toContain("Admin consent is required.");
    const links = [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toContain(url);
    expect(saveButton(root).disabled).toBe(true);
  });

  it("tells the Administrator to change the kind or delete a row with refused stored keys", async () => {
    const refused: ConnectionView = {
      ...savedView,
      connectionKind: "stored-key",
      storedKeysRefused: true,
    };
    const { root } = await setupKinds({
      views: [refused],
      setupView: { ...FULL_SETUP, storedKeysAllowed: false },
    });
    const item = itemOf(root, "Azure lab");
    expect(textOf(item)).toContain(T.storedKeysRefused);
    expect(detail(item, "Connection_Kind")).toBe("Stored_Key");

    update(() => buttonByText(item, T.change).click());
    await settle();
    expect(kindLabels(root)).toEqual(["Quick_Connect", "Always_On", "Stored_Key"]);
    expect(textOf(query(root, "form"))).toContain(STORED_KEY_WHO_SEES);
  });
});
