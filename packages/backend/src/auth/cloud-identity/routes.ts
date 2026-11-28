// The Cloud_Identity routes (access-and-audit design.md, "Cloud_Sign_In flow", design choices 10
// and 11, and "CloudSignInFlow, the vault, and the Cloud_Identity routes"; Req 3.1, 3.2, 3.3, 3.6,
// 3.11, 3.12, 4.2).
//
// `registerCloudIdentityRoutes` adds four routes to a Fastify instance on which the access gate
// (../gate.ts) is already registered. Every route declares
// `{ kind: "action", action: "use-cloud-identity" }`, which the Permission_Matrix permits for every
// Role (Req 2.4), so the gate answers a request without a Session with a 401 before a handler runs.
// - GET `AUTH_PATHS.cloudSignInStart` (`/auth/cloud/:connectionId/start`): the first page of the
//   Cloud_Sign_In popup. For a Cloud_Connection without a flow, the result page "This
//   Cloud_Connection offers no cloud sign-in.". Otherwise it takes the Cloud_Sign_In settings with
//   their secrets resolved (Req 3.12): those that the Inventory_Service holds, or, while it holds
//   none, those that the SecretResolver reads now; an unreadable secret fails the Cloud_Sign_In
//   with a reason that names its Secret_Reference only. It then opens a pending Cloud_Sign_In of
//   the Session and calls the flow's `begin`.
// - GET `AUTH_PATHS.cloudSignInCallback`: the provider's redirect back. The query's `state` is the
//   pending identifier, looked up within the requesting Session only, so a callback that reaches
//   another Session finds nothing (design choice 10). Calls the flow's `callback` with the query.
// - POST `AUTH_PATHS.cloudSignInChoose`: the same-origin form of a `choose` step, with the fields
//   `pendingId` and `choice`, URL-encoded. The choice must be one that the step offered. Calls the
//   flow's `choose`.
// - DELETE `ACCESS_ROUTES.cloudIdentity` (`/api/cloud-identities/:connectionId`): disconnects the
//   Session's Cloud_Identity of the Cloud_Connection (Req 3.1, 3.6): the vault deletes the
//   credentials and revokes them where the provider can, a `cloud-identity-disconnected`
//   Audit_Entry is written, and the status is pushed; 204. Where the Session holds no
//   Cloud_Identity of the Cloud_Connection, nothing happens and the answer is 204 as well. An
//   unknown Cloud_Connection is a 404.
//
// Each step of a flow is acted on alike:
// - `redirect`: the flow's state is kept with the pending Cloud_Sign_In, and the popup gets a 302
//   to the provider (the flow carries the pending identifier as the OAuth `state`).
// - `choose`: the flow's state and the offered choices are kept, and the popup gets the form page.
// - `connected`: the pending Cloud_Sign_In ends, the vault holds the credentials for the Session
//   and the Cloud_Connection (Req 3.2), a `cloud-sign-in` Audit_Entry is written with the
//   Cloud_Identity name, the Session's sockets get the `cloud-identities` status and a
//   `cloud-sign-in-result` message, and the popup gets the result page, which closes itself.
// - `failed`, a flow that throws, and an expired or unknown pending Cloud_Sign_In: the vault stays
//   unchanged (Req 3.11), the pending Cloud_Sign_In ends, a `cloud-sign-in-failed` Audit_Entry is
//   written with the reason (Req 4.2), the sockets get a `cloud-sign-in-result` message with the
//   reason, and the popup gets the result page with the reason. A callback or choice whose pending
//   Cloud_Sign_In cannot be found names no Cloud_Connection, so it gets the result page only.
//
// Audit_Entries. These routes write the entries of the events that a request causes: `cloud-sign-in`,
// `cloud-sign-in-failed`, and `cloud-identity-disconnected`, each with the requesting Session's
// identity, Role, and client IP address. The vault's listener (wired in task 9.1) writes only the
// entry of the event that no request causes, `cloud-identity-expired`; it must not write entries for
// the vault's `connected` notices or `removed` notices, which these routes and the Session end
// already record. An entry that cannot be written is logged by its event type only, and the step
// goes on, as the sign-in routes do.
//
// Reasons. A reason of a provider is shown and recorded with control characters removed and cut to
// 500 characters. A thrown error contributes its code or name only. Nothing here logs a credential,
// a Secret_Reference value, a pending identifier, a query string, or a reason text.
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type CloudConnection,
  type ConnectionId,
} from "@rackwalk/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type Clock, SYSTEM_CLOCK } from "../../adapters/runtime.js";
import type { AuditConnection, AuditEvent } from "../../audit/audit-entry.js";
import type { AuditLog } from "../../audit/audit-log.js";
import { describeSecretReference, type SecretResolver } from "../../config/secrets.js";
import type { InventoryService } from "../../inventory/inventory-service.js";
import { describeError, httpErrorBody, unauthenticatedBody } from "../../server/http-errors.js";
import type { AccessDeclaration } from "../decide-access.js";
import { publicOrigin } from "../gate.js";
import { cloudSignInChoosePage, cloudSignInResultPage, sendPage } from "../pages.js";
import type { SessionClients } from "../session-clients.js";
import type { Session } from "../session-store.js";
import {
  type CloudSignInContext,
  type CloudSignInFlow,
  type CloudSignInStep,
  type PendingCloudSignIn,
  PendingCloudSignInStore,
} from "./flow.js";
import type { ResolvedCloudSignInSettings } from "./sign-in-settings.js";
import type { CloudIdentityVault } from "./vault.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The declaration of every Cloud_Identity route (design choice 8). */
const CLOUD_IDENTITY_ACCESS: AccessDeclaration = Object.freeze({
  kind: "action",
  action: "use-cloud-identity",
});

