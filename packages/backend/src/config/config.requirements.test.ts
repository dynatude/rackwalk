// Requirement-level unit tests of configuration loading and secrets (task 13.4; Req 1.17, 1.18,
// 1.19, 1.21, 1.23, 1.30). Each test writes a real Backend_Configuration file to a temporary
// directory and runs it through `loadConfig`, `validateConfig`, and `startupFaultReport`, and the
// secret tests read a real temporary secret store directory through the SecretResolver with a fake
// environment. The focused tests of each module are in `load-config.test.ts`,
// `validate-config.test.ts`, and `secrets.test.ts`; these tests check the requirement texts end to
// end and do not repeat them.
//
// Aborting startup is tested up to the point that exists now: a faulty file gives a non-ok result
// and one secret-free report. The entry point `main.ts` (task 16.4) writes that report and exits
// before it accepts connections. Marking a Cloud_Connection Unavailable and continuing with the
// other Cloud_Connections (Req 1.23) is the Inventory_Service's part; here each Cloud_Connection's
// credentials resolve on their own, so one unreadable Secret_Reference leaves the others readable.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CloudConnection, COMPUTE_KINDS } from "@rackwalk/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "../../test/support/access-config.js";
import { computeExtension } from "../extensions/compute.js";
import { loadConfig } from "./load-config.js";
import { SecretResolver } from "./secrets.js";
import {
  type ConfigResult,
  type LoadedConfig,
  type StartupFault,
  startupFaultReport,
} from "./validate-config.js";

/** Credential values that no message, fault, or report may hold. */
const PLAIN_SECRET = "AKIA-plain-text-credential-value";
const PLAIN_SECRET_2 = "wJalr-second-plain-text-value";
const ENV_SECRET = "env-credential-value-7731";
const STORE_SECRET = "store-credential-value-9914";

const SECRET_REFERENCE_FORMS =
  '{ "secretRef": { "env": "NAME" } } or { "secretRef": { "store": "entry" } }';

let directory: string;
let storeDirectory: string;
let fileCount = 0;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "rackwalk-config-req-"));
  storeDirectory = join(directory, "secrets");
  await mkdir(join(storeDirectory, "aws"), { recursive: true });
  await writeFile(join(storeDirectory, "aws", "secret-access-key"), `${STORE_SECRET}\n`);
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** Writes the text as a new Backend_Configuration file and loads it through `--config`. */
async function load(text: string): Promise<ConfigResult> {
  fileCount += 1;
  const name = `rackwalk-${fileCount}.config.json`;
  await writeFile(join(directory, name), text);
  return loadConfig({
    argv: ["--config", name],
    cwd: directory,
    modules: [computeExtension],
    plainHttpForTests: true,
  });
}

