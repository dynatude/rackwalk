// Unit tests of `createServer` (access-and-audit tasks.md, task 7.9; design choices 3 and 14;
// Req 1.1, 1.2, 1.9): the choice between TLS and the test option `plainHttpForTests`, an https
// server over a certificate made at test time (`test/support/self-signed-certificate.ts`), the
// `Strict-Transport-Security` header on every kind of response, and the declaration check of the
// access gate at server creation. The full TLS smoke test, with the refusal of a TLS 1.1 client
// and the startup faults, is task 9.7's.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { HALL_DATA_ROUTES } from "@rackwalk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { selfSignedCertificate } from "../../test/support/self-signed-certificate.js";
import { NOW } from "../../test/support/sync-hall.js";
import { createTestSessions, type TestSessions } from "../../test/support/test-session.js";
import { SecretValue } from "../config/secrets.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { SearchService } from "../search/search-service.js";
import { UpdateHub } from "../sync/hub.js";
import { StateSync } from "../sync/state-sync.js";
import {
  type CreateServerOptions,
  createServer,
  STRICT_TRANSPORT_SECURITY,
} from "./create-server.js";

const PUBLIC_URL = "https://rackwalk.test.invalid";

const apps: FastifyInstance[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** The options of a server with the hall data routes; `transport` chooses TLS or plain HTTP. */
async function serverOptions(
  transport: Pick<CreateServerOptions, "tls" | "plainHttpForTests">,
  extra: Partial<CreateServerOptions> = {},
): Promise<{ options: CreateServerOptions; sessions: TestSessions }> {
  const { time } = fakeAdapterRuntime(NOW);
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
  });
  const sessions = await createTestSessions();
  return {
    sessions,
    options: {
      hub: new UpdateHub({ isDataHall: () => false }),
      hallRoutes: {
        hallData: new HallDataService({ source: sync, registry: FIXTURE_REGISTRY }),
        search: new SearchService(FIXTURE_REGISTRY),
      },
      accessGate: { sessions: sessions.store, audit: sessions.audit, publicUrl: PUBLIC_URL },
      ...transport,
      ...extra,
    },
  };
}

async function started(options: CreateServerOptions): Promise<FastifyInstance> {
  const app = await createServer(options);
  apps.push(app);
  return app;
}

describe("createServer transport options (design choice 14)", () => {
  it("rejects options with neither tls nor plainHttpForTests", async () => {
    const { options } = await serverOptions({});
    await expect(createServer(options)).rejects.toThrow(RangeError);
  });

  it("rejects options with both tls and plainHttpForTests", async () => {
    const { certificatePem, privateKeyPem } = selfSignedCertificate();
    const { options } = await serverOptions({
      tls: { certificateChain: certificatePem, privateKey: new SecretValue(privateKeyPem) },
      plainHttpForTests: true,
    });
    await expect(createServer(options)).rejects.toThrow(RangeError);
  });

  it("serves https with TLS 1.2 or later and the HSTS header (Req 1.9)", async () => {
    const { certificatePem, privateKeyPem } = selfSignedCertificate();
    const { options } = await serverOptions({
      tls: { certificateChain: certificatePem, privateKey: new SecretValue(privateKeyPem) },
    });
    const app = await started(options);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    expect(address).toMatch(/^https:\/\//);

    const { statusCode, headers, protocol } = await new Promise<{
      statusCode: number | undefined;
      headers: Record<string, unknown>;
      protocol: string | null;
    }>((resolve, reject) => {
      const request = httpsRequest(
        `${address}${HALL_DATA_ROUTES.dataHallList}`,
        { rejectUnauthorized: false },
        (response) => {
          const protocolOf = (response.socket as TLSSocket).getProtocol();
          response.resume();
          response.on("end", () =>
            resolve({
              statusCode: response.statusCode,
              headers: response.headers,
              protocol: protocolOf,
            }),
          );
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(statusCode).toBe(401);
    expect(headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);
    expect(["TLSv1.2", "TLSv1.3"]).toContain(protocol);
  });
});

describe("the Strict-Transport-Security header", () => {
  async function plainServer() {
    const root = await mkdtemp(join(tmpdir(), "rackwalk-client-"));
    directories.push(root);
    await writeFile(join(root, "index.html"), "<!doctype html>");
    const { options, sessions } = await serverOptions(
      { plainHttpForTests: true },
      {
        clientAssetsDir: root,
        routes: (app) => {
          app.post("/api/test-post", { config: { access: { kind: "session" } } }, async () => ({
            ok: true,
          }));
        },
      },
    );
    const app = await started(options);
    const { cookie } = sessions.start("Member");
    return { app, cookie };
  }

  it("is on every response: 200, static file, 302, 401, 403, 404, and a bad URL", async () => {
    const { app, cookie } = await plainServer();
    const cases = [
      { label: "hall data", url: HALL_DATA_ROUTES.dataHallList, cookie, status: 200 },
      { label: "static file", url: "/", cookie, status: 200 },
      { label: "page without a Session", url: "/", cookie: undefined, status: 302 },
      {
        label: "API without a Session",
        url: HALL_DATA_ROUTES.dataHallList,
        cookie: undefined,
        status: 401,
      },
      { label: "not found", url: "/api/no-such-route", cookie, status: 404 },
      { label: "bad URL", url: "/api/data-halls/conn-1%3Aregion%E0%A4", cookie, status: 400 },
    ];
    for (const { label, url, cookie: sent, status } of cases) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: sent === undefined ? {} : { cookie: sent },
      });
      expect(response.statusCode, label).toBe(status);
      expect(response.headers["strict-transport-security"], label).toBe(STRICT_TRANSPORT_SECURITY);
    }
    const crossOrigin = await app.inject({
      method: "POST",
      url: "/api/test-post",
      headers: { cookie, origin: "https://elsewhere.test.invalid" },
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(crossOrigin.headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);
  });
});

describe("the access declarations at server creation (design choice 3)", () => {
  it.each(["/api/forgotten", "/auth/forgotten"])(
    "rejects for the route %s without config.access",
    async (url) => {
      const { options } = await serverOptions(
        { plainHttpForTests: true },
        {
          routes: (app) => {
            app.get(url, async () => ({}));
          },
        },
      );
      await expect(createServer(options)).rejects.toThrow(/declares no access/);
    },
  );

  it("builds with declared routes and a page route without a declaration", async () => {
    const { options } = await serverOptions(
      { plainHttpForTests: true },
      {
        routes: (app) => {
          app.get("/api/declared", { config: { access: { kind: "public" } } }, async () => ({}));
          app.get("/about", async () => ({}));
        },
      },
    );
    const app = await started(options);
    await expect(app.ready()).resolves.toBeDefined();
  });
});
