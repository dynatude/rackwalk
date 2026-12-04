import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  adminConnectionRequestSchema,
  type BackendConfig,
  backendConfigSchema,
  CORE_SETTING_RANGES,
  CREDENTIAL_FORM_MESSAGE,
  credentialConfigSchema,
  type SettingRange,
  SIMULATION_SEED_RANGE,
  settingRangeMessage,
} from "./backend-config.js";

type Issue = z.core.$ZodIssue;
type Path = readonly PropertyKey[];

/** The issues of a configuration that the schema must reject. */
function issuesOf(input: unknown): Issue[] {
  const result = backendConfigSchema.safeParse(input);
  expect(result.success, "the configuration should be rejected").toBe(false);
  return result.success ? [] : result.error.issues;
}

function issueAt(issues: readonly Issue[], path: Path): Issue | undefined {
  return issues.find(
    (issue) =>
      issue.path.length === path.length && issue.path.every((part, index) => part === path[index]),
  );
}

/** A minimal simulated Cloud_Connection, with the given Simulated_Adapter settings added. */
function simulatedConnection(settings: Record<string, unknown> = {}, extra = {}) {
  return {
    id: "sim-1",
    name: "Demo",
    adapterType: "simulated",
    simulated: {
      regionCount: 1,
      availabilityZonesPerRegion: 2,
      hostsPerAvailabilityZone: 3,
      vmsPerAvailabilityZone: 4,
      ...settings,
    },
    ...extra,
  };
}

const withConnection = (connection: unknown) => ({ cloudConnections: [connection] });

