// Feature: hall-model, Property 23: Links never affect Equipment or Rack health.
// For all Inventories, changing the Health_State of any Link (by any change to the Link's own input
// Health_Signals) changes the Health_State of no Equipment item, Rack, Row, or Data_Hall.
//
// **Validates: Requirements 4.15**
//
// Each case is an Inventory of one Cloud_Connection with its Layout (`arbLayoutInput`, mapped with
// `mapLayout`), of the fixture registry or of any registry that `arbInventoryRegistry` gives, with
// its Health_Signals restamped inside and outside the Staleness_Threshold (`arbInventoryReceipts`)
// and configured Health_Rules for the registry's kinds. The changed Inventory differs from the
// first only in the own Health_Signals of some Links: each changed Link gets a new list of 0 to 3
// Health_Signals with any names, values, and receipt times, which changes the Link's Health_State
// in most cases. The Health_State of every Equipment item, Rack, Row, and Data_Hall must be the same
// under both Inventories.
//
// Which Links change. Req 4.15 makes Equipment, Rack, Row, and Data_Hall health independent of the
// Health_States of Links. The Health_Signals reported for a Link can still be inputs of other items:
// a Link can be a member of a group entity (Req 9.24) or the other end of a pair relationship, and
// a Component_Kind or entity kind whose health inputs name that Association_Kind takes the own
// Health_Signals of those related Hall_Items, the Link among them (Req 4.18, 4.19). Changing such a
// Health_Signal changes the input Health_Signals of those Components and entities as well, not only
// the Link's, and so does not change the Health_State of a Link alone. The property therefore
// changes the Health_Signals that are input Health_Signals of the Link only: those of Links that
// are a member of no group entity and the other end of no pair relationship. No health input of
// Req 4.17 to 4.20 relates any other item to such a Link: a Link's connected Components contribute
// their own Health_Signals to the Link (Req 4.17), and the Hall_Items that a Link relates to a
// Component are the Components at its ends, not the Link (Req 4.18).
//
// The coverage test checks that the changes do change Link Health_States, that the changed Links
// connect Components that count toward Equipment in the Layout, and that changing the
// Health_Signals of the Links that the property leaves out does reach Equipment health in some
// cases (through the Fixture_Ports and Fixture_Appliances whose health inputs take the
// Health_Signals of the other members of Fixture_Segments, Fixture_Cables among them), so the
// selection above is needed.
import type {
  ConfiguredHealthRule,
  FieldScalar,
  FieldValue,
  HealthSignal,
  HealthState,
  Inventory,
  ItemKey,
  Layout,
  Link,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbConfiguredHealthRulesFor,
  arbInventoryReceipts,
  HEALTH_SIGNAL_NAMES,
  type HealthClock,
  healthSignalNamesOf,
  STRING_SIGNAL_VALUES,
} from "../../test/support/arb/health.js";
import {
  arbInventoryRegistry,
  FIXTURE_REGISTRY,
  TAPE_MAX,
  Tape,
} from "../../test/support/arb/inventory.js";
import { arbLayoutInput } from "../../test/support/arb/layout.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { mapLayout } from "../layout/map-layout.js";
import { computeHealth, type HealthResult } from "./compute-health.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface LinkHealthCase {
  readonly registry: ExtensionRegistry;
  readonly clock: HealthClock;
  readonly layout: Layout;
  readonly configuredRules: readonly ConfiguredHealthRule[];
  /** The Inventory with its Health_Signals restamped. */
  readonly inventory: Inventory;
  /** The Links whose own Health_Signals are input Health_Signals of no other item. */
  readonly ownOnly: ReadonlySet<ItemKey>;
  /** The Links whose own Health_Signals the related inputs of other items may take. */
  readonly shared: ReadonlySet<ItemKey>;
  /** The `ownOnly` Links whose Health_Signals change, at least one where `ownOnly` holds any. */
  readonly changedLinks: ReadonlySet<ItemKey>;
  /** `inventory` with only the Health_Signals of the `changedLinks` changed. */
  readonly changed: Inventory;
  /** `inventory` with only the Health_Signals of the `shared` Links changed, for the coverage test. */
  readonly sharedChanged: Inventory;
}

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 2 },
);

/** A value of a Health_Signal: a string, a multiple of 0.25, a boolean, or a list. */
function signalValue(tape: Tape): FieldValue {
  const scalar = (type: number): FieldScalar =>
    type === 0
      ? tape.pick(STRING_SIGNAL_VALUES)
      : type === 1
        ? tape.between(-200, 400) / 4
        : tape.chance(1, 2);
  const type = tape.below(4);
  if (type < 3) {
    return scalar(type);
  }
  const listType = tape.below(3);
  return Array.from({ length: tape.below(3) }, () => scalar(listType));
}

