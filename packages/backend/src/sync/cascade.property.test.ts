// Feature: hall-model, Property 28: Cascading removal leaves no dangling dependents.
// For all displayed states, when the State_Sync removes an entity or a Component, the same update
// removes that entity's Components and every Link, membership, and pair Association_Kind
// relationship of every removed Hall_Item, whether that Hall_Item holds the pair relationship or is
// its other end. Afterwards no Link, membership, or pair relationship references a removed
// Hall_Item, and no Component references a removed entity.
//
// **Validates: Requirements 5.7**
//
// Each case is one `arbChangeEventSequence` case, applied to the state after a full refresh of its
// `initial` Inventory, with up to two further full refreshes inserted at generated positions of the
// delivered steps. The sequences change pair relationships (the Hosting_Association of VMs and
// relationships across Data_Halls among them) and remove their holders and their other ends, Hosts
// that VMs name included, through removal Change_Events and not-found read results. Each inserted
// refresh reports the current Inventory or the `final` one with a generated subset of its items
// left out: an entity goes with its Components and a Component with its Links, and the
// relationships and memberships of the kept items either still name what was left out, which the
// cascade cleans up, or are cleaned in the report. Its provider order is the newest one delivered
// so far, as a refresh taken now would carry.
//
// After every step, the removed Hall_Items are exactly the keys that the Inventory held before the
// step and does not hold after it. A relationship that names a key the state never held may stay
// until a full refresh (design.md, "State_Sync"), so only those keys are checked: no holder's
// `pairAssociations` names one (so no VM names a removed Host), no entity, Component, or Link names
// one among its group entities, no Link has one as an endpoint, no Component belongs to one, and
// the reverse index names none of them, as a key or as a holder.
import {
  type ChangeEvent,
  COMPUTE_KINDS,
  type Component,
  type Entity,
  type Inventory,
  type ItemKey,
  isHost,
  type KindName,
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

/** A full refresh inserted among the delivered steps. */
interface RefreshPlan {
  /** Where among the delivered steps it is applied, modulo their count plus one. */
  readonly position: number;
  /** What it reports before items are left out: the current Inventory or the final one. */
  readonly base: "current" | "final";
  /** The choice of the items it leaves out: an item whose tape value is 0 is left out. */
  readonly dropTape: readonly number[];
  /** Whether the report deletes the left-out keys from the relationships of the kept items. */
  readonly clean: boolean;
}

interface CascadePlan {
  readonly sequence: ChangeEventSequenceCase;
  readonly refreshes: readonly RefreshPlan[];
}

const arbRefreshPlan: fc.Arbitrary<RefreshPlan> = fc.record({
  position: fc.nat({ max: 1_000 }),
  base: fc.constantFrom<RefreshPlan["base"]>("current", "final"),
  dropTape: fc.array(fc.nat({ max: 3 }), { minLength: 1, maxLength: 24 }),
  clean: fc.boolean(),
});

const arbCascadePlan: fc.Arbitrary<CascadePlan> = fc.record({
  sequence: arbChangeEventSequence({ maxMutations: 10 }),
  refreshes: fc.array(arbRefreshPlan, { maxLength: 2 }),
});

/** One step of a case: a delivered event, or an inserted full refresh. */
type Step =
  | { readonly via: "change-event" | "read-result"; readonly step: SyncStep }
  | { readonly via: "refresh"; readonly refresh: RefreshPlan };

function stepsOf(plan: CascadePlan): Step[] {
  const steps: Step[] = plan.sequence.steps.map((step) => ({ via: step.via, step }));
  for (const refresh of plan.refreshes) {
    steps.splice(refresh.position % (steps.length + 1), 0, { via: "refresh", refresh });
  }
  return steps;
}

// ---------------------------------------------------------------------------------------------
// The reports of the inserted refreshes
// ---------------------------------------------------------------------------------------------

function pairsWithout(
  pairs: PairAssociations,
  dropped: ReadonlySet<ItemKey>,
): PairAssociations | undefined {
  const kept: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    const others = keys.filter((key) => !dropped.has(key));
    if (others.length > 0) {
      kept[kind as KindName] = others;
    }
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** The holder without the dropped keys in its relationships, in the shape normalization gives. */
function cleaned<T extends Entity | Component>(holder: T, dropped: ReadonlySet<ItemKey>): T {
  const { pairAssociations, ...rest } = holder;
  const pairs =
    pairAssociations === undefined ? undefined : pairsWithout(pairAssociations, dropped);
  const result = (pairs === undefined ? rest : { ...rest, pairAssociations: pairs }) as T;
  if (result.groupEntities === undefined) {
    return result;
  }
  return {
    ...result,
    groupEntities: result.groupEntities.filter((key) => !dropped.has(key)),
  } as T;
}

function cleanedLink(link: Link, dropped: ReadonlySet<ItemKey>): Link {
  if (link.groupEntities === undefined) {
    return link;
  }
  const { groupEntities, ...rest } = link;
  const kept = groupEntities.filter((key) => !dropped.has(key));
  return kept.length > 0 ? { ...rest, groupEntities: kept } : rest;
}

/**
 * The base Inventory without the items that the tape leaves out: an entity is left out with its
 * Components, and a Component with its Links. Where `clean` is set, the kept items no longer name
 * what was left out.
 */
function reportOf(base: Inventory, refresh: RefreshPlan): Inventory {
  const { dropTape, clean } = refresh;
  let position = 0;
  const drop = (): boolean => {
    const value = dropTape[position % dropTape.length] ?? 1;
    position += 1;
    return value === 0;
  };
  const dropped = new Set<ItemKey>();
  for (const entity of base.entities) {
    if (drop()) {
      dropped.add(entity.key);
    }
  }
  for (const component of base.components) {
    if (drop() || dropped.has(component.entityKey)) {
      dropped.add(component.key);
    }
  }
  for (const link of base.links) {
    if (drop() || dropped.has(link.endpoints[0]) || dropped.has(link.endpoints[1])) {
      dropped.add(link.key);
    }
  }
  const entities = base.entities.filter(({ key }) => !dropped.has(key));
  const components = base.components.filter(({ key }) => !dropped.has(key));
  const links = base.links.filter(({ key }) => !dropped.has(key));
  return {
    ...base,
    entities: clean ? entities.map((entity) => cleaned(entity, dropped)) : entities,
    components: clean ? components.map((component) => cleaned(component, dropped)) : components,
    links: clean ? links.map((link) => cleanedLink(link, dropped)) : links,
  };
}

// ---------------------------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------------------------

/** The latest receipt stamp of the Inventories, so that no Health_Signal lies in the future. */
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

/** Every key that the Inventory holds. */
function keysOf(inventory: Inventory): Set<ItemKey> {
  const keys = new Set<ItemKey>();
  for (const { key } of [...inventory.entities, ...inventory.components, ...inventory.links]) {
    keys.add(key);
  }
  return keys;
}

/** One applied step: the states before and after it, and the Hall_Items it removed. */
interface AppliedStep {
  readonly via: Step["via"];
  readonly before: WorldState;
  readonly after: WorldState;
  readonly removed: ReadonlySet<ItemKey>;
}

/** Applies every step of the case and calls `visit` after each one. */
function run(plan: CascadePlan, visit: (applied: AppliedStep) => void): void {
  const { sequence } = plan;
  const { registry, connectionId } = sequence;
  const now = latestStamp(sequence.initial, sequence.final);
  const later = now + 5_000;
  const at = (value: number): ProviderOrder => ({ basis: sequence.orderBasis, value });
  const empty = createWorldState({
    connectionId,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
      layoutDefinition: null,
      configuredRules: [],
    },
    capabilitySet: sequence.capabilitySet,
    refreshInterval: REFRESH_INTERVAL,
  });
  let state = applyRefresh(
    empty,
    { inventory: sequence.initial, order: at(sequence.baselineOrder) },
    now,
  );
  let newest = sequence.baselineOrder;
  for (const step of stepsOf(plan)) {
    const before = state;
    if (step.via === "refresh") {
      const base = step.refresh.base === "current" ? state.inventory : sequence.final;
      state = applyRefresh(
        state,
        { inventory: reportOf(base, step.refresh), order: at(newest) },
        later,
      );
    } else {
      const { event } = step.step;
      newest = Math.max(newest, event.order.value);
      state =
        step.via === "change-event"
          ? applyChangeEvent(state, event as ChangeEvent, later)
          : applyReadResult(state, event as ReadResult, later);
    }
    const held = keysOf(state.inventory);
    const removed = new Set([...keysOf(before.inventory)].filter((key) => !held.has(key)));
    visit({ via: step.via, before, after: state, removed });
  }
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/** Every reference to a removed Hall_Item that the state still holds, as readable lines. */
function danglingReferences(state: WorldState, removed: ReadonlySet<ItemKey>): string[] {
  const found: string[] = [];
  const { entities, components, links } = state.inventory;
  for (const holder of [...entities, ...components]) {
    for (const [kind, keys] of Object.entries(holder.pairAssociations ?? {})) {
      for (const key of keys) {
        if (removed.has(key)) {
          found.push(`${holder.key} names the removed ${key} through ${kind}`);
        }
      }
    }
  }
  for (const member of [...entities, ...components, ...links]) {
    const groups: readonly ItemKey[] = member.groupEntities ?? [];
    for (const group of groups) {
      if (removed.has(group)) {
        found.push(`${member.key} is a member of the removed ${group}`);
      }
    }
  }
  for (const component of components) {
    if (removed.has(component.entityKey)) {
      found.push(`the Component ${component.key} belongs to the removed ${component.entityKey}`);
    }
  }
  for (const link of links) {
    for (const endpoint of link.endpoints) {
      if (removed.has(endpoint)) {
        found.push(`the Link ${link.key} connects the removed ${endpoint}`);
      }
    }
  }
  for (const [key, byKind] of state.reverseIndex) {
    if (removed.has(key)) {
      found.push(`the reverse index holds the removed ${key} as a key`);
    }
    for (const [kind, holders] of byKind) {
      for (const holder of holders) {
        if (removed.has(holder)) {
          found.push(
            `the reverse index holds the removed ${holder} as a holder of ${kind} to ${key}`,
          );
        }
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------------------------

/** The Region of each entity, Component, and Link of the Inventory. */
function regionsOf(inventory: Inventory): Map<ItemKey, string> {
  const regions = new Map<ItemKey, string>();
  for (const entity of inventory.entities) {
    regions.set(entity.key, entity.region);
  }
  for (const component of inventory.components) {
    const region = regions.get(component.entityKey);
    if (region !== undefined) {
      regions.set(component.key, region);
    }
  }
  for (const link of inventory.links) {
    const region = regions.get(link.endpoints[0]);
    if (region !== undefined) {
      regions.set(link.key, region);
    }
  }
  return regions;
}

/** The cases of Requirement 5, criterion 7 that one removing step exercises. */
function labelsOf({ via, before, removed }: AppliedStep): Set<string> {
  const labels = new Set<string>();
  if (removed.size === 0) {
    return labels;
  }
  labels.add(`removal-by-${via}`);
  const { entities, components, links } = before.inventory;
  const regions = regionsOf(before.inventory);
  const hosts = new Set<ItemKey>(entities.filter(isHost).map(({ key }) => key));
  for (const holder of [...entities, ...components]) {
    for (const [kind, keys] of Object.entries(holder.pairAssociations ?? {})) {
      for (const key of keys) {
        if (!removed.has(holder.key) && !removed.has(key)) {
          continue;
        }
        if (removed.has(holder.key)) {
          labels.add("holder-removed");
        }
        if (removed.has(key) && !removed.has(holder.key)) {
          labels.add("other-end-removed-holder-kept");
          if (kind === COMPUTE_KINDS.hostingAssociation && hosts.has(key)) {
            labels.add("host-removed-vm-kept");
          }
        }
        const holderRegion = regions.get(holder.key);
        const otherRegion = regions.get(key);
        if (
          holderRegion !== undefined &&
          otherRegion !== undefined &&
          holderRegion !== otherRegion
        ) {
          labels.add("cross-hall-pair-removed");
        }
      }
    }
  }
  for (const component of components) {
    if (!removed.has(component.key)) {
      continue;
    }
    if (removed.has(component.entityKey)) {
      labels.add("component-removed-with-entity");
    }
    if (links.some(({ endpoints }) => endpoints.includes(component.key))) {
      labels.add("component-removed-with-links");
    }
    if (component.groupEntities.length > 0) {
      labels.add("component-removed-with-memberships");
    }
  }
  for (const member of [...entities, ...components, ...links]) {
    const groups: readonly ItemKey[] = member.groupEntities ?? [];
    if (!removed.has(member.key) && groups.some((group) => removed.has(group))) {
      labels.add("group-entity-removed-member-kept");
    }
  }
  return labels;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each step maps the Layout and computes the Health_States, and a case has up to about 30 steps;
 * `npm test` runs every test file in parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 180_000;

describe("Feature: hall-model, Property 28: Cascading removal leaves no dangling dependents", () => {
  it(
    "leaves no Component, Link, membership, pair relationship, or reverse-index entry that names a Hall_Item the step removed",
    () => {
      fc.assert(
        fc.property(arbCascadePlan, (plan) => {
          run(plan, (applied) => {
            if (applied.removed.size > 0) {
              expect(danglingReferences(applied.after, applied.removed)).toEqual([]);
            }
          });
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "removes Hosts that VMs name, Components with Links and memberships, Group_Entities, holders, and relationships across Data_Halls, by every kind of step",
    () => {
      const plans = fc.sample(arbCascadePlan, { numRuns: 100, seed: 28_028 });
      const seen = new Set<string>();
      for (const plan of plans) {
        run(plan, (applied) => {
          for (const label of labelsOf(applied)) {
            seen.add(label);
          }
        });
      }
      for (const label of [
        "removal-by-change-event",
        "removal-by-read-result",
        "removal-by-refresh",
        "holder-removed",
        "other-end-removed-holder-kept",
        "host-removed-vm-kept",
        "cross-hall-pair-removed",
        "component-removed-with-entity",
        "component-removed-with-links",
        "component-removed-with-memberships",
        "group-entity-removed-member-kept",
      ]) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
