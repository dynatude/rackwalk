// Property 7 of the administration design: Simulated_Adapter settings are accepted exactly when in
// range (task 10.6). Each run builds the AdministrationService over the real components, with the
// Compute_Extension and the fixture Extension enabled, and sends one create or change request whose
// Simulated_Adapter settings come from `arbSimSettings`, with none, one, or several values set
// outside their ranges: a glossary setting below its minimum, above its maximum, or fractional where
// the range holds whole numbers, or a count of the fixture Extension's simulation definition below
// its declared minimum or above its declared maximum.
import { randomBytes } from "node:crypto";
import {
  CORE_SETTING_RANGES,
  type ConnectionId,
  type SecretReference,
  type SettingRange,
  type SimulatedSettingsConfig,
  settingRangeText,
} from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { arbSimSettings } from "../../test/support/arb/sim-settings.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_COUNT_RANGES,
  FIXTURE_EXTENSION_NAME,
  type FixtureCountName,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { createAuditLog } from "../audit/audit-log.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SearchService } from "../search/search-service.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { RefreshScheduler } from "../sync/scheduler.js";
import { StateSync } from "../sync/state-sync.js";
import { type AdminActor, AdministrationService } from "./administration-service.js";
import { DefinitionStore } from "./definition-store.js";
import { SavedConnectionStore } from "./saved-connection-store.js";
import { SavedSecretResolver } from "./saved-secret-resolver.js";

const CONFIGURED = "configured-lab" as ConnectionId;
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY = randomBytes(32).toString("base64");
const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
};
const BASE_SIMULATED = {
  seed: 7,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 1,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function runCleanups(): void {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
}

/** The AdministrationService over the real components, as `administration-service.test.ts` builds it. */
async function harness() {
  const loaded = validateConfig(
    withAccessAndAudit({
      extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
      cloudConnections: [
        { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: BASE_SIMULATED },
      ],
    }),
    [computeExtension, fixtureExtension],
    { plainHttpForTests: true },
  );
  if (!loaded.ok) throw new Error(startupFaultReport(loaded.faults));
  const config = loaded.config;
  const { runtime, time } = fakeAdapterRuntime(1_000_000);
  const storage = SqliteStorage.open(":memory:");
  cleanups.push(() => storage.close());
  const secrets = new SavedSecretResolver({
    base: new SecretResolver({ env: { RACKWALK_CREDENTIAL_KEY: KEY } }),
    storage,
    credentialKey: KEY_REFERENCE,
  });
  const store = new SavedConnectionStore({ storage, clock: time });
  const definitions = new DefinitionStore({ storage, clock: time });
  const inventory = new InventoryService({ registry: config.registry, runtime, secrets });
  const registration = await inventory.load(config.cloudConnections);
  if (!registration.ok) throw new Error("the configured Cloud_Connection did not load");
  const sync = new StateSync({ clock: time, timers: time, storage, sink: () => {} });
  cleanups.push(() => sync.close());
  const search = new SearchService(config.registry);
  const hallData = new HallDataService({ source: sync, registry: config.registry });
  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: [],
  });
  const output = new MemoryAuditOutput();
  await output.open();
  const audit = createAuditLog({ output, clock: time });
  const settings = {
    registry: config.registry,
    layoutOptions: resolveLayoutOptions({
      registry: config.registry,
      config: config.parsed,
      layoutDefinition: null,
    }),
    layoutDefinitions: [],
    configuredRules: config.parsed.healthRules,
  };
  const service = new AdministrationService({
    registry: config.registry,
    configured: config.cloudConnections,
    store,
    definitions,
    storage,
    inventory,
    sync,
    search,
    scheduler,
    hallData,
    audit,
    secrets,
    credentialKey: KEY_REFERENCE,
    settings,
    refreshInterval: config.refreshInterval,
    runtime,
  });
  return { service, store, storage };
}

// ---------------------------------------------------------------------------------------------
// Out-of-range values
// ---------------------------------------------------------------------------------------------

