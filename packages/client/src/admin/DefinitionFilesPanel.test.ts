// @vitest-environment happy-dom
// DOM tests of the DefinitionFilesPanel (administration tasks.md, task 14.6; Req 3.1, 5.1): an
// upload shows every reported error, or that the file is valid with an apply control, the results
// are announced for the Screen_Reader_Live_Region, and the panel passes an axe check.
//
// The panel runs on the real `createAdminApi` over a fake BackendClient `postText` and `post`.
import type { AdminUploadResult } from "@rackwalk/contract";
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
import type { BackendClient, DefinitionKind } from "../transport/backend-client.js";
import { createAdminApi } from "./admin-api.js";
import { DefinitionFilesPanel, DEFINITION_PANEL_TEXTS as T } from "./DefinitionFilesPanel.js";

interface Call {
  method: "post" | "postText";
  path: string;
  body?: unknown;
}

/** A fake BackendClient: an upload answers `upload`, an apply answers 204. */
function fakeClient(upload: AdminUploadResult) {
  const calls: Call[] = [];
  const unused = () => Promise.reject(new Error("unused"));
  const client = {
    postText: async (path: string, text: string) => {
      calls.push({ method: "postText", path, body: text });
      return { status: 200, body: upload };
    },
    post: async (path: string) => {
      calls.push({ method: "post", path });
      return { status: 204, body: undefined };
    },
    get: unused,
    getText: unused,
    put: unused,
    delete: unused,
  } as unknown as BackendClient;
  return { client, calls };
}

/** Lets the pending requests answer and flushes the renders that follow. */
async function settle(): Promise<void> {
  await updateAsync(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

function setup(kind: DefinitionKind, upload: AdminUploadResult) {
  const announced: string[] = [];
  const { client, calls } = fakeClient(upload);
  const root = mount(
    h(DefinitionFilesPanel, {
      kind,
      api: createAdminApi(client),
      dataHalls: null,
      announce: (text) => announced.push(text),
    }),
  );
  return { root, announced, calls };
}

/** Chooses a file with `text` in the panel's file control. */
async function choose(root: HTMLElement, name: string, text: string): Promise<void> {
  const input = query<HTMLInputElement>(root, 'input[type="file"]');
  const file = new File([text], name, { type: "application/json" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  update(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

afterEach(() => {
  cleanUpOverlays();
});

describe("DefinitionFilesPanel", () => {
  it("shows every error of an invalid upload and offers no apply", async () => {
    const { root, announced, calls } = setup("topology", {
      valid: false,
      errors: [
        { reason: "Unexpected token", line: 3, column: 7 },
        { reason: "Unknown Cloud_Connection", path: ["connections", 0, "id"] },
        { reason: "The file names no Data_Hall" },
      ],
    });
    expect(textOf(query(root, "h2"))).toBe(T.topology.heading);
    await choose(root, "topology.json", '{"connections": [');
    expect(calls).toEqual([
      { method: "postText", path: "/api/admin/topology-definitions", body: '{"connections": [' },
    ]);
    const result = query(root, "#rw-topology-definitions-result");
    expect(textOf(result)).toContain("topology.json");
    expect(textOf(result)).toContain(T.invalid);
    expect([...result.querySelectorAll("li")].map(textOf)).toEqual([
      "Line 3, column 7: Unexpected token",
      "connections.0.id: Unknown Cloud_Connection",
      "The file names no Data_Hall",
    ]);
    expect(buttonTexts(root)).not.toContain(T.apply);
    expect(announced).toEqual([`${T.invalid} 3 errors reported.`]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("offers the apply control for a valid upload and applies its token", async () => {
    const { root, announced, calls } = setup("layout", { valid: true, token: "tok-1" });
    expect(textOf(query(root, "h2"))).toBe(T.layout.heading);
    await choose(root, "layout.json", "{}");
    expect(textOf(root)).toContain(T.valid);
    expect(announced).toEqual([T.valid]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => buttonByText(root, T.apply).click());
    await settle();
    expect(calls).toEqual([
      { method: "postText", path: "/api/admin/layout-definitions", body: "{}" },
      { method: "post", path: "/api/admin/layout-definitions/tok-1/apply" },
    ]);
    expect(textOf(root)).toContain(T.applied);
    expect(buttonTexts(root)).not.toContain(T.apply);
    expect(announced).toEqual([T.valid, T.applied]);
  });
});

function buttonTexts(root: ParentNode): string[] {
  return [...root.querySelectorAll("button")].map(textOf);
}
