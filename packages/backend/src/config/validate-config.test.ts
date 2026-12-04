// Unit tests of the Backend_Configuration checks (task 13.1; Req 1.18, 1.19, 1.21, 1.22, 1.28,
// 1.29, 1.30, 9.2, 9.7, 9.25, 9.26). Property 6 is task 13.3, the broader unit tests task 13.4.
// access-and-audit task 2.3 adds the access, audit, TLS, Session, and plain-text secret checks
// (access-and-audit Req 1.9, 3.12, 5.1, 5.2, 5.4, 5.6).
import type { ConnectionId, ExtensionModule } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { TEST_ACCESS_CONFIG, withAccessAndAudit } from "../../test/support/access-config.js";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import {
  type ConfigResult,
  connectionIdCollisionFaults,
  readerTemplateRegion,
  type StartupFault,
  startupFaultReport,
  validateConfig,
} from "./validate-config.js";

const MODULES: readonly ExtensionModule[] = [computeExtension, fixtureExtension];
const SECRET = "hunter2-credential-value";

/** A Cloud_Connection's identifier and name, as `connectionIdCollisionFaults` reads them. */
function named(id: string, name: string): { id: ConnectionId; name: string } {
  return { id: id as ConnectionId, name };
}

function simulated(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "lab",
    name: "Lab",
    adapterType: "simulated",
    credentials: { apiKey: { secretRef: { env: "LAB_API_KEY" } } },
    simulated: {
      regionCount: 1,
      availabilityZonesPerRegion: 2,
      hostsPerAvailabilityZone: 3,
      vmsPerAvailabilityZone: 4,
    },
    ...overrides,
  };
}

/** The access and audit sections that every startup needs, and plain HTTP in place of TLS. */
function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return withAccessAndAudit({
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    cloudConnections: [simulated()],
    ...overrides,
  });
}

const OPTIONS = { plainHttpForTests: true } as const;

function faultsOf(result: ConfigResult): readonly StartupFault[] {
  if (result.ok) {
    throw new Error("expected startup faults");
  }
  return result.faults;
}

describe("validateConfig on a valid configuration", () => {
  it("loads the Cloud_Connections with milliseconds and Secret_References", () => {
    const result = validateConfig(
      config({
        refreshIntervalSeconds: 45,
        operationTimeoutSeconds: 120,
        cloudConnections: [
          simulated({
            endpoint: "sim://lab",
            simulated: {
              seed: 7,
              regionCount: 1,
              availabilityZonesPerRegion: 2,
              hostsPerAvailabilityZone: 3,
              vmsPerAvailabilityZone: 4,
              faultRate: 1.5,
              faultDurationSeconds: 90,
              operationDelaySeconds: 5,
              operationFailurePercentage: 2.5,
              operationPermittedGroups: ["rackwalk-operators"],
              authenticationFailurePeriod: { startSeconds: 10, lengthSeconds: 20 },
            },
          }),
          { id: "prod", name: "Prod", adapterType: "aws" },
        ],
      }),
      MODULES,
      OPTIONS,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.config.refreshInterval).toBe(45_000);
    expect(result.config.operationTimeout).toBe(120_000);
    expect(result.config.cloudConnections).toEqual([
      {
        id: "lab",
        name: "Lab",
        adapterType: "simulated",
        endpoint: "sim://lab",
        credentials: { apiKey: { env: "LAB_API_KEY" } },
        capabilityRemovals: [],
        excludedResourceTypes: [],
        simSettings: {
          seed: 7,
          hideHosts: false,
          regionCount: 1,
          availabilityZonesPerRegion: 2,
          hostsPerAvailabilityZone: 3,
          vmsPerAvailabilityZone: 4,
          faultRate: 1.5,
          faultDuration: 90_000,
          operationDelay: 5_000,
          operationFailurePercentage: 2.5,
          operationPermittedGroups: ["rackwalk-operators"],
          authenticationFailurePeriod: { start: 10_000, length: 20_000 },
          extensionCounts: {},
          activityInterval: 60_000,
        },
      },
      {
        id: "prod",
        name: "Prod",
        adapterType: "aws",
        credentials: {},
        capabilityRemovals: [],
        excludedResourceTypes: [],
        activityInterval: 0,
      },
    ]);
    expect(result.config.registry.declarations.map(({ name }) => name)).toContain(
      FIXTURE_EXTENSION_NAME,
    );
  });

  it("takes the glossary defaults for a configuration with only the required sections", () => {
    const result = validateConfig(withAccessAndAudit({}), MODULES, OPTIONS);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.refreshInterval).toBe(30_000);
      expect(result.config.operationTimeout).toBe(300_000);
      expect(result.config.cloudConnections).toEqual([]);
    }
  });
});

