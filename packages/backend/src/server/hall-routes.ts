// The HTTP routes of the hall data (design.md, "HTTP and WebSocket server"; contract
// `HALL_DATA_ROUTES`; Req 7.1, 8.1, 8.2, 8.15, 8.24). `createServer` registers them when it is
// given the HallDataService and the Search_Service.
//
// - GET `HALL_DATA_ROUTES.dataHallList`: the `DataHallListResponse` of the HallDataService.
// - GET `HALL_DATA_ROUTES.layoutAndState`: the memoized Layout and state of one Data_Hall, or 404
//   for an identifier of no current Data_Hall. The client percent-encodes the identifier
//   (`layoutAndStatePath`), and the router decodes it, `%2F` and `%3A` included.
// - GET `HALL_DATA_ROUTES.search`: one page of the `SearchResponse` for the term in the
//   `SEARCH_QUERY_PARAMETER` query parameter (hall-view Req 2.6, 2.10, 2.11, 2.12; hall-view design
//   choice 24). The optional `SEARCH_HALL_PARAMETER` names the current Data_Hall, whose matches
//   come first; it is validated as the Layout and state route validates a Data_Hall identifier,
//   and an identifier of no current Data_Hall is valid and simply puts no match first. The
//   optional `SEARCH_CURSOR_PARAMETER` holds the `nextCursor` of the previous page, as
//   `encodeSearchCursor` wrote it, and asks for the page after it. The response is the
//   Search_Service's `searchPage`: at most `SEARCH_PAGE_SIZE` results, the total of all matches,
//   and the next cursor where more matches follow. A term that is empty or white space only finds
//   nothing (200 with no results and a total of 0). A missing or repeated term, a repeated or
//   invalid Data_Hall identifier, and a repeated cursor or one that is no valid `SearchCursor` are
//   each a 400. Other query parameters are ignored.
//
// Validation. The route parameter and the query string pass through Zod schemas in the handlers.
// An invalid one is a 400 whose message is fixed text that does not repeat the input
// (`http-errors.ts`). The router itself answers an identifier longer than
// `MAX_DATA_HALL_ID_LENGTH` with a 414, because `createServer` sets `maxParamLength` to it. A
// query parameter is not a path parameter, so the search route's own schema caps the length of the
// current Data_Hall's identifier at the same `MAX_DATA_HALL_ID_LENGTH`, and answers a longer one
// with a 400.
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
//
// - GET `HALL_DATA_ROUTES.consoleLink`: the `ConsoleLinkResponse` of the entity or Component whose
//   key is in `CONSOLE_LINK_KEY_PARAMETER` (hall-polish Req 19.5, 19.6, 19.10, 19.12; design
//   choice 20). The route finds the item in the current Inventory of the Cloud_Connection whose
//   keys start like the key, and asks that Cloud_Connection's Cloud_Adapter for the address that
//   the Provider_Support of the item's kind builds from the item's provider identifier, Region,
//   and kind (with the provider identifier of its entity for a Component). Nothing is requested
//   from the provider. The route returns the address only where `allowedConsoleLink` accepts it
//   for the Cloud_Connection's adapter type and the item's Region; an address that it refuses is
//   recorded for Administrators (`ConsoleLinkRecords`, which keeps only its scheme and host) and
//   answered as no Console_Link. A key of no current entity or Component, a Link's key among
//   them, a Cloud_Connection of the Simulated_Adapter, a Cloud_Adapter without a builder, and a
//   builder that builds none are all answered `{ consoleLink: null }` with 200. A missing,
//   repeated, empty, or over-long key is a 400. The address is never logged.
//
// Access (access-and-audit design choices 3, 8, and 9; Req 2.4, 2.6). Every route here declares
// `{ kind: "action", action: "view-data-halls" }`, which the Permission_Matrix permits for every
// Role, so the access gate lets every signed-in User through. The Layout and state route serves
// the view of `request.session` (`viewOf`): `administrator` exactly when the Role's permitted
// actions include `view-administrator-records`, else `member`, which receives the
// Cloud_Connection_Status without the Unavailable error. A request without a Session gets the
// `member` view; behind the gate no such request reaches the handler.
import {
  allowedConsoleLink,
  type CloudAdapter,
  type CloudAdapterType,
  type CloudConnection,
  CONSOLE_LINK_KEY_PARAMETER,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type ConsoleLinkResponse,
  type ConsoleLinkTarget,
  type DataHallId,
  decodeSearchCursor,
  type Entity,
  type EntityKey,
  HALL_DATA_ROUTES,
  type Inventory,
  MAX_DATA_HALL_ID_LENGTH,
  type ProviderId,
  SEARCH_CURSOR_PARAMETER,
  SEARCH_HALL_PARAMETER,
  SEARCH_QUERY_PARAMETER,
  type SearchResponse,
} from "@rackwalk/contract";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Clock } from "../adapters/runtime.js";
import type { ConsoleLinkRecords } from "../administration/records.js";
import type { AccessDeclaration } from "../auth/decide-access.js";
import { entityKey } from "../core/keys.js";
import type { HallDataService, LayoutAndStateLookup } from "../hall-data/hall-data-service.js";
import type { SearchService } from "../search/search-service.js";
import { viewOf } from "../sync/project.js";
import { describeError, httpErrorBody } from "./http-errors.js";

