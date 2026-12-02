// fast-check arbitraries for the Simulated_Adapter settings (tasks.md, task 10.5; design.md,
// "Simulated_Adapter", design choice 15, and Testing Strategy; Req 1.5, 1.6, 1.12, 1.14, 1.26).
//
// `arbSimSettings` gives `SimSettingsCase` values for the Simulated_Adapter properties (Properties 1
// to 5, tasks 10.6 to 10.10). Each case holds:
// - `connectionConfig`, one simulated Cloud_Connection of the Backend_Configuration in the file's
//   units (seconds, per minute), which `cloudConnectionConfigSchema` accepts and parses to an equal
//   value, with its Simulated_Adapter settings in `simulatedConfig`;
// - `settings`, the loaded `SimSettings` in milliseconds, as `simSettingsOf` converts them;
// - `seed`, the seed of the generation: the configured seed, or, where the settings configure none,
//   the seed that the Inventory_Service chooses when it loads the Cloud_Connection (Req 1.6);
// - `capabilityRemovals`, the Capability_Set items that the Backend_Configuration removes (Req 1.12);
// - `loadedAt` and `requests`, the time the Inventory_Service loads the Cloud_Connection and a
//   sequence of requests to the Simulated_Adapter with their request times, from which the event
//   schedule decides migrations, faults, recoveries, and the answer to each request (Req 1.6).
//
// The settings follow the glossary ranges (`CORE_SETTING_RANGES`): Migration_Rate and Fault_Rate
// from 0 to 1,000 per minute, Fault_Duration from 1 to 86,400 seconds, Read_Failure_Percentage from
// 0 to 100, Rate_Limit_Rate from 0 to 60 per minute, and the Authentication_Failure_Period with a
// start from 0 to 86,400 seconds and a length from 1 to 86,400 seconds. Each of them is absent at
// times, because the requirements apply them only where they are configured, and takes each end of
// its range at times; rates and percentages are also fractional. The Operation-related settings
// (administration design choice 19) follow the same pattern: the Operation_Delay from 0 to 600
// seconds, the Operation_Failure_Percentage from 0 to 100, and the Identity_Provider groups
// permitted to run Operations as a list of group names, each absent at times. The Simulated_Adapter
// reads none of them. `arbOperationSettingOutOfRange` gives Simulated_Adapter settings with one of
// the two ranged Operation settings outside its range, for the range-check tests (Req 1.12).
//
// Bounds chosen so that a property over generated worlds stays fast (`DEFAULT_SIM_SETTINGS_SIZE`):
// - at most 3 Regions, 3 Availability_Zones per Region, 4 Hosts and 8 VMs per Availability_Zone, so
//   a world holds at most 36 Hosts and 72 VMs; every count includes 0 (design choice 15);
// - each count of an enabled Extension's simulation definition from its declared minimum to its
//   declared maximum or 20, whichever is lower, and absent at times so that the declared default
//   applies (Req 1.26). For the fixture Extension, `portsPerHost`, `portsPerAppliance`,
//   `interfacesPerVm`, and the dependency counts reach their declared maximum; the per-Region counts
//   stop at 20;
// - at most 8 requests, at most 2 minutes apart, all within 20 minutes of the load time;
// - the rates, the Fault_Duration, and the Authentication_Failure_Period mostly small (up to 60 per
//   minute, 300 seconds, and 600 seconds), so that faults recover and requests fall inside the
//   Authentication_Failure_Period within the request times, with the full range and its ends at
//   times. A case with a rate of 1,000 per minute over 20 minutes gives up to 20,000 events.
//
// Requests at the edges of the Authentication_Failure_Period (one millisecond before its start, at
// its start, at its last millisecond, and at its end) are added at times where they lie within the
// request horizon. Two requests may share a request time, and a request may come at the load time.
//
// The Capability_Set removals are drawn from Change_Events, the features of the registry's enabled
// Extensions, the Host feature `hosts` among them, and features that no enabled Extension declares,
// whose removal changes nothing. The settings configure simulation counts only for the enabled
// Extensions of the registry. `excludedResourceTypes` is always empty, so every generated
// fallback-kind resource is reported.
import {
  ACTIVITY_INTERVAL_RANGES,
  CHANGE_EVENTS_FEATURE,
  type CloudConnectionConfig,
  COMPUTE_FEATURE_IDS,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type FeatureId,
  type SettingRange,
  SIMULATION_SEED_RANGE,
  type SimSettings,
  type SimulatedSettingsConfig,
} from "@rackwalk/contract";
import fc from "fast-check";
import { simSettingsOf } from "../../../src/config/validate-config.js";
import type { ExtensionRegistry } from "../../../src/extensions/registry.js";
import { FIXTURE_FEATURES } from "../fixture-extension.js";
import { COMPUTE_REGISTRY, EMPTY_REGISTRY, FIXTURE_REGISTRY } from "./inventory.js";

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** A simulated Cloud_Connection of the Backend_Configuration, as the schema gives it. */
export type SimulatedConnectionConfig = Extract<
  CloudConnectionConfig,
  { adapterType: "simulated" }
