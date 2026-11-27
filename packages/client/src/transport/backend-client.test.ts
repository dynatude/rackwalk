import {
  type DataHallId,
  decodeSearchCursor,
  HALL_DATA_ROUTES,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type OpenDataHallsAck,
  type SearchCursor,
  type SearchRecord,
  STATE_SYNC_PATH,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, expectTypeOf, it } from "vitest";
import { at, fakeFetch, fakeWebSocketCtor } from "../../test/support/fake-transport.js";
import {
  BackendHttpError,
  createBackendClient,
  type FetchLike,
  parseServerMessage,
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
