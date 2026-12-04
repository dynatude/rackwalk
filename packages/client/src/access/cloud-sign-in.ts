// The Cloud_Sign_In popup and the Cloud_Identity disconnect of the Rackwalk_Client
// (access-and-audit design.md, design choice 10, "Cloud_Sign_In flow", and "Client: SessionInfo,
// activity, ended Sessions, Cloud_Sign_In, settings"; Req 3.1, 3.11; keyless-connections design
// choices 2, 5, and 13).
//
// `startCloudSignIn` opens the start route `/auth/cloud/<connectionId>/start` in a popup window, so
// the walk through the hall is not interrupted; `startDraftSignIn` opens the start route of a
// ConnectionDraft, `/auth/cloud/drafts/<draftId>/start`, and follows it the same way. The popup
// walks through the provider's sign-in and ends on the backend's result page, which closes itself.
// The result does not come back through the popup: it reaches the hall tab over the State_Sync
// socket as a `cloud-sign-in-result` message, which the attempt receives through the injected
// `SessionMessageSource`. The `cloud-identities` message that accompanies a connected
// Cloud_Identity is for the AccountPanel's status and is not read here.
//
// A Cloud_Sign_In that waits at the provider, the device authorization grant of AWS IAM Identity
// Center, sends `cloud-sign-in-progress` messages (keyless-connections design choice 2). The attempt
// hands each one to `onProgress`:
// - `approve`: the user code, shown beside "Waiting for approval at AWS IAM Identity Center…" with
//   the request to approve only where AWS shows the same code (`approvalTexts`).
// - `choose`: the choices, which the opener shows; the choice is posted with
//   `submitCloudSignInChoice`, a form post with `Accept: application/json` that the backend answers
//   with 204, and the outcome arrives over the socket.
// From the first progress message on, the attempt ignores the popup's `closed` flag, because an AWS
// page can sever the opener's handle on the popup through a Cross-Origin-Opener-Policy, and a
// severed handle reads as closed. The attempt then ends on the result, or at the approval's
// `expiresAt` plus the 2-second grace with `expired`.
//
// The attempt ends with exactly one outcome:
// - `connected` or `failed`: a `cloud-sign-in-result` message for the attempt's target arrived; a
//   failed one carries the reason that the provider gives (Req 3.11) and, where a tenant requires
//   admin consent, the `adminConsentUrl` that the panel shows as a link beside the reason (design
//   choice 13). A connected draft carries the `selectionLabel`. The attempt closes the popup on the
//   result where it still can.
// - `window-closed`: before any progress message, the popup was closed and no result arrived within
//   2 seconds after the poll saw it closed, so the reason is "The sign-in window was closed before
//   the sign-in completed." The grace period lets a result that the backend sent as the result page
//   closed itself arrive.
// - `expired`: after a progress message, no result arrived by `expiresAt` plus the 2-second grace
//   (a `choose` without an earlier `approve` uses the 10 minutes of the backend's pending store).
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
// Every browser function is injected (`open`, the timers and the clock, `fetch`), so the logic runs
// against fakes in tests. Nothing here reads or logs a credential: the client never holds one.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type CloudIdentitiesMessage,
  type CloudSignInProgressMessage,
  type CloudSignInResultMessage,
  type CloudSignInTarget,
  type ConnectionId,
} from "@rackwalk/contract";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** How often the attempt checks whether the popup is closed. */
export const POPUP_POLL_INTERVAL_MS = 500;

/**
 * How long after the popup closed the attempt waits for a result before it reports the close, and
 * how long after the approval's `expiresAt` it waits before it reports `expired`.
 */
export const POPUP_CLOSED_GRACE_MS = 2_000;

/**
 * How long a `choose` stage without an earlier `approve` waits: the 10 minutes of the backend's
 * pending Cloud_Sign_In store.
 */
export const CHOOSE_STAGE_LIMIT_MS = 10 * 60 * 1_000;

/** The window features of the popup. */
export const POPUP_FEATURES = "popup=yes,width=520,height=720";

/** The fixed texts of the Cloud_Sign_In and the disconnect. */
export const CLOUD_SIGN_IN_CLIENT_TEXTS = Object.freeze({
  windowClosed: "The sign-in window was closed before the sign-in completed.",
  noReason: "The cloud sign-in failed without a reason from the provider.",
  approvalWaiting: "Waiting for approval at AWS IAM Identity Center…",
  approvalExpired: "The approval at AWS IAM Identity Center expired. Start the sign-in again.",
  choiceFailed: "The choice could not be sent.",
  choiceUnreachable: "The choice could not be sent, because Rackwalk is not reachable.",
  disconnectFailed: "The Cloud_Identity could not be disconnected.",
  disconnectUnreachable:
    "The Cloud_Identity could not be disconnected, because Rackwalk is not reachable.",
} as const);

