// Property 37 of the hall-polish design: the Activity_Interval range is checked (task 29.9;
// Req 26.1, 26.2). For each adapter type, a generated Activity_Interval goes through the
// Backend_Configuration loader (`validateConfig`) and through the administration save
// (`AdministrationService.create` and `.change`) over the real components. The oracle is the
// glossary written out here, independent of the contract's range constants: 0, or a whole number
// from 10 to 3,600 seconds for the Simulated_Adapter and from 300 to 3,600 seconds for AWS and
// Azure. The values include in-range and out-of-range whole numbers, fractions, negatives, -0,
// huge numbers, and values that a JSON body or a hand-built object can carry in place of a number
// (null, strings, booleans, arrays, objects, NaN, and the infinities).
// - Accepted: startup loads the value in milliseconds; the save stores it in milliseconds.
// - Refused: startup aborts with Activity_Interval faults only, each naming the Cloud_Connection
//   and not the valid companion Cloud_Connection; the save is refused with issues at the
//   Activity_Interval path only, each naming the Cloud_Connection, and nothing saved changes.
// AWS and Azure saves run the Simulated_Adapter under the AWS or Azure Cloud_Connection, as the
// `FAKE_AWS` constructors of `administration-service.test.ts` do, so nothing contacts a provider.
import { randomBytes } from "node:crypto";
import type { CloudAdapterType, ConnectionId, SecretReference } from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { type AdapterConstructors, simulatedAdapterConstructor } from "../src/adapters/factory.js";
import {
  type AdminActor,
  AdministrationService,
} from "../src/administration/administration-service.js";
import { DefinitionStore } from "../src/administration/definition-store.js";
import { SavedConnectionStore } from "../src/administration/saved-connection-store.js";
import { SavedSecretResolver } from "../src/administration/saved-secret-resolver.js";
import { createAuditLog } from "../src/audit/audit-log.js";
import { SecretResolver } from "../src/config/secrets.js";
import { startupFaultReport, validateConfig } from "../src/config/validate-config.js";
import { computeExtension } from "../src/extensions/compute.js";
import { HallDataService } from "../src/hall-data/hall-data-service.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import { resolveLayoutOptions } from "../src/layout/options.js";
import { SearchService } from "../src/search/search-service.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import { RefreshScheduler } from "../src/sync/scheduler.js";
import { StateSync } from "../src/sync/state-sync.js";
import { withAccessAndAudit } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { MemoryAuditOutput } from "./support/memory-audit-output.js";

// ---------------------------------------------------------------------------------------------
// The oracle: the glossary values of the Activity_Interval, written out independently
// ---------------------------------------------------------------------------------------------

const GLOSSARY_RANGE: Readonly<Record<CloudAdapterType, { min: number; max: number }>> = {
  simulated: { min: 10, max: 3_600 },
  aws: { min: 300, max: 3_600 },
  azure: { min: 300, max: 3_600 },
};

function allowedByGlossary(adapterType: CloudAdapterType, value: unknown): boolean {
  if (typeof value !== "number") return false;
  if (value === 0) return true;
  const { min, max } = GLOSSARY_RANGE[adapterType];
  return Number.isInteger(value) && value >= min && value <= max;
}

// ---------------------------------------------------------------------------------------------
// Generated values
// ---------------------------------------------------------------------------------------------

function arbValue(adapterType: CloudAdapterType): fc.Arbitrary<unknown> {
  const { min, max } = GLOSSARY_RANGE[adapterType];
  const fraction = fc
    .double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true })
    .filter((value) => !Number.isInteger(value));
  return fc.oneof(
    { arbitrary: fc.constantFrom(0, -0), weight: 2 },
    { arbitrary: fc.integer({ min, max }), weight: 4 },
    { arbitrary: fc.constantFrom(min, max, min - 1, max + 1, min + 0.5, max - 0.5), weight: 2 },
    { arbitrary: fc.integer({ min: 1, max: min - 1 }), weight: 2 },
    { arbitrary: fc.integer({ min: max + 1, max: 2_000_000_000 }), weight: 2 },
    { arbitrary: fc.integer({ min: -2_000_000_000, max: -1 }), weight: 2 },
    { arbitrary: fraction, weight: 2 },
    {
      arbitrary: fc.constantFrom(
        1e21,
        Number.MAX_VALUE,
        Number.MAX_SAFE_INTEGER,
        2 ** 53 + 2,
        -Number.MAX_VALUE,
        Number.MIN_VALUE,
        1e-300,
      ),
      weight: 1,
    },
    {
      arbitrary: fc.constantFrom<unknown>(
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        null,
        "NaN",
        "Infinity",
        "0",
        String(min),
        "",
        true,
        false,
        [],
        [min],
        {},
      ),
      weight: 2,
    },
  );
}

