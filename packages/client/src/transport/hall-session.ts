// The session controller of the transport (hall-view design.md, Architecture, "Startup and open
// flow" and "Reconnection order"; Error Handling, "Transport faults"). It drives the BackendClient
// and the State_Sync client reducers, and reports to a listener what the view shows.
//
// Startup: open the socket, send an empty open set, wait for its acknowledgement, fetch the
// Data_Hall list, and apply the `data-hall-list` parts buffered since the socket was opened.
//
// Open: send the whole open set, wait for the acknowledgement of that message (acks arrive one per
// message, in order, so a FIFO of pending opens matches them), fetch the Layout and state, build
// the `DisplayedState`, and replay the `hall` parts buffered since that acknowledgement. A fetched
// Layout and state whose Data_Hall is no longer current when it arrives is discarded.
//
// Lost socket (Requirement 6, criteria 5 to 7): report disconnected for the Disconnected_Banner,
// reconnect on `nextBackoff`, repeat the handshake with the current open set, reload the Data_Hall
// list and then, when the current Data_Hall is still listed, its Layout and state, replay, and only
// then report connected. A current Data_Hall that the reloaded list no longer holds, that the
// acknowledgement does not list, or whose Layout and state answers 404 is closed without a reload
// (Requirement 6, criterion 11). The socket attempt counter resets on the acknowledgement of the
// handshake.
//
// A failed HTTP fetch is retried on the same backoff while the last displayed list and state stay
// shown (Requirement 7, criterion 1). Opening and leaving a Data_Hall each report the open set to
// the backend (Requirement 6, criterion 12).
//
// Ended Session (access-and-audit design choice 17; Req 1.10, 1.11): an HTTP 401 from any request
// of the BackendClient, or a socket close with `SESSION_ENDED_CLOSE_CODE` (4401), puts the session
// into the `session-ended` status. It cancels every reconnection and retry timer, closes the
// socket, and makes no further request, and it does not report `disconnected`, so the
// Disconnected_Banner does not show; this takes precedence over hall-view Requirement 6,
// criteria 5 to 7. A close with any other code is a lost socket as above. The bootstrap sends the
// User to the sign-in on this status (access-and-audit task 11.8).
//
// The session messages of the socket (`cloud-identities`, `cloud-sign-in-result`) are handed to
// `HallSessionListener.onSessionMessage` as they arrive.
//
// Load status (hall-polish task 21.2; Req 10.11, 10.12): from the open of a Data_Hall until its
// Layout and state is built, `onHallLoadStatus` reports the stage (waiting for the backend,
// receiving with the bytes so far from the streamed body, building the hall) and the start time
// on the injected clock. A failed fetch reports the failure and keeps retrying on the backoff
// without reporting stages; `retryDataHall` starts the load again at once, from `waiting`.
//
// Timers, the random factor of the backoff, and the clock are injected, so tests drive the flows
// with fakes.
import {
  type DataHallId,
  type DataHallListPart,
  type DataHallSummary,
  type HallPart,
  type OpenDataHallsAck,
  SESSION_ENDED_CLOSE_CODE,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { applyHallPart } from "../state/apply-hall-part.js";
import {
  applyDataHallListPart,
  type DataHallListState,
  fromDataHallListResponse,
} from "../state/data-hall-list.js";
import {
  type DisplayedState,
  fromLayoutAndState,
  type HallChangeSet,
} from "../state/displayed-state.js";
import { estimatedServerNow, nextClockOffset } from "../status/staleness.js";
import {
  type BackendClient,
  BackendHttpError,
  type Fetched,
  type LoadProgress,
  type SessionServerMessage,
  type SocketHandle,
  type TransportLogger,
} from "./backend-client.js";
import { nextBackoff } from "./backoff.js";

// ---------------------------------------------------------------------------------------------
// The interface
// ---------------------------------------------------------------------------------------------

/** The timer functions that the session uses; the browser's globals satisfy them. */
export interface SessionTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * The connection status for the Disconnected_Banner: `connecting` until the first handshake and
 * reloads complete, `disconnected` from a lost socket until the reconnection reloads complete.
 * `session-ended` is final: the Session has ended (an HTTP 401 or the close code 4401), the
 * session no longer reconnects or retries, and the Disconnected_Banner is not shown for it
 * (access-and-audit design choice 17).
 */
export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "session-ended";

/** Why a `DisplayedState` was loaded: the User opened the Data_Hall, or a reconnection reloaded it. */
export type HallLoadCause = "open" | "reload";

/** The current Data_Hall that the session closed because the backend no longer has it. */
export interface RemovedDataHall {
  dataHall: DataHallId;
  /** Its last known summary, which names it in the message (design choice 18), where known. */
  summary: DataHallSummary | undefined;
}

/**
 * The stage of a Layout and state load (hall-polish Req 10.11): waiting for the Rackwalk_Backend,
 * receiving the body, or building the hall from it.
 */
export type HallLoadStage = "waiting" | "receiving" | "building";

/**
 * Where the load of the current Data_Hall's Layout and state stands, for the Hall_View area
 * (hall-polish Req 10.11, 10.12). `startedAt` is the client clock when the User opened the
 * Data_Hall or asked to load it again; it is kept across retries and reconnections.
 */
export type HallLoadStatus =
  | {
      kind: "loading";
      dataHall: DataHallId;
      stage: HallLoadStage;
      /** The bytes of the body received so far; 0 while waiting. */
      bytes: number;
      startedAt: number;
    }
  | {
      kind: "failed";
      dataHall: DataHallId;
      /** What failed, in a sentence, such as the HTTP status the backend answered with. */
      failure: string;
      startedAt: number;
    };

/** What the session reports. Every handler is optional. */
export interface HallSessionListener {
  onConnectionStatus?(status: ConnectionStatus): void;
  /**
   * The load of the current Data_Hall's Layout and state progressed or failed; null once it has
   * loaded or no Data_Hall is current. A failed load keeps retrying on the backoff while the
   * failure is reported, until it loads or `retryDataHall` starts it again.
   */
  onHallLoadStatus?(status: HallLoadStatus | null): void;
  /** A new Data_Hall list for the Hall_Selector (Requirement 6, criterion 10). */
  onDataHallList?(list: DataHallListState): void;
  /** A new `DisplayedState` of the current Data_Hall, which replaces the previous one whole. */
  onHallLoaded?(state: DisplayedState, cause: HallLoadCause): void;
  /** The reducer advanced the displayed state in place; the change set names what it touched. */
  onHallChanged?(state: DisplayedState, changes: HallChangeSet): void;
  /** The current Data_Hall was closed as removed (Requirement 6, criterion 11). */
  onHallRemoved?(removed: RemovedDataHall): void;
  /** A State_Sync update of the current socket, before the session applies any of its parts. */
  onUpdateReceived?(update: StateSyncUpdate): void;
  /**
   * The same update once the session has applied its parts and reported the list and the change
   * sets that they caused. The Notification_Center reads its `critical-equipment` parts here,
   * whole, because an update with more than ten of them gives one grouped notification.
   */
  onUpdateApplied?(update: StateSyncUpdate): void;
  /**
   * A `cloud-identities` or `cloud-sign-in-result` message of the current socket, for the
   * AccountPanel and the Cloud_Sign_In handling (access-and-audit Req 3.9, 3.11).
   */
  onSessionMessage?(message: SessionServerMessage): void;
}

export interface HallSessionDeps {
  client: BackendClient;
  logger: TransportLogger;
  listener?: HallSessionListener;
  /** `setTimeout` and `clearTimeout` unless a test injects fakes. */
  timers?: SessionTimers;
  /** The jitter factor of the backoff, in [0, 1); `Math.random` unless a test injects one. */
  random?: () => number;
  /** The client clock in epoch milliseconds; `Date.now` unless a test injects one. */
  now?: () => number;
}

export interface HallSession {
  /** Opens the socket and runs the startup flow. Later calls do nothing. */
  start(): void;
  /** Makes the Data_Hall current and runs the open flow. Opening the current one does nothing. */
  openDataHall(id: DataHallId): void;
  /** Closes the current Data_Hall and reports the empty open set. */
  leaveDataHall(): void;
  /**
   * Loads the current Data_Hall's Layout and state again now, from the control of a failed load
   * (hall-polish Req 10.12): the stages are reported again from `waiting`, with a new start time.
   */
  retryDataHall(): void;
  /** The load status of the current Data_Hall, as last reported to `onHallLoadStatus`. */
  hallLoadStatus(): HallLoadStatus | null;
  /** Closes the socket and cancels every timer. No handler is called after this. */
  dispose(): void;
  /** The current status; `session-ended` once the Session has ended. */
  connectionStatus(): ConnectionStatus;
  dataHallList(): DataHallListState | undefined;
  currentDataHall(): DataHallId | undefined;
  /** The displayed state of the current Data_Hall, kept while a reload or retry is under way. */
  displayedState(): DisplayedState | undefined;
  /** The estimated server time, from the clock offset of the latest `Date` header (design choice 19). */
  serverNow(): number;
}

// ---------------------------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------------------------

interface PendingOpen {
  seq: number;
}

interface Connection {
  handle: SocketHandle | undefined;
  /** The messages sent on this socket whose acknowledgement has not arrived, oldest first. */
  pending: PendingOpen[];
  handshakeSeq: number;
  handshakeAcked: boolean;
}

/** A Data_Hall list load: buffers `data-hall-list` parts until the list response is applied. */
interface ListLoad {
  buffer: DataHallListPart[];
  fetching: boolean;
  attempt: number;
}

/** A Layout and state load of the current Data_Hall. */
interface HallLoad {
  id: DataHallId;
  /** The message whose acknowledgement gates the fetch: the latest one sent with this open set. */
  ackSeq: number;
  /** Undefined until that acknowledgement; then the `hall` parts received since, in order. */
  buffer: HallPart[] | undefined;
  /** Whether that acknowledgement listed the Data_Hall as open. */
  ackListed: boolean;
  fetching: boolean;
  attempt: number;
  cause: HallLoadCause;
  /** Whether a fetch of this load has failed; its retries then report no stages. */
  failed: boolean;
}

interface TimerSlot {
  handle: unknown;
}

const defaultTimers: SessionTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]),
};