/** The `content-type` of every JSON response of the hall data routes. */
export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

/** The `cache-control` of every response of the hall data routes (file header, "Caching"). */
export const HALL_DATA_CACHE_CONTROL = "no-store";

/** The access declaration of every hall data route and the search route (file header, "Access"). */
export const HALL_DATA_ACCESS: AccessDeclaration = Object.freeze({
  kind: "action",
  action: "view-data-halls",
});

/** The route options that carry `HALL_DATA_ACCESS`. */
const ROUTE_OPTIONS = { config: { access: HALL_DATA_ACCESS } } as const;

/** The services that the hall data routes read. */
export interface HallRoutesOptions {
  readonly hallData: Pick<HallDataService, "dataHallList" | "layoutAndState">;
  /**
   * The Search_Service, whose `searchPage` the search route calls with the term, the current
   * Data_Hall, and the decoded cursor of the request (file header).
   */
  readonly search: Pick<SearchService, "searchPage">;
  /**
   * What the Console_Link route reads (file header). Without it the route still answers, with no
   * Console_Link for every key.
   */
  readonly consoleLinks?: ConsoleLinkRouteOptions;
}

/** What the Console_Link route reads: the State_Sync, the Inventory_Service, and the records. */
export interface ConsoleLinkRouteOptions {
  /** The Cloud_Connections whose current Inventory the State_Sync holds (`StateSync`). */
  readonly stateSync: {
    readonly connectionIds: readonly ConnectionId[];
    state(
      connectionId: ConnectionId,
    ): { readonly inventory: Pick<Inventory, "entities" | "components"> } | undefined;
  };
  /** The registered Cloud_Connections with their Cloud_Adapters (`InventoryService`). */
  readonly connections: {
    connection(connectionId: ConnectionId):
      | {
          readonly connection: Pick<CloudConnection, "adapterType">;
          readonly adapter: Pick<CloudAdapter, "consoleLink">;
        }
      | undefined;
  };
  /** Where an address outside the rules is recorded for Administrators. */
  readonly records: Pick<ConsoleLinkRecords, "record">;
  readonly clock: Clock;
}

/** The longest key that the Console_Link route accepts. */
export const MAX_CONSOLE_LINK_KEY_LENGTH = 1024;

/**
 * The query string of the Console_Link route: exactly one key of 1 to
 * `MAX_CONSOLE_LINK_KEY_LENGTH` characters. A repeated parameter arrives as an array and fails.
 */
export const consoleLinkQuerySchema = z.object({
  [CONSOLE_LINK_KEY_PARAMETER]: z.string().min(1).max(MAX_CONSOLE_LINK_KEY_LENGTH),
});

/** The fixed message of the Console_Link route's 400. */
export const CONSOLE_LINK_QUERY_ERROR = `The Console_Link needs exactly one "${CONSOLE_LINK_KEY_PARAMETER}" query parameter with an entity or Component key.`;

/** The answer for an item without a Console_Link. */
const NO_CONSOLE_LINK: ConsoleLinkResponse = Object.freeze({ consoleLink: null });

/** An entity or Component of a current Inventory, with the entity's Region for a Component. */
interface ConsoleLinkItem {
  readonly kind: Entity["kind"];
  readonly providerId: ProviderId;
  readonly entityProviderId?: ProviderId;
  readonly region: string;
}

const CONSOLE_LINK_INDEX = new WeakMap<
  Pick<Inventory, "entities" | "components">,
  Map<string, ConsoleLinkItem>
