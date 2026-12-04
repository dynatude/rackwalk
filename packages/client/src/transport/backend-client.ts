// The BackendClient (design.md, Components and Interfaces, "BackendClient (transport)"): the HTTP
// requests of the hall data and the State_Sync WebSocket, over an injected `fetch` and WebSocket
// constructor so that tests run it against fakes.
//
// - The Data_Hall list and the Layout and state each return the response's HTTP `Date` header
//   with the client receive time, from which the caller takes the clock offset (design choice 19).
// - The Layout and state is read as a stream where the response has a body stream, reporting the
//   bytes received so far and then the `building` stage, with a yield before the parse so that
//   stage can paint (hall-polish task 21.2; Req 10.11).
// - A response that is not 2xx rejects with a `BackendHttpError` carrying the status, so the
//   caller can treat a 404 for the Layout and state as a removed Data_Hall (Requirement 6,
//   criterion 11).
// - `search` sends the term, the current Data_Hall, and the encoded cursor (Requirement 2,
//   criteria 6, 11).
// - The socket sends each `OpenDataHallsMessage` with the whole open set, tells the
//   acknowledgement from an update with `isOpenDataHallsAck`, and drops and logs a malformed
//   message while keeping the socket open (Error Handling, "Malformed server message").
// - The session messages of access-and-audit (`cloud-identities` and `cloud-sign-in-result`) and
//   the `cloud-sign-in-progress` messages of keyless-connections design choice 2 reach
//   `SocketHandlers.onSessionMessage` (access-and-audit Req 3.9, 3.11).
// - An HTTP 401 from any request and the close code `SESSION_ENDED_CLOSE_CODE` (4401) on the
//   socket report the end of the Session, once, to every `onSessionEnded` listener
//   (access-and-audit design choice 17; Req 1.10, 1.11). The 401 still rejects the request with a
//   `BackendHttpError`. `onClose` passes the close code, so the session controller tells 4401 from
//   a lost socket.
// - `get`, `post`, `put`, and `delete` send `credentials: "same-origin"`, so the Session cookie
//   travels with the User's own Session requests (access-and-audit design.md, "Session routes").
//   `get` serves `GET /api/session` (`access/session-info.ts`).
// - A response that is not 2xx and declares JSON puts its parsed body on the `BackendHttpError`,
//   from which the admin panels read the message (administration task 14.1).
// - The `operation` and `operation-ended` changes of a `hall` part are checked for the fields
//   that the reducer reads (vm-operations Req 5.17). An `OperationUpdateMessage` (Req 5.22) is
//   copied field by field and reaches every `onOperationUpdate` listener of the client, from
//   whichever socket the client opened; it is not passed to `SocketHandlers`.
// - `createAdminRequests` holds the admin requests (administration design, "Admin routes"): an
//   upload sends the file's text unchanged through `postText`, and an export reads the file as
//   text with its download name through `getText`.
// - `fetchConsoleLink` sends the key of an entity or Component to `HALL_DATA_ROUTES.consoleLink`
//   and copies the `ConsoleLinkResponse` field by field (hall-polish Req 19.4, 19.5); a body of
//   another shape rejects, as a failing status does.
import {
  ADMIN_ROUTES,
  type AdminConnectionRequestBody,
  type AdminRecordsResponse,
  type AdminTestResult,
  type AdminUploadResult,
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type CloudIdentitiesMessage,
  type CloudIdentityStatus,
  type CloudSignInProgressMessage,
  type CloudSignInResultMessage,
  type CloudSignInTarget,
  CONSOLE_LINK_KEY_PARAMETER,
  type ComponentKey,
  type ConnectionDraftCreated,
  type ConnectionId,
  type ConnectionSaved,
  type ConnectionSetupView,
  type ConnectionView,
  type ConsoleLinkResponse,
  type DataHallId,
  type DataHallListResponse,
  type EntityKey,
  encodeSearchCursor,
  HALL_DATA_ROUTES,
  isCloudIdentitiesMessage,
  isCloudSignInProgressMessage,
  isCloudSignInResultMessage,
  isOpenDataHallsAck,
  isOperationUpdateMessage,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OpenDataHallsAck,
  type OpenDataHallsMessage,
  type OperationId,
  type OperationName,
  type OperationTargetInfo,
  type OperationUpdateMessage,
  SEARCH_CURSOR_PARAMETER,
  SEARCH_HALL_PARAMETER,
  SEARCH_QUERY_PARAMETER,
  SESSION_ENDED_CLOSE_CODE,
  type SearchCursor,
  type SearchResponse,
  type SessionOperation,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
  type StateSyncUpdate,
} from "@rackwalk/contract";

