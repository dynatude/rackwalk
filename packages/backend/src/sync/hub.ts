// The update hub (design.md, "State_Sync" and "HTTP and WebSocket server"; design choice 7;
// Req 7.2, 8.9, 8.12 to 8.14). It is the update sink of the State_Sync pipeline (`state-sync.ts`):
// it keeps the open Data_Halls of every connected Rackwalk_Client, projects each update for each
// client (`project.ts`), serializes each distinct projection once, and sends it. It knows nothing
// of WebSockets: the State_Sync socket route (task 14.4) registers each socket as a `HubClient`,
// passes on the Data_Halls of each validated `OpenDataHallsMessage`, and unregisters the socket
// when it closes.
//
// Opening a Data_Hall. The hub only scopes the updates; it sends nothing when a client opens a
// Data_Hall. The client fetches the Layout and state of the Data_Hall over HTTP
// (`HALL_DATA_ROUTES.layoutAndState`), as the request flow of the design shows: it sends the
// `OpenDataHallsMessage` first, waits for the acknowledgement that the socket route sends once the
// hub has applied it (`OpenDataHallsAck`), and then requests the Layout and state, so that no
// update between
// the two is lost; updates that arrive before the response are the client's to reconcile
// (hall-view). Each message replaces the set that the client had open, an empty list closes every
// Data_Hall, and a repeated identifier counts once (`OpenDataHallsMessage`).
//
// Identifiers of no current Data_Hall open nothing (`OpenDataHallsMessage`). The hub keeps of each
// message only the identifiers that `isDataHall` accepts at that moment, and after each update it
// closes, for every client, each Data_Hall that a `data-hall-list` part of the update removes. A
// Data_Hall whose Region returns later is thus not open for any client until the client opens it
// again, after it has fetched the Layout and state anew, so no client receives the changes of a
// Data_Hall whose Layout and state it does not hold.
//
// Grouping and serialization (Req 7.2; access-and-audit design choice 9). `projectUpdate` depends
// on a client only through its view (`HallDataView`, given at `register`) and through which `hall`
// parts of the update name a Data_Hall that the client has open. The grouping key of a client is
// therefore its view and the sorted list of the Data_Halls that the client has open and that a
// `hall` part of the update names, written as the JSON of `[view, halls]` so that no identifier
// can run into another. Clients with the same key receive the same projection, so the hub projects
// and serializes once per key, at most twice per set of open Data_Halls, and sends the same string
// to every client of the group. A projection without parts (nothing of
// the update concerns the group) is neither serialized nor sent. Every client receives every
// `data-hall-list` part (Req 8.9, 8.12) and every `critical-equipment` part (Req 8.13, 8.14),
// because the projection keeps them whatever the client has open. The message is the projected
// `StateSyncUpdate` itself as one JSON text, as `STATE_SYNC_PATH` states.
//
// A slow client (Req 7.2). Sending does not wait: `send` queues the message, and the queued bytes
// show in `bufferedAmount`. A client that does not read its messages fast enough would see each
// update later than the one before, and its queue would grow without bound. Before each send the
// hub reads the client's `bufferedAmount`; where it exceeds `maxBufferedBytes`, the hub closes the
// client with `SLOW_CLIENT_CLOSE_CODE` instead of sending, removes it, and records a
// `slow-client-closed` problem. The client then shows the Disconnected_Banner, connects again, and
// fetches the Layout and state anew, which brings it up to date faster than a backlog would. The
// check is made before the send, so one update larger than the limit still reaches a client whose
// queue is empty, and the queue of a client stays within the limit plus one update. Other clients
// are never held back: no send waits for a client.
//
// One client's failure does not affect the others. A `send` that throws leaves that client out:
// the hub closes it with `SEND_FAILED_CLOSE_CODE`, removes it, records a `send-failed` problem, and
// goes on with the next client. A `close` that throws is ignored, since the client is removed
// already. No problem text holds the content of an update.
import type { DataHallId, StateSyncPart, StateSyncUpdate } from "@rackwalk/contract";
import { type HallDataView, projectUpdate } from "./project.js";
import type { StateSync, StateSyncEmission, UpdateSink } from "./state-sync.js";

/**
 * The default for `maxBufferedBytes`: 4 MiB, about 16 updates of the largest size that the
 * performance budget expects (~250 KB uncompressed, design.md, "Performance and scale budget").
 */