>;

/** The requests that the Simulated_Adapter answers, by the `CloudAdapter` method that makes them. */
export const SIM_REQUEST_KINDS = ["authenticate", "retrieveInventory", "readOne"] as const;

export type SimRequestKind = (typeof SIM_REQUEST_KINDS)[number];

/**
 * One request to the Simulated_Adapter at its request time, in epoch milliseconds. `readOne`
 * carries `target`, a number that the test maps to one item of the world, such as by taking it
 * modulo the number of items.
 */
export type SimRequest =
  | { readonly kind: "authenticate"; readonly at: number }
  | { readonly kind: "retrieveInventory"; readonly at: number }
  | { readonly kind: "readOne"; readonly at: number; readonly target: number };

/** One generated case of Simulated_Adapter settings. */
export interface SimSettingsCase {
  /** The enabled Extensions, whose simulation definitions the generation uses. */
  readonly registry: ExtensionRegistry;
  /** The Cloud_Connection as the Backend_Configuration gives it; the schema accepts it unchanged. */
  readonly connectionConfig: SimulatedConnectionConfig;
  /** `connectionConfig.simulated`: the Simulated_Adapter settings in seconds and per minute. */
  readonly simulatedConfig: SimulatedSettingsConfig;
  /** The loaded settings in milliseconds (`simSettingsOf(simulatedConfig)`). */
  readonly settings: SimSettings;
  /** The configured seed, else the seed chosen when the Cloud_Connection is loaded. */
  readonly seed: number;
  /** `connectionConfig.capabilityRemovals`. */
  readonly capabilityRemovals: readonly FeatureId[];
  /** Epoch milliseconds at which the Inventory_Service loads the Cloud_Connection. */
  readonly loadedAt: number;
  /** The requests in order of request time, each at or after `loadedAt`; may be empty. */
  readonly requests: readonly SimRequest[];
}

/** The bounds of the generated cases. */
export interface SimSettingsSize {
  readonly maxRegions: number;
  readonly maxZonesPerRegion: number;
  readonly maxHostsPerZone: number;
  readonly maxVmsPerZone: number;
  /** The highest configured count of a simulation definition, below its declared maximum. */
  readonly maxExtensionCount: number;
  readonly maxRequests: number;
  /** The longest time between two requests, in milliseconds. */
  readonly maxRequestGapMs: number;
  /** The latest request time after `loadedAt`, in milliseconds. */
  readonly maxHorizonMs: number;
}

export const DEFAULT_SIM_SETTINGS_SIZE: SimSettingsSize = {
  maxRegions: 3,
  maxZonesPerRegion: 3,
  maxHostsPerZone: 4,
  maxVmsPerZone: 8,
  maxExtensionCount: 20,
  maxRequests: 8,
  maxRequestGapMs: 120_000,
  maxHorizonMs: 1_200_000,
};

export interface SimSettingsOptions {
  /** The enabled Extensions, or an arbitrary of them; `FIXTURE_REGISTRY` by default. */
  readonly registry?: ExtensionRegistry | fc.Arbitrary<ExtensionRegistry>;
  readonly size?: Partial<SimSettingsSize>;
}

