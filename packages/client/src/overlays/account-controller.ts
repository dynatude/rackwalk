// The state and the actions of the AccountPanel (access-and-audit tasks.md, task 11.7; design.md,
// design choice 10 and "Client: SessionInfo, activity, ended Sessions, Cloud_Sign_In, settings";
// Req 1.8, 3.1, 3.9, 3.10, 3.11).
//
// `createAccountController` starts from the `SessionInfo` of the Session and keeps, in signals that
// `AccountPanel.tsx` reads:
// - `identities`: the `CloudIdentityStatus` list, replaced by every `cloud-identities` message of the
//   State_Sync socket (Req 3.9);
// - `attempts`: per Cloud_Connection, whether a Cloud_Sign_In popup is open, the reason of the last
//   failed or cancelled Cloud_Sign_In (Req 3.11), the start URL where the browser blocked the popup,
//   and whether a disconnect is in flight or failed;
// - `signOutState`: whether sign-out is in progress or failed.
//
// The session messages come from one injected `SessionMessageSource`, which the bootstrap (task
// 11.8) connects to the transport. The controller reads every `cloud-sign-in-result` message
// itself, so a result of a sign-in that the User opened in a new tab after a blocked popup also
// reaches the row. The attempt of `startCloudSignIn` reads the same messages; its `connected` and
// `failed` outcomes therefore only end the pending state, and only its `window-closed` and `blocked`
// outcomes add text, so nothing is shown or spoken twice. Its `expired` outcome adds text the same
// way.
//
// The attempt's `onProgress` puts the progress of a Cloud_Sign_In that waits at the provider on the
// row (keyless-connections design choice 2, Req 2.2, 2.4): the user code of the `approve` stage, or
// the choices of the `choose` stage, which `choose` posts with `submitCloudSignInChoice`. The
// progress ends with the attempt, because every outcome drops it from the row.
//
// Status changes are spoken through the injected `announce`, which the shell connects to the
// Screen_Reader_Live_Region. A failed or cancelled Cloud_Sign_In leaves the other rows and the
// Session unchanged (Req 3.11).
//
// Every browser function is injected (`open`, the timers, `fetch`, `navigate`), so the controller
// runs against fakes in node tests and in the DOM tests of task 11.11.
import { type Signal, signal } from "@preact/signals";
import {
  AUTH_PATHS,
  type CloudIdentityStatus,
  type ConnectionId,
  type SessionInfo,
} from "@rackwalk/contract";
import {
  approvalTexts,
  type ChoiceFetch,
  type ChoiceResponseLike,
  type CloudSignInAttempt,
  type CloudSignInOutcome,
  type CloudSignInProgress,
  type DisconnectFetch,
  disconnectCloudIdentity,
  type PopupDeps,
  type PopupTimers,
  type SessionMessage,
  type SessionMessageSource,
  startCloudSignIn,
  submitCloudSignInChoice,
} from "../access/cloud-sign-in.js";
import { type BackendClient, BackendHttpError } from "../transport/backend-client.js";
import {
  ACCOUNT_PANEL_TEXTS,
  type ConnectionAttempt,
  failureText,
  IDLE_ATTEMPT,
  identityChangeTexts,
} from "./account-panel-model.js";

/** Whether sign-out is in progress or failed. */
export type SignOutState = "idle" | "signing-out" | "failed";

/**
 * The part of `fetch` that the controller calls, for the disconnect and the choice post; the
 * browser's `fetch` satisfies it.
 */
export type AccountFetch = (
  input: string,
  init: Parameters<DisconnectFetch>[1] | Parameters<ChoiceFetch>[1],
) => Promise<ChoiceResponseLike>;

export interface AccountControllerDeps {
  /** The Session as `GET /api/session` gave it. */
  readonly session: Pick<SessionInfo, "user" | "role" | "cloudIdentities">;
  /** The session messages of the State_Sync socket. */
  readonly messages: SessionMessageSource;
  /** The origin of the Rackwalk_Backend, such as `location.origin`. */
  readonly baseUrl: string;
  /** `window.open`; returns null where the browser blocks the popup. */
  readonly open: PopupDeps["open"];
  readonly timers: PopupTimers;
  /** `fetch`, for the disconnect and the choice of the `choose` stage. */
  readonly fetch: AccountFetch;
  /** The backend client, for `POST /auth/sign-out`. */
  readonly backend: Pick<BackendClient, "post">;
  /** Leaves the page for `url`, such as `location.assign`. */
  navigate(url: string): void;
  /** Speaks the text through the Screen_Reader_Live_Region. */
  announce(text: string): void;
  /** The disconnect met an HTTP 401: the Session has ended (design choice 17). */
  onSessionEnded(): void;
}

