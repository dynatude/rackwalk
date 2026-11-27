// The Health_Aggregator (design.md, "Health_Aggregator (pure)"; Req 4.1, 4.4 to 4.8, 4.11, 4.14 to
// 4.16, 4.21, 4.22, 9.18). A pure function of the Inventory, the Layout, the Health_Rules, the
// enabled declarations, and the time: no I/O and no clock reads.
//
// `computeHealth` assigns one Health_State to every Host, VM, Extension entity, Component, and
// Link of the Inventory and to every Equipment item, Rack, Row, and Data_Hall of the Layout:
// - an entity, Component, or Link: `evaluateHealthRules` over its input Health_Signals, its own and
//   the own Health_Signals of the related Hall_Items that `buildHealthInputIndex` assembles
//   (Req 4.2, 4.9, 4.10, 4.12, 4.17 to 4.20). A Host's inputs never hold its VMs' signals (Req 4.6);
// - an Equipment item: the most severe, by Severity_Order, of its entity's Health_State and the
//   Health_States of its entity's Components whose Component_Kind counts toward the Equipment,
//   leaving out a Component of a kind with the no-data opt-out that received no input Health_Signal
//   within the Staleness_Threshold (Req 4.4, 4.5, 4.14, 4.21). A Host_Server thus takes only the
//   Host's state and the Host's own Components, never its VMs' (Req 4.6);
// - a Rack: the most severe of its Equipment items, leaving out each Equipment item of a kind with
//   the no-data opt-out whose entity received no input Health_Signal within the Staleness_Threshold
//   (Req 4.7, 4.22); a Row: the most severe of its Racks; a Data_Hall: the most severe of its Rows.
//   Each is Healthy where it includes nothing (Req 4.16).
// Links count toward no Equipment item, Rack, Row, or Data_Hall (Req 4.15).
//
// Every aggregation is a fold of one commutative, associative choice: the more severe state by
// `SEVERITY_ORDER` wins, and at equal severity the entity of an Equipment item comes before its
// Components and otherwise the smaller key wins. The state and the item that determined it thus do
// not depend on the order of the Inventory's lists or of the Layout (Req 4.8).
//
// Every Degraded, Critical, or Unknown state carries a reason (Req 4.11). An entity's, Component's,
// or Link's reason comes from its Health_Rule evaluation. An aggregated reason names in
// `determinedBy` the entity, Component, Equipment item (by its entity's key), Rack, or Row that
// determined it and repeats that item's input Health_Signal values. Items whose input
// Health_Signals match no Health_Rule are also returned as records for Administrators (Req 4.10).
import {
  type Component,
  type ConfiguredHealthRule,
  type DataHallId,
  type EntityKey,
  type HealthEntry,
  type HealthReason,
  type HealthState,
  type Inventory,
  type ItemKey,
  type KindName,
  type Layout,
  type RackId,
  type RowId,
  SEVERITY_ORDER,
  type UnmatchedHealthSignals,
} from "@rackwalk/contract";
import type { BoundHealthRule, ResolvedDeclaration } from "../extensions/registry.js";
import type { MembershipIndex } from "../inventory/memberships.js";
import { buildHealthInputIndex } from "./inputs.js";
import {
  buildHealthRuleIndex,
  type DefaultHealthRuleSource,
  evaluateHealthRules,
  type HealthEvaluation,
  type HealthRuleClock,
  unmatchedHealthSignalsProblem,
} from "./rules.js";

// ---------------------------------------------------------------------------------------------
// Input and result
// ---------------------------------------------------------------------------------------------

