// Unit tests of the static route of `createServer` (hall-view tasks.md, task 1.7; hall-view design,
// "Backend and contract changes this spec requires"). A temporary directory stands in for the
// client build: an `index.html`, one content-hashed file under `assets/`, and a file at the path
// of the Data_Hall list route, which must not shadow that route. The hall data routes run over a
// real HallDataService and Search_Service of a StateSync without Cloud_Connections.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HALL_DATA_ROUTES } from "@rackwalk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { NOW } from "../../test/support/sync-hall.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { SearchService } from "../search/search-service.js";
import { UpdateHub } from "../sync/hub.js";
import { StateSync } from "../sync/state-sync.js";
import {
  createServer,
  HASHED_ASSETS_DIRECTORY,
  IMMUTABLE_ASSET_CACHE_CONTROL,
  REVALIDATED_ASSET_CACHE_CONTROL,
} from "./create-server.js";

const INDEX_HTML = '<!doctype html><html><head><script src="/assets/index-B4x9.js"></script>';
const ASSET_PATH = `${HASHED_ASSETS_DIRECTORY}/index-B4x9.js`;
const ASSET_JS = 'console.log("rackwalk");\n';

const apps: FastifyInstance[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** A temporary client build directory (file header). */
async function clientBuild(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "rackwalk-client-"));
  directories.push(root);
  await writeFile(join(root, "index.html"), INDEX_HTML);
  await mkdir(join(root, HASHED_ASSETS_DIRECTORY));
  await writeFile(join(root, ASSET_PATH), ASSET_JS);
  await mkdir(join(root, "api"));
  await writeFile(join(root, "api", "data-halls"), "from the static route");
  return root;
}

/** The server with the hall data routes and, when given, the client assets directory. */
async function server(clientAssetsDir?: string) {
  const { time } = fakeAdapterRuntime(NOW);
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
  });
  const hallData = new HallDataService({ source: sync, registry: FIXTURE_REGISTRY });
  const app = await createServer({
    hub: new UpdateHub({ isDataHall: () => false }),
    hallRoutes: { hallData, search: new SearchService(FIXTURE_REGISTRY) },
    ...(clientAssetsDir !== undefined ? { clientAssetsDir } : {}),
  });
  apps.push(app);
  return { app, hallData };
}

describe("createServer with clientAssetsDir", () => {
  it("serves index.html at / with no-cache", async () => {
    const { app } = await server(await clientBuild());
    const response = await app.inject({ method: "GET", url: "/" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^text\/html/);
    expect(response.headers["cache-control"]).toBe(REVALIDATED_ASSET_CACHE_CONTROL);
    expect(response.body).toBe(INDEX_HTML);
  });

  it("serves a hashed asset with the immutable cache-control", async () => {
    const { app } = await server(await clientBuild());
    const response = await app.inject({ method: "GET", url: `/${ASSET_PATH}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/javascript/);
    expect(response.headers["cache-control"]).toBe(IMMUTABLE_ASSET_CACHE_CONTROL);
    expect(response.body).toBe(ASSET_JS);
  });

  it("leaves /api/data-halls to the hall data route", async () => {
    const { app, hallData } = await server(await clientBuild());
    const response = await app.inject({ method: "GET", url: HALL_DATA_ROUTES.dataHallList });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual(JSON.parse(JSON.stringify(hallData.dataHallList())));
    expect(response.body).not.toContain("from the static route");
  });
});

describe("createServer without clientAssetsDir", () => {
  it("answers / with 404", async () => {
    const { app } = await server();
    const response = await app.inject({ method: "GET", url: "/" });

    expect(response.statusCode).toBe(404);
  });
});