/** A Cloud_Connection name without surrounding spaces, so the messages give it as written. */
const arbName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9-]{0,15}$/).map((name) => `Conn-${name}`);

/** Milliseconds of an accepted value; -0 counts as 0. */
const msOf = (seconds: number) => seconds * 1_000 + 0;

// ---------------------------------------------------------------------------------------------
// The Backend_Configuration loader
// ---------------------------------------------------------------------------------------------

const SIM_COUNTS = {
  seed: 7,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 1,
};
const COMPANION = "Companion";

/** The Cloud_Connection under test with the value, as a configuration file gives it. */
function configuredConnection(
  adapterType: CloudAdapterType,
  name: string,
  value: unknown,
): Record<string, unknown> {
  return adapterType === "simulated"
    ? {
        id: "target",
        name,
        adapterType,
        simulated: { ...SIM_COUNTS, activityIntervalSeconds: value },
      }
    : { id: "target", name, adapterType, activityIntervalSeconds: value };
}

/** A valid Cloud_Connection of another adapter type, which no fault may name. */
function companionConnection(adapterType: CloudAdapterType): Record<string, unknown> {
  return adapterType === "simulated"
    ? { id: "companion", name: COMPANION, adapterType: "aws", activityIntervalSeconds: 0 }
    : { id: "companion", name: COMPANION, adapterType: "simulated", simulated: SIM_COUNTS };
}

// ---------------------------------------------------------------------------------------------
// The administration save, over the real components
// ---------------------------------------------------------------------------------------------

const CONFIGURED = "configured-lab" as ConnectionId;
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY = randomBytes(32).toString("base64");
const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
};

/** The Simulated_Adapter under an AWS or Azure Cloud_Connection, so nothing contacts a provider. */
const fakeProvider: NonNullable<AdapterConstructors["aws"]> = (connection, context) =>
  simulatedAdapterConstructor(
    {
      ...connection,
      simSettings: {
        seed: 3,
        hideHosts: false,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 1,
        extensionCounts: {},
      },
    },
    context,
  );
const FAKE_PROVIDERS: AdapterConstructors = {
  simulated: simulatedAdapterConstructor,
  aws: fakeProvider,
  azure: fakeProvider,
};

const cleanups: (() => void)[] = [];
function runCleanups(): void {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
}
afterEach(runCleanups);

/** The AdministrationService as `administration-service.test.ts` builds it, with fake providers. */
async function harness() {
  const loaded = validateConfig(
    withAccessAndAudit({
      cloudConnections: [
        { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: SIM_COUNTS },
      ],
    }),
    [computeExtension],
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
  const inventory = new InventoryService({
    registry: config.registry,
    runtime,
    secrets,
    constructors: FAKE_PROVIDERS,
  });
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
    constructors: FAKE_PROVIDERS,
  });
  return { service, store };
}

/** The fields that each adapter type needs besides the Activity_Interval. */
function requiredFields(adapterType: CloudAdapterType): Record<string, unknown> {
  switch (adapterType) {
    case "simulated":
      return {};
    case "aws":
      return {
        credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "aws-secret-value" },
        cloudSignIn: {
          options: {
            region: "eu-west-1",
            issuerUrl: "https://example.awsapps.com/start",
            accountId: "123456789012",
          },
        },
      };
    case "azure":
      return {
        credentials: {
          tenantId: "tenant",
          clientId: "client",
          clientSecret: "azure-secret-value",
          subscriptionId: "subscription",
        },
        cloudSignIn: { options: { tenantId: "tenant", clientId: "client" } },
      };
  }
}

/** The request field that carries the value, and the issue path of it. */
function withValue(adapterType: CloudAdapterType, value: unknown): Record<string, unknown> {
  return adapterType === "simulated"
    ? { simulated: { ...SIM_COUNTS, activityIntervalSeconds: value } }
    : { activityIntervalSeconds: value };
}
const valuePath = (adapterType: CloudAdapterType) =>
  adapterType === "simulated"
    ? ["simulated", "activityIntervalSeconds"]
    : ["activityIntervalSeconds"];