/** The `cache-control` of every response of these routes. */
export const CLOUD_IDENTITY_CACHE_CONTROL = "no-store";

/** The largest body of the choice form. */
export const CHOOSE_BODY_LIMIT_BYTES = 4 * 1024;

/** The longest reason, in characters, that a failed Cloud_Sign_In shows and records. */
export const CLOUD_SIGN_IN_REASON_MAX_LENGTH = 500;

/** The fixed texts of these routes. */
export const CLOUD_SIGN_IN_TEXTS = Object.freeze({
  noFlow: "This Cloud_Connection offers no cloud sign-in.",
  unknownConnection: "No Cloud_Connection with this identifier exists.",
  expired: "The cloud sign-in request expired or was not started in this Rackwalk Session.",
  noChoice: "The cloud sign-in offers no choice at this step.",
  invalidChoice: "The chosen way to connect is not one that the cloud sign-in offered.",
  noReason: "The provider reported a failed cloud sign-in without a reason.",
  disconnectFailed: "The Cloud_Identity could not be disconnected.",
} as const);

/** The message of the result page of a connected Cloud_Identity. */
export function connectedMessage(identityName: string): string {
  return `Connected as ${identityName}.`;
}

/** The reason of a flow step that threw, by the error's code or name only. */
export function flowErrorReason(error: unknown): string {
  return `The cloud sign-in failed with the error ${describeError(error)}.`;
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

/** What the routes keep with a pending Cloud_Sign_In between steps. */
interface RouteFlowState {
  /** The flow's own state. */
  readonly flowState: unknown;
  /** The choice identifiers of a `choose` step; absent after a `redirect` step. */
  readonly choiceIds?: readonly string[];
}

function routeFlowStateOf(pending: PendingCloudSignIn): RouteFlowState {
  const value = pending.flowState as RouteFlowState | undefined;
  return value ?? { flowState: undefined };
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
  /**
   * The pending Cloud_Sign_Ins; a new store by default. The composition root passes its own, so
   * the end of a Session can drop the Session's pending Cloud_Sign_Ins (`endSession`).
   */
  readonly pendingSignIns?: PendingCloudSignInStore;
}

/** A Cloud_Connection that the routes found, with its flow. */
interface FoundConnection {
  readonly connection: CloudConnection;
  readonly flow: CloudSignInFlow | null;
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
): Promise<void> {
  const origin = publicOrigin(options.publicUrl);
  const callbackUrl = new URL(AUTH_PATHS.cloudSignInCallback, origin).href;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const pendingSignIns = options.pendingSignIns ?? new PendingCloudSignInStore({ clock });
  const { connections, secrets, vault, sessionClients, audit } = options;

  function findConnection(connectionId: string): FoundConnection | undefined {
    const id = connectionId as ConnectionId;
    const runtime = connections.connection(id);
    if (runtime === undefined) return undefined;
    return { connection: runtime.connection, flow: connections.cloudSignInFlow(id) ?? null };
  }

  /** Writes an Audit_Entry; a failed write is logged by its event type and the step goes on. */
  async function record(request: FastifyRequest, event: AuditEvent): Promise<void> {
    let ok = false;
    try {
      ok = (await audit.write(event)).ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      request.log.warn(
        { eventType: event.type },
        "An Audit_Entry of a Cloud_Identity could not be written.",
      );
    }
  }

  function sessionPart(request: FastifyRequest, session: Session) {
    return { user: session.identity, role: session.role, clientIp: request.ip } as const;
  }

  function auditConnection(connection: CloudConnection): AuditConnection {
    return { id: connection.id, name: connection.name };
  }

  function pushStatus(session: Session): void {
    sessionClients.send(session.key, {
      type: CLOUD_IDENTITIES_MESSAGE_TYPE,
      identities: vault.status(session.key),
    });
  }

  // The helpers below send the response and resolve with nothing; the handlers then return the
  // reply. A FastifyReply is thenable, so an async helper must not resolve with one.

  /** A failed Cloud_Sign_In of a known Cloud_Connection (file header). */
  async function fail(
    request: FastifyRequest,
    reply: FastifyReply,
    session: Session,
    connection: CloudConnection,
    reason: string,
    statusCode = 200,
  ): Promise<void> {
    await record(request, {
      type: "cloud-sign-in-failed",
      ...sessionPart(request, session),
      connection: auditConnection(connection),
      reason,
    });
    sessionClients.send(session.key, {
      type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
      connectionId: connection.id,
      outcome: "failed",
      reason,
    });
    sendPage(reply, statusCode, cloudSignInResultPage({ outcome: "failed", message: reason }));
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

  /** Acts on the step of a flow for a pending Cloud_Sign_In (file header). */
  async function actOn(
    request: FastifyRequest,
    reply: FastifyReply,
    session: Session,
    connection: CloudConnection,
    pending: PendingCloudSignIn,
    step: CloudSignInStep,
  ): Promise<void> {
    switch (step.kind) {
      case "redirect": {
        const kept: RouteFlowState = { flowState: step.flowState };
        if (!pendingSignIns.update(session.key, pending.id, kept)) {
          return fail(request, reply, session, connection, CLOUD_SIGN_IN_TEXTS.expired, 400);
        }
        reply
          .code(302)
          .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
          .header("referrer-policy", "no-referrer")
          .header("location", step.url)
          .send();
        return;
      }
      case "choose": {
        if (step.choices.length === 0) {
          pendingSignIns.take(session.key, pending.id);
          return fail(request, reply, session, connection, CLOUD_SIGN_IN_TEXTS.noChoice);
        }
        const kept: RouteFlowState = {
          flowState: step.flowState,
          choiceIds: step.choices.map(({ id }) => id),
        };
        if (!pendingSignIns.update(session.key, pending.id, kept)) {
          return fail(request, reply, session, connection, CLOUD_SIGN_IN_TEXTS.expired, 400);
        }
        sendPage(
          reply,
          200,
          cloudSignInChoosePage({
            connectionName: connection.name,
            pendingId: pending.id,
            choices: step.choices,
          }),
        );
        return;
      }
      case "connected": {
        pendingSignIns.take(session.key, pending.id);
        vault.connect(session.key, session.userId, connection.id, step, clock.now());
        await record(request, {
          type: "cloud-sign-in",
          ...sessionPart(request, session),
          connection: auditConnection(connection),
          cloudIdentity: step.identityName,
        });
        pushStatus(session);
        sessionClients.send(session.key, {
          type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
          connectionId: connection.id,
          outcome: "connected",
        });
        sendPage(
          reply,
          200,
          cloudSignInResultPage({
            outcome: "connected",
            message: connectedMessage(step.identityName),
          }),
        );
        return;
      }
      case "failed":
        pendingSignIns.take(session.key, pending.id);
        return fail(request, reply, session, connection, cleanCloudSignInReason(step.reason));
    }
  }

  /** The context of a flow step. */
  function contextOf(
    session: Session,
    connection: CloudConnection,
    settings: ResolvedCloudSignInSettings,
    pending: PendingCloudSignIn,
  ): CloudSignInContext {
    return {
      connection,
      settings,
      user: session.identity,
      groups: session.groups,
      pendingId: pending.id,
      callbackUrl,
    };
  }

  /**
   * The pending Cloud_Sign_In of the Session with the identifier `pendingId`, with its
   * Cloud_Connection, flow, and step context; or `undefined` once the response that ends the
   * request has been sent.
   */
  async function continuePending(
    request: FastifyRequest,
    reply: FastifyReply,
    session: Session,
    pendingId: string | undefined,
  ): Promise<
    | {
        readonly pending: PendingCloudSignIn;
        readonly connection: CloudConnection;
        readonly flow: CloudSignInFlow;
        readonly context: CloudSignInContext;
      }
    | undefined
  > {
    const pending =
      pendingId === undefined || pendingId === ""
        ? undefined
        : pendingSignIns.find(session.key, pendingId);
    if (pending === undefined) {
      sendPage(
        reply,
        400,
        cloudSignInResultPage({ outcome: "failed", message: CLOUD_SIGN_IN_TEXTS.expired }),
      );
      return undefined;
    }
    const found = findConnection(pending.connectionId);
    if (found === undefined) {
      pendingSignIns.take(session.key, pending.id);
      sendPage(
        reply,
        404,
        cloudSignInResultPage({
          outcome: "failed",
          message: CLOUD_SIGN_IN_TEXTS.unknownConnection,
        }),
      );
      return undefined;
    }
    if (found.flow === null) {
      pendingSignIns.take(session.key, pending.id);
      await fail(request, reply, session, found.connection, CLOUD_SIGN_IN_TEXTS.noFlow);
      return undefined;
    }
    const settings = await settingsOf(found.connection);
    if (!settings.ok) {
      pendingSignIns.take(session.key, pending.id);
      await fail(request, reply, session, found.connection, settings.reason);
      return undefined;
    }
    return {
      pending,
      connection: found.connection,
      flow: found.flow,
      context: contextOf(session, found.connection, settings.settings, pending),
    };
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
        return sendPage(
          reply,
          404,
          cloudSignInResultPage({
            outcome: "failed",
            message: CLOUD_SIGN_IN_TEXTS.unknownConnection,
          }),
        );
      }
      const { connection, flow } = found;
      if (flow === null) {
        await fail(request, reply, session, connection, CLOUD_SIGN_IN_TEXTS.noFlow);
        return reply;
      }
      const settings = await settingsOf(connection);
      if (!settings.ok) {
        await fail(request, reply, session, connection, settings.reason);
        return reply;
      }
      const pending = pendingSignIns.open(session.key, connection.id);
      const context = contextOf(session, connection, settings.settings, pending);
      const step = await runStep(() => flow.begin(context));
      await actOn(request, reply, session, connection, pending, step);
      return reply;
    },
  );

  app.get(
    AUTH_PATHS.cloudSignInCallback,
    { config: { access: CLOUD_IDENTITY_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const query = new URL(request.url, origin).searchParams;
      const states = query.getAll("state");
      const found = await continuePending(
        request,
        reply,
        session,
        states.length === 1 ? states[0] : undefined,
      );
      if (found === undefined) return reply;
      const { pending, connection, flow, context } = found;
      const { flowState } = routeFlowStateOf(pending);
      const step = await runStep(() => flow.callback(context, flowState, query));
      await actOn(request, reply, session, connection, pending, step);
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
        const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
        const found = await continuePending(
          request,
          reply,
          session,
          singleFormValue(form, "pendingId"),
        );
        if (found === undefined) return reply;
        const { pending, connection, flow, context } = found;
        const kept = routeFlowStateOf(pending);
        const choose = flow.choose?.bind(flow);
        if (choose === undefined || kept.choiceIds === undefined) {
          pendingSignIns.take(session.key, pending.id);
          await fail(request, reply, session, connection, CLOUD_SIGN_IN_TEXTS.noChoice);
          return reply;
        }
        const choice = singleFormValue(form, "choice");
        if (choice === undefined || !kept.choiceIds.includes(choice)) {
          pendingSignIns.take(session.key, pending.id);
          await fail(request, reply, session, connection, CLOUD_SIGN_IN_TEXTS.invalidChoice, 400);
          return reply;
        }
        const step = await runStep(() => choose(context, kept.flowState, choice));
        await actOn(request, reply, session, connection, pending, step);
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
      await record(request, {
        type: "cloud-identity-disconnected",
        ...sessionPart(request, session),
        connection: auditConnection(connection),
        ...(current.identityName === undefined ? {} : { cloudIdentity: current.identityName }),
      });
      pushStatus(session);
      return reply.code(204).header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL).send();
    },
  );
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

function unauthenticated(reply: FastifyReply): FastifyReply {
  return reply
    .code(401)
    .header("cache-control", CLOUD_IDENTITY_CACHE_CONTROL)
    .send(unauthenticatedBody());
}
