// The State_Sync sockets of each Session (access-and-audit design.md, design choice 5; Components,
// "SessionClients and the State_Sync socket route"; Req 1.10, 1.13).
//
// The State_Sync socket route (`../server/state-sync-socket.ts`) adds each socket of a signed-in
// User under the key of the User's Session and removes it when it closes. `SessionClients` uses
// them for two things:
//   - `send` pushes a session message, the `cloud-identities` status, a `cloud-sign-in-result`, or
//     an `operation-update` (vm-operations Req 5.22), to every socket of one Session (Req 3.9, 3.11). The message is serialized once. A socket
//     whose `send` throws is left to the hub and to its own close handler; the other sockets still
//     receive the message.
//   - `closeAll` is the `SessionSockets` step of the SessionStore's Session end (Req 1.13): it
//     forgets the Session's sockets, unregisters each from the update hub first, so no further
//     State_Sync update reaches it, and closes it with `SESSION_ENDED_CLOSE_CODE` (4401) and the
//     reason "The Session has ended.". The Rackwalk_Client receives the close frame at once and
//     treats 4401 as the end of the Session (design choice 17). A socket that has not completed the
//     close handshake after `closeGracePeriodMs` (1 second by default, as the shutdown of
//     `create-server.ts`) is terminated, so the connection is closed well within the 5 seconds of
//     Req 1.13 even where the client does not answer.
// A socket added under a key after `closeAll` for that key starts a new set; the route only adds a
// socket whose upgrade the access gate found a Session for.
import {
  type CloudIdentitiesMessage,
  type CloudSignInProgressMessage,
  type CloudSignInResultMessage,
  type OperationUpdateMessage,
  SESSION_ENDED_CLOSE_CODE,
} from "@rackwalk/contract";
import { SYSTEM_TIMERS, type Timers } from "../adapters/runtime.js";
import type { HubClient, UpdateHub } from "../sync/hub.js";
import type { SessionKey, SessionSockets } from "./session-store.js";

/** The close reason of a socket whose Session has ended (design choice 5). */
export const SESSION_ENDED_CLOSE_REASON = "The Session has ended.";

/** The default for `closeGracePeriodMs`. */
export const DEFAULT_SESSION_CLOSE_GRACE_PERIOD_MS = 1_000;

/** One State_Sync socket of a Session, as the route gives it (a `ws` WebSocket fits). */
export interface SessionSocket extends HubClient {
  /** The `ws` ready state; `OPEN` is 1. */
  readonly readyState: number;
  /** Destroys the connection without the close handshake. */
  terminate(): void;
  /** Listens for the close of the connection once. */
  once(event: "close", listener: () => void): unknown;
}

/**
 * A session message that `send` pushes to the sockets of a Session: the Cloud_Identity status, a
 * Cloud_Sign_In result or progress (keyless-connections design choice 2), or a change of one of the
 * Session's Operations (vm-operations Req 5.22).
 */
export type SessionMessage =
  | CloudIdentitiesMessage
  | CloudSignInResultMessage
  | CloudSignInProgressMessage
  | OperationUpdateMessage;

export interface SessionClientsOptions {
  /** The update hub, from which `closeAll` unregisters each socket before closing it. */
  readonly hub: Pick<UpdateHub, "unregister">;
  /** The timers of the close grace period; the system timers by default. */
  readonly timers?: Timers;
  /** How long a closed socket may take for the close handshake before it is terminated. */
  readonly closeGracePeriodMs?: number;
}

/** The `ws` ready state of an open socket. */
const OPEN = 1;
/** The `ws` ready state of a closed socket. */
const CLOSED = 3;

/** The State_Sync sockets of each Session (file header). */
export class SessionClients implements SessionSockets {
  readonly #hub: Pick<UpdateHub, "unregister">;
  readonly #timers: Timers;
  readonly #gracePeriodMs: number;
  readonly #sockets = new Map<SessionKey, Set<SessionSocket>>();

  /** @throws RangeError when `closeGracePeriodMs` is not a non-negative integer. */
  constructor(options: SessionClientsOptions) {
    const gracePeriodMs = options.closeGracePeriodMs ?? DEFAULT_SESSION_CLOSE_GRACE_PERIOD_MS;
    if (!Number.isSafeInteger(gracePeriodMs) || gracePeriodMs < 0) {
      throw new RangeError("SessionClients' closeGracePeriodMs must be a non-negative integer");
    }
    this.#hub = options.hub;
    this.#timers = options.timers ?? SYSTEM_TIMERS;
    this.#gracePeriodMs = gracePeriodMs;
  }

  /** The number of sockets held for a Session. */
  socketCount(key: SessionKey): number {
    return this.#sockets.get(key)?.size ?? 0;
  }

  /** Adds a socket under its Session. */
  add(key: SessionKey, socket: SessionSocket): void {
    let sockets = this.#sockets.get(key);
    if (sockets === undefined) {
      sockets = new Set();
      this.#sockets.set(key, sockets);
    }
    sockets.add(socket);
  }

  /** Removes a socket of a Session; removing one that is not held does nothing. */
  remove(key: SessionKey, socket: SessionSocket): void {
    const sockets = this.#sockets.get(key);
    if (sockets === undefined) return;
    sockets.delete(socket);
    if (sockets.size === 0) this.#sockets.delete(key);
  }

  /** Sends a session message to every open socket of a Session (file header). */
  send(key: SessionKey, message: SessionMessage): void {
    const sockets = this.#sockets.get(key);
    if (sockets === undefined) return;
    const text = JSON.stringify(message);
    for (const socket of sockets) {
      if (socket.readyState !== OPEN) continue;
      try {
        socket.send(text);
      } catch {
        // The socket is failing; its close handler removes it.
      }
    }
  }

  /**
   * Unregisters every socket of a Session from the hub and closes it with 4401, terminating it
   * after the grace period (file header, Req 1.13).
   */
  closeAll(key: SessionKey): void {
    const sockets = this.#sockets.get(key);
    if (sockets === undefined) return;
    this.#sockets.delete(key);
    for (const socket of sockets) {
      this.#hub.unregister(socket);
      this.#close(socket);
    }
  }

  #close(socket: SessionSocket): void {
    if (socket.readyState === CLOSED) return;
    const cancel = this.#timers.setTimeout(() => {
      try {
        socket.terminate();
      } catch {
        // Already destroyed.
      }
    }, this.#gracePeriodMs);
    socket.once("close", cancel);
    try {
      socket.close(SESSION_ENDED_CLOSE_CODE, SESSION_ENDED_CLOSE_REASON);
    } catch {
      cancel();
      try {
        socket.terminate();
      } catch {
        // Already destroyed.
      }
    }
  }
}
