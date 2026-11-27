// The BackendClient (design.md, Components and Interfaces, "BackendClient (transport)"): the HTTP
// requests of the hall data and the State_Sync WebSocket, over an injected `fetch` and WebSocket
// constructor so that tests run it against fakes.
//
// - The Data_Hall list and the Layout and state each return the response's HTTP `Date` header
//   with the client receive time, from which the caller takes the clock offset (design choice 19).
// - A response that is not 2xx rejects with a `BackendHttpError` carrying the status, so the
//   caller can treat a 404 for the Layout and state as a removed Data_Hall (Requirement 6,
//   criterion 11).
// - `search` sends the term, the current Data_Hall, and the encoded cursor (Requirement 2,
//   criteria 6, 11).
// - The socket sends each `OpenDataHallsMessage` with the whole open set, tells the
//   acknowledgement from an update with `isOpenDataHallsAck`, and drops and logs a malformed
//   message while keeping the socket open (Error Handling, "Malformed server message").
import {
  type DataHallId,
  type DataHallListResponse,
  encodeSearchCursor,
  HALL_DATA_ROUTES,
  isOpenDataHallsAck,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type OpenDataHallsAck,
  type OpenDataHallsMessage,
  SEARCH_CURSOR_PARAMETER,
  SEARCH_HALL_PARAMETER,
  SEARCH_QUERY_PARAMETER,
  type SearchCursor,
  type SearchResponse,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
  type StateSyncUpdate,
} from "@rackwalk/contract";

// ---------------------------------------------------------------------------------------------
// Injected dependencies
// ---------------------------------------------------------------------------------------------

/** The part of a fetch `Response` that the client reads. */
export interface ResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/** The part of `fetch` that the client calls; the browser's `fetch` satisfies it. */
export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<ResponseLike>;

/** The part of a WebSocket that the client uses; the browser's `WebSocket` satisfies it. */
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
}

/** A WebSocket constructor; the browser's `WebSocket` satisfies it. */
export type WebSocketCtor = new (url: string) => WebSocketLike;

/** Where the transport reports what it drops. Never handed secrets or message contents. */
export interface TransportLogger {
  warn(message: string, detail?: Record<string, unknown>): void;
}

export interface BackendClientDeps {
  /** The origin of the Rackwalk_Backend, such as `location.origin`. */
  baseUrl: string;
  fetch: FetchLike;
  WebSocket: WebSocketCtor;
  logger: TransportLogger;
  /** The client clock in epoch milliseconds; `Date.now` unless a test injects one. */
  now?: () => number;
}

// ---------------------------------------------------------------------------------------------
// The interface
// ---------------------------------------------------------------------------------------------

/** A fetched body with the HTTP `Date` header and the client time at which it was received. */
export interface Fetched<T> {
  body: T;
  /** The `Date` header of the response, or null where the response has none. */
  dateHeader: string | null;
  /** The client clock, in epoch milliseconds, when the response arrived. */
  receivedAt: number;
}

export interface SearchRequest {
  term: string;
  currentDataHall?: DataHallId;
  cursor?: SearchCursor;
}

export interface SocketHandle {
  /** Sends an `OpenDataHallsMessage` with the whole open set; queued until the socket opens. */
  setOpenDataHalls(ids: readonly DataHallId[]): void;
  /** Closes the socket. No handler is called after this. */
  close(): void;
}

export interface SocketHandlers {
  /** Resolves the FIFO-matched pending open (design choice 7). */
  onAck(ack: OpenDataHallsAck): void;
  /** Buffered by the caller until the gating acknowledgement. */
  onUpdate(update: StateSyncUpdate): void;
  /** The socket opened. */
  onOpen(): void;
  /** The socket closed or failed to open; drives the Disconnected_Banner and reconnection. */
  onClose(): void;
}

export interface BackendClient {
  fetchDataHallList(): Promise<Fetched<DataHallListResponse>>;
  fetchLayoutAndState(id: DataHallId): Promise<Fetched<LayoutAndState>>;
  search(request: SearchRequest): Promise<SearchResponse>;
  connect(handlers: SocketHandlers): SocketHandle;
}

/** A hall-data response whose status is not 2xx. */
export class BackendHttpError extends Error {
  readonly status: number;
  readonly path: string;

  constructor(status: number, path: string) {
    super(`The backend answered ${path} with HTTP ${status}.`);
    this.name = "BackendHttpError";
    this.status = status;
    this.path = path;
  }
}

// ---------------------------------------------------------------------------------------------
// Server message parsing
// ---------------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isPart(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.kind) {
    case "data-hall-list":
      return (
        Array.isArray(value.added) &&
        isStringArray(value.removed) &&
        Array.isArray(value.changed) &&
        [...value.added, ...value.changed].every(isRecord)
      );
    case "hall":
      return (
        isNonEmptyString(value.dataHall) &&
        Array.isArray(value.changes) &&
        value.changes.every((change) => isRecord(change) && typeof change.change === "string") &&
        isRecord(value.associations) &&
        Array.isArray(value.associations.added) &&
        Array.isArray(value.associations.removed)
      );
    case "critical-equipment":
      return (
        isNonEmptyString(value.dataHall) &&
        typeof value.equipmentKind === "string" &&
        typeof value.entityName === "string" &&
        typeof value.rack === "string" &&
        "reason" in value
      );
    default:
      return false;
  }
}