// ---------------------------------------------------------------------------------------------
// Injected dependencies
// ---------------------------------------------------------------------------------------------

/** The part of a body stream reader that the client calls; the browser's reader satisfies it. */
export interface BodyReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
}

/** The part of a response body stream that the client calls; `ReadableStream` satisfies it. */
export interface BodyStreamLike {
  getReader(): BodyReaderLike;
}

/** The part of a fetch `Response` that the client reads. */
export interface ResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  /**
   * The body as a stream, which the Layout and state request reads chunk by chunk to report the
   * bytes received (hall-polish Req 10.11). Absent or null: the client reads `json()`.
   */
  readonly body?: BodyStreamLike | null;
  json(): Promise<unknown>;
  /** The body as text, as an exported Layout_Definition or Topology_Definition file is read. */
  text(): Promise<string>;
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
  /**
   * Resolves once the page has had a chance to paint, so the `building` stage of a streamed Layout
   * and state shows before the client parses it. Absent: the next animation frame, then a task.
   */
  yieldToPaint?: () => Promise<void>;
}

/** Where a streamed Layout and state stands (hall-polish Req 10.11). */
export interface LoadProgress {
  /** `receiving` while chunks arrive; `building` once the body is complete. */
  stage: "receiving" | "building";
  /** The bytes of the body received so far. */
  bytes: number;
}

/** The next animation frame where the page has one, then a task; the default `yieldToPaint`. */
function defaultYieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    const frame = globalThis.requestAnimationFrame as
      | ((callback: () => void) => unknown)
      | undefined;
    const task = (): void => {
      globalThis.setTimeout(resolve, 0);
    };
    if (typeof frame === "function") frame(task);
    else task();
  });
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
export type SessionServerMessage =
  | CloudIdentitiesMessage
  | CloudSignInResultMessage
  | CloudSignInProgressMessage;

export interface SocketHandlers {
  /** Resolves the FIFO-matched pending open (design choice 7). */
  onAck(ack: OpenDataHallsAck): void;
  /** Buffered by the caller until the gating acknowledgement. */
  onUpdate(update: StateSyncUpdate): void;
  /** A `cloud-identities`, `cloud-sign-in-result`, or `cloud-sign-in-progress` message of the Session. */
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

/** A response body read as text, with the download name that the response gives it. */
export interface TextResponse {
  text: string;
  /** The `filename` of the `Content-Disposition` header, where the response names one. */
  fileName?: string;
}

export interface BackendClient {
  fetchDataHallList(): Promise<Fetched<DataHallListResponse>>;
  /**
   * The Layout and state of a Data_Hall. Where the response has a body stream, the client reads it
   * chunk by chunk and reports to `onProgress` the bytes so far and then the `building` stage
   * (hall-polish Req 10.11).
   */
  fetchLayoutAndState(
    id: DataHallId,
    onProgress?: (progress: LoadProgress) => void,
  ): Promise<Fetched<LayoutAndState>>;
  search(request: SearchRequest): Promise<SearchResponse>;
  /**
   * The Console_Link of the entity or Component `key` (hall-polish Req 19.4, 19.5). Rejects with a
   * `BackendHttpError` for a status that is not 2xx and with an `Error` for a body of another shape.
   */
  fetchConsoleLink(key: EntityKey | ComponentKey): Promise<ConsoleLinkResponse>;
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
  /**
   * Sends a POST to `path` with `text` as the body, unchanged, as a file upload sends the file's
   * text (administration Req 3.1, 5.1). Rejects like `post`.
   */
  postText(path: string, text: string): Promise<SentResponse>;
  /**
   * Sends a GET to `path` and resolves with the body as text and its download name, as an export
   * reads a file (administration Req 3.11, 5.18). Rejects like `get`.
   */
  getText(path: string): Promise<TextResponse>;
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
  /**
   * Calls `listener` with each `OperationUpdateMessage` that a socket of this client receives: a
   * status change of one of the Session's Operations (vm-operations Req 5.22). Messages before the
   * listener was added are not replayed; the store reads `GET /api/operations` for those
   * (Req 5.23). Returns a function that removes the listener.
   */
  onOperationUpdate(listener: (message: OperationUpdateMessage) => void): () => void;
}

/** A response whose status is not 2xx. */
export class BackendHttpError extends Error {
  readonly status: number;
  readonly path: string;
  /**
   * The parsed JSON body of the response where it declares JSON and parses, else undefined. The
   * admin panels read their error messages from it (`admin/admin-api.ts`).
   */
  readonly body: unknown;

