// The pure model of the AccountPanel (access-and-audit tasks.md, task 11.7; design.md, "Client:
// SessionInfo, activity, ended Sessions, Cloud_Sign_In, settings"; Req 1.8, 3.1, 3.10, 3.11).
// No DOM and no signals, so node tests cover it; `AccountPanel.tsx` renders it and
// `account-controller.ts` keeps its inputs.
//
// One row per Cloud_Connection, in the order of the Rackwalk_Backend's `CloudIdentityStatus` list:
// - a connected Cloud_Identity: its name as the provider reports it and a disconnect control
//   (Req 3.1, 3.10);
// - an expired one: its name and that the User must sign in at the provider again, with the control
//   "Sign in at the provider again" (Req 3.10);
// - none: "Not connected." and the control that starts the Cloud_Sign_In (Req 3.1);
// - a Cloud_Connection whose Cloud_Adapter offers no Cloud_Sign_In (descriptor `null`): "This
//   Cloud_Connection offers no cloud sign-in." and no start control (decisions item 35);
// - and, below any of these, the reason of the last failed or cancelled Cloud_Sign_In (Req 3.11),
//   the link that opens the start route in a new tab where the browser blocked the popup, and the
//   reason of a failed disconnect.
//
// `identityChangeTexts` gives the texts that the Screen_Reader_Live_Region speaks when a
// `cloud-identities` message changes a row's state.
import type { CloudIdentityStatus, ConnectionId, Role } from "@rackwalk/contract";

/** What the Rackwalk_Client knows of one Cloud_Connection's Cloud_Sign_In and disconnect. */
export interface ConnectionAttempt {
  /** A Cloud_Sign_In popup of this Cloud_Connection is open and no result has arrived. */
  readonly pending: boolean;
  /** The reason of the last failed or cancelled Cloud_Sign_In (Req 3.11). */
  readonly failure?: string;
  /** The start URL where the browser blocked the popup, for a link that opens it in a new tab. */
  readonly blockedStartUrl?: string;
  /** A disconnect request is in flight. */
  readonly disconnecting: boolean;
  /** The reason of the last failed disconnect. */
  readonly disconnectError?: string;
}

/** A Cloud_Connection without a Cloud_Sign_In or disconnect in progress or failed. */
export const IDLE_ATTEMPT: ConnectionAttempt = Object.freeze({
  pending: false,
  disconnecting: false,
});

/** The control of a row: start the Cloud_Sign_In, start it again, or disconnect. */
export interface RowAction {
  readonly kind: "connect" | "reconnect" | "disconnect";
  readonly label: string;
}

/** One row of the AccountPanel. */
export interface AccountRow {
  readonly connectionId: ConnectionId;
  readonly connectionName: string;
  readonly state: CloudIdentityStatus["state"];
  /** Whether the Cloud_Adapter offers a Cloud_Sign_In. */
  readonly offersSignIn: boolean;
  /** The state of the Cloud_Identity as the panel shows it (Req 3.10). */
  readonly statusText: string;
  /** The row's control, or null where it has none. */
  readonly action: RowAction | null;
  /** A note on a request in progress, such as the open popup. */
  readonly progressText?: string;
  /** The reason of the last failed or cancelled Cloud_Sign_In (Req 3.11). */
  readonly failureText?: string;
  readonly blockedStartUrl?: string;
  readonly disconnectError?: string;
}

/** The fixed texts of the AccountPanel. */
export const ACCOUNT_PANEL_TEXTS = Object.freeze({
  heading: "Account",
  identitiesHeading: "Cloud identities",
  signOut: "Sign out",
  signingOut: "Signing out…",
  signOutFailed: "Signing out failed. Try again.",
  noConnections: "No Cloud_Connection is configured.",
  notConnected: "Not connected.",
  noSignIn: "This Cloud_Connection offers no cloud sign-in.",
  reconnect: "Sign in at the provider again",
  disconnect: "Disconnect",
  pending: "Waiting for the sign-in at the provider.",
  disconnecting: "Disconnecting…",
  blocked: "The browser blocked the sign-in window.",
  openInNewTab: "Open the cloud sign-in in a new tab",
} as const);

