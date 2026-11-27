// The HTTP routes of the hall data (design.md, "HTTP and WebSocket server"; contract
// `HALL_DATA_ROUTES`; Req 7.1, 8.1, 8.2, 8.15, 8.24). `createServer` registers them when it is
// given the HallDataService and the Search_Service.
//
// - GET `HALL_DATA_ROUTES.dataHallList`: the `DataHallListResponse` of the HallDataService.
// - GET `HALL_DATA_ROUTES.layoutAndState`: the memoized Layout and state of one Data_Hall, or 404
//   for an identifier of no current Data_Hall. The client percent-encodes the identifier
//   (`layoutAndStatePath`), and the router decodes it, `%2F` and `%3A` included.
// - GET `HALL_DATA_ROUTES.search`: the `SearchResponse` for the term in the `SEARCH_QUERY_PARAMETER`
//   query parameter. A term that is empty or white space only finds nothing (200 with no results);
//   a missing or repeated parameter is a 400. Other query parameters are ignored. The results come
//   in no particular order and without a cap; hall-view adds the order and the paging.
//
// Validation. The route parameter and the query string pass through Zod schemas in the handlers.
// An invalid one is a 400 whose message is fixed text that does not repeat the input
// (`http-errors.ts`). The router itself answers an identifier longer than
// `MAX_DATA_HALL_ID_LENGTH` with a 414, because `createServer` sets `maxParamLength` to it.
//
// The Layout and state (Req 7.1). The HallDataService hands every request the same two Buffers
// until the Data_Hall changes: the JSON and its gzip copy. The route sends one of them as it is,
// with `content-type: application/json; charset=utf-8`, and with `content-encoding: gzip` for the
// gzip copy; Fastify sets `content-length` from the Buffer. No compression plugin is registered,
// so nothing encodes the body a second time. Both forms carry `vary: accept-encoding`, because the
// body depends on that header.
//
// Accept-Encoding (RFC 9110, section 12.5.3; `negotiateEncoding`). The route serves gzip when the
// header gives gzip (or its alias x-gzip), or else `*`, a weight above 0, and identity no higher
// weight than gzip, where identity's weight is its own entry's, else that of `*`. Codings and the
// `q` parameter compare case-insensitively; an entry whose `q` is not a valid weight is ignored;
// of repeated entries for one coding the highest weight counts. Without the header, or with an
// empty one, the route serves the JSON. Where the header refuses both gzip and identity, the route
// disregards it and serves the JSON, as section 12.5.3 permits, rather than answering 406.
//
// Caching. Every response, errors included, carries `cache-control: no-store`: the hall data is
// live, the client applies the State_Sync updates to the response it loaded, and a stored copy
// would be stale and would keep the Inventory in the browser's cache.
//
// HEAD. Fastify adds a HEAD route for each GET route (`exposeHeadRoutes`), which runs the GET
// handler and sends its status and headers, `content-length` included, without the body.
//
// Failures. Should the HallDataService fail to build a response (its gzip compression failed), the
// route answers 500 with a fixed message and logs only the error's code or name.
import {
  type DataHallId,
  HALL_DATA_ROUTES,
  MAX_DATA_HALL_ID_LENGTH,
  SEARCH_QUERY_PARAMETER,
  type SearchResponse,
} from "@rackwalk/contract";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { HallDataService, LayoutAndStateLookup } from "../hall-data/hall-data-service.js";
import type { SearchService } from "../search/search-service.js";
import { describeError, httpErrorBody } from "./http-errors.js";

/** The `content-type` of every JSON response of the hall data routes. */
export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

/** The `cache-control` of every response of the hall data routes (file header, "Caching"). */
export const HALL_DATA_CACHE_CONTROL = "no-store";

/** The services that the hall data routes read. */
export interface HallRoutesOptions {
  readonly hallData: Pick<HallDataService, "dataHallList" | "layoutAndState">;
  readonly search: Pick<SearchService, "search">;
}

/** The route parameters of the Layout and state route. */
export const layoutAndStateParamsSchema = z.strictObject({
  dataHallId: z
    .string()
    .min(1)
    .max(MAX_DATA_HALL_ID_LENGTH)
    .transform((value) => value as DataHallId),
});

/** The query string of the search route; other parameters are ignored. */
export const searchQuerySchema = z.object({
  [SEARCH_QUERY_PARAMETER]: z.string(),
});