  constructor(status: number, path: string, body?: unknown) {
    super(`The backend answered ${path} with HTTP ${status}.`);
    this.name = "BackendHttpError";
    this.status = status;
    this.path = path;
    this.body = body;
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

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Whether the value has the fields of an `ActiveOperation` (vm-operations Req 5.17). */
function isActiveOperation(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.operation) &&
    isNonEmptyString(value.target) &&
    typeof value.submittedBy === "string" &&
    isFiniteNumber(value.startedAt)
  );
}

/**
 * Whether the value is a change of a `hall` part in shape: a record with a `change` kind. The
 * `operation` and `operation-ended` kinds are also checked for the fields that the reducer reads.
 */
function isHallChangeShape(value: unknown): boolean {
  if (!isRecord(value) || typeof value.change !== "string") {
    return false;
  }
  switch (value.change) {
    case "operation":
      return isActiveOperation(value.operation);
    case "operation-ended":
      return isNonEmptyString(value.id);
    default:
      return true;
  }
}

const OPERATION_STATUSES: ReadonlySet<string> = new Set([
  "Submitted",
  "In_Progress",
  "Succeeded",
  "Failed",
  "Timed_Out",
]);

const ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  "Authentication",
  "Authorization",
  "Not_Found",
  "Conflict",
  "Rate_Limited",
  "Timeout",
  "Provider_Error",
]);

function parseTargetInfo(value: unknown): OperationTargetInfo | undefined {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.key) ||
    !isNonEmptyString(value.kind) ||
    typeof value.name !== "string" ||
    !isNonEmptyString(value.connectionId) ||
    !isNonEmptyString(value.dataHall)
  ) {
    return undefined;
  }
  if (value.entityName !== undefined && typeof value.entityName !== "string") {
    return undefined;
  }
  const target: OperationTargetInfo = {
    key: value.key as OperationTargetInfo["key"],
    kind: value.kind as OperationTargetInfo["kind"],
    name: value.name,
    connectionId: value.connectionId as ConnectionId,
    dataHall: value.dataHall as DataHallId,
  };
  if (value.entityName !== undefined) {
    target.entityName = value.entityName;
  }
  return target;
}

/**
 * A `SessionOperation` copied field by field (vm-operations Req 5.11), or undefined where the
 * value is none. A field that the contract does not declare is not passed on.
 */