export interface AccountController {
  readonly user: { readonly displayName: string };
  readonly role: SessionInfo["role"];
  readonly identities: Signal<readonly CloudIdentityStatus[]>;
  readonly attempts: Signal<ReadonlyMap<ConnectionId, ConnectionAttempt>>;
  readonly signOutState: Signal<SignOutState>;
  /** Starts the Cloud_Sign_In of the Cloud_Connection in a popup (Req 3.1). */
  startSignIn(connectionId: ConnectionId): void;
  /**
   * Posts the choice `choiceId` of the pending Cloud_Sign_In's `choose` stage (keyless-connections
   * design choice 2); the outcome arrives over the socket.
   */
  choose(connectionId: ConnectionId, choiceId: string): Promise<void>;
  /** Disconnects the Cloud_Identity of the Cloud_Connection (Req 3.1, 3.6). */
  disconnect(connectionId: ConnectionId): Promise<void>;
  /** Ends the Session and leaves for the URL that the backend answers (Req 1.8). */
  signOut(): Promise<void>;
  /** Ends the message subscription and every open attempt. */
  dispose(): void;
}

/**
 * The redirect target of a sign-out answer: an http or https URL that the backend gave, else the
 * signed-out page.
 */
export function signOutTarget(body: unknown, baseUrl: string): string {
  if (typeof body === "object" && body !== null && "redirectTo" in body) {
    const value = (body as { redirectTo: unknown }).redirectTo;
    if (typeof value === "string" && value !== "") {
      try {
        const url = new URL(value, baseUrl);
        if (url.protocol === "https:" || url.protocol === "http:") return url.toString();
      } catch {
        // An unparsable value falls through to the signed-out page.
      }
    }
  }
  return new URL(AUTH_PATHS.signedOut, baseUrl).toString();
}

