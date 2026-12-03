// Feature: hall-model, Property 35: State_Sync scoping projection.
// For all sets of changes and any Rackwalk_Client's set of open Data_Halls, the State_Sync updates
// the client receives are exactly: every change to the Layout and state of each open Data_Hall;
// every change to the Data_Hall list; and, for Data_Halls the client does not have open, only
// changes to the Data_Hall's Health_State and changes of an Equipment item of any Equipment_Kind to
// Critical (each carried with the Equipment_Kind, the entity name, the Data_Hall, the Rack, and the
// reason).
//
// **Validates: Requirements 8.12, 8.13, 8.14**
//
// Each case is a pair of WorldStates of one Cloud_Connection, `prev` and `next`, and a set of open
// Data_Halls. The states come from one `arbChangeEventSequence` case: `prev` is the state after a
// full refresh of `initial`, or the state before any refresh; `next` is the state after a later
// full refresh of `final`, or of an empty Inventory. Before that refresh, `final` can have the
// `status` Health_Signals of its items rewritten, so that Health_States change and Equipment turns
// Critical, and can lose every item of one Region, so that a Data_Hall is removed. `next` can also
// carry a renamed Cloud_Connection, a changed Cloud_Connection_Status, or a later computation time
// past the Staleness_Threshold, and WorldSettings whose `layoutDefinitions` set, for some of its
// Data_Halls, another allowed Racks_Per_Row, an out-of-range one, or none, recomputed through
// `recompute`, so that updates hold `racks-per-row` changes for open and for closed Data_Halls.
// The open set is none, all, or some of the Data_Halls of the two
// states, and can hold Data_Halls that neither state holds, of the same and of another
// Cloud_Connection.
//
// The update is `diff(prev, next)`, and the client receives `projectUpdate(update, open, view)`
// for the `administrator` view, whose projection does not redact (Property 10 covers the `member`
// view). The
// oracle builds the expected projection from the two states, not from the update, except for the
// `hall` part of each open Data_Hall, which the client receives whole as `diff` gives it:
// - the `data-hall-list` part: the Data_Halls that `next` adds or removes and those whose summary
//   (Region name, Cloud_Connection name, Health_State) changed, in identifier order (Req 8.12);
// - for each Data_Hall in identifier order: the whole `hall` part of an open Data_Hall; for a
//   Data_Hall that is not open and that `next` holds, a part with only the Data_Hall's new
//   Health_State, where it changed or the Data_Hall is new, without relationships (Req 8.13);
// - one `critical-equipment` part for each Equipment item that is Critical in `next` and was not in
//   `prev`, whether its Data_Hall is open or not, with the Equipment_Kind, the entity name, the
//   Data_Hall, the Rack, and the reason of `next` (Req 8.13, 8.14).
// Every run also checks that a client with every Data_Hall open receives the update whole, that
// the `hall` part of an open Data_Hall whose Health_State changed carries the change, that a
// `racks-per-row` change reaches the client only in the `hall` part of an open Data_Hall, and that
// projecting leaves the update unchanged.
import {
  type Component,
  type ConnectionId,
  type DataHallId,
  type DataHallListPart,
  type DataHallSummary,
  type Entity,
  type HallPart,
  type HealthEntry,
  type HealthSignal,
  type Inventory,
  type ItemKey,
  type KindName,
  type LayoutDefinition,
  type Link,
  type PairAssociations,
  STATUS_SIGNAL,
  type StateSyncPart,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
} from "../../test/support/arb/change-events.js";
import { placementsIn } from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyRefresh } from "./apply-refresh.js";
import { diff } from "./diff.js";
import { projectUpdate } from "./project.js";
import { createWorldState, emptyInventory, recompute, type WorldState } from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const REFRESH_INTERVAL = 30_000;
const STATUSES = ["ok", "warning", "fault"] as const;
const ABSENT_REGION = "region-that-no-state-holds";
const OTHER_CONNECTION = "conn-elsewhere" as ConnectionId;

type Foreign = "absent-region" | "other-connection";