export function parseSessionOperation(value: unknown): SessionOperation | undefined {
  if (!isRecord(value) || !isNonEmptyString(value.id) || !isNonEmptyString(value.operation)) {
    return undefined;
  }
  const target = parseTargetInfo(value.target);
  const { status, submittedAt, completedAt, errorCategory, message, requestId, completion } = value;
  if (target === undefined || typeof status !== "string" || !OPERATION_STATUSES.has(status)) {
    return undefined;
  }
  if (!isFiniteNumber(submittedAt)) {
    return undefined;
  }
  if (completedAt !== undefined && !isFiniteNumber(completedAt)) {
    return undefined;
  }
  if (
    errorCategory !== undefined &&
    (typeof errorCategory !== "string" || !ERROR_CATEGORIES.has(errorCategory))
  ) {
    return undefined;
  }
  if (message !== undefined && typeof message !== "string") {
    return undefined;
  }
  if (requestId !== undefined && typeof requestId !== "string") {
    return undefined;
  }
  if (completion !== undefined && completion !== "accepted" && completion !== "completed") {
    return undefined;
  }
  const { latestState } = value;
  if (
    latestState !== undefined &&
    typeof latestState !== "string" &&
    !isFiniteNumber(latestState) &&
    typeof latestState !== "boolean"
  ) {
    return undefined;
  }
  const operation: SessionOperation = {
    id: value.id as OperationId,
    operation: value.operation as OperationName,
    target,
    status: status as SessionOperation["status"],
    submittedAt,
  };
  if (completedAt !== undefined) operation.completedAt = completedAt;
  if (errorCategory !== undefined) {
    operation.errorCategory = errorCategory as NonNullable<SessionOperation["errorCategory"]>;
  }
  if (message !== undefined) operation.message = message;
  if (requestId !== undefined) operation.requestId = requestId;
  if (completion !== undefined) operation.completion = completion;
  if (latestState !== undefined) operation.latestState = latestState;
  return operation;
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
        value.changes.every(isHallChangeShape) &&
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

/**
 * The target of a Cloud_Sign_In message: exactly one of a non-empty `connectionId` and a non-empty
 * `draftId` (keyless-connections design choice 5), or undefined.
 */
function parseSignInTarget(value: Record<string, unknown>): CloudSignInTarget | undefined {
  const { connectionId, draftId } = value;
  if (isNonEmptyString(connectionId) && draftId === undefined) {
    return { connectionId: connectionId as ConnectionId };
  }
  if (isNonEmptyString(draftId) && connectionId === undefined) {
    return { draftId };
  }
  return undefined;
}

/** A `cloud-sign-in-progress` message, copied field by field, or undefined (design choice 2). */
function parseSignInProgress(
  value: Record<string, unknown>,
): CloudSignInProgressMessage | undefined {
  const target = parseSignInTarget(value);
  if (target === undefined) {
    return undefined;
  }
  const type = CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE;
  if (value.stage === "approve") {
    const { userCode, expiresAt } = value;
    if (
      !isNonEmptyString(userCode) ||
      typeof expiresAt !== "number" ||
      !Number.isFinite(expiresAt)
    ) {
      return undefined;
    }
    return { ...target, type, stage: "approve", userCode, expiresAt };
  }
  if (value.stage === "choose") {
    const { pendingId, choices } = value;
    if (!isNonEmptyString(pendingId) || !Array.isArray(choices) || choices.length === 0) {
      return undefined;
    }
    const copied: { id: string; label: string }[] = [];
    for (const choice of choices) {
      if (typeof choice !== "object" || choice === null) {
        return undefined;
      }
      const { id, label } = choice as Record<string, unknown>;
      if (!isNonEmptyString(id) || typeof label !== "string") {
        return undefined;
      }
      copied.push({ id, label });
    }
    return { ...target, type, stage: "choose", pendingId, choices: copied };
  }
  return undefined;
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
      const target = parseSignInTarget(value);
      const { outcome, reason, adminConsentUrl, selectionLabel } = value;
      if (target === undefined || (outcome !== "connected" && outcome !== "failed")) {
        return undefined;
      }
      for (const optional of [reason, adminConsentUrl, selectionLabel]) {
        if (optional !== undefined && typeof optional !== "string") {
          return undefined;
        }
      }
      const message: CloudSignInResultMessage = {
        ...target,
        type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
        outcome,
      };
      if (typeof reason === "string") {
        message.reason = reason;
      }
      if (typeof adminConsentUrl === "string") {
        message.adminConsentUrl = adminConsentUrl;
      }
      if (typeof selectionLabel === "string") {
        message.selectionLabel = selectionLabel;
      }
      return message;
    }
    case CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE:
      return parseSignInProgress(value);
    case OPERATION_UPDATE_MESSAGE_TYPE: {
      const operation = parseSessionOperation(value.operation);
      return operation === undefined
        ? undefined
        : { type: OPERATION_UPDATE_MESSAGE_TYPE, operation };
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

/** The Console_Link route URL with the key of the entity or Component (hall-polish Req 19.5). */
export function consoleLinkUrl(baseUrl: string, key: EntityKey | ComponentKey): string {
  const url = new URL(HALL_DATA_ROUTES.consoleLink, baseUrl);
  url.searchParams.set(CONSOLE_LINK_KEY_PARAMETER, key);
  return url.toString();
}

/**
 * A `ConsoleLinkResponse` copied field by field, or undefined where the value is none. A field
 * that the contract does not declare is not passed on.
 */
export function parseConsoleLinkResponse(value: unknown): ConsoleLinkResponse | undefined {
  if (!isRecord(value)) return undefined;
  const link = value.consoleLink;
  if (link === null) return { consoleLink: null };
  if (
    !isRecord(link) ||
    typeof link.address !== "string" ||
    (link.adapterType !== "aws" && link.adapterType !== "azure") ||
    typeof link.region !== "string"
  ) {
    return undefined;
  }
  return {
    consoleLink: { address: link.address, adapterType: link.adapterType, region: link.region },
  };
}

/** The body of a request: a value sent as JSON, or text sent unchanged. */
type RequestBody = { json: unknown } | { text: string };

/** Whether the response declares a JSON body. */
function declaresJson(response: ResponseLike): boolean {
  return (response.headers.get("Content-Type") ?? "").toLowerCase().includes("application/json");
}

/**
 * The `filename` of a `Content-Disposition` header, or undefined where it names none. The admin
 * exports give a quoted name of `[A-Za-z0-9._-]` characters only (administration Req 3.11, 5.18).
 */
export function dispositionFileName(header: string | null): string | undefined {
  if (header === null) {
    return undefined;
  }
  const match = /filename="([^"]+)"/i.exec(header) ?? /filename=([^;\s]+)/i.exec(header);
  return match?.[1];
}

