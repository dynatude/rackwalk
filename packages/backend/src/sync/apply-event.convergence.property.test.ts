// Feature: hall-model, Property 26: State_Sync convergence.
// For all displayed states and sequences of Change_Events and on-request read results, the state
// after applying the sequence equals the state produced by a full refresh taken after the last
// event, where a not-found read result and an element removal are treated as removals and added,
// changed, and removed relationships are applied. The equality covers memberships and pair
// Association_Kind relationships, including pair relationships whose two ends lie in different
// Data_Halls.
//
// **Validates: Requirements 5.5, 5.6, 8.16, 8.17, 8.18**
//
// Each case is one `arbChangeEventSequence` case: a Cloud_Connection's Inventory (`initial`), the
// delivered steps (the canonical events of the generated mutations with duplicates and stale
// events, shuffled, each a Change_Event or a found or not-found read result), and the Inventory
// after every mutation (`final`). The state under test starts from a full refresh of `initial` at
// the baseline order and applies every step through `applyChangeEvent` or `applyReadResult`.
//
// The oracle is `applyRefresh` with `final`, at a provider order newer than every step: the full
// refresh taken after the last event. It is applied twice:
// - to a WorldState before any refresh, so that nothing of the event path reaches it. The event
//   state then holds the same provider-reported values of every entity, Component, and Link, the
//   same memberships and `pairAssociations` (the Hosting_Association among them, and relationships
//   across Data_Halls), the same reverse index, and the same Health_State with its reason of every
//   entity, Component, Link, and Equipment item (Req 5.5, 5.6). The Layout is not compared here:
//   the event path maps each step with the Layout before it as the Previous_Layout (Req 3.12), so
//   Rack_Slots and empty Racks depend on the steps, which a first mapping of `final` cannot know.
// - to the event state itself, as the running backend would apply it. The refresh then changes
//   nothing: the same items and relationships, the same reverse index, the same Layout, and the
//   same Health_State of every item, Equipment item, Rack, Row, and Data_Hall. The one exception is
//   the `hostsAbsent` flag, which only a full refresh sets (Req 3.35; design choice 5): where the
//   steps removed every Host, the refresh drops the empty Host_Racks, so for those cases the Rack
//   and Row identifiers and their Health_States are left out and each Equipment item's Rack_Kind,
//   Rack_Slots, Data_Hall, and Availability_Zone are compared instead.
//
// Receipt stamps are ignored: every Health_Signal of `initial` and `final` is restamped with the
// one computation time that every step uses, so no Health_State depends on when a value arrived,
// and the value comparison leaves `reportedAt` out. Sets are compared without their order:
// `final` gets its `pairAssociations` and memberships sorted as `normalize` gives a full read, and
// the comparison sorts every set again.
//
// The generator never produces a Component or Link value delivered before its entity or its
// Components: its mutations change and add entities only (an added entity has no Components) and
// remove entities and Components, so every Component and Link value in a sequence is part of the
// initial full refresh. The reducers skip such a value and only the next full refresh restores it
// (task 9.3), which this property therefore does not exercise.
import {
  type CapabilitySet,
  type ChangeEvent,
  type Component,
  type ConnectionId,
  type Entity,
  type HealthEntry,
  type Inventory,
  type ItemKey,
  isHost,
  type Layout,
  type Link,
  type PairAssociations,
  type ProviderOrder,
  type ReadResult,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
  type StepLabel,
} from "../../test/support/arb/change-events.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import type { HealthResult } from "../health/compute-health.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyChangeEvent, applyReadResult } from "./apply-event.js";
import { applyRefresh } from "./apply-refresh.js";
import {
  buildReverseIndex,
  createWorldState,
  type ReverseIndex,
  type WorldState,
} from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------------------------

const REFRESH_INTERVAL = 30_000;
/** The one computation time of every step and refresh, and the stamp of every Health_Signal. */
const NOW = 1_950_000_000_000;

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function worldWith(
  registry: ExtensionRegistry,
  capabilitySet: CapabilitySet,
  connectionId: ConnectionId,
): WorldState {
  return createWorldState({
    connectionId,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinition: null,
      configuredRules: [],
    },
    capabilitySet,
    refreshInterval: REFRESH_INTERVAL,
  });
}

function sortedPairs(pairs: PairAssociations): PairAssociations {
  const out: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    out[kind as keyof PairAssociations] = [...keys].sort(compareCodeUnits);
  }
  return out;
}

/**
 * The Inventory with every Health_Signal stamped at `NOW` and, with `sortSets`, every membership
 * and pair relationship set sorted, as `normalize` gives a full read.
 */
