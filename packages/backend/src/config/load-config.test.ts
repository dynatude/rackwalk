// Unit tests of the ConfigLoader (task 13.1; Req 1.19): the `--config` argument, comments, JSON
// faults that quote no file content, and loading a file from disk.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  TEST_ACCESS_CONFIG,
  TEST_AUDIT_CONFIG,
  withAccessAndAudit,
} from "../../test/support/access-config.js";
import { computeExtension } from "../extensions/compute.js";
import {
  configPathOf,
  DEFAULT_CONFIG_FILE,
  loadConfig,
  parseConfigText,
  resolveEntraApp,
  stripJsonComments,
} from "./load-config.js";
import { SecretResolver } from "./secrets.js";

const SECRET = "hunter2-credential-value";

describe("configPathOf", () => {
  const cwd = resolve("/srv/rackwalk");

  it("defaults to rackwalk.config.json in the working directory", () => {
    expect(configPathOf([], cwd)).toEqual({ ok: true, path: join(cwd, DEFAULT_CONFIG_FILE) });
  });

  it("takes --config <path> and --config=<path>, resolved against the working directory", () => {
    expect(configPathOf(["--config", "conf/a.json"], cwd)).toEqual({
      ok: true,
      path: join(cwd, "conf", "a.json"),
    });
    expect(configPathOf(["--port", "1", "--config=b.json"], cwd)).toEqual({
      ok: true,
      path: join(cwd, "b.json"),
    });
  });

  it("reports a --config without a path", () => {
    for (const argv of [["--config"], ["--config="], ["--config", "--verbose"]]) {
      const result = configPathOf(argv, cwd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.fault.type).toBe("config-argument");
      }
    }
  });
});

describe("stripJsonComments", () => {
  it("removes line and block comments, keeps strings, positions, and line breaks", () => {
    const text = [
      "{ // a line comment",
      '  "url": "http://example.test/*not a comment*/", /* a block',
      '     comment */ "path": "a\\"//b"',
      "}",
    ].join("\n");
    const result = stripJsonComments(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toHaveLength(text.length);
      expect(result.text.split("\n")).toHaveLength(4);
      expect(JSON.parse(result.text)).toEqual({
        url: "http://example.test/*not a comment*/",
        path: 'a"//b',
      });
    }
  });

  it("reports a block comment that does not end", () => {
    expect(stripJsonComments('{ "a": 1 } /* open')).toEqual({ ok: false, offset: 11 });
  });

  it("removes a leading byte order mark", () => {
    const result = stripJsonComments('\uFEFF{"a":1}');
    expect(result.ok && JSON.parse(result.text)).toEqual({ a: 1 });
  });
});

describe("parseConfigText", () => {
  it("reports the line and column of a JSON error and quotes none of the text", () => {
    const text = `{\n  "credentials": { "apiKey": ${SECRET} }\n}`;
    const result = parseConfigText(text, "rackwalk.config.json");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fault.type).toBe("config-file-invalid-json");
      expect(result.fault.message).toContain("line 2, column 30");
      expect(result.fault.message).not.toContain(SECRET);
    }
  });

  it("reports a file that ends early", () => {
    const result = parseConfigText('{ "a": ', "c.json");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fault.message).toContain("not valid JSON");
    }
  });
});

