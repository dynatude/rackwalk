// The Cloud_Sign_In popup and the Cloud_Identity disconnect of the Rackwalk_Client
// (access-and-audit design.md, design choice 10, "Cloud_Sign_In flow", and "Client: SessionInfo,
// activity, ended Sessions, Cloud_Sign_In, settings"; Req 3.1, 3.11).
//
// `startCloudSignIn` opens the start route `/auth/cloud/<connectionId>/start` in a popup window, so
// the walk through the hall is not interrupted. The popup walks through the provider's sign-in and
// ends on the backend's result page, which closes itself. The result does not come back through
// the popup: it reaches the hall tab over the State_Sync socket as a `cloud-sign-in-result`
// message, which the attempt receives through the injected `SessionMessageSource`. The
// `cloud-identities` message that accompanies a connected Cloud_Identity is for the AccountPanel's
// status and is not read here.
//
// The attempt ends with exactly one outcome:
// - `connected` or `failed`: a `cloud-sign-in-result` message for the attempt's Cloud_Connection
//   arrived; a failed one carries the reason that the provider gives (Req 3.11).
// - `window-closed`: the popup was closed and no result arrived within 2 seconds after the poll
//   saw it closed, so the reason is "The sign-in window was closed before the sign-in completed."
//   The grace period lets a result that the backend sent as the result page closed itself arrive.
// - `blocked`: the browser refused to open the popup (`open` returned null). The outcome carries
//   the start URL, so the panel can show a link that opens it in a new tab; a result of a sign-in
//   in that tab still arrives over the socket, so the AccountPanel's status updates.
// - `cancelled`: the caller cancelled the attempt.
//
// The popup is opened without `noopener`, because the attempt reads the window's `closed` flag.
//
// `disconnectCloudIdentity` sends `DELETE /api/cloud-identities/<connectionId>` (Req 3.1, 3.6) with
// the same-origin credentials; the browser adds the `Origin` header that the backend's gate checks.
// The new status arrives as a `cloud-identities` message.
//
// Every browser function is injected (`open`, the timers, `fetch`), so the logic runs against fakes
// in tests. Nothing here reads or logs a credential: the client never holds one.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type CloudIdentitiesMessage,
  type CloudSignInResultMessage,
  type ConnectionId,
} from "@rackwalk/contract";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** How often the attempt checks whether the popup is closed. */
export const POPUP_POLL_INTERVAL_MS = 500;

/** How long after the popup closed the attempt waits for a result before it reports the close. */
export const POPUP_CLOSED_GRACE_MS = 2_000;

/** The window features of the popup. */
export const POPUP_FEATURES = "popup=yes,width=520,height=720";

/** The fixed texts of the Cloud_Sign_In and the disconnect. */
export const CLOUD_SIGN_IN_CLIENT_TEXTS = Object.freeze({
  windowClosed: "The sign-in window was closed before the sign-in completed.",
  noReason: "The cloud sign-in failed without a reason from the provider.",
  disconnectFailed: "The Cloud_Identity could not be disconnected.",
  disconnectUnreachable:
    "The Cloud_Identity could not be disconnected, because Rackwalk is not reachable.",
} as const);

// ---------------------------------------------------------------------------------------------
// Injected dependencies
// ---------------------------------------------------------------------------------------------

/** A session message of the State_Sync socket (access-and-audit design choice 10). */
export type SessionMessage = CloudIdentitiesMessage | CloudSignInResultMessage;

/**
 * Delivers the session messages of the State_Sync socket. The bootstrap (task 11.8) connects it to
 * the transport; `subscribe` returns the function that ends the subscription.
 */
export interface SessionMessageSource {
  subscribe(listener: (message: SessionMessage) => void): () => void;
}

/** The part of a popup `Window` that the attempt reads; the browser's `Window` satisfies it. */
export interface PopupWindowLike {
  readonly closed: boolean;
  focus?(): void;
}

/** The timer functions that the attempt uses; the browser's globals satisfy them. */
export interface PopupTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** How the attempt ended (file header). */
export type CloudSignInOutcome =
  | { readonly kind: "connected"; readonly connectionId: ConnectionId }
  | { readonly kind: "failed"; readonly connectionId: ConnectionId; readonly reason: string }
  | { readonly kind: "window-closed"; readonly connectionId: ConnectionId; readonly reason: string }
  | { readonly kind: "blocked"; readonly connectionId: ConnectionId; readonly startUrl: string }
  | { readonly kind: "cancelled"; readonly connectionId: ConnectionId };

export interface PopupDeps {
  /** The origin of the Rackwalk_Backend, such as `location.origin`. */
  readonly baseUrl: string;
  /** `window.open`; returns null where the browser blocks the popup. */
  open(url: string, target: string, features: string): PopupWindowLike | null;
  readonly timers: PopupTimers;
  readonly messages: SessionMessageSource;
  /** Called once with the outcome; synchronously, from `startCloudSignIn`, for `blocked`. */
  onOutcome(outcome: CloudSignInOutcome): void;
}

