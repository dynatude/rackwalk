// The Fastify server of the Rackwalk_Backend (design.md, "HTTP and WebSocket server" and
// "Deployment shape"; Req 7.2, 8.12). `createServer` builds a Fastify 5 instance with
// `@fastify/websocket` and the State_Sync socket route (`state-sync-socket.ts`), the hall data
// routes (`hall-routes.ts`), and the routes that the caller adds through `routes`. It returns the
// instance without listening: the entry point (task 16.4) calls `listen` with the host and port of
// the Backend_Configuration, and tests call `listen({ port: 0 })`.
//
// permessage-deflate. The socket offers permessage-deflate (`STATE_SYNC_PER_MESSAGE_DEFLATE`),
// which the browsers accept, so a State_Sync update of ~250 KB travels as ~25-40 KB (design.md,
// "Performance and scale budget"). Messages under 1 KiB are sent uncompressed, since compressing
// them costs more than it saves. The server keeps its compression context between messages, which
// compresses the repeated field names of updates better, at about 300 KB of zlib memory per
// socket (15 MB for the 50 Users of Assumption 7). The client resets its context after each
// message, since its messages are rare and small. At most 10 zlib operations run at once.
//
// TLS (access-and-audit design choice 14; Req 1.9). The server is Node's `https` server with
// `minVersion: "TLSv1.2"`, the PEM certificate chain and the private key that the caller passes
// in `tls` (the composition root reads the chain from `server.tls.certificateFile` and resolves
// the key through its Secret_Reference). Only the test option `plainHttpForTests`, which no
// Backend_Configuration can set, serves plain HTTP in its place; `createServer` rejects options
// that give neither or both. Every response carries `Strict-Transport-Security:
// max-age=31536000`, set in an `onSend` hook that runs for the gate's answers, the handlers, the
// static files, the not-found answers, and the error answers alike; the `frameworkErrors`
// handler, which answers before any hook runs, sets it itself. `trustProxy` is
// `server.trustProxy`: `false`, so `request.ip` is the TCP peer, or the list of proxy addresses
// from which Fastify reads `X-Forwarded-For` (design choice 18).
//
// The access gate (access-and-audit design choice 3; `auth/gate.ts`). Every server has one: the
// gate registers `@fastify/cookie` and its hooks after `@fastify/websocket` and before every
// route, so every route under `/api/` or `/auth/` must declare `config.access` and every request
// passes the gate before its handler. It comes after `@fastify/websocket` because that plugin's
// own onRequest hook marks an upgrade request, so that an upgrade that the gate refuses is
// answered and its socket destroyed; otherwise `close()` would wait for that socket.
//
// Logging. The logger is off unless `logLevel` names a level, so tests run silent; the entry
// point turns it on. Fastify logs one line when a request arrives and one when it completes. The
// request serializer logs only the method and the path, without the query string, since a later
// sign-in callback carries an authorization code there; no header, body, cookie, or remote
// address is logged. As a second guard, pino redacts the authorization, cookie, and set-cookie
// headers wherever a log call passes request or response headers, so the Session cookie never
// reaches the log. Neither route logs the content of a socket message.
//
// Closing. `close()` on the instance closes every State_Sync socket with 1001 ("Going Away")
// before the HTTP server closes, and terminates a socket that has not completed the close
// handshake after `closeGracePeriodMs`, so a stalled client cannot hold the shutdown. Each closed
// socket unregisters itself from the hub.
//
// Hall data routes. Given `hallRoutes`, the server registers the hall data routes of the contract
// (`hall-routes.ts`) after the State_Sync route and before the routes of `routes`; the entry point
// always gives it. `maxParamLength` is the longest Data_Hall identifier, so the router answers a
// longer one with 414. Fastify's own bodies for a URL that does not decode and for an over-long
// path parameter quote the path; `frameworkErrorHandler` sends fixed messages instead.
//
// Client assets. Given `clientAssetsDir`, the server serves the built Rackwalk_Client from that
// directory at `/` with `@fastify/static` (hall-view design, "Backend and contract changes this
// spec requires"), so the backend does not depend on the client package. It is registered last,
// after the State_Sync, hall data, and `routes` routes. Its one route is the wildcard `/*`, and
// Fastify's router matches a static path such as `/api/data-halls` before a wildcard whatever the
// order, so the `/api` routes and the State_Sync socket keep precedence; a path that matches no
// route and no file is a 404. `/` serves `index.html`. The Vite build puts its content-hashed
// files under `assets/` (Vite's default `build.assetsDir`): those are sent with
// `IMMUTABLE_ASSET_CACHE_CONTROL`, and every other file, `index.html` first of all, with
// `no-cache`, so a browser revalidates the index through its ETag and picks up a new build at
// once. Dotfiles are not served, and no directory is listed. A directory that does not exist is
// not a startup fault: `@fastify/static` logs a warning and the route serves nothing until the
// client is built. Without `clientAssetsDir` no static route is registered.
import { relative, sep } from "node:path";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket, { type WebSocket } from "@fastify/websocket";
import { MAX_DATA_HALL_ID_LENGTH } from "@rackwalk/contract";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import { type AccessGateOptions, registerAccessGate } from "../auth/gate.js";
import { SessionClients } from "../auth/session-clients.js";
import type { SecretValue } from "../config/secrets.js";
import { type HallRoutesOptions, registerHallRoutes } from "./hall-routes.js";
import { describeError, frameworkErrorHandler } from "./http-errors.js";
import {
  MAX_STATE_SYNC_MESSAGE_BYTES,
  registerStateSyncSocket,
  type StateSyncHub,
} from "./state-sync-socket.js";