function loaded(result: ConfigResult): LoadedConfig {
  if (!result.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(result.faults)}`);
  }
  return result.config;
}

function faultsOf(result: ConfigResult): readonly StartupFault[] {
  if (result.ok) {
    throw new Error("expected startup faults");
  }
  return result.faults;
}

function connectionNamed(config: LoadedConfig, name: string): CloudConnection {
  const connection = config.cloudConnections.find((candidate) => candidate.name === name);
  if (connection === undefined) {
    throw new Error(`no Cloud_Connection named ${name}`);
  }
  return connection;
}

/**
 * A JSON file text from lines; the lines may hold comments. The access and audit sections that
 * every startup needs (access-and-audit task 2.1) follow the line that opens the object.
 */
function file(...lines: string[]): string {
  const opening = lines.indexOf("{");
  const required = [
    `  "access": ${JSON.stringify(TEST_ACCESS_CONFIG)},`,
    `  "audit": ${JSON.stringify(TEST_AUDIT_CONFIG)},`,
  ];
  return [...lines.slice(0, opening + 1), ...required, ...lines.slice(opening + 1)].join("\n");
}

/** A Simulated_Adapter section with the four required counts. */
const SIMULATED_COUNTS =
  '"regionCount": 1, "availabilityZonesPerRegion": 1, "hostsPerAvailabilityZone": 1, "vmsPerAvailabilityZone": 1';

describe("Req 1.19: WHEN the Rackwalk_Backend starts, THE Rackwalk_Backend SHALL read the Health_Rules, the Refresh_Interval, Host_Slots_Per_Rack, VM_Slots_Per_Rack, Racks_Per_Row, and the Simulated_Adapter settings from the Backend_Configuration", () => {
  it("reads every one of them from a file with line and block comments", async () => {
    const config = loaded(
      await load(
        file(
          "// The Backend_Configuration of the lab.",
          "{",
          "  /* Core settings */",
          '  "refreshIntervalSeconds": 15, // seconds',
          '  "hostSlotsPerRack": 10,',
          '  "vmSlotsPerRack": 24,',
          '  "racksPerRow": 12,',
          '  "healthRules": [',
          "    {",
          '      "id": "lab-stopped-vm-critical",',
          `      "kinds": ["${COMPUTE_KINDS.vm}"],`,
          '      "conditions": [{ "signal": "powerState", "op": "equals", "value": "Stopped" }],',
          '      "result": "Critical"',
          "    }",
          "  ],",
          '  "cloudConnections": [',
          "    {",
          '      "id": "lab", "name": "Lab", "adapterType": "simulated",',
          '      "simulated": {',
          '        "seed": 42, "hideHosts": true,',
          '        "regionCount": 2, "availabilityZonesPerRegion": 3,',
          '        "hostsPerAvailabilityZone": 4, "vmsPerAvailabilityZone": 5,',
          '        "migrationRate": 6, "faultRate": 7.5, "faultDurationSeconds": 120,',
          '        "readFailurePercentage": 2.5, "rateLimitRate": 3,',
          '        "authenticationFailurePeriod": { "startSeconds": 60, "lengthSeconds": 30 }',
          "      }",
          "    }",
          "  ]",
          "}",
        ),
      ),
    );

    expect(config.refreshInterval).toBe(15_000);
    expect(config.parsed.hostSlotsPerRack).toBe(10);
    expect(config.parsed.vmSlotsPerRack).toBe(24);
    expect(config.parsed.racksPerRow).toBe(12);
    // The configured Rack_Slot counts are the ones in effect for the Compute_Extension's Rack_Kinds.
    expect(config.registry.rackKindSlots(COMPUTE_KINDS.hostRack)).toBe(10);
    expect(config.registry.rackKindSlots(COMPUTE_KINDS.vmRack)).toBe(24);
    expect(config.parsed.healthRules).toEqual([
      {
        id: "lab-stopped-vm-critical",
        kinds: [COMPUTE_KINDS.vm],
        conditions: [{ signal: "powerState", op: "equals", value: "Stopped" }],
        result: "Critical",
      },
    ]);
    expect(connectionNamed(config, "Lab").simSettings).toEqual({
      seed: 42,
      hideHosts: true,
      regionCount: 2,
      availabilityZonesPerRegion: 3,
      hostsPerAvailabilityZone: 4,
      vmsPerAvailabilityZone: 5,
      migrationRate: 6,
      faultRate: 7.5,
      faultDuration: 120_000,
      readFailurePercentage: 2.5,
      rateLimitRate: 3,
      authenticationFailurePeriod: { start: 60_000, length: 30_000 },
      extensionCounts: {},
      activityInterval: 60_000,
    });
  });
});

describe("Req 1.18: IF the Backend_Configuration gives a credential of a Cloud_Connection as a plain-text value instead of a Secret_Reference, THEN THE Rackwalk_Backend SHALL abort startup and report the Cloud_Connection's name and the credential's setting name, excluding the credential value", () => {
  it("reports each plain-text credential by the Cloud_Connection's name and the setting name, without the value", async () => {
    const text = file(
      "{",
      '  "cloudConnections": [',
      '    { "id": "prod", "name": "Production AWS", "adapterType": "aws",',
      '      "credentials": {',
      '        "accessKeyId": { "secretRef": { "env": "PROD_KEY_ID" } },',
      `        "secretAccessKey": ${JSON.stringify(PLAIN_SECRET)},`,
      `        "sessionToken": ${JSON.stringify(PLAIN_SECRET_2)} // pasted by mistake`,
      "      } }",
      "  ]",
      "}",
    );
    expect(text).toContain(PLAIN_SECRET);
    const faults = faultsOf(await load(text));

    expect(faults.map(({ message }) => message)).toEqual([
      `The Cloud_Connection "Production AWS" gives the credential "secretAccessKey" as plain text; give it as a Secret_Reference, ${SECRET_REFERENCE_FORMS}`,
      `The Cloud_Connection "Production AWS" gives the credential "sessionToken" as plain text; give it as a Secret_Reference, ${SECRET_REFERENCE_FORMS}`,
    ]);
    expect(faults.map((fault) => [fault.type, "setting" in fault ? fault.setting : ""])).toEqual([
      ["plain-text-credential", "secretAccessKey"],
      ["plain-text-credential", "sessionToken"],
    ]);

    // Aborting startup: one report, which main.ts (task 16.4) writes before it exits.
    const report = startupFaultReport(faults);
    expect(report.split("\n")[0]).toBe(
      "The Rackwalk_Backend cannot start, because of 2 problems in its configuration:",
    );
    for (const output of [report, JSON.stringify(faults)]) {
      expect(output).not.toContain(PLAIN_SECRET);
      expect(output).not.toContain(PLAIN_SECRET_2);
    }
  });
});