// ---------------------------------------------------------------------------------------------
// Ranges and conversion
// ---------------------------------------------------------------------------------------------

/** The value of each setting below which most generated values lie. */
const TYPICAL_MAX = {
  ratePerMinute: 60,
  faultDurationSeconds: 300,
  periodSeconds: 600,
} as const;

/** A feature that no Extension declares, whose removal changes nothing. */
const UNDECLARED_FEATURE = "feature-of-no-extension" as FeatureId;

/** The earliest and latest load times, so request times are realistic epoch milliseconds. */
const LOAD_TIME_RANGE = {
  min: new Date(Date.UTC(2020, 0, 1)),
  max: new Date(Date.UTC(2035, 0, 1)),
};

/**
 * The loaded Simulated_Adapter settings of a configuration: the same values, with the durations
 * converted from seconds to milliseconds. This is the ConfigLoader's own conversion
 * (`src/config/validate-config.ts`, task 13.1), re-exported so the cases load as the backend does.
 */
export { simSettingsOf };

/**
 * The Authentication_Failure_Period of the settings as milliseconds after the load time: from
 * `start` up to, not including, `end`. Undefined where none is configured.
 */
export function authenticationFailureWindow(
  settings: SimSettings,
): { readonly start: number; readonly end: number } | undefined {
  const period = settings.authenticationFailurePeriod;
  return period === undefined
    ? undefined
    : { start: period.start, end: period.start + period.length };
}

// ---------------------------------------------------------------------------------------------
// Value arbitraries
// ---------------------------------------------------------------------------------------------

function sizeOf(size: Partial<SimSettingsSize> | undefined): SimSettingsSize {
  return { ...DEFAULT_SIM_SETTINGS_SIZE, ...size };
}

/** `-0` as `0`, so that equality checks and JSON agree. */
function withoutNegativeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * A value of a setting in its range: either end at times, mostly a value up to `typicalMax`, at
 * times any value of the range, and fractional values where the range allows them.
 */
function arbSetting(range: SettingRange, typicalMax: number): fc.Arbitrary<number> {
  const typical = Math.max(range.min, Math.min(range.max, typicalMax));
  const arbitraries: fc.WeightedArbitrary<number>[] = [
    { arbitrary: fc.constantFrom(range.min, range.max), weight: 1 },
    { arbitrary: fc.integer({ min: range.min, max: typical }), weight: 4 },
    { arbitrary: fc.integer({ min: range.min, max: range.max }), weight: 1 },
  ];
  if (!range.whole) {
    arbitraries.push({
      arbitrary: fc.double({ min: range.min, max: typical, noNaN: true }).map(withoutNegativeZero),
      weight: 2,
    });
  }
  return fc.oneof(...arbitraries);
}

/** A whole number from `min` to `max`: either end at times, mostly near `min`. */
function arbCount(min: number, max: number): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.constantFrom(min, max), weight: 1 },
    { arbitrary: fc.integer({ min, max: Math.min(max, min + 3) }), weight: 3 },
    { arbitrary: fc.integer({ min, max }), weight: 1 },
  );
}

/**
 * A seed in `SIMULATION_SEED_RANGE`, the unsigned 32-bit integers, with both ends at times.
 * `fc.integer` stops at 2^31 - 1, so the seed is built from two 16-bit halves.
 */
export const arbSeed: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.constantFrom(SIMULATION_SEED_RANGE.min, SIMULATION_SEED_RANGE.max), weight: 1 },
  {
    arbitrary: fc
      .tuple(fc.integer({ min: 0, max: 0xffff }), fc.integer({ min: 0, max: 0xffff }))
      .map(([high, low]) => high * 0x1_0000 + low),
    weight: 4,
  },
);

/**
 * The Identity_Provider groups permitted to run Operations (administration design choice 19): an
 * empty list at times, else a few distinct non-empty group names.
 */
const arbGroupNames: fc.Arbitrary<string[]> = fc.uniqueArray(
  fc.constantFrom("rackwalk-operators", "ops", "sre", "Domain Admins", "team/α", "a"),
  { maxLength: 4 },
);