interface ScopingPlan {
  readonly sequence: ChangeEventSequenceCase;
  /** `prev`: the state after a full refresh of `initial`, or the state before any refresh. */
  readonly start: "initial" | "empty";
  /** What the second full refresh reports: `final` (rewritten), or nothing. */
  readonly end: "final" | "nothing";
  /** The choices of the `status` rewrites of `final`; empty rewrites nothing. */
  readonly statusTape: readonly number[];
  /** The choice of the Region of `final` whose items the second refresh leaves out, or null. */
  readonly dropRegion: number | null;
  readonly rename: boolean;
  readonly statusChange: boolean;
  /** Compute `next` past the Staleness_Threshold (Req 4.9). */
  readonly stale: boolean;
  readonly openMode: "none" | "all" | "some";
  readonly openMask: readonly boolean[];
  readonly foreign: readonly Foreign[];
  /**
   * The Racks_Per_Row that a Layout_Definition of `next` sets for each Data_Hall of `next`, by
   * the hall's index modulo the length: none (no Layout_Definition), an allowed value, or an
   * out-of-range one; empty leaves `next` without Layout_Definitions.
   */
  readonly racksPerRowTape: readonly RacksPerRowChoice[];
}

type RacksPerRowChoice =
  | { readonly set: "none" }
  | { readonly set: "value"; readonly value: number };

const arbRacksPerRowChoice: fc.Arbitrary<RacksPerRowChoice> = fc.oneof(
  { arbitrary: fc.constant<RacksPerRowChoice>({ set: "none" }), weight: 2 },
  {
    arbitrary: fc.integer({ min: 1, max: 50 }).map((value) => ({ set: "value", value }) as const),
    weight: 3,
  },
  {
    arbitrary: fc
      .constantFrom(0, -3, 51, 200, 2.5)
      .map((value) => ({ set: "value", value }) as const),
    weight: 1,
  },
);

function weighted<T>(...options: readonly [T, number][]): fc.Arbitrary<T> {
  return fc.oneof(...options.map(([value, weight]) => ({ arbitrary: fc.constant(value), weight })));
}

const arbScopingPlan: fc.Arbitrary<ScopingPlan> = fc.record({
  sequence: arbChangeEventSequence({ maxMutations: 8 }),
  start: weighted<ScopingPlan["start"]>(["initial", 4], ["empty", 1]),
  end: weighted<ScopingPlan["end"]>(["final", 9], ["nothing", 1]),
  statusTape: fc.array(fc.nat({ max: 0xffff }), { maxLength: 48 }),
  dropRegion: fc.oneof(
    { arbitrary: fc.constant(null), weight: 3 },
    { arbitrary: fc.nat({ max: 1_000 }), weight: 1 },
  ),
  rename: weighted([false, 4], [true, 1]),
  statusChange: weighted([false, 3], [true, 1]),
  stale: weighted([false, 6], [true, 1]),
  openMode: weighted<ScopingPlan["openMode"]>(["some", 4], ["none", 1], ["all", 1]),
  openMask: fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
  foreign: fc.subarray<Foreign>(["absent-region", "other-connection"]),
  racksPerRowTape: fc.oneof(
    { arbitrary: fc.constant<RacksPerRowChoice[]>([]), weight: 1 },
    { arbitrary: fc.array(arbRacksPerRowChoice, { minLength: 1, maxLength: 4 }), weight: 2 },
  ),
});

// ---------------------------------------------------------------------------------------------
// The states
// ---------------------------------------------------------------------------------------------

