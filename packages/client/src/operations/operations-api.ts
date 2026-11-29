// The Operation routes of the Rackwalk_Client and the optimistic Pending overlay (vm-operations
// design.md, "Client", `operations/operations-api.ts`; Req 4.3, 5.1, 5.23).
//
// The three routes:
// - `requestOperation`: POST `OPERATION_ROUTES.operations` with an `OperationRequestBody`. The
//   Confirmation_Dialog calls it after the User confirms (Req 4.3). A 202 is `accepted` with the
//   `SessionOperation`, a 409 is `rejected` with the `OperationRejection`, a 401 is
//   `session-ended`, and every other status (400, 404, 500) is `failed` with the message of the
//   error body, or a fixed message where the body has none.
// - `listSessionOperations`: GET `OPERATION_ROUTES.operations`, the Session's Operations, which the
//   operations store reads on load and on reconnect (Req 5.23).
// - `requestPermissions`: POST `OPERATION_ROUTES.permissions` with a `PermissionsRequestBody`.
//
// The optimistic overlay (Req 5.1): the State_Sync shows Pending once the hall data carries the
// active Operation, which can take longer than the 500 milliseconds that Req 5.1 allows. So an
// `accepted` result also carries the `PendingOverlayEntry` of the Operation: the declared state
// field of the target set to the declaration's pending value, at once. The entry is absent where
// the declaration has no pending value (the Host Operations, design choice 2). The overlay is pure
// data: `addPendingOverlay` adds an entry, and `reconcilePendingOverlay` drops each entry whose
// Operation the hall data now carries or that has ended, given those Operation ids as inputs.
// `pendingFieldsOf` gives the overlaid fields of one target for display.
//
// `fetch` is injected, so the logic runs against fakes in tests. Requests use the same-origin
// credentials; the browser adds the `Origin` header that the backend's gate checks.
import {
  type ComponentKey,
  type EntityKey,
  type FieldScalar,
  OPERATION_ROUTES,
  type OperationId,
  type OperationPublic,
  type OperationRejection,
  type OperationRequestBody,
  type OperationStatus,
  type PermissionsRequestBody,
  type PermissionsResponse,
  type SessionOperation,
  type SessionOperationsResponse,
} from "@rackwalk/contract";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The fixed texts of the Operation routes where the backend sends no message. */
export const OPERATIONS_API_TEXTS = Object.freeze({
  unreachable: "The request could not be sent, because Rackwalk is not reachable.",
  failed: "The request could not be handled.",
  invalidResponse: "Rackwalk sent a response that the client could not read.",
} as const);

const TERMINAL_STATUSES: ReadonlySet<OperationStatus> = new Set([
  "Succeeded",
  "Failed",
  "Timed_Out",
]);

// ---------------------------------------------------------------------------------------------
// Injected fetch
// ---------------------------------------------------------------------------------------------

