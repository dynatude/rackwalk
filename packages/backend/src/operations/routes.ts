// The Operation routes (vm-operations design, "operations/", design choice 11; Req 3.6, 5.12,
// 5.23, 6.2, 6.4).
//
// `registerOperationRoutes` adds three routes to a Fastify instance on which the access gate
// (../auth/gate.ts) is already registered. Every route declares
// `{ kind: "action", action: "use-cloud-identity" }`, which the Permission_Matrix permits for every
// Role (access-and-audit Req 2.4), so the gate answers a request without a Session with a 401, and
// a POST from another origin with a 403, before a handler runs.
// - POST `OPERATION_ROUTES.operations`: one Operation request, an `OperationRequestBody` checked by
//   a strict Zod schema. The OperationService decides it in the backend whatever the client checked
//   (Req 3.6): 202 with the `SessionOperation` when accepted, 409 with the `OperationRejection` when
//   an acceptance check failed (Req 5.12, 6.2), 404 for a target or an Operation that nothing
//   reports or declares, and 500 when the accepted Operation could not be stored.
// - GET `OPERATION_ROUTES.operations`: the Session's Operations, newest first, as a
//   `SessionOperationsResponse` (Req 5.23).
// - POST `OPERATION_ROUTES.permissions`: the Operation_Permissions of 1 to 200 targets for the
//   Session's Cloud_Identities, as a `PermissionsResponse` (Req 6.4).
//
// A body that is not JSON, too large, or fails its schema is a 400 with a fixed message. Every
// response carries `cache-control: no-store`. Errors are logged with the error's code or name
// only; no body, credential, or target reaches a log line.
//
// The composition root registers the routes after the access gate (task 7.2).
import {
  type ComponentKey,
  type EntityKey,
  OPERATION_ROUTES,
  type OperationName,
  type OperationRequestBody,
  type SessionOperationsResponse,
} from "@rackwalk/contract";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AccessDeclaration } from "../auth/decide-access.js";
import { describeError, httpErrorBody, unauthenticatedBody } from "../server/http-errors.js";
import type { OperationService } from "./operation-service.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The declaration of every Operation route (design choice 11). */
const OPERATION_ACCESS: AccessDeclaration = Object.freeze({
  kind: "action",
  action: "use-cloud-identity",
});

/** The `cache-control` of every response of the Operation routes. */
export const OPERATION_ROUTES_CACHE_CONTROL = "no-store";

/** The most targets of one permission request (design, "routes.ts"). */
export const MAX_PERMISSION_TARGETS = 200;

/** The longest key or Operation name that a body may carry. */
export const MAX_KEY_LENGTH = 1024;

/** The largest body of an Operation request. */
export const OPERATION_BODY_LIMIT_BYTES = 8 * 1024;

/** The largest body of a permission request: 200 keys of at most 1 KiB, with room for JSON. */
export const PERMISSIONS_BODY_LIMIT_BYTES = 256 * 1024;

/** The message of the 400 of a malformed Operation request. */
export const INVALID_OPERATION_REQUEST_MESSAGE = "The Operation request is not valid.";

/** The message of the 400 of a malformed permission request. */
export const INVALID_PERMISSIONS_REQUEST_MESSAGE = `The permission request is not valid: it names 1 to ${MAX_PERMISSION_TARGETS} targets.`;

/** The message of a 500 of the Operation routes. */
export const OPERATION_ROUTE_FAILED_MESSAGE = "The request could not be handled.";

// ---------------------------------------------------------------------------------------------
// Body schemas
// ---------------------------------------------------------------------------------------------

const itemKeySchema = z.string().min(1).max(MAX_KEY_LENGTH);

/** The strict schema of an `OperationRequestBody`. */
export const operationRequestBodySchema = z.strictObject({
  operation: z.string().min(1).max(MAX_KEY_LENGTH),
  target: itemKeySchema,
  confirmed: z.literal(true).optional(),
});