describe("validateConfig startup faults", () => {
  it("reports a plain-text credential by Cloud_Connection and setting, never the value (Req 1.18)", () => {
    const faults = faultsOf(
      validateConfig(
        config({ cloudConnections: [simulated({ credentials: { apiKey: SECRET } })] }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ type: "plain-text-credential", setting: "apiKey" });
    expect(faults[0]?.message).toContain('"Lab"');
    expect(faults[0]?.message).toContain('"apiKey"');
    expect(JSON.stringify(faults)).not.toContain(SECRET);
  });

  it("reports a Cloud_Connection without a name by its position (Req 1.21)", () => {
    const faults = faultsOf(
      validateConfig(
        config({ cloudConnections: [simulated(), simulated({ id: "two", name: " " })] }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults.map(({ type }) => type)).toEqual(["connection-without-name"]);
    expect(faults[0]?.message).toContain("position 2 of cloudConnections");
  });

  it("reports a missing and a repeated identifier with each Cloud_Connection's name (Req 1.30)", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          cloudConnections: [
            simulated({ id: "dup", name: "A" }),
            simulated({ id: undefined, name: "B" }),
            simulated({ id: "dup", name: "C" }),
          ],
        }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults.map(({ type }) => type)).toEqual([
      "connection-without-identifier",
      "duplicate-connection-identifier",
    ]);
    expect(faults[0]?.message).toContain('"B"');
    expect(faults[1]?.message).toContain('"A" and the Cloud_Connection "C"');
    expect(faults[1]?.message).toContain('"dup"');
  });

  it("reports a core setting out of range with the setting and the range (Req 1.22)", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          refreshIntervalSeconds: 1,
          cloudConnections: [
            simulated({
              simulated: {
                regionCount: 1,
                availabilityZonesPerRegion: 1,
                hostsPerAvailabilityZone: 1,
                vmsPerAvailabilityZone: 1,
                faultRate: 1_001,
              },
            }),
          ],
        }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults).toHaveLength(2);
    expect(faults[0]).toMatchObject({
      type: "config-setting-out-of-range",
      setting: "Refresh_Interval",
      range: { min: 5, max: 300 },
    });
    expect(faults[0]?.message).toContain(
      "Refresh_Interval must be a whole number from 5 to 300 seconds",
    );
    expect(faults[1]?.message).toBe(
      'The setting simulated.faultRate of the Cloud_Connection "Lab": Fault_Rate must be a number from 0 to 1,000 per minute',
    );
  });

  it("reports an Activity_Interval outside its adapter type's values, naming the Cloud_Connection (hall-polish Req 26.2)", () => {
    const sim = (seconds: number) =>
      simulated({
        simulated: {
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
          activityIntervalSeconds: seconds,
        },
      });
    const faults = faultsOf(
      validateConfig(
        config({
          cloudConnections: [
            sim(5),
            { id: "prod", name: "Prod", adapterType: "aws", activityIntervalSeconds: 60 },
            { id: "az", name: "Az", adapterType: "azure", activityIntervalSeconds: 3_601 },
          ],
        }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults).toHaveLength(3);
    for (const fault of faults) {
      expect(fault).toMatchObject({
        type: "config-setting-out-of-range",
        setting: "Activity_Interval",
      });
    }
    expect(faults[0]).toMatchObject({ range: { min: 10, max: 3_600 } });
    expect(faults[0]?.message).toBe(
      'The setting simulated.activityIntervalSeconds of the Cloud_Connection "Lab": Activity_Interval must be 0 or a whole number from 10 to 3,600 seconds',
    );
    expect(faults[1]).toMatchObject({ range: { min: 300, max: 3_600 } });
    expect(faults[1]?.message).toBe(
      'The setting activityIntervalSeconds of the Cloud_Connection "Prod": Activity_Interval must be 0 or a whole number from 300 to 3,600 seconds',
    );
    expect(faults[2]?.message).toContain('"Az"');

    // 0 and the ends of each range start.
    for (const [simSeconds, awsSeconds] of [
      [0, 0],
      [10, 300],
      [3_600, 3_600],
    ] as const) {
      const result = validateConfig(
        config({
          cloudConnections: [
            sim(simSeconds),
            { id: "prod", name: "Prod", adapterType: "aws", activityIntervalSeconds: awsSeconds },
          ],
        }),
        MODULES,
        OPTIONS,
      );
      expect(result.ok).toBe(true);
    }
  });

  it("runs the Extension_Registry's checks of settings, Rack_Slots, and simulation counts (Req 1.28, 9.7, 9.26)", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          extensions: {
            [FIXTURE_EXTENSION_NAME]: { enabled: true, settings: { errorThresholdPercent: 500 } },
          },
          rackKindSlots: { Fixture_Resource_Rack: 49 },
          cloudConnections: [
            simulated({
              simulated: {
                regionCount: 1,
                availabilityZonesPerRegion: 1,
                hostsPerAvailabilityZone: 1,
                vmsPerAvailabilityZone: 1,
                extensionCounts: { [FIXTURE_EXTENSION_NAME]: { appliancesPerRegion: 501 } },
              },
            }),
          ],
        }),
        MODULES,
        OPTIONS,
      ),
    );
    const types = faults.map(({ type }) => type);
    expect(types).toContain("setting-out-of-range");
    expect(types).toContain("configured-slot-count");
    expect(types).toContain("simulation-count-out-of-range");
  });

  it("reports an Extension that the build lacks", () => {
    const faults = faultsOf(
      validateConfig(config({ extensions: { Missing: { enabled: true } } }), MODULES, OPTIONS),
    );
    expect(faults.map(({ type }) => type)).toEqual(["unknown-extension"]);
  });

  it("puts no credential value in any message, whatever form the credential has", () => {
    const credentials = {
      plain: SECRET,
      wrongKey: { value: SECRET },
      refAsString: { secretRef: SECRET },
      extraKey: { secretRef: { env: "A" }, value: SECRET },
      nested: { secretRef: { env: { value: SECRET } } },
    };
    const faults = faultsOf(
      validateConfig(
        {
          refreshIntervalSeconds: 0,
          cloudConnections: [
            simulated({ credentials }),
            { adapterType: "aws", credentials, password: SECRET },
          ],
        },
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults.length).toBeGreaterThan(5);
    expect(faults.map(({ type }) => type)).toContain("plain-text-credential");
    expect(JSON.stringify(faults)).not.toContain(SECRET);
    expect(startupFaultReport(faults)).not.toContain(SECRET);
  });

  it("reports input that is no JSON object", () => {
    const faults = faultsOf(validateConfig([1, 2], MODULES, OPTIONS));
    expect(faults.map(({ message }) => message)).toEqual([
      "The Backend_Configuration must be a JSON object",
    ]);
  });
});

