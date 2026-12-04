// The admin HTTP routes (administration design.md, "Admin routes (backend)", design choices 6
// and 9, and Error Handling, "Admin-request faults"; Req 1.1, 1.5, 1.8, 1.10, 1.12, 3.1, 3.11,
// 3.19, 4.2, 5.1, 5.10, 5.18).
//
// Every route lies under `/api/admin/` (`ADMIN_ROUTES`) and declares `{ kind: "action", action }`
// for the access gate (design choice 9), which answers a request without a Session with 401 and a
// Role that the Permission_Matrix does not permit with 403 and the one `authorization-error`
// Audit_Entry before a handler runs. The routes add no Role check of their own.
//
// - `manage-cloud-connections`:
//   - GET `connections`: the `ConnectionView[]` of every Cloud_Connection (Req 1.10).
//   - POST `connections`: create; 201 with the saved `ConnectionView` and its authentication
//     result (`ConnectionSaved`, Req 1.1, 1.4).
//   - PUT `connection`: change; 200 with the `ConnectionSaved` (Req 1.3).
//   - DELETE `connection`: delete; 204 (Req 1.6).
//   - POST `testNew` and `testExisting`: test without saving; 200 with the `AdminTestResult`,
//     whose `ok: false` carries the provider error (Req 1.5).
//   - GET `connectionSetup`: the `ConnectionSetupView` (keyless-connections design choice 16).
//   - POST `connectionDrafts`: open a ConnectionDraft of the requesting Session; 201 with the
//     `ConnectionDraftCreated` (keyless-connections design choice 5).
// - `manage-layout-definitions` and `manage-topology-definitions`:
//   - POST `layoutUpload` / `topologyUpload`: the file as the request body, read as text whatever
//     its media type, so the parser reports line and column (Req 3.2, 5.3); 200 with the
//     `AdminUploadResult`, valid with a token or with the errors (Req 3.1, 5.1, 3.19, 5.10).
//   - POST `layoutApply` / `topologyApply`: apply the upload of the token for the requesting
//     Session; 204 (Req 3.13, 5.12).
//   - GET `layoutExport` / `topologyExport`: the file of the Data_Hall of the Cloud_Connection
//     identifier and the Region name in the path, as `application/json` with a
//     `Content-Disposition` download name (Req 3.11, 5.18).
// - `view-administrator-records`: GET `records`, the `AdministratorRecords` (design choice 15).
//
// Results map to status codes through `adminErrorResponse` (`server/http-errors.ts`): an invalid or
// out-of-range request is a 400 with its issues, which name the setting and the range (Req 1.12);
// a change or delete of a Backend_Configuration Cloud_Connection is a 409 (Req 1.8); an apply or
// an export naming no Data_Hall is a 404 with the identifier and the Region name (Req 3.19, 5.10);
// an expired, unknown, or other Session's token is a 409 asking for a new upload (design choice
// 6); a failed audit write is a 503 (Req 4.2). A body that is not JSON, of another media type, or
// too large is answered by the route's error handler with a fixed message (400 or 413), because
// Fastify's own messages can quote the body.
//
// Every response, errors included, carries `cache-control: no-store`. No request body is logged:
// the handlers log nothing of a request, and the error handler logs an error's code or name only
// (`describeError`). No response holds a credential value: the AdministrationService's views name
// credentials only (Req 1.10), and the error bodies copy fixed fields by name.
//
// The upload routes are registered in an encapsulated child context whose one content-type parser
// reads every body as a string, so the JSON parser of the other routes is unchanged. The gate's
// `onRoute` and `onRequest` hooks, registered on the root instance, apply to that context too.
// The composition root registers the routes through `createServer`'s `routes` (task 12.1).
import { ADMIN_ROUTES, type ConnectionId, type RackwalkAction } from "@rackwalk/contract";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AccessDeclaration } from "../auth/decide-access.js";
import type { Session } from "../auth/session-store.js";
import {
  ADMIN_BODY_TOO_LARGE_MESSAGE,
  ADMIN_INVALID_BODY_MESSAGE,
  ADMIN_INVALID_PARAMETERS_MESSAGE,
  ADMIN_ROUTE_FAILED_MESSAGE,
  type AdminErrorResponse,
  adminErrorResponse,
  describeError,
  httpErrorBody,
  unauthenticatedBody,
} from "../server/http-errors.js";
import {
  type AdminActor,
  type AdminError,
  type AdministrationService,
  UPLOAD_NOT_FOUND_MESSAGE,
} from "./administration-service.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The paths of the admin routes (file header), shared with the Rackwalk_Client. */
export { ADMIN_ROUTES };

