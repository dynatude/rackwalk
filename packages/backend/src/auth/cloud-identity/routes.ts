// The Cloud_Identity routes (access-and-audit design.md, "Cloud_Sign_In flow", design choices 10
// and 11, and "CloudSignInFlow, the vault, and the Cloud_Identity routes"; Req 3.1, 3.2, 3.3, 3.6,
// 3.11, 3.12, 4.2; keyless-connections design choices 2 and 5).
//
// `registerCloudIdentityRoutes` adds five routes to a Fastify instance on which the access gate
// (../gate.ts) is already registered. Every route but the draft start declares
// `{ kind: "action", action: "use-cloud-identity" }`, which the Permission_Matrix permits for every
// Role (Req 2.4), so the gate answers a request without a Session with a 401 before a handler runs.
// - GET `AUTH_PATHS.cloudSignInStart` (`/auth/cloud/:connectionId/start`): the first page of the
//   Cloud_Sign_In popup. For a Cloud_Connection without a flow, the result page "This
//   Cloud_Connection offers no cloud sign-in.". Otherwise it takes the Cloud_Sign_In settings with
//   their secrets resolved (Req 3.12): those that the Inventory_Service holds, or, while it holds
//   none, those that the SecretResolver reads now; an unreadable secret fails the Cloud_Sign_In
//   with a reason that names its Secret_Reference only. It then opens a pending Cloud_Sign_In of
//   the Session, with the client IP address of the request, and calls the flow's `begin`.
// - GET `AUTH_PATHS.cloudSignInDraftStart` (`/auth/cloud/drafts/:draftId/start`, action
//   `manage-cloud-connections`): the same for a ConnectionDraft of the Session (keyless-connections
//   design choice 5). The draft's adapter type and Connection_Kind give the purpose: AWS
//   Quick_Connect `setup-aws`, Azure Quick_Connect `setup-azure`, Azure Always_On `verify-azure`.
//   A draft of another Session, an expired one, and an unknown one are a 404.
// - GET `AUTH_PATHS.cloudSignInCallback`: the provider's redirect back. The query's `state` is the
//   pending identifier, looked up within the requesting Session only, so a callback that reaches
//   another Session finds nothing (design choice 10). Calls the flow's `callback` with the query.
// - POST `AUTH_PATHS.cloudSignInChoose`: the same-origin form of a `choose` step, with the fields
//   `pendingId` and `choice`, URL-encoded. The choice must be one that the step offered. Calls the
//   flow's `choose`. A post with `Accept: application/json` comes from the opener (keyless-
//   connections design choice 2): it gets a 204 in place of a page, or a JSON error body where the
//   page would have been an error, and the outcome arrives over the socket.
// - DELETE `ACCESS_ROUTES.cloudIdentity` (`/api/cloud-identities/:connectionId`): disconnects the
//   Session's Cloud_Identity of the Cloud_Connection (Req 3.1, 3.6): the vault deletes the
//   credentials and revokes them where the provider can, a `cloud-identity-disconnected`
//   Audit_Entry is written, and the status is pushed; 204. Where the Session holds no
//   Cloud_Identity of the Cloud_Connection, nothing happens and the answer is 204 as well. An
//   unknown Cloud_Connection is a 404.
//
// Each step of a flow goes through `applyStep`, which returns what the popup gets; the HTTP
// handlers then send it, and the DevicePoller applies the steps of its polls without a reply:
// - `redirect`: the flow's state is kept with the pending Cloud_Sign_In, and the popup gets a 302
//   to the provider (the flow carries the pending identifier as the OAuth `state`).
// - `device`: the flow's state and the approval are kept with the pending Cloud_Sign_In, the
//   DevicePoller starts polling it, the Session's sockets get a `cloud-sign-in-progress` message
//   `{ stage: "approve", userCode, expiresAt }`, and the popup gets a 302 to the verification URL.
// - `choose`: the flow's state and the offered choices are kept. A popup page request gets the
//   form page; a poll and a JSON choice send the sockets a `cloud-sign-in-progress` message
//   `{ stage: "choose", pendingId, choices }` instead, which the opener shows.
// - `connected`: the pending Cloud_Sign_In ends. For a Cloud_Connection, the vault holds the
//   credentials for the Session and the Cloud_Connection (Req 3.2), a `cloud-sign-in` Audit_Entry
//   is written with the Cloud_Identity name, and the Session's sockets get the `cloud-identities`
//   status. For a draft, the result goes into the draft, not the vault: a `setup-aws` or
//   `setup-azure` result keeps the Cloud_Identity and the selection for the save, and a
//   `verify-azure` result keeps only the tenant and subscription that the check read, so its
//   credentials are revoked where the flow can and dropped, and an `azure-ownership-check`
//   Audit_Entry is written. The sockets then get a `cloud-sign-in-result` message (with `draftId`
//   and `selectionLabel` for a draft), and the popup gets the result page, which closes itself.
// - `failed`, a flow that throws, and an expired or unknown pending Cloud_Sign_In: the vault stays
//   unchanged (Req 3.11), the pending Cloud_Sign_In ends, a `cloud-sign-in-failed` Audit_Entry is
//   written with the reason (Req 4.2), or `azure-ownership-check-failed` with the provider's error
//   code for a failed `verify-azure` check, the sockets get a `cloud-sign-in-result` message with
//   the reason and `adminConsentUrl` where the flow gives one, and the popup gets the result page
//   with the reason. A callback or choice whose pending Cloud_Sign_In cannot be found names no
//   Cloud_Connection, so it gets the result page only.
//
// Audit_Entries. These routes write the entries of the events that a request or a poll causes:
// `cloud-sign-in`, `cloud-sign-in-failed`, `cloud-identity-disconnected`, `azure-ownership-check`,
// and `azure-ownership-check-failed`, each with the Session's identity and Role and the client IP
// address of the request, or, for a poll, of the request that started the Cloud_Sign_In. A draft's
// successful `setup-aws` or `setup-azure` sign-in writes no `cloud-sign-in` here: the save that
// connects its Cloud_Identity does. The vault's listener writes only the entry of the event that
// no request causes, `cloud-identity-expired`. An entry that cannot be written is logged by its
// event type only, and the step goes on, as the sign-in routes do.
//
// Reasons. A reason of a provider is shown and recorded with control characters removed and cut to
// 500 characters. A thrown error contributes its code or name only. Nothing here logs a credential,
// a Secret_Reference value, a pending identifier, a device code, a query string, or a reason text.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type CloudConnection,
  type CloudSignInTarget,
  type ConnectionId,
} from "@rackwalk/contract";
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type Clock, SYSTEM_CLOCK, SYSTEM_TIMERS, type Timers } from "../../adapters/runtime.js";
import type { AuditConnection, AuditEvent } from "../../audit/audit-entry.js";
import type { AuditLog } from "../../audit/audit-log.js";
import { describeSecretReference, type SecretResolver } from "../../config/secrets.js";
import type { InventoryService } from "../../inventory/inventory-service.js";
import {
  describeError,
  type HttpErrorStatus,
  httpErrorBody,
  unauthenticatedBody,
} from "../../server/http-errors.js";
import type { AccessDeclaration } from "../decide-access.js";
import { publicOrigin } from "../gate.js";
import { cloudSignInChoosePage, cloudSignInResultPage, sendPage } from "../pages.js";
import type { SessionClients } from "../session-clients.js";
import type { Session, SessionKey } from "../session-store.js";
import type { CloudCredentials } from "./credentials.js";
import { DevicePoller, type DevicePollTarget } from "./device-poller.js";
import type { ConnectionDraft, ConnectionDraftStore } from "./drafts.js";
import {
  type CloudSignInContext,
  type CloudSignInFlow,
  type CloudSignInPurpose,
  type CloudSignInSelection,
  type CloudSignInStep,
  type PendingCloudSignIn,
  PendingCloudSignInStore,
} from "./flow.js";
import type { ResolvedCloudSignInSettings } from "./sign-in-settings.js";
import type { CloudIdentityVault } from "./vault.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The declaration of every Cloud_Identity route but the draft start (design choice 8). */
const CLOUD_IDENTITY_ACCESS: AccessDeclaration = Object.freeze({
  kind: "action",
  action: "use-cloud-identity",
});

