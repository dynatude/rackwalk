// Feature: generic-resources, Property 8: A Storage_Resource without a status does not count toward
// its Storage_Rack.
// For all Inventories containing Storage_Resources, every Storage_Equipment item whose
// Storage_Resource reports no Health_Signal shows Unknown, and the Health_State of each
// Storage_Rack equals the most severe Health_State, by Severity_Order, among its Storage_Equipment
// items whose Storage_Resource reports a status, or Healthy where it holds none.
//
// **Validates: Requirements 9.6**
//
// The cases come from `arbStorageInventory`: normalized Inventories of one Cloud_Connection under
// the Compute and Generic modules that mix Generic_Resources and Storage_Resources, each given no
// Health_Signal or one fresh `status` of `ok`, `warning`, `fault`, or a value that no default
// Health_Rule matches. In one case in five no resource reports a status. The Layout comes from the
// real `mapLayout` and the health from the real `computeHealth`, with no configured Health_Rule.
//
// The oracle reads each Storage_Equipment item's state from the status alone: Critical for
// `fault`, Degraded for `warning`, Healthy for `ok`, Unknown for any other value, and Unknown and
// uncounted for no status. Storage_Equipment holds no Components, so its state is its entity's.
import { type HealthState, SEVERITY_ORDER } from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeHealth } from "../src/health/compute-health.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutOptions, emptyLayout } from "./support/arb/layout.js";
import {
  arbStorageInventory,
  STORAGE_REGISTRY,
  type StatusChoice,
  statusValueOf,
} from "./support/arb/storage.js";

/** The state that a reported `status` gives, or undefined where the resource reports none. */
function expectedOf(choice: StatusChoice): HealthState | undefined {
  const value = statusValueOf(choice);
  switch (value) {
    case undefined:
      return undefined;
    case "ok":
      return "Healthy";
    case "warning":
      return "Degraded";
    case "fault":
      return "Critical";
    default:
      return "Unknown";
  }
}

function worstOf(states: readonly HealthState[]): HealthState | undefined {
  let worst: HealthState | undefined;
  for (const state of states) {
    if (worst === undefined || SEVERITY_ORDER.indexOf(state) < SEVERITY_ORDER.indexOf(worst)) {
      worst = state;
    }
  }
  return worst;
}

const arbCase = fc.record({
  storage: arbStorageInventory({ size: { maxEntitiesPerKind: 10 } }),
  options: arbLayoutOptions(STORAGE_REGISTRY),
});

describe("Property 8: A Storage_Resource without a status does not count toward its Storage_Rack", () => {
  it("leaves out Storage_Equipment without a status and still shows it Unknown", () => {
    const seen = { racks: 0, mixedRacks: 0, uncountedOnlyRacks: 0, changedByLeavingOut: 0 };
    fc.assert(
      fc.property(arbCase, ({ storage, options }) => {
        const { clock, inventory, choices } = storage;
        const { layout } = mapLayout({
          inventory,
          layoutDefinitions: [],
          previousLayout: emptyLayout(),
          options,
          declarations: STORAGE_REGISTRY.declarations,
          hostsAbsent: false,
        });
        const result = computeHealth({
          inventory,
          layout,
          configuredRules: [],
          declarations: STORAGE_REGISTRY.declarations,
          now: clock.now,
          refreshIntervalMs: clock.refreshIntervalMs,
        });
        for (const dataHall of layout.dataHalls) {
          for (const row of dataHall.rows) {
            for (const rack of row.racks) {
              if (rack.rackKind !== GENERIC_KINDS.storageRack) {
                continue;
              }
              const counted: HealthState[] = [];
              let uncounted = 0;
              for (const placement of rack.placements) {
                expect(placement.equipmentKind).toBe(GENERIC_KINDS.storageEquipment);
                const choice = choices.get(placement.entityKey);
                expect(choice).toBeDefined();
                const expected = expectedOf(choice ?? "none");
                const shown = result.equipment.get(placement.entityKey)?.state;
                if (expected === undefined) {
                  uncounted += 1;
                  expect(shown).toBe("Unknown");
                  expect(result.items.get(placement.entityKey)?.state).toBe("Unknown");
                } else {
                  counted.push(expected);
                  expect(shown).toBe(expected);
                }
              }
              const rackState = result.racks.get(rack.id)?.state;
              expect(rackState).toBe(worstOf(counted) ?? "Healthy");
              seen.racks += 1;
              if (uncounted > 0 && counted.length > 0) {
                seen.mixedRacks += 1;
              }
              if (uncounted > 0 && counted.length === 0) {
                seen.uncountedOnlyRacks += 1;
              }
              if (uncounted > 0 && worstOf([...counted, "Unknown"]) !== rackState) {
                // Counting the uncounted Unknown items would have changed the Rack's state.
                seen.changedByLeavingOut += 1;
              }
            }
          }
        }
      }),
      { numRuns: 150 },
    );
    expect(seen.racks).toBeGreaterThan(0);
    expect(seen.mixedRacks).toBeGreaterThan(0);
    expect(seen.uncountedOnlyRacks).toBeGreaterThan(0);
    expect(seen.changedByLeavingOut).toBeGreaterThan(0);
  });
});
