// Fakes of the transport's injected dependencies, shared by the transport tests: a fake
// WebSocket constructor and a fake `fetch` for the BackendClient, and a fake BackendClient with
// fake timers for the session controller. Every fake records what it was asked to do and lets the
// test decide when and how each request completes.
import {
  type DataHallId,
  type DataHallListResponse,
  type LayoutAndState,
  OPEN_DATA_HALLS_ACK_TYPE,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import type {
  BackendClient,
  Fetched,
  FetchInit,
  FetchLike,
  ResponseLike,
  SocketHandlers,
  WebSocketCtor,
  WebSocketLike,
} from "../../src/transport/backend-client.js";
import type { SessionTimers } from "../../src/transport/hall-session.js";

/** The element at `index`, or a thrown error naming what the test expected to exist. */
export function at<T>(items: readonly T[], index: number, what = "item"): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected ${what} ${index}, but only ${items.length} exist.`);
  }
  return item;
}

/** Lets every settled promise run its handlers. */
export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function fetched<T>(body: T, dateHeader: string | null = null): Fetched<T> {
  return { body, dateHeader, receivedAt: 0 };
}

// ---------------------------------------------------------------------------------------------
// A fake WebSocket and a fake fetch, for the BackendClient
// ---------------------------------------------------------------------------------------------

type Listener = (event: { readonly data: unknown; readonly code: number }) => void;

/** A WebSocket whose events the test fires. */
export class FakeWebSocket implements WebSocketLike {
  readonly url: string;
  readonly sent: string[] = [];
  closeCode: number | undefined;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closeCode = code ?? 1005;
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  /** The `dataHalls` of each sent open-data-halls message, in order. */
  sentOpenSets(): unknown[] {
    return this.sent.map((text) => (JSON.parse(text) as { dataHalls: unknown }).dataHalls);
  }

  fireOpen(): void {
    this.fire("open", { data: undefined, code: 0 });
  }

  /** Closes the socket from the server side; 1006 is an abnormal close (a lost socket). */
  fireClose(code = 1006): void {
    this.fire("close", { data: undefined, code });
  }

  fireMessage(data: unknown): void {
    this.fire("message", { data, code: 0 });
  }

  private fire(type: string, event: { readonly data: unknown; readonly code: number }): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

/** A WebSocket constructor that records every socket it creates. */
export function fakeWebSocketCtor(): { Ctor: WebSocketCtor; sockets: FakeWebSocket[] } {
  const sockets: FakeWebSocket[] = [];
  class Recorded extends FakeWebSocket {
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  }
  return { Ctor: Recorded, sockets };
}

export interface FakeResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** One request that `fakeFetch` received, with its options. */
export interface FakeFetchCall {
  url: string;
  init: FetchInit | undefined;
}

/**
 * A `fetch` that answers each URL path with `respond` and records every requested URL in
 * `requests`, and every URL with its options in `calls`.
 */
export function fakeFetch(respond: (url: URL, init: FetchInit | undefined) => FakeResponse): {
  fetch: FetchLike;
  requests: string[];
  calls: FakeFetchCall[];
} {
  const requests: string[] = [];
  const calls: FakeFetchCall[] = [];
  const fetch: FetchLike = (input, init) => {
    requests.push(input);
    calls.push({ url: input, init });
    const answer = respond(new URL(input), init);
    const headers = new Map(
      Object.entries(answer.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const response: ResponseLike = {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      headers: { get: (name) => headers.get(name.toLowerCase()) ?? null },
      json: () => Promise.resolve(answer.body),
      text: () =>
        Promise.resolve(
          typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? null),
        ),
    };
    return Promise.resolve(response);
  };
  return { fetch, requests, calls };
}

// ---------------------------------------------------------------------------------------------
// A fake BackendClient and fake timers, for the session controller
// ---------------------------------------------------------------------------------------------

/** One socket that the session opened through the fake BackendClient. */
export interface FakeSessionSocket {
  handlers: SocketHandlers;
  /** The open set of each `setOpenDataHalls` call, in order. */
  sent: DataHallId[][];
  closed: boolean;
}

export interface FakeBackend {
  client: BackendClient;
  sockets: FakeSessionSocket[];
  /** One deferred per Data_Hall list request, in request order. */
  lists: Deferred<Fetched<DataHallListResponse>>[];
  /** One entry per Layout and state request, in request order. */
  halls: { id: DataHallId; response: Deferred<Fetched<LayoutAndState>> }[];
  /** Acknowledges the next pending message on socket `i` with the given open set. */
  ack(i: number, ids: DataHallId[]): void;
  /** Delivers an update on socket `i`. */
  update(i: number, update: StateSyncUpdate): void;
  /** Loses socket `i`, closed with `code` (1006, an abnormal close, unless given). */
  lose(i: number, code?: number): void;
  /** Reports the end of the Session, as the BackendClient does at an HTTP 401. */
  endSession(): void;
}

export function createFakeBackend(): FakeBackend {
  const sockets: FakeSessionSocket[] = [];
  const lists: Deferred<Fetched<DataHallListResponse>>[] = [];
  const halls: { id: DataHallId; response: Deferred<Fetched<LayoutAndState>> }[] = [];
  const sessionEndedListeners = new Set<() => void>();
  const notUsed = () => Promise.reject(new Error("not used by the session tests"));
  const client: BackendClient = {
    get: notUsed,
    post: notUsed,
    postText: notUsed,
    getText: notUsed,
    put: notUsed,
    delete: notUsed,
    fetchConsoleLink: notUsed,
    onSessionEnded: (listener) => {
      sessionEndedListeners.add(listener);
      return () => {
        sessionEndedListeners.delete(listener);
      };
    },
    onOperationUpdate: () => () => {},
    fetchDataHallList: () => {
      const d = deferred<Fetched<DataHallListResponse>>();
      lists.push(d);
      return d.promise;
    },
    fetchLayoutAndState: (id) => {
      const d = deferred<Fetched<LayoutAndState>>();
      halls.push({ id, response: d });
      return d.promise;
    },
    search: () => Promise.reject(new Error("search is not used by the session tests")),
    connect: (handlers) => {
      const socket: FakeSessionSocket = { handlers, sent: [], closed: false };
      sockets.push(socket);
      return {
        setOpenDataHalls: (ids) => socket.sent.push([...ids]),
        close: () => {
          socket.closed = true;
        },
      };
    },
  };
  return {
    client,
    sockets,
    lists,
    halls,
    ack: (i, ids) =>
      at(sockets, i, "socket").handlers.onAck({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: ids }),
    update: (i, update) => at(sockets, i, "socket").handlers.onUpdate(update),
    lose: (i, code = 1006) => at(sockets, i, "socket").handlers.onClose(code),
    endSession: () => {
      for (const listener of [...sessionEndedListeners]) {
        listener();
      }
    },
  };
}

export interface FakeTimer {
  /** Fires the timer's callback and marks the timer as fired. */
  run: () => void;
  ms: number;
  cancelled: boolean;
  fired: boolean;
}

/** Timers that never fire on their own; the test runs each one. */
export function createFakeTimers(): {
  timers: SessionTimers;
  scheduled: FakeTimer[];
  /** The timers that are neither cancelled nor fired, oldest first. */
  pending(): FakeTimer[];
} {
  const scheduled: FakeTimer[] = [];
  const timers: SessionTimers = {
    setTimeout: (callback, ms) => {
      const timer: FakeTimer = {
        run: () => {
          timer.fired = true;
          callback();
        },
        ms,
        cancelled: false,
        fired: false,
      };
      scheduled.push(timer);
      return timer;
    },
    clearTimeout: (handle) => {
      if (handle !== undefined && handle !== null) {
        (handle as FakeTimer).cancelled = true;
      }
    },
  };
  return { timers, scheduled, pending: () => scheduled.filter((t) => !t.cancelled && !t.fired) };
}
