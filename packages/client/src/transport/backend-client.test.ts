import {
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type DataHallId,
  decodeSearchCursor,
  HALL_DATA_ROUTES,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type OpenDataHallsAck,
  SESSION_ENDED_CLOSE_CODE,
  type SearchCursor,
  type SearchRecord,
  STATE_SYNC_PATH,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, expectTypeOf, it } from "vitest";
import { at, fakeFetch, fakeWebSocketCtor } from "../../test/support/fake-transport.js";
import {
  type BackendClient,
  BackendHttpError,
  createBackendClient,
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