/** The input of `computeHealth` (design.md, "Health_Aggregator (pure)"). */
export interface ComputeHealthInput {
  /** The normalized Inventory of one Cloud_Connection. */
  readonly inventory: Inventory;
  /** The Layout of the same Cloud_Connection. */
  readonly layout: Layout;
  /** The configured Health_Rules in Backend_Configuration order; each lists its kinds (design choice 9). */
  readonly configuredRules: readonly ConfiguredHealthRule[];
  /** The enabled declarations, as the Extension_Registry resolves them. */
  readonly declarations: readonly ResolvedDeclaration[];
  /** The time of the computation, epoch ms. */
  readonly now: number;
  /** The Refresh_Interval of the Cloud_Connection in ms; the Staleness_Threshold is three times it. */
  readonly refreshIntervalMs: number;
  /** The membership index of the same Inventory, built when not given. */
  readonly memberships?: MembershipIndex;
}

/** The Health_State of everything in one Inventory and its Layout, each with its reason. */
export interface HealthResult {
  /** Every Host, VM, Extension entity, Component, and Link of the Inventory. */
  readonly items: ReadonlyMap<ItemKey, HealthEntry>;
  /** Every Equipment item of the Layout, by the key of the entity that it represents. */
  readonly equipment: ReadonlyMap<EntityKey, HealthEntry>;
  /** Every Rack of the Layout. */
  readonly racks: ReadonlyMap<RackId, HealthEntry>;
  /** Every Row of the Layout. */
  readonly rows: ReadonlyMap<RowId, HealthEntry>;
  /** Every Data_Hall of the Layout. */
  readonly dataHalls: ReadonlyMap<DataHallId, HealthEntry>;
  /**
   * One record for Administrators per entity, Component, or Link whose input Health_Signals match
   * no Health_Rule, in ascending order of item keys (Req 4.10).
   */
  readonly unmatched: readonly UnmatchedHealthSignals[];
}

// ---------------------------------------------------------------------------------------------
// Severity
// ---------------------------------------------------------------------------------------------

/** The position of each Health_State in the Severity_Order; a lower rank is more severe. */
const SEVERITY_RANK: ReadonlyMap<HealthState, number> = new Map(
  SEVERITY_ORDER.map((state, rank) => [state, rank]),
);

function rankOf(state: HealthState): number {
  return SEVERITY_RANK.get(state) ?? SEVERITY_ORDER.length;
}

/** The most severe of the states by Severity_Order, or undefined for none. */
export function mostSevere(states: Iterable<HealthState>): HealthState | undefined {
  let worst: HealthState | undefined;
  for (const state of states) {
    if (worst === undefined || rankOf(state) < rankOf(worst)) {
      worst = state;
    }
  }
  return worst;
}

/** One contribution to an aggregated Health_State. */
interface Candidate {
  readonly state: HealthState;
  /** The key that `determinedBy` records. */
  readonly key: ItemKey | RackId | RowId;
  /** At equal severity, a lower priority wins: the entity of an Equipment item before its Components. */
  readonly priority: number;
  /** The input values of the contribution, which the aggregated reason repeats. */
  readonly inputs: HealthReason["inputs"];
}

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The candidate that determines the aggregate: commutative and associative, so order-independent. */
function worse(a: Candidate, b: Candidate): Candidate {
  const byRank = rankOf(a.state) - rankOf(b.state);
  if (byRank !== 0) {
    return byRank < 0 ? a : b;
  }
  if (a.priority !== b.priority) {
    return a.priority < b.priority ? a : b;
  }
  return compareKeys(a.key, b.key) <= 0 ? a : b;
}

const HEALTHY: HealthEntry = Object.freeze({ state: "Healthy" });

function entryOf(state: HealthState, reason: HealthReason): HealthEntry {
  return state === "Healthy" ? HEALTHY : { state, reason };
}

/** The aggregate of the candidates: Healthy without any, else the worst with its determiner. */
function aggregate(candidates: Iterable<Candidate>): HealthEntry {
  let worst: Candidate | undefined;
  for (const candidate of candidates) {
    worst = worst === undefined ? candidate : worse(worst, candidate);
  }
  if (worst === undefined) {
    return HEALTHY;
  }
  return entryOf(worst.state, { inputs: worst.inputs, determinedBy: worst.key });
}

