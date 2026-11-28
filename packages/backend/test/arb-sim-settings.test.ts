// Sanity checks of the Simulated_Adapter settings arbitraries (task 10.5). They check that every
// generated case is a Backend_Configuration value that the contract schema and the
// Extension_Registry accept, that the loaded settings and the requests match the configuration, and
// that the edge cases occur: counts of 0, hide-Hosts on and off, Capability_Set removals, both ends
// of each range, settings left out, and requests at the edges of the Authentication_Failure_Period.
// Properties 1 to 5 (tasks 10.6 to 10.10) are not here.
import {
  backendConfigSchema,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_FEATURES,
  CORE_SETTING_RANGES,
  cloudConnectionConfigSchema,
  SIMULATION_SEED_RANGE,
  type SimulatedSettingsConfig,
  settingRangeMessage,
  simulatedSettingsConfigSchema,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { COMPUTE_REGISTRY, EMPTY_REGISTRY, FIXTURE_REGISTRY } from "./support/arb/inventory.js";
import {
  arbOperationSettingOutOfRange,
  arbSimRegistry,
  arbSimSettings,
  authenticationFailureWindow,
  DEFAULT_SIM_SETTINGS_SIZE,
  removalCandidates,
  type SimSettingsCase,
} from "./support/arb/sim-settings.js";
import {
  FIXTURE_COUNT_RANGES,
  FIXTURE_EXTENSION_NAME,
  fixtureExtension,
} from "./support/fixture-extension.js";

/** Fixed seeds, so that the checks of what occurs across samples do not depend on the run. */
const fixtureCases = fc.sample(arbSimSettings(), { numRuns: 500, seed: 10_501 });
const mixedCases = fc.sample(arbSimSettings({ registry: arbSimRegistry }), {
  numRuns: 300,
  seed: 10_502,
});
const allCases = [...fixtureCases, ...mixedCases];

const SIZE = DEFAULT_SIM_SETTINGS_SIZE;
const R = CORE_SETTING_RANGES;

type RangedSetting =
  | "migrationRate"
  | "faultRate"
  | "faultDurationSeconds"
  | "readFailurePercentage"
  | "rateLimitRate"
  | "operationDelaySeconds"
  | "operationFailurePercentage";

const RANGED_SETTINGS: readonly [RangedSetting, { min: number; max: number }][] = [
  ["migrationRate", R.migrationRate],
  ["faultRate", R.faultRate],
  ["faultDurationSeconds", R.faultDuration],
  ["readFailurePercentage", R.readFailurePercentage],
  ["rateLimitRate", R.rateLimitRate],
  ["operationDelaySeconds", R.operationDelay],
  ["operationFailurePercentage", R.operationFailurePercentage],
];

const COUNTS = [
  ["regionCount", SIZE.maxRegions],
  ["availabilityZonesPerRegion", SIZE.maxZonesPerRegion],
  ["hostsPerAvailabilityZone", SIZE.maxHostsPerZone],
  ["vmsPerAvailabilityZone", SIZE.maxVmsPerZone],
] as const satisfies readonly [keyof SimulatedSettingsConfig, number][];

function configs(cases: readonly SimSettingsCase[]): SimulatedSettingsConfig[] {
  return cases.map(({ simulatedConfig }) => simulatedConfig);
}

describe("arbSimSettings", () => {
  it("gives Cloud_Connections that the contract schema accepts unchanged", () => {
    for (const c of allCases) {
      expect(c.connectionConfig.simulated).toBe(c.simulatedConfig);
      expect(c.connectionConfig.capabilityRemovals).toBe(c.capabilityRemovals);
      expect(cloudConnectionConfigSchema.parse(c.connectionConfig)).toEqual(c.connectionConfig);
      expect(simulatedSettingsConfigSchema.parse(c.simulatedConfig)).toEqual(c.simulatedConfig);
      const parsed = backendConfigSchema.safeParse({
        extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
        cloudConnections: [c.connectionConfig],
      });
      expect(parsed.success).toBe(true);
    }
  });

  it("configures simulation counts that the Extension_Registry accepts, for enabled Extensions only", () => {
    for (const c of fixtureCases) {
      const result = buildExtensionRegistry(
        {
          extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
          cloudConnections: [c.connectionConfig],
        },
        [computeExtension, fixtureExtension],
      );
      expect(result.ok).toBe(true);
    }
    for (const c of mixedCases) {
      const enabled = c.registry.declarations.map(({ name }) => name);
      for (const name of Object.keys(c.simulatedConfig.extensionCounts)) {
        expect(enabled).toContain(name);
      }
    }
  });

  it("loads the settings in milliseconds and uses the configured seed where there is one", () => {
    for (const c of allCases) {
      const config = c.simulatedConfig;
      const { settings } = c;
      expect(settings.regionCount).toBe(config.regionCount);
      expect(settings.availabilityZonesPerRegion).toBe(config.availabilityZonesPerRegion);
      expect(settings.hostsPerAvailabilityZone).toBe(config.hostsPerAvailabilityZone);
      expect(settings.vmsPerAvailabilityZone).toBe(config.vmsPerAvailabilityZone);
      expect(settings.hideHosts).toBe(config.hideHosts);
      expect(settings.extensionCounts).toEqual(config.extensionCounts);
      expect(settings.seed).toBe(config.seed);
      expect(settings.migrationRate).toBe(config.migrationRate);
      expect(settings.faultRate).toBe(config.faultRate);
      expect(settings.readFailurePercentage).toBe(config.readFailurePercentage);
      expect(settings.rateLimitRate).toBe(config.rateLimitRate);
      expect(settings.faultDuration).toBe(
        config.faultDurationSeconds === undefined ? undefined : config.faultDurationSeconds * 1_000,
      );
      expect(settings.operationDelay).toBe(
        config.operationDelaySeconds === undefined
          ? undefined
          : config.operationDelaySeconds * 1_000,
      );
      expect(settings.operationFailurePercentage).toBe(config.operationFailurePercentage);
      expect(settings.operationPermittedGroups).toEqual(config.operationPermittedGroups);
      const period = config.authenticationFailurePeriod;
      expect(settings.authenticationFailurePeriod).toEqual(
        period === undefined
          ? undefined
          : { start: period.startSeconds * 1_000, length: period.lengthSeconds * 1_000 },
      );
      // A setting that is not configured is absent, not undefined (exactOptionalPropertyTypes).
      for (const value of Object.values(settings)) {
        expect(value).not.toBeUndefined();
      }
      expect(Number.isInteger(c.seed)).toBe(true);
      expect(c.seed).toBeGreaterThanOrEqual(SIMULATION_SEED_RANGE.min);
      expect(c.seed).toBeLessThanOrEqual(SIMULATION_SEED_RANGE.max);
      if (config.seed !== undefined) {
        expect(c.seed).toBe(config.seed);
      }
    }
  });

  it("keeps the counts within the documented bounds", () => {
    for (const config of configs(allCases)) {
      for (const [name, max] of COUNTS) {
        expect(config[name]).toBeGreaterThanOrEqual(0);
        expect(config[name]).toBeLessThanOrEqual(max);
      }
      for (const [name, value] of Object.entries(
        config.extensionCounts[FIXTURE_EXTENSION_NAME] ?? {},
      )) {
        const range = FIXTURE_COUNT_RANGES[name as keyof typeof FIXTURE_COUNT_RANGES];
        expect(value).toBeGreaterThanOrEqual(range.min);
        expect(value).toBeLessThanOrEqual(Math.min(range.max, SIZE.maxExtensionCount));
      }
    }
  });

  it("orders the requests by request time within the horizon after the load time", () => {
    for (const c of allCases) {
      expect(Number.isInteger(c.loadedAt)).toBe(true);
      let previous = c.loadedAt;
      for (const request of c.requests) {
        expect(Number.isInteger(request.at)).toBe(true);
        expect(request.at).toBeGreaterThanOrEqual(previous);
        expect(request.at - c.loadedAt).toBeLessThanOrEqual(SIZE.maxHorizonMs);
        expect("target" in request).toBe(request.kind === "readOne");
        previous = request.at;
      }
    }
  });

  it("draws removals from Change_Events, the registry's features, and undeclared features", () => {
    for (const c of allCases) {
      const candidates = removalCandidates(c.registry);
      for (const removal of c.capabilityRemovals) {
        expect(candidates).toContain(removal);
      }
      expect(new Set(c.capabilityRemovals).size).toBe(c.capabilityRemovals.length);
    }
  });
});

describe("arbSimSettings edge cases", () => {
  it("gives counts of 0 and the largest counts", () => {
    const all = configs(allCases);
    for (const [name, max] of COUNTS) {
      expect(all.some((config) => config[name] === 0)).toBe(true);
      expect(all.some((config) => config[name] === max)).toBe(true);
    }
    // Availability_Zones with VMs and no Hosts, and with Hosts and no VMs (design choice 15).
    const populated = all.filter((c) => c.regionCount > 0 && c.availabilityZonesPerRegion > 0);
    expect(
      populated.some((c) => c.hostsPerAvailabilityZone === 0 && c.vmsPerAvailabilityZone > 0),
    ).toBe(true);
    expect(
      populated.some((c) => c.hostsPerAvailabilityZone > 0 && c.vmsPerAvailabilityZone === 0),
    ).toBe(true);
    // Availability_Zones with two Hosts or more, where migrations can happen (Req 1.7).
    expect(
      populated.some((c) => c.hostsPerAvailabilityZone >= 2 && c.vmsPerAvailabilityZone > 0),
    ).toBe(true);
  });

  it("gives hide-Hosts on and off, and on with Hosts configured", () => {
    const all = configs(allCases);
    expect(all.some(({ hideHosts }) => !hideHosts)).toBe(true);
    expect(
      all.some(
        (c) =>
          c.hideHosts &&
          c.regionCount > 0 &&
          c.availabilityZonesPerRegion > 0 &&
          c.hostsPerAvailabilityZone > 0,
      ),
    ).toBe(true);
  });

  it("gives configured seeds, seeds chosen at load, and both ends of the seed range", () => {
    expect(allCases.some((c) => c.simulatedConfig.seed === undefined)).toBe(true);
    expect(allCases.some((c) => c.simulatedConfig.seed !== undefined)).toBe(true);
    expect(allCases.some((c) => c.seed === SIMULATION_SEED_RANGE.min)).toBe(true);
    expect(allCases.some((c) => c.seed === SIMULATION_SEED_RANGE.max)).toBe(true);
    expect(allCases.some((c) => c.seed > 0x7fff_ffff && c.seed < SIMULATION_SEED_RANGE.max)).toBe(
      true,
    );
  });

  it("gives each setting absent, at each end of its range, and fractional where allowed", () => {
    const all = configs(allCases);
    for (const [name, range] of RANGED_SETTINGS) {
      expect(all.some((config) => config[name] === undefined)).toBe(true);
      expect(all.some((config) => config[name] === range.min)).toBe(true);
      expect(all.some((config) => config[name] === range.max)).toBe(true);
    }
    for (const name of [
      "migrationRate",
      "faultRate",
      "readFailurePercentage",
      "rateLimitRate",
      "operationFailurePercentage",
    ] as const) {
      expect(all.some((config) => !Number.isInteger(config[name] ?? 0))).toBe(true);
    }
    const groups = all.map(({ operationPermittedGroups }) => operationPermittedGroups);
    expect(groups.some((list) => list === undefined)).toBe(true);
    expect(groups.some((list) => list !== undefined && list.length === 0)).toBe(true);
    expect(groups.some((list) => list !== undefined && list.length > 1)).toBe(true);
    const periods = all.flatMap(({ authenticationFailurePeriod: p }) =>
      p === undefined ? [] : [p],
    );
    expect(periods.length).toBeLessThan(all.length);
    const start = R.authenticationFailurePeriodStart;
    const length = R.authenticationFailurePeriodLength;
    expect(periods.some(({ startSeconds }) => startSeconds === start.min)).toBe(true);
    expect(periods.some(({ startSeconds }) => startSeconds === start.max)).toBe(true);
    expect(periods.some(({ lengthSeconds }) => lengthSeconds === length.min)).toBe(true);
    expect(periods.some(({ lengthSeconds }) => lengthSeconds === length.max)).toBe(true);
  });

  it("gives each fixture count absent, at its minimum, and at its upper bound", () => {
    for (const [name, range] of Object.entries(FIXTURE_COUNT_RANGES)) {
      const values = fixtureCases.map(
        ({ simulatedConfig }) => simulatedConfig.extensionCounts[FIXTURE_EXTENSION_NAME]?.[name],
      );
      expect(values.some((value) => value === undefined)).toBe(true);
      expect(values.some((value) => value === range.min)).toBe(true);
      expect(values.some((value) => value === Math.min(range.max, SIZE.maxExtensionCount))).toBe(
        true,
      );
    }
    // The counts whose declared maximum lies within the bound reach it.
    expect(
      fixtureCases.some(
        ({ simulatedConfig }) =>
          simulatedConfig.extensionCounts[FIXTURE_EXTENSION_NAME]?.interfacesPerVm ===
          FIXTURE_COUNT_RANGES.interfacesPerVm.max,
      ),
    ).toBe(true);
  });

  it("gives no removal, removals of Change_Events and hosts, and removals of undeclared features", () => {
    expect(allCases.some(({ capabilityRemovals }) => capabilityRemovals.length === 0)).toBe(true);
    expect(
      allCases.some(({ capabilityRemovals }) => capabilityRemovals.includes(CHANGE_EVENTS_FEATURE)),
    ).toBe(true);
    expect(
      allCases.some(({ capabilityRemovals }) =>
        capabilityRemovals.includes(COMPUTE_FEATURES.hosts),
      ),
    ).toBe(true);
    expect(
      allCases.some(({ registry, capabilityRemovals }) =>
        capabilityRemovals.some(
          (removal) =>
            !registry.features.some(({ id }) => id === removal) &&
            removal !== CHANGE_EVENTS_FEATURE,
        ),
      ),
    ).toBe(true);
  });

  it("draws each registry of the Simulated_Adapter properties", () => {
    for (const registry of [FIXTURE_REGISTRY, COMPUTE_REGISTRY, EMPTY_REGISTRY]) {
      expect(mixedCases.some((c) => c.registry === registry)).toBe(true);
    }
    expect(
      mixedCases.some(
        (c) =>
          c.registry === COMPUTE_REGISTRY &&
          Object.keys(c.simulatedConfig.extensionCounts).length === 0,
      ),
    ).toBe(true);
  });

  it("gives empty request sequences, shared request times, and requests at the load time", () => {
    expect(allCases.some(({ requests }) => requests.length === 0)).toBe(true);
    expect(allCases.some(({ requests }) => requests.length === SIZE.maxRequests)).toBe(true);
    expect(allCases.some(({ loadedAt, requests }) => requests[0]?.at === loadedAt)).toBe(true);
    expect(
      allCases.some(({ requests }) =>
        requests.some((request, index) => index > 0 && request.at === requests[index - 1]?.at),
      ),
    ).toBe(true);
    for (const kind of ["authenticate", "retrieveInventory", "readOne"] as const) {
      expect(
        allCases.some(({ requests }) => requests.some((request) => request.kind === kind)),
      ).toBe(true);
    }
  });

  it("gives requests inside, before, after, and at the edges of the Authentication_Failure_Period", () => {
    const placed = {
      before: false,
      inside: false,
      after: false,
      atStart: false,
      atLastMs: false,
      atEnd: false,
    };
    for (const c of allCases) {
      const window = authenticationFailureWindow(c.settings);
      if (window === undefined) {
        continue;
      }
      for (const { at } of c.requests) {
        const offset = at - c.loadedAt;
        placed.before ||= offset < window.start;
        placed.inside ||= offset >= window.start && offset < window.end;
        placed.after ||= offset >= window.end;
        placed.atStart ||= offset === window.start;
        placed.atLastMs ||= offset === window.end - 1;
        placed.atEnd ||= offset === window.end;
      }
    }
    expect(placed).toEqual({
      before: true,
      inside: true,
      after: true,
      atStart: true,
      atLastMs: true,
      atEnd: true,
    });
  });
});

describe("arbOperationSettingOutOfRange", () => {
  it("gives settings that the schema rejects with the Operation setting's range message", () => {
    const cases = fc.sample(arbOperationSettingOutOfRange(), { numRuns: 200, seed: 10_503 });
    const keys = new Set<string>();
    for (const { key, range, simulated } of cases) {
      keys.add(key);
      const parsed = simulatedSettingsConfigSchema.safeParse(simulated);
      expect(parsed.success).toBe(false);
      const issues = parsed.error?.issues ?? [];
      expect(issues.map(({ path }) => path.join("."))).toEqual([key]);
      expect(issues[0]?.message).toBe(settingRangeMessage(range));
      // The same settings with the value back inside the range parse.
      expect(
        simulatedSettingsConfigSchema.safeParse({ ...simulated, [key]: range.max }).success,
      ).toBe(true);
    }
    expect(keys).toEqual(new Set(["operationDelaySeconds", "operationFailurePercentage"]));
  });
});
