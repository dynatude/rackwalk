// Feature: generic-resources, Property 7: Storage_Resource health mirrors Generic_Resource health.
// For all Storage_Resources and all values of the `status` Health_Signal (`ok`, `warning`, `fault`,
// any other value, or none), with no configured Health_Rule for the Storage_Resource and
// Generic_Resource kinds, the Health_Aggregator assigns the Storage_Resource the Health_State that
// it assigns to a Generic_Resource with the same status, and Unknown where the Storage_Resource
// reports no status.
//
// **Validates: Requirements 9.4, 9.5, 9.8**
import type { Entity, Inventory, ProviderId } from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { entityKey } from "../src/core/keys.js";
import { computeHealth } from "../src/health/compute-health.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutOptions, emptyLayout } from "./support/arb/layout.js";
import {
  arbStorageInventory,
  STATUS_CHOICES,
  STORAGE_REGISTRY,
  type StatusChoice,
} from "./support/arb/storage.js";

/** The Generic_Resource twin of a Storage_Resource: same status and fields, its own key. */
function genericTwinOf(storage: Entity, connectionId: Inventory["connectionId"]): Entity {
  const providerId = `${storage.providerId}~generic-twin` as ProviderId;
  return {
    ...storage,
    key: entityKey(connectionId, providerId),
    providerId,
    kind: GENERIC_KINDS.resource,
  };
}

const seen = new Map<StatusChoice, number>(STATUS_CHOICES.map((choice) => [choice, 0]));

describe("Property 7: Storage_Resource health mirrors Generic_Resource health", () => {
  afterAll(() => {
    // Every status choice was paired at least once over the run.
    for (const choice of STATUS_CHOICES) {
      expect(seen.get(choice), `status choice ${choice}`).toBeGreaterThan(0);
    }
  });

  it("assigns each Storage_Resource the Health_State of a Generic_Resource with the same status", () => {
    fc.assert(
      fc.property(
        arbStorageInventory(),
        arbLayoutOptions(STORAGE_REGISTRY),
        ({ registry, clock, inventory, choices }, options) => {
          const storage = inventory.entities.filter(
            ({ kind }) => kind === GENERIC_KINDS.storageResource,
          );
          const twins = storage.map((entity) => genericTwinOf(entity, inventory.connectionId));
          const paired: Inventory = { ...inventory, entities: [...inventory.entities, ...twins] };
          const declarations = [...registry.declarations];
          const { layout } = mapLayout({
            inventory: paired,
            layoutDefinitions: [],
            previousLayout: emptyLayout(),
            options,
            declarations,
            hostsAbsent: false,
          });
          const result = computeHealth({
            inventory: paired,
            layout,
            configuredRules: [],
            declarations,
            now: clock.now,
            refreshIntervalMs: clock.refreshIntervalMs,
          });

          storage.forEach((entity, index) => {
            const twin = twins[index] as Entity;
            const choice = choices.get(entity.key);
            expect(choice).toBeDefined();
            seen.set(choice as StatusChoice, (seen.get(choice as StatusChoice) ?? 0) + 1);

            const own = result.items.get(entity.key)?.state;
            const generic = result.items.get(twin.key)?.state;
            expect(own).toBeDefined();
            expect(own).toBe(generic);
            if (choice === "none") {
              expect(own).toBe("Unknown");
            }
            // The Storage_Equipment item shows what the Generic_Equipment twin shows.
            const ownEquipment = result.equipment.get(entity.key)?.state;
            expect(ownEquipment).toBeDefined();
            expect(ownEquipment).toBe(result.equipment.get(twin.key)?.state);
          });
        },
      ),
      { numRuns: 150 },
    );
  });
});
