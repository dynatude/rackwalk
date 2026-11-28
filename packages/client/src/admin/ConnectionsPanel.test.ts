// @vitest-environment happy-dom
// DOM tests of the ConnectionsPanel (administration tasks.md, task 14.6; Req 1.8, 1.10, 1.16,
// 1.17): the list shows each identifier and the names of the stored credentials, never a value;
// a Backend_Configuration Cloud_Connection offers no change or delete; the create and change forms
// show the notice that every signed-in User sees what the credentials can read; results are
// announced for the Screen_Reader_Live_Region; and the panel passes an axe check.
//
// The panel runs on the real `createAdminApi` over a fake BackendClient.
import type { ConnectionId, ConnectionSaved, ConnectionView } from "@rackwalk/contract";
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
import type { BackendClient } from "../transport/backend-client.js";
import { createAdminApi } from "./admin-api.js";
import { ConnectionsPanel, CONNECTIONS_PANEL_TEXTS as T } from "./ConnectionsPanel.js";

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

/** A fake BackendClient: `get` lists `views`, `post` and `put` answer through `answer`. */
function fakeClient(views: ConnectionView[], answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const unused = () => Promise.reject(new Error("unused"));
  const client = {
    get: async (path: string) => {
      calls.push({ method: "get", path });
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