function restamped(inventory: Inventory, sortSets: boolean): Inventory {
  const stamp = (item: Entity | Component | Link) =>
    item.healthSignals.map((signal) => ({ ...signal, reportedAt: NOW }));
  const sorted = <K extends ItemKey>(keys: readonly K[]): K[] =>
    sortSets ? [...keys].sort(compareCodeUnits) : [...keys];
  const holder = <T extends Entity | Component>(item: T): T => {
    const next: T = { ...item, healthSignals: stamp(item) };
    if (sortSets && item.pairAssociations !== undefined) {
      next.pairAssociations = sortedPairs(item.pairAssociations);
    }
    return next;
  };
  return {
    ...inventory,
    entities: inventory.entities.map((item) => {
      const next = holder(item);
      if (item.groupEntities !== undefined) {
        next.groupEntities = sorted(item.groupEntities);
      }
      return next;
    }),
    components: inventory.components.map((item) => ({
      ...holder(item),
      groupEntities: sorted(item.groupEntities),
    })),
    links: inventory.links.map((item) => {
      const next: Link = { ...item, healthSignals: stamp(item) };
      if (item.groupEntities !== undefined) {
        next.groupEntities = sorted(item.groupEntities);
      }
      return next;
    }),
  };
}

interface Run {
  /** The state after the initial full refresh and every delivered step. */
  readonly events: WorldState;
  /** The full refresh of `final` applied to a WorldState before any refresh. */
  readonly fresh: WorldState;
  /** The full refresh of `final` applied to the event state. */
  readonly refreshed: WorldState;
}

function run(sequence: ChangeEventSequenceCase): Run {
  const at = (value: number): ProviderOrder => ({ basis: sequence.orderBasis, value });
  const world = (): WorldState =>
    worldWith(sequence.registry, sequence.capabilitySet, sequence.connectionId);

  let events = applyRefresh(
    world(),
    { inventory: restamped(sequence.initial, false), order: at(sequence.baselineOrder) },
    NOW,
  );
  for (const step of sequence.steps) {
    events =
      step.via === "change-event"
        ? applyChangeEvent(events, step.event as ChangeEvent, NOW)
        : applyReadResult(events, step.event as ReadResult, NOW);
  }

  // The full refresh taken after the last event: newer than every step.
  const last = Math.max(
    sequence.baselineOrder,
    ...sequence.steps.map(({ event }) => event.order.value),
  );
  const refresh = { inventory: restamped(sequence.final, true), order: at(last + 1) };
  return {
    events,
    fresh: applyRefresh(world(), refresh, NOW),
    refreshed: applyRefresh(events, refresh, NOW),
  };
}

// ---------------------------------------------------------------------------------------------
// Comparable views
// ---------------------------------------------------------------------------------------------

function byKey<T extends { readonly key: ItemKey }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => compareCodeUnits(a.key, b.key));
}

function byFirst<T extends readonly [string, ...unknown[]]>(entries: Iterable<T>): T[] {
  return [...entries].sort((a, b) => compareCodeUnits(a[0], b[0]));
}

/** The provider-reported values and relationships of an Inventory, without receipt stamps. */
function reported(inventory: Inventory): unknown {
  const groups = (keys: readonly string[] | undefined) =>
    keys === undefined || keys.length === 0 ? undefined : [...keys].sort(compareCodeUnits);
  const pairs = (value: PairAssociations | undefined) => {
    const sorted = byFirst(
      Object.entries(value ?? {})
        .filter(([, keys]) => keys.length > 0)
        .map(([kind, keys]) => [kind, [...keys].sort(compareCodeUnits)] as const),
    );
    return sorted.length === 0 ? undefined : sorted;
  };
  const signals = (item: Entity | Component | Link) =>
    item.healthSignals.map(({ name, value }) => ({ name, value }));
  return {
    regions: [...inventory.regions.map(({ name }) => name)].sort(compareCodeUnits),
    availabilityZones: inventory.availabilityZones
      .map(({ region, name }) => `${region}\u0000${name}`)
      .sort(compareCodeUnits),
    entities: byKey(inventory.entities).map((item) => ({
      ...item,
      healthSignals: signals(item),
      groupEntities: groups(item.groupEntities),
      pairAssociations: pairs(item.pairAssociations),
    })),
    components: byKey(inventory.components).map((item) => ({
      ...item,
      healthSignals: signals(item),
      groupEntities: groups(item.groupEntities),
      pairAssociations: pairs(item.pairAssociations),
    })),
    links: byKey(inventory.links).map((item) => ({
      ...item,
      healthSignals: signals(item),
      groupEntities: groups(item.groupEntities),
    })),
  };
}

/** The reverse index as sorted entries. */
function indexEntries(index: ReverseIndex): unknown {
  return byFirst(
    [...index].map(
      ([key, kinds]) =>
        [
          key,
          byFirst(
            [...kinds].map(
              ([kind, holders]) => [kind, [...holders].sort(compareCodeUnits)] as const,
            ),
          ),
        ] as const,
    ),
  );
}

function healthEntries(map: ReadonlyMap<string, HealthEntry>): unknown {
  return byFirst([...map]);
}

/** The Health_States of every entity, Component, Link, and Equipment item. */
function itemHealth(health: HealthResult): unknown {
  return {
    items: healthEntries(health.items),
    equipment: healthEntries(health.equipment),
    unmatched: health.unmatched,
  };
}