describe("backendConfigSchema defaults", () => {
  it("gives an empty configuration the glossary defaults and empty sections", () => {
    const parsed: BackendConfig = backendConfigSchema.parse({});
    expect(parsed).toEqual({
      server: { host: "127.0.0.1", port: 8080, trustProxy: false },
      storage: { sqlitePath: "rackwalk.sqlite" },
      refreshIntervalSeconds: 30,
      hostSlotsPerRack: 20,
      vmSlotsPerRack: 30,
      racksPerRow: 20,
      operationTimeoutSeconds: 300,
      rackKindSlots: {},
      healthRules: [],
      extensions: {},
      cloudConnections: [],
    });
  });

  it("fills in the defaults of a Cloud_Connection and its Simulated_Adapter settings", () => {
    const [connection] = backendConfigSchema.parse(
      withConnection(simulatedConnection()),
    ).cloudConnections;
    expect(connection).toEqual({
      id: "sim-1",
      name: "Demo",
      adapterType: "simulated",
      credentials: {},
      capabilityRemovals: [],
      excludedResourceTypes: [],
      simulated: {
        hideHosts: false,
        regionCount: 1,
        availabilityZonesPerRegion: 2,
        hostsPerAvailabilityZone: 3,
        vmsPerAvailabilityZone: 4,
        extensionCounts: {},
        activityIntervalSeconds: 60,
      },
    });
  });

  it("keeps the configured values and leaves an Extension's enabled flag unset when absent", () => {
    const parsed = backendConfigSchema.parse({
      server: { port: 0 },
      refreshIntervalSeconds: 60,
      rackKindSlots: { Network_Rack: 42 },
      extensions: {
        Compute: {},
        Network: { enabled: false, settings: { portErrorThreshold: 0.5 } },
      },
    });
    expect(parsed.server).toEqual({ host: "127.0.0.1", port: 0, trustProxy: false });
    expect(parsed.refreshIntervalSeconds).toBe(60);
    expect(parsed.rackKindSlots).toEqual({ Network_Rack: 42 });
    expect(parsed.extensions).toEqual({
      Compute: { settings: {} },
      Network: { enabled: false, settings: { portErrorThreshold: 0.5 } },
    });
  });

  it("rejects an unknown key, so a misspelled setting does not pass unnoticed", () => {
    const issues = issuesOf({ refreshInterval: 30 });
    expect(issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
  });

  it("keeps the client assets directory where given and leaves it absent otherwise", () => {
    const parsed = backendConfigSchema.parse({ server: { clientAssetsDir: "../client/dist" } });
    expect(parsed.server).toEqual({
      host: "127.0.0.1",
      port: 8080,
      clientAssetsDir: "../client/dist",
      trustProxy: false,
    });
    expect("clientAssetsDir" in backendConfigSchema.parse({}).server).toBe(false);
  });

  it("rejects an empty client assets directory", () => {
    const issue = issueAt(issuesOf({ server: { clientAssetsDir: "" } }), [
      "server",
      "clientAssetsDir",
    ]);
    expect(issue?.message).toBe("The client assets directory must be a non-empty string");
  });
});

describe("range checks of the core settings", () => {
  type Case = [string, SettingRange, (value: unknown) => unknown, Path];
  const simPath = (key: string): Path => ["cloudConnections", 0, "simulated", key];
  const R = CORE_SETTING_RANGES;
  const cases: Case[] = [
    [
      "Refresh_Interval",
      R.refreshInterval,
      (v) => ({ refreshIntervalSeconds: v }),
      ["refreshIntervalSeconds"],
    ],
    [
      "Host_Slots_Per_Rack",
      R.hostSlotsPerRack,
      (v) => ({ hostSlotsPerRack: v }),
      ["hostSlotsPerRack"],
    ],
    ["VM_Slots_Per_Rack", R.vmSlotsPerRack, (v) => ({ vmSlotsPerRack: v }), ["vmSlotsPerRack"]],
    ["Racks_Per_Row", R.racksPerRow, (v) => ({ racksPerRow: v }), ["racksPerRow"]],
    [
      "Migration_Rate",
      R.migrationRate,
      (v) => withConnection(simulatedConnection({ migrationRate: v })),
      simPath("migrationRate"),
    ],
    [
      "Fault_Rate",
      R.faultRate,
      (v) => withConnection(simulatedConnection({ faultRate: v })),
      simPath("faultRate"),
    ],
    [
      "Fault_Duration",
      R.faultDuration,
      (v) => withConnection(simulatedConnection({ faultDurationSeconds: v })),
      simPath("faultDurationSeconds"),
    ],
    [
      "Read_Failure_Percentage",
      R.readFailurePercentage,
      (v) => withConnection(simulatedConnection({ readFailurePercentage: v })),
      simPath("readFailurePercentage"),
    ],
    [
      "Rate_Limit_Rate",
      R.rateLimitRate,
      (v) => withConnection(simulatedConnection({ rateLimitRate: v })),
      simPath("rateLimitRate"),
    ],
    [
      "Operation_Delay",
      R.operationDelay,
      (v) => withConnection(simulatedConnection({ operationDelaySeconds: v })),
      simPath("operationDelaySeconds"),
    ],
    [
      "Operation_Failure_Percentage",
      R.operationFailurePercentage,
      (v) => withConnection(simulatedConnection({ operationFailurePercentage: v })),
      simPath("operationFailurePercentage"),
    ],
    [
      "Authentication_Failure_Period start",
      R.authenticationFailurePeriodStart,
      (v) =>
        withConnection(
          simulatedConnection({
            authenticationFailurePeriod: { startSeconds: v, lengthSeconds: 60 },
          }),
        ),
      [...simPath("authenticationFailurePeriod"), "startSeconds"],
    ],
    [
      "Authentication_Failure_Period length",
      R.authenticationFailurePeriodLength,
      (v) =>
        withConnection(
          simulatedConnection({
            authenticationFailurePeriod: { startSeconds: 0, lengthSeconds: v },
          }),
        ),
      [...simPath("authenticationFailurePeriod"), "lengthSeconds"],
    ],
    [
      "Operation_Timeout",
      R.operationTimeout,
      (v) => ({ operationTimeoutSeconds: v }),
      ["operationTimeoutSeconds"],
    ],
    [
      "Session_Idle_Timeout",
      R.sessionIdleTimeout,
      (v) => ({ access: { sessionIdleTimeoutMinutes: v } }),
      ["access", "sessionIdleTimeoutMinutes"],
    ],
    [
      "Session_Max_Lifetime",
      R.sessionMaxLifetime,
      (v) => ({ access: { sessionMaxLifetimeHours: v } }),
      ["access", "sessionMaxLifetimeHours"],
    ],
  ];

  it("give the glossary ranges and defaults", () => {
    expect(
      Object.values(R).map(({ setting, min, max, ...rest }) => [
        setting,
        min,
        max,
        "default" in rest ? rest.default : undefined,
      ]),
    ).toEqual([
      ["Refresh_Interval", 5, 300, 30],
      ["Host_Slots_Per_Rack", 1, 48, 20],
      ["VM_Slots_Per_Rack", 1, 48, 30],
      ["Racks_Per_Row", 1, 50, 20],
      ["Operation_Timeout", 10, 3_600, 300],
      ["Migration_Rate", 0, 1_000, undefined],
      ["Fault_Rate", 0, 1_000, undefined],
      ["Fault_Duration", 1, 86_400, undefined],
      ["Read_Failure_Percentage", 0, 100, undefined],
      ["Rate_Limit_Rate", 0, 60, undefined],
      ["Authentication_Failure_Period start", 0, 86_400, undefined],
      ["Authentication_Failure_Period length", 1, 86_400, undefined],
      ["Operation_Delay", 0, 600, undefined],
      ["Operation_Failure_Percentage", 0, 100, undefined],
      ["Session_Idle_Timeout", 5, 480, 30],
      ["Session_Max_Lifetime", 1, 168, 12],
    ]);
  });

  it("name the setting and its range in the message", () => {
    expect(settingRangeMessage(R.refreshInterval)).toBe(
      "Refresh_Interval must be a whole number from 5 to 300 seconds",
    );
    expect(settingRangeMessage(R.migrationRate)).toBe(
      "Migration_Rate must be a number from 0 to 1,000 per minute",
    );
    expect(settingRangeMessage(R.faultDuration)).toBe(
      "Fault_Duration must be a whole number from 1 to 86,400 seconds",
    );
    expect(settingRangeMessage(R.sessionIdleTimeout)).toBe(
      "Session_Idle_Timeout must be a whole number from 5 to 480 minutes",
    );
    expect(settingRangeMessage(R.sessionMaxLifetime)).toBe(
      "Session_Max_Lifetime must be a whole number from 1 to 168 hours",
    );
  });

  it.each(cases)("accept both ends of the range of %s", (_name, range, build) => {
    expect(backendConfigSchema.safeParse(build(range.min)).success).toBe(true);
    expect(backendConfigSchema.safeParse(build(range.max)).success).toBe(true);
  });

  it.each(cases)("reject values of %s outside its range", (name, range, build, path) => {
    const invalid: unknown[] = [range.min - 1, range.max + 1, String(range.min), null];
    if (range.whole) {
      invalid.push(range.min + 0.5);
    }
    for (const value of invalid) {
      const issue = issueAt(issuesOf(build(value)), path);
      expect(issue, `an issue for ${String(value)}`).toBeDefined();
      expect(issue?.message).toContain(name);
      expect(issue?.message).toContain(
        `from ${range.min.toLocaleString("en-US")} to ${range.max.toLocaleString("en-US")}`,
      );
    }
  });

  it("accepts fractional rates and percentages", () => {
    const parsed = backendConfigSchema.parse(
      withConnection(
        simulatedConnection({
          migrationRate: 0.5,
          readFailurePercentage: 12.5,
          rateLimitRate: 1.5,
        }),
      ),
    );
    expect(parsed.cloudConnections[0]).toMatchObject({
      simulated: { migrationRate: 0.5, readFailurePercentage: 12.5, rateLimitRate: 1.5 },
    });
  });
});

describe("Simulated_Adapter settings", () => {
  const counts = [
    "regionCount",
    "availabilityZonesPerRegion",
    "hostsPerAvailabilityZone",
    "vmsPerAvailabilityZone",
  ];

  it("accept counts of 0 and counts with no upper bound", () => {
    for (const count of counts) {
      for (const value of [0, 10_000_000]) {
        const result = backendConfigSchema.safeParse(
          withConnection(simulatedConnection({ [count]: value })),
        );
        expect(result.success, `${count} = ${value}`).toBe(true);
      }
    }
  });

  it("reject a negative, fractional, or missing count", () => {
    for (const count of counts) {
      for (const value of [-1, 1.5, undefined]) {
        const issue = issueAt(issuesOf(withConnection(simulatedConnection({ [count]: value }))), [
          "cloudConnections",
          0,
          "simulated",
          count,
        ]);
        expect(issue?.message, `${count} = ${String(value)}`).toMatch(
          /must be a whole number of 0 or more$/,
        );
      }
    }
  });

  it("take the seed, the hide-Hosts setting, and the simulation counts of each Extension", () => {
    const parsed = backendConfigSchema.parse(
      withConnection(
        simulatedConnection({
          seed: SIMULATION_SEED_RANGE.max,
          hideHosts: true,
          extensionCounts: { Network: { switchesPerRegion: 4 } },
        }),
      ),
    );
    expect(parsed.cloudConnections[0]).toMatchObject({
      simulated: {
        seed: SIMULATION_SEED_RANGE.max,
        hideHosts: true,
        extensionCounts: { Network: { switchesPerRegion: 4 } },
      },
    });
  });

  it("take the Identity_Provider groups permitted to run Operations, and reject an empty name", () => {
    const parsed = backendConfigSchema.parse(
      withConnection(simulatedConnection({ operationPermittedGroups: ["ops", "sre"] })),
    );
    expect(parsed.cloudConnections[0]).toMatchObject({
      simulated: { operationPermittedGroups: ["ops", "sre"] },
    });
    const groupsPath = "cloudConnections.0.simulated.operationPermittedGroups";
    for (const value of [[""], "ops", [1]]) {
      const issues = issuesOf(
        withConnection(simulatedConnection({ operationPermittedGroups: value })),
      );
      expect(
        issues.some(({ path }) => path.slice(0, 4).join(".") === groupsPath),
        JSON.stringify(value),
      ).toBe(true);
    }
  });

  it("reject a seed outside the unsigned 32-bit range and a fractional simulation count", () => {
    const seedIssue = issueAt(issuesOf(withConnection(simulatedConnection({ seed: -1 }))), [
      "cloudConnections",
      0,
      "simulated",
      "seed",
    ]);
    expect(seedIssue?.message).toBe(settingRangeMessage(SIMULATION_SEED_RANGE));
    const countIssue = issueAt(
      issuesOf(
        withConnection(simulatedConnection({ extensionCounts: { Network: { switches: 1.5 } } })),
      ),
      ["cloudConnections", 0, "simulated", "extensionCounts", "Network", "switches"],
    );
    expect(countIssue).toBeDefined();
  });
});

describe("Cloud_Connections", () => {
  it("leave the identifier and the name optional and treat blank ones as missing", () => {
    const parsed = backendConfigSchema.parse({
      cloudConnections: [
        { adapterType: "aws" },
        { id: "  ", name: "", adapterType: "azure" },
        { id: "conn:1", name: "Production", adapterType: "aws", endpoint: "eu-west-1" },
      ],
    });
    const [first, second, third] = parsed.cloudConnections;
    expect(first?.id).toBeUndefined();
    expect(first?.name).toBeUndefined();
    expect(second?.id).toBeUndefined();
    expect(second?.name).toBeUndefined();
    expect(third).toMatchObject({ id: "conn:1", name: "Production", endpoint: "eu-west-1" });
  });

  it("take the Capability_Set removals and the excluded resource types", () => {
    const parsed = backendConfigSchema.parse(
      withConnection(
        simulatedConnection(
          {},
          {
            capabilityRemovals: ["change-events", "Reboot"],
            excludedResourceTypes: ["AWS::EC2::Volume"],
          },
        ),
      ),
    );
    expect(parsed.cloudConnections[0]).toMatchObject({
      capabilityRemovals: ["change-events", "Reboot"],
      excludedResourceTypes: ["AWS::EC2::Volume"],
    });
  });

  it("reject an unknown adapter type with the allowed types", () => {
    const issue = issueAt(issuesOf(withConnection({ name: "x", adapterType: "gcp" })), [
      "cloudConnections",
      0,
      "adapterType",
    ]);
    expect(issue?.message).toBe("adapterType must be one of simulated, aws, azure");
  });

  it("require Simulated_Adapter settings exactly where the adapter type is simulated", () => {
    const missing = issueAt(issuesOf(withConnection({ name: "x", adapterType: "simulated" })), [
      "cloudConnections",
      0,
      "simulated",
    ]);
    expect(missing?.message).toContain("Simulated_Adapter settings");
    const misplaced = issuesOf(
      withConnection({ ...simulatedConnection(), adapterType: "aws" }),
    ).find((issue) => issue.code === "unrecognized_keys");
    expect(misplaced).toMatchObject({ keys: ["simulated"] });
  });
});

describe("credentials", () => {
  const parseCredential = (credential: unknown) => credentialConfigSchema.safeParse(credential);

  it("accept an env or a store Secret_Reference", () => {
    expect(parseCredential({ secretRef: { env: "AWS_SECRET_ACCESS_KEY" } }).data).toEqual({
      secretRef: { env: "AWS_SECRET_ACCESS_KEY" },
    });
    expect(parseCredential({ secretRef: { store: "aws/secret-key" } }).data).toEqual({
      secretRef: { store: "aws/secret-key" },
    });
  });

  it("accept a bare string as a plain-text credential and drop its value", () => {
    const parsed = backendConfigSchema.parse(
      withConnection(simulatedConnection({}, { credentials: { apiKey: "s3cr3t-plain-value" } })),
    );
    expect(parsed.cloudConnections[0]?.credentials).toEqual({ apiKey: { plainText: true } });
    expect(JSON.stringify(parsed)).not.toContain("s3cr3t-plain-value");
  });

  it.each([
    ["both an env and a store", { secretRef: { env: "A", store: "B" } }],
    ["an empty Secret_Reference", { secretRef: {} }],
    ["an empty environment variable name", { secretRef: { env: "" } }],
    ["a Secret_Reference that is a string", { secretRef: "B" }],
    ["an object without secretRef", { value: "B" }],
    ["a Secret_Reference with another key", { secretRef: { env: "A" }, value: "B" }],
    ["a number", 12_345],
    ["null", null],
  ])("reject %s", (_label, credential) => {
    const issue = issueAt(
      issuesOf(withConnection(simulatedConnection({}, { credentials: { apiKey: credential } }))),
      ["cloudConnections", 0, "credentials", "apiKey"],
    );
    expect(issue?.message).toBe(CREDENTIAL_FORM_MESSAGE);
  });

  it("never put a credential value in an issue", () => {
    const secret = "hunter2-credential-value";
    const credentials = {
      plain: secret,
      wrongKey: { value: secret },
      refAsString: { secretRef: secret },
      extraKey: { secretRef: { env: "A" }, value: secret },
      bothForms: { secretRef: { env: "A", store: secret, password: secret } },
      nestedValue: { secretRef: { env: { value: secret } } },
    };
    const input = {
      refreshIntervalSeconds: 1,
      cloudConnections: [
        simulatedConnection({ faultRate: -1 }, { name: "", credentials }),
        { adapterType: "aws", credentials, password: secret },
      ],
    };
    const result = backendConfigSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.length).toBeGreaterThan(5);
      expect(JSON.stringify(result.error.issues)).not.toContain(secret);
      expect(result.error.message).not.toContain(secret);
      expect(z.prettifyError(result.error)).not.toContain(secret);
    }
  });
});