describe("loadConfig", () => {
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "rackwalk-config-"));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("loads a file with comments from the default path", async () => {
    await writeFile(
      join(directory, DEFAULT_CONFIG_FILE),
      [
        "// The Backend_Configuration of a test",
        "{",
        `  "access": ${JSON.stringify(TEST_ACCESS_CONFIG)},`,
        `  "audit": ${JSON.stringify(TEST_AUDIT_CONFIG)},`,
        '  "refreshIntervalSeconds": 10, /* ten seconds */',
        '  "cloudConnections": [',
        '    { "id": "lab", "name": "Lab", "adapterType": "simulated",',
        '      "simulated": { "regionCount": 1, "availabilityZonesPerRegion": 1,',
        '        "hostsPerAvailabilityZone": 1, "vmsPerAvailabilityZone": 1 } }',
        "  ]",
        "}",
      ].join("\n"),
    );
    const result = await loadConfig({
      argv: [],
      cwd: directory,
      modules: [computeExtension],
      plainHttpForTests: true,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.refreshInterval).toBe(10_000);
      expect(result.config.cloudConnections.map(({ id }) => id)).toEqual(["lab"]);
    }
  });

  it("reports a missing file as a startup fault", async () => {
    const result = await loadConfig({ argv: ["--config", "absent.json"], cwd: directory });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.faults).toHaveLength(1);
      expect(result.faults[0]).toMatchObject({ type: "config-file-unreadable" });
      expect(result.faults[0]?.message).toContain("does not exist");
    }
  });

  it("runs the checks over the file and keeps credential values out of the faults", async () => {
    const path = join(directory, "plain.json");
    await writeFile(
      path,
      JSON.stringify(
        withAccessAndAudit({
          cloudConnections: [
            { id: "p", name: "Prod", adapterType: "aws", credentials: { key: SECRET } },
          ],
        }),
      ),
    );
    const result = await loadConfig({
      argv: [`--config=${path}`],
      modules: [computeExtension],
      plainHttpForTests: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.faults.map(({ type }) => type)).toEqual(["plain-text-credential"]);
      expect(JSON.stringify(result.faults)).not.toContain(SECRET);
    }
  });
});

describe("resolveEntraApp", () => {
  const PEM =
    "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nBBB\n-----END PRIVATE KEY-----";
  const secrets = new SecretResolver({ env: { ENTRA_PEM: PEM, ENTRA_SECRET: SECRET } });

  it("gives no app for a configuration without the section", async () => {
    expect(await resolveEntraApp({}, secrets)).toEqual({ ok: true, entraApp: undefined });
    expect(await resolveEntraApp({ connectionKinds: { azure: {} } }, secrets)).toEqual({
      ok: true,
      entraApp: undefined,
    });
  });

  it("resolves the certificate and the client secret into redacted values", async () => {
    const certificate = await resolveEntraApp(
      {
        connectionKinds: {
          azure: {
            entraApp: { clientId: "app", certificate: { secretRef: { env: "ENTRA_PEM" } } },
          },
        },
      },
      secrets,
    );
    expect(certificate.ok && certificate.entraApp?.clientId).toBe("app");
    const cert = certificate.ok ? certificate.entraApp?.credential : undefined;
    expect(cert?.kind === "certificate" && cert.pem.reveal()).toBe(PEM);
    expect(JSON.stringify(certificate)).not.toContain("PRIVATE KEY");

    const secret = await resolveEntraApp(
      {
        connectionKinds: {
          azure: {
            entraApp: { clientId: "app", clientSecret: { secretRef: { env: "ENTRA_SECRET" } } },
          },
        },
      },
      secrets,
    );
    const given = secret.ok ? secret.entraApp?.credential : undefined;
    expect(given?.kind === "client-secret" && given.secret.reveal()).toBe(SECRET);
    expect(JSON.stringify(secret)).not.toContain(SECRET);
  });

  it("aborts on a plain-text value with the setting name", async () => {
    const result = await resolveEntraApp(
      {
        connectionKinds: {
          azure: { entraApp: { clientId: "app", clientSecret: { plainText: true } } },
        },
      },
      secrets,
    );
    expect(result).toMatchObject({
      ok: false,
      fault: {
        type: "plain-text-credential",
        setting: "connectionKinds.azure.entraApp.clientSecret",
      },
    });
  });

  it("aborts on an unreadable Secret_Reference, naming the reference", async () => {
    const result = await resolveEntraApp(
      {
        connectionKinds: {
          azure: {
            entraApp: { clientId: "app", certificate: { secretRef: { env: "UNSET_PEM" } } },
          },
        },
      },
      secrets,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fault).toMatchObject({
        type: "entra-app-credential-unreadable",
        setting: "connectionKinds.azure.entraApp.certificate",
      });
      expect(result.fault.message).toContain('environment variable "UNSET_PEM"');
    }
  });
});