/** The declaration of the draft start route: drafts are a part of Cloud_Connection management. */
const DRAFT_START_ACCESS: AccessDeclaration = Object.freeze({
  kind: "action",
  action: "manage-cloud-connections",
});

/** The `cache-control` of every response of these routes. */
export const CLOUD_IDENTITY_CACHE_CONTROL = "no-store";

/** The largest body of the choice form. */
export const CHOOSE_BODY_LIMIT_BYTES = 4 * 1024;

/** The longest reason, in characters, that a failed Cloud_Sign_In shows and records. */
export const CLOUD_SIGN_IN_REASON_MAX_LENGTH = 500;

/** The Cloud_Identity name of a failed ownership check whose flow named none. */
const UNKNOWN_CLOUD_IDENTITY = "unknown";

/** The fixed texts of these routes. */
export const CLOUD_SIGN_IN_TEXTS = Object.freeze({
  noFlow: "This Cloud_Connection offers no cloud sign-in.",
  unknownConnection: "No Cloud_Connection with this identifier exists.",
  expired: "The cloud sign-in request expired or was not started in this Rackwalk Session.",
  noChoice: "The cloud sign-in offers no choice at this step.",
  invalidChoice: "The chosen way to connect is not one that the cloud sign-in offered.",
  noReason: "The provider reported a failed cloud sign-in without a reason.",
  disconnectFailed: "The Cloud_Identity could not be disconnected.",
  unknownDraft: "No connection draft with this identifier exists in this Rackwalk Session.",
  draftGone: "The connection draft expired. Start creating the Cloud_Connection again.",
  draftNeedsNoSignIn: "This connection draft needs no cloud sign-in.",
  draftIncomplete: "The connection draft names no Azure tenant and subscription to check.",
  noSelection: "The cloud sign-in did not say which account or subscription it chose.",
  unexpectedStep: "The cloud sign-in answered a step that this request cannot show.",
} as const);

/** The message of the result page of a connected Cloud_Identity. */
export function connectedMessage(identityName: string): string {
  return `Connected as ${identityName}.`;
}

/** The reason of a flow step that threw, by the error's code or name only. */
export function flowErrorReason(error: unknown): string {
  return `The cloud sign-in failed with the error ${describeError(error)}.`;
}

/**
 * The label of what a draft's Cloud_Sign_In chose, which `cloud-sign-in-result` carries as
 * `selectionLabel`: "<role> in AWS account <id>" or "subscription <id> in tenant <id>". Pure.
 */
export function selectionLabelOf(selection: CloudSignInSelection): string {
  return "accountId" in selection
    ? `${selection.roleName} in AWS account ${selection.accountId}`
    : subscriptionLabel(selection.tenantId, selection.subscriptionId);
}

function subscriptionLabel(tenantId: string, subscriptionId: string): string {
  return `subscription ${subscriptionId} in tenant ${tenantId}`;
}