describe("configured Health_Rules", () => {
  const rule = (overrides: Record<string, unknown> = {}) => ({
    id: "vm-warning-critical",
    kinds: ["VM"],
    conditions: [{ signal: "status", op: "equals", value: "warning" }],
    result: "Critical",
    ...overrides,
  });

  it("take an identifier, the kinds, all-of conditions, and the resulting Health_State", () => {
    const rules = [
      rule(),
      rule({
        id: "port-errors",
        kinds: ["Network_Port", "Virtual_Interface"],
        conditions: [
          { signal: "linkState", op: "oneOf", value: ["Up", "Unknown"] },
          { signal: "errorRate", op: "greaterThan", value: 1 },
          { signal: "enabled", op: "notEquals", value: false },
        ],
        result: "Degraded",
      }),
    ];
    expect(backendConfigSchema.parse({ healthRules: rules }).healthRules).toEqual(rules);
  });

  it.each([
    ["no kinds", rule({ kinds: [] }), ["kinds"]],
    ["no conditions", rule({ conditions: [] }), ["conditions"]],
    [
      "an unknown comparison",
      rule({ conditions: [{ signal: "s", op: "like", value: "x" }] }),
      ["conditions", 0, "op"],
    ],
    [
      "a numeric comparison with a string",
      rule({ conditions: [{ signal: "s", op: "lessThan", value: "5" }] }),
      ["conditions", 0, "value"],
    ],
    [
      "an empty oneOf",
      rule({ conditions: [{ signal: "s", op: "oneOf", value: [] }] }),
      ["conditions", 0, "value"],
    ],
    ["a result that is no Health_State", rule({ result: "Fine" }), ["result"]],
    ["no identifier", rule({ id: "" }), ["id"]],
  ])("reject a rule with %s", (_label, invalid, path) => {
    expect(
      issueAt(issuesOf({ healthRules: [invalid] }), ["healthRules", 0, ...path]),
    ).toBeDefined();
  });

  it("reject an identifier given to two rules", () => {
    const issue = issueAt(issuesOf({ healthRules: [rule(), rule({ result: "Degraded" })] }), [
      "healthRules",
      1,
      "id",
    ]);
    expect(issue?.message).toContain('"vm-warning-critical"');
  });
});

