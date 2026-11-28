// Unit tests of the hall data routes (tasks.md, task 16.3; Req 7.1, 8.1, 8.2, 8.15, 8.24). The hall
// of `test/support/sync-hall.ts` runs through a real StateSync on fake time, whose sink feeds the
// HallDataService and the Search_Service, and the routes are reached through `createServer` and
// `inject`.
import { gunzipSync } from "node:zlib";
import {
  COMPUTE_KINDS,
  type DataHallId,
  type DataHallListResponse,
  encodeSearchCursor,
  HALL_DATA_ROUTES,
  type LayoutAndState,
  layoutAndStatePath,
  MAX_DATA_HALL_ID_LENGTH,
  type ProviderOrder,
  SEARCH_CURSOR_PARAMETER,
  SEARCH_HALL_PARAMETER,
  SEARCH_PAGE_SIZE,
  SEARCH_QUERY_PARAMETER,
  type SearchCursor,
  type SearchResponse,
} from "@rackwalk/contract";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  CONNECTION,
  ek,
  hallEntities,
  hallInventory,
  host,
  inventoryOf,
  NOW,
  worldOf,
} from "../../test/support/sync-hall.js";
import { createTestSessions } from "../../test/support/test-session.js";
import { dataHallId } from "../core/keys.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { SearchService } from "../search/search-service.js";
import type { FullRefresh } from "../sync/apply-refresh.js";
import { fanOut } from "../sync/fan-out.js";
import { UpdateHub } from "../sync/hub.js";
import { StateSync, type StateSyncAdapter } from "../sync/state-sync.js";
import { createServer } from "./create-server.js";
import {
  type HallRoutesOptions,
  JSON_CONTENT_TYPE,
  negotiateEncoding,
  SEARCH_QUERY_ERRORS,
} from "./hall-routes.js";

const HALL_1 = dataHallId(CONNECTION, "region-1");
/** The public URL of the test server, whose origin the access gate expects. */
const PUBLIC_URL = "https://rackwalk.test.invalid";
const order = (value: number): ProviderOrder => ({ basis: "sequence", value });

const IDLE_ADAPTER: StateSyncAdapter = {
  readOne: () => Promise.reject(new Error("not used")),
};

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** The server over a StateSync that feeds both services, after one full refresh. */
async function harness(
  inventory: FullRefresh["inventory"] = hallInventory(),
  override: (services: HallRoutesOptions) => HallRoutesOptions = (services) => services,
) {
  const { time } = fakeAdapterRuntime(NOW);
  const holder: { hallData?: HallDataService; search?: SearchService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: fanOut(
      (emission) => holder.hallData?.sink(emission),
      (emission) => holder.search?.apply(emission),
    ),
  });
  const hallData = new HallDataService({ source: sync, registry: FIXTURE_REGISTRY });
  const search = new SearchService(FIXTURE_REGISTRY);
  holder.hallData = hallData;
  holder.search = search;
  sync.addConnection({ ...worldOf(), connectionName: "Lab" }, IDLE_ADAPTER);
  sync.applyFullRefresh(CONNECTION, { inventory, order: order(1) });
  const app = await server({ hallRoutes: override({ hallData, search }) });
  return { app, hallData, search };
}

/**
 * The server behind the access gate, with every request sent with a Member's Session cookie
 * (`test/support/test-session.ts`), so the routes' own answers are tested.
 */
async function server(options: { hallRoutes?: HallRoutesOptions } = {}) {
  const sessions = await createTestSessions();
  const fastify = await createServer({
    hub: new UpdateHub({ isDataHall: () => false }),
    accessGate: { sessions: sessions.store, audit: sessions.audit, publicUrl: PUBLIC_URL },
    plainHttpForTests: true,
    ...options,
  });
  apps.push(fastify);
  const { cookie } = sessions.start("Member");
  return {
    inject: (request: InjectOptions): Promise<LightMyRequestResponse> =>
      fastify.inject({ ...request, headers: { ...request.headers, cookie } }),
  };
}

async function serialized(hallData: HallDataService, id: DataHallId) {
  // The test Session is a Member's, so the routes answer with the member view; the hall carries
  // no Unavailable error, so both views share these Buffers.
  const lookup = await hallData.layoutAndState(id, "member");
  if (!lookup.found) {
    throw new Error("expected the Data_Hall to be found");
  }
  return lookup.response;
}