// ---------------------------------------------------------------------------------------------
// The admin requests (administration design, "Admin routes"; Req 1.1, 1.5, 3.1, 3.11, 5.1, 5.18)
// ---------------------------------------------------------------------------------------------

/** A Layout_Definition or a Topology_Definition file. */
export type DefinitionKind = "layout" | "topology";

/**
 * The path of an admin route with its `:name` parameters filled in, each encoded as one path
 * segment. Pure.
 */
export function adminRoutePath(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/:([A-Za-z]+)/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : encodeURIComponent(value);
  });
}

/**
 * The admin requests, typed with the contract's `admin.ts` shapes. Each rejects with a
 * `BackendHttpError` for a status that is not 2xx, whose `body` is the `AdminErrorBody`;
 * `admin/admin-api.ts` turns it into a message.
 */
export interface AdminRequests {
  /** GET: every Cloud_Connection, with no credential value (Req 1.10). */
  listConnections(): Promise<ConnectionView[]>;
  /** POST: creates a saved Cloud_Connection and reports its authentication (Req 1.1, 1.4). */
  createConnection(request: AdminConnectionRequestBody): Promise<ConnectionSaved>;
  /** PUT: changes a saved Cloud_Connection with the changed fields only (Req 1.3). */
  changeConnection(id: ConnectionId, request: AdminConnectionRequestBody): Promise<ConnectionSaved>;
  /** DELETE: deletes a saved Cloud_Connection (Req 1.6). */
  deleteConnection(id: ConnectionId): Promise<void>;
  /**
   * POST: tests settings without saving them (Req 1.5); with `id`, the settings override those of
   * that Cloud_Connection.
   */
  testConnection(request: AdminConnectionRequestBody, id?: ConnectionId): Promise<AdminTestResult>;
  /** POST: uploads a file as its text; the result is valid with a token or lists the errors. */
  uploadDefinition(kind: DefinitionKind, fileText: string): Promise<AdminUploadResult>;
  /** POST: applies the valid upload of the token (Req 3.13, 5.12). */
  applyDefinition(kind: DefinitionKind, token: string): Promise<void>;
  /** GET: the file of one Data_Hall as text, with its download name (Req 3.11, 5.18). */
  exportDefinition(
    kind: DefinitionKind,
    connectionId: ConnectionId,
    regionName: string,
  ): Promise<TextResponse>;
  /** GET: the records shown to Administrators (design choice 15). */
  records(): Promise<AdminRecordsResponse>;
  /** GET: the Connection_Kinds that the deployment offers (keyless-connections design choice 16). */
  connectionSetup(): Promise<ConnectionSetupView>;
  /** POST: opens a ConnectionDraft for a sign-in (keyless-connections design choice 5). */
  createDraft(request: Readonly<Record<string, unknown>>): Promise<ConnectionDraftCreated>;
}

