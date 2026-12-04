import {
  type AdminErrorBody,
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  CONSOLE_LINK_KEY_PARAMETER,
  type ConnectionId,
  type DataHallId,
  decodeSearchCursor,
  HALL_DATA_ROUTES,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OpenDataHallsAck,
  type OperationUpdateMessage,
  SESSION_ENDED_CLOSE_CODE,
  type SearchCursor,
  type SearchRecord,
  STATE_SYNC_PATH,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, expectTypeOf, it } from "vitest";
import { at, fakeFetch, fakeWebSocketCtor } from "../../test/support/fake-transport.js";
import {
  ADMIN_OTHER_STATUS_MESSAGE,
  ADMIN_STATUS_MESSAGES,
  ADMIN_UNREACHABLE_MESSAGE,
  createAdminApi,
} from "../admin/admin-api.js";
import {
  type BackendClient,
  BackendHttpError,
  createAdminRequests,
  createBackendClient,
  dispositionFileName,
  type FetchInit,
  type FetchLike,
  parseServerMessage,
  type ResponseLike,
  type SessionServerMessage,
  type SocketHandlers,
  searchUrl,
  stateSyncUrl,
  type WebSocketCtor,
} from "./backend-client.js";

const hallId = "conn-1:eu-west-1" as DataHallId;
const BASE = "http://localhost:5173";

function recordingHandlers() {
  const events = {
    acks: [] as OpenDataHallsAck[],
    updates: [] as StateSyncUpdate[],
    opens: 0,
    closes: 0,
  };
  const handlers: SocketHandlers = {
    onAck: (ack) => events.acks.push(ack),
    onUpdate: (update) => events.updates.push(update),
    onOpen: () => {
      events.opens += 1;
    },
    onClose: () => {
      events.closes += 1;
    },
  };
  return { events, handlers };
}

function socketClient() {
  const { Ctor, sockets } = fakeWebSocketCtor();
  const warnings: { message: string; detail: Record<string, unknown> | undefined }[] = [];
  const client = createBackendClient({
    baseUrl: BASE,
    fetch: () => Promise.reject(new Error("fetch is not used by the socket tests")),
    WebSocket: Ctor,
    logger: { warn: (message, detail) => warnings.push({ message, detail }) },
  });
  return { client, sockets, warnings };
}

describe("the State_Sync socket", () => {
  it("sends each open set whole, queued until the socket opens", () => {
    const { client, sockets } = socketClient();
    const { events, handlers } = recordingHandlers();
    const handle = client.connect(handlers);
    const socket = at(sockets, 0, "socket");
    expect(socket.url).toBe(`ws://localhost:5173${STATE_SYNC_PATH}`);

    handle.setOpenDataHalls([]);
    expect(socket.sent).toEqual([]);
    socket.fireOpen();
    expect(events.opens).toBe(1);
    handle.setOpenDataHalls([hallId]);
    expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
      { type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls: [] },
      { type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls: [hallId] },
    ]);
  });

  it("drops and logs a malformed message and keeps the socket open", () => {
    const { client, sockets, warnings } = socketClient();
    const { events, handlers } = recordingHandlers();
    client.connect(handlers);
    const socket = at(sockets, 0, "socket");
    socket.fireOpen();

    socket.fireMessage("{not json");
    socket.fireMessage(JSON.stringify({ connectionId: "c", parts: [{ kind: "unknown" }] }));
    expect(warnings).toHaveLength(2);
    expect(JSON.stringify(warnings)).not.toContain("unknown");
    expect(events.acks).toEqual([]);
    expect(events.updates).toEqual([]);
    expect(socket.closeCode).toBeUndefined();
    expect(events.closes).toBe(0);

    // The socket still delivers what follows, telling the ack from the update.
    socket.fireMessage(JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: [hallId] }));
    socket.fireMessage(JSON.stringify({ connectionId: "c", parts: [] }));
    expect(events.acks).toEqual([{ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: [hallId] }]);
    expect(events.updates).toEqual([{ connectionId: "c", parts: [] }]);
  });

  it("reports a lost socket once, and nothing after the client closes it", () => {
    const { client, sockets } = socketClient();
    const lost = recordingHandlers();
    client.connect(lost.handlers);
    at(sockets, 0).fireClose();
    at(sockets, 0).fireClose();
    expect(lost.events.closes).toBe(1);

    const closed = recordingHandlers();
    const handle = client.connect(closed.handlers);
    const socket = at(sockets, 1);
    socket.fireOpen();
    handle.close();
    expect(socket.closeCode).toBe(1000);
    socket.fireMessage(JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: [] }));
    socket.fireClose();
    expect(closed.events).toEqual({ acks: [], updates: [], opens: 1, closes: 0 });
  });
});

