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
// - The session messages of access-and-audit (`cloud-identities` and `cloud-sign-in-result`) reach
//   `SocketHandlers.onSessionMessage` (access-and-audit Req 3.9, 3.11).
// - An HTTP 401 from any request and the close code `SESSION_ENDED_CLOSE_CODE` (4401) on the
//   socket report the end of the Session, once, to every `onSessionEnded` listener
//   (access-and-audit design choice 17; Req 1.10, 1.11). The 401 still rejects the request with a
//   `BackendHttpError`. `onClose` passes the close code, so the session controller tells 4401 from
//   a lost socket.
// - `get`, `post`, `put`, and `delete` send `credentials: "same-origin"`, so the Session cookie
//   travels with the User's own Session requests (access-and-audit design.md, "Session routes").
//   `get` serves `GET /api/session` (`access/session-info.ts`).
import {
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type CloudIdentitiesMessage,
  type CloudIdentityStatus,
  type CloudSignInResultMessage,
  type ConnectionId,
  type DataHallId,
  type DataHallListResponse,
  encodeSearchCursor,
  HALL_DATA_ROUTES,
  isCloudIdentitiesMessage,
  isCloudSignInResultMessage,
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
  SESSION_ENDED_CLOSE_CODE,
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

/** The request options that the client sets; a subset of the browser's `RequestInit`. */
export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  credentials?: "same-origin" | "include" | "omit";
  keepalive?: boolean;
}

/** The part of `fetch` that the client calls; the browser's `fetch` satisfies it. */
export type FetchLike = (input: string, init?: FetchInit) => Promise<ResponseLike>;

/** The part of a WebSocket that the client uses; the browser's `WebSocket` satisfies it. */
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "error", listener: () => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number }) => void): void;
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

/** A session message of access-and-audit that the State_Sync socket carries (Req 3.9, 3.11). */
export type SessionServerMessage = CloudIdentitiesMessage | CloudSignInResultMessage;

export interface SocketHandlers {
  /** Resolves the FIFO-matched pending open (design choice 7). */
  onAck(ack: OpenDataHallsAck): void;
  /** Buffered by the caller until the gating acknowledgement. */
  onUpdate(update: StateSyncUpdate): void;
  /** A `cloud-identities` or `cloud-sign-in-result` message of the Session. */
  onSessionMessage?(message: SessionServerMessage): void;
  /** The socket opened. */
  onOpen(): void;
  /**
   * The socket closed or failed to open, with the close code. `SESSION_ENDED_CLOSE_CODE` means the
   * Session has ended; any other code drives the Disconnected_Banner and reconnection.
   */
  onClose(code: number): void;
}

/** The options of a `post`, `put`, or `delete` request. */
export interface SendOptions {
  /** Lets the request outlive the page, as when a pending change is sent while the page hides. */
  keepalive?: boolean;
}

/** The answer to a `post`, `put`, or `delete` whose status is 2xx. */
export interface SentResponse {
  status: number;
  /** The parsed JSON body where the response declares JSON, else undefined (as for a 204). */
  body: unknown;
}

