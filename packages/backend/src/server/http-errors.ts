// The error bodies of the HTTP routes (design.md, "HTTP and WebSocket server"). Every error that a
// route or the framework sends has the shape of Fastify's own error bodies, `{ statusCode, error,
// message }`, so a client reads every error alike. The message is fixed text per error: it never
// repeats the request's path, parameters, or query string, and never an error's own message.
import type { AdminErrorKind, ConnectionId, ExpectTrue } from "@rackwalk/contract";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import type { AdminError, AdminRequestIssue } from "../administration/administration-service.js";

/** The body of an error response of the hall data routes and the framework. */
export interface HttpErrorBody {
  readonly statusCode: number;
  /** The reason phrase of the status code, such as "Not Found". */
  readonly error: string;
  /** A fixed, input-free explanation. */
  readonly message: string;
}

/** The status codes whose error bodies the routes, the access gate, and the framework send. */
export type HttpErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 414 | 500 | 503;

const REASON_PHRASES: Readonly<Record<HttpErrorStatus, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  413: "Content Too Large",
  414: "URI Too Long",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

/** The error body for a status code and a fixed message. */
export function httpErrorBody(statusCode: HttpErrorStatus, message: string): HttpErrorBody {
  return { statusCode, error: REASON_PHRASES[statusCode] ?? "Error", message };
}

/**
 * The message of a 401: the request has no Session, or its Session has ended (access-and-audit
 * Req 1.2). The Rackwalk_Client treats every 401 as the end of the Session (design choice 17).
 */
export const UNAUTHENTICATED_MESSAGE = "Sign in to Rackwalk to make this request.";

/** The message of a 403 for an action that the Permission_Matrix denies for the Role (Req 2.2). */
export const FORBIDDEN_MESSAGE = "Your Role is not permitted to perform this action.";

/**
 * The message of a 403 for a state-changing request or a State_Sync upgrade whose `Origin` is
 * absent or another origin (access-and-audit design choice 4).
 */
export const CROSS_ORIGIN_MESSAGE = "The request did not come from a Rackwalk page.";

/** The 401 body of a request without a Session (access-and-audit Req 1.2). */
export function unauthenticatedBody(): HttpErrorBody {
  return httpErrorBody(401, UNAUTHENTICATED_MESSAGE);
}

/** The 403 body of a request that the Permission_Matrix denies (access-and-audit Req 2.2). */
export function forbiddenBody(): HttpErrorBody {
  return httpErrorBody(403, FORBIDDEN_MESSAGE);
}

/** The 403 body of a request that fails the Origin check (access-and-audit design choice 4). */
export function crossOriginBody(): HttpErrorBody {
  return httpErrorBody(403, CROSS_ORIGIN_MESSAGE);
}

// ---------------------------------------------------------------------------------------------
// The admin routes (administration design.md, "Admin routes" and Error Handling, "Admin-request
// faults")
// ---------------------------------------------------------------------------------------------

/** The message of a 400 for an admin request body that is not JSON or not of a JSON media type. */
export const ADMIN_INVALID_BODY_MESSAGE = "The request body is not a valid JSON request.";

/** The message of a 400 for admin route parameters that are not valid. */
export const ADMIN_INVALID_PARAMETERS_MESSAGE = "The request path is not valid.";

/** The message of a 413 for an admin request body over the route's limit. */
export const ADMIN_BODY_TOO_LARGE_MESSAGE = "The request body is larger than this request allows.";

/** The message of a 500 of the admin routes. */
export const ADMIN_ROUTE_FAILED_MESSAGE = "The request could not be handled.";

/**
 * The error body of an admin request that did not take effect: the Fastify-shaped body, the kind
 * of the AdministrationService error, and the fields that the kind carries. Every message and
 * reason is fixed text of the AdministrationService or of this module; `issues` name a field path
 * and a rule, never a value (Req 1.12); `connectionId` and `regionName` are those of the Data_Hall
 * that an apply or an export names (Req 3.19, 5.10).
 */