export const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** The WebSocket close code for a client whose queue exceeded the limit: "Try Again Later". */
export const SLOW_CLIENT_CLOSE_CODE = 1013;

/** The WebSocket close code for a client whose `send` threw: "Internal Error". */
export const SEND_FAILED_CLOSE_CODE = 1011;

/** One connected Rackwalk_Client, as the transport gives it to the hub (a `ws` WebSocket fits). */
export interface HubClient {
  /** Queues one text message for the client; must not wait for the client. */
  send(message: string): void;
  /** The bytes queued for the client and not yet sent. */
  readonly bufferedAmount: number;
  /** Closes the connection to the client. */
  close(code: number, reason: string): void;
}

/** A problem that the hub records; none holds the content of an update. */
export type HubProblem =
  | {
      /** The client's queue exceeded `maxBufferedBytes`; the client was closed and removed. */
      readonly kind: "slow-client-closed";
      readonly bufferedAmount: number;
      readonly problem: string;
    }
  | {
      /** The client's `send` threw; the client was closed and removed. */
      readonly kind: "send-failed";
      readonly problem: string;
    };

export interface UpdateHubOptions {
  /**
   * Whether an identifier names a current Data_Hall. The hub keeps of each open message only the
   * identifiers it accepts (file header). `currentDataHallsOf` gives one for a `StateSync`.
   */
  readonly isDataHall: (dataHall: DataHallId) => boolean;
  /** The queued bytes above which the hub closes a client (file header). Default 4 MiB. */
  readonly maxBufferedBytes?: number;
  /** Writes one projection as the text of one message. Default `JSON.stringify`. */
  readonly serialize?: (update: StateSyncUpdate) => string;
  /** Receives every problem as it is recorded, for example to log it. */
  readonly onProblem?: (problem: HubProblem) => void;
}

/** The clients of one grouping key, with the view and the open Data_Halls that the key lists. */
interface Group {
  readonly view: HallDataView;
  readonly openHalls: ReadonlySet<DataHallId>;
  readonly clients: HubClient[];
}

/** What the hub keeps of one registered client. */
interface ClientEntry {
  readonly view: HallDataView;
  readonly open: Set<DataHallId>;
}

/**
 * A lookup of the current Data_Halls of a `StateSync`: those of the Layout of every
 * Cloud_Connection that it holds, read at the time of each call.
 */
export function currentDataHallsOf(
  sync: Pick<StateSync, "connectionIds" | "state">,
): (dataHall: DataHallId) => boolean {
  return (dataHall) =>
    sync.connectionIds.some(
      (connectionId) =>
        sync.state(connectionId)?.layout.dataHalls.some(({ id }) => id === dataHall) ?? false,
    );
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A short, secret-free description of a thrown value: its error code or name, never its message. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
  }
  return "a non-error value";
}

export class UpdateHub {
  readonly #isDataHall: (dataHall: DataHallId) => boolean;
  readonly #maxBufferedBytes: number;
  readonly #serialize: (update: StateSyncUpdate) => string;
  readonly #onProblem: ((problem: HubProblem) => void) | undefined;
  /** The view and open Data_Halls of every registered client, in the order registered. */
  readonly #clients = new Map<HubClient, ClientEntry>();

  /** The update sink to give the `StateSync` (`StateSyncOptions.sink`). */
  readonly sink: UpdateSink = (emission: StateSyncEmission) => this.publish(emission.update);

  /** @throws RangeError when `maxBufferedBytes` is not a positive integer. */
  constructor(options: UpdateHubOptions) {
    const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    if (!Number.isSafeInteger(maxBufferedBytes) || maxBufferedBytes < 1) {
      throw new RangeError("The update hub's maxBufferedBytes must be a positive integer");
    }
    this.#isDataHall = options.isDataHall;
    this.#maxBufferedBytes = maxBufferedBytes;
    this.#serialize = options.serialize ?? ((update) => JSON.stringify(update));
    this.#onProblem = options.onProblem;
  }

  /** The number of registered clients. */
  get clientCount(): number {
    return this.#clients.size;
  }

  /**
   * Registers a connected client of the given view with no Data_Hall open. Registering it again
   * changes nothing, its view included.
   */
  register(client: HubClient, view: HallDataView): void {
    if (!this.#clients.has(client)) {
      this.#clients.set(client, { view, open: new Set() });
    }
  }