function statusOf(error: unknown): number | null {
  return error instanceof BackendHttpError ? error.status : null;
}

/** The failure of a Layout and state request in a sentence; never the response body. */
export function describeLoadFailure(error: unknown): string {
  if (error instanceof BackendHttpError) {
    return `The Rackwalk backend answered with HTTP ${error.status}.`;
  }
  if (error instanceof SyntaxError) {
    return "The Rackwalk backend sent a response that could not be read.";
  }
  return "The request did not reach the Rackwalk backend.";
}

// ---------------------------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------------------------

export function createHallSession(deps: HallSessionDeps): HallSession {
  const { client, logger } = deps;
  const listener = deps.listener ?? {};
  const timers = deps.timers ?? defaultTimers;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;

  let started = false;
  let disposed = false;
  /** The Session has ended (design choice 17); final, like `disposed`, but still reported. */
  let ended = false;
  let stopSessionEndedListener: (() => void) | undefined;
  let status: ConnectionStatus = "connecting";
  let connection: Connection | undefined;
  let seq = 0;
  let socketAttempt = 0;
  let list: DataHallListState | undefined;
  let listLoad: ListLoad | undefined;
  let current: DataHallId | undefined;
  let displayed: DisplayedState | undefined;
  let hallLoad: HallLoad | undefined;
  let offset: number | undefined;
  let reconnectTimer: TimerSlot | undefined;
  let listRetryTimer: TimerSlot | undefined;
  let hallRetryTimer: TimerSlot | undefined;
  let loadStatus: HallLoadStatus | null = null;

  function setLoadStatus(next: HallLoadStatus | null): void {
    if (loadStatus === null && next === null) {
      return;
    }
    loadStatus = next;
    listener.onHallLoadStatus?.(next);
  }

  /** The start time of the current Data_Hall's load: kept while the status is for the same one. */
  function startedAtFor(id: DataHallId): number {
    return loadStatus?.dataHall === id ? loadStatus.startedAt : now();
  }

  /** Reports a stage of the load, unless one of its fetches has failed. */
  function reportStage(load: HallLoad, stage: HallLoadStage, bytes: number): void {
    if (load.failed) {
      return;
    }
    const startedAt = startedAtFor(load.id);
    setLoadStatus({ kind: "loading", dataHall: load.id, stage, bytes, startedAt });
  }

  function later(ms: number, run: () => void): TimerSlot {
    const slot: TimerSlot = { handle: undefined };
    slot.handle = timers.setTimeout(() => {
      if (!disposed && !ended) {
        run();
      }
    }, ms);
    return slot;
  }

  function cancel(slot: TimerSlot | undefined): undefined {
    if (slot !== undefined) {
      timers.clearTimeout(slot.handle);
    }
    return undefined;
  }

  function setStatus(next: ConnectionStatus): void {
    if (status !== next) {
      status = next;
      listener.onConnectionStatus?.(next);
    }
  }

  function noteOffset<T>(fetched: Fetched<T>): void {
    offset = nextClockOffset(offset, fetched.dateHeader, fetched.receivedAt);
  }

  function newHallLoad(id: DataHallId, ackSeq: number, cause: HallLoadCause): HallLoad {
    // A load that replaces a failed one of the same Data_Hall, after a reconnection, keeps the failure.
    const failed = loadStatus?.kind === "failed" && loadStatus.dataHall === id;
    const load: HallLoad = {
      id,
      ackSeq,
      buffer: undefined,
      ackListed: false,
      fetching: false,
      attempt: 0,
      cause,
      failed,
    };
    reportStage(load, "waiting", 0);
    return load;
  }

  function dropHallLoad(): void {
    hallLoad = undefined;
    hallRetryTimer = cancel(hallRetryTimer);
  }

  /** Sends the whole open set on the socket; the sequence number of the message, if sent. */
  function sendOpenSet(): number | undefined {
    const conn = connection;
    if (conn?.handle === undefined) {
      return undefined;
    }
    seq += 1;
    conn.pending.push({ seq });
    conn.handle.setOpenDataHalls(current === undefined ? [] : [current]);
    return seq;
  }

  /** Reports connected once the handshake is acknowledged and both reloads are done. */
  function maybeReportConnected(): void {
    if (
      status === "connected" ||
      connection?.handshakeAcked !== true ||
      listLoad !== undefined ||
      hallLoad !== undefined
    ) {
      return;
    }
    setStatus("connected");
  }

  // --- Socket ---------------------------------------------------------------------------------

  function connectSocket(): void {
    reconnectTimer = undefined;
    const conn: Connection = {
      handle: undefined,
      pending: [],
      handshakeSeq: 0,
      handshakeAcked: false,
    };
    connection = conn;
    // Data_Hall list parts are buffered from the moment the socket exists.
    listLoad = { buffer: [], fetching: false, attempt: 0 };
    const handle = client.connect({
      onOpen: () => {},
      onAck: (ack) => {
        if (connection === conn) {
          handleAck(conn, ack);
        }
      },
      onUpdate: (update) => {
        if (connection === conn) {
          handleUpdate(update);
        }
      },
      onSessionMessage: (message) => {
        if (connection === conn) {
          listener.onSessionMessage?.(message);
        }
      },
      onClose: (code) => {
        if (connection !== conn) {
          return;
        }
        if (code === SESSION_ENDED_CLOSE_CODE) {
          enterSessionEnded();
        } else {
          handleSocketLoss();
        }
      },
    });
    if (connection !== conn) {
      // The socket was lost while connecting; the loss has scheduled the next attempt.
      handle.close();
      return;
    }
    conn.handle = handle;
    conn.handshakeSeq = sendOpenSet() ?? 0;
    if (current !== undefined) {
      const cause: HallLoadCause = displayed?.dataHallId === current ? "reload" : "open";
      hallLoad = newHallLoad(current, conn.handshakeSeq, cause);
    }
  }

  function handleSocketLoss(): void {
    connection = undefined;
    listLoad = undefined;
    listRetryTimer = cancel(listRetryTimer);
    // The displayed list and state stay shown; the reconnection reloads them.
    dropHallLoad();
    setStatus("disconnected");
    const delay = nextBackoff(socketAttempt, random);
    socketAttempt += 1;
    reconnectTimer = later(delay, connectSocket);
  }

  /**
   * The Session has ended (an HTTP 401 or the close code 4401): cancel every reconnection and
   * retry timer, close the socket, and report `session-ended` in place of `disconnected`.
   */
  function enterSessionEnded(): void {
    if (disposed || ended) {
      return;
    }
    ended = true;
    stopSessionEndedListener?.();
    stopSessionEndedListener = undefined;
    reconnectTimer = cancel(reconnectTimer);
    listRetryTimer = cancel(listRetryTimer);
    hallRetryTimer = cancel(hallRetryTimer);
    const conn = connection;
    connection = undefined;
    listLoad = undefined;
    hallLoad = undefined;
    conn?.handle?.close();
    setStatus("session-ended");
  }

  function handleAck(conn: Connection, ack: OpenDataHallsAck): void {
    const entry = conn.pending.shift();
    if (entry === undefined) {
      logger.warn("Dropped an open-data-halls acknowledgement without a pending open.");
      return;
    }
    if (entry.seq === conn.handshakeSeq) {
      conn.handshakeAcked = true;
      socketAttempt = 0;
      fetchList();
    }
    const load = hallLoad;
    if (load !== undefined && load.ackSeq === entry.seq) {
      load.buffer = [];
      load.ackListed = ack.dataHalls.includes(load.id);
      advanceHallLoad();
    }
  }

  function handleUpdate(update: StateSyncUpdate): void {
    listener.onUpdateReceived?.(update);
    for (const part of update.parts) {
      switch (part.kind) {
        case "data-hall-list":
          if (listLoad !== undefined) {
            listLoad.buffer.push(part);
          } else if (list !== undefined) {
            setList(applyDataHallListPart(list, part));
          }
          break;
        case "hall":
          if (hallLoad !== undefined && hallLoad.id === part.dataHall) {
            // Before the gating acknowledgement the part is dropped: the fetch holds it.
            hallLoad.buffer?.push(part);
          } else if (hallLoad === undefined && displayed?.dataHallId === part.dataHall) {
            const changes = applyHallPart(displayed, part);
            listener.onHallChanged?.(displayed, changes);
          }
          break;
        case "critical-equipment":
          // The listener reads these parts from the whole update, in `onUpdateApplied`.
          break;
      }
    }
    if (!disposed) {
      listener.onUpdateApplied?.(update);
    }
  }

  // --- The Data_Hall list ---------------------------------------------------------------------

  function setList(next: DataHallListState): void {
    const previous = list;
    list = next;
    listener.onDataHallList?.(next);
    if (current !== undefined && !next.dataHalls.has(current)) {
      closeRemoved(previous?.dataHalls.get(current));
    }
  }

  function fetchList(): void {
    const load = listLoad;
    if (load === undefined || load.fetching) {
      return;
    }
    load.fetching = true;
    client.fetchDataHallList().then(
      (fetched) => {
        if (disposed || listLoad !== load) {
          return;
        }
        noteOffset(fetched);
        let next = fromDataHallListResponse(fetched.body);
        for (const part of load.buffer) {
          next = applyDataHallListPart(next, part);
        }
        listLoad = undefined;
        setList(next);
        advanceHallLoad();
        maybeReportConnected();
      },
      (error: unknown) => {
        if (disposed || listLoad !== load) {
          return;
        }
        load.fetching = false;
        const delay = nextBackoff(load.attempt, random);
        load.attempt += 1;
        logger.warn("The Data_Hall list request failed; retrying.", {
          status: statusOf(error),
          delay,
        });
        listRetryTimer = later(delay, () => {
          listRetryTimer = undefined;
          fetchList();
        });
      },
    );
  }

  // --- The Layout and state -------------------------------------------------------------------

  /** Fetches the Layout and state once its acknowledgement has arrived and the list is loaded. */
  function advanceHallLoad(): void {
    const load = hallLoad;
    if (
      load === undefined ||
      load.buffer === undefined ||
      load.fetching ||
      listLoad !== undefined
    ) {
      return;
    }
    if (!load.ackListed || list?.dataHalls.has(load.id) !== true) {
      closeRemoved(list?.dataHalls.get(load.id));
      return;
    }
    fetchHall(load);
  }

  function fetchHall(load: HallLoad): void {
    load.fetching = true;
    const onProgress = (progress: LoadProgress): void => {
      if (!disposed && hallLoad === load) {
        reportStage(load, progress.stage, progress.bytes);
      }
    };
    client.fetchLayoutAndState(load.id, onProgress).then(
      (fetched) => {
        if (disposed || hallLoad !== load) {
          // The Data_Hall is no longer current, or a reconnection replaced this load.
          return;
        }
        noteOffset(fetched);
        const bytes = loadStatus?.kind === "loading" ? loadStatus.bytes : 0;
        reportStage(load, "building", bytes);
        const state = fromLayoutAndState(fetched.body);
        for (const part of load.buffer ?? []) {
          applyHallPart(state, part);
        }
        hallLoad = undefined;
        displayed = state;
        setLoadStatus(null);
        listener.onHallLoaded?.(state, load.cause);
        maybeReportConnected();
      },
      (error: unknown) => {
        if (disposed || hallLoad !== load) {
          return;
        }
        if (statusOf(error) === 404) {
          closeRemoved(list?.dataHalls.get(load.id));
          return;
        }
        load.failed = true;
        setLoadStatus({
          kind: "failed",
          dataHall: load.id,
          failure: describeLoadFailure(error),
          startedAt: startedAtFor(load.id),
        });
        load.fetching = false;
        const delay = nextBackoff(load.attempt, random);
        load.attempt += 1;
        logger.warn("The Layout and state request failed; retrying.", {
          status: statusOf(error),
          delay,
        });
        hallRetryTimer = later(delay, () => {
          hallRetryTimer = undefined;
          if (hallLoad === load) {
            advanceHallLoad();
          }
        });
      },
    );
  }

  /** Closes the current Data_Hall as removed and reports the open set without it. */
  function closeRemoved(summary: DataHallSummary | undefined): void {
    const id = current;
    if (id === undefined) {
      return;
    }
    current = undefined;
    displayed = undefined;
    dropHallLoad();
    setLoadStatus(null);
    sendOpenSet();
    listener.onHallRemoved?.({ dataHall: id, summary });
    maybeReportConnected();
  }

  // --- The session ----------------------------------------------------------------------------

  return {
    start() {
      if (started || disposed) {
        return;
      }
      started = true;
      // Called at once where the Session has already ended, which leaves the socket unopened.
      stopSessionEndedListener = client.onSessionEnded(enterSessionEnded);
      if (!ended) {
        connectSocket();
      }
    },
    openDataHall(id) {
      if (disposed || ended || current === id) {
        return;
      }
      current = id;
      displayed = undefined;
      dropHallLoad();
      // A new start time for the newly opened Data_Hall.
      setLoadStatus(null);
      const sent = sendOpenSet();
      if (sent !== undefined) {
        hallLoad = newHallLoad(id, sent, "open");
      } else {
        // Without a socket, the next reconnection's handshake carries the open set.
        setLoadStatus({
          kind: "loading",
          dataHall: id,
          stage: "waiting",
          bytes: 0,
          startedAt: now(),
        });
      }
    },
    leaveDataHall() {
      if (disposed || ended || current === undefined) {
        return;
      }
      current = undefined;
      displayed = undefined;
      dropHallLoad();
      setLoadStatus(null);
      sendOpenSet();
      maybeReportConnected();
    },
    retryDataHall() {
      if (disposed || ended || current === undefined) {
        return;
      }
      const id = current;
      setLoadStatus(null);
      const load = hallLoad;
      if (load === undefined) {
        // No socket: the reconnection loads the Data_Hall.
        setLoadStatus({
          kind: "loading",
          dataHall: id,
          stage: "waiting",
          bytes: 0,
          startedAt: now(),
        });
        return;
      }
      load.failed = false;
      reportStage(load, "waiting", 0);
      if (!load.fetching) {
        hallRetryTimer = cancel(hallRetryTimer);
        load.attempt = 0;
        advanceHallLoad();
      }
    },
    hallLoadStatus: () => loadStatus,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      stopSessionEndedListener?.();
      stopSessionEndedListener = undefined;
      reconnectTimer = cancel(reconnectTimer);
      listRetryTimer = cancel(listRetryTimer);
      hallRetryTimer = cancel(hallRetryTimer);
      const conn = connection;
      connection = undefined;
      listLoad = undefined;
      hallLoad = undefined;
      conn?.handle?.close();
    },
    connectionStatus: () => status,
    dataHallList: () => list,
    currentDataHall: () => current,
    displayedState: () => displayed,
    serverNow: () => estimatedServerNow(now(), offset),
  };
}