describe("the hall data requests", () => {
  it("returns the Date header with the body and rejects a non-2xx status", async () => {
    const hallPath = new URL(layoutAndStatePath(hallId), BASE).pathname;
    const { fetch, requests } = fakeFetch((url) =>
      url.pathname === hallPath
        ? {
            status: 200,
            body: { dataHall: { id: hallId } },
            headers: { Date: "Tue, 24 Nov 2026 10:00:00 GMT" },
          }
        : { status: 404 },
    );
    const { Ctor } = fakeWebSocketCtor();
    const client = createBackendClient({
      baseUrl: BASE,
      fetch,
      WebSocket: Ctor,
      logger: { warn: () => {} },
      now: () => 1_234,
    });

    await expect(client.fetchLayoutAndState(hallId)).resolves.toEqual({
      body: { dataHall: { id: hallId } },
      dateHeader: "Tue, 24 Nov 2026 10:00:00 GMT",
      receivedAt: 1_234,
    });
    const failure = client.fetchDataHallList();
    await expect(failure).rejects.toBeInstanceOf(BackendHttpError);
    await expect(failure).rejects.toMatchObject({
      status: 404,
      path: HALL_DATA_ROUTES.dataHallList,
    });
    expect(requests).toEqual([
      new URL(layoutAndStatePath(hallId), BASE).toString(),
      new URL(HALL_DATA_ROUTES.dataHallList, BASE).toString(),
    ]);
  });
});

describe("the injected browser types", () => {
  it("accept the browser's fetch and WebSocket", () => {
    expectTypeOf(fetch).toExtend<FetchLike>();
    expectTypeOf(WebSocket).toExtend<WebSocketCtor>();
  });
});

describe("parseServerMessage", () => {
  it("reads an acknowledgement", () => {
    const text = JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: [hallId] });
    expect(parseServerMessage(text)).toEqual({
      type: OPEN_DATA_HALLS_ACK_TYPE,
      dataHalls: [hallId],
    });
  });

  it("reads an update with each kind of part", () => {
    const update = {
      connectionId: "conn-1",
      parts: [
        { kind: "data-hall-list", added: [], removed: [hallId], changed: [] },
        {
          kind: "hall",
          dataHall: hallId,
          changes: [{ change: "rack-removed", id: "r1" }],
          associations: { added: [], removed: [] },
        },
        {
          kind: "critical-equipment",
          dataHall: hallId,
          equipmentKind: "Host_Server",
          entityName: "host-1",
          rack: "r1",
          reason: { rule: "x" },
        },
      ],
    };
    expect(parseServerMessage(JSON.stringify(update))).toEqual(update);
  });

  it("rejects what is no text, no JSON, or no server message", () => {
    const malformed: unknown[] = [
      new ArrayBuffer(4),
      "{not json",
      "[]",
      "null",
      JSON.stringify({ type: "something-else", dataHalls: [] }),
      JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: [1] }),
      JSON.stringify({ connectionId: "", parts: [] }),
      JSON.stringify({ connectionId: "c", parts: {} }),
      JSON.stringify({ connectionId: "c", parts: [{ kind: "unknown" }] }),
      JSON.stringify({
        connectionId: "c",
        parts: [{ kind: "hall", dataHall: hallId, changes: [] }],
      }),
    ];
    for (const data of malformed) {
      expect(parseServerMessage(data)).toBeUndefined();
    }
  });
});

describe("URLs", () => {
  it("maps the backend origin to the State_Sync WebSocket URL", () => {
    expect(stateSyncUrl("http://localhost:5173")).toBe(`ws://localhost:5173${STATE_SYNC_PATH}`);
    expect(stateSyncUrl("https://rackwalk.example")).toBe(
      `wss://rackwalk.example${STATE_SYNC_PATH}`,
    );
  });

  it("puts the term, the current Data_Hall, and the encoded cursor on the search URL", () => {
    const cursor: SearchCursor = {
      equalsTerm: false,
      inCurrentDataHall: true,
      name: "web & db",
      providerId: "i-1",
      key: "vm:conn-1:i-1" as SearchRecord["key"],
    };
    const url = new URL(
      searchUrl("http://localhost", { term: "web 1", currentDataHall: hallId, cursor }),
    );
    expect(url.pathname).toBe(HALL_DATA_ROUTES.search);
    expect(url.searchParams.get("q")).toBe("web 1");
    expect(url.searchParams.get("dataHall")).toBe(hallId);
    expect(decodeSearchCursor(url.searchParams.get("cursor") ?? "")).toEqual(cursor);
    expect(new URL(searchUrl("http://localhost", { term: "x" })).search).toBe("?q=x");
  });
});

