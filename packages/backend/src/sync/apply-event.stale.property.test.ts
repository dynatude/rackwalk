// Feature: hall-model, Property 27: Stale events are discarded (monotonicity).
// For all displayed states and Change_Events, a Change_Event whose provider timestamp or sequence
// number is not newer than the displayed state of the entity, Component, or Link it concerns
// leaves that state unchanged.
//
// **Validates: Requirements 5.3**
//
// Each case draws one `arbChangeEventSequence` case, with provider orders on the timestamp or the
// sequence-number basis. The displayed state is the state after a full refresh of `initial` at the
// baseline order, followed by a random prefix of the delivered steps (Change_Events and read
// results, with their duplicates and the generator's own stale events), so it holds items that
// Change_Events changed, added, and removed, with the relationships, memberships, and reverse index
// that those steps left. The case then draws Change_Events for keys whose order the state records,
// each with an order equal to or older than the recorded one:
// - for a key that the state holds, a values event (a renamed item with a `fault` status) or a
//   removal;
// - for a key that the state no longer holds, removed by the full refresh's cascade or by a
//   Change_Event at an order newer than the baseline, a values event that would bring the item back
//   or a removal.
// Some of those orders are newer than the full refresh but not newer than the item, and some equal
// the recorded order, which is not newer. The events are applied one after another, at a later
// time than the displayed state was computed, so a recomputation would move the Health_Signals past
// the Staleness_Threshold. After each event, the whole state (the Inventory with every item,
// membership, and `pairAssociations`, the reverse index, the Layout, the Health_States, the
// recorded orders, the flags, the Cloud_Connection_Status, and the problems) equals the displayed
// state, no removed key is held again, and the displayed state itself is not changed in place.
import {
  type ChangeEvent,
  type Component,
  type Entity,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  type PairAssociations,
  type ProviderId,
  type ProviderOrder,
  type RawHealthSignal,
  type RawItem,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
  type SyncStep,
} from "../../test/support/arb/change-events.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyChangeEvent, applyReadResult } from "./apply-event.js";
import { applyRefresh } from "./apply-refresh.js";
import { createWorldState, type WorldState } from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const REFRESH_INTERVAL = 30_000;

/** Where a stale event's key comes from: the held items, or the recorded keys that are not held. */
type Pool = "existing" | "removed";

interface StalePick {
  readonly pool: Pool;
  readonly pick: number;
  /** How much older than the recorded order the event is; 0 gives an equal order. */
  readonly delta: number;
  readonly change: "values" | "removal";
}

interface StaleCase {
  readonly sequence: ChangeEventSequenceCase;
  /** The number of delivered steps applied after the full refresh. */
  readonly prefix: number;
  readonly picks: readonly StalePick[];
}

const arbStalePick: fc.Arbitrary<StalePick> = fc.record({
  pool: fc.constantFrom<Pool>("existing", "removed"),
  pick: fc.nat({ max: 1_000_000 }),
  delta: fc.oneof(
    { arbitrary: fc.constant(0), weight: 2 },
    { arbitrary: fc.integer({ min: 1, max: 3 }), weight: 2 },
    { arbitrary: fc.integer({ min: 4, max: 2_000_000 }), weight: 1 },
  ),
  change: fc.constantFrom<StalePick["change"]>("values", "removal"),
});

const arbStaleCase: fc.Arbitrary<StaleCase> = arbChangeEventSequence({ maxMutations: 10 }).chain(
  (sequence) =>
    fc.record({
      sequence: fc.constant(sequence),
      prefix: fc.nat({ max: sequence.steps.length }),
      picks: fc.array(arbStalePick, { minLength: 1, maxLength: 5 }),
    }),
);

// ---------------------------------------------------------------------------------------------
// The displayed state
// ---------------------------------------------------------------------------------------------

/** The latest receipt stamp of the Inventory, so that no Health_Signal is stale at that time. */
function latestStamp(inventory: Inventory): number {
  let latest = 0;
  for (const item of [...inventory.entities, ...inventory.components, ...inventory.links]) {
    for (const { reportedAt } of item.healthSignals) {
      latest = Math.max(latest, reportedAt);
    }
  }
  return latest;
}

function applyStep(state: WorldState, step: SyncStep, now: number): WorldState {
  return "change" in step.event
    ? applyChangeEvent(state, step.event, now)
    : applyReadResult(state, step.event, now);
}

/**
 * The state after a full refresh of `initial` at the baseline order and the first `prefix`
 * delivered steps, with every feature of the registry in the Capability_Set (Req 9.10).
 */