describe("negotiateEncoding (RFC 9110, section 12.5.3)", () => {
  it.each([
    [undefined, "identity"],
    ["", "identity"],
    ["gzip", "gzip"],
    ["gzip, deflate, br, zstd", "gzip"],
    ["GZip;Q=0.8", "gzip"],
    ["x-gzip", "gzip"],
    [" br ; q=1 , gzip ; q=0.001 ", "gzip"],
    ["gzip;q=0", "identity"],
    ["gzip;q=0.000", "identity"],
    ["gzip;q=1.5", "identity"],
    ["gzip;q=abc", "identity"],
    ["gzip;q=", "identity"],
    ["*", "gzip"],
    ["*;q=0", "identity"],
    ["*, gzip;q=0", "identity"],
    ["identity", "identity"],
    ["br, deflate", "identity"],
    ["gzip;q=0.5, identity;q=0.9", "identity"],
    ["gzip;q=0.9, identity;q=0.9", "gzip"],
    ["gzip;q=0.5, *;q=0.9", "identity"],
    ["identity;q=0, gzip;q=0", "identity"],
    ["gzip;q=0, gzip;q=1", "gzip"],
  ] as const)("%j gives %s", (header, expected) => {
    expect(negotiateEncoding(header)).toBe(expected);
  });

  it("reads repeated header lines together", () => {
    expect(negotiateEncoding(["br", "gzip"])).toBe("gzip");
    expect(negotiateEncoding(["br", "identity"])).toBe("identity");
  });
});

describe("GET the Data_Hall list (Req 8.1)", () => {
  it("returns every Data_Hall with its fields and the public Extension parts", async () => {
    const { app, hallData } = await harness();
    const response = await app.inject({ method: "GET", url: HALL_DATA_ROUTES.dataHallList });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json<DataHallListResponse>();
    expect(body).toEqual(JSON.parse(JSON.stringify(hallData.dataHallList())));
    expect(body.dataHalls.find(({ id }) => id === HALL_1)).toEqual({
      id: HALL_1,
      regionName: "region-1",
      connectionId: CONNECTION,
      connectionName: "Lab",
      health: expect.any(String),
    });
    expect(body.extensions.length).toBeGreaterThan(0);
  });
});

describe("GET the Layout and state of one Data_Hall (Req 7.1, 8.2)", () => {
  it("sends the memoized JSON without a coding when the request does not accept gzip", async () => {
    const { app, hallData } = await harness();
    const { json } = await serialized(hallData, HALL_1);
    for (const headers of [{}, { "accept-encoding": "identity" }, { "accept-encoding": "br" }]) {
      const response = await app.inject({
        method: "GET",
        url: layoutAndStatePath(HALL_1),
        headers,
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
      expect(response.headers["content-encoding"]).toBeUndefined();
      expect(response.headers.vary).toBe("accept-encoding");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["content-length"]).toBe(String(json.length));
      expect(response.rawPayload.equals(json)).toBe(true);
      expect(response.json<LayoutAndState>().dataHall.id).toBe(HALL_1);
    }
  });

  it("sends the memoized gzip copy when the request accepts gzip", async () => {
    const { app, hallData } = await harness();
    const { json, gzip } = await serialized(hallData, HALL_1);
    for (const acceptEncoding of ["gzip, deflate, br", "*", "br;q=1, GZIP;q=0.5"]) {
      const response = await app.inject({
        method: "GET",
        url: layoutAndStatePath(HALL_1),
        headers: { "accept-encoding": acceptEncoding },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
      expect(response.headers["content-encoding"]).toBe("gzip");
      expect(response.headers.vary).toBe("accept-encoding");
      expect(response.headers["content-length"]).toBe(String(gzip.length));
      expect(response.rawPayload.equals(gzip)).toBe(true);
      expect(gunzipSync(response.rawPayload).equals(json)).toBe(true);
    }
  });

  it("decodes a percent-encoded identifier that holds reserved characters", async () => {
    const region = "eu/west?1#a%3A b";
    const { app } = await harness(inventoryOf([...hallEntities(), host("h9", region)]));
    const id = dataHallId(CONNECTION, region);
    const response = await app.inject({ method: "GET", url: layoutAndStatePath(id) });

    expect(response.statusCode).toBe(200);
    expect(response.json<LayoutAndState>().dataHall.id).toBe(id);
    expect(response.json<LayoutAndState>().entities.map(({ key }) => key)).toEqual([ek("h9")]);
  });

  it("answers HEAD with the headers and no body", async () => {
    const { app, hallData } = await harness();
    const { json } = await serialized(hallData, HALL_1);
    const response = await app.inject({ method: "HEAD", url: layoutAndStatePath(HALL_1) });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
    expect(response.headers["content-length"]).toBe(String(json.length));
    expect(response.rawPayload.length).toBe(0);
  });

  it("answers 404 for an identifier of no Data_Hall, without repeating it", async () => {
    const { app } = await harness();
    for (const id of [dataHallId(CONNECTION, "region-9"), "no-such-hall" as DataHallId]) {
      const response = await app.inject({ method: "GET", url: layoutAndStatePath(id) });

      expect(response.statusCode).toBe(404);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        statusCode: 404,
        error: "Not Found",
        message: "No Data_Hall has this identifier.",
      });
    }
  });

  it("answers an identifier that does not decode or is too long with a fixed message", async () => {
    const { app } = await harness();
    const badUrl = await app.inject({
      method: "GET",
      url: "/api/data-halls/conn-1%3Aregion%E0%A4",
    });
    expect(badUrl.statusCode).toBe(400);
    expect(badUrl.body).not.toContain("region");

    const longId = `conn-1:${"r".repeat(MAX_DATA_HALL_ID_LENGTH)}` as DataHallId;
    const tooLong = await app.inject({ method: "GET", url: layoutAndStatePath(longId) });
    expect(tooLong.statusCode).toBe(414);
    expect(tooLong.body).not.toContain("rrrr");
  });

  it("answers 500 with a fixed message when the response cannot be built", async () => {
    const { app } = await harness(hallInventory(), ({ hallData, search }) => ({
      search,
      hallData: {
        dataHallList: () => hallData.dataHallList(),
        layoutAndState: () => Promise.reject(Object.assign(new Error("detail"), { code: "Z_BUF" })),
      },
    }));
    const response = await app.inject({ method: "GET", url: layoutAndStatePath(HALL_1) });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      statusCode: 500,
      error: "Internal Server Error",
      message: "The Layout and state could not be built.",
    });
  });
});