/** The value that a change starts from: valid for every adapter type. */
const BASE_VALUE = 1_234;

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

const ADAPTER_TYPES = ["simulated", "aws", "azure"] as const satisfies readonly CloudAdapterType[];

describe.each(ADAPTER_TYPES)("the Activity_Interval of a %s Cloud_Connection", (adapterType) => {
  it("is accepted at startup exactly when the glossary allows it, else names the Cloud_Connection", () => {
    // Feature: hall-polish, Property 37: The Activity_Interval range is checked
    // **Validates: Requirements 26.1, 26.2**
    fc.assert(
      fc.property(arbValue(adapterType), arbName, (value, name) => {
        const result = validateConfig(
          withAccessAndAudit({
            cloudConnections: [
              configuredConnection(adapterType, name, value),
              companionConnection(adapterType),
            ],
          }),
          [computeExtension],
          { plainHttpForTests: true },
        );
        if (allowedByGlossary(adapterType, value)) {
          expect(result.ok, result.ok ? "" : startupFaultReport(result.faults)).toBe(true);
          if (!result.ok) return;
          const loaded = result.config.cloudConnections.find((c) => c.name === name);
          const ms =
            adapterType === "simulated"
              ? loaded?.simSettings?.activityInterval
              : loaded?.activityInterval;
          expect(ms === msOf(value as number), `loaded ${String(ms)}`).toBe(true);
          return;
        }
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.faults.length).toBeGreaterThan(0);
        for (const fault of result.faults) {
          expect(fault).toMatchObject({
            type: "config-setting-out-of-range",
            setting: "Activity_Interval",
          });
          expect(fault.message).toContain(`Cloud_Connection ${JSON.stringify(name)}`);
          expect(fault.message).not.toContain(JSON.stringify(COMPANION));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("is saved exactly when the glossary allows it, else refused naming the Cloud_Connection", async () => {
    // Feature: hall-polish, Property 37: The Activity_Interval range is checked
    // **Validates: Requirements 26.1, 26.2**
    await fc.assert(
      fc.asyncProperty(
        arbValue(adapterType),
        arbName,
        fc.constantFrom("create", "change"),
        async (value, name, mode) => {
          try {
            const h = await harness();
            let target: ConnectionId | undefined;
            if (mode === "change") {
              const base = await h.service.create(
                {
                  adapterType,
                  name,
                  ...requiredFields(adapterType),
                  ...withValue(adapterType, BASE_VALUE),
                },
                ACTOR,
              );
              if (!base.ok) throw new Error(`the base create failed: ${base.error.message}`);
              target = base.value.connection.id;
              await h.service.idle();
            }
            const savedBefore = h.store.load();
            const viewsBefore = h.service.connections();

            // A change gives no name, so the refusal names the stored one.
            const result =
              target === undefined
                ? await h.service.create(
                    {
                      adapterType,
                      name,
                      ...requiredFields(adapterType),
                      ...withValue(adapterType, value),
                    },
                    ACTOR,
                  )
                : await h.service.change(
                    target,
                    { adapterType, ...withValue(adapterType, value) },
                    ACTOR,
                  );
            await h.service.idle();

            if (allowedByGlossary(adapterType, value)) {
              expect(result.ok, result.ok ? "" : result.error.message).toBe(true);
              if (!result.ok) return;
              const stored = h.store.get(result.value.connection.id)?.connection;
              const ms =
                adapterType === "simulated"
                  ? stored?.simSettings?.activityInterval
                  : stored?.activityInterval;
              expect(ms === msOf(value as number), `stored ${String(ms)}`).toBe(true);
              return;
            }

            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect(result.error.kind).toBe("invalid-request");
            if (result.error.kind !== "invalid-request") return;
            expect(result.error.issues.length).toBeGreaterThan(0);
            for (const issue of result.error.issues) {
              expect(issue.path).toEqual(valuePath(adapterType));
              expect(issue.message).toContain(`The Cloud_Connection ${JSON.stringify(name)}`);
            }
            expect(h.store.load()).toEqual(savedBefore);
            expect(h.service.connections()).toEqual(viewsBefore);
          } finally {
            runCleanups();
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 180_000);
});