/** The value, or undefined for a setting that is not configured, one time in three. */
function optional<T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> {
  return fc.option(arbitrary, { nil: undefined, freq: 3 });
}

/**
 * The configured simulation counts of the registry's enabled Extensions, by Extension name and count
 * name: each count from its declared minimum to the lower of its declared maximum and
 * `maxExtensionCount`, or left out so that its declared default applies.
 */
function arbExtensionCounts(
  registry: ExtensionRegistry,
  size: SimSettingsSize,
): fc.Arbitrary<Record<string, Record<string, number>>> {
  const perExtension = registry.declarations.flatMap(({ name, declaration }) => {
    const counts = declaration.simulation?.counts ?? [];
    if (counts.length === 0) {
      return [];
    }
    const arbitraries = counts.map((count) =>
      optional(
        arbCount(count.min, Math.max(count.min, Math.min(count.max, size.maxExtensionCount))),
      ).map((value): [string, number | undefined] => [count.name, value]),
    );
    return [
      fc
        .tuple(...arbitraries)
        .map((entries): [string, Record<string, number>] => [
          name,
          Object.fromEntries(
            entries.filter((entry): entry is [string, number] => entry[1] !== undefined),
          ),
        ]),
    ];
  });
  return fc
    .tuple(...perExtension)
    .map((entries) =>
      Object.fromEntries(entries.filter(([, counts]) => Object.keys(counts).length > 0)),
    );
}

/** The Capability_Set items that may be removed: those of the registry and some undeclared ones. */
export function removalCandidates(registry: ExtensionRegistry): FeatureId[] {
  const declared = registry.features.map(({ id }) => id);
  const undeclared = [
    ...COMPUTE_FEATURE_IDS,
    ...Object.values(FIXTURE_FEATURES),
    UNDECLARED_FEATURE,
  ].filter((id) => !declared.includes(id));
  return [CHANGE_EVENTS_FEATURE, ...declared, ...undeclared];
}

/** No removal half the time, else a set of the candidates. */
function arbCapabilityRemovals(registry: ExtensionRegistry): fc.Arbitrary<FeatureId[]> {
  return fc.oneof(
    { arbitrary: fc.constant(null).map((): FeatureId[] => []), weight: 1 },
    { arbitrary: fc.subarray(removalCandidates(registry), { minLength: 1 }), weight: 1 },
  );
}

/** The Simulated_Adapter settings of a configuration in the file's units, as the schema outputs them. */
function arbSimulatedConfig(
  registry: ExtensionRegistry,
  size: SimSettingsSize,
): fc.Arbitrary<SimulatedSettingsConfig> {
  const R = CORE_SETTING_RANGES;
  const rate = (range: SettingRange) => optional(arbSetting(range, TYPICAL_MAX.ratePerMinute));
  return fc
    .record({
      seed: optional(arbSeed),
      hideHosts: fc.boolean(),
      regionCount: arbCount(0, size.maxRegions),
      availabilityZonesPerRegion: arbCount(0, size.maxZonesPerRegion),
      hostsPerAvailabilityZone: arbCount(0, size.maxHostsPerZone),
      vmsPerAvailabilityZone: arbCount(0, size.maxVmsPerZone),
      migrationRate: rate(R.migrationRate),
      faultRate: rate(R.faultRate),
      faultDurationSeconds: optional(arbSetting(R.faultDuration, TYPICAL_MAX.faultDurationSeconds)),
      readFailurePercentage: optional(
        arbSetting(R.readFailurePercentage, R.readFailurePercentage.max),
      ),
      rateLimitRate: optional(arbSetting(R.rateLimitRate, R.rateLimitRate.max)),
      operationDelaySeconds: optional(arbSetting(R.operationDelay, R.operationDelay.max)),
      operationFailurePercentage: optional(
        arbSetting(R.operationFailurePercentage, R.operationFailurePercentage.max),
      ),
      operationPermittedGroups: optional(arbGroupNames),
      authenticationFailurePeriod: optional(
        fc.record({
          startSeconds: arbSetting(R.authenticationFailurePeriodStart, TYPICAL_MAX.periodSeconds),
          lengthSeconds: arbSetting(R.authenticationFailurePeriodLength, TYPICAL_MAX.periodSeconds),
        }),
      ),
      extensionCounts: arbExtensionCounts(registry, size),
    })
    .map((drawn) => {
      // Leave each setting that is not configured out, as a file that does not set it.
      const config: SimulatedSettingsConfig = {
        hideHosts: drawn.hideHosts,
        regionCount: drawn.regionCount,
        availabilityZonesPerRegion: drawn.availabilityZonesPerRegion,
        hostsPerAvailabilityZone: drawn.hostsPerAvailabilityZone,
        vmsPerAvailabilityZone: drawn.vmsPerAvailabilityZone,
        extensionCounts: drawn.extensionCounts,
        // The default, as a file that does not set it (hall-polish Req 26.1).
        activityIntervalSeconds: ACTIVITY_INTERVAL_RANGES.simulated.default,
      };
      for (const key of [
        "seed",
        "migrationRate",
        "faultRate",
        "faultDurationSeconds",
        "readFailurePercentage",
        "rateLimitRate",
        "operationDelaySeconds",
        "operationFailurePercentage",
      ] as const) {
        const value = drawn[key];
        if (value !== undefined) {
          config[key] = value;
        }
      }
      if (drawn.operationPermittedGroups !== undefined) {
        config.operationPermittedGroups = drawn.operationPermittedGroups;
      }
      if (drawn.authenticationFailurePeriod !== undefined) {
        config.authenticationFailurePeriod = drawn.authenticationFailurePeriod;
      }
      return config;
    });
}