/** "Signed in as <name>." */
export function signedInText(displayName: string): string {
  return `Signed in as ${displayName}.`;
}

/** "Role: <Role>." */
export function roleText(role: Role): string {
  return `Role: ${role}.`;
}

/** The label of the control that starts the Cloud_Sign_In, naming the provider's sign-in. */
export function connectLabel(signInName: string): string {
  return `Connect with ${signInName}`;
}

/** The text of a failed or cancelled Cloud_Sign_In with the provider's reason (Req 3.11). */
export function failureText(reason: string): string {
  return `The cloud sign-in failed: ${reason}`;
}

function statusText(status: CloudIdentityStatus): string {
  const name = status.identityName;
  switch (status.state) {
    case "connected":
      return name === undefined || name === "" ? "Connected." : `Connected as ${name}.`;
    case "expired":
      return name === undefined || name === ""
        ? "The cloud identity has expired. You must sign in at the provider again."
        : `${name} has expired. You must sign in at the provider again.`;
    case "none":
      return status.signIn === null
        ? ACCOUNT_PANEL_TEXTS.noSignIn
        : ACCOUNT_PANEL_TEXTS.notConnected;
  }
}

function actionOf(status: CloudIdentityStatus): RowAction | null {
  if (status.state === "connected") {
    return { kind: "disconnect", label: ACCOUNT_PANEL_TEXTS.disconnect };
  }
  if (status.signIn === null) return null;
  return status.state === "expired"
    ? { kind: "reconnect", label: ACCOUNT_PANEL_TEXTS.reconnect }
    : { kind: "connect", label: connectLabel(status.signIn.displayName) };
}

/** The rows of the AccountPanel; see the file header. Pure. */
export function accountRows(
  identities: readonly CloudIdentityStatus[],
  attempts: ReadonlyMap<ConnectionId, ConnectionAttempt>,
): AccountRow[] {
  return identities.map((status) => {
    const attempt = attempts.get(status.connectionId) ?? IDLE_ATTEMPT;
    const progressText = attempt.disconnecting
      ? ACCOUNT_PANEL_TEXTS.disconnecting
      : attempt.pending
        ? ACCOUNT_PANEL_TEXTS.pending
        : undefined;
    return {
      connectionId: status.connectionId,
      connectionName: status.connectionName,
      state: status.state,
      offersSignIn: status.signIn !== null,
      statusText: statusText(status),
      action: actionOf(status),
      ...(progressText === undefined ? {} : { progressText }),
      ...(attempt.failure === undefined ? {} : { failureText: failureText(attempt.failure) }),
      ...(attempt.blockedStartUrl === undefined
        ? {}
        : { blockedStartUrl: attempt.blockedStartUrl }),
      ...(attempt.disconnectError === undefined
        ? {}
        : { disconnectError: attempt.disconnectError }),
    };
  });
}

/**
 * The texts to announce when the Cloud_Identity statuses change from `previous` to `next`: one per
 * Cloud_Connection whose state or Cloud_Identity name changed. A Cloud_Connection absent from
 * `previous` counts as `none`. Pure.
 */
export function identityChangeTexts(
  previous: readonly CloudIdentityStatus[],
  next: readonly CloudIdentityStatus[],
): string[] {
  const before = new Map(previous.map((status) => [status.connectionId, status]));
  const texts: string[] = [];
  for (const status of next) {
    const old = before.get(status.connectionId);
    const oldState = old?.state ?? "none";
    if (oldState === status.state && old?.identityName === status.identityName) continue;
    const name = status.identityName ?? "";
    const named = name === "" ? "" : ` as ${name}`;
    switch (status.state) {
      case "connected":
        texts.push(`Cloud identity connected for ${status.connectionName}${named}.`);
        break;
      case "expired":
        texts.push(
          `The cloud identity for ${status.connectionName} has expired. Sign in at the provider again.`,
        );
        break;
      case "none":
        if (oldState !== "none") {
          texts.push(`Cloud identity disconnected for ${status.connectionName}.`);
        }
        break;
    }
  }
  return texts;
}