export interface BackendClient {
  fetchDataHallList(): Promise<Fetched<DataHallListResponse>>;
  fetchLayoutAndState(id: DataHallId): Promise<Fetched<LayoutAndState>>;
  search(request: SearchRequest): Promise<SearchResponse>;
  connect(handlers: SocketHandlers): SocketHandle;
  /**
   * Sends a GET to `path` on the backend and resolves with the parsed JSON body. Rejects with a
   * `BackendHttpError` for a status that is not 2xx; a 401 also ends the Session.
   */
  get(path: string): Promise<unknown>;
  /**
   * Sends a POST to `path` on the backend, with `body` as JSON where given. Rejects with a
   * `BackendHttpError` for a status that is not 2xx.
   */
  post(path: string, body?: unknown, options?: SendOptions): Promise<SentResponse>;
  /** Sends a PUT to `path` with `body` as JSON; rejects like `post`. */
  put(path: string, body: unknown, options?: SendOptions): Promise<SentResponse>;
  /** Sends a DELETE to `path`; rejects like `post`. */
  delete(path: string, options?: SendOptions): Promise<SentResponse>;
  /**
   * Calls `listener` once when the Session ends: at the first HTTP 401 of any request or the first
   * socket close with `SESSION_ENDED_CLOSE_CODE`, or at once where the Session has already ended.
   * Returns a function that removes the listener.
   */
  onSessionEnded(listener: () => void): () => void;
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

/** A `CloudIdentityStatus` copied field by field, or undefined where the value is none. */
export function parseIdentityStatus(value: unknown): CloudIdentityStatus | undefined {
  if (!isRecord(value) || !isNonEmptyString(value.connectionId)) {
    return undefined;
  }
  if (typeof value.connectionName !== "string") {
    return undefined;
  }
  const { signIn, state, identityName } = value;
  let descriptor: CloudIdentityStatus["signIn"];
  if (signIn === null) {
    descriptor = null;
  } else if (
    isRecord(signIn) &&
    (signIn.method === "simulated" || signIn.method === "provider") &&
    typeof signIn.displayName === "string"
  ) {
    descriptor = { method: signIn.method, displayName: signIn.displayName };
  } else {
    return undefined;
  }
  if (state !== "none" && state !== "connected" && state !== "expired") {
    return undefined;
  }
  if (identityName !== undefined && typeof identityName !== "string") {
    return undefined;
  }
  const status: CloudIdentityStatus = {
    connectionId: value.connectionId as ConnectionId,
    connectionName: value.connectionName,
    signIn: descriptor,
    state,
  };
  if (identityName !== undefined) {
    status.identityName = identityName;
  }
  return status;
}

/** The message of a frame that has a `type`, or undefined where it is none of the typed ones. */
function parseTypedMessage(value: Record<string, unknown>): StateSyncServerMessage | undefined {
  switch (value.type) {
    case OPEN_DATA_HALLS_ACK_TYPE:
      return isStringArray(value.dataHalls)
        ? { type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls: value.dataHalls as DataHallId[] }
        : undefined;
    case CLOUD_IDENTITIES_MESSAGE_TYPE: {
      if (!Array.isArray(value.identities)) {
        return undefined;
      }
      const identities: CloudIdentityStatus[] = [];
      for (const item of value.identities) {
        const status = parseIdentityStatus(item);
        if (status === undefined) {
          return undefined;
        }
        identities.push(status);
      }
      return { type: CLOUD_IDENTITIES_MESSAGE_TYPE, identities };
    }
    case CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE: {
      const { connectionId, outcome, reason } = value;
      if (!isNonEmptyString(connectionId) || (outcome !== "connected" && outcome !== "failed")) {
        return undefined;
      }
      if (reason !== undefined && typeof reason !== "string") {
        return undefined;
      }
      const message: CloudSignInResultMessage = {
        type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
        connectionId: connectionId as ConnectionId,
        outcome,
      };
      if (reason !== undefined) {
        message.reason = reason;
      }
      return message;
    }
    default:
      return undefined;
  }
}

/**
 * The server message that one WebSocket text frame holds, or undefined where the frame is no
 * text, no JSON, or no `StateSyncServerMessage` in shape. The check covers the message envelope
 * and the kind and required fields of each part; the reducer handles what each change holds. The
 * acknowledgement and the session messages are copied field by field, so a field that the
 * contract does not declare is not passed on.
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
    return parseTypedMessage(value);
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

  // --- The end of the Session -----------------------------------------------------------------

  let sessionEnded = false;
  const sessionEndedListeners = new Set<() => void>();

  /** Reports the end of the Session to every listener, once (design choice 17). */
  function endSession(): void {
    if (sessionEnded) {
      return;
    }
    sessionEnded = true;
    const listeners = [...sessionEndedListeners];
    sessionEndedListeners.clear();
    for (const listener of listeners) {
      listener();
    }
  }

  function onSessionEnded(listener: () => void): () => void {
    if (sessionEnded) {
      listener();
      return () => {};
    }
    sessionEndedListeners.add(listener);
    return () => {
      sessionEndedListeners.delete(listener);
    };
  }

  /** Throws a `BackendHttpError` for a status that is not 2xx; a 401 also ends the Session. */
  function checkStatus(response: ResponseLike, url: string): void {
    if (response.ok) {
      return;
    }
    const error = new BackendHttpError(response.status, new URL(url).pathname);
    if (response.status === 401) {
      endSession();
    }
    throw error;
  }

  // --- HTTP -----------------------------------------------------------------------------------

  async function getJson(path: string): Promise<{ response: ResponseLike; body: unknown }> {
    const response = await fetchFn(path, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
    checkStatus(response, path);
    return { response, body: await response.json() };
  }

  async function send(
    method: "POST" | "PUT" | "DELETE",
    path: string,
    body: unknown,
    options: SendOptions | undefined,
  ): Promise<SentResponse> {
    const url = new URL(path, baseUrl).toString();
    const headers: Record<string, string> = { Accept: "application/json" };
    const init: FetchInit = { method, headers, credentials: "same-origin" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    if (options?.keepalive === true) {
      init.keepalive = true;
    }
    const response = await fetchFn(url, init);
    checkStatus(response, url);
    const contentType = response.headers.get("Content-Type") ?? "";
    const json = response.status !== 204 && contentType.toLowerCase().includes("application/json");
    return { status: response.status, body: json ? await response.json() : undefined };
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
    socket.addEventListener("close", (event) => {
      if (state === "closed") {
        return;
      }
      state = "closed";
      if (closedByClient) {
        return;
      }
      // A close event without a code (a fake, or a socket that failed to open) is a lost socket.
      const code = typeof event?.code === "number" ? event.code : 1006;
      if (code === SESSION_ENDED_CLOSE_CODE) {
        endSession();
      }
      handlers.onClose(code);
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
      } else if (isCloudIdentitiesMessage(message) || isCloudSignInResultMessage(message)) {
        handlers.onSessionMessage?.(message);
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
    get: async (path) => (await getJson(new URL(path, baseUrl).toString())).body,
    post: (path, body, options) => send("POST", path, body, options),
    put: (path, body, options) => send("PUT", path, body, options),
    delete: (path, options) => send("DELETE", path, undefined, options),
    onSessionEnded,
  };
}