/** A configuration without the named top-level sections, built without `withAccessAndAudit`. */
function without(...sections: readonly string[]): Record<string, unknown> {
  const full = config();
  return Object.fromEntries(Object.entries(full).filter(([key]) => !sections.includes(key)));
}

/** The `access` section of the test configuration with the given changes. */
function access(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...TEST_ACCESS_CONFIG, ...overrides };
}

/** A `server` section that passes every check without `plainHttpForTests`. */
const TLS_SERVER = {
  publicUrl: "https://rackwalk.example.com",
  tls: {
    certificateFile: "tls/rackwalk.crt",
    privateKey: { secretRef: { store: "rackwalk.key" } },
  },
} as const;

describe("validateConfig access and audit sections (access-and-audit Req 1.9, 5.1, 5.6)", () => {
  it("loads a configuration with TLS, access, and audit without the test option", () => {
    const result = validateConfig(config({ server: TLS_SERVER }), MODULES);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.parsed.access?.sessionIdleTimeoutMinutes).toBe(30);
      expect(result.config.parsed.access?.sessionMaxLifetimeHours).toBe(12);
    }
  });

  it("reports a missing access section by its setting name", () => {
    const faults = faultsOf(validateConfig(without("access"), MODULES, OPTIONS));
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ type: "access-not-configured", setting: "access" });
    expect(faults[0]?.message).toContain("access.identityProvider");
  });

  it("reports an access section without an identityProvider", () => {
    const faults = faultsOf(
      validateConfig(
        config({ access: { roleGroups: TEST_ACCESS_CONFIG.roleGroups } }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "access-not-configured",
      setting: "access.identityProvider",
      path: ["access", "identityProvider"],
    });
  });

  it("reports a roleGroups that maps no group to any Role", () => {
    for (const roleGroups of [undefined, { Member: [], Administrator: [] }]) {
      const section = access({});
      delete section.roleGroups;
      const faults = faultsOf(
        validateConfig(
          config({ access: roleGroups === undefined ? section : { ...section, roleGroups } }),
          MODULES,
          OPTIONS,
        ),
      );
      expect(faults.map(({ type }) => type)).toEqual(["role-groups-empty"]);
      expect(faults[0]?.message).toContain("access.roleGroups");
    }
  });

  it("accepts a group listed under both Roles (Req 1.4)", () => {
    const result = validateConfig(
      config({
        access: access({ roleGroups: { Member: ["ops"], Administrator: ["ops"] } }),
      }),
      MODULES,
      OPTIONS,
    );
    expect(result.ok).toBe(true);
  });

  it("reports a missing audit section and an audit section without an output", () => {
    for (const input of [without("audit"), config({ audit: {} })]) {
      const faults = faultsOf(validateConfig(input, MODULES, OPTIONS));
      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({
        type: "audit-output-not-configured",
        setting: "audit.output",
      });
    }
  });

  it("reports a missing server.tls without the test option and skips it with the option", () => {
    const input = config({ server: { publicUrl: TLS_SERVER.publicUrl } });
    const faults = faultsOf(validateConfig(input, MODULES));
    expect(faults.map(({ type }) => type)).toEqual(["tls-not-configured"]);
    expect(faults[0]).toMatchObject({ setting: "server.tls", path: ["server", "tls"] });
    expect(validateConfig(input, MODULES, OPTIONS).ok).toBe(true);
  });

  it("reports a publicUrl that does not use https without the test option and skips it with the option", () => {
    const input = config({ server: { ...TLS_SERVER, publicUrl: "http://rackwalk.example.com" } });
    const faults = faultsOf(validateConfig(input, MODULES));
    expect(faults.map(({ type }) => type)).toEqual(["public-url-not-https"]);
    expect(faults[0]).toMatchObject({ setting: "server.publicUrl" });
    expect(validateConfig(input, MODULES, OPTIONS).ok).toBe(true);
  });

  it("reports every missing section together", () => {
    const faults = faultsOf(validateConfig({}, MODULES));
    expect(faults.map(({ type }) => type)).toEqual([
      "access-not-configured",
      "audit-output-not-configured",
      "tls-not-configured",
      "public-url-not-configured",
    ]);
  });

  it("reports a missing publicUrl without the test option and skips it with the option", () => {
    const input = config({ server: { tls: TLS_SERVER.tls } });
    const faults = faultsOf(validateConfig(input, MODULES));
    expect(faults.map(({ type }) => type)).toEqual(["public-url-not-configured"]);
    expect(faults[0]).toMatchObject({ setting: "server.publicUrl", path: ["server", "publicUrl"] });
    expect(validateConfig(input, MODULES, OPTIONS).ok).toBe(true);
  });
});