/** The `cache-control` of every response of the admin routes. */
export const ADMIN_CACHE_CONTROL = "no-store";

/** The `content-type` of an exported Layout_Definition or Topology_Definition file. */
export const ADMIN_EXPORT_CONTENT_TYPE = "application/json; charset=utf-8";

/** The largest body of a Cloud_Connection create, change, or test: 64 KiB. */
export const CONNECTION_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * The largest uploaded Layout_Definition or Topology_Definition file: 32 MiB, room for a
 * Layout_Definition of every Equipment item of a Data_Hall at the scale target (Assumption 7).
 */
export const DEFINITION_BODY_LIMIT_BYTES = 32 * 1024 * 1024;

/** The largest body of a request that carries none (an apply, a delete). */
export const EMPTY_BODY_LIMIT_BYTES = 1024;

/** The longest upload token that the apply routes accept. */
const MAX_TOKEN_LENGTH = 256;

/** The longest part of a download name taken from a Cloud_Connection identifier or Region name. */
const MAX_FILE_NAME_PART = 100;

function actionAccess(action: RackwalkAction): AccessDeclaration {
  return Object.freeze({ kind: "action", action });
}

const CONNECTIONS_ACCESS = actionAccess("manage-cloud-connections");
const LAYOUT_ACCESS = actionAccess("manage-layout-definitions");
const TOPOLOGY_ACCESS = actionAccess("manage-topology-definitions");
const RECORDS_ACCESS = actionAccess("view-administrator-records");

// ---------------------------------------------------------------------------------------------
// Parameters and download names (pure)
// ---------------------------------------------------------------------------------------------

const connectionIdParam = z
  .string()
  .min(1)
  .transform((value) => value as ConnectionId);

/** The parameters of the change, delete, and test routes of one Cloud_Connection. */
export const connectionParamsSchema = z.strictObject({ connectionId: connectionIdParam });

/** The parameters of an apply route. */
export const tokenParamsSchema = z.strictObject({
  token: z.string().min(1).max(MAX_TOKEN_LENGTH),
});

/** The parameters of an export route: the Data_Hall's Cloud_Connection identifier and Region. */
export const dataHallParamsSchema = z.strictObject({
  connectionId: connectionIdParam,
  regionName: z.string().min(1),
});

/** A part of a download name: the characters outside `[A-Za-z0-9._-]` become `_`. */
function fileNamePart(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, MAX_FILE_NAME_PART);
}

/**
 * The `Content-Disposition` of an export (Req 3.11, 5.18): an attachment named
 * `rackwalk-<kind>-<connection>-<region>.json`, with every character outside `[A-Za-z0-9._-]` of
 * the identifier and the Region name replaced, so the header needs no quoting rules. Pure.
 */
export function exportContentDisposition(
  kind: "layout" | "topology",
  connectionId: string,
  regionName: string,
): string {
  const name = `rackwalk-${kind}-${fileNamePart(connectionId)}-${fileNamePart(regionName)}.json`;
  return `attachment; filename="${name}"`;
}

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

/** What the admin routes call. */
export interface AdminRoutesOptions {
  readonly administration: Pick<
    AdministrationService,
    | "connections"
    | "create"
    | "change"
    | "delete"
    | "test"
    | "uploadLayout"
    | "applyLayout"
    | "exportLayout"
    | "uploadTopology"
    | "applyTopology"
    | "exportTopology"
    | "records"
    | "connectionSetup"
    | "createDraft"
  >;
}