/** The ranged Operation settings by their key under `simulated` (administration Req 1.12). */
export const OPERATION_SETTING_RANGES = [
  ["operationDelaySeconds", CORE_SETTING_RANGES.operationDelay],
  ["operationFailurePercentage", CORE_SETTING_RANGES.operationFailurePercentage],
] as const satisfies readonly (readonly [keyof SimulatedSettingsConfig, SettingRange])[];

/** One ranged Operation setting set outside its range in otherwise valid settings. */
export interface OperationSettingOutOfRange {
  readonly key: (typeof OPERATION_SETTING_RANGES)[number][0];
  readonly range: SettingRange;
  /** The Simulated_Adapter settings in the file's units, with `key` set to the value outside. */
  readonly simulated: Record<string, unknown>;
}

/**
 * Valid Simulated_Adapter settings in which one of the Operation_Delay and the
 * Operation_Failure_Percentage lies outside its range: below the minimum, above the maximum, or,
 * for the whole-second Operation_Delay, fractional within the range.
 */
export function arbOperationSettingOutOfRange(
  options: SimSettingsOptions = {},
): fc.Arbitrary<OperationSettingOutOfRange> {
  const size = sizeOf(options.size);
  return fc
    .record({
      base: arbSimulatedConfig(COMPUTE_REGISTRY, size),
      target: fc.constantFrom(...OPERATION_SETTING_RANGES),
      delta: fc.oneof(fc.constant(1e-6), fc.double({ min: 1e-6, max: 1e6, noNaN: true })),
      side: fc.constantFrom("below", "above", "fractional"),
    })
    .map(({ base, target: [key, range], delta, side }) => {
      let value: number;
      if (side === "fractional" && range.whole) {
        value = range.min + 0.5;
      } else if (side === "below") {
        value = range.min - delta;
      } else {
        value = range.max + delta;
      }
      return { key, range, simulated: { ...base, [key]: value } };
    });
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

const arbRequestKind = fc.constantFrom(...SIM_REQUEST_KINDS);

function request(kind: SimRequestKind, at: number, target: number): SimRequest {
  return kind === "readOne" ? { kind, at, target } : { kind, at };
}

/**
 * The time after the load time of a request: sometimes the same time as the request before, mostly
 * within `maxRequestGapMs` of it.
 */
function arbGap(size: SimSettingsSize): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.constant(0), weight: 1 },
    { arbitrary: fc.integer({ min: 1, max: 1_000 }), weight: 2 },
    { arbitrary: fc.integer({ min: 1, max: size.maxRequestGapMs }), weight: 3 },
  );
}