function inputsOfEntry(entry: HealthEntry): HealthReason["inputs"] {
  return entry.reason?.inputs ?? [];
}

// ---------------------------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------------------------

/** What the aggregation reads from the enabled declarations. */
interface AggregationKinds {
  readonly defaults: DefaultHealthRuleSource;
  /** Per Component_Kind: whether it counts toward its Equipment, and its no-data opt-out (Req 4.21). */
  readonly componentKinds: ReadonlyMap<KindName, { counts: boolean; noDataOptOut: boolean }>;
  /** The Equipment_Kinds with the no-data opt-out (Req 4.22). */
  readonly optOutEquipmentKinds: ReadonlySet<KindName>;
}

const NO_RULES: readonly BoundHealthRule[] = Object.freeze([]);

function kindsOf(declarations: readonly ResolvedDeclaration[]): AggregationKinds {
  // The default Health_Rules of each kind in declaration order, as the Extension_Registry keeps them.
  const rules = new Map<KindName, BoundHealthRule[]>();
  const componentKinds = new Map<KindName, { counts: boolean; noDataOptOut: boolean }>();
  const optOutEquipmentKinds = new Set<KindName>();
  for (const declaration of declarations) {
    for (const rule of declaration.healthRules) {
      for (const kind of rule.kinds) {
        const list = rules.get(kind);
        if (list === undefined) {
          rules.set(kind, [rule]);
        } else {
          list.push(rule);
        }
      }
    }
    for (const kind of declaration.componentKinds) {
      componentKinds.set(kind.name, {
        counts: kind.decl.countsTowardEquipment,
        noDataOptOut: kind.decl.noDataOptOut === true,
      });
    }
    for (const kind of declaration.equipmentKinds) {
      if (kind.decl.noDataOptOut === true) {
        optOutEquipmentKinds.add(kind.name);
      }
    }
  }
  return {
    defaults: { healthRulesFor: (kind) => rules.get(kind) ?? NO_RULES },
    componentKinds,
    optOutEquipmentKinds,
  };
}

// ---------------------------------------------------------------------------------------------
// The Health_Aggregator
// ---------------------------------------------------------------------------------------------

/** The rated state of one entity, Component, or Link, and whether it lacked recent input signals. */
interface Rated {
  readonly entry: HealthEntry;
  readonly noRecentSignals: boolean;
}

/** The entity of an Equipment item that the Inventory does not hold: Unknown for lack of signals. */
const MISSING_ENTITY: Rated = Object.freeze({
  entry: Object.freeze({ state: "Unknown", reason: Object.freeze({ inputs: [] }) }),
  noRecentSignals: true,
});

/**
 * The Health_State, with its reason, of every entity, Component, Link, Equipment item, Rack, Row,
 * and Data_Hall of one Cloud_Connection, and the records of unmatched Health_Signals (Req 4).
 */