/** A receipt time inside or outside the Staleness_Threshold, never after `now`. */
function receiptTime(clock: HealthClock, tape: Tape): number {
  const age = tape.chance(1, 2)
    ? tape.below(clock.stalenessThresholdMs)
    : clock.stalenessThresholdMs + 1 + tape.below(TAPE_MAX + 1);
  return clock.now - age;
}

/** A new list of 0 to 3 Health_Signals with distinct names from the pool. */
function newSignals(names: readonly string[], clock: HealthClock, tape: Tape): HealthSignal[] {
  return tape.sample(names, tape.below(4)).map((name) => ({
    name,
    value: signalValue(tape),
    reportedAt: receiptTime(clock, tape),
  }));
}

/**
 * The Links that are a member of some group entity or the other end of some pair relationship:
 * the Links whose own Health_Signals a Component's or entity's related inputs can take
 * (Req 4.18 to 4.20). Read from the Inventory alone, not from the health inputs under test.
 */
function sharedLinksOf(inventory: Inventory): Set<ItemKey> {
  const otherEnds = new Set<ItemKey>();
  for (const holder of [...inventory.entities, ...inventory.components]) {
    for (const keys of Object.values(holder.pairAssociations ?? {})) {
      for (const key of keys) {
        otherEnds.add(key);
      }
    }
  }
  const shared = new Set<ItemKey>();
  for (const link of inventory.links) {
    if ((link.groupEntities?.length ?? 0) > 0 || otherEnds.has(link.key)) {
      shared.add(link.key);
    }
  }
  return shared;
}

/** The Inventory with new Health_Signals for the given Links and nothing else changed. */
function withChangedLinks(
  inventory: Inventory,
  keys: ReadonlySet<ItemKey>,
  names: readonly string[],
  clock: HealthClock,
  tape: Tape,
): Inventory {
  return {
    ...inventory,
    links: inventory.links.map(
      (link): Link =>
        keys.has(link.key) ? { ...link, healthSignals: newSignals(names, clock, tape) } : link,
    ),
  };
}

const arbLinkHealthCase: fc.Arbitrary<LinkHealthCase> = arbRegistry.chain((registry) =>
  arbLayoutInput({ registry, layoutDefinition: false }).chain(({ input }) =>
    fc
      .record({
        receipts: arbInventoryReceipts(input.inventory),
        configuredRules: arbConfiguredHealthRulesFor(registry),
        tape: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 128 }),
      })
      .map(({ receipts, configuredRules, tape: values }): LinkHealthCase => {
        const { inventory, clock } = receipts;
        const tape = new Tape(values);
        const layout = mapLayout(input).layout;
        const shared = sharedLinksOf(inventory);
        const ownOnlyList = inventory.links.map(({ key }) => key).filter((key) => !shared.has(key));
        const ownOnly = new Set(ownOnlyList);
        // Each own-only Link changes with probability 1/2, and at least one changes.
        const changedLinks = new Set(ownOnlyList.filter(() => tape.chance(1, 2)));
        const first = ownOnlyList[0];
        if (changedLinks.size === 0 && first !== undefined) {
          changedLinks.add(first);
        }
        const names = [...new Set([...healthSignalNamesOf(registry), ...HEALTH_SIGNAL_NAMES])];
        const changed = withChangedLinks(inventory, changedLinks, names, clock, tape);
        const sharedChanged = withChangedLinks(inventory, shared, names, clock, tape);
        return {
          registry,
          clock,
          layout,
          configuredRules,
          inventory,
          ownOnly,
          shared,
          changedLinks,
          changed,
          sharedChanged,
        };
      }),
  ),
);

/**
 * The cases that change at least one Link. A case without an own-only Link changes nothing; the
 * Inventory arbitrary also gives Cloud_Connections and registries without Links.
 */
const arbChangedLinkCase: fc.Arbitrary<LinkHealthCase> = arbLinkHealthCase.filter(
  ({ changedLinks }) => changedLinks.size > 0,
);

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------

function healthOf(c: LinkHealthCase, inventory: Inventory): HealthResult {
  return computeHealth({
    inventory,
    layout: c.layout,
    configuredRules: c.configuredRules,
    declarations: c.registry.declarations,
    now: c.clock.now,
    refreshIntervalMs: c.clock.refreshIntervalMs,
  });
}