describe("GET search (Req 8.15, 8.24)", () => {
  const searchUrl = (query: string) => `${HALL_DATA_ROUTES.search}?${query}`;

  it("returns the records that match the term, with the total and no next cursor", async () => {
    const { app, search } = await harness();
    const response = await app.inject({ method: "GET", url: searchUrl("q=H1&page=2") });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json<SearchResponse>();
    expect(body).toEqual(JSON.parse(JSON.stringify(search.searchPage({ term: "H1" }))));
    expect(body.results.map(({ key }) => key)).toEqual([ek("h1")]);
    expect(body.total).toBe(1);
    expect(body.nextCursor).toBeUndefined();
    expect(body.results[0]).toMatchObject({
      kind: COMPUTE_KINDS.host,
      name: "h1",
      dataHall: HALL_1,
    });
  });

  it("orders the current Data_Hall's matches first and continues after the cursor (hall-view Req 2.10, 2.11)", async () => {
    const { app, search } = await harness();
    const hall2 = dataHallId(CONNECTION, "region-2");
    const query = (extra: Record<string, string>) =>
      searchUrl(new URLSearchParams({ [SEARCH_QUERY_PARAMETER]: "v", ...extra }).toString());

    const first = await app.inject({
      method: "GET",
      url: query({ [SEARCH_HALL_PARAMETER]: hall2 }),
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json<SearchResponse>();
    expect(firstBody).toEqual(
      JSON.parse(JSON.stringify(search.searchPage({ term: "v", currentDataHall: hall2 }))),
    );
    expect(firstBody.results.map(({ key }) => key)).toEqual([
      ek("v4"),
      ek("v1"),
      ek("v2"),
      ek("v3"),
    ]);
    expect(firstBody.total).toBe(4);

    // The sort key of v4, the last match of the current Data_Hall: the page after it holds the rest.
    const after: SearchCursor = {
      equalsTerm: false,
      inCurrentDataHall: true,
      name: "v4",
      providerId: "v4",
      key: ek("v4"),
    };
    const next = await app.inject({
      method: "GET",
      url: query({
        [SEARCH_HALL_PARAMETER]: hall2,
        [SEARCH_CURSOR_PARAMETER]: encodeSearchCursor(after),
      }),
    });
    expect(next.statusCode).toBe(200);
    const nextBody = next.json<SearchResponse>();
    expect(nextBody).toEqual(
      JSON.parse(JSON.stringify(search.searchPage({ term: "v", currentDataHall: hall2, after }))),
    );
    expect(nextBody.results.map(({ key }) => key)).toEqual([ek("v1"), ek("v2"), ek("v3")]);
    expect(nextBody.total).toBe(4);
  });

  it("answers 400 for a cursor that is no valid SearchCursor, without repeating it", async () => {
    const { app } = await harness();
    for (const cursor of ["secret-not-json", '{"secret":1}', "[]", '{"equalsTerm":"secret"}']) {
      const response = await app.inject({
        method: "GET",
        url: searchUrl(
          new URLSearchParams({
            [SEARCH_QUERY_PARAMETER]: "v",
            [SEARCH_CURSOR_PARAMETER]: cursor,
          }).toString(),
        ),
      });
      expect(response.statusCode).toBe(400);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message: SEARCH_QUERY_ERRORS.cursor,
      });
      expect(response.body).not.toContain("secret");
    }
  });

  it("pages at most 100 results with the total and follows the returned cursor (hall-view Req 2.6, 2.11)", async () => {
    const webHosts = Array.from({ length: 230 }, (_, index) =>
      host(`web-${String(index).padStart(3, "0")}`),
    );
    const { app, search } = await harness(inventoryOf([...hallEntities(), ...webHosts]));
    const pages: SearchResponse[] = [];
    let cursor: SearchCursor | undefined;
    do {
      const parameters = new URLSearchParams({ [SEARCH_QUERY_PARAMETER]: "web" });
      if (cursor !== undefined) {
        parameters.set(SEARCH_CURSOR_PARAMETER, encodeSearchCursor(cursor));
      }
      const response = await app.inject({ method: "GET", url: searchUrl(parameters.toString()) });
      expect(response.statusCode).toBe(200);
      const body = response.json<SearchResponse>();
      expect(body).toEqual(
        JSON.parse(
          JSON.stringify(
            search.searchPage({ term: "web", ...(cursor !== undefined ? { after: cursor } : {}) }),
          ),
        ),
      );
      pages.push(body);
      cursor = body.nextCursor;
    } while (cursor !== undefined && pages.length < 10);

    expect(SEARCH_PAGE_SIZE).toBe(100);
    expect(pages.map(({ results }) => results.length)).toEqual([100, 100, 30]);
    expect(pages.map(({ total }) => total)).toEqual([230, 230, 230]);
    expect(pages.flatMap(({ results }) => results.map(({ key }) => key))).toEqual(
      webHosts.map(({ key }) => key),
    );
  });

  it("answers 400 for an invalid or repeated current Data_Hall, without repeating it", async () => {
    const { app } = await harness();
    const queries = [
      { [SEARCH_HALL_PARAMETER]: "" },
      { [SEARCH_HALL_PARAMETER]: `secret-${"r".repeat(MAX_DATA_HALL_ID_LENGTH)}` },
      // An invalid current Data_Hall and an invalid cursor: the Data_Hall's message wins.
      { [SEARCH_HALL_PARAMETER]: "", [SEARCH_CURSOR_PARAMETER]: "secret-not-json" },
    ];
    const urls = [
      ...queries.map((extra) =>
        searchUrl(new URLSearchParams({ [SEARCH_QUERY_PARAMETER]: "v", ...extra }).toString()),
      ),
      searchUrl(`q=v&${SEARCH_HALL_PARAMETER}=conn-1:secret-a&${SEARCH_HALL_PARAMETER}=conn-1:b`),
    ];
    for (const url of urls) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(400);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message: SEARCH_QUERY_ERRORS.dataHall,
      });
      expect(response.body).not.toContain("secret");
    }
  });

  it("answers 400 for a repeated cursor, even when each copy is valid", async () => {
    const { app } = await harness();
    const cursor = (name: string): SearchCursor => ({
      equalsTerm: false,
      inCurrentDataHall: false,
      name,
      providerId: name,
      key: ek(name),
    });
    const parameters = new URLSearchParams({ [SEARCH_QUERY_PARAMETER]: "v" });
    parameters.append(SEARCH_CURSOR_PARAMETER, encodeSearchCursor(cursor("secret-v1")));
    parameters.append(SEARCH_CURSOR_PARAMETER, encodeSearchCursor(cursor("secret-v2")));
    const response = await app.inject({ method: "GET", url: searchUrl(parameters.toString()) });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message: SEARCH_QUERY_ERRORS.cursor,
    });
    expect(response.body).not.toContain("secret");
  });

  it("returns no results for an empty or white-space term", async () => {
    const { app } = await harness();
    for (const query of ["q=", "q=%20%20", "q=+"]) {
      const response = await app.inject({ method: "GET", url: searchUrl(query) });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ results: [], total: 0 });
    }
  });

  it("answers 400 for a missing or repeated term, without repeating the input", async () => {
    const { app } = await harness();
    for (const query of ["", "term=h1", "q=secret-a&q=secret-b"]) {
      const response = await app.inject({ method: "GET", url: searchUrl(query) });
      expect(response.statusCode).toBe(400);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toMatchObject({ statusCode: 400, error: "Bad Request" });
      expect(response.body).not.toContain("secret");
    }
  });
});

describe("createServer without the hall data services", () => {
  it("registers no hall data route", async () => {
    const app = await server();
    const response = await app.inject({ method: "GET", url: HALL_DATA_ROUTES.dataHallList });
    expect(response.statusCode).toBe(404);
  });
});