/** The glossary settings under `simulated`, by their path below it, with their ranges. */
const CORE_TARGETS = [
  [["migrationRate"], CORE_SETTING_RANGES.migrationRate],
  [["faultRate"], CORE_SETTING_RANGES.faultRate],
  [["faultDurationSeconds"], CORE_SETTING_RANGES.faultDuration],
  [["readFailurePercentage"], CORE_SETTING_RANGES.readFailurePercentage],
  [["rateLimitRate"], CORE_SETTING_RANGES.rateLimitRate],
  [["operationDelaySeconds"], CORE_SETTING_RANGES.operationDelay],
  [["operationFailurePercentage"], CORE_SETTING_RANGES.operationFailurePercentage],
  [
    ["authenticationFailurePeriod", "startSeconds"],
    CORE_SETTING_RANGES.authenticationFailurePeriodStart,
  ],
  [
    ["authenticationFailurePeriod", "lengthSeconds"],
    CORE_SETTING_RANGES.authenticationFailurePeriodLength,
  ],
] as const satisfies readonly (readonly [readonly string[], SettingRange])[];

type Mutation =
  | {
      readonly kind: "setting";
      readonly path: readonly string[];
      readonly range: SettingRange;
      readonly value: number;
    }
  | { readonly kind: "count"; readonly name: FixtureCountName; readonly value: number };

const arbSettingMutation: fc.Arbitrary<Mutation> = fc
  .record({
    target: fc.constantFrom(...CORE_TARGETS),
    side: fc.constantFrom("below", "above", "fractional"),
    wholeDelta: fc.integer({ min: 1, max: 1_000_000 }),
    delta: fc.oneof(fc.constant(1e-6), fc.double({ min: 1e-6, max: 1e6, noNaN: true })),
  })
  .map(({ target: [path, range], side, wholeDelta, delta }): Mutation => {
    const step = range.whole ? wholeDelta : delta;
    const value =
      side === "fractional" && range.whole
        ? range.min + 0.5
        : side === "below"
          ? range.min - step
          : range.max + step;
    return { kind: "setting", path, range, value };
  });

const COUNT_NAMES = Object.keys(FIXTURE_COUNT_RANGES) as FixtureCountName[];

const arbCountMutation: fc.Arbitrary<Mutation> = fc
  .record({
    name: fc.constantFrom(...COUNT_NAMES),
    above: fc.boolean(),
    delta: fc.integer({ min: 1, max: 1_000_000 }),
  })
  .map(({ name, above, delta }): Mutation => {
    const range = FIXTURE_COUNT_RANGES[name];
    return { kind: "count", name, value: above ? range.max + delta : range.min - delta };
  });

/** The issue path of a mutated value in the request. */
function pathOf(mutation: Mutation): string[] {
  return mutation.kind === "setting"
    ? ["simulated", ...mutation.path]
    : ["simulated", "extensionCounts", FIXTURE_EXTENSION_NAME, mutation.name];
}

/** The settings with each mutated value set; the input is left unchanged. */
function applyMutations(
  base: SimulatedSettingsConfig,
  mutations: readonly Mutation[],
): Record<string, unknown> {
  const simulated: Record<string, unknown> = structuredClone(base);
  for (const mutation of mutations) {
    if (mutation.kind === "count") {
      const counts = (simulated.extensionCounts ?? {}) as Record<string, Record<string, number>>;
      simulated.extensionCounts = {
        ...counts,
        [FIXTURE_EXTENSION_NAME]: {
          ...counts[FIXTURE_EXTENSION_NAME],
          [mutation.name]: mutation.value,
        },
      };
    } else if (mutation.path.length === 1) {
      simulated[mutation.path[0] as string] = mutation.value;
    } else {
      const period = (simulated.authenticationFailurePeriod ?? {
        startSeconds: 0,
        lengthSeconds: 60,
      }) as Record<string, number>;
      simulated.authenticationFailurePeriod = {
        ...period,
        [mutation.path[1] as string]: mutation.value,
      };
    }
  }
  return simulated;
}