/**
 * The purpose of a draft's Cloud_Sign_In (keyless-connections design choice 5), or none for a
 * draft that needs no sign-in. Pure.
 */
export function draftPurposeOf(
  draft: Pick<ConnectionDraft, "adapterType" | "connectionKind">,
): DraftPurpose | undefined {
  if (draft.adapterType === "aws" && draft.connectionKind === "quick-connect") return "setup-aws";
  if (draft.adapterType === "azure") {
    if (draft.connectionKind === "quick-connect") return "setup-azure";
    if (draft.connectionKind === "always-on") return "verify-azure";
  }
  return undefined;
}

// C0 controls, DEL, and C1 controls.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to remove them.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * A reason of a provider as the result page shows it and the Audit_Log records it: control
 * characters removed, surrounding whitespace trimmed, and cut to 500 characters (code points). An
 * empty result becomes a fixed text. Pure.
 */
export function cleanCloudSignInReason(text: string): string {
  const cleaned = text.replace(CONTROL_CHARACTERS, "").trim();
  if (cleaned === "") return CLOUD_SIGN_IN_TEXTS.noReason;
  const characters = Array.from(cleaned);
  return characters.length <= CLOUD_SIGN_IN_REASON_MAX_LENGTH
    ? cleaned
    : characters.slice(0, CLOUD_SIGN_IN_REASON_MAX_LENGTH).join("");
}

/**
 * The reason of a Cloud_Sign_In whose secrets cannot be read: it names each unreadable
 * Secret_Reference, never a value (Req 3.12). Pure.
 */
export function unreadableSecretReason(
  errors: readonly { readonly reference: Parameters<typeof describeSecretReference>[0] }[],
): string {
  const names = errors.map(({ reference }) => describeSecretReference(reference));
  return `The cloud sign-in cannot start, because a secret of its settings cannot be read through the Secret_Reference to the ${names.join(", the ")}.`;
}

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

/** The purposes of a draft's Cloud_Sign_In. */
export type DraftPurpose = Exclude<CloudSignInPurpose, "connect">;

/** What the routes keep with a pending Cloud_Sign_In between steps. */
interface RouteFlowState {
  /** The flow's own state. */
  readonly flowState: unknown;
  /** The choice identifiers of a `choose` step; absent after a `redirect` step. */
  readonly choiceIds?: readonly string[];
}

function routeFlowStateOf(pending: PendingCloudSignIn): RouteFlowState {
  // In the `device` stage the store holds the flow's own state, which the DevicePoller reads and
  // replaces as it is.
  if (pending.device !== undefined) return { flowState: pending.flowState };
  const value = pending.flowState as RouteFlowState | undefined;
  return value ?? { flowState: undefined };
}

/** What a Cloud_Sign_In runs for, with its flow (keyless-connections design choice 5). */
type SignInTarget =
  | {
      readonly kind: "connection";
      readonly connection: CloudConnection;
      readonly flow: CloudSignInFlow;
    }
  | {
      readonly kind: "draft";
      readonly draft: ConnectionDraft;
      readonly purpose: DraftPurpose;
      /** The Cloud_Connection as the draft would create it. */
      readonly connection: CloudConnection;
      readonly flow: CloudSignInFlow;
    };

/** The target that a failure names: a Cloud_Connection, possibly without a flow, or a draft. */
type FailTarget =
  | { readonly kind: "connection"; readonly connection: CloudConnection }
  | Extract<SignInTarget, { kind: "draft" }>;

/** Who receives the outcome of a step: a popup page, the opener's JSON post, or nobody (a poll). */
type StepMode = "page" | "json" | "none";

/** What the popup gets for a step; the HTTP handlers send it. */
type PopupAnswer =
  | { readonly kind: "redirect"; readonly url: string }
  | {
      readonly kind: "choose";
      readonly connectionName: string;
      readonly pendingId: string;
      readonly choices: readonly { readonly id: string; readonly label: string }[];
    }
  | {
      readonly kind: "result";
      readonly statusCode: 200 | HttpErrorStatus;
      readonly outcome: "connected" | "failed";
      readonly message: string;
    }
  /** The outcome went to the sockets only. */
  | { readonly kind: "none" };

/** The ConnectionDrafts and the flows that run their sign-ins (keyless-connections design choice 5). */
export interface CloudIdentityRoutesDrafts {
  readonly store: Pick<ConnectionDraftStore, "find" | "complete">;
  /** The flow of an adapter type, for the sign-in of a draft of that type; none where it has none. */
  readonly flowFor: (adapterType: CloudConnection["adapterType"]) => CloudSignInFlow | undefined;
}

/** The collaborators of the Cloud_Identity routes, each narrowed to what the routes call. */
export interface CloudIdentityRoutesOptions {
  /** The Cloud_Connections with their flows and resolved Cloud_Sign_In settings. */
  readonly connections: Pick<
    InventoryService,
    "connection" | "cloudSignInFlow" | "cloudSignInSettings"
  >;
  /** Reads the Cloud_Sign_In secrets while the Inventory_Service holds none (Req 3.12). */
  readonly secrets: Pick<SecretResolver, "resolveAll">;
  /** The Cloud_Identity vault. */
  readonly vault: Pick<CloudIdentityVault, "connect" | "disconnect" | "status">;
  /** The State_Sync sockets of each Session, for the session messages (Req 3.9, 3.11). */
  readonly sessionClients: Pick<SessionClients, "send">;
  /** The Audit_Log, for the Cloud_Identity entries (Req 4.2). */
  readonly audit: Pick<AuditLog, "write">;
  /** `server.publicUrl`, the origin of the callback URL. */
  readonly publicUrl: string;
  /** The time of each step; the system clock by default. */
  readonly clock?: Clock;
  /** The timers of the DevicePoller; the system timers by default. */
  readonly timers?: Timers;
  /**
   * The pending Cloud_Sign_Ins; a new store by default. The composition root passes its own, so
   * the end of a Session can drop the Session's pending Cloud_Sign_Ins (`endSession`).
   */
  readonly pendingSignIns?: PendingCloudSignInStore;
  /** The ConnectionDrafts; without them the draft start route finds no draft. */
  readonly drafts?: CloudIdentityRoutesDrafts;
}