/** The part of a fetch `Response` that the routes read. */
export interface OperationsResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/** The part of `fetch` that the routes call; the browser's `fetch` satisfies it. */
export type OperationsFetch = (
  input: string,
  init: {
    method: "GET" | "POST";
    credentials: "same-origin";
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<OperationsResponseLike>;

export interface OperationsApiDeps {
  /** The origin of the Rackwalk_Backend, such as `location.origin`. */
  readonly baseUrl: string;
  readonly fetch: OperationsFetch;
}

/** The results that every route shares. `session-ended` is an HTTP 401. */
export type OperationsApiFailure =
  | { readonly kind: "session-ended" }
  | { readonly kind: "failed"; readonly status: number | null; readonly reason: string };

export type RequestOperationResult =
  | {
      readonly kind: "accepted";
      readonly operation: SessionOperation;
      /** The optimistic overlay of the target; absent where the declaration has no pending value. */
      readonly pending?: PendingOverlayEntry;
    }
  | { readonly kind: "rejected"; readonly rejection: OperationRejection }
  | OperationsApiFailure;

export type ListSessionOperationsResult =
  | { readonly kind: "ok"; readonly operations: readonly SessionOperation[] }
  | OperationsApiFailure;

export type RequestPermissionsResult =
  | { readonly kind: "ok"; readonly permissions: PermissionsResponse["permissions"] }
  | OperationsApiFailure;

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

/**
 * Requests one Operation (Req 4.3). `decl` is the public declaration of `body.operation`, from
 * which the optimistic overlay of an accepted Operation is made (Req 5.1).
 */
export async function requestOperation(
  body: OperationRequestBody,
  decl: OperationPublic | undefined,
  deps: OperationsApiDeps,
): Promise<RequestOperationResult> {
  const response = await send(deps, OPERATION_ROUTES.operations, "POST", body);
  if ("kind" in response) return response;
  const { status, json } = response;
  if (status === 202 && isRecord(json) && typeof json.id === "string") {
    const operation = json as unknown as SessionOperation;
    const pending = pendingOverlayEntry(operation, decl);
    return pending === undefined
      ? { kind: "accepted", operation }
      : { kind: "accepted", operation, pending };
  }
  if (status === 409 && isRecord(json) && Array.isArray(json.failures)) {
    return { kind: "rejected", rejection: json as unknown as OperationRejection };
  }
  return failure(status, json);
}

/** Reads every Operation of the Session, on load and on reconnect (Req 5.23). */
export async function listSessionOperations(
  deps: OperationsApiDeps,
): Promise<ListSessionOperationsResult> {
  const response = await send(deps, OPERATION_ROUTES.operations, "GET", undefined);
  if ("kind" in response) return response;
  const { status, json } = response;
  if (status === 200 && isRecord(json) && Array.isArray(json.operations)) {
    return { kind: "ok", operations: (json as unknown as SessionOperationsResponse).operations };
  }
  return failure(status, json);
}

/** Asks for the Operation_Permissions of the Session's Cloud_Identities on 1 to 200 targets. */
export async function requestPermissions(
  body: PermissionsRequestBody,
  deps: OperationsApiDeps,
): Promise<RequestPermissionsResult> {
  const response = await send(deps, OPERATION_ROUTES.permissions, "POST", body);
  if ("kind" in response) return response;
  const { status, json } = response;
  if (status === 200 && isRecord(json) && Array.isArray(json.permissions)) {
    return { kind: "ok", permissions: (json as unknown as PermissionsResponse).permissions };
  }
  return failure(status, json);
}

async function send(
  deps: OperationsApiDeps,
  path: string,
  method: "GET" | "POST",
  body: unknown,
): Promise<OperationsApiFailure | { status: number; json: unknown }> {
  const url = new URL(path, deps.baseUrl).toString();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // Called unbound: the browser's `fetch` throws when called with another object as `this`.
  const fetchFn = deps.fetch;
  let response: OperationsResponseLike;
  try {
    response = await fetchFn(url, {
      method,
      credentials: "same-origin",
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    return { kind: "failed", status: null, reason: OPERATIONS_API_TEXTS.unreachable };
  }
  if (response.status === 401) return { kind: "session-ended" };
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  return { status: response.status, json };
}

function failure(status: number, json: unknown): OperationsApiFailure {
  if (status >= 200 && status < 300) {
    return { kind: "failed", status, reason: OPERATIONS_API_TEXTS.invalidResponse };
  }
  const message = isRecord(json) && typeof json.message === "string" ? json.message : "";
  return { kind: "failed", status, reason: message === "" ? OPERATIONS_API_TEXTS.failed : message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// The optimistic Pending overlay (pure)
// ---------------------------------------------------------------------------------------------

/** The optimistic state of one target while its accepted Operation is not yet in the hall data. */
export interface PendingOverlayEntry {
  readonly operationId: OperationId;
  readonly target: EntityKey | ComponentKey;
  /** The declared state field of the target, such as `powerState`. */
  readonly stateField: string;
  /** The declared pending value, such as `Pending`. */
  readonly value: FieldScalar;
}

/** The optimistic overlays, by Operation id, in the order they were added. */
export type PendingOverlay = ReadonlyMap<OperationId, PendingOverlayEntry>;

export const EMPTY_PENDING_OVERLAY: PendingOverlay = new Map();

/**
 * The overlay entry of an accepted Operation: absent where the declaration is unknown, has no
 * pending value, or names another Operation, or where the Operation has already ended. Pure.
 */
export function pendingOverlayEntry(
  operation: SessionOperation,
  decl: OperationPublic | undefined,
): PendingOverlayEntry | undefined {
  if (decl === undefined || decl.name !== operation.operation) return undefined;
  if (decl.pendingValue === undefined || TERMINAL_STATUSES.has(operation.status)) return undefined;
  return {
    operationId: operation.id,
    target: operation.target.key,
    stateField: decl.validity.stateField,
    value: decl.pendingValue,
  };
}

/** Adds an entry; returns the same overlay where `entry` is absent. Pure. */
export function addPendingOverlay(
  overlay: PendingOverlay,
  entry: PendingOverlayEntry | undefined,
): PendingOverlay {
  if (entry === undefined) return overlay;
  const next = new Map(overlay);
  next.set(entry.operationId, entry);
  return next;
}

/**
 * Drops each entry whose Operation the hall data carries (`carried`, the ids of the active
 * Operations in the hall data) or that has ended (`ended`, the ids of Operations with a terminal
 * status). Returns the same overlay where nothing is dropped. Pure.
 */
export function reconcilePendingOverlay(
  overlay: PendingOverlay,
  input: { readonly carried: Iterable<OperationId>; readonly ended: Iterable<OperationId> },
): PendingOverlay {
  if (overlay.size === 0) return overlay;
  let next: Map<OperationId, PendingOverlayEntry> | undefined;
  for (const ids of [input.carried, input.ended]) {
    for (const id of ids) {
      if (!(next ?? overlay).has(id)) continue;
      next ??= new Map(overlay);
      next.delete(id);
    }
  }
  return next ?? overlay;
}

/**
 * The overlaid fields of one target, the later entry winning on the same field; absent where no
 * entry names the target. Pure.
 */
export function pendingFieldsOf(
  overlay: PendingOverlay,
  target: EntityKey | ComponentKey,
): Readonly<Record<string, FieldScalar>> | undefined {
  let fields: Record<string, FieldScalar> | undefined;
  for (const entry of overlay.values()) {
    if (entry.target !== target) continue;
    fields ??= {};
    fields[entry.stateField] = entry.value;
  }
  return fields;
}