describe("validateConfig Session settings (access-and-audit Req 5.2)", () => {
  it.each([
    ["sessionIdleTimeoutMinutes", 4, "Session_Idle_Timeout", 5, 480, "minutes"],
    ["sessionIdleTimeoutMinutes", 481, "Session_Idle_Timeout", 5, 480, "minutes"],
    ["sessionMaxLifetimeHours", 0, "Session_Max_Lifetime", 1, 168, "hours"],
    ["sessionMaxLifetimeHours", 169, "Session_Max_Lifetime", 1, 168, "hours"],
  ] as const)(
    "reports %s = %d with its name, range, and unit",
    (key, value, setting, min, max, unit) => {
      const faults = faultsOf(
        validateConfig(config({ access: access({ [key]: value }) }), MODULES, OPTIONS),
      );
      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({
        type: "config-setting-out-of-range",
        setting,
        range: { min, max },
        path: ["access", key],
      });
      expect(faults[0]?.message).toBe(
        `The setting access.${key}: ${setting} must be a whole number from ${min} to ${max} ${unit}`,
      );
    },
  );

  it("accepts the ends of each range", () => {
    for (const [idle, lifetime] of [
      [5, 1],
      [480, 168],
    ] as const) {
      const result = validateConfig(
        config({
          access: access({ sessionIdleTimeoutMinutes: idle, sessionMaxLifetimeHours: lifetime }),
        }),
        MODULES,
        OPTIONS,
      );
      expect(result.ok).toBe(true);
    }
  });
});

