// The State_Sync WebSocket route (design.md, "HTTP and WebSocket server"; design choice 7;
// Req 7.2, 8.12). Each Rackwalk_Client opens one socket on `STATE_SYNC_PATH`. The route registers
// the socket with the update hub (`../sync/hub.ts`) as a `HubClient`, passes on the Data_Halls of
// each valid `OpenDataHallsMessage`, and unregisters the socket when it closes. The hub then sends
// the socket its projection of every update.
//
// Messages. The only message a client sends is the `OpenDataHallsMessage`, as one JSON text
// message, which the route parses and validates with the contract's `openDataHallsMessageSchema`.
// A client that sends anything else is out of step with the contract, and keeping its previous
// open Data_Halls would send it a scope it no longer means, so the route closes the socket:
//   - a binary message with `BINARY_MESSAGE_CLOSE_CODE` (1003, "Unsupported Data");
//   - malformed JSON or a message that the schema rejects with `INVALID_MESSAGE_CLOSE_CODE`
//     (1008, "Policy Violation");
//   - a message larger than `MAX_STATE_SYNC_MESSAGE_BYTES`, after decompression, is closed by
//     `ws` itself with 1009 ("Message Too Big") before the route sees it.
// The route unregisters the socket at once, so no update reaches it while it closes, and it
// ignores every message that arrives once the socket is no longer open. Identifiers of no current
// Data_Hall are not invalid: the hub keeps only the current ones (`UpdateHub.setOpenDataHalls`).
// The route answers each valid message with an `OpenDataHallsAck` that lists the Data_Halls the
// client now has open. The client opens a Data_Hall by sending the message, waiting for that
// acknowledgement, and then fetching the Layout and state over HTTP: the hub then already sends
// the client every change of the Data_Hall, so no update falls between the response and the
// subscription (Req 8.12). Without the acknowledgement the order is not certain, because the
// server inflates a compressed message asynchronously and can answer the HTTP request first.
//
// Logging. The route never logs the content of a message. A rejected message is logged at warn
// level with a fixed description, and for a schema failure the paths and codes of the first Zod
// issues, which name only the fields of the schema.
//
// Sessions (access-and-audit design choices 5 and 9; Req 1.10, 1.13, 2.4). The route declares the
// action `view-data-halls`, which the Permission_Matrix permits for every Role, so the access gate
// (`../auth/gate.ts`) lets every signed-in User's upgrade through and decorates `request.session`.
// The gate also lets an upgrade without a valid Session through, with `request.session`
// undefined, because a browser's WebSocket cannot read the HTTP status of a refused upgrade: the
// route accepts such a socket and closes it at once with `SESSION_ENDED_CLOSE_CODE` (4401),
// without registering it anywhere, and the Rackwalk_Client treats 4401 as the end of the Session.
// A socket with a Session is registered with the hub under the Session's view (`administrator`
// exactly when the Role may `view-administrator-records`) and with `SessionClients` under the
// Session's key, and removed from both when it closes. When the Session ends,
// `SessionClients.closeAll` unregisters it from the hub and closes it with 4401.
import type { WebSocket } from "@fastify/websocket";
import {
  MAX_DATA_HALL_ID_LENGTH,
  MAX_OPEN_DATA_HALLS,
  OPEN_DATA_HALLS_ACK_TYPE,
  type OpenDataHallsAck,
  type OpenDataHallsMessage,
  openDataHallsMessageSchema,
  SESSION_ENDED_CLOSE_CODE,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import type { AccessDeclaration } from "../auth/decide-access.js";
import { SESSION_ENDED_CLOSE_REASON, type SessionClients } from "../auth/session-clients.js";
import type { SessionKey } from "../auth/session-store.js";
import type { UpdateHub } from "../sync/hub.js";
import { type HallDataView, hallDataViewOf } from "../sync/project.js";

/** The WebSocket close code for a message that is malformed JSON or fails the schema. */
export const INVALID_MESSAGE_CLOSE_CODE = 1008;

/** The WebSocket close code for a binary message: the socket carries JSON text only. */
export const BINARY_MESSAGE_CLOSE_CODE = 1003;

/**
 * The largest client message, in bytes after decompression, that the socket accepts; `ws` closes
 * the socket with 1009 for a larger one. It is the size of the largest `OpenDataHallsMessage` that
 * the schema accepts, as `JSON.stringify` writes it, with every code unit of every identifier at
 * its longest encoding (6 bytes, a `\uXXXX` escape), plus a margin for the fixed text: about
 * 5.9 MiB, well below the `ws` default of 100 MiB.
 */
export const MAX_STATE_SYNC_MESSAGE_BYTES =
  64 + MAX_OPEN_DATA_HALLS * (MAX_DATA_HALL_ID_LENGTH * 6 + 3);

/** The part of the update hub that the route uses. */
export type StateSyncHub = Pick<
  UpdateHub,
  "register" | "unregister" | "setOpenDataHalls" | "openDataHalls"
>;

/** The access declaration of the State_Sync socket route (access-and-audit design choice 8). */
export const STATE_SYNC_ACCESS: AccessDeclaration = Object.freeze({
  kind: "action",
  action: "view-data-halls",
});

export interface StateSyncSocketOptions {
  readonly hub: StateSyncHub;
  /** The sockets of each Session, which the SessionStore closes when a Session ends. */
  readonly sessionClients: Pick<SessionClients, "add" | "remove">;
}

/** The Session that a socket belongs to: its key and its view of the hall data. */
export interface SocketSession {
  readonly key: SessionKey;
  readonly view: HallDataView;
}

/** The data of one received message, as `ws` gives it. */
export type RawMessageData = Buffer | ArrayBuffer | readonly Buffer[];

/** The outcome of reading one client message. */
export type ReadMessageResult =
  | { readonly ok: true; readonly message: OpenDataHallsMessage }
  | {
      readonly ok: false;
      /** The close code to close the socket with. */
      readonly closeCode: number;
      /** The close reason sent to the client (at most 123 bytes). */
      readonly reason: string;
      /** A description to log; it holds no content of the message. */
      readonly problem: string;
    };

function toBuffer(data: RawMessageData): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data as readonly Buffer[]);
  }
  return Buffer.from(data as ArrayBuffer);
}