const numberFormat = new Intl.NumberFormat("en-US");

/** Whether the message names the mutated setting, or the Extension and the count, and the range. */
function namesRange(message: string, mutation: Mutation): boolean {
  if (mutation.kind === "setting") {
    return (
      message.includes(mutation.range.setting) && message.includes(settingRangeText(mutation.range))
    );
  }
  const range = FIXTURE_COUNT_RANGES[mutation.name];
  return (
    message.includes(FIXTURE_EXTENSION_NAME) &&
    message.includes(mutation.name) &&
    message.includes(`from ${numberFormat.format(range.min)} to ${numberFormat.format(range.max)}`)
  );
}

const samePath = (a: readonly (string | number)[] | undefined, b: readonly string[]) =>
  a !== undefined && a.length === b.length && a.every((part, index) => part === b[index]);

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

const arbCase = fc.record({
  simCase: arbSimSettings({
    size: {
      maxRegions: 2,
      maxZonesPerRegion: 2,
      maxHostsPerZone: 2,
      maxVmsPerZone: 3,
      maxExtensionCount: 5,
    },
  }),
  mode: fc.constantFrom("create", "change"),
  mutations: fc.oneof(
    { arbitrary: fc.constant([] as Mutation[]), weight: 2 },
    {
      arbitrary: fc.uniqueArray(fc.oneof(arbSettingMutation, arbCountMutation), {
        minLength: 1,
        maxLength: 3,
        selector: (mutation) => pathOf(mutation).join("/"),
      }),
      weight: 3,
    },
  ),
});

describe("AdministrationService Simulated_Adapter ranges", () => {
  it("accepts a create or change exactly when every Simulated_Adapter value is in range", async () => {
    // Feature: administration, Property 7: Simulated_Adapter settings are accepted exactly when in range
    // **Validates: Requirements 1.12**
    await fc.assert(
      fc.asyncProperty(arbCase, async ({ simCase, mode, mutations }) => {
        try {
          const h = await harness();
          let target: ConnectionId | undefined;
          if (mode === "change") {
            const base = await h.service.create(
              { adapterType: "simulated", name: "Base lab", simulated: BASE_SIMULATED },
              ACTOR,
            );
            if (!base.ok) throw new Error("the base Cloud_Connection was not created");
            target = base.value.connection.id;
            await h.service.idle();
          }
          const savedBefore = h.store.load();
          const viewsBefore = h.service.connections();

          const simulated = applyMutations(simCase.simulatedConfig, mutations);
          const result =
            target === undefined
              ? await h.service.create(
                  { adapterType: "simulated", name: "Saved lab", simulated },
                  ACTOR,
                )
              : await h.service.change(target, { adapterType: "simulated", simulated }, ACTOR);
          await h.service.idle();

          if (mutations.length === 0) {
            expect(result.ok).toBe(true);
            return;
          }

          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.error.kind).toBe("invalid-request");
          if (result.error.kind !== "invalid-request") return;
          const { issues } = result.error;
          expect(issues.length).toBeGreaterThan(0);
          // Every issue names one offending value with its range.
          for (const issue of issues) {
            const mutation = mutations.find((m) => samePath(issue.path, pathOf(m)));
            expect(mutation, `issue at ${issue.path?.join(".")}`).toBeDefined();
            if (mutation !== undefined) {
              expect(namesRange(issue.message, mutation), issue.message).toBe(true);
            }
          }
          // Where all offending values are of one sort, every one of them is named. The schema check
          // of the glossary settings runs before the count check, so a mix names the settings.
          const reported = mutations.every((m) => m.kind === mutations[0]?.kind)
            ? mutations
            : mutations.filter((m) => m.kind === "setting");
          for (const mutation of reported) {
            expect(issues.some((issue) => samePath(issue.path, pathOf(mutation)))).toBe(true);
          }
          // Every saved Cloud_Connection is as before the request.
          expect(h.store.load()).toEqual(savedBefore);
          expect(h.service.connections()).toEqual(viewsBefore);
        } finally {
          runCleanups();
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
