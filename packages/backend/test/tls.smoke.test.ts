// The TLS and startup smoke test (access-and-audit tasks.md, task 9.7; design choices 14 and 19;
// Req 1.9, 5.3, 5.5, 5.6). It starts the whole backend through `createBackend` the way production
// does: without `plainHttpForTests`, with the TLS certificate chain read from the file that
// `server.tls.certificateFile` names, the private key read through its `store` Secret_Reference,
// the Identity_Provider client secret read through its `env` Secret_Reference (no test
// `identityProvider`, so `createBackend` builds the OpenIdClient over the resolved secret, which
// contacts nothing before the first sign-in), and the audit file that `audit.output` names. The
// certificate and the key are made at test time (`test/support/self-signed-certificate.ts`) in a
// temporary directory, never committed.
//
// The TLS 1.1 check. Node's OpenSSL refuses to offer TLS 1.1 at its default security level, so a
// client with `maxVersion: "TLSv1.1"` alone fails locally (`ERR_SSL_NO_PROTOCOLS_AVAILABLE`)
// without sending anything, which would prove nothing about the server. The client here also sets
// `ciphers: "DEFAULT@SECLEVEL=0"`, so it sends a TLS 1.1 ClientHello. The evidence that the server
// refuses it is on both sides: the server's `tlsClientError` reports
// `ERR_SSL_UNSUPPORTED_PROTOCOL`, and the client receives the protocol_version alert (number 70,
// `ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION`).
//
// The startup faults: no `server.tls`, an unreadable private key, an unreadable client secret, and
// an audit file that cannot be opened each stop startup with a report that names the setting or
// the Secret_Reference and holds no credential value.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type SecureVersion, type TLSSocket } from "node:tls";
import { AUTH_PATHS, HALL_DATA_ROUTES } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { type Backend, type BackendStartupFault, createBackend } from "../src/backend.js";
import { startupFaultReport } from "../src/config/validate-config.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { STRICT_TRANSPORT_SECURITY } from "../src/server/create-server.js";
import { TEST_ACCESS_CONFIG, TEST_ACCESS_ENV } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { selfSignedCertificate } from "./support/self-signed-certificate.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);
/** The secret store entry of the private key and the variable of the client secret. */
const KEY_ENTRY = "localhost.key";
const CLIENT_SECRET_VARIABLE = "RACKWALK_TEST_OIDC_CLIENT_SECRET";
const CLIENT_SECRET_VALUE = TEST_ACCESS_ENV[CLIENT_SECRET_VARIABLE] ?? "";
const AUDIT_FILE = "audit/audit.jsonl";

const directories: string[] = [];
const backends: Backend[] = [];