/** The AccountPanel's state and actions; see the file header. */
export function createAccountController(deps: AccountControllerDeps): AccountController {
  const identities = signal<readonly CloudIdentityStatus[]>(deps.session.cloudIdentities);
  const attempts = signal<ReadonlyMap<ConnectionId, ConnectionAttempt>>(new Map());
  const signOutState = signal<SignOutState>("idle");
  /** The open attempt and its number per Cloud_Connection; a replaced attempt's outcome is ignored. */
  const open = new Map<ConnectionId, { token: number; attempt?: CloudSignInAttempt }>();
  let nextToken = 1;
  let disposed = false;

  function attemptOf(id: ConnectionId): ConnectionAttempt {
    return attempts.peek().get(id) ?? IDLE_ATTEMPT;
  }

  function setAttempt(id: ConnectionId, change: (current: ConnectionAttempt) => ConnectionAttempt) {
    const next = new Map(attempts.peek());
    next.set(id, change(attemptOf(id)));
    attempts.value = next;
  }

  function nameOf(id: ConnectionId): string {
    return identities.peek().find((status) => status.connectionId === id)?.connectionName ?? id;
  }

  function withoutResult(attempt: ConnectionAttempt): ConnectionAttempt {
    return {
      pending: false,
      disconnecting: attempt.disconnecting,
      ...(attempt.disconnectError === undefined
        ? {}
        : { disconnectError: attempt.disconnectError }),
    };
  }

  function onMessage(message: SessionMessage): void {
    if (message.type === "cloud-identities") {
      const texts = identityChangeTexts(identities.peek(), message.identities);
      identities.value = message.identities;
      if (texts.length > 0) deps.announce(texts.join(" "));
      return;
    }
    // The progress of an attempt reaches the row through the attempt's `onProgress`, so only the
    // attempt that the panel started shows it.
    if (message.type === "cloud-sign-in-progress") return;
    // The result of a ConnectionDraft's Cloud_Sign_In belongs to the connection form, not here.
    if (message.connectionId === undefined) return;
    const id = message.connectionId;
    if (message.outcome === "connected") {
      setAttempt(id, withoutResult);
      return;
    }
    const reason =
      message.reason === undefined || message.reason === ""
        ? "The provider gave no reason."
        : message.reason;
    setAttempt(id, (current) => ({ ...withoutResult(current), failure: reason }));
    deps.announce(`${nameOf(id)}: ${failureText(reason)}`);
  }

  const unsubscribe = deps.messages.subscribe(onMessage);

  function onOutcome(token: number, outcome: CloudSignInOutcome): void {
    const id = outcome.connectionId;
    if (open.get(id)?.token !== token) return;
    open.delete(id);
    switch (outcome.kind) {
      case "connected":
      case "failed":
      case "cancelled":
        // The result message has set the row (file header); a cancel comes from a new start.
        if (attemptOf(id).pending || attemptOf(id).progress !== undefined) {
          setAttempt(id, (current) => {
            const { progress: _p, choosing: _c, choiceError: _e, ...rest } = current;
            return { ...rest, pending: false };
          });
        }
        return;
      case "window-closed":
      case "expired":
        setAttempt(id, (current) => ({ ...withoutResult(current), failure: outcome.reason }));
        deps.announce(`${nameOf(id)}: ${failureText(outcome.reason)}`);
        return;
      case "blocked":
        setAttempt(id, (current) => ({
          ...withoutResult(current),
          blockedStartUrl: outcome.startUrl,
        }));
        deps.announce(
          `${nameOf(id)}: ${ACCOUNT_PANEL_TEXTS.blocked} Use the link to ${ACCOUNT_PANEL_TEXTS.openInNewTab.toLowerCase()}.`,
        );
        return;
    }
  }

  function onProgress(token: number, id: ConnectionId, progress: CloudSignInProgress): void {
    if (open.get(id)?.token !== token) return;
    setAttempt(id, (current) => {
      const { choosing: _choosing, choiceError: _error, ...rest } = current;
      return { ...rest, pending: true, progress };
    });
    if (progress.stage === "approve") {
      const texts = approvalTexts(progress.userCode);
      deps.announce(
        `${nameOf(id)}: ${texts.waiting} ${ACCOUNT_PANEL_TEXTS.userCodeLabel} ${texts.userCode}. ${texts.instruction}`,
      );
    } else {
      deps.announce(`${nameOf(id)}: ${ACCOUNT_PANEL_TEXTS.chooseHeading}`);
    }
  }

  async function choose(connectionId: ConnectionId, choiceId: string): Promise<void> {
    const current = attemptOf(connectionId);
    const progress = current.progress;
    if (disposed || !current.pending || progress?.stage !== "choose" || current.choosing === true) {
      return;
    }
    setAttempt(connectionId, (attempt) => {
      const { choiceError: _error, ...rest } = attempt;
      return { ...rest, choosing: true };
    });
    const result = await submitCloudSignInChoice(progress.pendingId, choiceId, {
      baseUrl: deps.baseUrl,
      fetch: deps.fetch,
    });
    // A result or a new start may have replaced the stage meanwhile; then the answer is stale.
    if (attemptOf(connectionId).progress !== progress) return;
    if (result.kind === "session-ended") {
      setAttempt(connectionId, (attempt) => ({ ...attempt, choosing: false }));
      deps.onSessionEnded();
      return;
    }
    if (result.kind === "submitted") {
      // The outcome arrives as a `cloud-sign-in-result` message; the controls stay disabled.
      return;
    }
    setAttempt(connectionId, (attempt) => ({
      ...attempt,
      choosing: false,
      choiceError: result.reason,
    }));
    deps.announce(`${nameOf(connectionId)}: ${result.reason}`);
  }

  function startSignIn(connectionId: ConnectionId): void {
    if (disposed) return;
    const previous = open.get(connectionId);
    open.delete(connectionId);
    previous?.attempt?.cancel();
    const token = nextToken++;
    open.set(connectionId, { token });
    setAttempt(connectionId, (current) => ({ ...withoutResult(current), pending: true }));
    const attempt = startCloudSignIn(connectionId, {
      baseUrl: deps.baseUrl,
      open: deps.open,
      timers: deps.timers,
      messages: deps.messages,
      onOutcome: (outcome) => onOutcome(token, outcome),
      onProgress: (progress) => onProgress(token, connectionId, progress),
    });
    // A blocked popup settles inside `startCloudSignIn`, which has already removed the entry.
    const entry = open.get(connectionId);
    if (entry?.token === token) entry.attempt = attempt;
  }

  async function disconnect(connectionId: ConnectionId): Promise<void> {
    if (disposed || attemptOf(connectionId).disconnecting) return;
    setAttempt(connectionId, (current) => {
      const { disconnectError: _dropped, ...rest } = current;
      return { ...rest, disconnecting: true };
    });
    const result = await disconnectCloudIdentity(connectionId, {
      baseUrl: deps.baseUrl,
      fetch: deps.fetch,
    });
    if (result.kind === "session-ended") {
      setAttempt(connectionId, (current) => ({ ...current, disconnecting: false }));
      deps.onSessionEnded();
      return;
    }
    if (result.kind === "disconnected") {
      // The new status arrives as a `cloud-identities` message, which announces it.
      setAttempt(connectionId, (current) => ({ ...current, disconnecting: false }));
      return;
    }
    setAttempt(connectionId, (current) => ({
      ...current,
      disconnecting: false,
      disconnectError: result.reason,
    }));
    deps.announce(`${nameOf(connectionId)}: ${result.reason}`);
  }

  async function signOut(): Promise<void> {
    if (disposed || signOutState.peek() === "signing-out") return;
    signOutState.value = "signing-out";
    let target: string;
    try {
      const response = await deps.backend.post(AUTH_PATHS.signOut);
      target = signOutTarget(response.body, deps.baseUrl);
    } catch (error) {
      // A 401: the Session has already ended, and the backend client reports it (design choice 17).
      if (error instanceof BackendHttpError && error.status === 401) {
        signOutState.value = "idle";
        return;
      }
      signOutState.value = "failed";
      deps.announce(ACCOUNT_PANEL_TEXTS.signOutFailed);
      return;
    }
    deps.navigate(target);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    const entries = [...open.values()];
    open.clear();
    for (const entry of entries) entry.attempt?.cancel();
  }

  return {
    user: { displayName: deps.session.user.displayName },
    role: deps.session.role,
    identities,
    attempts,
    signOutState,
    startSignIn,
    choose,
    disconnect,
    signOut,
    dispose,
  };
}