/** The items with each string `status` Health_Signal rewritten where the tape says so. */
function withStatuses(inventory: Inventory, tape: readonly number[]): Inventory {
  if (tape.length === 0) {
    return inventory;
  }
  let position = 0;
  const rewrite = (signals: readonly HealthSignal[]): HealthSignal[] =>
    signals.map((signal) => {
      if (signal.name !== STATUS_SIGNAL || typeof signal.value !== "string") {
        return signal;
      }
      const choice = tape[position % tape.length] ?? 0;
      position += 1;
      return choice % 2 === 0
        ? signal
        : { ...signal, value: STATUSES[(choice >> 1) % STATUSES.length] as string };
    });
  return {
    ...inventory,
    entities: inventory.entities.map((entity) => ({
      ...entity,
      healthSignals: rewrite(entity.healthSignals),
    })),
    components: inventory.components.map((component) => ({
      ...component,
      healthSignals: rewrite(component.healthSignals),
    })),
    links: inventory.links.map((link) => ({ ...link, healthSignals: rewrite(link.healthSignals) })),
  };
}

function withoutKeys(pairs: PairAssociations, removed: ReadonlySet<ItemKey>): PairAssociations {
  const kept: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    const others = keys.filter((key) => !removed.has(key));
    if (others.length > 0) {
      kept[kind as KindName] = others;
    }
  }
  return kept;
}

function withoutReferences<T extends Entity | Component>(
  holder: T,
  removed: ReadonlySet<ItemKey>,
): T {
  const result: T = { ...holder };
  if (holder.groupEntities !== undefined) {
    result.groupEntities = holder.groupEntities.filter((key) => !removed.has(key));
  }
  if (holder.pairAssociations !== undefined) {
    const pairs = withoutKeys(holder.pairAssociations, removed);
    if (Object.keys(pairs).length > 0) {
      result.pairAssociations = pairs;
    } else {
      delete result.pairAssociations;
    }
  }
  return result;
}

/**
 * The Inventory without one Region and every item in it, and without every reference to those
 * items, so it stays a normalized Inventory; unchanged where `choice` is null.
 */
function withoutRegion(inventory: Inventory, choice: number | null): Inventory {
  const regions = [...new Set(inventory.entities.map(({ region }) => region))].sort();
  if (choice === null || regions.length === 0) {
    return inventory;
  }
  const region = regions[choice % regions.length] as string;
  const removed = new Set<ItemKey>();
  for (const entity of inventory.entities) {
    if (entity.region === region) {
      removed.add(entity.key);
    }
  }
  for (const component of inventory.components) {
    if (removed.has(component.entityKey)) {
      removed.add(component.key);
    }
  }
  for (const link of inventory.links) {
    if (removed.has(link.endpoints[0]) || removed.has(link.endpoints[1])) {
      removed.add(link.key);
    }
  }
  return {
    ...inventory,
    regions: inventory.regions.filter(({ name }) => name !== region),
    availabilityZones: inventory.availabilityZones.filter((zone) => zone.region !== region),
    entities: inventory.entities
      .filter(({ key }) => !removed.has(key))
      .map((entity) => withoutReferences(entity, removed)),
    components: inventory.components
      .filter(({ key }) => !removed.has(key))
      .map((component) => withoutReferences(component, removed)),
    links: inventory.links
      .filter(({ key }) => !removed.has(key))
      .map(
        (link): Link =>
          link.groupEntities === undefined
            ? link
            : { ...link, groupEntities: link.groupEntities.filter((key) => !removed.has(key)) },
      ),
  };
}

/** The latest receipt stamp of the Inventories, so that no Health_Signal is stale at that time. */
function latestStamp(...inventories: readonly Inventory[]): number {
  let latest = 0;
  for (const inventory of inventories) {
    for (const item of [...inventory.entities, ...inventory.components, ...inventory.links]) {
      for (const { reportedAt } of item.healthSignals) {
        latest = Math.max(latest, reportedAt);
      }
    }
  }
  return latest;
}

/**
 * The Layout_Definitions of `next` that set only a Racks_Per_Row, one for each Data_Hall of the
 * state whose choice on the tape is a value; an out-of-range value counts as not set (Req 3.22).
 */
function layoutDefinitionsOf(plan: ScopingPlan, state: WorldState): LayoutDefinition[] {
  const tape = plan.racksPerRowTape;
  if (tape.length === 0) {
    return [];
  }
  const definitions: LayoutDefinition[] = [];
  state.layout.dataHalls.forEach(({ regionName }, index) => {
    const choice = tape[index % tape.length];
    if (choice?.set === "value") {
      definitions.push({
        connectionId: state.connectionId,
        regionName,
        options: { racksPerRow: choice.value },
        rows: [],
        racks: [],
        entries: [],
      });
    }
  });
  return definitions;
}