describe("Extension sections", () => {
  it("reject a fractional number of Rack_Slots and a setting that is no number", () => {
    const issues = issuesOf({
      rackKindSlots: { Network_Rack: 40.5 },
      extensions: { Network: { settings: { portErrorThreshold: "high" } } },
    });
    expect(issueAt(issues, ["rackKindSlots", "Network_Rack"])).toBeDefined();
    expect(
      issueAt(issues, ["extensions", "Network", "settings", "portErrorThreshold"]),
    ).toBeDefined();
  });

  it("send the Rack_Slots of Host_Rack and VM_Rack to their core settings", () => {
    const issues = issuesOf({ rackKindSlots: { Host_Rack: 10, VM_Rack: 30 } });
    expect(issueAt(issues, ["rackKindSlots", "Host_Rack"])?.message).toContain("hostSlotsPerRack");
    expect(issueAt(issues, ["rackKindSlots", "VM_Rack"])?.message).toContain("vmSlotsPerRack");
  });

  it("reject a server port outside 0 to 65,535", () => {
    const issue = issueAt(issuesOf({ server: { port: 65_536 } }), ["server", "port"]);
    expect(issue?.message).toBe("The server port must be a whole number from 0 to 65,535");
  });
});

describe("access, audit, TLS, and Cloud_Sign_In sections", () => {
  const access = {
    identityProvider: {
      issuer: "https://login.example.com/realms/ops",
      clientId: "rackwalk",
      clientSecret: { secretRef: { env: "RACKWALK_OIDC_CLIENT_SECRET" } },
    },
    roleGroups: { Member: ["rackwalk-users"], Administrator: ["rackwalk-admins"] },
  };

  it("leave the new sections absent where the file gives none", () => {
    const parsed = backendConfigSchema.parse({});
    expect(parsed.access).toBeUndefined();
    expect(parsed.audit).toBeUndefined();
    expect(parsed.server.tls).toBeUndefined();
    expect(parsed.server.publicUrl).toBeUndefined();
  });

  it("parse the sections of the design and fill in their defaults", () => {
    const parsed = backendConfigSchema.parse({
      server: {
        publicUrl: "https://rackwalk.example.com",
        trustProxy: ["10.0.0.1"],
        tls: {
          certificateFile: "tls/rackwalk.crt",
          privateKey: { secretRef: { store: "rackwalk.key" } },
        },
      },
      access,
      audit: { output: { file: "../var/audit.jsonl" } },
    });
    expect(parsed.server).toMatchObject({
      publicUrl: "https://rackwalk.example.com",
      trustProxy: ["10.0.0.1"],
      tls: {
        certificateFile: "tls/rackwalk.crt",
        privateKey: { secretRef: { store: "rackwalk.key" } },
      },
    });
    expect(parsed.access).toEqual({
      identityProvider: {
        ...access.identityProvider,
        scopes: ["openid", "profile", "email"],
        groupsClaim: "groups",
        displayNameClaims: ["name", "preferred_username", "email"],
      },
      roleGroups: access.roleGroups,
      sessionIdleTimeoutMinutes: 30,
      sessionMaxLifetimeHours: 12,
    });
    expect(parsed.audit).toEqual({ output: { file: "../var/audit.jsonl" } });
    expect(backendConfigSchema.parse({ audit: { output: { stdout: true } } }).audit).toEqual({
      output: { stdout: true },
    });
    expect(backendConfigSchema.parse({ access: {} }).access?.roleGroups).toEqual({
      Member: [],
      Administrator: [],
    });
  });

  it("drop the value of a plain-text client secret, TLS key, or Cloud_Sign_In secret", () => {
    const secret = "plain-secret-value";
    const parsed = backendConfigSchema.parse({
      server: { tls: { certificateFile: "c.pem", privateKey: secret } },
      access: { ...access, identityProvider: { ...access.identityProvider, clientSecret: secret } },
      cloudConnections: [
        simulatedConnection(
          {},
          { cloudSignIn: { options: { region: "eu-west-1" }, credentials: { key: secret } } },
        ),
      ],
    });
    expect(parsed.server.tls?.privateKey).toEqual({ plainText: true });
    expect(parsed.access?.identityProvider?.clientSecret).toEqual({ plainText: true });
    expect(parsed.cloudConnections[0]?.cloudSignIn).toEqual({
      options: { region: "eu-west-1" },
      credentials: { key: { plainText: true } },
    });
    expect(JSON.stringify(parsed)).not.toContain(secret);
  });

  it("reject malformed values of the new sections", () => {
    const issues = issuesOf({
      server: { publicUrl: "rackwalk.example.com", trustProxy: true },
      access: { ...access, roleGroups: { Operator: ["ops"] } },
      audit: { output: { stdout: false } },
    });
    expect(issueAt(issues, ["server", "publicUrl"])).toBeDefined();
    expect(issueAt(issues, ["server", "trustProxy"])).toBeDefined();
    expect(issueAt(issues, ["access", "roleGroups"])?.code).toBe("unrecognized_keys");
    expect(issueAt(issues, ["audit", "output"])).toBeDefined();
  });

  it("parse the example sections of the design's Backend_Configuration additions", () => {
    const example = {
      server: {
        host: "0.0.0.0",
        port: 8443,
        publicUrl: "https://rackwalk.example.com",
        trustProxy: false,
        tls: {
          certificateFile: "tls/rackwalk.crt",
          privateKey: { secretRef: { store: "rackwalk.key" } },
        },
      },
      access: {
        identityProvider: {
          ...access.identityProvider,
          scopes: ["openid", "profile", "email"],
          groupsClaim: "groups",
          displayNameClaims: ["name", "preferred_username", "email"],
        },
        roleGroups: access.roleGroups,
        sessionIdleTimeoutMinutes: 30,
        sessionMaxLifetimeHours: 12,
      },
      audit: { output: { file: "../var/audit.jsonl" } },
    };
    const parsed = backendConfigSchema.parse(example);
    expect(parsed.server).toEqual(example.server);
    expect(parsed.access).toEqual(example.access);
    expect(parsed.audit).toEqual(example.audit);
  });

  it.each([
    ["Session_Idle_Timeout", { sessionIdleTimeoutMinutes: 4 }, "sessionIdleTimeoutMinutes"],
    ["Session_Idle_Timeout", { sessionIdleTimeoutMinutes: 481 }, "sessionIdleTimeoutMinutes"],
    ["Session_Max_Lifetime", { sessionMaxLifetimeHours: 0 }, "sessionMaxLifetimeHours"],
    ["Session_Max_Lifetime", { sessionMaxLifetimeHours: 169 }, "sessionMaxLifetimeHours"],
  ])("reject %s of %o with the range and unit in the message", (setting, values, key) => {
    const issue = issueAt(issuesOf({ access: { ...access, ...values } }), ["access", key]);
    const expected =
      setting === "Session_Idle_Timeout"
        ? "Session_Idle_Timeout must be a whole number from 5 to 480 minutes"
        : "Session_Max_Lifetime must be a whole number from 1 to 168 hours";
    expect(issue?.message).toBe(expected);
  });

  it("still generate a JSON Schema of the file", () => {
    const schema = z.toJSONSchema(backendConfigSchema, { io: "input" });
    expect(schema).toHaveProperty("properties.access");
    expect(schema).toHaveProperty("properties.audit");
  });
});