describe("Req 1.21: IF a Cloud_Connection defined in the Backend_Configuration has no name, THEN THE Rackwalk_Backend SHALL abort startup and report the position of that Cloud_Connection in the Backend_Configuration", () => {
  it("reports each Cloud_Connection without a name, or with a blank one, by its position", async () => {
    const faults = faultsOf(
      await load(
        file(
          "{",
          '  "cloudConnections": [',
          `    { "id": "a", "name": "Named", "adapterType": "simulated", "simulated": { ${SIMULATED_COUNTS} } },`,
          '    { "id": "b", "adapterType": "aws" },',
          '    { "id": "c", "name": "  ", "adapterType": "azure" }',
          "  ]",
          "}",
        ),
      ),
    );

    expect(faults.map(({ message }) => message)).toEqual([
      'The Cloud_Connection at position 2 of cloudConnections (identifier "b") has no name; every Cloud_Connection needs a name',
      'The Cloud_Connection at position 3 of cloudConnections (identifier "c") has no name; every Cloud_Connection needs a name',
    ]);
    expect(faults.map(({ type }) => type)).toEqual([
      "connection-without-name",
      "connection-without-name",
    ]);
  });
});

describe("Req 1.30: IF a Cloud_Connection defined in the Backend_Configuration has no identifier, or has the identifier of another Cloud_Connection, THEN THE Rackwalk_Backend SHALL abort startup and report the name of each such Cloud_Connection", () => {
  it("names the Cloud_Connection without an identifier and every Cloud_Connection that shares one", async () => {
    const faults = faultsOf(
      await load(
        file(
          "{",
          '  "cloudConnections": [',
          '    { "id": "shared", "name": "East", "adapterType": "aws" },',
          '    { "name": "No Identifier", "adapterType": "aws" },',
          '    { "id": "shared", "name": "West", "adapterType": "azure" },',
          '    { "id": "own", "name": "Single", "adapterType": "azure" },',
          '    { "id": "shared", "name": "North", "adapterType": "aws" }',
          "  ]",
          "}",
        ),
      ),
    );

    expect(faults.map(({ message }) => message)).toEqual([
      'The Cloud_Connection "No Identifier" has no identifier; every Cloud_Connection needs an identifier of its own',
      'The Cloud_Connection "East", the Cloud_Connection "West", and the Cloud_Connection "North" have the same identifier "shared"; every Cloud_Connection needs an identifier of its own',
    ]);
    expect(faults.map(({ type }) => type)).toEqual([
      "connection-without-identifier",
      "duplicate-connection-identifier",
    ]);
    expect(faults[1]).toMatchObject({
      connections: [
        { position: 1, name: "East" },
        { position: 3, name: "West" },
        { position: 5, name: "North" },
      ],
    });
  });
});

describe("Aborting startup on several faults at once (Req 1.18, 1.21, 1.30)", () => {
  it("gives one report with every fault on a line of its own and no credential value", async () => {
    const faults = faultsOf(
      await load(
        file(
          "{",
          '  "cloudConnections": [',
          `    { "id": "x", "name": "Prod", "adapterType": "aws", "credentials": { "key": ${JSON.stringify(PLAIN_SECRET)} } },`,
          '    { "id": "x", "adapterType": "aws" }',
          "  ]",
          "}",
        ),
      ),
    );
    expect(startupFaultReport(faults)).toBe(
      [
        "The Rackwalk_Backend cannot start, because of 3 problems in its configuration:",
        `- The Cloud_Connection "Prod" gives the credential "key" as plain text; give it as a Secret_Reference, ${SECRET_REFERENCE_FORMS}`,
        '- The Cloud_Connection at position 2 of cloudConnections (identifier "x") has no name; every Cloud_Connection needs a name',
        '- The Cloud_Connection "Prod" and the Cloud_Connection at position 2 of cloudConnections have the same identifier "x"; every Cloud_Connection needs an identifier of its own',
      ].join("\n"),
    );
  });
});