>();

/** The entities and Components of an Inventory by key, built once per Inventory. */
function consoleLinkIndexOf(
  inventory: Pick<Inventory, "entities" | "components">,
): Map<string, ConsoleLinkItem> {
  let index = CONSOLE_LINK_INDEX.get(inventory);
  if (index === undefined) {
    index = new Map();
    const entities = new Map<EntityKey, Entity>();
    for (const entity of inventory.entities) {
      entities.set(entity.key, entity);
      index.set(entity.key, {
        kind: entity.kind,
        providerId: entity.providerId,
        region: entity.region,
      });
    }
    for (const component of inventory.components as readonly Component[]) {
      const entity = entities.get(component.entityKey);
      if (entity === undefined) continue;
      index.set(component.key, {
        kind: component.kind,
        providerId: component.providerId,
        entityProviderId: entity.providerId,
        region: entity.region,
      });
    }
    CONSOLE_LINK_INDEX.set(inventory, index);
  }
  return index;
}

/** What `consoleLinkResponse` needs of one item and its Cloud_Connection. */
export interface ConsoleLinkRequest {
  readonly connectionId: ConnectionId;
  readonly adapterType: CloudAdapterType;
  readonly itemKey: EntityKey | ComponentKey;
  readonly target: ConsoleLinkTarget;
  readonly adapter: Pick<CloudAdapter, "consoleLink">;
  readonly records: Pick<ConsoleLinkRecords, "record">;
  /** Epoch milliseconds, for the record of a refused address. */
  readonly now: number;
}

/**
 * The Console_Link of one item (hall-polish Req 19.5, 19.6, 19.10, 19.12): the address that the
 * Cloud_Adapter's builder returns where `allowedConsoleLink` accepts it, else no Console_Link. An
 * address that the rules refuse is recorded. The Simulated_Adapter's Cloud_Connections and
 * Cloud_Adapters without a builder give no Console_Link, and nothing calls the provider.
 */
export function consoleLinkResponse(request: ConsoleLinkRequest): ConsoleLinkResponse {
  const { adapterType, adapter, target } = request;
  if (adapterType === "simulated" || adapter.consoleLink === undefined) {
    return NO_CONSOLE_LINK;
  }
  let address: unknown;
  try {
    address = adapter.consoleLink(target);
  } catch {
    return NO_CONSOLE_LINK;
  }
  if (typeof address !== "string") {
    return NO_CONSOLE_LINK;
  }
  if (!allowedConsoleLink(address, adapterType, target.region)) {
    request.records.record({
      connectionId: request.connectionId,
      itemKey: request.itemKey,
      itemKind: target.kind,
      adapterType,
      region: target.region,
      address,
      at: request.now,
    });
    return NO_CONSOLE_LINK;
  }
  return { consoleLink: { address, adapterType, region: target.region } };
}

/** The Console_Link of the entity or Component with the key, by the file header. */
function consoleLinkOfKey(
  options: ConsoleLinkRouteOptions | undefined,
  key: string,
): ConsoleLinkResponse {
  if (options === undefined) return NO_CONSOLE_LINK;
  // The encoded Cloud_Connection identifier holds no `:`, so at most one prefix matches.
  const connectionId = options.stateSync.connectionIds.find((id) =>
    key.startsWith(entityKey(id, "" as ProviderId)),
  );
  if (connectionId === undefined) return NO_CONSOLE_LINK;
  const state = options.stateSync.state(connectionId);
  const item = state === undefined ? undefined : consoleLinkIndexOf(state.inventory).get(key);
  const runtime = options.connections.connection(connectionId);
  if (item === undefined || runtime === undefined) return NO_CONSOLE_LINK;
  return consoleLinkResponse({
    connectionId,
    adapterType: runtime.connection.adapterType,
    itemKey: key as EntityKey | ComponentKey,
    target: {
      kind: item.kind,
      providerId: item.providerId,
      ...(item.entityProviderId !== undefined ? { entityProviderId: item.entityProviderId } : {}),
      region: item.region,
    },
    adapter: runtime.adapter,
    records: options.records,
    now: options.clock.now(),
  });
}

/** A Data_Hall identifier as the routes accept it: 1 to `MAX_DATA_HALL_ID_LENGTH` characters. */
const dataHallIdSchema = z
  .string()
  .min(1)
  .max(MAX_DATA_HALL_ID_LENGTH)
  .transform((value) => value as DataHallId);