/** The admin requests over the `get`, `post`, `postText`, `getText`, `put`, and `delete` helpers. */
export function createAdminRequests(
  client: Pick<BackendClient, "get" | "post" | "postText" | "getText" | "put" | "delete">,
): AdminRequests {
  const connectionPath = (id: ConnectionId) =>
    adminRoutePath(ADMIN_ROUTES.connection, { connectionId: id });
  const routes = {
    layout: {
      upload: ADMIN_ROUTES.layoutUpload,
      apply: ADMIN_ROUTES.layoutApply,
      export: ADMIN_ROUTES.layoutExport,
    },
    topology: {
      upload: ADMIN_ROUTES.topologyUpload,
      apply: ADMIN_ROUTES.topologyApply,
      export: ADMIN_ROUTES.topologyExport,
    },
  } as const;

  return {
    listConnections: async () => (await client.get(ADMIN_ROUTES.connections)) as ConnectionView[],
    createConnection: async (request) =>
      (await client.post(ADMIN_ROUTES.connections, request)).body as ConnectionSaved,
    changeConnection: async (id, request) =>
      (await client.put(connectionPath(id), request)).body as ConnectionSaved,
    deleteConnection: async (id) => {
      await client.delete(connectionPath(id));
    },
    testConnection: async (request, id) => {
      const path =
        id === undefined
          ? ADMIN_ROUTES.testNew
          : adminRoutePath(ADMIN_ROUTES.testExisting, { connectionId: id });
      return (await client.post(path, request)).body as AdminTestResult;
    },
    uploadDefinition: async (kind, fileText) =>
      (await client.postText(routes[kind].upload, fileText)).body as AdminUploadResult,
    applyDefinition: async (kind, token) => {
      await client.post(adminRoutePath(routes[kind].apply, { token }));
    },
    exportDefinition: (kind, connectionId, regionName) =>
      client.getText(adminRoutePath(routes[kind].export, { connectionId, regionName })),
    records: async () => (await client.get(ADMIN_ROUTES.records)) as AdminRecordsResponse,
    connectionSetup: async () =>
      (await client.get(ADMIN_ROUTES.connectionSetup)) as ConnectionSetupView,
    createDraft: async (request) =>
      (await client.post(ADMIN_ROUTES.connectionDrafts, request)).body as ConnectionDraftCreated,
  };
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

export function createBackendClient(deps: BackendClientDeps): BackendClient {
  const { baseUrl, logger } = deps;
  // Called unbound: the browser's `fetch` throws when called with another object as `this`.
  const fetchFn = deps.fetch;
  const now = deps.now ?? Date.now;
  const yieldToPaint = deps.yieldToPaint ?? defaultYieldToPaint;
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

  // --- Operation updates (vm-operations Req 5.22) ---------------------------------------------

  const operationUpdateListeners = new Set<(message: OperationUpdateMessage) => void>();

  function onOperationUpdate(listener: (message: OperationUpdateMessage) => void): () => void {
    operationUpdateListeners.add(listener);
    return () => {
      operationUpdateListeners.delete(listener);
    };
  }

  /**
   * Throws a `BackendHttpError` for a status that is not 2xx, with the JSON body where the
   * response declares one; a 401 also ends the Session.
   */
  async function checkStatus(response: ResponseLike, url: string): Promise<void> {
    if (response.ok) {
      return;
    }
    if (response.status === 401) {
      endSession();
    }
    let body: unknown;
    if (declaresJson(response)) {
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
    }
    throw new BackendHttpError(response.status, new URL(url).pathname, body);
  }

  // --- HTTP -----------------------------------------------------------------------------------

  async function getJson(path: string): Promise<{ response: ResponseLike; body: unknown }> {
    const response = await fetchFn(path, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
    await checkStatus(response, path);
    return { response, body: await response.json() };
  }

  async function getText(path: string): Promise<TextResponse> {
    const url = new URL(path, baseUrl).toString();
    const response = await fetchFn(url, {
      method: "GET",
      headers: { Accept: "application/json, text/plain" },
      credentials: "same-origin",
    });
    await checkStatus(response, url);
    const text = await response.text();
    const fileName = dispositionFileName(response.headers.get("Content-Disposition"));
    return fileName === undefined ? { text } : { text, fileName };
  }

  async function send(
    method: "POST" | "PUT" | "DELETE",
    path: string,
    body: RequestBody | undefined,
    options: SendOptions | undefined,
  ): Promise<SentResponse> {
    const url = new URL(path, baseUrl).toString();
    const headers: Record<string, string> = { Accept: "application/json" };
    const init: FetchInit = { method, headers, credentials: "same-origin" };
    if (body !== undefined) {
      // An uploaded file is a JSON document, well-formed or not; the backend reads it as text.
      headers["Content-Type"] = "application/json";
      init.body = "text" in body ? body.text : JSON.stringify(body.json);
    }
    if (options?.keepalive === true) {
      init.keepalive = true;
    }
    const response = await fetchFn(url, init);
    await checkStatus(response, url);
    const json = response.status !== 204 && declaresJson(response);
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

  /**
   * A GET whose body is read as a stream where the response has one, reporting the bytes so far
   * and then the `building` stage to `onProgress`; without a stream, as `getFetched`.
   */
  async function getStreamed<T>(
    path: string,
    onProgress: ((progress: LoadProgress) => void) | undefined,
  ): Promise<Fetched<T>> {
    const response = await fetchFn(path, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
    await checkStatus(response, path);
    const reader = response.body?.getReader();
    let body: unknown;
    if (reader === undefined) {
      body = await response.json();
    } else {
      const decoder = new TextDecoder();
      let text = "";
      let bytes = 0;
      onProgress?.({ stage: "receiving", bytes });
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value !== undefined) {
          bytes += chunk.value.byteLength;
          text += decoder.decode(chunk.value, { stream: true });
          onProgress?.({ stage: "receiving", bytes });
        }
      }
      text += decoder.decode();
      onProgress?.({ stage: "building", bytes });
      await yieldToPaint();
      body = JSON.parse(text);
    }
    return { body: body as T, dateHeader: response.headers.get("Date"), receivedAt: now() };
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
      } else if (
        isCloudIdentitiesMessage(message) ||
        isCloudSignInResultMessage(message) ||
        isCloudSignInProgressMessage(message)
      ) {
        handlers.onSessionMessage?.(message);
      } else if (isOperationUpdateMessage(message)) {
        for (const listener of [...operationUpdateListeners]) {
          listener(message);
        }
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
    fetchLayoutAndState: (id, onProgress) =>
      getStreamed<LayoutAndState>(new URL(layoutAndStatePath(id), baseUrl).toString(), onProgress),
    search: async (request) => (await getJson(searchUrl(baseUrl, request))).body as SearchResponse,
    fetchConsoleLink: async (key) => {
      const parsed = parseConsoleLinkResponse((await getJson(consoleLinkUrl(baseUrl, key))).body);
      if (parsed === undefined) {
        throw new Error(
          "The backend answered the Console_Link route with a body of another shape.",
        );
      }
      return parsed;
    },
    connect,
    get: async (path) => (await getJson(new URL(path, baseUrl).toString())).body,
    post: (path, body, options) =>
      send("POST", path, body === undefined ? undefined : { json: body }, options),
    postText: (path, text) => send("POST", path, { text }, undefined),
    getText,
    put: (path, body, options) =>
      send("PUT", path, body === undefined ? undefined : { json: body }, options),
    delete: (path, options) => send("DELETE", path, undefined, options),
    onSessionEnded,
    onOperationUpdate,
  };
}