// ---------------------------------------------------------------------------------------------
// access-and-audit task 11.9: the ended Session, the close code, the session messages, and the
// options of the User's own Session requests (design choice 17; Req 1.10, 1.11, 3.9, 3.11)
// ---------------------------------------------------------------------------------------------

interface SentRequest {
  url: string;
  init: FetchInit | undefined;
}

/** A `fetch` that answers every request with `status` and records the URL and the options. */
function recordingFetch(status: number, body?: unknown, headers: Record<string, string> = {}) {
  const requests: SentRequest[] = [];
  const lower = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const fetch: FetchLike = (url, init) => {
    requests.push({ url, init });
    const response: ResponseLike = {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(typeof body === "string" ? body : JSON.stringify(body ?? null)),
    };
    return Promise.resolve(response);
  };
  return { fetch, requests };
}

function clientWith(fetch: FetchLike) {
  const { Ctor, sockets } = fakeWebSocketCtor();
  const warnings: string[] = [];
  const client = createBackendClient({
    baseUrl: BASE,
    fetch,
    WebSocket: Ctor,
    logger: { warn: (message) => warnings.push(message) },
  });
  return { client, sockets, warnings };
}

/** Handlers that record, in order, every call with the close code and the session messages. */
function sessionHandlers(events: string[]) {
  const sessionMessages: SessionServerMessage[] = [];
  const updates: StateSyncUpdate[] = [];
  const handlers: SocketHandlers = {
    onAck: () => events.push("ack"),
    onUpdate: (update) => {
      updates.push(update);
      events.push("update");
    },
    onSessionMessage: (message) => {
      sessionMessages.push(message);
      events.push(`session-message ${message.type}`);
    },
    onOpen: () => events.push("open"),
    onClose: (code) => events.push(`close ${code}`),
  };
  return { handlers, sessionMessages, updates };
}

const everyRequest: [string, (client: BackendClient) => Promise<unknown>][] = [
  ["GET of the Data_Hall list", (client) => client.fetchDataHallList()],
  ["GET of the Layout and state", (client) => client.fetchLayoutAndState(hallId)],
  ["GET of the search", (client) => client.search({ term: "web" })],
  ["POST", (client) => client.post("/api/session/activity")],
  ["PUT", (client) => client.put("/api/settings", { walkingSpeed: 1 })],
  ["DELETE", (client) => client.delete("/api/cloud-identities/c1")],
];

describe("the end of the Session over HTTP (Req 1.10, 1.11)", () => {
  it.each(everyRequest)("a %s answered 401 rejects and ends the Session once", async (_, call) => {
    const { fetch } = recordingFetch(401);
    const { client } = clientWith(fetch);
    let ended = 0;
    client.onSessionEnded(() => {
      ended += 1;
    });

    const first = call(client);
    await expect(first).rejects.toBeInstanceOf(BackendHttpError);
    await expect(first).rejects.toMatchObject({ status: 401 });
    expect(ended).toBe(1);

    // A second 401 reports nothing new, and a listener added later is called at once.
    await expect(call(client)).rejects.toMatchObject({ status: 401 });
    expect(ended).toBe(1);
    let late = 0;
    client.onSessionEnded(() => {
      late += 1;
    });
    expect(late).toBe(1);
  });

  it("does not end the Session for another failing status, nor call a removed listener", async () => {
    for (const status of [403, 404, 500, 503]) {
      const { fetch } = recordingFetch(status);
      const { client } = clientWith(fetch);
      let ended = 0;
      client.onSessionEnded(() => {
        ended += 1;
      });
      await expect(client.post("/api/session/activity")).rejects.toMatchObject({ status });
      await expect(client.fetchDataHallList()).rejects.toMatchObject({ status });
      expect(ended).toBe(0);
    }

    const { fetch } = recordingFetch(401);
    const { client } = clientWith(fetch);
    let removed = 0;
    const stop = client.onSessionEnded(() => {
      removed += 1;
    });
    stop();
    await expect(client.put("/api/settings", {})).rejects.toMatchObject({
      status: 401,
      path: "/api/settings",
    });
    expect(removed).toBe(0);
  });
});