/** The route parameters of the Layout and state route. */
export const layoutAndStateParamsSchema = z.strictObject({
  dataHallId: dataHallIdSchema,
});

/**
 * The text of `SEARCH_CURSOR_PARAMETER`, decoded by `decodeSearchCursor` (which validates it with
 * `searchCursorSchema`) into the `SearchCursor` after which the page starts.
 */
const searchCursorParameterSchema = z.string().transform((text, context) => {
  const cursor = decodeSearchCursor(text);
  if (cursor === undefined) {
    context.addIssue({ code: "custom", message: "The search cursor is not valid." });
    return z.NEVER;
  }
  return cursor;
});

/**
 * The query string of the search route: exactly one term, at most one current Data_Hall, and at
 * most one cursor. A repeated parameter arrives as an array and fails. Other parameters are ignored.
 */
export const searchQuerySchema = z.object({
  [SEARCH_QUERY_PARAMETER]: z.string(),
  [SEARCH_HALL_PARAMETER]: dataHallIdSchema.optional(),
  [SEARCH_CURSOR_PARAMETER]: searchCursorParameterSchema.optional(),
});

/** The fixed messages of the search route's 400s, one per query parameter (file header). */
export const SEARCH_QUERY_ERRORS = {
  term: `The search needs exactly one "${SEARCH_QUERY_PARAMETER}" query parameter.`,
  dataHall: `The "${SEARCH_HALL_PARAMETER}" query parameter is not a valid Data_Hall identifier.`,
  cursor: `The "${SEARCH_CURSOR_PARAMETER}" query parameter is not a valid search cursor.`,
} as const;

/**
 * The fixed message for a search query that failed `searchQuerySchema`: that of the term where the
 * term failed, else that of the current Data_Hall, else that of the cursor.
 */
function searchQueryError(issues: readonly z.core.$ZodIssue[]): string {
  const failed = new Set(issues.map(({ path }) => path[0]));
  if (!failed.has(SEARCH_QUERY_PARAMETER)) {
    if (failed.has(SEARCH_HALL_PARAMETER)) {
      return SEARCH_QUERY_ERRORS.dataHall;
    }
    if (failed.has(SEARCH_CURSOR_PARAMETER)) {
      return SEARCH_QUERY_ERRORS.cursor;
    }
  }
  return SEARCH_QUERY_ERRORS.term;
}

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
  const { hallData, search, consoleLinks } = options;

  app.get(HALL_DATA_ROUTES.dataHallList, ROUTE_OPTIONS, async (_request, reply) =>
    reply.header("cache-control", HALL_DATA_CACHE_CONTROL).send(hallData.dataHallList()),
  );

  app.get(HALL_DATA_ROUTES.layoutAndState, ROUTE_OPTIONS, async (request, reply) => {
    const params = layoutAndStateParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "The Data_Hall identifier is not valid.");
    }
    let lookup: LayoutAndStateLookup;
    try {
      lookup = await hallData.layoutAndState(params.data.dataHallId, viewOf(request.session));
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

  app.get(HALL_DATA_ROUTES.search, ROUTE_OPTIONS, async (request, reply) => {
    const query = searchQuerySchema.safeParse(request.query);
    if (!query.success) {
      return sendError(reply, 400, searchQueryError(query.error.issues));
    }
    const currentDataHall = query.data[SEARCH_HALL_PARAMETER];
    const after = query.data[SEARCH_CURSOR_PARAMETER];
    const response: SearchResponse = search.searchPage({
      term: query.data[SEARCH_QUERY_PARAMETER],
      ...(currentDataHall !== undefined ? { currentDataHall } : {}),
      ...(after !== undefined ? { after } : {}),
    });
    return reply.header("cache-control", HALL_DATA_CACHE_CONTROL).send(response);
  });

  app.get(HALL_DATA_ROUTES.consoleLink, ROUTE_OPTIONS, async (request, reply) => {
    const query = consoleLinkQuerySchema.safeParse(request.query);
    if (!query.success) {
      return sendError(reply, 400, CONSOLE_LINK_QUERY_ERROR);
    }
    const response = consoleLinkOfKey(consoleLinks, query.data[CONSOLE_LINK_KEY_PARAMETER]);
    return reply.header("cache-control", HALL_DATA_CACHE_CONTROL).send(response);
  });
}