afterEach(async () => {
  for (const backend of backends.splice(0)) {
    await backend.stop();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

interface TlsLayout {
  readonly directory: string;
  readonly certificatePem: string;
  readonly privateKeyPem: string;
}

/**
 * A temporary directory with `tls/localhost.crt`, `secrets/localhost.key`, and an `audit/`
 * directory, against which the configuration's relative paths resolve.
 */
function tlsLayout(): TlsLayout {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-tls-smoke-"));
  directories.push(directory);
  const { certificatePem, privateKeyPem } = selfSignedCertificate();
  mkdirSync(join(directory, "tls"));
  mkdirSync(join(directory, "secrets"));
  mkdirSync(join(directory, "audit"));
  writeFileSync(join(directory, "tls", "localhost.crt"), certificatePem);
  writeFileSync(join(directory, "secrets", KEY_ENTRY), privateKeyPem);
  return { directory, certificatePem, privateKeyPem };
}

/** A production-shaped Backend_Configuration over the files of `tlsLayout`. */
function tlsConfig(server: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) {
  return {
    server: {
      host: "127.0.0.1",
      port: 0,
      publicUrl: "https://localhost",
      tls: {
        certificateFile: "tls/localhost.crt",
        privateKey: { secretRef: { store: KEY_ENTRY } },
      },
      ...server,
    },
    secretStore: { directory: "secrets" },
    storage: { sqlitePath: ":memory:" },
    access: TEST_ACCESS_CONFIG,
    audit: { output: { file: AUDIT_FILE } },
    cloudConnections: [
      {
        id: "lab",
        name: "Lab",
        adapterType: "simulated",
        simulated: {
          seed: 97,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 2,
        },
      },
    ],
    ...rest,
  };
}

/** Runs `createBackend` on fake time, as production does apart from the clock and the port. */
async function create(
  config: unknown,
  directory: string,
  env: Readonly<Record<string, string | undefined>> = TEST_ACCESS_ENV,
) {
  const { time, ticker } = fakeAdapterRuntime(START);
  const result = await createBackend(config, EXTENSION_MODULES, time, {
    baseDirectory: directory,
    listen: { host: "127.0.0.1", port: 0 },
    timers: time,
    ticker,
    env,
    onProblem: () => {},
  });
  if (result.ok) {
    backends.push(result.backend);
  }
  return result;
}

type Handshake =
  | { readonly ok: true; readonly protocol: string | null }
  | { readonly ok: false; readonly code: string | undefined };

/** One TLS handshake with the given versions, trusting the test certificate only. */
function handshake(
  port: number,
  ca: string,
  versions: { min: SecureVersion; max: SecureVersion; ciphers?: string },
): Promise<Handshake> {
  return new Promise((done) => {
    const socket = connect({
      host: "127.0.0.1",
      port,
      ca,
      servername: "localhost",
      minVersion: versions.min,
      maxVersion: versions.max,
      ...(versions.ciphers !== undefined ? { ciphers: versions.ciphers } : {}),
    });
    socket.once("secureConnect", () => {
      const protocol = socket.getProtocol();
      socket.destroy();
      done({ ok: true, protocol });
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      done({ ok: false, code: error.code });
    });
  });
}

/** One GET over HTTPS trusting the test certificate only: the status, headers, and protocol. */
function httpsGet(
  url: string,
  ca: string,
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  protocol: string | null;
}> {
  return new Promise((done, fail) => {
    const request = httpsRequest(
      url,
      { method: "GET", ca, servername: "localhost" },
      (response) => {
        const protocol = (response.socket as TLSSocket).getProtocol();
        response.resume();
        response.on("end", () =>
          done({ status: response.statusCode ?? 0, headers: response.headers, protocol }),
        );
      },
    );
    request.on("error", fail);
    request.end();
  });
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(condition: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting until ${what}.`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** The faults of a failed startup; fails the test where the backend was created. */
function faultsOf(result: Awaited<ReturnType<typeof create>>): readonly BackendStartupFault[] {
  if (result.ok) {
    expect.fail("expected startup to fail");
  }
  return result.faults;
}

/** The lines of the PEM body of a key: each a part of the credential value. */
function pemBodyLines(pem: string): string[] {
  return pem.split("\n").filter((line) => line.length > 0 && !line.startsWith("-----"));
}

/** Asserts that a startup report holds neither the client secret nor any part of the key. */
function expectNoCredential(report: string, privateKeyPem: string): void {
  expect(report).not.toContain(CLIENT_SECRET_VALUE);
  for (const line of pemBodyLines(privateKeyPem)) {
    expect(report).not.toContain(line);
  }
}

describe("the Rackwalk_Backend over TLS (Req 1.9)", () => {
  it("serves HTTPS with TLS 1.2 and 1.3, refuses a TLS 1.1 client, and sends HSTS", async () => {
    const layout = tlsLayout();
    const result = await create(tlsConfig(), layout.directory);
    if (!result.ok) {
      expect.fail(startupFaultReport(result.faults));
    }
    const { backend } = result;
    const { url, port } = await backend.start();
    expect(url).toBe(`https://127.0.0.1:${port}`);
    // The audit file that audit.output names was opened for append at startup (Req 5.6).
    expect(existsSync(join(layout.directory, AUDIT_FILE))).toBe(true);

    const serverErrors: (string | undefined)[] = [];
    backend.server.server.on("tlsClientError", (error: NodeJS.ErrnoException) => {
      serverErrors.push(error.code);
    });

    // TLS 1.2 and TLS 1.3 complete the handshake with the configured certificate.
    expect(
      await handshake(port, layout.certificatePem, { min: "TLSv1.2", max: "TLSv1.2" }),
    ).toEqual({ ok: true, protocol: "TLSv1.2" });
    expect(
      await handshake(port, layout.certificatePem, { min: "TLSv1.3", max: "TLSv1.3" }),
    ).toEqual({ ok: true, protocol: "TLSv1.3" });

    // A TLS 1.1 client that does send its ClientHello (file header): the server refuses the
    // version and answers with the protocol_version alert.
    const legacy = await handshake(port, layout.certificatePem, {
      min: "TLSv1",
      max: "TLSv1.1",
      ciphers: "DEFAULT@SECLEVEL=0",
    });
    expect(legacy).toEqual({ ok: false, code: "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION" });
    await until(
      () => serverErrors.includes("ERR_SSL_UNSUPPORTED_PROTOCOL"),
      "the server reported the unsupported protocol",
    );

    // HSTS on a page that redirects to the sign-in and on an API request without a Session,
    // both over TLS 1.2 or later (Req 1.1, 1.2, 1.9; design choice 14).
    const page = await httpsGet(`${url}/`, layout.certificatePem);
    expect(page.status).toBe(302);
    expect(page.headers.location).toBe(`${AUTH_PATHS.signIn}?returnTo=%2F`);
    expect(page.headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);
    expect(["TLSv1.2", "TLSv1.3"]).toContain(page.protocol);
    const api = await httpsGet(`${url}${HALL_DATA_ROUTES.dataHallList}`, layout.certificatePem);
    expect(api.status).toBe(401);
    expect(api.headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);

    await backend.stop();
    expect(backend.server.server.listening).toBe(false);
    // Nothing signed in, so the audit file holds no entry.
    expect(readFileSync(join(layout.directory, AUDIT_FILE), "utf8")).toBe("");
  }, 30_000);
});

describe("startup faults of the access and audit settings (Req 1.9, 5.3, 5.5, 5.6)", () => {
  it("stops without server.tls", async () => {
    const layout = tlsLayout();
    const config = tlsConfig();
    const server: Record<string, unknown> = { ...config.server };
    delete server.tls;
    const faults = faultsOf(await create({ ...config, server }, layout.directory));
    expect(faults.map(({ type }) => type)).toEqual(["tls-not-configured"]);
    const report = startupFaultReport(faults);
    expect(report).toContain("server.tls");
    expectNoCredential(report, layout.privateKeyPem);
  });

  it("stops with an unreadable private key and names its Secret_Reference only", async () => {
    const layout = tlsLayout();
    rmSync(join(layout.directory, "secrets", KEY_ENTRY));
    const faults = faultsOf(await create(tlsConfig(), layout.directory));
    expect(faults.map(({ type }) => type)).toEqual(["tls-unreadable"]);
    expect(faults[0]).toMatchObject({ setting: "server.tls.privateKey" });
    const report = startupFaultReport(faults);
    expect(report).toContain("server.tls.privateKey");
    expect(report).toContain(KEY_ENTRY);
    expectNoCredential(report, layout.privateKeyPem);
  });

  it("stops with an unreadable client secret and names its Secret_Reference only", async () => {
    const layout = tlsLayout();
    const faults = faultsOf(await create(tlsConfig(), layout.directory, {}));
    expect(faults.map(({ type }) => type)).toEqual(["client-secret-unreadable"]);
    expect(faults[0]).toMatchObject({ setting: "access.identityProvider.clientSecret" });
    const report = startupFaultReport(faults);
    expect(report).toContain("access.identityProvider.clientSecret");
    expect(report).toContain(CLIENT_SECRET_VARIABLE);
    // The private key was read in the same step; no part of it reaches the report.
    expectNoCredential(report, layout.privateKeyPem);
  });

  it("stops with an audit file that cannot be opened and names audit.output", async () => {
    const layout = tlsLayout();
    const config = tlsConfig({}, { audit: { output: { file: "no-such-directory/audit.jsonl" } } });
    const faults = faultsOf(await create(config, layout.directory));
    expect(faults.map(({ type }) => type)).toEqual(["audit-output-unwritable"]);
    expect(faults[0]).toMatchObject({ setting: "audit.output" });
    const report = startupFaultReport(faults);
    expect(report).toContain("audit.output");
    expectNoCredential(report, layout.privateKeyPem);
  });
});