export function computeHealth(input: ComputeHealthInput): HealthResult {
  const { inventory, layout, declarations } = input;
  const kinds = kindsOf(declarations);
  const rules = buildHealthRuleIndex(input.configuredRules, kinds.defaults);
  const inputIndex = buildHealthInputIndex(inventory, declarations, input.memberships);
  const clock: HealthRuleClock = { now: input.now, refreshIntervalMs: input.refreshIntervalMs };

  const rated = new Map<ItemKey, Rated>();
  const unmatched: UnmatchedHealthSignals[] = [];

  const rate = (item: { key: ItemKey; kind: KindName; fields: Component["fields"] }): void => {
    const inputs = inputIndex.inputsOf(item.key);
    if (inputs === undefined) {
      return;
    }
    const evaluation: HealthEvaluation = evaluateHealthRules(
      {
        key: item.key,
        kind: item.kind,
        healthSignals: inputs.own,
        fields: item.fields,
        related: inputs.related.map(({ key, kind, signals }) => ({
          key,
          kind,
          healthSignals: signals,
        })),
      },
      rules,
      clock,
    );
    rated.set(item.key, {
      entry: entryOf(evaluation.state, evaluation.reason),
      noRecentSignals: evaluation.cause === "no-recent-signals",
    });
    const problem = unmatchedHealthSignalsProblem(inventory.connectionId, item, evaluation);
    if (problem !== undefined) {
      unmatched.push(problem);
    }
  };

  for (const entity of inventory.entities) {
    rate(entity);
  }
  const componentsOf = new Map<EntityKey, Component[]>();
  for (const component of inventory.components) {
    rate(component);
    const list = componentsOf.get(component.entityKey);
    if (list === undefined) {
      componentsOf.set(component.entityKey, [component]);
    } else {
      list.push(component);
    }
  }
  for (const link of inventory.links) {
    rate(link);
  }

  const items = new Map<ItemKey, HealthEntry>();
  for (const [key, { entry }] of rated) {
    items.set(key, entry);
  }

  /** The counted Components of an entity's Equipment item as candidates (Req 4.4, 4.5, 4.14, 4.21). */
  function* componentCandidates(entityKey: EntityKey): Generator<Candidate> {
    for (const component of componentsOf.get(entityKey) ?? []) {
      const kind = kinds.componentKinds.get(component.kind);
      const state = rated.get(component.key);
      if (kind === undefined || !kind.counts || state === undefined) {
        continue;
      }
      if (kind.noDataOptOut && state.noRecentSignals) {
        continue;
      }
      yield {
        state: state.entry.state,
        key: component.key,
        priority: 1,
        inputs: inputsOfEntry(state.entry),
      };
    }
  }

  const equipment = new Map<EntityKey, HealthEntry>();
  const racks = new Map<RackId, HealthEntry>();
  const rows = new Map<RowId, HealthEntry>();
  const dataHalls = new Map<DataHallId, HealthEntry>();

  for (const dataHall of layout.dataHalls) {
    const rowCandidates: Candidate[] = [];
    for (const row of dataHall.rows) {
      const rackCandidates: Candidate[] = [];
      for (const rack of row.racks) {
        const equipmentCandidates: Candidate[] = [];
        for (const placement of rack.placements) {
          const entity = rated.get(placement.entityKey) ?? MISSING_ENTITY;
          const entry = aggregate([
            {
              state: entity.entry.state,
              key: placement.entityKey,
              priority: 0,
              inputs: inputsOfEntry(entity.entry),
            },
            ...componentCandidates(placement.entityKey),
          ]);
          equipment.set(placement.entityKey, entry);
          // Req 4.22: an opted-out Equipment item without recent signals counts toward no Rack.
          if (entity.noRecentSignals && kinds.optOutEquipmentKinds.has(placement.equipmentKind)) {
            continue;
          }
          equipmentCandidates.push({
            state: entry.state,
            key: placement.entityKey,
            priority: 0,
            inputs: inputsOfEntry(entry),
          });
        }
        const rackEntry = aggregate(equipmentCandidates);
        racks.set(rack.id, rackEntry);
        rackCandidates.push({
          state: rackEntry.state,
          key: rack.id,
          priority: 0,
          inputs: inputsOfEntry(rackEntry),
        });
      }
      const rowEntry = aggregate(rackCandidates);
      rows.set(row.id, rowEntry);
      rowCandidates.push({
        state: rowEntry.state,
        key: row.id,
        priority: 0,
        inputs: inputsOfEntry(rowEntry),
      });
    }
    dataHalls.set(dataHall.id, aggregate(rowCandidates));
  }

  unmatched.sort((a, b) => compareKeys(a.itemKey, b.itemKey));
  return { items, equipment, racks, rows, dataHalls, unmatched };
}
