// @vitest-environment happy-dom
// DOM tests of the RecordsPanel (administration tasks.md, task 14.4; design choice 15; Req 1.11,
// 1.14, 3.16, 5.13): the records grouped by Cloud_Connection with source, kind, keys, and problem
// text, the reload, a failed request with its message, the announcements, and an axe check.
//
// The panel runs on the real `createAdminApi` over a fake BackendClient `get`.
import type {
  AdminRecordsResponse,
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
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
import { type BackendClient, BackendHttpError } from "../transport/backend-client.js";
import { createAdminApi } from "./admin-api.js";
import { RecordsPanel } from "./RecordsPanel.js";
import { RECORDS_PANEL_TEXTS } from "./records-model.js";

const LAB = "lab" as ConnectionId;
const PROD = "prod" as ConnectionId;

function response(): AdminRecordsResponse {
  return {
    byConnection: [
      {
        connectionId: LAB,
        connectionName: "Lab",
        records: [
          {
            source: "health",
            problem: {
              kind: "unmatched-health-signals",
              connectionId: LAB,
              problem: "No Health_Rule matched the Health_Signals.",
              itemKey: "lab:vm-1" as EntityKey,
              itemKind: "VM" as KindName,
              values: [{ itemKey: "lab:vm-1" as EntityKey, signal: "status", value: "odd" }],
            },
          },
          {
            source: "inventory",
            problem: {
              kind: "topology-entry-superseded",
              connectionId: LAB,
              problem: "The provider reports the entity.",
              dataHall: "lab:region-1" as DataHallId,
              entryCategory: "entity",
              key: "lab:switch-1" as EntityKey,
            },
          },
        ],
      },
      { connectionId: PROD, connectionName: "Production", records: [] },
    ],
  };
}

type Answer = { ok: true; body: unknown } | { ok: false; error: unknown };

/** A fake `get` that answers each call from the queue; other helpers are unused. */
function fakeClient(answers: Answer[]): { client: BackendClient; paths: string[] } {
  const paths: string[] = [];
  const unused = () => Promise.reject(new Error("unused"));
  const client = {
    get: async (path: string) => {
      paths.push(path);
      const answer = answers.shift();
      if (answer === undefined) throw new Error("no answer queued");
      if (!answer.ok) throw answer.error;
      return answer.body;
    },
    post: unused,
    postText: unused,
    getText: unused,
    put: unused,
    delete: unused,
  } as unknown as BackendClient;
  return { client, paths };
}

/** Lets the pending records request answer and flushes the renders that follow. */
async function settle(): Promise<void> {
  await updateAsync(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

async function setup(answers: Answer[]) {
  const announced: string[] = [];
  const { client, paths } = fakeClient(answers);
  const root = mount(
    h(RecordsPanel, { api: createAdminApi(client), announce: (text) => announced.push(text) }),
  );
  await settle();
  return { root, announced, paths };
}

/** The heading of each Cloud_Connection group. */
function groupTexts(root: HTMLElement): string[] {
  return [...root.querySelectorAll("h3")].map(textOf);
}

afterEach(() => {
  cleanUpOverlays();
});

describe("RecordsPanel", () => {
  it("shows the records grouped by Cloud_Connection with source, kind, keys, and problem", async () => {
    const { root, announced, paths } = await setup([{ ok: true, body: response() }]);
    expect(paths).toEqual(["/api/admin/records"]);
    expect(textOf(query(root, "h2"))).toBe(RECORDS_PANEL_TEXTS.heading);
    expect(groupTexts(root)).toEqual(["Lab (lab)", "Production (prod)"]);

    const items = [...root.querySelectorAll("li")];
    expect(items).toHaveLength(2);
    const [health, superseded] = items.map(textOf);
    expect(health).toContain("unmatched-health-signals");
    expect(health).toContain("No Health_Rule matched the Health_Signals.");
    expect(health).toContain("Health_Aggregator");
    expect(health).toContain("lab:vm-1");
    expect(superseded).toContain("topology-entry-superseded");
    expect(superseded).toContain("Inventory_Service");
    expect(superseded).toContain("lab:switch-1");
    expect(textOf(root)).toContain(RECORDS_PANEL_TEXTS.noRecords);
    expect(announced).toEqual(["Records loaded: 2 records in 2 Cloud_Connections."]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("reloads on its control and keeps focus on it", async () => {
    const changed = response();
    changed.byConnection[1]?.records.push({
      source: "state-sync",
      problem: { kind: "store-failed", connectionId: PROD, problem: "The store failed." },
    });
    const { root, announced } = await setup([
      { ok: true, body: response() },
      { ok: true, body: changed },
    ]);
    const reload = buttonByText(root, RECORDS_PANEL_TEXTS.reload);
    reload.focus();
    update(() => reload.click());
    expect(textOf(root)).toContain(RECORDS_PANEL_TEXTS.loading);
    await settle();
    expect(root.querySelectorAll("li")).toHaveLength(3);
    expect(textOf(root)).toContain("store-failed");
    expect(textOf(root)).toContain("State_Sync");
    expect(document.activeElement).toBe(reload);
    expect(announced.at(-1)).toBe("Records loaded: 3 records in 2 Cloud_Connections.");
  });

  it("shows the failure message of a refused request", async () => {
    const { root, announced } = await setup([
      { ok: false, error: new BackendHttpError(403, "/api/admin/records") },
    ]);
    const message = `${RECORDS_PANEL_TEXTS.failedPrefix} Your Role does not permit this action.`;
    expect(textOf(root)).toContain(message);
    expect(root.querySelectorAll("h3")).toHaveLength(0);
    expect(announced).toEqual([message]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("states that there are no Cloud_Connections", async () => {
    const { root } = await setup([{ ok: true, body: { byConnection: [] } }]);
    expect(textOf(root)).toContain(RECORDS_PANEL_TEXTS.noConnections);
  });
});
