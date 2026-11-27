// Tests of the Fastify server and the State_Sync socket (tasks.md, task 14.4; Req 7.2, 8.12):
// a real server on an ephemeral port and real `ws` clients. Task 14.5 adds the integration test
// with simulated Cloud_Connections.
import { once } from "node:events";
import {
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type HallPart,
  MAX_DATA_HALL_ID_LENGTH,
  MAX_OPEN_DATA_HALLS,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  STATE_SYNC_PATH,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { type HubClient, UpdateHub } from "../sync/hub.js";
import { projectUpdate } from "../sync/project.js";
import { createServer, loggerOptions, SERVER_SHUTDOWN_CLOSE_CODE } from "./create-server.js";
import {
  BINARY_MESSAGE_CLOSE_CODE,
  INVALID_MESSAGE_CLOSE_CODE,
  MAX_STATE_SYNC_MESSAGE_BYTES,
  readOpenDataHallsMessage,
  type StateSyncHub,
} from "./state-sync-socket.js";

const A = "conn-1:region-a" as DataHallId;
const B = "conn-1:region-b" as DataHallId;
const CURRENT = new Set([A, B]);

/** Delegates to a real hub and records each `setOpenDataHalls` call. */
class RecordingHub implements StateSyncHub {
  readonly opened: DataHallId[][] = [];
  readonly hub: UpdateHub;
  constructor(hub: UpdateHub) {
    this.hub = hub;
  }
  register(client: HubClient): void {
    this.hub.register(client);
  }
  unregister(client: HubClient): void {
    this.hub.unregister(client);
  }
  openDataHalls(client: HubClient): ReadonlySet<DataHallId> | undefined {
    return this.hub.openDataHalls(client);
  }
  setOpenDataHalls(client: HubClient, dataHalls: readonly DataHallId[]): boolean {
    this.opened.push([...dataHalls]);
    return this.hub.setOpenDataHalls(client, dataHalls);
  }
}

function hallPart(dataHall: DataHallId, removals: number): HallPart {
  return {
    kind: "hall",
    dataHall,
    changes: Array.from({ length: removals }, (_, index) => ({
      change: "entity-removed" as const,
      key: `${dataHall}-vm-${index}` as EntityKey,
    })),
    associations: { added: [], removed: [] },
  };
}

/** An update with a part for A large enough to be compressed and a part for B. */
const UPDATE: StateSyncUpdate = {
  connectionId: "conn-1" as ConnectionId,
  parts: [hallPart(A, 200), hallPart(B, 1)],
};

/** The timeout of the test that sends a message over the size limit. */
const LARGE_MESSAGE_TIMEOUT_MS = 30_000;

const openMessage = (dataHalls: string[]) =>
  JSON.stringify({ type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls });

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("The condition did not hold in time.");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const apps: FastifyInstance[] = [];
const clients: WebSocket[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function start(): Promise<{ app: FastifyInstance; hub: RecordingHub; url: string }> {
  const hub = new RecordingHub(new UpdateHub({ isDataHall: (id) => CURRENT.has(id) }));
  const app = await createServer({ hub, logLevel: "off" });
  apps.push(app);
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return { app, hub, url: `${address.replace(/^http/, "ws")}${STATE_SYNC_PATH}` };
}

async function connect(url: string): Promise<WebSocket> {
  const client = new WebSocket(url);
  clients.push(client);
  await once(client, "open");
  return client;
}

async function closeOf(client: WebSocket): Promise<number> {
  const [code] = (await once(client, "close")) as [number, Buffer];
  return code;
}

describe("the State_Sync socket", () => {
  it("registers a client, applies its open message, and sends it its projection", async () => {
    const { hub, url } = await start();
    const client = await connect(url);
    expect(hub.hub.clientCount).toBe(1);

    // The route acknowledges the open message with the Data_Halls that are now open, which are
    // the current Data_Halls of the message (Req 8.12).
    const acknowledged = once(client, "message");
    client.send(openMessage([A, "conn-1:region-gone"]));
    const [ack] = (await acknowledged) as [Buffer, boolean];
    expect(hub.opened.length).toBe(1);
    expect(JSON.parse(ack.toString("utf8"))).toEqual({
      type: OPEN_DATA_HALLS_ACK_TYPE,
      dataHalls: [A],
    });

    const received = once(client, "message");
    hub.hub.publish(UPDATE);
    const [data, isBinary] = (await received) as [Buffer, boolean];

    expect(isBinary).toBe(false);
    expect(JSON.parse(data.toString("utf8"))).toEqual(projectUpdate(UPDATE, new Set([A])));
  });

  it("negotiates permessage-deflate", async () => {
    const { url } = await start();
    const client = await connect(url);
    expect(client.extensions).toContain("permessage-deflate");
  });

  it("unregisters a client when its socket closes", async () => {
    const { hub, url } = await start();
    const client = await connect(url);
    expect(hub.hub.clientCount).toBe(1);
    client.close(1000);
    await until(() => hub.hub.clientCount === 0);
  });

  it.each([
    ["malformed JSON", "{not json", INVALID_MESSAGE_CLOSE_CODE],
    ["a message that the schema rejects", openMessage([""]), INVALID_MESSAGE_CLOSE_CODE],
    [
      "an unknown message type",
      JSON.stringify({ type: "subscribe-all" }),
      INVALID_MESSAGE_CLOSE_CODE,
    ],
  ])("closes the socket on %s and unregisters it", async (_label, message, code) => {
    const { hub, url } = await start();
    const client = await connect(url);
    const closed = closeOf(client);
    client.send(message);
    expect(await closed).toBe(code);
    expect(hub.hub.clientCount).toBe(0);
    expect(hub.opened).toEqual([]);
  });

  it("closes the socket on a binary message", async () => {
    const { hub, url } = await start();
    const client = await connect(url);
    const closed = closeOf(client);
    client.send(Buffer.from(openMessage([A])), { binary: true });
    expect(await closed).toBe(BINARY_MESSAGE_CLOSE_CODE);
    expect(hub.hub.clientCount).toBe(0);
  });

  // The client compresses and the server inflates about 5.9 MiB here. That takes well under a
  // second alone, but longer than the default 5 seconds while `npm test` runs the property tests
  // of every package at the same time, so this test has a longer timeout.
  it(
    "closes the socket with 1009 on a message over the size limit",
    async () => {
      const { hub, url } = await start();
      const client = await connect(url);
      const closed = closeOf(client);
      client.send(" ".repeat(MAX_STATE_SYNC_MESSAGE_BYTES + 1));
      expect(await closed).toBe(1009);
      await until(() => hub.hub.clientCount === 0);
    },
    LARGE_MESSAGE_TIMEOUT_MS,
  );

  it("closes every socket with 1001 when the server closes", async () => {
    const { app, hub, url } = await start();
    const first = await connect(url);
    const second = await connect(url);
    expect(hub.hub.clientCount).toBe(2);
    const closed = Promise.all([closeOf(first), closeOf(second)]);
    await app.close();
    expect(await closed).toEqual([SERVER_SHUTDOWN_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_CODE]);
    expect(hub.hub.clientCount).toBe(0);
  });

  it("answers a plain GET on the socket path with 404", async () => {
    const { app } = await start();
    const response = await app.inject({ method: "GET", url: STATE_SYNC_PATH });
    expect(response.statusCode).toBe(404);
  });
});

describe("readOpenDataHallsMessage", () => {
  it("reads a message split into fragments", () => {
    const text = openMessage([A, B]);
    const fragments = [Buffer.from(text.slice(0, 5)), Buffer.from(text.slice(5))];
    expect(readOpenDataHallsMessage(fragments, false)).toEqual({
      ok: true,
      message: { type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls: [A, B] },
    });
  });

  it("keeps no content of a rejected message in the problem", () => {
    const result = readOpenDataHallsMessage(
      Buffer.from(JSON.stringify({ type: "open-data-halls", dataHalls: [42], secret: "s3cr3t" })),
      false,
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("s3cr3t");
  });

  it("accepts the largest message that the schema accepts within the size limit", () => {
    // Every code unit a control character, which JSON.stringify writes as a 6-byte escape.
    const longest = "\u0001".repeat(MAX_DATA_HALL_ID_LENGTH);
    const text = openMessage(Array.from({ length: MAX_OPEN_DATA_HALLS }, () => longest));
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_STATE_SYNC_MESSAGE_BYTES);
    expect(readOpenDataHallsMessage(Buffer.from(text), false).ok).toBe(true);
  });
});

describe("loggerOptions", () => {
  it("turns the logger off for off", () => {
    expect(loggerOptions("off")).toBe(false);
  });

  it("logs the method and path of a request without its query string", () => {
    const options = loggerOptions("info");
    const serialize = typeof options === "object" ? options.serializers?.req : undefined;
    if (serialize === undefined) {
      throw new Error("Expected logger options with a request serializer.");
    }
    const request = {
      method: "GET",
      url: "/api/sign-in/callback?code=secret-code",
      headers: { authorization: "Bearer x" },
    } as unknown as Parameters<typeof serialize>[0];
    expect(serialize(request)).toEqual({
      method: "GET",
      url: "/api/sign-in/callback",
    });
  });
});