describe("validateConfig plain-text secrets of access-and-audit (Req 3.12, 5.4)", () => {
  it("reports a plain-text Identity_Provider client secret by its setting name, never the value", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          access: access({
            identityProvider: { ...TEST_ACCESS_CONFIG.identityProvider, clientSecret: SECRET },
          }),
        }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "plain-text-credential",
      setting: "access.identityProvider.clientSecret",
    });
    expect(faults[0]?.message).toContain("access.identityProvider.clientSecret");
    expect(JSON.stringify(faults)).not.toContain(SECRET);
    expect(startupFaultReport(faults)).not.toContain(SECRET);
  });

  it("reports a plain-text TLS private key by its setting name, never the value", () => {
    const faults = faultsOf(
      validateConfig(
        config({ server: { ...TLS_SERVER, tls: { ...TLS_SERVER.tls, privateKey: SECRET } } }),
        MODULES,
      ),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "plain-text-credential",
      setting: "server.tls.privateKey",
    });
    expect(faults[0]?.message).toContain("server.tls.privateKey");
    expect(JSON.stringify(faults)).not.toContain(SECRET);
    expect(startupFaultReport(faults)).not.toContain(SECRET);
  });

  it("reports a plain-text Cloud_Sign_In secret by Cloud_Connection and setting, never the value", () => {
    const faults = faultsOf(
      validateConfig(
        config({
          cloudConnections: [
            simulated({
              cloudSignIn: {
                options: { region: "eu-west-1" },
                credentials: {
                  clientKey: SECRET,
                  ok: { secretRef: { env: "LAB_SIGN_IN_OK" } },
                },
              },
            }),
          ],
        }),
        MODULES,
        OPTIONS,
      ),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "plain-text-credential",
      setting: "cloudSignIn.credentials.clientKey",
      path: ["cloudConnections", 0, "cloudSignIn", "credentials", "clientKey"],
      connections: [{ position: 1, name: "Lab", id: "lab" }],
    });
    expect(faults[0]?.message).toContain('"Lab"');
    expect(faults[0]?.message).toContain('"clientKey"');
    expect(JSON.stringify(faults)).not.toContain(SECRET);
    expect(startupFaultReport(faults)).not.toContain(SECRET);
  });

  it("loads the Cloud_Sign_In settings of a Cloud_Connection as Secret_References", () => {
    const result = validateConfig(
      config({
        cloudConnections: [
          simulated({
            cloudSignIn: {
              options: { region: "eu-west-1" },
              credentials: { clientKey: { secretRef: { env: "LAB_SIGN_IN_KEY" } } },
            },
          }),
        ],
      }),
      MODULES,
      OPTIONS,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.cloudConnections[0]?.cloudSignIn).toEqual({
        options: { region: "eu-west-1" },
        credentials: { clientKey: { env: "LAB_SIGN_IN_KEY" } },
      });
    }
  });
});