/** The texts shown beside the user code in the `approve` stage. Pure. */
export function approvalTexts(userCode: string): {
  readonly waiting: string;
  readonly userCode: string;
  readonly instruction: string;
} {
  return {
    waiting: CLOUD_SIGN_IN_CLIENT_TEXTS.approvalWaiting,
    userCode,
    instruction: `Approve only where AWS shows the code ${userCode}.`,
  };
}

// ---------------------------------------------------------------------------------------------
// Injected dependencies
// ---------------------------------------------------------------------------------------------

/** A session message of the State_Sync socket (access-and-audit design choice 10). */
export type SessionMessage =
  | CloudIdentitiesMessage
  | CloudSignInResultMessage
  | CloudSignInProgressMessage;

/**
 * Delivers the session messages of the State_Sync socket. The bootstrap (task 11.8) connects it to
 * the transport; `subscribe` returns the function that ends the subscription.
 */
export interface SessionMessageSource {
  subscribe(listener: (message: SessionMessage) => void): () => void;
}

/** The part of a popup `Window` that the attempt uses; the browser's `Window` satisfies it. */
export interface PopupWindowLike {
  readonly closed: boolean;
  focus?(): void;
  close?(): void;
}

/** The timer functions that the attempt uses; the browser's globals satisfy them. */
export interface PopupTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** The current time in epoch milliseconds; `Date.now` where absent. */
  now?(): number;
}

/** How an attempt ended, apart from its target (file header). */
export type SignInOutcomeKind =
  | { readonly kind: "connected"; readonly selectionLabel?: string }
  | { readonly kind: "failed"; readonly reason: string; readonly adminConsentUrl?: string }
  | { readonly kind: "window-closed"; readonly reason: string }
  | { readonly kind: "expired"; readonly reason: string }
  | { readonly kind: "blocked"; readonly startUrl: string }
  | { readonly kind: "cancelled" };

/** How the attempt of a Cloud_Connection ended (file header). */
export type CloudSignInOutcome = { readonly connectionId: ConnectionId } & SignInOutcomeKind;

/** How the attempt of a ConnectionDraft ended (file header). */
export type DraftSignInOutcome = { readonly draftId: string } & SignInOutcomeKind;

/** The progress of an attempt that waits at the provider (keyless-connections design choice 2). */
export type CloudSignInProgress =
  | { readonly stage: "approve"; readonly userCode: string; readonly expiresAt: number }
  | {
      readonly stage: "choose";
      readonly pendingId: string;
      readonly choices: readonly { readonly id: string; readonly label: string }[];
    };

export interface PopupDeps<Outcome = CloudSignInOutcome> {
  /** The origin of the Rackwalk_Backend, such as `location.origin`. */
  readonly baseUrl: string;
  /** `window.open`; returns null where the browser blocks the popup. */
  open(url: string, target: string, features: string): PopupWindowLike | null;
  readonly timers: PopupTimers;
  readonly messages: SessionMessageSource;
  /** Called once with the outcome; synchronously, from the start function, for `blocked`. */
  onOutcome(outcome: Outcome): void;
  /** Called with each progress message of the attempt's target. */
  onProgress?(progress: CloudSignInProgress): void;
}

/** What every attempt offers. */
interface SignInAttemptBase {
  /** The URL of the start route, for a link where the popup is blocked. */
  readonly startUrl: string;
  /** Whether the attempt has ended with an outcome. */
  readonly settled: boolean;
  /** The last progress message of the attempt, or undefined before the first. */
  readonly progress: CloudSignInProgress | undefined;
  /** Ends the attempt with `cancelled` where it has not ended; leaves the popup open. */
  cancel(): void;
}

/** One Cloud_Sign_In of a Cloud_Connection in progress. */
export interface CloudSignInAttempt extends SignInAttemptBase {
  readonly connectionId: ConnectionId;
}

