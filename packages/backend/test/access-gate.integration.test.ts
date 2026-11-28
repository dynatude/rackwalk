// Integration test of the access gate on a started backend (access-and-audit tasks.md, task 9.4;
// design choices 3, 4, and 5; Req 1.1, 1.2, 2.1, 2.2, 4.3). The whole backend runs in-process
// through `createBackend` (`test/support/signed-in-backend.ts`: `plainHttpForTests`, the fake
// Identity_Provider, and a MemoryAuditOutput) with one seeded simulated Cloud_Connection, on fake
// time that the tests never move. Requests go over real HTTP and the State_Sync socket over a real
// WebSocket. Users sign in through the real `/auth/sign-in` and `/auth/callback` routes.
//
// administration adds the routes that only Administrators may use, so the test registers a stub
// route on the backend's server before it starts: `/api/test/cloud-connections/:connectionId`,
// declaring the action `manage-cloud-connections`, with a GET and a POST whose handlers count
// their runs. The gate in front of it is the one that `createBackend` wires.
import { once } from "node:events";
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type ConnectionId,
  HALL_DATA_ROUTES,
  SESSION_ENDED_CLOSE_CODE,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { authorizationReason } from "../src/audit/audit-entry.js";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { crossOriginBody, forbiddenBody, unauthenticatedBody } from "../src/server/http-errors.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { createSignedInBackend, type SignedInBackend } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);
const LAB = "lab" as ConnectionId;
const OTHER_ORIGIN = "https://elsewhere.test.invalid";

/** The stub route of an Administrator-only action (file header). */
const STUB_ROUTE = "/api/test/cloud-connections/:connectionId";
const STUB_ACTION = "manage-cloud-connections";
const stubUrl = (base: string, connectionId: string): string =>
  `${base}/api/test/cloud-connections/${encodeURIComponent(connectionId)}`;

const CONFIG = {
  storage: { sqlitePath: ":memory:" },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 9_404,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
      },
    },
  ],
};

interface Started {
  readonly signedIn: SignedInBackend;
  readonly url: string;
  /** The runs of the stub route's handlers, by method. */
  readonly runs: Map<string, number>;
  readonly problems: BackendProblem[];
}

const running: SignedInBackend[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const { backend } of running.splice(0)) await backend.stop();
});

/** Creates the backend, registers the stub route on its server, and starts it. */
async function started(): Promise<Started> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const signedIn = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    timers: time,
    ticker,
    env: {},
    listen: { host: "127.0.0.1", port: 0 },
    onProblem: (problem) => problems.push(problem),
  });
  running.push(signedIn);

  const runs = new Map<string, number>();
  const handler = (method: string) => async (request: { params: unknown }) => {
    runs.set(method, (runs.get(method) ?? 0) + 1);
    return { ran: method, params: request.params };
  };
  const access = { kind: "action", action: STUB_ACTION } as const;
  signedIn.backend.server.get(STUB_ROUTE, { config: { access } }, handler("GET"));
  signedIn.backend.server.post(STUB_ROUTE, { config: { access } }, handler("POST"));

  const { url } = await signedIn.start();
  return { signedIn, url, runs, problems };
}

/** The Audit_Entries recorded after the first `from` lines. */
function entriesSince(signedIn: SignedInBackend, from: number): Record<string, unknown>[] {
  return signedIn.auditOutput.entries.slice(from) as Record<string, unknown>[];
}

