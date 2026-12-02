// Feature: generic-resources, Property 5: Generated resources are Healthy without faults or missing
// statuses.
// For all Simulated_Adapter settings within their ranges with a Fault_Rate of 0 and
// `percentWithoutStatus` of 0, and all random seeds, with no configured Health_Rule for the
// Generic_Resource and Storage_Resource kinds, the Health_Aggregator assigns Healthy to every
// Generic_Resource and every Storage_Resource of the generated world.
//
// **Validates: Requirements 6.7**
//
// The cases come from `arbSimSettings` with a registry of the Compute and Generic modules, with the
// Fault_Rate set to 0 and the configured `percentWithoutStatus` set to 0 where the case configures
// it (left out, its declared default of 0 applies). The world comes from the real `generateWorld`,
// is reported as the SimulatedAdapter's full read reports it, and goes through the real
// `normalize`, `mapLayout`, and `computeHealth` with no configured Health_Rule. Each
// Generic_Resource and each Storage_Resource of the normalized Inventory, and the Generic_Equipment
// or Storage_Equipment of each placed one, must be Healthy.
import type {
  Inventory,
  RawEntity,
  RawInventory,
  SimulatedSettingsConfig,
} from "@rackwalk/contract";
import {
  GENERIC_COUNTS,
  GENERIC_EXTENSION_NAME,
  GENERIC_KINDS,
  genericExtension,
} from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld, type SimWorld } from "../src/adapters/simulated/generate.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";
import { normalize } from "../src/inventory/normalize.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutOptions, emptyLayout } from "./support/arb/layout.js";
import { arbSimSettings, type SimSettingsCase, simSettingsOf } from "./support/arb/sim-settings.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;
const REFRESH_INTERVAL_MS = 30_000;

const built = buildExtensionRegistry({}, [computeExtension, genericExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;

/** The case with a Fault_Rate of 0 and, where configured, a `percentWithoutStatus` of 0. */
function withoutFaultsOrMissingStatuses(c: SimSettingsCase): SimSettingsCase {
  const counts = c.simulatedConfig.extensionCounts ?? {};
  const generic = counts[GENERIC_EXTENSION_NAME];
  const simulated: SimulatedSettingsConfig = {
    ...c.simulatedConfig,
    faultRate: 0,
    extensionCounts:
      generic !== undefined && GENERIC_COUNTS.percentWithoutStatus in generic
        ? {
            ...counts,
            [GENERIC_EXTENSION_NAME]: { ...generic, [GENERIC_COUNTS.percentWithoutStatus]: 0 },
          }
        : counts,
  };
  return {
    ...c,
    simulatedConfig: simulated,
    connectionConfig: { ...c.connectionConfig, simulated },
    settings: simSettingsOf(simulated),
  };
}

const arbCase = fc.record({
  sim: arbSimSettings({ registry: REGISTRY }).map(withoutFaultsOrMissingStatuses),
  options: arbLayoutOptions(REGISTRY),
});

/** The full read of the world, as `SimulatedAdapter.retrieveInventory` reports it. */
function fullReadOf(world: SimWorld): RawInventory {
  const entities: RawEntity[] = [...world.hosts, ...world.vms, ...world.entities];
  return {
    order: { basis: "sequence", value: 0 },
    regions: world.regions.map((region) => ({ ...region })),
    availabilityZones: world.availabilityZones.map((zone) => ({ ...zone })),
    entities,
    components: [...world.components],
    links: [...world.links],
    fallbackResources: [...world.fallbackResources],
    incompleteReads: [],
  };
}

function inventoryOf(c: SimSettingsCase): Inventory {
  const capabilitySet = simulatedCapabilitySet(c.registry, {
    simSettings: c.settings,
    capabilityRemovals: c.capabilityRemovals,
  });
  const world = generateWorld(c.settings, c.registry.declarations, c.seed, {
    capabilitySet,
    excludedResourceTypes: c.connectionConfig.excludedResourceTypes,
    startTime: c.loadedAt,
  });
  // `arbSimSettings` always gives the Cloud_Connection an identifier; the schema leaves it optional.
  const connectionId = c.connectionConfig.id;
  if (connectionId === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  return normalize({
    raw: fullReadOf(world),
    topology: [],
    registry: c.registry,
    capabilitySet,
    connectionId,
    receivedAt: c.loadedAt,
  }).inventory;
}

describe("Feature: generic-resources, Property 5: Generated resources are Healthy without faults or missing statuses", () => {
  it(
    "rates every generated Generic_Resource and Storage_Resource and their Equipment Healthy",
    () => {
      let withResources = 0;
      let withStorage = 0;
      fc.assert(
        fc.property(arbCase, ({ sim: c, options }) => {
          expect(c.settings.faultRate ?? 0).toBe(0);
          const inventory = inventoryOf(c);
          const resources = inventory.entities.filter(
            ({ kind }) => kind === GENERIC_KINDS.resource || kind === GENERIC_KINDS.storageResource,
          );
          if (resources.some(({ kind }) => kind === GENERIC_KINDS.resource)) {
            withResources += 1;
          }
          if (resources.some(({ kind }) => kind === GENERIC_KINDS.storageResource)) {
            withStorage += 1;
          }
          const { layout } = mapLayout({
            inventory,
            layoutDefinitions: [],
            previousLayout: emptyLayout(),
            options,
            declarations: c.registry.declarations,
            hostsAbsent: false,
          });
          const health = computeHealth({
            inventory,
            layout,
            configuredRules: [],
            declarations: c.registry.declarations,
            now: c.loadedAt,
            refreshIntervalMs: REFRESH_INTERVAL_MS,
          });
          for (const resource of resources) {
            expect(health.items.get(resource.key)?.state, resource.key).toBe("Healthy");
            const equipment = health.equipment.get(resource.key);
            if (equipment !== undefined) {
              expect(equipment.state, `Equipment of ${resource.key}`).toBe("Healthy");
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );
      // The property is not vacuous: most cases generate both kinds.
      expect(withResources).toBeGreaterThan(NUM_RUNS / 4);
      expect(withStorage).toBeGreaterThan(NUM_RUNS / 4);
    },
    TEST_TIMEOUT_MS,
  );
});