describe("the close code of the State_Sync socket (Req 1.10, 1.11)", () => {
  it("ends the Session at the close code 4401, before passing the code to onClose", () => {
    const { client, sockets } = clientWith(recordingFetch(200).fetch);
    const events: string[] = [];
    client.onSessionEnded(() => events.push("session-ended"));
    const { handlers } = sessionHandlers(events);
    client.connect(handlers);
    at(sockets, 0).fireOpen();
    at(sockets, 0).fireClose(SESSION_ENDED_CLOSE_CODE);
    at(sockets, 0).fireClose(SESSION_ENDED_CLOSE_CODE);

    expect(events).toEqual(["open", "session-ended", `close ${SESSION_ENDED_CLOSE_CODE}`]);
  });

  it.each([1006, 1001, 1000, 1011])(
    "passes the close code %i on without ending the Session",
    (code) => {
      const { client, sockets } = clientWith(recordingFetch(200).fetch);
      const events: string[] = [];
      client.onSessionEnded(() => events.push("session-ended"));
      client.connect(sessionHandlers(events).handlers);
      at(sockets, 0).fireClose(code);

      expect(events).toEqual([`close ${code}`]);
    },
  );

  it("treats a close event without a code as a lost socket (1006)", () => {
    const { client, sockets } = clientWith(recordingFetch(200).fetch);
    const events: string[] = [];
    client.onSessionEnded(() => events.push("session-ended"));
    client.connect(sessionHandlers(events).handlers);
    at(sockets, 0).fireClose(null as unknown as number);

    expect(events).toEqual(["close 1006"]);
  });
});

describe("the session messages of the State_Sync socket (Req 3.9, 3.11)", () => {
  const identities = {
    type: CLOUD_IDENTITIES_MESSAGE_TYPE,
    identities: [
      {
        connectionId: "sim-1",
        connectionName: "Simulated lab",
        signIn: { method: "simulated", displayName: "Simulated sign-in", extra: "dropped" },
        state: "connected",
        identityName: "Simulated identity of Ana",
        credentials: "must-not-pass",
      },
      { connectionId: "plain", connectionName: "No sign-in", signIn: null, state: "none" },
    ],
    extra: "dropped",
  };
  const failedResult = {
    type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
    connectionId: "sim-1",
    outcome: "failed",
    reason: "The user cancelled the sign-in.",
    extra: "dropped",
  };
  const connectedResult = {
    type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
    connectionId: "sim-1",
    outcome: "connected",
  };

  it("hands each session message to onSessionMessage, copied field by field", () => {
    const { client, sockets, warnings } = clientWith(recordingFetch(200).fetch);
    const events: string[] = [];
    const recorded = sessionHandlers(events);
    client.connect(recorded.handlers);
    const socket = at(sockets, 0);
    socket.fireOpen();
    socket.fireMessage(JSON.stringify(identities));
    socket.fireMessage(JSON.stringify(failedResult));
    socket.fireMessage(JSON.stringify(connectedResult));

    expect(warnings).toEqual([]);
    expect(recorded.updates).toEqual([]);
    expect(recorded.sessionMessages).toEqual([
      {
        type: CLOUD_IDENTITIES_MESSAGE_TYPE,
        identities: [
          {
            connectionId: "sim-1",
            connectionName: "Simulated lab",
            signIn: { method: "simulated", displayName: "Simulated sign-in" },
            state: "connected",
            identityName: "Simulated identity of Ana",
          },
          { connectionId: "plain", connectionName: "No sign-in", signIn: null, state: "none" },
        ],
      },
      {
        type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
        connectionId: "sim-1",
        outcome: "failed",
        reason: "The user cancelled the sign-in.",
      },
      { type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE, connectionId: "sim-1", outcome: "connected" },
    ]);
    expect(JSON.stringify(recorded.sessionMessages)).not.toContain("must-not-pass");
  });

  it("drops and logs a malformed session message and keeps the socket open", () => {
    const identity = at(identities.identities, 0, "identity");
    const malformed: unknown[] = [
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: {} },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [null] },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [{ ...identity, connectionId: "" }] },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [{ ...identity, connectionName: 3 }] },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [{ ...identity, state: "pending" }] },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [{ ...identity, signIn: undefined }] },
      {
        type: CLOUD_IDENTITIES_MESSAGE_TYPE,
        identities: [{ ...identity, signIn: { method: "password", displayName: "x" } }],
      },
      { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities: [{ ...identity, identityName: 7 }] },
      { ...failedResult, connectionId: "" },
      { ...failedResult, outcome: "pending" },
      { ...failedResult, reason: 42 },
      { type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE, outcome: "connected" },
    ];
    const { client, sockets, warnings } = clientWith(recordingFetch(200).fetch);
    const events: string[] = [];
    const recorded = sessionHandlers(events);
    client.connect(recorded.handlers);
    const socket = at(sockets, 0);
    socket.fireOpen();
    for (const message of malformed) {
      expect(parseServerMessage(JSON.stringify(message))).toBeUndefined();
      socket.fireMessage(JSON.stringify(message));
    }

    expect(warnings).toHaveLength(malformed.length);
    expect(recorded.sessionMessages).toEqual([]);
    expect(recorded.updates).toEqual([]);
    expect(socket.closeCode).toBeUndefined();
    expect(events).toEqual(["open"]);

    // A well-formed message still reaches the listener afterwards.
    socket.fireMessage(JSON.stringify(connectedResult));
    expect(recorded.sessionMessages).toHaveLength(1);
  });

  it("hands on the progress messages and the draft results (keyless-connections design choice 2)", () => {
    const approve = {
      type: CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
      connectionId: "aws-1",
      stage: "approve",
      userCode: "WDJB-MJHT",
      expiresAt: 1_600_000,
      extra: "dropped",
    };
    const choose = {
      type: CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
      draftId: "draft-1",
      stage: "choose",
      pendingId: "pending-1",
      choices: [{ id: "a", label: "ReadOnly", extra: "dropped" }],
    };
    const draftResult = {
      type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
      draftId: "draft-1",
      outcome: "failed",
      reason: "Consent required.",
      adminConsentUrl: "https://login.microsoftonline.com/t/adminconsent?client_id=a",
      selectionLabel: "Sub 1",
    };
    const { client, sockets, warnings } = clientWith(recordingFetch(200).fetch);
    const recorded = sessionHandlers([]);
    client.connect(recorded.handlers);
    const socket = at(sockets, 0);
    socket.fireOpen();
    for (const message of [approve, choose, draftResult]) {
      socket.fireMessage(JSON.stringify(message));
    }
    const { extra: _a, ...approveCopied } = approve;
    expect(warnings).toEqual([]);
    expect(recorded.updates).toEqual([]);
    expect(recorded.sessionMessages).toEqual([
      approveCopied,
      { ...choose, choices: [{ id: "a", label: "ReadOnly" }] },
      draftResult,
    ]);

    for (const malformed of [
      { ...approve, draftId: "draft-1" },
      { ...approve, userCode: "" },
      { ...approve, expiresAt: "soon" },
      { ...approve, stage: "wait" },
      { ...choose, choices: [] },
      { ...choose, choices: [{ id: "", label: "x" }] },
      { ...choose, pendingId: 3 },
      { ...draftResult, adminConsentUrl: 1 },
      { ...draftResult, draftId: "" },
    ]) {
      expect(parseServerMessage(JSON.stringify(malformed))).toBeUndefined();
    }
  });
});