describe("the startup checks of administration (Req 1.9, 1.17)", () => {
  it("reports a plain-text storage.credentialKey by its setting name, never the value", () => {
    const faults = faultsOf(
      validateConfig(config({ storage: { credentialKey: SECRET } }), MODULES, OPTIONS),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "plain-text-credential",
      setting: "storage.credentialKey",
      path: ["storage", "credentialKey"],
    });
    expect(faults[0]?.message).toContain("storage.credentialKey");
    expect(JSON.stringify(faults)).not.toContain(SECRET);
    expect(startupFaultReport(faults)).not.toContain(SECRET);
  });

  it("accepts storage.credentialKey given as a Secret_Reference", () => {
    const result = validateConfig(
      config({ storage: { credentialKey: { secretRef: { env: "RACKWALK_CREDENTIAL_KEY" } } } }),
      MODULES,
      OPTIONS,
    );
    expect(result.ok).toBe(true);
  });

  it("reports an identifier that a configured and a saved Cloud_Connection share, naming both", () => {
    const faults = connectionIdCollisionFaults(
      [named("lab", "Lab"), named("prod", "Production")],
      [named("prod", "Saved production"), named("other", "Other")],
    );
    expect(faults).toEqual([
      expect.objectContaining({
        type: "id-collision",
        id: "prod",
        connections: [{ position: 2, name: "Production", id: "prod" }],
        savedConnections: [{ id: "prod", name: "Saved production" }],
        path: ["cloudConnections", 1, "id"],
      }),
    ]);
    expect(faults[0]?.message).toContain('"Production"');
    expect(faults[0]?.message).toContain('"Saved production"');
    expect(faults[0]?.message).toContain('"prod"');
  });

  it("reports nothing where no identifier is shared", () => {
    expect(connectionIdCollisionFaults([named("lab", "Lab")], [named("prod", "Lab")])).toEqual([]);
    expect(connectionIdCollisionFaults([named("lab", "Lab")], [])).toEqual([]);
    expect(connectionIdCollisionFaults([], [named("lab", "Lab")])).toEqual([]);
  });
});

describe("startupFaultReport", () => {
  it("writes every fault's message on a line of its own", () => {
    const report = startupFaultReport(
      faultsOf(validateConfig({ refreshIntervalSeconds: 1, racksPerRow: 51 }, MODULES, OPTIONS)),
    );
    const lines = report.split("\n");
    expect(lines[0]).toContain("2 problems");
    expect(lines.slice(1)).toEqual([
      "- The setting refreshIntervalSeconds: Refresh_Interval must be a whole number from 5 to 300 seconds",
      "- The setting racksPerRow: Racks_Per_Row must be a whole number from 1 to 50",
    ]);
  });
});