describe("Req 1.17: WHEN the Inventory_Service loads a Cloud_Connection from the Backend_Configuration, THE Inventory_Service SHALL read each credential of the Cloud_Connection from the environment variable or secret store entry that the credential's Secret_Reference names", () => {
  it("resolves an env and a store Secret_Reference of a loaded file", async () => {
    const config = loaded(
      await load(
        file(
          "{",
          `  "secretStore": { "directory": ${JSON.stringify(storeDirectory)} },`,
          '  "cloudConnections": [',
          '    { "id": "prod", "name": "Prod", "adapterType": "aws",',
          '      "credentials": {',
          '        "accessKeyId": { "secretRef": { "env": "RACKWALK_PROD_KEY_ID" } },',
          '        "secretAccessKey": { "secretRef": { "store": "aws/secret-access-key" } }',
          "      } }",
          "  ]",
          "}",
        ),
      ),
    );
    const connection = connectionNamed(config, "Prod");
    expect(connection.credentials).toEqual({
      accessKeyId: { env: "RACKWALK_PROD_KEY_ID" },
      secretAccessKey: { store: "aws/secret-access-key" },
    });

    const resolver = new SecretResolver({
      env: { RACKWALK_PROD_KEY_ID: ENV_SECRET },
      storeDirectory: config.parsed.secretStore?.directory,
    });
    const result = await resolver.resolveAll(connection.credentials);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.values.accessKeyId?.reveal()).toBe(ENV_SECRET);
      expect(result.values.secretAccessKey?.reveal()).toBe(STORE_SECRET);
      // The resolved values print redacted.
      expect(JSON.stringify(result)).not.toContain(ENV_SECRET);
      expect(JSON.stringify(result)).not.toContain(STORE_SECRET);
    }
  });
});

describe("Req 1.23: IF the Inventory_Service cannot read a credential of a Cloud_Connection from the environment variable or secret store entry that the credential's Secret_Reference names, THEN THE Inventory_Service SHALL mark the Cloud_Connection as Unavailable, record for Administrators an error that names the Secret_Reference and excludes every credential value, and continue loading the other Cloud_Connections", () => {
  it("names each unreadable Secret_Reference without any value, and the other Cloud_Connection still resolves", async () => {
    const config = loaded(
      await load(
        file(
          "{",
          `  "secretStore": { "directory": ${JSON.stringify(storeDirectory)} },`,
          '  "cloudConnections": [',
          '    { "id": "broken", "name": "Broken", "adapterType": "aws",',
          '      "credentials": {',
          '        "accessKeyId": { "secretRef": { "env": "RACKWALK_PRESENT" } },',
          '        "secretAccessKey": { "secretRef": { "env": "RACKWALK_MISSING" } },',
          '        "sessionToken": { "secretRef": { "store": "aws/absent-token" } }',
          "      } },",
          '    { "id": "working", "name": "Working", "adapterType": "azure",',
          '      "credentials": {',
          '        "clientSecret": { "secretRef": { "store": "aws/secret-access-key" } }',
          "      } }",
          "  ]",
          "}",
        ),
      ),
    );
    const resolver = new SecretResolver({
      env: { RACKWALK_PRESENT: ENV_SECRET, OTHER: PLAIN_SECRET },
      storeDirectory: config.parsed.secretStore?.directory,
    });

    const broken = await resolver.resolveAll(connectionNamed(config, "Broken").credentials);
    expect(broken.ok).toBe(false);
    if (!broken.ok) {
      expect(broken.errors.map(({ message }) => message)).toEqual([
        'Credential "secretAccessKey": The Secret_Reference to the environment variable "RACKWALK_MISSING" is not set.',
        'Credential "sessionToken": The Secret_Reference to the secret store entry "aws/absent-token" cannot be read (ENOENT).',
      ]);
      expect(broken.errors.map(({ reference }) => reference)).toEqual([
        { env: "RACKWALK_MISSING" },
        { store: "aws/absent-token" },
      ]);
      // Neither a credential value nor the store directory's path, in plain or JSON-escaped form.
      const recorded = [JSON.stringify(broken), ...broken.errors.map(({ message }) => message)];
      const escapedDirectory = JSON.stringify(storeDirectory).slice(1, -1);
      for (const output of recorded) {
        for (const value of [ENV_SECRET, STORE_SECRET, PLAIN_SECRET, storeDirectory]) {
          expect(output).not.toContain(value);
        }
        expect(output).not.toContain(escapedDirectory);
      }
    }

    const working = await resolver.resolveAll(connectionNamed(config, "Working").credentials);
    expect(working.ok).toBe(true);
    if (working.ok) {
      expect(working.values.clientSecret?.reveal()).toBe(STORE_SECRET);
    }
  });
});