interface Worlds {
  readonly prev: WorldState;
  readonly next: WorldState;
}

function worldsOf(plan: ScopingPlan): Worlds {
  const { sequence } = plan;
  const { registry, connectionId } = sequence;
  const empty = createWorldState({
    connectionId,
    connectionName: "Scoping lab",
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinitions: [],
      configuredRules: [],
    },
    capabilitySet: sequence.capabilitySet,
    refreshInterval: REFRESH_INTERVAL,
  });
  const now = latestStamp(sequence.initial, sequence.final);
  const order = (offset: number) => ({
    basis: sequence.orderBasis,
    value: sequence.baselineOrder + offset,
  });
  const prev =
    plan.start === "empty"
      ? empty
      : applyRefresh(empty, { inventory: sequence.initial, order: order(0) }, now);
  const reported =
    plan.end === "nothing"
      ? emptyInventory(connectionId)
      : withoutRegion(withStatuses(sequence.final, plan.statusTape), plan.dropRegion);
  const nextTime = plan.stale ? now + 4 * REFRESH_INTERVAL : now;
  let next = applyRefresh(prev, { inventory: reported, order: order(100_000) }, nextTime);
  const definitions = layoutDefinitionsOf(plan, next);
  if (definitions.length > 0) {
    next = recompute(
      { ...next, settings: { ...next.settings, layoutDefinitions: definitions } },
      nextTime,
    );
  }
  if (plan.rename) {
    next = { ...next, connectionName: `${prev.connectionName} (renamed)` };
  }
  if (plan.statusChange) {
    next = {
      ...next,
      connectionStatus: {
        ...next.connectionStatus,
        readRequestsFailing: !next.connectionStatus.readRequestsFailing,
      },
    };
  }
  return { prev, next };
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The identifiers of the Data_Halls of either state, in code-unit order. */
function hallIdsOf({ prev, next }: Worlds): DataHallId[] {
  return [
    ...new Set([...prev.layout.dataHalls, ...next.layout.dataHalls].map(({ id }) => id)),
  ].sort(compareCodeUnits);
}

/**
 * The open Data_Halls of the plan among the Data_Halls of the states, with the foreign ones: a
 * Region that neither state holds, and a Region of the states in another Cloud_Connection.
 */
function openSetOf(plan: ScopingPlan, worlds: Worlds): Set<DataHallId> {
  const ids = hallIdsOf(worlds);
  const region =
    [...worlds.prev.layout.dataHalls, ...worlds.next.layout.dataHalls][0]?.regionName ??
    ABSENT_REGION;
  const open = new Set<DataHallId>();
  ids.forEach((id, index) => {
    if (
      plan.openMode === "all" ||
      (plan.openMode === "some" && plan.openMask[index % plan.openMask.length] === true)
    ) {
      open.add(id);
    }
  });
  for (const foreign of plan.foreign) {
    open.add(
      foreign === "absent-region"
        ? dataHallId(plan.sequence.connectionId, ABSENT_REGION)
        : dataHallId(OTHER_CONNECTION, region),
    );
  }
  return open;
}

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** JSON with sorted keys and without undefined properties, for comparing values. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            compareCodeUnits(a, b),
          ),
        )
      : inner,
  );
}

const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** The Health_State of a Data_Hall that the state holds; every one has one (Req 4.16). */
function hallHealth(state: WorldState, id: DataHallId): HealthEntry {
  const health = state.health.dataHalls.get(id);
  if (health === undefined) {
    throw new Error(`no Health_State for Data_Hall ${id}`);
  }
  return health;
}

/** The Data_Hall list entry of each Data_Hall of the state (Req 8.1). */
function summariesOf(state: WorldState): Map<DataHallId, DataHallSummary> {
  return new Map(
    state.layout.dataHalls.map(({ id, regionName }) => [
      id,
      {
        id,
        regionName,
        connectionId: state.connectionId,
        connectionName: state.connectionName,
        health: hallHealth(state, id).state,
      },
    ]),
  );
}