// keyless-connections task 6.1 (design choice 4; Req 2.5, 2.14, 2.18, 2.20, 2.22, 3.5).
describe("validateConfig on the connectionKinds section", () => {
  const ROLE_ARN = "arn:aws:iam::123456789012:role/rackwalk-backend";
  const TEMPLATE_URL =
    "https://example-bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json";
  const ENTRA_APP = {
    clientId: "00000000-0000-0000-0000-000000000000",
    certificate: { secretRef: { env: "RACKWALK_ENTRA_CERT_PEM" } },
  };

  function withKinds(section: Record<string, unknown>): ConfigResult {
    return validateConfig(config({ connectionKinds: section }), MODULES, OPTIONS);
  }

  function awsFaults(aws: Record<string, unknown>): readonly StartupFault[] {
    return faultsOf(
      withKinds({ aws: { rackwalkRoleArn: ROLE_ARN, readerTemplateUrl: TEMPLATE_URL, ...aws } }),
    );
  }

  it("loads a configuration without the section, which allows stored keys", () => {
    const result = validateConfig(config(), MODULES, OPTIONS);
    expect(result.ok).toBe(true);
    expect(result.ok && result.config.parsed.connectionKinds).toBeUndefined();
  });

  it("loads a full section, and one without storedKeys", () => {
    for (const section of [
      {
        storedKeys: "refused",
        aws: { rackwalkRoleArn: ROLE_ARN, readerTemplateUrl: TEMPLATE_URL },
        azure: { entraApp: ENTRA_APP },
      },
      {
        aws: {
          rackwalkRoleArn: "arn:aws-us-gov:iam::123456789012:role/path/x",
          readerTemplateUrl: "https://s3.us-gov-west-1.amazonaws.com/my.bucket/t/reader.json",
        },
      },
      { azure: { entraApp: { clientId: "app", clientSecret: { secretRef: { env: "ENTRA" } } } } },
    ]) {
      expect(withKinds(section).ok).toBe(true);
    }
  });

  it.each([
    "arn:aws:iam::12345678901:role/x",
    "arn:aws:iam::123456789012:user/x",
    "arn:aws:iam::123456789012:role/",
    "rackwalk-backend",
  ])("refuses the rackwalkRoleArn %s, naming the setting", (arn) => {
    const faults = awsFaults({ rackwalkRoleArn: arn });
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "connection-kinds-invalid",
      setting: "connectionKinds.aws.rackwalkRoleArn",
    });
    expect(faults[0]?.message).toContain("connectionKinds.aws.rackwalkRoleArn");
    expect(faults[0]?.message).not.toContain(arn);
  });

  it.each([
    "https://example-bucket.s3.amazonaws.com/reader.json",
    "https://s3.amazonaws.com/example-bucket/reader.json",
    "http://example-bucket.s3.us-east-1.amazonaws.com/reader.json",
    "https://example-bucket.s3.us-east-1.amazonaws.com/",
    "https://s3.us-east-1.amazonaws.com/example-bucket/",
    "https://example-bucket.s3.us-east-1.amazonaws.com:8443/reader.json",
    "https://example.com/reader.json",
    "not a url",
  ])("refuses the readerTemplateUrl %s, naming the setting", (url) => {
    const faults = awsFaults({ readerTemplateUrl: url });
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      type: "connection-kinds-invalid",
      setting: "connectionKinds.aws.readerTemplateUrl",
    });
    expect(faults[0]?.message).not.toContain(url);
  });

  it("refuses a Rackwalk_Entra_App with both credentials or neither, naming the setting", () => {
    for (const entraApp of [
      { clientId: "app" },
      { ...ENTRA_APP, clientSecret: { secretRef: { env: "ENTRA" } } },
    ]) {
      const faults = faultsOf(withKinds({ azure: { entraApp } }));
      expect(faults.map((fault) => fault.message)).toContainEqual(
        expect.stringContaining("connectionKinds.azure.entraApp"),
      );
    }
  });

  it.each(["certificate", "clientSecret"])(
    "aborts on a plain-text Rackwalk_Entra_App %s, naming the setting and not the value",
    (name) => {
      const value = "-----BEGIN PRIVATE KEY-----plain";
      const faults = faultsOf(
        withKinds({ azure: { entraApp: { clientId: "app", [name]: value } } }),
      );
      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({
        type: "plain-text-credential",
        setting: `connectionKinds.azure.entraApp.${name}`,
      });
      expect(faults[0]?.message).toContain(`connectionKinds.azure.entraApp.${name}`);
      expect(faults[0]?.message).not.toContain(value);
    },
  );
});

describe("readerTemplateRegion", () => {
  it("gives the Region of both S3 URL forms", () => {
    expect(readerTemplateRegion("https://b-1.s3.eu-west-2.amazonaws.com/a/b.json")).toBe(
      "eu-west-2",
    );
    expect(readerTemplateRegion("https://s3.ap-southeast-1.amazonaws.com/b-1/b.json")).toBe(
      "ap-southeast-1",
    );
    expect(readerTemplateRegion("https://s3.ap-southeast-1.amazonaws.com/b-1")).toBeUndefined();
  });
});