/** The permessage-deflate options of the State_Sync socket (file header). */
export const STATE_SYNC_PER_MESSAGE_DEFLATE = {
  /** Messages below this many bytes are sent uncompressed. */
  threshold: 1024,
  /** The most zlib operations that run at the same time. */
  concurrencyLimit: 10,
  /** The client resets its compression context after each message. */
  clientNoContextTakeover: true,
} as const;

/** The WebSocket close code with which `close()` closes every State_Sync socket. */
export const SERVER_SHUTDOWN_CLOSE_CODE = 1001;

/** The default for `closeGracePeriodMs`. */
export const DEFAULT_CLOSE_GRACE_PERIOD_MS = 1_000;

/** The directory, under the client assets directory, of the build's content-hashed files. */
export const HASHED_ASSETS_DIRECTORY = "assets";

/** The `cache-control` of a content-hashed client asset: one year, never revalidated. */
export const IMMUTABLE_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** The `cache-control` of every other client file, `index.html` first of all. */
export const REVALIDATED_ASSET_CACHE_CONTROL = "no-cache";

/** The `cache-control` of a file that the static route serves from `root` (file header). */
export function clientAssetCacheControl(root: string, filePath: string): string {
  const [first] = relative(root, filePath).split(sep);
  return first === HASHED_ASSETS_DIRECTORY
    ? IMMUTABLE_ASSET_CACHE_CONTROL
    : REVALIDATED_ASSET_CACHE_CONTROL;
}

/** The log levels of the server, or `"off"` for no logging. */
export type ServerLogLevel = "off" | "fatal" | "error" | "warn" | "info" | "debug" | "trace";

export interface CreateServerOptions {
  /** The update hub with which the State_Sync socket registers each client. */
  readonly hub: StateSyncHub;
  /** The log level; default `"off"` (file header). */
  readonly logLevel?: ServerLogLevel;
  /** The services of the hall data routes, which are registered when this is given. */
  readonly hallRoutes?: HallRoutesOptions;
  /** Adds further routes; called after the State_Sync and hall data routes are registered. */
  readonly routes?: (app: FastifyInstance) => void | Promise<void>;
  /** How long `close()` waits for a socket's close handshake before it terminates the socket. */
  readonly closeGracePeriodMs?: number;
  /**
   * The absolute path of the built Rackwalk_Client, served at `/` when given (file header).
   * Without it, no static route is registered.
   */
  readonly clientAssetsDir?: string;
  /**
   * The sockets of each Session, with which the State_Sync route registers every socket and which
   * the SessionStore closes at a Session end (access-and-audit task 7.4). The composition root
   * passes the one it gives the SessionStore; without it the server makes its own.
   */
  readonly sessionClients?: SessionClients;
  /**
   * The access gate, registered after `@fastify/websocket` and before every route
   * (access-and-audit design choice 3; file header).
   */
  readonly accessGate: AccessGateOptions;
  /** The certificate chain and the private key of the TLS server (file header). */
  readonly tls?: ServerTls;
  /**
   * A test option that no Backend_Configuration can set: serve plain HTTP in place of TLS
   * (access-and-audit design choice 14). Exactly one of `tls` and this option is given.
   */
  readonly plainHttpForTests?: boolean;
  /** `server.trustProxy`: `false` (the default) or the addresses of the trusted proxies. */
  readonly trustProxy?: false | readonly string[];
}

/** The TLS material of the server (access-and-audit design choice 14). */
export interface ServerTls {
  /** The PEM certificate chain, as read from `server.tls.certificateFile`. */
  readonly certificateChain: string | Buffer;
  /** The PEM private key, resolved through the Secret_Reference of `server.tls.privateKey`. */
  readonly privateKey: SecretValue;
}

/** The lowest TLS version that the server accepts (Req 1.9). */
export const MIN_TLS_VERSION = "TLSv1.2";

/** The `Strict-Transport-Security` header of every response (design choice 14). */
export const STRICT_TRANSPORT_SECURITY = "max-age=31536000";

/** The path of a request URL, without its query string. */
function pathOf(url: string): string {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
}