/**
 * The requests after `loadedAt`, in order of request time, with requests at the edges of the
 * Authentication_Failure_Period at times.
 */
function arbRequests(
  settings: SimSettings,
  loadedAt: number,
  size: SimSettingsSize,
): fc.Arbitrary<SimRequest[]> {
  const window = authenticationFailureWindow(settings);
  const edges =
    window === undefined
      ? []
      : [window.start - 1, window.start, window.end - 1, window.end].filter(
          (offset) => offset >= 0 && offset <= size.maxHorizonMs,
        );
  const arbEntry = fc.tuple(arbRequestKind, fc.nat());
  return fc
    .record({
      // The first gap counts from the load time, so a request may come at the load time.
      spaced: fc.array(fc.tuple(arbGap(size), arbEntry), { maxLength: size.maxRequests }),
      atEdges: fc
        .subarray(edges)
        .chain((offsets) =>
          fc.tuple(...offsets.map((offset) => arbEntry.map((entry) => [offset, entry] as const))),
        ),
    })
    .map(({ spaced, atEdges }) => {
      const timed: { offset: number; kind: SimRequestKind; target: number }[] = [];
      let offset = 0;
      for (const [gap, [kind, target]] of spaced) {
        offset = Math.min(size.maxHorizonMs, offset + gap);
        timed.push({ offset, kind, target });
      }
      for (const [edge, [kind, target]] of atEdges) {
        timed.push({ offset: edge, kind, target });
      }
      // A stable sort keeps the drawn order of requests at one time.
      timed.sort((a, b) => a.offset - b.offset);
      return timed.map(({ offset: at, kind, target }) => request(kind, loadedAt + at, target));
    });
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/**
 * The registries of the Simulated_Adapter properties: the Compute_Extension with the fixture
 * Extension (most often), the Compute_Extension alone, and no Extension, as with the
 * Compute_Extension disabled (Req 9.34).
 */
export const arbSimRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: fc.constant(COMPUTE_REGISTRY), weight: 1 },
  { arbitrary: fc.constant(EMPTY_REGISTRY), weight: 1 },
);

function casesFor(
  registry: ExtensionRegistry,
  size: SimSettingsSize,
): fc.Arbitrary<SimSettingsCase> {
  return fc
    .record({
      simulated: arbSimulatedConfig(registry, size),
      chosenSeed: arbSeed,
      capabilityRemovals: arbCapabilityRemovals(registry),
      index: fc.integer({ min: 1, max: 999 }),
      loadedAt: fc.date({ ...LOAD_TIME_RANGE, noInvalidDate: true }).map((date) => date.getTime()),
    })
    .chain(({ simulated, chosenSeed, capabilityRemovals, index, loadedAt }) => {
      const settings = simSettingsOf(simulated);
      const connectionConfig: SimulatedConnectionConfig = {
        id: `sim-${index}` as ConnectionId,
        name: `Simulated ${index}`,
        adapterType: "simulated",
        credentials: {},
        capabilityRemovals,
        excludedResourceTypes: [],
        simulated,
      };
      return arbRequests(settings, loadedAt, size).map(
        (requests): SimSettingsCase => ({
          registry,
          connectionConfig,
          simulatedConfig: simulated,
          settings,
          seed: simulated.seed ?? chosenSeed,
          capabilityRemovals,
          loadedAt,
          requests,
        }),
      );
    });
}

/**
 * Simulated_Adapter settings within the glossary ranges with a seed, Capability_Set removals, and a
 * request sequence, for the registry of `options` (`FIXTURE_REGISTRY` by default). Pass
 * `registry: arbSimRegistry` for cases with the Compute_Extension alone and with no Extension too.
 */
export function arbSimSettings(options: SimSettingsOptions = {}): fc.Arbitrary<SimSettingsCase> {
  const size = sizeOf(options.size);
  const registry = options.registry ?? FIXTURE_REGISTRY;
  return registry instanceof fc.Arbitrary
    ? registry.chain((drawn) => casesFor(drawn, size))
    : casesFor(registry, size);
}