/**
 * The server message that one WebSocket text frame holds, or undefined where the frame is no
 * text, no JSON, or neither an `OpenDataHallsAck` nor a `StateSyncUpdate` in shape. The check
 * covers the message envelope and the kind and required fields of each part; the reducer handles
 * what each change holds.
 */
export function parseServerMessage(data: unknown): StateSyncServerMessage | undefined {
  if (typeof data !== "string") {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  if ("type" in value) {
    if (value.type !== OPEN_DATA_HALLS_ACK_TYPE || !isStringArray(value.dataHalls)) {
      return undefined;
    }
    return { type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: value.dataHalls as DataHallId[] };
  }
  if (!isNonEmptyString(value.connectionId) || !Array.isArray(value.parts)) {
    return undefined;
  }
  if (!value.parts.every(isPart)) {
    return undefined;
  }
  return value as unknown as StateSyncUpdate;
}

/** The WebSocket URL of the State_Sync path on the backend at `baseUrl`. */
export function stateSyncUrl(baseUrl: string): string {
  const url = new URL(STATE_SYNC_PATH, baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/** The search route URL with the term, the current Data_Hall, and the encoded cursor. */
export function searchUrl(baseUrl: string, request: SearchRequest): string {
  const url = new URL(HALL_DATA_ROUTES.search, baseUrl);
  url.searchParams.set(SEARCH_QUERY_PARAMETER, request.term);
  if (request.currentDataHall !== undefined) {
    url.searchParams.set(SEARCH_HALL_PARAMETER, request.currentDataHall);
  }
  if (request.cursor !== undefined) {
    url.searchParams.set(SEARCH_CURSOR_PARAMETER, encodeSearchCursor(request.cursor));
  }
  return url.toString();
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

export function createBackendClient(deps: BackendClientDeps): BackendClient {
  const { baseUrl, logger } = deps;
  // Called unbound: the browser's `fetch` throws when called with another object as `this`.
  const fetchFn = deps.fetch;
  const now = deps.now ?? Date.now;
  const SocketCtor = deps.WebSocket;

  async function getJson(path: string): Promise<{ response: ResponseLike; body: unknown }> {
    const response = await fetchFn(path, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new BackendHttpError(response.status, new URL(path).pathname);
    }
    return { response, body: await response.json() };
  }

  async function getFetched<T>(path: string): Promise<Fetched<T>> {
    const { response, body } = await getJson(path);
    return {
      body: body as T,
      dateHeader: response.headers.get("Date"),
      receivedAt: now(),
    };
  }

  function connect(handlers: SocketHandlers): SocketHandle {
    const socket = new SocketCtor(stateSyncUrl(baseUrl));
    let state: "connecting" | "open" | "closed" = "connecting";
    let closedByClient = false;
    const queued: string[] = [];

    socket.addEventListener("open", () => {
      if (closedByClient) {
        return;
      }
      state = "open";
      for (const text of queued.splice(0)) {
        socket.send(text);
      }
      handlers.onOpen();
    });
    socket.addEventListener("close", () => {
      if (state === "closed") {
        return;
      }
      state = "closed";
      if (!closedByClient) {
        handlers.onClose();
      }
    });
    socket.addEventListener("message", (event) => {
      if (closedByClient) {
        return;
      }
      const message = parseServerMessage(event.data);
      if (message === undefined) {
        logger.warn("Dropped a malformed State_Sync message.", {
          length: typeof event.data === "string" ? event.data.length : null,
        });
        return;
      }
      if (isOpenDataHallsAck(message)) {
        handlers.onAck(message);
      } else {
        handlers.onUpdate(message);
      }
    });

    return {
      setOpenDataHalls(ids) {
        const message: OpenDataHallsMessage = {
          type: OPEN_DATA_HALLS_MESSAGE_TYPE,
          dataHalls: [...ids],
        };
        const text = JSON.stringify(message);
        if (state === "open") {
          socket.send(text);
        } else if (state === "connecting" && !closedByClient) {
          queued.push(text);
        } else {
          logger.warn("Dropped an open-data-halls message on a closed State_Sync socket.");
        }
      },
      close() {
        if (closedByClient) {
          return;
        }
        closedByClient = true;
        queued.length = 0;
        state = "closed";
        socket.close(1000);
      },
    };
  }

  return {
    fetchDataHallList: () =>
      getFetched<DataHallListResponse>(new URL(HALL_DATA_ROUTES.dataHallList, baseUrl).toString()),
    fetchLayoutAndState: (id) =>
      getFetched<LayoutAndState>(new URL(layoutAndStatePath(id), baseUrl).toString()),
    search: async (request) => (await getJson(searchUrl(baseUrl, request))).body as SearchResponse,
    connect,
  };
}
