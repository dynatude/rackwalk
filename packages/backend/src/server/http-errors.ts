// The error bodies of the HTTP routes (design.md, "HTTP and WebSocket server"). Every error that a
// route or the framework sends has the shape of Fastify's own error bodies, `{ statusCode, error,
// message }`, so a client reads every error alike. The message is fixed text per error: it never
// repeats the request's path, parameters, or query string, and never an error's own message.
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

/** The body of an error response of the hall data routes and the framework. */
export interface HttpErrorBody {
  readonly statusCode: number;
  /** The reason phrase of the status code, such as "Not Found". */
  readonly error: string;
  /** A fixed, input-free explanation. */
  readonly message: string;
}

const REASON_PHRASES: Readonly<Record<number, string>> = {
  400: "Bad Request",
  404: "Not Found",
  414: "URI Too Long",
  500: "Internal Server Error",
};

/** The error body for a status code and a fixed message. */
export function httpErrorBody(statusCode: 400 | 404 | 414 | 500, message: string): HttpErrorBody {
  return { statusCode, error: REASON_PHRASES[statusCode] ?? "Error", message };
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