describe("administration additions", () => {
  const simPath = (key: string): Path => ["cloudConnections", 0, "simulated", key];

  it("reject an Operation_Delay of 601 seconds and an Operation_Failure_Percentage of 101 by name", () => {
    // administration Req 1.12.
    const delay = issueAt(
      issuesOf(withConnection(simulatedConnection({ operationDelaySeconds: 601 }))),
      simPath("operationDelaySeconds"),
    );
    expect(delay?.message).toBe("Operation_Delay must be a whole number from 0 to 600 seconds");
    const failure = issueAt(
      issuesOf(withConnection(simulatedConnection({ operationFailurePercentage: 101 }))),
      simPath("operationFailurePercentage"),
    );
    expect(failure?.message).toBe("Operation_Failure_Percentage must be a number from 0 to 100");
  });

  it("turn a plain-text credentialKey into the plain-text marker without its value", () => {
    const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    const parsed = backendConfigSchema.parse({ storage: { credentialKey: key } });
    expect(parsed.storage.credentialKey).toEqual({ plainText: true });
    expect(JSON.stringify(parsed)).not.toContain(key);
    const reference = backendConfigSchema.parse({
      storage: { credentialKey: { secretRef: { env: "RACKWALK_CREDENTIAL_KEY" } } },
    });
    expect(reference.storage.credentialKey).toEqual({
      secretRef: { env: "RACKWALK_CREDENTIAL_KEY" },
    });
    expect(backendConfigSchema.parse({}).storage.credentialKey).toBeUndefined();
  });

  describe("adminConnectionRequestSchema", () => {
    it("accepts plaintext AWS credentials and Cloud_Sign_In settings", () => {
      // administration Req 1.2.
      const request = {
        adapterType: "aws",
        name: "Production AWS",
        credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "plain-secret" },
        cloudSignIn: {
          options: {
            region: "eu-west-1",
            issuerUrl: "https://example.awsapps.com/start",
            accountId: "123456789012",
          },
          credentials: { clientSecret: "plain-client-secret" },
        },
        excludedResourceTypes: ["AWS::EC2::Volume"],
      };
      expect(adminConnectionRequestSchema.parse(request)).toEqual(request);
    });

    it("accepts plaintext Azure credentials and Cloud_Sign_In settings", () => {
      const request = {
        adapterType: "azure",
        name: "Production Azure",
        credentials: {
          tenantId: "tenant",
          clientId: "client",
          clientSecret: "plain-secret",
          subscriptionId: "subscription",
        },
        cloudSignIn: { options: { tenantId: "tenant", clientId: "sign-in-client" } },
      };
      expect(adminConnectionRequestSchema.parse(request)).toEqual(request);
    });

    it("rejects an unknown field", () => {
      const result = adminConnectionRequestSchema.safeParse({
        adapterType: "aws",
        name: "AWS",
        region: "eu-west-1",
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
    });

    it("accepts a partial change request, leaving absent fields absent", () => {
      // administration Req 1.3: an absent credential keeps the stored one.
      const parsed = adminConnectionRequestSchema.parse({ adapterType: "azure", name: "Renamed" });
      expect(parsed).toEqual({ adapterType: "azure", name: "Renamed" });
      expect("credentials" in parsed).toBe(false);
    });

    it("never puts a plaintext value in an issue", () => {
      const secret = "hunter2-admin-secret";
      const result = adminConnectionRequestSchema.safeParse({
        adapterType: "aws",
        credentials: { secretAccessKey: secret, roleArn: "arn:aws:iam::123456789012:role/x" },
      });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain(secret);
    });
  });
});

describe("keyless-connections additions", () => {
  const ENTRA_APP = {
    clientId: "00000000-0000-4000-8000-0000000e17a0",
    clientSecret: { secretRef: { env: "RACKWALK_ENTRA_SECRET" } },
  };
  const SECTION = {
    storedKeys: "refused",
    aws: {
      rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
      readerTemplateUrl:
        "https://example-bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json",
    },
    azure: { entraApp: ENTRA_APP },
  };

  describe("connectionKinds", () => {
    it("leaves a Backend_Configuration without the section as before", () => {
      // keyless-connections Req 3.4, 3.5.
      const input = withConnection(simulatedConnection());
      const parsed = backendConfigSchema.parse(input);
      expect("connectionKinds" in parsed).toBe(false);
      expect(backendConfigSchema.parse({})).not.toHaveProperty("connectionKinds");
    });

    it("parses the section with a Secret_Reference credential", () => {
      const parsed = backendConfigSchema.parse({ connectionKinds: SECTION });
      expect(parsed.connectionKinds).toEqual(SECTION);
    });

    it("parses a plain-text Rackwalk_Entra_App credential to the plain-text marker", () => {
      const parsed = backendConfigSchema.parse({
        connectionKinds: { azure: { entraApp: { clientId: "app", certificate: "PEM TEXT" } } },
      });
      expect(parsed.connectionKinds?.azure?.entraApp?.certificate).toEqual({ plainText: true });
      expect(JSON.stringify(parsed)).not.toContain("PEM TEXT");
    });

    it.each([
      [
        "at the top of the section",
        { storedKeys: "allowed", storedKey: "refused" },
        ["connectionKinds"],
      ],
      ["in aws", { aws: { ...SECTION.aws, externalId: "x" } }, ["connectionKinds", "aws"]],
      ["in azure", { azure: { entraApp: ENTRA_APP, tenant: "t" } }, ["connectionKinds", "azure"]],
      [
        "in entraApp",
        { azure: { entraApp: { ...ENTRA_APP, tenantId: "t" } } },
        ["connectionKinds", "azure", "entraApp"],
      ],
    ])("refuses an unknown key %s", (_where, section, path) => {
      const issue = issueAt(issuesOf({ connectionKinds: section }), path);
      expect(issue?.code).toBe("unrecognized_keys");
    });

    it("refuses a Stored_Keys_Setting other than allowed or refused", () => {
      const issue = issueAt(issuesOf({ connectionKinds: { storedKeys: "never" } }), [
        "connectionKinds",
        "storedKeys",
      ]);
      expect(issue?.message).toBe("connectionKinds.storedKeys must be one of allowed, refused");
    });

    it.each([
      ["neither credential", { clientId: "app" }],
      [
        "both credentials",
        {
          ...ENTRA_APP,
          certificate: { secretRef: { env: "RACKWALK_ENTRA_CERT_PEM" } },
        },
      ],
    ])("refuses a Rackwalk_Entra_App with %s", (_case, entraApp) => {
      const issues = issuesOf({ connectionKinds: { azure: { entraApp } } });
      expect(issues.map((issue) => issue.message)).toContain(
        "connectionKinds.azure.entraApp needs exactly one of certificate and clientSecret",
      );
    });

    it("refuses an aws subsection that misses a setting", () => {
      const issue = issueAt(
        issuesOf({ connectionKinds: { aws: { rackwalkRoleArn: SECTION.aws.rackwalkRoleArn } } }),
        ["connectionKinds", "aws", "readerTemplateUrl"],
      );
      expect(issue?.message).toBe(
        "connectionKinds.aws.readerTemplateUrl must be a non-empty string",
      );
    });
  });

  describe("adminConnectionRequestSchema", () => {
    it.each([
      {
        adapterType: "aws",
        name: "AWS",
        credentials: { roleArn: "arn:aws:iam::123456789012:role/r" },
      },
      { adapterType: "azure", name: "Azure" },
      { adapterType: "simulated", name: "Sim" },
    ])("parses a request without connectionKind to the same value as before (%o)", (request) => {
      const parsed = adminConnectionRequestSchema.parse(request);
      expect(parsed).toEqual(request);
      expect("connectionKind" in parsed).toBe(false);
      expect("draftId" in parsed).toBe(false);
    });

    it("accepts an AWS Quick_Connect request with the draft and the roleName", () => {
      const request = {
        adapterType: "aws",
        connectionKind: "quick-connect",
        draftId: "draft-1",
        name: "AWS",
        cloudSignIn: {
          options: {
            region: "eu-west-1",
            issuerUrl: "https://example.awsapps.com/start",
            accountId: "123456789012",
            roleName: "ReadOnly",
          },
        },
      };
      expect(adminConnectionRequestSchema.parse(request)).toEqual(request);
    });

    it("accepts an Azure Always_On request with the subscriptionId option", () => {
      const request = {
        adapterType: "azure",
        connectionKind: "always-on",
        name: "Azure",
        credentials: { tenantId: "tenant", subscriptionId: "subscription" },
        cloudSignIn: { options: { tenantId: "tenant", subscriptionId: "subscription" } },
      };
      expect(adminConnectionRequestSchema.parse(request)).toEqual(request);
    });

    it("refuses an unknown Connection_Kind, a blank draftId, and a Connection_Kind on simulated", () => {
      const unknownKind = adminConnectionRequestSchema.safeParse({
        adapterType: "aws",
        connectionKind: "keyless",
      });
      expect(unknownKind.error?.issues[0]?.message).toBe(
        "connectionKind must be one of quick-connect, always-on, stored-key",
      );
      const blankDraft = adminConnectionRequestSchema.safeParse({
        adapterType: "azure",
        draftId: "  ",
      });
      expect(blankDraft.error?.issues[0]?.message).toBe(
        "A ConnectionDraft identifier must be a non-empty string",
      );
      const simulated = adminConnectionRequestSchema.safeParse({
        adapterType: "simulated",
        connectionKind: "stored-key",
      });
      expect(simulated.error?.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(
        true,
      );
    });
  });
});