// ---------------------------------------------------------------------------------------------
// Accept-Encoding
// ---------------------------------------------------------------------------------------------

/** The content codings in which the Layout and state route can send its body. */
export type ResponseCoding = "gzip" | "identity";

/** A weight of RFC 9110, section 12.4.2: 0 to 1 with at most three decimals. */
const WEIGHT = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/** The weight of one element of Accept-Encoding, or undefined where its `q` is not valid. */
function weightOf(parameters: readonly string[]): number | undefined {
  for (const parameter of parameters) {
    const equals = parameter.indexOf("=");
    const name = (equals === -1 ? parameter : parameter.slice(0, equals)).trim().toLowerCase();
    if (name === "q") {
      const value = equals === -1 ? "" : parameter.slice(equals + 1).trim();
      return WEIGHT.test(value) ? Number(value) : undefined;
    }
  }
  return 1;
}

function higher(current: number | undefined, weight: number): number {
  return current === undefined ? weight : Math.max(current, weight);
}

/**
 * The coding in which to send the Layout and state for the request's Accept-Encoding header
 * (file header, "Accept-Encoding"). Pure.
 */
export function negotiateEncoding(header: string | readonly string[] | undefined): ResponseCoding {
  if (header === undefined) {
    return "identity";
  }
  const text = typeof header === "string" ? header : header.join(",");
  let gzip: number | undefined;
  let identity: number | undefined;
  let any: number | undefined;
  for (const element of text.split(",")) {
    const [rawCoding = "", ...parameters] = element.split(";");
    const coding = rawCoding.trim().toLowerCase();
    const weight = coding === "" ? undefined : weightOf(parameters);
    if (weight === undefined) {
      continue;
    }
    if (coding === "gzip" || coding === "x-gzip") {
      gzip = higher(gzip, weight);
    } else if (coding === "identity") {
      identity = higher(identity, weight);
    } else if (coding === "*") {
      any = higher(any, weight);
    }
  }
  const gzipWeight = gzip ?? any ?? 0;
  const identityWeight = identity ?? any;
  return gzipWeight > 0 && (identityWeight === undefined || gzipWeight >= identityWeight)
    ? "gzip"
    : "identity";
}

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

function sendError(
  reply: FastifyReply,
  statusCode: 400 | 404 | 500,
  message: string,
): FastifyReply {
  return reply
    .code(statusCode)
    .header("cache-control", HALL_DATA_CACHE_CONTROL)
    .send(httpErrorBody(statusCode, message));
}

/** Registers the hall data routes of the contract on the instance (file header). */
export function registerHallRoutes(app: FastifyInstance, options: HallRoutesOptions): void {
  const { hallData, search } = options;

  app.get(HALL_DATA_ROUTES.dataHallList, async (_request, reply) =>
    reply.header("cache-control", HALL_DATA_CACHE_CONTROL).send(hallData.dataHallList()),
  );

  app.get(HALL_DATA_ROUTES.layoutAndState, async (request, reply) => {
    const params = layoutAndStateParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "The Data_Hall identifier is not valid.");
    }
    let lookup: LayoutAndStateLookup;
    try {
      lookup = await hallData.layoutAndState(params.data.dataHallId);
    } catch (error) {
      request.log.error(
        { error: describeError(error) },
        "The Layout and state of a Data_Hall could not be built.",
      );
      return sendError(reply, 500, "The Layout and state could not be built.");
    }
    if (!lookup.found) {
      return sendError(reply, 404, "No Data_Hall has this identifier.");
    }
    reply
      .code(200)
      .header("content-type", JSON_CONTENT_TYPE)
      .header("cache-control", HALL_DATA_CACHE_CONTROL)
      .header("vary", "accept-encoding");
    if (negotiateEncoding(request.headers["accept-encoding"]) === "gzip") {
      return reply.header("content-encoding", "gzip").send(lookup.response.gzip);
    }
    return reply.send(lookup.response.json);
  });

  app.get(HALL_DATA_ROUTES.search, async (request, reply) => {
    const query = searchQuerySchema.safeParse(request.query);
    if (!query.success) {
      return sendError(
        reply,
        400,
        `The search needs exactly one "${SEARCH_QUERY_PARAMETER}" query parameter.`,
      );
    }
    const response: SearchResponse = { results: search.search(query.data[SEARCH_QUERY_PARAMETER]) };
    return reply.header("cache-control", HALL_DATA_CACHE_CONTROL).send(response);
  });
}