/** The Health_State of every Equipment item, Rack, Row, and Data_Hall, by key. */
interface AggregatedStates {
  readonly equipment: ReadonlyMap<string, HealthState>;
  readonly racks: ReadonlyMap<string, HealthState>;
  readonly rows: ReadonlyMap<string, HealthState>;
  readonly dataHalls: ReadonlyMap<string, HealthState>;
}

function statesOf(entries: ReadonlyMap<string, { readonly state: HealthState }>) {
  return new Map([...entries].map(([key, { state }]) => [key, state]));
}

function aggregatedStatesOf(result: HealthResult): AggregatedStates {
  return {
    equipment: statesOf(result.equipment),
    racks: statesOf(result.racks),
    rows: statesOf(result.rows),
    dataHalls: statesOf(result.dataHalls),
  };
}

/** Whether some of the Links has another Health_State in the two results. */
function linkStateChanged(
  keys: ReadonlySet<ItemKey>,
  before: HealthResult,
  after: HealthResult,
): boolean {
  return [...keys].some((key) => before.items.get(key)?.state !== after.items.get(key)?.state);
}

/**
 * Whether a changed Link connects a Component whose Component_Kind counts toward its Equipment and
 * whose entity has an Equipment item in the Layout: a Link next to the Equipment health it must
 * not affect.
 */
function changedLinkTouchesCountedEquipment(c: LinkHealthCase, result: HealthResult): boolean {
  const counted = new Set<ItemKey>();
  for (const component of c.inventory.components) {
    const kind = c.registry.kind(component.kind);
    if (
      kind?.category === "component" &&
      kind.decl.countsTowardEquipment &&
      result.equipment.has(component.entityKey)
    ) {
      counted.add(component.key);
    }
  }
  return c.inventory.links.some(
    ({ key, endpoints: [a, b] }) => c.changedLinks.has(key) && (counted.has(a) || counted.has(b)),
  );
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** Each case maps one Layout and computes health two or three times; slower while files run in parallel. */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 23: Links never affect Equipment or Rack health", () => {
  it(
    "keeps the Health_State of every Equipment item, Rack, Row, and Data_Hall when only the own Health_Signals of Links change",
    () => {
      fc.assert(
        fc.property(arbChangedLinkCase, (c) => {
          const before = healthOf(c, c.inventory);
          const after = healthOf(c, c.changed);
          expect(aggregatedStatesOf(after)).toStrictEqual(aggregatedStatesOf(before));
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates Link changes that change Link states next to counted Equipment, and shared Links whose changes reach no Equipment either",
    () => {
      const cases = fc.sample(arbChangedLinkCase, { numRuns: 200, seed: 2_323 });
      let linkStatesChanged = 0;
      let touchesCountedEquipment = 0;
      let withShared = 0;
      let sharedReachesEquipment = 0;
      for (const c of cases) {
        const before = healthOf(c, c.inventory);
        const after = healthOf(c, c.changed);
        if (linkStateChanged(c.changedLinks, before, after)) {
          linkStatesChanged += 1;
          if (changedLinkTouchesCountedEquipment(c, before)) {
            touchesCountedEquipment += 1;
          }
        }
        if (c.shared.size > 0) {
          withShared += 1;
          const sharedAfter = healthOf(c, c.sharedChanged);
          if (
            JSON.stringify([...aggregatedStatesOf(before).equipment]) !==
            JSON.stringify([...aggregatedStatesOf(sharedAfter).equipment])
          ) {
            sharedReachesEquipment += 1;
          }
        }
      }
      // With this seed: 68 cases in which a changed Link's Health_State changes, all 68 next to
      // counted Equipment, 117 cases with shared Links, 2 of which reach Equipment health when the
      // shared Links' Health_Signals change, and no case of another registry: the generated
      // declaration sets rarely give Links that the property changes. A Link's Health_State often
      // stays the same, for example where a Fixture_Port at its end is down, which rates the
      // Fixture_Cable Critical whatever its own Health_Signals.
      expect(cases.length).toBe(200);
      expect(cases.every(({ changedLinks }) => changedLinks.size > 0)).toBe(true);
      expect(linkStatesChanged).toBeGreaterThanOrEqual(50);
      expect(touchesCountedEquipment).toBeGreaterThanOrEqual(40);
      expect(withShared).toBeGreaterThanOrEqual(50);
      // Since Req 9.37 the other members of a group entity are no inputs of a Component or an
      // entity with Equipment, so a Link that is a member of a group entity reaches no Equipment
      // item either (Req 4.15).
      expect(sharedReachesEquipment).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});