/** The strict schema of a `PermissionsRequestBody`. */
export const permissionsRequestBodySchema = z.strictObject({
  targets: z.array(itemKeySchema).min(1).max(MAX_PERMISSION_TARGETS),
});

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

export interface OperationRoutesOptions {
  /** The Operation_Service, narrowed to what the routes call. */
  readonly operations: Pick<OperationService, "request" | "sessionOperations" | "permissions">;
}

/** Registers the Operation routes on `app` (file header). Call it after the access gate. */
export function registerOperationRoutes(
  app: FastifyInstance,
  options: OperationRoutesOptions,
): void {
  const { operations } = options;

  app.post(
    OPERATION_ROUTES.operations,
    {
      config: { access: OPERATION_ACCESS },
      bodyLimit: OPERATION_BODY_LIMIT_BYTES,
      errorHandler: fixedErrorHandler(INVALID_OPERATION_REQUEST_MESSAGE),
    },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const parsed = operationRequestBodySchema.safeParse(request.body);
      if (!parsed.success) return badRequest(reply, INVALID_OPERATION_REQUEST_MESSAGE);
      const body: OperationRequestBody = {
        operation: parsed.data.operation as OperationName,
        target: parsed.data.target as EntityKey | ComponentKey,
        ...(parsed.data.confirmed === true ? { confirmed: true } : {}),
      };
      const outcome = operations.request(session, body);
      switch (outcome.outcome) {
        case "accepted":
          return send(reply, 202, outcome.operation);
        case "rejected":
          return send(reply, 409, outcome.rejection);
        case "not-found":
          return send(reply, 404, httpErrorBody(404, outcome.message));
        case "error":
          return send(reply, 500, httpErrorBody(500, outcome.message));
      }
    },
  );

  app.get(
    OPERATION_ROUTES.operations,
    {
      config: { access: OPERATION_ACCESS },
      errorHandler: fixedErrorHandler(OPERATION_ROUTE_FAILED_MESSAGE),
    },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const response: SessionOperationsResponse = {
        operations: operations.sessionOperations(session.key),
      };
      return send(reply, 200, response);
    },
  );

  app.post(
    OPERATION_ROUTES.permissions,
    {
      config: { access: OPERATION_ACCESS },
      bodyLimit: PERMISSIONS_BODY_LIMIT_BYTES,
      errorHandler: fixedErrorHandler(INVALID_PERMISSIONS_REQUEST_MESSAGE),
    },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const parsed = permissionsRequestBodySchema.safeParse(request.body);
      if (!parsed.success) return badRequest(reply, INVALID_PERMISSIONS_REQUEST_MESSAGE);
      const targets = parsed.data.targets as (EntityKey | ComponentKey)[];
      const response = await operations.permissions(session, targets);
      return send(reply, 200, response);
    },
  );
}

function send(reply: FastifyReply, statusCode: number, body: unknown): FastifyReply {
  return reply.code(statusCode).header("cache-control", OPERATION_ROUTES_CACHE_CONTROL).send(body);
}

function unauthenticated(reply: FastifyReply): FastifyReply {
  return send(reply, 401, unauthenticatedBody());
}

function badRequest(reply: FastifyReply, message: string): FastifyReply {
  return send(reply, 400, httpErrorBody(400, message));
}

/**
 * A route error handler with fixed messages: a client error, such as a body that is too large,
 * of another media type, or not JSON, is a 400 with `clientMessage`; anything else is a 500,
 * logged with the error's code or name only. Fastify's own messages can quote the body, so they
 * are never sent.
 */
function fixedErrorHandler(
  clientMessage: string,
): (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => FastifyReply {
  return (error, request, reply) => {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return badRequest(reply, clientMessage);
    }
    request.log.error({ error: describeError(error) }, "An Operation route failed.");
    return send(reply, 500, httpErrorBody(500, OPERATION_ROUTE_FAILED_MESSAGE));
  };
}