/** Whether the Health_State of the Data_Hall that `next` holds is new or changed. */
function hallHealthChanged({ prev, next }: Worlds, id: DataHallId): boolean {
  const held = prev.layout.dataHalls.some((hall) => hall.id === id);
  return !held || !same(hallHealth(prev, id), hallHealth(next, id));
}

/** The parts that a client with the open Data_Halls receives, by Property 35. */
function expectedParts(
  worlds: Worlds,
  update: StateSyncUpdate,
  open: ReadonlySet<DataHallId>,
): StateSyncPart[] {
  const { prev, next } = worlds;
  const before = summariesOf(prev);
  const after = summariesOf(next);
  const ids = hallIdsOf(worlds);
  const parts: StateSyncPart[] = [];

  // Every change to the Data_Hall list, whatever is open (Req 8.12).
  const list: DataHallListPart = { kind: "data-hall-list", added: [], removed: [], changed: [] };
  for (const id of ids) {
    const was = before.get(id);
    const is = after.get(id);
    if (is === undefined) {
      list.removed.push(id);
    } else if (was === undefined) {
      list.added.push(is);
    } else if (!same(was, is)) {
      list.changed.push(is);
    }
  }
  if (list.added.length + list.removed.length + list.changed.length > 0) {
    parts.push(list);
  }

  // Every change of an open Data_Hall (Req 8.12); only the Health_State of another (Req 8.13).
  for (const id of ids) {
    if (open.has(id)) {
      const whole = update.parts.find(
        (part): part is HallPart => part.kind === "hall" && part.dataHall === id,
      );
      if (whole !== undefined) {
        parts.push(whole);
      }
    } else if (after.has(id) && hallHealthChanged(worlds, id)) {
      parts.push({
        kind: "hall",
        dataHall: id,
        changes: [{ change: "data-hall-health", health: hallHealth(next, id) }],
        associations: { added: [], removed: [] },
      });
    }
  }

  // Every change of an Equipment item to Critical, open or not, with what Req 8.14 lists.
  const names = new Map(next.inventory.entities.map(({ key, name }) => [key, name]));
  const placed = placementsIn(next.layout).sort(
    (a, b) =>
      compareCodeUnits(a.dataHall.id, b.dataHall.id) ||
      compareCodeUnits(a.placement.entityKey, b.placement.entityKey),
  );
  for (const { dataHall, rack, placement } of placed) {
    const health = next.health.equipment.get(placement.entityKey);
    const name = names.get(placement.entityKey);
    if (
      health?.state === "Critical" &&
      prev.health.equipment.get(placement.entityKey)?.state !== "Critical" &&
      name !== undefined
    ) {
      parts.push({
        kind: "critical-equipment",
        dataHall: dataHall.id,
        equipmentKind: placement.equipmentKind,
        entityName: name,
        rack: rack.id,
        reason: health.reason,
      });
    }
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each case maps the Layout and computes the Health_States twice, and several cases run per
 * second; `npm test` runs every test file in parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 35: State_Sync scoping projection", () => {
  it(
    "gives each client every change of its open Data_Halls and of the Data_Hall list, and of other Data_Halls only their Health_State and Equipment turning Critical",
    () => {
      fc.assert(
        fc.property(arbScopingPlan, (plan) => {
          const worlds = worldsOf(plan);
          const update = diff(worlds.prev, worlds.next);
          const ids = hallIdsOf(worlds);
          const open = openSetOf(plan, worlds);
          const copy = structuredClone(update);

          const projected = projectUpdate(update, open, "administrator");
          expect(projected).toEqual({
            connectionId: worlds.next.connectionId,
            parts: expectedParts(worlds, update, open),
          });

          // The hall part of an open Data_Hall carries a new Health_State of the Data_Hall.
          for (const id of ids) {
            if (open.has(id) && worlds.next.layout.dataHalls.some((hall) => hall.id === id)) {
              if (hallHealthChanged(worlds, id)) {
                const part = projected.parts.find(
                  (p): p is HallPart => p.kind === "hall" && p.dataHall === id,
                );
                expect(part?.changes).toContainEqual({
                  change: "data-hall-health",
                  health: hallHealth(worlds.next, id),
                });
              }
            }
          }

          // A `racks-per-row` change reaches a client only in the hall part of an open Data_Hall.
          for (const part of projected.parts) {
            if (part.kind === "hall" && part.changes.some((c) => c.change === "racks-per-row")) {
              expect(open.has(part.dataHall)).toBe(true);
            }
          }

          // A client with every Data_Hall open receives every change.
          expect(projectUpdate(update, new Set(ids), "administrator")).toEqual(update);
          expect(update).toEqual(copy);
        }),
        { numRuns: 150 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates Critical and Health_State changes in Data_Halls that are not open, open Data_Hall parts, Data_Hall list changes, and every kind of open set",
    () => {
      const plans = fc.sample(arbScopingPlan, { numRuns: 200, seed: 35_035 });
      const seen = new Set<string>();
      for (const plan of plans) {
        const worlds = worldsOf(plan);
        const update = diff(worlds.prev, worlds.next);
        const open = openSetOf(plan, worlds);
        const projected = projectUpdate(update, open, "administrator");
        seen.add(`open-${plan.openMode}`);
        if (plan.foreign.length > 0) {
          seen.add("foreign-open");
        }
        for (const part of projected.parts) {
          if (part.kind === "critical-equipment" && !open.has(part.dataHall)) {
            seen.add("critical-in-closed-hall");
          }
          if (part.kind === "critical-equipment" && open.has(part.dataHall)) {
            seen.add("critical-in-open-hall");
          }
          if (part.kind === "hall" && !open.has(part.dataHall)) {
            seen.add("health-in-closed-hall");
          }
          if (part.kind === "hall" && open.has(part.dataHall)) {
            seen.add("open-hall-part");
          }
          if (part.kind === "data-hall-list") {
            for (const field of ["added", "removed", "changed"] as const) {
              if (part[field].length > 0) {
                seen.add(`list-${field}`);
              }
            }
          }
        }
        for (const part of update.parts) {
          if (part.kind !== "hall" || open.has(part.dataHall)) {
            continue;
          }
          const others = part.changes.filter(({ change }) => change !== "data-hall-health");
          const kept = projected.parts.some(
            (p) => p.kind === "hall" && p.dataHall === part.dataHall,
          );
          if (others.length > 0 && kept) {
            seen.add("closed-hall-trimmed");
          }
          if (!kept) {
            seen.add("closed-hall-dropped");
          }
        }
        for (const part of update.parts) {
          if (part.kind !== "hall") {
            continue;
          }
          const change = part.changes.find((c) => c.change === "racks-per-row");
          if (change === undefined) {
            continue;
          }
          const isNew = !worlds.prev.layout.dataHalls.some(({ id }) => id === part.dataHall);
          const where = open.has(part.dataHall) ? "open" : "closed";
          seen.add(`racks-per-row-${isNew ? "new" : "changed"}-${where}`);
          if (change.racksPerRow !== 20) {
            seen.add("racks-per-row-from-definition");
          }
        }
        if (update.parts.length > 0 && projected.parts.length === 0) {
          seen.add("nothing-for-client");
        }
      }
      for (const label of [
        "open-none",
        "open-all",
        "open-some",
        "foreign-open",
        "critical-in-closed-hall",
        "critical-in-open-hall",
        "health-in-closed-hall",
        "open-hall-part",
        "list-added",
        "list-removed",
        "list-changed",
        "closed-hall-trimmed",
        "closed-hall-dropped",
        "nothing-for-client",
        "racks-per-row-new-open",
        "racks-per-row-new-closed",
        "racks-per-row-changed-open",
        "racks-per-row-changed-closed",
        "racks-per-row-from-definition",
      ]) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