/** Every Health_State, of the Racks, Rows, and Data_Halls too. */
function allHealth(health: HealthResult): unknown {
  return {
    ...(itemHealth(health) as object),
    racks: healthEntries(health.racks),
    rows: healthEntries(health.rows),
    dataHalls: healthEntries(health.dataHalls),
  };
}

/** Each Equipment item's Data_Hall, Availability_Zone, Rack_Kind, and Rack_Slots, by its entity. */
function equipmentPlaces(layout: Layout): unknown {
  const places: [string, unknown][] = [];
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      for (const rack of row.racks) {
        for (const placement of rack.placements) {
          places.push([
            placement.entityKey,
            {
              dataHall: hall.id,
              availabilityZone: row.availabilityZone,
              rackKind: rack.rackKind,
              slotCount: rack.slotCount,
              ...placement,
            },
          ]);
        }
      }
    }
  }
  return byFirst(places);
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each case applies up to about twenty steps, each of which maps the Layout and computes the
 * Health_States, and `npm test` runs every test file in parallel, past Vitest's default of 5
 * seconds.
 */
const TEST_TIMEOUT_MS = 120_000;

/** Whether some holder of the Inventory names an entity of another Region (Data_Hall). */
function holdsCrossHallPair(inventory: Inventory): boolean {
  const regionOf = new Map<ItemKey, string>(inventory.entities.map((e) => [e.key, e.region]));
  for (const holder of inventory.entities) {
    for (const keys of Object.values(holder.pairAssociations ?? {})) {
      for (const key of keys) {
        const region = regionOf.get(key);
        if (region !== undefined && region !== holder.region) {
          return true;
        }
      }
    }
  }
  return false;
}

describe("Feature: hall-model, Property 26: State_Sync convergence", () => {
  it(
    "reaches, after any delivered sequence of Change_Events and read results, the state of a full refresh taken after the last event",
    () => {
      fc.assert(
        fc.property(arbChangeEventSequence(), (sequence) => {
          const { events, fresh, refreshed } = run(sequence);

          // Against a full refresh with nothing of the event path (Req 5.5, 5.6, 8.18).
          expect(reported(events.inventory)).toEqual(reported(fresh.inventory));
          expect(reported(events.inventory)).toEqual(reported(sequence.final));
          expect(indexEntries(events.reverseIndex)).toEqual(indexEntries(fresh.reverseIndex));
          expect(indexEntries(events.reverseIndex)).toEqual(
            indexEntries(buildReverseIndex(events.inventory)),
          );
          expect(itemHealth(events.health)).toEqual(itemHealth(fresh.health));

          // The same refresh applied to the event state changes nothing.
          expect(reported(refreshed.inventory)).toEqual(reported(events.inventory));
          expect(indexEntries(refreshed.reverseIndex)).toEqual(indexEntries(events.reverseIndex));
          if (refreshed.hostsAbsent === events.hostsAbsent) {
            expect(refreshed.layout).toEqual(events.layout);
            expect(allHealth(refreshed.health)).toEqual(allHealth(events.health));
          } else {
            // Only a full refresh sets `hostsAbsent` and drops the empty Host_Racks (Req 3.35).
            expect(events.inventory.entities.some(isHost)).toBe(false);
            expect(equipmentPlaces(refreshed.layout)).toEqual(equipmentPlaces(events.layout));
            expect(itemHealth(refreshed.health)).toEqual(itemHealth(events.health));
          }
        }),
        { numRuns: 150 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates shuffled orderings, duplicates, stale events, removals, not-found results, and pair relationships across Data_Halls",
    () => {
      const sequences = fc.sample(arbChangeEventSequence(), { numRuns: 200, seed: 26_026 });
      const seen = new Set<string>();
      for (const sequence of sequences) {
        for (const step of sequence.steps) {
          for (const label of step.labels) {
            seen.add(label);
          }
          if (step.via === "read-result" && (step.event as ReadResult).result === "found") {
            seen.add("found-read");
          }
        }
        const positions = sequence.canonical.map((step) => sequence.steps.indexOf(step));
        if (
          positions.some((position, index) => index > 0 && position < (positions[index - 1] ?? 0))
        ) {
          seen.add("shuffled");
        }
        if (holdsCrossHallPair(sequence.final)) {
          seen.add("cross-hall-pair-in-final");
        }
      }
      const required: (StepLabel | "found-read" | "shuffled" | "cross-hall-pair-in-final")[] = [
        "shuffled",
        "duplicate",
        "stale",
        "entity-values",
        "entity-added",
        "entity-removal",
        "component-removal",
        "holder-removal",
        "other-end-removal",
        "host-removal-drops-hosting",
        "pair-added",
        "pair-removed",
        "pair-retargeted",
        "hosting-association-change",
        "not-found-read",
        "not-found-read-absent",
        "found-read",
        "cross-hall-pair",
        "cross-hall-pair-in-final",
      ];
      for (const label of required) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