/** Parses and validates one client message (file header). */
export function readOpenDataHallsMessage(
  data: RawMessageData,
  isBinary: boolean,
): ReadMessageResult {
  if (isBinary) {
    return {
      ok: false,
      closeCode: BINARY_MESSAGE_CLOSE_CODE,
      reason: "Only JSON text messages are accepted.",
      problem: "A State_Sync client sent a binary message.",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(toBuffer(data).toString("utf8"));
  } catch {
    return {
      ok: false,
      closeCode: INVALID_MESSAGE_CLOSE_CODE,
      reason: "The message is not valid JSON.",
      problem: "A State_Sync client sent a message that is not valid JSON.",
    };
  }
  const result = openDataHallsMessageSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.map(String).join(".") || "(message)"} (${issue.code})`)
      .join(", ");
    return {
      ok: false,
      closeCode: INVALID_MESSAGE_CLOSE_CODE,
      reason: "The message is not a valid open-data-halls message.",
      problem: `A State_Sync client sent a message that failed validation at ${issues}.`,
    };
  }
  return { ok: true, message: result.data };
}

/** Closes a socket without a valid Session at once with 4401, registering it nowhere. */
export function closeWithoutSession(socket: WebSocket): void {
  if (socket.readyState === socket.OPEN) {
    socket.close(SESSION_ENDED_CLOSE_CODE, SESSION_ENDED_CLOSE_REASON);
  }
}

/**
 * Connects one open socket of a Session to the hub and to `SessionClients`: registers it under the
 * Session's view and key, applies each valid message, closes it on an invalid one, and removes it
 * from both when it closes (file header).
 */
export function attachStateSyncClient(
  socket: WebSocket,
  session: SocketSession,
  options: StateSyncSocketOptions,
  log: Pick<FastifyBaseLogger, "warn">,
): void {
  if (socket.readyState !== socket.OPEN) {
    return;
  }
  const { hub, sessionClients } = options;
  hub.register(socket, session.view);
  sessionClients.add(session.key, socket);
  socket.on("close", () => {
    hub.unregister(socket);
    sessionClients.remove(session.key, socket);
  });
  socket.on("message", (data, isBinary) => {
    if (socket.readyState !== socket.OPEN) {
      return;
    }
    const result = readOpenDataHallsMessage(data, isBinary);
    if (!result.ok) {
      hub.unregister(socket);
      log.warn({ closeCode: result.closeCode }, result.problem);
      socket.close(result.closeCode, result.reason);
      return;
    }
    if (!hub.setOpenDataHalls(socket, result.message.dataHalls)) {
      return;
    }
    const ack: OpenDataHallsAck = {
      type: OPEN_DATA_HALLS_ACK_TYPE,
      dataHalls: [...(hub.openDataHalls(socket) ?? [])].sort(),
    };
    socket.send(JSON.stringify(ack));
  });
}

/**
 * Adds the State_Sync WebSocket route on `STATE_SYNC_PATH`, declaring `view-data-halls`. The
 * `@fastify/websocket` plugin and the access gate must be registered on `app` first
 * (`create-server.ts`). With a Session, a plain GET on the path answers 404; without one, the gate
 * answers 401.
 */
export function registerStateSyncSocket(
  app: FastifyInstance,
  options: StateSyncSocketOptions,
): void {
  app.get(
    STATE_SYNC_PATH,
    { websocket: true, config: { access: STATE_SYNC_ACCESS } },
    (socket, request) => {
      const session = request.session;
      if (session === undefined) {
        closeWithoutSession(socket);
        return;
      }
      attachStateSyncClient(
        socket,
        { key: session.key, view: hallDataViewOf(session.role) },
        options,
        request.log,
      );
    },
  );
}