export interface AdminErrorBody extends HttpErrorBody {
  readonly kind: AdminError["kind"];
  readonly issues?: readonly AdminRequestIssue[];
  readonly connectionId?: ConnectionId;
  readonly regionName?: string;
  readonly reason?: string;
}

// The kinds that the Rackwalk_Client reads (`AdminErrorKind` of the contract) are these kinds.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type AdminErrorKindsMatch = ExpectTrue<
  [AdminError["kind"]] extends [AdminErrorKind]
    ? [AdminErrorKind] extends [AdminError["kind"]]
      ? true
      : false
    : false
>;

/** The status code and the body of an admin error. */
export interface AdminErrorResponse {
  readonly statusCode: HttpErrorStatus;
  readonly body: AdminErrorBody;
}

/**
 * The response of an AdministrationService error (administration design, Error Handling): an
 * invalid or out-of-range request is a 400 with its issues; a change or delete of a
 * Backend_Configuration Cloud_Connection is a 409 (Req 1.8); an unknown Cloud_Connection is a 404;
 * an expired, unknown, or other Session's upload token is a 409 that asks for a new upload
 * (design choice 6); an apply or export naming no Data_Hall is a 404 with the Cloud_Connection
 * identifier and the Region name (Req 3.19, 5.10); a failed audit write (Req 4.2) and a missing
 * credential key, which only the Backend_Configuration can supply, are 503s; and a change that
 * failed after its Audit_Entry and was rolled back (Req 4.3) is a 500 with its reason. Of the
 * keyless-connections kinds, a refused stored key and a Connection_Kind that is not offered are
 * 400s, and a missing ConnectionDraft or ownership check is a 409, like an expired upload. Each field
 * is copied by name, so nothing else of the error reaches the body.
 */
export function adminErrorResponse(error: AdminError): AdminErrorResponse {
  switch (error.kind) {
    case "invalid-request":
      return {
        statusCode: 400,
        body: {
          ...httpErrorBody(400, error.message),
          kind: error.kind,
          issues: error.issues.map((issue) => ({
            ...(issue.path !== undefined ? { path: [...issue.path] } : {}),
            message: issue.message,
          })),
        },
      };
    case "stored-keys-refused":
    case "kind-not-offered":
      return { statusCode: 400, body: { ...httpErrorBody(400, error.message), kind: error.kind } };
    case "defined-in-configuration":
    case "upload-not-found":
    case "draft-not-found":
    case "ownership-not-verified":
      return { statusCode: 409, body: { ...httpErrorBody(409, error.message), kind: error.kind } };
    case "not-found":
      return { statusCode: 404, body: { ...httpErrorBody(404, error.message), kind: error.kind } };
    case "data-hall-not-found":
      return {
        statusCode: 404,
        body: {
          ...httpErrorBody(404, error.message),
          kind: error.kind,
          connectionId: error.connectionId,
          regionName: error.regionName,
        },
      };
    case "credential-key-unavailable":
    case "audit-unavailable":
      return { statusCode: 503, body: { ...httpErrorBody(503, error.message), kind: error.kind } };
    case "change-failed":
      return {
        statusCode: 500,
        body: { ...httpErrorBody(500, error.message), kind: error.kind, reason: error.reason },
      };
  }
}

/** A short, secret-free description of an error: its code or its name, never its message. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return typeof error;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
}

/**
 * The Fastify `frameworkErrors` handler. Fastify's own bodies for a URL that does not decode
 * (FST_ERR_BAD_URL) and for a path parameter over `maxParamLength` (FST_ERR_MAX_PARAM_LENGTH) quote
 * the path, so this handler sends the same status codes with fixed messages instead.
 */
export function frameworkErrorHandler(
  error: FastifyError,
  _request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (error.code === "FST_ERR_BAD_URL") {
    void reply.code(400).send(httpErrorBody(400, "The request URL is not valid."));
  } else if (error.code === "FST_ERR_MAX_PARAM_LENGTH") {
    void reply.code(414).send(httpErrorBody(414, "A path segment of the request URL is too long."));
  } else {
    void reply.code(500).send(httpErrorBody(500, "The request could not be handled."));
  }
}