/** Registers the admin routes on `app` (file header). Call it after the access gate. */
export async function registerAdminRoutes(
  app: FastifyInstance,
  options: AdminRoutesOptions,
): Promise<void> {
  const { administration } = options;
  const jsonBody = { bodyLimit: CONNECTION_BODY_LIMIT_BYTES, errorHandler: fixedErrorHandler };
  const emptyBody = { bodyLimit: EMPTY_BODY_LIMIT_BYTES, errorHandler: fixedErrorHandler };

  // -- Cloud_Connections ------------------------------------------------------------------------

  app.get(
    ADMIN_ROUTES.connections,
    { ...emptyBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      return ok(reply, 200).send(administration.connections());
    },
  );

  app.post(
    ADMIN_ROUTES.connections,
    { ...jsonBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const result = await administration.create(request.body, actorOf(session, request));
      return result.ok ? ok(reply, 201).send(result.value) : sendAdminError(reply, result.error);
    },
  );

  app.put(
    ADMIN_ROUTES.connection,
    { ...jsonBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const params = connectionParamsSchema.safeParse(request.params);
      if (!params.success) return invalidParameters(reply);
      const result = await administration.change(
        params.data.connectionId,
        request.body,
        actorOf(session, request),
      );
      return result.ok ? ok(reply, 200).send(result.value) : sendAdminError(reply, result.error);
    },
  );

  app.delete(
    ADMIN_ROUTES.connection,
    { ...emptyBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const params = connectionParamsSchema.safeParse(request.params);
      if (!params.success) return invalidParameters(reply);
      const result = await administration.delete(
        params.data.connectionId,
        actorOf(session, request),
      );
      return result.ok ? ok(reply, 204).send() : sendAdminError(reply, result.error);
    },
  );

  app.post(
    ADMIN_ROUTES.testNew,
    { ...jsonBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      const result = await administration.test({ values: request.body });
      return result.ok ? ok(reply, 200).send(result.value) : sendAdminError(reply, result.error);
    },
  );

  app.post(
    ADMIN_ROUTES.testExisting,
    { ...jsonBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      const params = connectionParamsSchema.safeParse(request.params);
      if (!params.success) return invalidParameters(reply);
      const result = await administration.test({
        connectionId: params.data.connectionId,
        values: request.body,
      });
      return result.ok ? ok(reply, 200).send(result.value) : sendAdminError(reply, result.error);
    },
  );

  app.get(
    ADMIN_ROUTES.connectionSetup,
    { ...emptyBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      return ok(reply, 200).send(administration.connectionSetup());
    },
  );

  app.post(
    ADMIN_ROUTES.connectionDrafts,
    { ...jsonBody, config: { access: CONNECTIONS_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const result = administration.createDraft(request.body, session.key);
      return result.ok ? ok(reply, 201).send(result.value) : sendAdminError(reply, result.error);
    },
  );

  // -- Layout_Definitions and Topology_Definitions ----------------------------------------------

  // The uploads read the body as text whatever its media type (file header).
  await app.register(async (uploads) => {
    uploads.removeAllContentTypeParsers();
    uploads.addContentTypeParser("*", { parseAs: "string" }, (_request, body, done) => {
      done(null, body);
    });
    const fileBody = { bodyLimit: DEFINITION_BODY_LIMIT_BYTES, errorHandler: fixedErrorHandler };

    uploads.post(
      ADMIN_ROUTES.layoutUpload,
      { ...fileBody, config: { access: LAYOUT_ACCESS } },
      async (request, reply) => {
        const session = request.session;
        if (session === undefined) return unauthenticated(reply);
        return ok(reply, 200).send(
          administration.uploadLayout(fileText(request.body), session.key),
        );
      },
    );

    uploads.post(
      ADMIN_ROUTES.topologyUpload,
      { ...fileBody, config: { access: TOPOLOGY_ACCESS } },
      async (request, reply) => {
        const session = request.session;
        if (session === undefined) return unauthenticated(reply);
        return ok(reply, 200).send(
          administration.uploadTopology(fileText(request.body), session.key),
        );
      },
    );
  });

  app.post(
    ADMIN_ROUTES.layoutApply,
    { ...emptyBody, config: { access: LAYOUT_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const params = tokenParamsSchema.safeParse(request.params);
      // A token that cannot be one is answered as an unknown token (design choice 6).
      if (!params.success) return sendAdminError(reply, UPLOAD_NOT_FOUND);
      const result = await administration.applyLayout(
        params.data.token,
        session.key,
        actorOf(session, request),
      );
      return result.ok ? ok(reply, 204).send() : sendAdminError(reply, result.error);
    },
  );

  app.post(
    ADMIN_ROUTES.topologyApply,
    { ...emptyBody, config: { access: TOPOLOGY_ACCESS } },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const params = tokenParamsSchema.safeParse(request.params);
      if (!params.success) return sendAdminError(reply, UPLOAD_NOT_FOUND);
      const result = await administration.applyTopology(
        params.data.token,
        session.key,
        actorOf(session, request),
      );
      return result.ok ? ok(reply, 204).send() : sendAdminError(reply, result.error);
    },
  );

  app.get(
    ADMIN_ROUTES.layoutExport,
    { ...emptyBody, config: { access: LAYOUT_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      const params = dataHallParamsSchema.safeParse(request.params);
      if (!params.success) return invalidParameters(reply);
      const { connectionId, regionName } = params.data;
      const result = administration.exportLayout(connectionId, regionName);
      if (!result.ok) return sendAdminError(reply, result.error);
      return sendFile(
        reply,
        exportContentDisposition("layout", connectionId, regionName),
        result.value,
      );
    },
  );

  app.get(
    ADMIN_ROUTES.topologyExport,
    { ...emptyBody, config: { access: TOPOLOGY_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      const params = dataHallParamsSchema.safeParse(request.params);
      if (!params.success) return invalidParameters(reply);
      const { connectionId, regionName } = params.data;
      const result = administration.exportTopology(connectionId, regionName);
      if (!result.ok) return sendAdminError(reply, result.error);
      return sendFile(
        reply,
        exportContentDisposition("topology", connectionId, regionName),
        result.value,
      );
    },
  );

  // -- Records ----------------------------------------------------------------------------------

  app.get(
    ADMIN_ROUTES.records,
    { ...emptyBody, config: { access: RECORDS_ACCESS } },
    async (request, reply) => {
      if (request.session === undefined) return unauthenticated(reply);
      return ok(reply, 200).send(administration.records());
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * The Administrator of a request, as its Audit_Entries record them (Req 4.1), with the Session
 * whose ConnectionDrafts the request may name (keyless-connections design choice 5).
 */
function actorOf(session: Session, request: FastifyRequest): AdminActor {
  return {
    user: session.identity,
    role: session.role,
    clientIp: request.ip,
    session: { key: session.key, userId: session.userId },
  };
}

/** The uploaded file text; a request without a body uploads an empty file. */
function fileText(body: unknown): string {
  return typeof body === "string" ? body : "";
}

/**
 * The error of an apply whose token cannot be one: the same `upload-not-found` that the service
 * gives an unknown token, so both read alike (design choice 6).
 */
const UPLOAD_NOT_FOUND: AdminError = Object.freeze({
  kind: "upload-not-found",
  message: UPLOAD_NOT_FOUND_MESSAGE,
});

function ok(reply: FastifyReply, statusCode: 200 | 201 | 204): FastifyReply {
  return reply.code(statusCode).header("cache-control", ADMIN_CACHE_CONTROL);
}

function sendFile(reply: FastifyReply, disposition: string, file: string): FastifyReply {
  return ok(reply, 200)
    .header("content-type", ADMIN_EXPORT_CONTENT_TYPE)
    .header("content-disposition", disposition)
    .send(file);
}

function sendAdminError(reply: FastifyReply, error: AdminError): FastifyReply {
  return sendResponse(reply, adminErrorResponse(error));
}

function sendResponse(reply: FastifyReply, response: AdminErrorResponse): FastifyReply {
  return reply
    .code(response.statusCode)
    .header("cache-control", ADMIN_CACHE_CONTROL)
    .send(response.body);
}

function unauthenticated(reply: FastifyReply): FastifyReply {
  return reply.code(401).header("cache-control", ADMIN_CACHE_CONTROL).send(unauthenticatedBody());
}

function invalidParameters(reply: FastifyReply): FastifyReply {
  return reply
    .code(400)
    .header("cache-control", ADMIN_CACHE_CONTROL)
    .send(httpErrorBody(400, ADMIN_INVALID_PARAMETERS_MESSAGE));
}

/**
 * The error handler of every admin route: a body over the route's limit is a 413, any other client
 * error (not JSON, another media type) a 400, each with a fixed message; anything else is a 500,
 * logged with the error's code or name only, never the body (file header).
 */
function fixedErrorHandler(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (statusCode === 413) {
    return reply
      .code(413)
      .header("cache-control", ADMIN_CACHE_CONTROL)
      .send(httpErrorBody(413, ADMIN_BODY_TOO_LARGE_MESSAGE));
  }
  if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
    return reply
      .code(400)
      .header("cache-control", ADMIN_CACHE_CONTROL)
      .send(httpErrorBody(400, ADMIN_INVALID_BODY_MESSAGE));
  }
  request.log.error({ error: describeError(error) }, "An admin route failed.");
  return reply
    .code(500)
    .header("cache-control", ADMIN_CACHE_CONTROL)
    .send(httpErrorBody(500, ADMIN_ROUTE_FAILED_MESSAGE));
}