/** One Cloud_Sign_In in progress. */
export interface CloudSignInAttempt {
  readonly connectionId: ConnectionId;
  /** The URL of the start route, for a link where the popup is blocked. */
  readonly startUrl: string;
  /** Whether the attempt has ended with an outcome. */
  readonly settled: boolean;
  /** Ends the attempt with `cancelled` where it has not ended; leaves the popup open. */
  cancel(): void;
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/** The path of the Cloud_Sign_In start route of one Cloud_Connection. Pure. */
export function cloudSignInStartPath(connectionId: ConnectionId): string {
  return AUTH_PATHS.cloudSignInStart.replace(":connectionId", encodeURIComponent(connectionId));
}

/** The path of the Cloud_Identity route of one Cloud_Connection. Pure. */
export function cloudIdentityPath(connectionId: ConnectionId): string {
  return ACCESS_ROUTES.cloudIdentity.replace(":connectionId", encodeURIComponent(connectionId));
}

/**
 * The window name of the popup of one Cloud_Connection, so that a second start for the same
 * Cloud_Connection reuses its popup. Window names hold no spaces; the identifier is encoded. Pure.
 */
export function popupWindowName(connectionId: ConnectionId): string {
  return `rackwalk-cloud-sign-in-${encodeURIComponent(connectionId)}`;
}

// ---------------------------------------------------------------------------------------------
// The Cloud_Sign_In attempt
// ---------------------------------------------------------------------------------------------

/** Opens the Cloud_Sign_In popup of `connectionId` and follows it to one outcome (file header). */
export function startCloudSignIn(connectionId: ConnectionId, deps: PopupDeps): CloudSignInAttempt {
  const startUrl = new URL(cloudSignInStartPath(connectionId), deps.baseUrl).toString();
  const { timers } = deps;
  let settled = false;
  let unsubscribe: (() => void) | undefined;
  let pollHandle: unknown;
  let graceHandle: unknown;

  function finish(outcome: CloudSignInOutcome): void {
    if (settled) return;
    settled = true;
    unsubscribe?.();
    unsubscribe = undefined;
    if (pollHandle !== undefined) timers.clearInterval(pollHandle);
    if (graceHandle !== undefined) timers.clearTimeout(graceHandle);
    pollHandle = undefined;
    graceHandle = undefined;
    deps.onOutcome(outcome);
  }

  const attempt: CloudSignInAttempt = {
    connectionId,
    startUrl,
    get settled() {
      return settled;
    },
    cancel() {
      finish({ kind: "cancelled", connectionId });
    },
  };

  // Subscribe before the popup opens: the simulated flow connects at the start route, so its
  // result can arrive as soon as the popup's first request completes.
  unsubscribe = deps.messages.subscribe((message) => {
    if (message.type !== "cloud-sign-in-result" || message.connectionId !== connectionId) return;
    if (message.outcome === "connected") {
      finish({ kind: "connected", connectionId });
    } else {
      const reason =
        message.reason === undefined || message.reason === ""
          ? CLOUD_SIGN_IN_CLIENT_TEXTS.noReason
          : message.reason;
      finish({ kind: "failed", connectionId, reason });
    }
  });

  let popup: PopupWindowLike | null;
  try {
    popup = deps.open(startUrl, popupWindowName(connectionId), POPUP_FEATURES);
  } catch {
    popup = null;
  }
  if (popup === null) {
    finish({ kind: "blocked", connectionId, startUrl });
    return attempt;
  }
  popup.focus?.();

  const opened = popup;
  pollHandle = timers.setInterval(() => {
    if (settled || graceHandle !== undefined || !opened.closed) return;
    timers.clearInterval(pollHandle);
    pollHandle = undefined;
    graceHandle = timers.setTimeout(() => {
      graceHandle = undefined;
      finish({
        kind: "window-closed",
        connectionId,
        reason: CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed,
      });
    }, POPUP_CLOSED_GRACE_MS);
  }, POPUP_POLL_INTERVAL_MS);

  return attempt;
}

// ---------------------------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------------------------

/** The part of a fetch `Response` that the disconnect reads. */
export interface DisconnectResponseLike {
  readonly ok: boolean;
  readonly status: number;
}

/** The part of `fetch` that the disconnect calls; the browser's `fetch` satisfies it. */
export type DisconnectFetch = (
  input: string,
  init: { method: "DELETE"; credentials: "same-origin"; headers: Record<string, string> },
) => Promise<DisconnectResponseLike>;

/** The result of a disconnect. `session-ended` is an HTTP 401 (design choice 17). */
export type DisconnectResult =
  | { readonly kind: "disconnected" }
  | { readonly kind: "session-ended" }
  | { readonly kind: "failed"; readonly status: number | null; readonly reason: string };

/**
 * Disconnects the Session's Cloud_Identity of `connectionId` (Req 3.1, 3.6). A 204 is
 * `disconnected`, also where the Session held no Cloud_Identity of the Cloud_Connection.
 */
export async function disconnectCloudIdentity(
  connectionId: ConnectionId,
  deps: { readonly baseUrl: string; readonly fetch: DisconnectFetch },
): Promise<DisconnectResult> {
  const url = new URL(cloudIdentityPath(connectionId), deps.baseUrl).toString();
  // Called unbound: the browser's `fetch` throws when called with another object as `this`.
  const fetchFn = deps.fetch;
  let response: DisconnectResponseLike;
  try {
    response = await fetchFn(url, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  } catch {
    return {
      kind: "failed",
      status: null,
      reason: CLOUD_SIGN_IN_CLIENT_TEXTS.disconnectUnreachable,
    };
  }
  if (response.status === 401) return { kind: "session-ended" };
  if (response.ok) return { kind: "disconnected" };
  return {
    kind: "failed",
    status: response.status,
    reason: CLOUD_SIGN_IN_CLIENT_TEXTS.disconnectFailed,
  };
}