/** What the routes hand back to the composition root. */
export interface CloudIdentityRoutes {
  /** Polls the pending Cloud_Sign_Ins in the `device` stage; stopped when `app` closes. */
  readonly devicePoller: DevicePoller;
}

/** A Cloud_Connection that the routes found, with its flow. */
interface FoundConnection {
  readonly connection: CloudConnection;
  readonly flow: CloudSignInFlow | null;
}

/** What the DevicePoller's callbacks need of a pending Cloud_Sign_In that it polls. */
interface PolledSignIn {
  readonly session: Session;
  target: SignInTarget;
}

/**
 * Registers the Cloud_Identity routes on `app` (file header). The access gate must be registered
 * on `app` first.
 *
 * @throws RangeError when `publicUrl` is no `http` or `https` URL.
 */
export async function registerCloudIdentityRoutes(
  app: FastifyInstance,
  options: CloudIdentityRoutesOptions,
): Promise<CloudIdentityRoutes> {
  const origin = publicOrigin(options.publicUrl);
  const callbackUrl = new URL(AUTH_PATHS.cloudSignInCallback, origin).href;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const timers = options.timers ?? SYSTEM_TIMERS;
  const pendingSignIns = options.pendingSignIns ?? new PendingCloudSignInStore({ clock });
  const { connections, secrets, vault, sessionClients, audit, drafts } = options;
  /** The Session and target of each pending Cloud_Sign_In that the DevicePoller polls. */
  const polled = new Map<string, PolledSignIn>();

  function findConnection(connectionId: string): FoundConnection | undefined {
    const id = connectionId as ConnectionId;
    const runtime = connections.connection(id);
    if (runtime === undefined) return undefined;
    return { connection: runtime.connection, flow: connections.cloudSignInFlow(id) ?? null };
  }

  /** Writes an Audit_Entry; a failed write is logged by its event type and the step goes on. */
  async function record(log: FastifyBaseLogger, event: AuditEvent): Promise<void> {
    let ok = false;
    try {
      ok = (await audit.write(event)).ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      log.warn(
        { eventType: event.type },
        "An Audit_Entry of a Cloud_Identity could not be written.",
      );
    }
  }

  function sessionPart(session: Session, clientIp: string | null) {
    return { user: session.identity, role: session.role, clientIp } as const;
  }

  function auditConnection(connection: CloudConnection): AuditConnection {
    return { id: connection.id, name: connection.name };
  }

  function messageTarget(target: FailTarget): CloudSignInTarget {
    return target.kind === "draft"
      ? { draftId: target.draft.draftId }
      : { connectionId: target.connection.id };
  }

  function pushStatus(session: Session): void {
    sessionClients.send(session.key, {
      type: CLOUD_IDENTITIES_MESSAGE_TYPE,
      identities: vault.status(session.key),
    });
  }

  /** Revokes credentials that nothing keeps, where the flow can; never rejects, never waits. */
  function discard(log: FastifyBaseLogger, flow: CloudSignInFlow, credentials: CloudCredentials) {
    void Promise.resolve()
      .then(() => flow.revoke?.(credentials))
      .catch((error: unknown) => {
        log.warn(
          { error: describeError(error) },
          "A Cloud_Identity of a connection draft could not be revoked.",
        );
      });
  }

  /** The Cloud_Sign_In settings with their secrets resolved, or the reason they are not. */
  async function settingsOf(
    connection: CloudConnection,
  ): Promise<
    | { readonly ok: true; readonly settings: ResolvedCloudSignInSettings }
    | { readonly ok: false; readonly reason: string }
  > {
    const held = connections.cloudSignInSettings(connection.id);
    if (held !== undefined) return { ok: true, settings: held };
    const configured = connection.cloudSignIn;
    const resolved = await secrets.resolveAll(
      configured?.credentials ?? {},
      "Cloud_Sign_In credential",
    );
    if (!resolved.ok) return { ok: false, reason: unreadableSecretReason(resolved.errors) };
    return {
      ok: true,
      settings: { options: { ...configured?.options }, credentials: resolved.values },
    };
  }

  /** Runs one step of a flow, turning a thrown error into a failed step. */
  async function runStep(run: () => Promise<CloudSignInStep>): Promise<CloudSignInStep> {
    try {
      return await run();
    } catch (error) {
      return { kind: "failed", reason: flowErrorReason(error) };
    }
  }

  /** A failed Cloud_Sign_In of a known target (file header). */
  async function failStep(
    log: FastifyBaseLogger,
    session: Session,
    target: FailTarget,
    reason: string,
    clientIp: string | null,
    extra: {
      readonly statusCode?: HttpErrorStatus;
      readonly adminConsentUrl?: string;
      readonly errorCode?: string;
      readonly identityName?: string;
    } = {},
  ): Promise<PopupAnswer> {
    if (
      target.kind === "draft" &&
      target.purpose === "verify-azure" &&
      extra.errorCode !== undefined
    ) {
      await record(log, {
        type: "azure-ownership-check-failed",
        ...sessionPart(session, clientIp),
        connection: auditConnection(target.connection),
        cloudIdentity: extra.identityName ?? UNKNOWN_CLOUD_IDENTITY,
        errorCode: extra.errorCode,
      });
    } else {
      await record(log, {
        type: "cloud-sign-in-failed",
        ...sessionPart(session, clientIp),
        connection: auditConnection(target.connection),
        reason,
      });
    }
    sessionClients.send(session.key, {
      type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
      ...messageTarget(target),
      outcome: "failed",
      reason,
      ...(extra.adminConsentUrl === undefined ? {} : { adminConsentUrl: extra.adminConsentUrl }),
    });
    return {
      kind: "result",
      statusCode: extra.statusCode ?? 200,
      outcome: "failed",
      message: reason,
    };
  }

  /** The `connected` step of a draft's Cloud_Sign_In: the result goes into the draft. */
  async function completeDraft(
    log: FastifyBaseLogger,
    session: Session,
    target: Extract<SignInTarget, { kind: "draft" }>,
    step: Extract<CloudSignInStep, { kind: "connected" }>,
    clientIp: string | null,
  ): Promise<PopupAnswer> {
    const { draft, purpose, flow } = target;
    const store = drafts?.store;
    let label: string;
    if (purpose === "verify-azure") {
      // The ownership check needs the sign-in once; the draft keeps no credential of it.
      discard(log, flow, step.credentials);
      const { tenantId, subscriptionId } = draft;
      if (tenantId === undefined || subscriptionId === undefined) {
        return failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.draftIncomplete, clientIp);
      }
      const done = store?.complete(session.key, draft.draftId, {
        kind: "ownership",
        tenantId,
        subscriptionId,
        identityName: step.identityName,
      });
      if (done === undefined) {
        return failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.draftGone, clientIp);
      }
      await record(log, {
        type: "azure-ownership-check",
        ...sessionPart(session, clientIp),
        connection: auditConnection(target.connection),
        cloudIdentity: step.identityName,
      });
      label = subscriptionLabel(tenantId, subscriptionId);
    } else {
      const selection = step.selection;
      const fits =
        selection !== undefined && "accountId" in selection === (purpose === "setup-aws");
      if (!fits) {
        discard(log, flow, step.credentials);
        return failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.noSelection, clientIp);
      }
      const done = store?.complete(session.key, draft.draftId, {
        kind: "setup",
        identity: {
          identityName: step.identityName,
          credentials: step.credentials,
          ...(step.expiresAt === undefined ? {} : { expiresAt: step.expiresAt }),
          renewable: step.renewable,
        },
        selection,
      });
      if (done === undefined) {
        discard(log, flow, step.credentials);
        return failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.draftGone, clientIp);
      }
      label = selectionLabelOf(selection);
    }
    sessionClients.send(session.key, {
      type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
      draftId: draft.draftId,
      outcome: "connected",
      selectionLabel: label,
    });
    return {
      kind: "result",
      statusCode: 200,
      outcome: "connected",
      message: connectedMessage(step.identityName),
    };
  }

  /**
   * Applies the step of a flow for a pending Cloud_Sign_In (file header) and returns what the popup
   * gets. `mode` says who receives the outcome: the popup's page request, the opener's JSON post,
   * or nobody, for a step of the DevicePoller.
   */
  async function applyStep(
    session: Session,
    target: SignInTarget,
    pending: PendingCloudSignIn,
    step: CloudSignInStep,
    clientIp: string | null,
    mode: StepMode,
    log: FastifyBaseLogger,
  ): Promise<PopupAnswer> {
    const expired = () =>
      failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.expired, clientIp, { statusCode: 400 });
    switch (step.kind) {
      case "redirect": {
        if (mode !== "page") {
          pendingSignIns.take(session.key, pending.id);
          return failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.unexpectedStep, clientIp);
        }
        const kept: RouteFlowState = { flowState: step.flowState };
        if (!pendingSignIns.update(session.key, pending.id, kept)) return expired();
        return { kind: "redirect", url: step.url };
      }
      case "device": {
        const device = {
          userCode: step.userCode,
          intervalMs: step.intervalMs,
          expiresAt: step.expiresAt,
        };
        if (!pendingSignIns.update(session.key, pending.id, step.flowState, device)) {
          return expired();
        }
        polled.set(pending.id, { session, target });
        if (!devicePoller.start(session.key, pending.id)) {
          polled.delete(pending.id);
          pendingSignIns.take(session.key, pending.id);
          return expired();
        }
        sessionClients.send(session.key, {
          type: CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
          ...messageTarget(target),
          stage: "approve",
          userCode: step.userCode,
          expiresAt: step.expiresAt,
        });
        return mode === "page" ? { kind: "redirect", url: step.url } : { kind: "none" };
      }
      case "choose": {
        if (step.choices.length === 0) {
          pendingSignIns.take(session.key, pending.id);
          return failStep(log, session, target, CLOUD_SIGN_IN_TEXTS.noChoice, clientIp);
        }
        const kept: RouteFlowState = {
          flowState: step.flowState,
          choiceIds: step.choices.map(({ id }) => id),
        };
        if (!pendingSignIns.update(session.key, pending.id, kept)) return expired();
        if (mode === "page") {
          return {
            kind: "choose",
            connectionName: target.connection.name,
            pendingId: pending.id,
            choices: step.choices,
          };
        }
        sessionClients.send(session.key, {
          type: CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
          ...messageTarget(target),
          stage: "choose",
          pendingId: pending.id,
          choices: step.choices.map(({ id, label }) => ({ id, label })),
        });
        return { kind: "none" };
      }
      case "connected": {
        pendingSignIns.take(session.key, pending.id);
        if (target.kind === "draft") return completeDraft(log, session, target, step, clientIp);
        const { connection } = target;
        vault.connect(session.key, session.userId, connection.id, step, clock.now());
        await record(log, {
          type: "cloud-sign-in",
          ...sessionPart(session, clientIp),
          connection: auditConnection(connection),
          cloudIdentity: step.identityName,
        });
        pushStatus(session);
        sessionClients.send(session.key, {
          type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
          connectionId: connection.id,
          outcome: "connected",
        });
        return {
          kind: "result",
          statusCode: 200,
          outcome: "connected",
          message: connectedMessage(step.identityName),
        };
      }
      case "failed":
        pendingSignIns.take(session.key, pending.id);
        return failStep(log, session, target, cleanCloudSignInReason(step.reason), clientIp, {
          ...(step.adminConsentUrl === undefined ? {} : { adminConsentUrl: step.adminConsentUrl }),
          ...(step.errorCode === undefined ? {} : { errorCode: step.errorCode }),
          ...(step.identityName === undefined ? {} : { identityName: step.identityName }),
        });
    }
  }

  /** Sends what the popup gets, or, for the opener's JSON post, a 204 or a JSON error body. */
  function sendAnswer(reply: FastifyReply, answer: PopupAnswer, json: boolean): void {
    if (json) {
      if (answer.kind === "result" && answer.statusCode !== 200) {
        reply
          .code(answer.statusCode)
          .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
          .send(httpErrorBody(answer.statusCode, answer.message));
        return;
      }
      reply.code(204).header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL).send();
      return;
    }
    switch (answer.kind) {
      case "redirect":
        reply
          .code(302)
          .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
          .header("referrer-policy", "no-referrer")
          .header("location", answer.url)
          .send();
        return;
      case "choose":
        sendPage(
          reply,
          200,
          cloudSignInChoosePage({
            connectionName: answer.connectionName,
            pendingId: answer.pendingId,
            choices: answer.choices,
          }),
        );
        return;
      case "result":
        sendPage(
          reply,
          answer.statusCode,
          cloudSignInResultPage({ outcome: answer.outcome, message: answer.message }),
        );
        return;
      case "none":
        reply.code(204).header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL).send();
        return;
    }
  }

  /** A result answer without a target, for a request that names nothing the Session holds. */
  function bare(statusCode: HttpErrorStatus, message: string): PopupAnswer {
    return { kind: "result", statusCode, outcome: "failed", message };
  }

  /** The Cloud_Connection as a draft would create it, for the flow's context. */
  function draftConnection(draft: ConnectionDraft): CloudConnection {
    const options: Record<string, string> = {};
    for (const name of ["region", "issuerUrl", "tenantId", "subscriptionId"] as const) {
      const value = draft[name];
      if (value !== undefined) options[name] = value;
    }
    return {
      id: draft.connectionId,
      name: draft.name,
      adapterType: draft.adapterType,
      credentials: {},
      capabilityRemovals: [],
      excludedResourceTypes: [],
      cloudSignIn: { options, credentials: {} },
      connectionKind: draft.connectionKind,
    };
  }

  /** The target of a draft of the Session, or the answer where it has none. */
  function draftTarget(
    session: Session,
    draftId: string,
  ): { readonly target: SignInTarget } | { readonly answer: PopupAnswer } {
    const draft = drafts?.store.find(session.key, draftId);
    if (draft === undefined) return { answer: bare(404, CLOUD_SIGN_IN_TEXTS.unknownDraft) };
    const connection = draftConnection(draft);
    const purpose = draftPurposeOf(draft);
    const flow = drafts?.flowFor(draft.adapterType);
    if (purpose === undefined || flow === undefined) {
      return {
        answer: bare(
          400,
          purpose === undefined
            ? CLOUD_SIGN_IN_TEXTS.draftNeedsNoSignIn
            : CLOUD_SIGN_IN_TEXTS.noFlow,
        ),
      };
    }
    return { target: { kind: "draft", draft, purpose, connection, flow } };
  }

  /** The context of a flow step. */
  function contextOf(
    session: Session,
    target: SignInTarget,
    settings: ResolvedCloudSignInSettings,
    pending: PendingCloudSignIn,
  ): CloudSignInContext {
    return {
      purpose: target.kind === "draft" ? target.purpose : "connect",
      ...(target.kind === "draft" ? { draft: target.draft } : {}),
      connection: target.connection,
      settings,
      user: session.identity,
      groups: session.groups,
      pendingId: pending.id,
      callbackUrl,
    };
  }

  /** The settings of a target: a Cloud_Connection's resolved ones, or a draft's options. */
  async function targetSettings(
    target: SignInTarget,
  ): Promise<
    | { readonly ok: true; readonly settings: ResolvedCloudSignInSettings }
    | { readonly ok: false; readonly reason: string }
  > {
    if (target.kind === "connection") return settingsOf(target.connection);
    return {
      ok: true,
      settings: { options: { ...target.connection.cloudSignIn?.options }, credentials: {} },
    };
  }

  /**
   * The target, flow, and step context of the Session's pending Cloud_Sign_In, or what the popup
   * gets where it cannot go on.
   */
  async function resumePending(
    log: FastifyBaseLogger,
    session: Session,
    pending: PendingCloudSignIn,
    clientIp: string | null,
  ): Promise<
    | { readonly target: SignInTarget; readonly context: CloudSignInContext }
    | { readonly answer: PopupAnswer }
  > {
    let target: SignInTarget;
    if (pending.target.kind === "draft") {
      const found = draftTarget(session, pending.target.draftId);
      if ("answer" in found) {
        pendingSignIns.take(session.key, pending.id);
        return { answer: bare(400, CLOUD_SIGN_IN_TEXTS.draftGone) };
      }
      target = found.target;
    } else {
      const found = findConnection(pending.connectionId);
      if (found === undefined) {
        pendingSignIns.take(session.key, pending.id);
        return { answer: bare(404, CLOUD_SIGN_IN_TEXTS.unknownConnection) };
      }
      if (found.flow === null) {
        pendingSignIns.take(session.key, pending.id);
        const noFlowTarget: FailTarget = { kind: "connection", connection: found.connection };
        return {
          answer: await failStep(log, session, noFlowTarget, CLOUD_SIGN_IN_TEXTS.noFlow, clientIp),
        };
      }
      target = { kind: "connection", connection: found.connection, flow: found.flow };
    }
    const settings = await targetSettings(target);
    if (!settings.ok) {
      pendingSignIns.take(session.key, pending.id);
      return { answer: await failStep(log, session, target, settings.reason, clientIp) };
    }
    return { target, context: contextOf(session, target, settings.settings, pending) };
  }

  // The DevicePoller applies the steps of its polls through `applyStep`, without a reply.
  const devicePoller = new DevicePoller({
    clock,
    timers,
    pendingSignIns,
    prepare: async (sessionKey: SessionKey, pending): Promise<DevicePollTarget | undefined> => {
      const entry = polled.get(pending.id);
      if (entry === undefined || entry.session.key !== sessionKey) return undefined;
      const resumed = await resumePending(
        app.log,
        entry.session,
        pending,
        pending.clientIp ?? null,
      );
      if ("answer" in resumed) {
        polled.delete(pending.id);
        return undefined;
      }
      entry.target = resumed.target;
      return { flow: resumed.target.flow, ctx: resumed.context };
    },
    applyStep: async (sessionKey, pending, step) => {
      const entry = polled.get(pending.id);
      polled.delete(pending.id);
      if (entry === undefined || entry.session.key !== sessionKey) return;
      await applyStep(
        entry.session,
        entry.target,
        pending,
        step,
        pending.clientIp ?? null,
        "none",
        app.log,
      );
    },
    onError: (error) => {
      app.log.warn({ error: describeError(error) }, "A cloud sign-in poll failed.");
    },
  });
  app.addHook("onClose", async () => {
    devicePoller.stopAll();
    polled.clear();
  });

  /** Forgets the polled sign-ins that the DevicePoller no longer polls. */
  function sweepPolled(): void {
    for (const pendingId of polled.keys()) {
      if (!devicePoller.isPolling(pendingId)) polled.delete(pendingId);
    }
  }

  /** Opens a pending Cloud_Sign_In of the target and answers the flow's `begin`. */
  async function begin(request: FastifyRequest, session: Session, target: SignInTarget) {
    sweepPolled();
    const settings = await targetSettings(target);
    if (!settings.ok) {
      return failStep(request.log, session, target, settings.reason, request.ip);
    }
    const pending = pendingSignIns.open(session.key, target.connection.id, {
      clientIp: request.ip,
      ...(target.kind === "draft" ? { draftId: target.draft.draftId } : {}),
    });
    const context = contextOf(session, target, settings.settings, pending);
    const step = await runStep(() => target.flow.begin(context));
    return applyStep(session, target, pending, step, request.ip, "page", request.log);
  }

  app.get(
    AUTH_PATHS.cloudSignInStart,
    { config: { access: CLOUD_IDENTITY_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const connectionId = stringParam(request.params, "connectionId");
      const found = connectionId === undefined ? undefined : findConnection(connectionId);
      if (found === undefined) {
        sendAnswer(reply, bare(404, CLOUD_SIGN_IN_TEXTS.unknownConnection), false);
        return reply;
      }
      const { connection, flow } = found;
      if (flow === null) {
        const noFlowTarget: FailTarget = { kind: "connection", connection };
        sendAnswer(
          reply,
          await failStep(
            request.log,
            session,
            noFlowTarget,
            CLOUD_SIGN_IN_TEXTS.noFlow,
            request.ip,
          ),
          false,
        );
        return reply;
      }
      sendAnswer(
        reply,
        await begin(request, session, { kind: "connection", connection, flow }),
        false,
      );
      return reply;
    },
  );

  app.get(
    AUTH_PATHS.cloudSignInDraftStart,
    { config: { access: DRAFT_START_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const draftId = stringParam(request.params, "draftId");
      const found =
        draftId === undefined
          ? { answer: bare(404, CLOUD_SIGN_IN_TEXTS.unknownDraft) }
          : draftTarget(session, draftId);
      if ("answer" in found) {
        sendAnswer(reply, found.answer, false);
        return reply;
      }
      sendAnswer(reply, await begin(request, session, found.target), false);
      return reply;
    },
  );

  /** The Session's pending Cloud_Sign_In `pendingId`, or none. */
  function findPending(
    session: Session,
    pendingId: string | undefined,
  ): PendingCloudSignIn | undefined {
    return pendingId === undefined || pendingId === ""
      ? undefined
      : pendingSignIns.find(session.key, pendingId);
  }

  app.get(
    AUTH_PATHS.cloudSignInCallback,
    { config: { access: CLOUD_IDENTITY_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const query = new URL(request.url, origin).searchParams;
      const states = query.getAll("state");
      const pending = findPending(session, states.length === 1 ? states[0] : undefined);
      if (pending === undefined) {
        sendAnswer(reply, bare(400, CLOUD_SIGN_IN_TEXTS.expired), false);
        return reply;
      }
      const resumed = await resumePending(request.log, session, pending, request.ip);
      if ("answer" in resumed) {
        sendAnswer(reply, resumed.answer, false);
        return reply;
      }
      const { target, context } = resumed;
      // A callback ends any polling of the pending Cloud_Sign_In: the flow takes over from here.
      devicePoller.stop(pending.id);
      polled.delete(pending.id);
      const { flowState } = routeFlowStateOf(pending);
      const step = await runStep(() => target.flow.callback(context, flowState, query));
      sendAnswer(
        reply,
        await applyStep(session, target, pending, step, request.ip, "page", request.log),
        false,
      );
      return reply;
    },
  );

  // The choice form is URL-encoded, which Fastify does not parse by default; the parser is
  // registered in a scope of its own, so it applies to this route only. The gate's hooks, on the
  // root instance, apply in the scope too.
  await app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string", bodyLimit: CHOOSE_BODY_LIMIT_BYTES },
      (_request, body, done) => {
        done(null, new URLSearchParams(typeof body === "string" ? body : body.toString("utf8")));
      },
    );
    scope.post(
      AUTH_PATHS.cloudSignInChoose,
      {
        config: { access: CLOUD_IDENTITY_ACCESS },
        bodyLimit: CHOOSE_BODY_LIMIT_BYTES,
        errorHandler: (error, request, reply) => {
          const statusCode = (error as { statusCode?: unknown }).statusCode;
          const clientError =
            typeof statusCode === "number" && statusCode >= 400 && statusCode < 500;
          if (!clientError) {
            request.log.error({ error: describeError(error) }, "The cloud sign-in choice failed.");
          }
          return sendPage(
            reply,
            clientError ? 400 : 500,
            cloudSignInResultPage({ outcome: "failed", message: CLOUD_SIGN_IN_TEXTS.expired }),
          );
        },
      },
      async (request, reply) => {
        const session = request.session;
        if (session === undefined) return unauthenticated(reply);
        const json = acceptsJson(request);
        const mode: StepMode = json ? "json" : "page";
        const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
        const pending = findPending(session, singleFormValue(form, "pendingId"));
        if (pending === undefined) {
          sendAnswer(reply, bare(400, CLOUD_SIGN_IN_TEXTS.expired), json);
          return reply;
        }
        const resumed = await resumePending(request.log, session, pending, request.ip);
        if ("answer" in resumed) {
          sendAnswer(reply, resumed.answer, json);
          return reply;
        }
        const { target, context } = resumed;
        const kept = routeFlowStateOf(pending);
        const choose = target.flow.choose?.bind(target.flow);
        if (choose === undefined || kept.choiceIds === undefined) {
          pendingSignIns.take(session.key, pending.id);
          const answer = await failStep(
            request.log,
            session,
            target,
            CLOUD_SIGN_IN_TEXTS.noChoice,
            request.ip,
          );
          sendAnswer(reply, answer, json);
          return reply;
        }
        const choice = singleFormValue(form, "choice");
        if (choice === undefined || !kept.choiceIds.includes(choice)) {
          pendingSignIns.take(session.key, pending.id);
          const answer = await failStep(
            request.log,
            session,
            target,
            CLOUD_SIGN_IN_TEXTS.invalidChoice,
            request.ip,
            { statusCode: 400 },
          );
          sendAnswer(reply, answer, json);
          return reply;
        }
        const step = await runStep(() => choose(context, kept.flowState, choice));
        sendAnswer(
          reply,
          await applyStep(session, target, pending, step, request.ip, mode, request.log),
          json,
        );
        return reply;
      },
    );
  });

  app.delete(
    ACCESS_ROUTES.cloudIdentity,
    { config: { access: CLOUD_IDENTITY_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const connectionId = stringParam(request.params, "connectionId");
      const found = connectionId === undefined ? undefined : findConnection(connectionId);
      if (found === undefined) {
        return reply
          .code(404)
          .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
          .send(httpErrorBody(404, CLOUD_SIGN_IN_TEXTS.unknownConnection));
      }
      const { connection } = found;
      const current = vault
        .status(session.key)
        .find((status) => status.connectionId === connection.id);
      if (current === undefined || current.state === "none") {
        return reply.code(204).header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL).send();
      }
      try {
        await vault.disconnect(session.key, connection.id);
      } catch (error) {
        request.log.error(
          { error: describeError(error) },
          "A Cloud_Identity could not be disconnected.",
        );
        return reply
          .code(500)
          .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
          .send(httpErrorBody(500, CLOUD_SIGN_IN_TEXTS.disconnectFailed));
      }
      await record(request.log, {
        type: "cloud-identity-disconnected",
        ...sessionPart(session, request.ip),
        connection: auditConnection(connection),
        ...(current.identityName === undefined ? {} : { cloudIdentity: current.identityName }),
      });
      pushStatus(session);
      return reply.code(204).header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL).send();
    },
  );

  return { devicePoller };
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** A string route parameter, or undefined. */
function stringParam(params: unknown, name: string): string | undefined {
  if (typeof params !== "object" || params === null) return undefined;
  const value = (params as Record<string, unknown>)[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The value of a form field that appears exactly once, else undefined. */
function singleFormValue(form: URLSearchParams, name: string): string | undefined {
  const values = form.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

/** Whether a choice post comes from the opener, which takes JSON (design choice 2). */
function acceptsJson(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === "string" && /(^|[\s,])application\/json(\s*(;|,|$))/i.test(accept);
}

function unauthenticated(reply: FastifyReply): FastifyReply {
  return reply
    .code(401)
    .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
    .send(unauthenticatedBody());
}