/** One Cloud_Sign_In of a ConnectionDraft in progress. */
export interface DraftSignInAttempt extends SignInAttemptBase {
  readonly draftId: string;
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/** The path of the Cloud_Sign_In start route of one Cloud_Connection. Pure. */
export function cloudSignInStartPath(connectionId: ConnectionId): string {
  return AUTH_PATHS.cloudSignInStart.replace(":connectionId", encodeURIComponent(connectionId));
}

/** The path of the Cloud_Sign_In start route of one ConnectionDraft. Pure. */
export function draftSignInStartPath(draftId: string): string {
  return AUTH_PATHS.cloudSignInDraftStart.replace(":draftId", encodeURIComponent(draftId));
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

/** The window name of the popup of one ConnectionDraft. Pure. */
export function draftPopupWindowName(draftId: string): string {
  return `rackwalk-cloud-sign-in-draft-${encodeURIComponent(draftId)}`;
}

/** Whether `value` is an absolute https URL, the only form of link shown for admin consent. */
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// The Cloud_Sign_In attempt
// ---------------------------------------------------------------------------------------------

/** Opens the Cloud_Sign_In popup of `connectionId` and follows it to one outcome (file header). */
export function startCloudSignIn(connectionId: ConnectionId, deps: PopupDeps): CloudSignInAttempt {
  const startUrl = new URL(cloudSignInStartPath(connectionId), deps.baseUrl).toString();
  const core = followAttempt(
    { connectionId },
    startUrl,
    popupWindowName(connectionId),
    deps.onOutcome as (outcome: CloudSignInTarget & SignInOutcomeKind) => void,
    deps,
  );
  return {
    connectionId,
    startUrl,
    get settled() {
      return core.settled();
    },
    get progress() {
      return core.progress();
    },
    cancel: core.cancel,
  };
}

/**
 * Opens the Cloud_Sign_In popup of the ConnectionDraft `draftId` at
 * `AUTH_PATHS.cloudSignInDraftStart` and follows it to one outcome (file header).
 */
export function startDraftSignIn(
  draftId: string,
  deps: PopupDeps<DraftSignInOutcome>,
): DraftSignInAttempt {
  const startUrl = new URL(draftSignInStartPath(draftId), deps.baseUrl).toString();
  const core = followAttempt(
    { draftId },
    startUrl,
    draftPopupWindowName(draftId),
    deps.onOutcome as (outcome: CloudSignInTarget & SignInOutcomeKind) => void,
    deps,
  );
  return {
    draftId,
    startUrl,
    get settled() {
      return core.settled();
    },
    get progress() {
      return core.progress();
    },
    cancel: core.cancel,
  };
}

/** The attempt of one target, shared by both start functions. */
function followAttempt(
  target: CloudSignInTarget,
  startUrl: string,
  windowName: string,
  onOutcome: (outcome: CloudSignInTarget & SignInOutcomeKind) => void,
  deps: Omit<PopupDeps<never>, "onOutcome">,
): {
  settled(): boolean;
  progress(): CloudSignInProgress | undefined;
  cancel(): void;
} {
  const { timers } = deps;
  const now = (): number => (timers.now === undefined ? Date.now() : timers.now());
  let settled = false;
  let unsubscribe: (() => void) | undefined;
  let pollHandle: unknown;
  let graceHandle: unknown;
  let deadlineHandle: unknown;
  let popup: PopupWindowLike | null = null;
  let progress: CloudSignInProgress | undefined;

  function isMine(message: CloudSignInTarget): boolean {
    return target.connectionId !== undefined
      ? message.connectionId === target.connectionId
      : message.draftId === target.draftId;
  }

  function stopPoll(): void {
    if (pollHandle !== undefined) timers.clearInterval(pollHandle);
    if (graceHandle !== undefined) timers.clearTimeout(graceHandle);
    pollHandle = undefined;
    graceHandle = undefined;
  }

  function finish(kind: SignInOutcomeKind): void {
    if (settled) return;
    settled = true;
    unsubscribe?.();
    unsubscribe = undefined;
    stopPoll();
    if (deadlineHandle !== undefined) timers.clearTimeout(deadlineHandle);
    deadlineHandle = undefined;
    onOutcome({ ...target, ...kind } as CloudSignInTarget & SignInOutcomeKind);
  }

  function setDeadline(at: number): void {
    if (deadlineHandle !== undefined) timers.clearTimeout(deadlineHandle);
    deadlineHandle = timers.setTimeout(
      () => {
        deadlineHandle = undefined;
        finish({ kind: "expired", reason: CLOUD_SIGN_IN_CLIENT_TEXTS.approvalExpired });
      },
      Math.max(0, at - now()),
    );
  }

  function onResult(message: CloudSignInResultMessage): void {
    try {
      popup?.close?.();
    } catch {
      // A severed handle may refuse; the popup then stays for the User to close.
    }
    if (message.outcome === "connected") {
      finish(
        message.selectionLabel === undefined || message.selectionLabel === ""
          ? { kind: "connected" }
          : { kind: "connected", selectionLabel: message.selectionLabel },
      );
      return;
    }
    const reason =
      message.reason === undefined || message.reason === ""
        ? CLOUD_SIGN_IN_CLIENT_TEXTS.noReason
        : message.reason;
    finish(
      message.adminConsentUrl !== undefined && isHttpsUrl(message.adminConsentUrl)
        ? { kind: "failed", reason, adminConsentUrl: message.adminConsentUrl }
        : { kind: "failed", reason },
    );
  }

  function onProgressMessage(message: CloudSignInProgressMessage): void {
    // The provider's pages may sever the popup handle: from now on `closed` is not read.
    stopPoll();
    if (message.stage === "approve") {
      progress = { stage: "approve", userCode: message.userCode, expiresAt: message.expiresAt };
      setDeadline(message.expiresAt + POPUP_CLOSED_GRACE_MS);
    } else {
      progress = {
        stage: "choose",
        pendingId: message.pendingId,
        choices: message.choices.map((choice) => ({ id: choice.id, label: choice.label })),
      };
      if (deadlineHandle === undefined) setDeadline(now() + CHOOSE_STAGE_LIMIT_MS);
    }
    deps.onProgress?.(progress);
  }

  // Subscribe before the popup opens: the simulated flow connects at the start route, so its
  // result can arrive as soon as the popup's first request completes.
  unsubscribe = deps.messages.subscribe((message) => {
    if (settled || message.type === "cloud-identities" || !isMine(message)) return;
    if (message.type === "cloud-sign-in-result") onResult(message);
    else onProgressMessage(message);
  });

  const handle = {
    settled: () => settled,
    progress: () => progress,
    cancel: () => finish({ kind: "cancelled" }),
  };

  let opened: PopupWindowLike | null;
  try {
    opened = deps.open(startUrl, windowName, POPUP_FEATURES);
  } catch {
    opened = null;
  }
  if (settled) return handle;
  if (opened === null) {
    finish({ kind: "blocked", startUrl });
    return handle;
  }
  popup = opened;
  opened.focus?.();
  if (progress !== undefined) return handle;

  pollHandle = timers.setInterval(() => {
    if (settled || progress !== undefined || graceHandle !== undefined || !opened.closed) return;
    timers.clearInterval(pollHandle);
    pollHandle = undefined;
    graceHandle = timers.setTimeout(() => {
      graceHandle = undefined;
      finish({ kind: "window-closed", reason: CLOUD_SIGN_IN_CLIENT_TEXTS.windowClosed });
    }, POPUP_CLOSED_GRACE_MS);
  }, POPUP_POLL_INTERVAL_MS);

  return handle;
}

// ---------------------------------------------------------------------------------------------
// The choice of the `choose` stage
// ---------------------------------------------------------------------------------------------

/** The part of a fetch `Response` that the choice post reads. */
export interface ChoiceResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json?(): Promise<unknown>;
}

/** The part of `fetch` that the choice post calls; the browser's `fetch` satisfies it. */
export type ChoiceFetch = (
  input: string,
  init: {
    method: "POST";
    credentials: "same-origin";
    headers: Record<string, string>;
    body: string;
  },
) => Promise<ChoiceResponseLike>;

/** The result of a choice post. `session-ended` is an HTTP 401. */
export type ChoiceResult =
  | { readonly kind: "submitted" }
  | { readonly kind: "session-ended" }
  | { readonly kind: "failed"; readonly status: number | null; readonly reason: string };

/**
 * Posts the choice of a `choose` stage to `AUTH_PATHS.cloudSignInChoose` as a URL-encoded form
 * with `Accept: application/json` (keyless-connections design choice 2). The backend answers 204,
 * and the outcome arrives over the socket; an error answer carries a JSON body whose `message`
 * becomes the reason.
 */
export async function submitCloudSignInChoice(
  pendingId: string,
  choice: string,
  deps: { readonly baseUrl: string; readonly fetch: ChoiceFetch },
): Promise<ChoiceResult> {
  const url = new URL(AUTH_PATHS.cloudSignInChoose, deps.baseUrl).toString();
  const body = new URLSearchParams({ pendingId, choice }).toString();
  // Called unbound: the browser's `fetch` throws when called with another object as `this`.
  const fetchFn = deps.fetch;
  let response: ChoiceResponseLike;
  try {
    response = await fetchFn(url, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
  } catch {
    return { kind: "failed", status: null, reason: CLOUD_SIGN_IN_CLIENT_TEXTS.choiceUnreachable };
  }
  if (response.status === 401) return { kind: "session-ended" };
  if (response.ok) return { kind: "submitted" };
  let reason: string = CLOUD_SIGN_IN_CLIENT_TEXTS.choiceFailed;
  try {
    const parsed = await response.json?.();
    if (typeof parsed === "object" && parsed !== null && "message" in parsed) {
      const message = (parsed as { message: unknown }).message;
      if (typeof message === "string" && message !== "") reason = message;
    }
  } catch {
    // An unreadable body keeps the fixed reason.
  }
  return { kind: "failed", status: response.status, reason };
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