/** The Fastify `logger` option for a log level (file header). */
export function loggerOptions(
  level: ServerLogLevel,
): Exclude<FastifyServerOptions["logger"], undefined> {
  if (level === "off") {
    return false;
  }
  return {
    level,
    serializers: {
      req: (request) => ({ method: request.method, url: pathOf(request.url) }),
    },
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "headers.authorization",
        "headers.cookie",
        'headers["set-cookie"]',
        'res.headers["set-cookie"]',
      ],
      censor: "[redacted]",
    },
  };
}

/** Closes every socket with 1001 and terminates those still open after the grace period. */
async function closeSockets(sockets: Iterable<WebSocket>, gracePeriodMs: number): Promise<void> {
  await Promise.all(
    [...sockets].map(
      (socket) =>
        new Promise<void>((resolve) => {
          if (socket.readyState === socket.CLOSED) {
            resolve();
            return;
          }
          const timer = setTimeout(() => socket.terminate(), gracePeriodMs);
          socket.once("close", () => {
            clearTimeout(timer);
            resolve();
          });
          socket.close(SERVER_SHUTDOWN_CLOSE_CODE, "The server is shutting down.");
        }),
    ),
  );
}

/**
 * Builds the Fastify server with `@fastify/websocket`, permessage-deflate, and the State_Sync
 * socket route, and with the routes that `routes` adds. Does not listen (file header).
 *
 * @throws RangeError when `closeGracePeriodMs` is not a non-negative integer, or when the options
 *   give neither or both of `tls` and `plainHttpForTests`.
 */
export async function createServer(options: CreateServerOptions): Promise<FastifyInstance> {
  const gracePeriodMs = options.closeGracePeriodMs ?? DEFAULT_CLOSE_GRACE_PERIOD_MS;
  if (!Number.isSafeInteger(gracePeriodMs) || gracePeriodMs < 0) {
    throw new RangeError("The server's closeGracePeriodMs must be a non-negative integer");
  }
  const plainHttp = options.plainHttpForTests === true;
  if (plainHttp === (options.tls !== undefined)) {
    throw new RangeError(
      "The server needs exactly one of tls and the test option plainHttpForTests (access-and-audit design choice 14)",
    );
  }
  const common = {
    logger: loggerOptions(options.logLevel ?? "off"),
    routerOptions: { maxParamLength: MAX_DATA_HALL_ID_LENGTH },
    // A framework error is answered before any hook runs, so it sets the HSTS header itself.
    frameworkErrors: (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
      reply.header("strict-transport-security", STRICT_TRANSPORT_SECURITY);
      frameworkErrorHandler(error, request, reply);
    },
    trustProxy:
      options.trustProxy === undefined || options.trustProxy === false
        ? false
        : [...options.trustProxy],
  };
  const tls = options.tls;
  // The routes use only the request and reply API, which is the same over `http` and `https`, so
  // the https instance is handled as the default FastifyInstance.
  const app: FastifyInstance =
    tls === undefined
      ? Fastify(common)
      : (Fastify({
          ...common,
          https: {
            cert: tls.certificateChain,
            key: tls.privateKey.reveal(),
            minVersion: MIN_TLS_VERSION,
          },
        }) as unknown as FastifyInstance);
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("strict-transport-security", STRICT_TRANSPORT_SECURITY);
    return payload;
  });
  await app.register(fastifyWebsocket, {
    options: {
      maxPayload: MAX_STATE_SYNC_MESSAGE_BYTES,
      perMessageDeflate: STATE_SYNC_PER_MESSAGE_DEFLATE,
    },
    // An error on an open socket, for example a message over `maxPayload`. `ws` has already
    // started the close handshake for its own protocol errors, so only a socket that is still
    // open is terminated. The log names the error code only.
    errorHandler: (error, socket, request) => {
      request.log.warn({ error: describeError(error) }, "A State_Sync socket failed.");
      if (socket.readyState === socket.OPEN) {
        socket.terminate();
      }
    },
    preClose: async function closeStateSyncSockets(this: FastifyInstance) {
      const server = this.websocketServer;
      await closeSockets(server.clients, gracePeriodMs);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });

  // The gate comes after `@fastify/websocket`, whose own onRequest hook marks an upgrade request so
  // that its onResponse hook destroys the socket of an upgrade that the gate refuses, and before
  // every route (file header).
  await registerAccessGate(app, options.accessGate);
  registerStateSyncSocket(app, {
    hub: options.hub,
    sessionClients: options.sessionClients ?? new SessionClients({ hub: options.hub }),
  });
  if (options.hallRoutes !== undefined) {
    registerHallRoutes(app, options.hallRoutes);
  }
  await options.routes?.(app);
  if (options.clientAssetsDir !== undefined) {
    const root = options.clientAssetsDir;
    await app.register(fastifyStatic, {
      root,
      prefix: "/",
      index: "index.html",
      list: false,
      dotfiles: "ignore",
      decorateReply: false,
      // `setHeaders` sets the one `cache-control` of each file in place of `send`'s own.
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        reply.header("cache-control", clientAssetCacheControl(root, filePath));
      },
    });
  }
  return app;
}