function displayedOf({ sequence, prefix }: StaleCase, now: number): WorldState {
  const { registry, connectionId } = sequence;
  const empty = createWorldState({
    connectionId,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinition: null,
      configuredRules: [],
    },
    capabilitySet: registry.features.map(({ id }) => id),
    refreshInterval: REFRESH_INTERVAL,
  });
  let state = applyRefresh(
    empty,
    {
      inventory: sequence.initial,
      order: { basis: sequence.orderBasis, value: sequence.baselineOrder },
    },
    now,
  );
  for (const step of sequence.steps.slice(0, prefix)) {
    state = applyStep(state, step, now);
  }
  return state;
}

/** Every key that the Inventory holds. */
function heldKeys(inventory: Inventory): Set<ItemKey> {
  return new Set<ItemKey>([
    ...inventory.entities.map(({ key }) => key),
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ]);
}

/**
 * Everything that the WorldState holds apart from its fixed settings, copied deeply, so that a
 * later comparison also catches a change made in place.
 */
function snapshotOf(state: WorldState): unknown {
  const { settings: _settings, ...rest } = state;
  return structuredClone(rest);
}

// ---------------------------------------------------------------------------------------------
// Raw values for the stale events
// ---------------------------------------------------------------------------------------------

/** The provider identifier of every key that the sequence reports, initially or by an event. */
function providerIdsOf(sequence: ChangeEventSequenceCase): Map<ItemKey, ProviderId> {
  const ids = new Map<ItemKey, ProviderId>();
  const { initial } = sequence;
  for (const item of [...initial.entities, ...initial.components, ...initial.links]) {
    ids.set(item.key, item.providerId);
  }
  for (const { event } of sequence.canonical) {
    // A values event or a found read result.
    if ("item" in event) {
      ids.set(event.key, event.item.providerId);
    }
  }
  return ids;
}

type Pid = (key: ItemKey) => ProviderId;

function rawPairs(
  pairs: PairAssociations | undefined,
  pid: Pid,
): Record<KindName, ProviderId[]> | undefined {
  if (pairs === undefined) {
    return undefined;
  }
  const out: Record<KindName, ProviderId[]> = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    out[kind as KindName] = keys.map(pid);
  }
  return out;
}

const signalsOf = (item: Entity | Component | Link): RawHealthSignal[] =>
  item.healthSignals.map(({ name, value }) => ({ name, value }));

function rawEntity(item: Entity, pid: Pid): RawItem {
  const pairs = rawPairs(item.pairAssociations, pid);
  return {
    category: "entity",
    providerId: item.providerId,
    kind: item.kind,
    name: item.name,
    region: item.region,
    ...(item.availabilityZone !== undefined ? { availabilityZone: item.availabilityZone } : {}),
    healthSignals: signalsOf(item),
    fields: item.fields,
    ...(item.groupEntities !== undefined ? { groupEntities: item.groupEntities.map(pid) } : {}),
    ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
  };
}

function rawComponent(item: Component, pid: Pid): RawItem {
  const pairs = rawPairs(item.pairAssociations, pid);
  return {
    category: "component",
    providerId: item.providerId,
    kind: item.kind,
    name: item.name,
    entityProviderId: pid(item.entityKey),
    healthSignals: signalsOf(item),
    fields: item.fields,
    groupEntities: item.groupEntities.map(pid),
    ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
  };
}

function rawLink(item: Link, pid: Pid): RawItem {
  return {
    category: "link",
    providerId: item.providerId,
    kind: item.kind,
    endpoints: [pid(item.endpoints[0]), pid(item.endpoints[1])],
    healthSignals: signalsOf(item),
    fields: item.fields,
    ...(item.groupEntities !== undefined ? { groupEntities: item.groupEntities.map(pid) } : {}),
  };
}

/** The raw values of each item that the Inventory holds, by key. */
function rawItemsOf(inventory: Inventory, pid: Pid): Map<ItemKey, RawItem> {
  const raws = new Map<ItemKey, RawItem>();
  for (const item of inventory.entities) {
    raws.set(item.key, rawEntity(item, pid));
  }
  for (const item of inventory.components) {
    raws.set(item.key, rawComponent(item, pid));
  }
  for (const item of inventory.links) {
    raws.set(item.key, rawLink(item, pid));
  }
  return raws;
}

const FAULT: RawHealthSignal[] = [{ name: STATUS_SIGNAL, value: "fault" }];

/** Values that differ from the item's: renamed where the item has a name, and with a `fault` status. */
function changedValues(raw: RawItem): RawItem {
  switch (raw.category) {
    case "entity":
    case "component":
      return { ...raw, name: `${raw.name}~stale`, healthSignals: FAULT };
    case "link":
      return { ...raw, healthSignals: FAULT };
    case "fallback-resource":
      return raw;
  }
}

// ---------------------------------------------------------------------------------------------
// The stale events
// ---------------------------------------------------------------------------------------------

