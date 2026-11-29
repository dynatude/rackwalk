// Feature: generic-resources, Property 2: A Generic_Resource without a status does not count toward
// its Rack.
// For all Inventories containing Generic_Resources, every Generic_Equipment item whose
// Generic_Resource reports no Health_Signal shows Unknown, and the Health_State of each
// Generic_Rack equals the most severe Health_State, by Severity_Order, among its Generic_Equipment
// items whose Generic_Resource reports a status, or Healthy where it holds none.
//
// **Validates: Requirements 3.5**
//
// The cases are normalized Inventories of one Cloud_Connection under the Compute and Generic
// modules (`arbInventory`), with Hosts, VMs, and Generic_Resources with and without a zone. Each
// Generic_Resource is then given either no Health_Signal or one fresh `status` Health_Signal of
// `ok`, `warning`, `fault`, or a value that no default Health_Rule matches. In one case in five,
// no Generic_Resource reports a status, so that Generic_Racks that count nothing are common. The
// Layout comes from the real `mapLayout` and the health from the real `computeHealth`, with no
// configured Health_Rule.
//
// The oracle reads each Generic_Equipment item's state from the status alone: Critical for
// `fault`, Degraded for `warning`, Healthy for `ok`, Unknown for any other value, and Unknown and
// uncounted for no status. Generic_Equipment holds no Components, so its state is its entity's.
import {
  type Entity,
  type HealthSignal,
  type HealthState,
  type Inventory,
  type Layout,
  SEVERITY_ORDER,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { GENERIC_KINDS, genericExtension } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbHealthClock, type HealthClock } from "./support/arb/health.js";
import { arbInventory } from "./support/arb/inventory.js";
import { arbLayoutOptions, emptyLayout } from "./support/arb/layout.js";

const built = buildExtensionRegistry({}, [computeExtension, genericExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("; "));
}
const REGISTRY: ExtensionRegistry = built.registry;

/** What one Generic_Resource reports: no Health_Signal, or a `status` with one of these values. */
const STATUS_CHOICES = ["none", "ok", "warning", "fault", "other"] as const;
type StatusChoice = (typeof STATUS_CHOICES)[number];

/** A `status` value that no default Health_Rule of the Generic_Extension matches. */
const UNMATCHED_STATUS = "status-no-rule-knows";

interface RackHealthCase {
  readonly clock: HealthClock;
  readonly inventory: Inventory;
  readonly layout: Layout;
  /** The choice of each Generic_Resource, by its key. */
  readonly choices: ReadonlyMap<string, StatusChoice>;
}

const arbRackHealthCase: fc.Arbitrary<RackHealthCase> = arbInventory({
  registry: REGISTRY,
  maxConnections: 1,
  size: { maxEntitiesPerKind: 10 },
}).chain((c) => {
  const source = c.inventories[0];
  if (source === undefined) {
    throw new Error("arbInventory gave no Cloud_Connection");
  }
  return fc
    .record({
      clock: arbHealthClock,
      options: arbLayoutOptions(REGISTRY),
      noneOnly: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
      picks: fc.array(fc.constantFrom(...STATUS_CHOICES), { minLength: 1, maxLength: 64 }),
      ages: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
    })
    .map(({ clock, options, noneOnly, picks, ages }): RackHealthCase => {
      const choices = new Map<string, StatusChoice>();
      let index = 0;
      const withStatus = (entity: Entity): Entity => {
        if (entity.kind !== GENERIC_KINDS.resource) {
          return entity;
        }
        const at = index;
        index += 1;
        const choice: StatusChoice = noneOnly ? "none" : (picks[at % picks.length] ?? "none");
        choices.set(entity.key, choice);
        const age = (ages[at % ages.length] ?? 0) % clock.stalenessThresholdMs;
        const healthSignals: HealthSignal[] =
          choice === "none"
            ? []
            : [
                {
                  name: STATUS_SIGNAL,
                  value: choice === "other" ? UNMATCHED_STATUS : choice,
                  reportedAt: clock.now - age,
                },
              ];
        return { ...entity, healthSignals };
      };
      const inventory: Inventory = { ...source, entities: source.entities.map(withStatus) };
      const { layout } = mapLayout({
        inventory,
        layoutDefinitions: [],
        previousLayout: emptyLayout(),
        options,
        declarations: REGISTRY.declarations,
        hostsAbsent: false,
      });
      return { clock, inventory, layout, choices };
    });
});

/** The state that a reported `status` gives, or undefined where the resource reports none. */
function expectedOf(choice: StatusChoice): HealthState | undefined {
  switch (choice) {
    case "none":
      return undefined;
    case "ok":
      return "Healthy";
    case "warning":
      return "Degraded";
    case "fault":
      return "Critical";
    case "other":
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

describe("Property 2: A Generic_Resource without a status does not count toward its Rack", () => {
  it("leaves out Generic_Equipment without a status and still shows it Unknown", () => {
    const seen = { racks: 0, mixedRacks: 0, uncountedOnlyRacks: 0, changedByLeavingOut: 0 };
    fc.assert(
      fc.property(arbRackHealthCase, ({ clock, inventory, layout, choices }) => {
        const result = computeHealth({
          inventory,
          layout,
          configuredRules: [],
          declarations: REGISTRY.declarations,
          now: clock.now,
          refreshIntervalMs: clock.refreshIntervalMs,
        });
        for (const dataHall of layout.dataHalls) {
          for (const row of dataHall.rows) {
            for (const rack of row.racks) {
              if (rack.rackKind !== GENERIC_KINDS.rack) {
                continue;
              }
              const counted: HealthState[] = [];
              let uncounted = 0;
              for (const placement of rack.placements) {
                expect(placement.equipmentKind).toBe(GENERIC_KINDS.equipment);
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
              if (uncounted > 0 && rackState !== "Unknown") {
                // Counting the uncounted Unknown items would have made the Rack Unknown or worse.
                const withAll = worstOf([...counted, "Unknown"]);
                if (withAll !== rackState) {
                  seen.changedByLeavingOut += 1;
                }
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