describe("Operations on the State_Sync socket (vm-operations Req 5.17, 5.22)", () => {
  const failed = {
    id: "op-1",
    operation: "Reboot",
    target: {
      key: "conn-1:vm-1",
      kind: "VM",
      name: "web-1",
      connectionId: "conn-1",
      dataHall: hallId,
      extra: "dropped",
    },
    status: "Failed",
    submittedAt: 1_000,
    completedAt: 2_000,
    errorCategory: "Authorization",
    message: "Refused by the provider.",
    requestId: "req-9",
    completion: "completed",
    secret: "must-not-pass",
  };
  const update = { type: OPERATION_UPDATE_MESSAGE_TYPE, operation: failed };
  const active = {
    id: "op-1",
    operation: "Reboot",
    target: "conn-1:vm-1",
    submittedBy: "Ada",
    startedAt: 1_000,
  };
  const hallUpdate = (changes: unknown[]) =>
    JSON.stringify({
      connectionId: "conn-1",
      parts: [
        {
          kind: "hall",
          dataHall: hallId,
          changes,
          associations: { added: [], removed: [] },
        },
      ],
    });

  it("hands each Operation update to every onOperationUpdate listener, copied field by field", () => {
    const { client, sockets, warnings } = clientWith(recordingFetch(200).fetch);
    const events: string[] = [];
    const recorded = sessionHandlers(events);
    const received: OperationUpdateMessage[] = [];
    const removed: OperationUpdateMessage[] = [];
    client.onOperationUpdate((message) => received.push(message));
    const stop = client.onOperationUpdate((message) => removed.push(message));
    stop();
    client.connect(recorded.handlers);
    const socket = at(sockets, 0);
    socket.fireOpen();
    socket.fireMessage(JSON.stringify(update));

    const { secret: _secret, ...declared } = failed;
    const { extra: _extra, ...target } = failed.target;
    expect(received).toEqual([
      { type: OPERATION_UPDATE_MESSAGE_TYPE, operation: { ...declared, target } },
    ]);
    expect(JSON.stringify(received)).not.toContain("must-not-pass");
    expect(removed).toEqual([]);
    expect(recorded.updates).toEqual([]);
    expect(recorded.sessionMessages).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("drops and logs a malformed Operation update", () => {
    const malformed: unknown[] = [
      { type: OPERATION_UPDATE_MESSAGE_TYPE },
      { ...update, operation: { ...failed, id: "" } },
      { ...update, operation: { ...failed, status: "Pending" } },
      { ...update, operation: { ...failed, errorCategory: "Oops" } },
      { ...update, operation: { ...failed, submittedAt: "now" } },
      { ...update, operation: { ...failed, completion: "maybe" } },
      { ...update, operation: { ...failed, target: { ...failed.target, dataHall: 4 } } },
    ];
    const { client, sockets, warnings } = clientWith(recordingFetch(200).fetch);
    const received: OperationUpdateMessage[] = [];
    client.onOperationUpdate((message) => received.push(message));
    client.connect(sessionHandlers([]).handlers);
    const socket = at(sockets, 0);
    socket.fireOpen();
    for (const message of malformed) {
      expect(parseServerMessage(JSON.stringify(message))).toBeUndefined();
      socket.fireMessage(JSON.stringify(message));
    }
    expect(warnings).toHaveLength(malformed.length);
    expect(received).toEqual([]);
    expect(socket.closeCode).toBeUndefined();
  });

  it("accepts the operation and operation-ended changes of a hall part and rejects malformed ones", () => {
    expect(
      parseServerMessage(
        hallUpdate([
          { change: "operation", operation: active },
          { change: "operation-ended", id: "op-0" },
        ]),
      ),
    ).toBeDefined();
    for (const change of [
      { change: "operation" },
      { change: "operation", operation: { ...active, target: "" } },
      { change: "operation", operation: { ...active, startedAt: null } },
      { change: "operation-ended" },
      { change: "operation-ended", id: "" },
    ]) {
      expect(parseServerMessage(hallUpdate([change]))).toBeUndefined();
    }
  });
});

describe("the options of the User's own Session requests", () => {
  it("sends POST, PUT, and DELETE with the same-origin credentials and keepalive where asked", async () => {
    const { fetch, requests } = recordingFetch(204);
    const { client } = clientWith(fetch);

    await expect(client.post("/api/session/activity")).resolves.toEqual({
      status: 204,
      body: undefined,
    });
    await client.put("/api/settings", { walkingSpeed: 2 }, { keepalive: true });
    await client.delete("/api/cloud-identities/c1", { keepalive: false });

    expect(requests).toEqual([
      {
        url: `${BASE}/api/session/activity`,
        init: {
          method: "POST",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
        },
      },
      {
        url: `${BASE}/api/settings`,
        init: {
          method: "PUT",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ walkingSpeed: 2 }),
          credentials: "same-origin",
          keepalive: true,
        },
      },
      {
        url: `${BASE}/api/cloud-identities/c1`,
        init: {
          method: "DELETE",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
        },
      },
    ]);
  });

  it("parses a JSON answer and sends the hall data requests with the same-origin credentials", async () => {
    const { fetch, requests } = recordingFetch(
      200,
      { redirectTo: "/auth/signed-out" },
      { "Content-Type": "application/json; charset=utf-8" },
    );
    const { client } = clientWith(fetch);

    await expect(client.post("/auth/sign-out")).resolves.toEqual({
      status: 200,
      body: { redirectTo: "/auth/signed-out" },
    });
    await client.fetchDataHallList();
    expect(requests.map((request) => request.init?.credentials)).toEqual([
      "same-origin",
      "same-origin",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// administration task 14.7: the admin requests and their error bodies (Req 1.2, 1.3, 1.12)
// ---------------------------------------------------------------------------------------------

describe("the admin requests", () => {
  const id = "conn/1" as ConnectionId;
  const request = { adapterType: "simulated", name: "Lab" } as const;
  const fileText = '{ "rows": [ not json';

  it("each use the right method and path, with the body where the route takes one", async () => {
    const { fetch, requests } = recordingFetch(
      200,
      {},
      {
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="rackwalk-layout-conn_1-eu_west_1.json"',
      },
    );
    const admin = createAdminRequests(clientWith(fetch).client);

    await admin.listConnections();
    await admin.createConnection(request);
    await admin.changeConnection(id, request);
    await admin.deleteConnection(id);
    await admin.testConnection(request);
    await admin.testConnection(request, id);
    await admin.uploadDefinition("layout", fileText);
    await admin.applyDefinition("layout", "tok-1");
    await admin.exportDefinition("layout", id, "eu west 1");
    await admin.uploadDefinition("topology", fileText);
    await admin.applyDefinition("topology", "tok-2");
    await admin.exportDefinition("topology", id, "eu-west-1");
    await admin.records();

    const json = JSON.stringify(request);
    expect(
      requests.map(({ url, init }) => [init?.method, url.slice(BASE.length), init?.body]),
    ).toEqual([
      ["GET", "/api/admin/cloud-connections", undefined],
      ["POST", "/api/admin/cloud-connections", json],
      ["PUT", "/api/admin/cloud-connections/conn%2F1", json],
      ["DELETE", "/api/admin/cloud-connections/conn%2F1", undefined],
      ["POST", "/api/admin/cloud-connections/test", json],
      ["POST", "/api/admin/cloud-connections/conn%2F1/test", json],
      ["POST", "/api/admin/layout-definitions", fileText],
      ["POST", "/api/admin/layout-definitions/tok-1/apply", undefined],
      ["GET", "/api/admin/layout-definitions/conn%2F1/eu%20west%201", undefined],
      ["POST", "/api/admin/topology-definitions", fileText],
      ["POST", "/api/admin/topology-definitions/tok-2/apply", undefined],
      ["GET", "/api/admin/topology-definitions/conn%2F1/eu-west-1", undefined],
      ["GET", "/api/admin/records", undefined],
    ]);
    expect(requests.every(({ init }) => init?.credentials === "same-origin")).toBe(true);
  });

  it("read an export as text with the download name of the response", async () => {
    const named = recordingFetch(200, '{"version":1}', {
      "Content-Disposition": 'attachment; filename="rackwalk-topology-c1-eu-west-1.json"',
    });
    await expect(
      createAdminRequests(clientWith(named.fetch).client).exportDefinition(
        "topology",
        "c1" as ConnectionId,
        "eu-west-1",
      ),
    ).resolves.toEqual({ text: '{"version":1}', fileName: "rackwalk-topology-c1-eu-west-1.json" });

    // Without a name in the response, the admin API names the download itself.
    const unnamed = recordingFetch(200, '{"version":1}');
    await expect(
      createAdminApi(clientWith(unnamed.fetch).client).exportDefinition("layout", id, "eu west 1"),
    ).resolves.toEqual({
      ok: true,
      value: { fileName: "rackwalk-layout-conn_1-eu_west_1.json", text: '{"version":1}' },
    });
  });

  it("dispositionFileName reads a quoted or a bare filename", () => {
    expect(dispositionFileName('attachment; filename="a-b_c.json"')).toBe("a-b_c.json");
    expect(dispositionFileName("attachment; filename=a.json; size=3")).toBe("a.json");
    expect(dispositionFileName("attachment")).toBeUndefined();
    expect(dispositionFileName(null)).toBeUndefined();
  });
});

describe("the error bodies of the admin requests", () => {
  const json = { "Content-Type": "application/json; charset=utf-8" };

  it("put a declared JSON body on the BackendHttpError, and nothing else", async () => {
    const body = { statusCode: 409, error: "Conflict", message: "Defined in the file" };
    const declared = clientWith(recordingFetch(409, body, json).fetch).client;
    await expect(declared.post("/api/admin/cloud-connections", {})).rejects.toMatchObject({
      status: 409,
      body,
    });

    const text = clientWith(recordingFetch(409, body).fetch).client;
    const error = await text.delete("/api/admin/cloud-connections/c1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BackendHttpError);
    expect((error as BackendHttpError).body).toBeUndefined();

    const malformed: FetchLike = () =>
      Promise.resolve({
        ok: false,
        status: 400,
        headers: {
          get: (name) => (name.toLowerCase() === "content-type" ? json["Content-Type"] : null),
        },
        json: () => Promise.reject(new SyntaxError("Unexpected token")),
        text: () => Promise.resolve("{"),
      });
    await expect(clientWith(malformed).client.get("/api/admin/records")).rejects.toMatchObject({
      status: 400,
      body: undefined,
    });
  });

  it("become the backend's message, with each issue and the Data_Hall as details", async () => {
    const invalid: AdminErrorBody = {
      statusCode: 400,
      error: "Bad Request",
      message: "The Cloud_Connection settings are not valid.",
      kind: "invalid-request",
      issues: [
        {
          path: ["simulated", "faultRate"],
          message: "Fault_Rate must be a number from 0 to 1,000 per minute",
        },
        { message: "Enter either an access key or a roleArn, not both" },
      ],
    };
    const api400 = createAdminApi(clientWith(recordingFetch(400, invalid, json).fetch).client);
    await expect(api400.createConnection({ adapterType: "simulated" })).resolves.toEqual({
      ok: false,
      failure: {
        status: 400,
        kind: "invalid-request",
        message: "The Cloud_Connection settings are not valid.",
        details: [
          "simulated.faultRate: Fault_Rate must be a number from 0 to 1,000 per minute",
          "Enter either an access key or a roleArn, not both",
        ],
      },
    });

    const missingHall: AdminErrorBody = {
      statusCode: 404,
      error: "Not Found",
      message: "No such Data_Hall.",
      kind: "data-hall-not-found",
      connectionId: "c1" as ConnectionId,
      regionName: "eu-west-1",
    };
    const api404 = createAdminApi(clientWith(recordingFetch(404, missingHall, json).fetch).client);
    await expect(
      api404.exportDefinition("layout", "c1" as ConnectionId, "eu-west-1"),
    ).resolves.toEqual({
      ok: false,
      failure: {
        status: 404,
        kind: "data-hall-not-found",
        message: "No such Data_Hall.",
        details: ["Cloud_Connection c1, Region eu-west-1"],
      },
    });
  });

  it("fall back to a fixed message per status, and where the backend is unreachable", async () => {
    const auditDown = {
      statusCode: 503,
      error: "Service Unavailable",
      message: "",
      kind: "audit-unavailable",
    };
    const api503 = createAdminApi(clientWith(recordingFetch(503, auditDown, json).fetch).client);
    await expect(api503.deleteConnection("c1" as ConnectionId)).resolves.toEqual({
      ok: false,
      failure: {
        status: 503,
        kind: "audit-unavailable",
        message: ADMIN_STATUS_MESSAGES[503],
        details: [],
      },
    });

    const api409 = createAdminApi(clientWith(recordingFetch(409, "conflict").fetch).client);
    await expect(api409.applyDefinition("topology", "tok")).resolves.toEqual({
      ok: false,
      failure: { status: 409, message: ADMIN_STATUS_MESSAGES[409], details: [] },
    });

    const api418 = createAdminApi(clientWith(recordingFetch(418).fetch).client);
    await expect(api418.records()).resolves.toEqual({
      ok: false,
      failure: { status: 418, message: ADMIN_OTHER_STATUS_MESSAGE, details: [] },
    });

    const offline = createAdminApi(
      clientWith(() => Promise.reject(new TypeError("Failed to fetch"))).client,
    );
    await expect(offline.listConnections()).resolves.toEqual({
      ok: false,
      failure: { message: ADMIN_UNREACHABLE_MESSAGE, details: [] },
    });
  });
});

// hall-polish task 32.7 (Req 19.4, 19.5): the Console_Link request.
describe("fetchConsoleLink", () => {
  const link = {
    address: "https://portal.azure.com/#@/resource/x/overview",
    adapterType: "azure",
    region: "westeurope",
  };

  it("sends the key to the Console_Link route and copies the declared fields", async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 200,
      body: { consoleLink: { ...link, extra: "dropped" } },
    }));
    const { client } = clientWith(fetch);
    const key = "conn-1:vm:a&b" as Parameters<BackendClient["fetchConsoleLink"]>[0];

    await expect(client.fetchConsoleLink(key)).resolves.toEqual({ consoleLink: link });
    const url = new URL(at(calls, 0).url);
    expect(url.pathname).toBe(HALL_DATA_ROUTES.consoleLink);
    expect(url.searchParams.getAll(CONSOLE_LINK_KEY_PARAMETER)).toEqual([key]);
    expect(at(calls, 0).init?.credentials).toBe("same-origin");
  });

  it("resolves no Console_Link as such, and rejects a body of another shape or a failing status", async () => {
    const answers = [{ consoleLink: null }, { consoleLink: { ...link, adapterType: "simulated" } }];
    const { fetch } = fakeFetch(() => ({ status: 200, body: answers.shift() }));
    const { client } = clientWith(fetch);
    const key = "k" as Parameters<BackendClient["fetchConsoleLink"]>[0];
    await expect(client.fetchConsoleLink(key)).resolves.toEqual({ consoleLink: null });
    await expect(client.fetchConsoleLink(key)).rejects.toBeInstanceOf(Error);

    const failing = clientWith(fakeFetch(() => ({ status: 500 })).fetch).client;
    await expect(failing.fetchConsoleLink(key)).rejects.toBeInstanceOf(BackendHttpError);
  });
});