interface StaleEvent {
  readonly event: ChangeEvent;
  /** The order recorded for the event's key in the displayed state. */
  readonly recorded: ProviderOrder;
  readonly held: boolean;
  readonly labels: readonly string[];
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The Change_Events of the picks, each not newer than the order recorded for its key. */
function staleEventsOf(c: StaleCase, state: WorldState): StaleEvent[] {
  const { sequence } = c;
  const ids = providerIdsOf(sequence);
  const pid: Pid = (key) => {
    const id = ids.get(key);
    if (id === undefined) {
      throw new Error(`no provider identifier for ${key}`);
    }
    return id;
  };
  // The values of a key that the state no longer holds: its last reported values in the sequence.
  const reported = rawItemsOf(sequence.initial, pid);
  for (const { event } of sequence.canonical) {
    if ("item" in event) {
      reported.set(event.key, event.item);
    }
  }
  const current = rawItemsOf(state.inventory, pid);

  const held = heldKeys(state.inventory);
  const pools: Record<Pool, ItemKey[]> = {
    existing: [...held].sort(compareCodeUnits),
    removed: [...state.lastApplied.keys()].filter((key) => !held.has(key)).sort(compareCodeUnits),
  };
  const events: StaleEvent[] = [];
  for (const pick of c.picks) {
    const pool: Pool =
      pools[pick.pool].length > 0 ? pick.pool : pick.pool === "existing" ? "removed" : "existing";
    const keys = pools[pool];
    const key = keys[pick.pick % Math.max(keys.length, 1)];
    if (key === undefined) {
      continue;
    }
    const recorded = state.lastApplied.get(key);
    if (recorded === undefined) {
      throw new Error(`the displayed state holds ${key} without a recorded order`);
    }
    const order: ProviderOrder = {
      basis: sequence.orderBasis,
      value: recorded.value - Math.min(pick.delta, recorded.value),
    };
    const isHeld = pool === "existing";
    const raw = isHeld ? current.get(key) : reported.get(key);
    const change = raw === undefined ? "removal" : pick.change;
    const event: ChangeEvent =
      change === "values" && raw !== undefined
        ? { change: "values", key, order, item: changedValues(raw) }
        : { change: "removal", key, order };

    const labels = [
      sequence.orderBasis,
      order.value === recorded.value ? "equal-order" : "older-order",
      change,
      isHeld ? "existing-key" : "removed-key",
    ];
    if (order.value > sequence.baselineOrder) {
      labels.push("newer-than-refresh");
    }
    if (isHeld && recorded.value > sequence.baselineOrder) {
      labels.push("existing-changed-by-event");
    }
    if (!isHeld && recorded.value > sequence.baselineOrder) {
      labels.push("removed-at-newer-order");
    }
    if (!isHeld && change === "values") {
      labels.push("resurrection-attempt");
    }
    events.push({ event, recorded, held: isHeld, labels });
  }
  return events;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each case maps the Layout and computes the Health_States once per applied step, and `npm test`
 * runs every test file in parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 27: Stale events are discarded (monotonicity)", () => {
  it(
    "leaves the whole displayed state unchanged for every Change_Event that is not newer than its item",
    () => {
      fc.assert(
        fc.property(arbStaleCase, (c) => {
          const now = latestStamp(c.sequence.initial);
          const displayed = displayedOf(c, now);
          const before = snapshotOf(displayed);
          const later = now + 4 * REFRESH_INTERVAL;

          let state = displayed;
          for (const { event, recorded, held } of staleEventsOf(c, displayed)) {
            // The event is not newer than the displayed state of its item.
            expect(event.order.basis).toBe(recorded.basis);
            expect(event.order.value).toBeLessThanOrEqual(recorded.value);

            state = applyChangeEvent(state, event, later);
            expect(snapshotOf(state)).toEqual(before);
            expect(state.settings).toBe(displayed.settings);
            if (!held) {
              // A stale event does not bring back an item removed at a newer order.
              expect(heldKeys(state.inventory).has(event.key)).toBe(false);
            }
          }
          // Nothing was changed in place.
          expect(snapshotOf(displayed)).toEqual(before);
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates equal and older orders, values and removals, held and removed keys, on both bases",
    () => {
      const cases = fc.sample(arbStaleCase, { numRuns: 200, seed: 27_027 });
      const seen = new Set<string>();
      for (const c of cases) {
        const displayed = displayedOf(c, latestStamp(c.sequence.initial));
        if (c.prefix > 0) {
          seen.add("prefix-applied");
        }
        for (const { labels } of staleEventsOf(c, displayed)) {
          for (const label of labels) {
            seen.add(label);
          }
        }
      }
      for (const label of [
        "prefix-applied",
        "timestamp",
        "sequence",
        "equal-order",
        "older-order",
        "values",
        "removal",
        "existing-key",
        "removed-key",
        "newer-than-refresh",
        "existing-changed-by-event",
        "removed-at-newer-order",
        "resurrection-attempt",
      ]) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