  /** Removes a client; it receives nothing more. Does nothing for a client not registered. */
  unregister(client: HubClient): void {
    this.#clients.delete(client);
  }

  /**
   * Replaces the open Data_Halls of a client with those of one `OpenDataHallsMessage`, keeping
   * only the identifiers of current Data_Halls (file header). Returns false, and changes nothing,
   * for a client that is not registered, for example one whose socket closed meanwhile.
   */
  setOpenDataHalls(client: HubClient, dataHalls: readonly DataHallId[]): boolean {
    const entry = this.#clients.get(client);
    if (entry === undefined) {
      return false;
    }
    this.#clients.set(client, {
      view: entry.view,
      open: new Set(dataHalls.filter((dataHall) => this.#isDataHall(dataHall))),
    });
    return true;
  }

  /** The open Data_Halls of a client, or undefined for a client that is not registered. */
  openDataHalls(client: HubClient): ReadonlySet<DataHallId> | undefined {
    const entry = this.#clients.get(client);
    return entry === undefined ? undefined : new Set(entry.open);
  }

  /**
   * Sends each registered client its projection of the update (Req 8.12 to 8.14), serialized once
   * per grouping key (file header), and then closes for every client each Data_Hall that the
   * update removes from the Data_Hall list.
   */
  publish(update: StateSyncUpdate): void {
    const hallsOfUpdate = new Set<DataHallId>();
    for (const part of update.parts) {
      if (part.kind === "hall") {
        hallsOfUpdate.add(part.dataHall);
      }
    }
    for (const { view, openHalls, clients } of this.#groups(hallsOfUpdate).values()) {
      const projected = projectUpdate(update, openHalls, view);
      if (projected.parts.length === 0) {
        continue;
      }
      const message = this.#serialize(projected);
      for (const client of clients) {
        this.#send(client, message);
      }
    }
    this.#closeRemoved(update.parts);
  }

  // -------------------------------------------------------------------------------------------

  /** The registered clients by grouping key, each group with the view and open Data_Halls of its key. */
  #groups(hallsOfUpdate: ReadonlySet<DataHallId>): Map<string, Group> {
    const groups = new Map<string, Group>();
    for (const [client, { view, open }] of this.#clients) {
      const relevant = [...open]
        .filter((dataHall) => hallsOfUpdate.has(dataHall))
        .sort(compareCodeUnits);
      const key = JSON.stringify([view, relevant]);
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, { view, openHalls: new Set(relevant), clients: [client] });
      } else {
        group.clients.push(client);
      }
    }
    return groups;
  }

  /** Sends one message to one client, or closes a slow or failing client (file header). */
  #send(client: HubClient, message: string): void {
    if (!this.#clients.has(client)) {
      return;
    }
    const bufferedAmount = client.bufferedAmount;
    if (bufferedAmount > this.#maxBufferedBytes) {
      this.#drop(client, SLOW_CLIENT_CLOSE_CODE, "The client did not keep up with the updates.");
      this.#onProblem?.({
        kind: "slow-client-closed",
        bufferedAmount,
        problem: `A client was disconnected because ${bufferedAmount} bytes were queued for it, more than the limit of ${this.#maxBufferedBytes}.`,
      });
      return;
    }
    try {
      client.send(message);
    } catch (error) {
      this.#drop(client, SEND_FAILED_CLOSE_CODE, "An update could not be sent.");
      this.#onProblem?.({
        kind: "send-failed",
        problem: `A client was disconnected because an update could not be sent to it (${describe(error)}).`,
      });
    }
  }

  /** Removes a client and closes it, ignoring a close that throws. */
  #drop(client: HubClient, code: number, reason: string): void {
    this.#clients.delete(client);
    try {
      client.close(code, reason);
    } catch {
      // The client is removed already; a failed close changes nothing for the others.
    }
  }

  /** Closes, for every client, each Data_Hall that the parts remove from the Data_Hall list. */
  #closeRemoved(parts: readonly StateSyncPart[]): void {
    const removed = parts.flatMap((part) => (part.kind === "data-hall-list" ? part.removed : []));
    if (removed.length === 0) {
      return;
    }
    for (const { open } of this.#clients.values()) {
      for (const dataHall of removed) {
        open.delete(dataHall);
      }
    }
  }
}