describe("the access gate on a started backend", () => {
  it("redirects a page request without a cookie to /auth/sign-in with the path and query (Req 1.1)", async () => {
    const { url, signedIn } = await started();

    for (const path of ["/", "/halls/lab%3Aregion-1?view=2d"]) {
      const response = await fetch(`${url}${path}`, { redirect: "manual" });
      await response.arrayBuffer();
      expect(response.status, path).toBe(302);
      const location = new URL(response.headers.get("location") ?? "", url);
      expect(location.pathname, path).toBe(AUTH_PATHS.signIn);
      // The path and query as the browser sent them, percent-encoding included.
      expect(location.searchParams.get("returnTo"), path).toBe(path);
    }
    expect(signedIn.auditOutput.lines).toEqual([]);
  });

  it("answers an /api request without a cookie with a 401 (Req 1.2)", async () => {
    const { url, runs, signedIn } = await started();

    for (const path of [
      HALL_DATA_ROUTES.dataHallList,
      ACCESS_ROUTES.session,
      "/api/test/cloud-connections/lab",
    ]) {
      const response = await fetch(`${url}${path}`, { redirect: "manual" });
      expect(response.status, path).toBe(401);
      expect(await response.json(), path).toEqual(unauthenticatedBody());
      expect(response.headers.get("location"), path).toBeNull();
    }
    expect(runs.size).toBe(0);
    expect(signedIn.auditOutput.lines).toEqual([]);
  });

  it("accepts a State_Sync upgrade without a Session and closes it with 4401, unregistered", async () => {
    const { url, signedIn } = await started();

    const socket = new WebSocket(`${url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
      headers: { origin: signedIn.origin },
    });
    sockets.push(socket);
    socket.on("error", () => {});
    const [code] = (await once(socket, "close")) as [number, Buffer];

    expect(code).toBe(SESSION_ENDED_CLOSE_CODE);
    expect(signedIn.backend.hub.clientCount).toBe(0);
    expect(signedIn.auditOutput.lines).toEqual([]);
  });

  it("rejects a cross-origin POST with a 403 and writes no Audit_Entry (design choice 4)", async () => {
    const { url, runs, signedIn } = await started();
    const admin = await signedIn.signIn("Administrator");
    const before = signedIn.auditOutput.lines.length;

    for (const [path, origin] of [
      [ACCESS_ROUTES.activity, OTHER_ORIGIN],
      [AUTH_PATHS.signOut, OTHER_ORIGIN],
      [stubUrl("", "lab"), OTHER_ORIGIN],
      [stubUrl("", "lab"), undefined],
    ] as const) {
      const headers: Record<string, string> = { cookie: admin.cookie };
      if (origin !== undefined) headers.origin = origin;
      const response = await fetch(`${url}${path}`, { method: "POST", headers });
      expect(response.status, `${path} from ${origin}`).toBe(403);
      expect(await response.json()).toEqual(crossOriginBody());
    }
    expect(runs.size).toBe(0);
    expect(entriesSince(signedIn, before)).toEqual([]);

    // The Session survived the rejected sign-out: the same cookie still reads it.
    const session = await fetch(`${url}${ACCESS_ROUTES.session}`, {
      headers: { cookie: admin.cookie },
    });
    await session.arrayBuffer();
    expect(session.status).toBe(200);
  });

  it("denies a manage-* route to a Member with exactly one Audit_Entry and allows it for an Administrator (Req 2.1, 2.2, 4.3)", async () => {
    const { url, runs, signedIn, problems } = await started();
    const member = await signedIn.signIn("Member");
    const admin = await signedIn.signIn("Administrator");

    // The Member: a GET and a same-origin POST are each denied before the handler runs.
    for (const method of ["GET", "POST"] as const) {
      const before = signedIn.auditOutput.lines.length;
      const response = await fetch(stubUrl(url, "lab"), {
        method,
        headers: member.headers,
      });
      expect(response.status, method).toBe(403);
      expect(await response.json(), method).toEqual(forbiddenBody());

      const entries = entriesSince(signedIn, before);
      expect(entries, method).toHaveLength(1);
      const [entry] = entries;
      expect(entry).toMatchObject({
        record: "rackwalk-audit",
        eventType: "authorization-error",
        user: {
          identity: { issuer: member.identity.issuer, subject: member.identity.subject },
        },
        role: "Member",
        action: STUB_ACTION,
        target: { type: "route", path: STUB_ROUTE, params: { connectionId: "lab" } },
        outcome: "Rejected",
        reason: authorizationReason("Member", STUB_ACTION),
      });
      expect(typeof entry?.id).toBe("string");
      expect(typeof entry?.clientIp).toBe("string");
    }
    expect(runs.size).toBe(0);

    // The Administrator: both run, and the gate writes no Audit_Entry.
    const before = signedIn.auditOutput.lines.length;
    for (const method of ["GET", "POST"] as const) {
      const response = await fetch(stubUrl(url, "lab"), {
        method,
        headers: admin.headers,
      });
      expect(response.status, method).toBe(200);
      expect(await response.json(), method).toEqual({
        ran: method,
        params: { connectionId: "lab" },
      });
    }
    expect(runs.get("GET")).toBe(1);
    expect(runs.get("POST")).toBe(1);
    expect(entriesSince(signedIn, before)).toEqual([]);

    // Every recorded Audit_Entry identifier is unique.
    const ids = signedIn.auditOutput.entries.map((entry) => (entry as { id: string }).id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(problems).toEqual([]);
  });

  it("allows a Member the routes that every Role may use (Req 2.1)", async () => {
    const { url, signedIn } = await started();
    const member = await signedIn.signIn("Member");
    const before = signedIn.auditOutput.lines.length;

    for (const path of [HALL_DATA_ROUTES.dataHallList, ACCESS_ROUTES.session]) {
      const response = await fetch(`${url}${path}`, { headers: { cookie: member.cookie } });
      await response.arrayBuffer();
      expect(response.status, path).toBe(200);
    }
    expect(entriesSince(signedIn, before)).toEqual([]);
  });
});
