// Unit tests of the Change_Event and read-result reducers (tasks.md, task 9.3; design.md,
// "State_Sync"; design choices 5, 13, and 14; Req 3.35, 5.3 to 5.7, 8.18). The properties of
// tasks 9.6 to 9.9 cover the same rules over generated sequences.
import {
  type CapabilitySet,
  type ChangeEvent,
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type Entity,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  type PairAssociations,
  type ProviderOrder,
  type RawItem,
  type ReadResult,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbChangeEventSequence } from "../../test/support/arb/change-events.js";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import {
  CONNECTION,
  ck,
  DEPENDENCY,
  ek,
  entity,
  HOSTING,
  hallInventory,
  host,
  inventoryOf,
  lk,
  NOW,
  REFRESH_INTERVAL,
  vm,
} from "../../test/support/sync-hall.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyChangeEvent, applyReadResult, isNewer } from "./apply-event.js";
import { applyRefresh } from "./apply-refresh.js";
import {
  buildReverseIndex,
  createWorldState,
  holdersNaming,
  vmsOfHost,
  type WorldState,
} from "./world-state.js";

const order = (value: number): ProviderOrder => ({ basis: "sequence", value });
const LATER = NOW + 5_000;

/** Every feature of the registry, so every reported kind enters (Req 9.10). */
function allFeatures(registry: ExtensionRegistry): CapabilitySet {
  return registry.features.map(({ id }) => id);
}

function worldWith(
  registry: ExtensionRegistry,
  capabilitySet: CapabilitySet,
  connectionId: ConnectionId = CONNECTION,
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

/** The hall of `sync-hall.ts` after a full refresh at order 10. */
function first(inventory: Inventory = hallInventory()): WorldState {
  return applyRefresh(
    worldWith(FIXTURE_REGISTRY, allFeatures(FIXTURE_REGISTRY)),
    { inventory, order: order(10) },
    NOW,
  );
}

/** The provider identifier of a key of the test Cloud_Connection. */
const pid = (key: string): string => key.slice(CONNECTION.length + 1);

function rawPairs(pairs: PairAssociations | undefined): Record<KindName, string[]> | undefined {
  if (pairs === undefined) {
    return undefined;
  }
  const out: Record<KindName, string[]> = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    out[kind as KindName] = keys.map(pid);
  }
  return out;
}

function rawOf(item: Entity): RawItem {
  const pairs = rawPairs(item.pairAssociations);
  return {
    category: "entity",
    providerId: item.providerId,
    kind: item.kind,
    name: item.name,
    region: item.region,
    ...(item.availabilityZone !== undefined ? { availabilityZone: item.availabilityZone } : {}),
    healthSignals: item.healthSignals.map(({ name, value }) => ({ name, value })),
    fields: item.fields,
    ...(item.groupEntities !== undefined ? { groupEntities: item.groupEntities.map(pid) } : {}),
    ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
  };
}

function rawComponent(item: Component): RawItem {
  const pairs = rawPairs(item.pairAssociations);
  return {
    category: "component",
    providerId: item.providerId,
    kind: item.kind,
    name: item.name,
    entityProviderId: pid(item.entityKey),
    healthSignals: item.healthSignals.map(({ name, value }) => ({ name, value })),
    fields: item.fields,
    groupEntities: item.groupEntities.map(pid),
    ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
  };
}

function values(item: Entity, at: number): ChangeEvent {
  return { change: "values", key: item.key, order: order(at), item: rawOf(item) };
}

function removal(key: ItemKey, at: number): ChangeEvent {
  return { change: "removal", key, order: order(at) };
}

function entityOf(state: WorldState, key: ItemKey): Entity | undefined {
  return state.inventory.entities.find((item) => item.key === key);
}

function keysOf(state: WorldState): ItemKey[] {
  const { entities, components, links } = state.inventory;
  return [...entities, ...components, ...links].map(({ key }) => key).sort();
}

function rackKindsOf(state: WorldState): KindName[] {
  return state.layout.dataHalls.flatMap((hall) =>
    hall.rows.flatMap((row) => row.racks.map((rack) => rack.rackKind)),
  );
}

describe("isNewer", () => {
  it("orders by value and takes every order as newer than none (Req 5.3)", () => {
    expect(isNewer(order(2), order(1))).toBe(true);
    expect(isNewer(order(1), order(1))).toBe(false);
    expect(isNewer(order(0), order(1))).toBe(false);
    expect(isNewer(order(0), undefined)).toBe(true);
  });
});

describe("applyChangeEvent", () => {
  it("applies a newer value whole and records its order (Req 5.2, 5.6)", () => {
    const state = first();
    const moved = { ...vm("v2", "h2"), name: "renamed" };
    const next = applyChangeEvent(state, values(moved, 20), LATER);

    const v2 = entityOf(next, ek("v2"));
    expect(v2?.name).toBe("renamed");
    expect(v2?.pairAssociations).toEqual({ [HOSTING]: [ek("h2")] });
    expect(v2?.healthSignals.every(({ reportedAt }) => reportedAt === LATER)).toBe(true);
    expect(vmsOfHost(next.reverseIndex, ek("h1"))).toEqual([ek("v1")]);
    expect(vmsOfHost(next.reverseIndex, ek("h2"))).toEqual([ek("v2"), ek("v3")].sort());
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
    expect(next.lastApplied.get(ek("v2"))).toEqual(order(20));
    // The VM keeps its Rack_Slot: only the Hosting_Association changed (Req 3.13).
    expect(next.layout).toEqual(state.layout);
    // The state before the step is unchanged.
    expect(state.inventory).toEqual(hallInventory());
  });

  it("discards a Change_Event that is not newer, with its relationships (Req 5.3, 5.4)", () => {
    const state = first();
    const moved = vm("v2", "h2");
    expect(applyChangeEvent(state, values(moved, 10), LATER)).toBe(state);
    expect(applyChangeEvent(state, values(moved, 9), LATER)).toBe(state);

    const once = applyChangeEvent(state, values(moved, 20), LATER);
    expect(applyChangeEvent(once, values(moved, 20), LATER + 1)).toBe(once);
    expect(applyChangeEvent(once, values(vm("v2", "h1"), 15), LATER)).toBe(once);
  });

  it("removes a relationship that the new value leaves out (Req 5.6)", () => {
    const state = first();
    expect(holdersNaming(state.reverseIndex, ek("a1"), DEPENDENCY)).toContain(ek("v1"));

    const next = applyChangeEvent(state, values(vm("v1", "h1"), 20), LATER);
    expect(entityOf(next, ek("v1"))?.pairAssociations).toEqual({ [HOSTING]: [ek("h1")] });
    expect(holdersNaming(next.reverseIndex, ek("a1"), DEPENDENCY)).not.toContain(ek("v1"));
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
  });

  it("replaces the memberships of a member whole", () => {
    const state = first();
    const i1 = state.inventory.components.find(({ key }) => key === ck("i1"));
    expect(i1?.groupEntities).toEqual([ek("s1")]);
    if (i1 === undefined) {
      return;
    }
    const event = (groupEntities: Component["groupEntities"], at: number): ChangeEvent => ({
      change: "values",
      key: i1.key,
      order: order(at),
      item: rawComponent({ ...i1, groupEntities }),
    });
    const next = applyChangeEvent(state, event([], 20), LATER);
    const groupsOf = (of: WorldState) =>
      of.inventory.components.find(({ key }) => key === ck("i1"))?.groupEntities;
    expect(groupsOf(next)).toEqual([]);

    // A membership whose group entity is of no group entity kind is skipped and recorded.
    const skipped = applyChangeEvent(next, event([ek("h2")], 21), LATER);
    expect(groupsOf(skipped)).toEqual([]);
    expect(skipped.problems.structure).toContainEqual(
      expect.objectContaining({
        kind: "membership-skipped",
        memberKey: ck("i1"),
        groupEntityKey: ek("h2"),
        reason: "group-entity-kind-mismatch",
      }),
    );
  });

  it("removes through the cascade and keeps the removal's order (Req 5.7)", () => {
    const state = first();
    const next = applyChangeEvent(state, removal(ek("h1"), 20), LATER);

    expect(keysOf(next)).not.toContain(ek("h1"));
    expect(keysOf(next)).not.toContain(ck("p1"));
    expect(keysOf(next)).not.toContain(lk("c1"));
    expect(entityOf(next, ek("v1"))?.pairAssociations).toEqual({ [DEPENDENCY]: [ek("a1")] });
    expect(entityOf(next, ek("v2"))?.pairAssociations).toBeUndefined();
    expect(vmsOfHost(next.reverseIndex, ek("h1"))).toEqual([]);
    expect(next.reverseIndex).toEqual(buildReverseIndex(next.inventory));
    for (const key of [ek("h1"), ck("p1"), lk("c1")]) {
      expect(next.lastApplied.get(key)).toEqual(order(20));
    }
    // An older value cannot bring the removed Host back.
    expect(applyChangeEvent(next, values(host("h1"), 15), LATER)).toBe(next);
  });

  it("skips a value that normalization would skip and removes the item it replaces", () => {
    const state = first();
    const p2 = state.inventory.components.find(({ key }) => key === ck("p2"));
    expect(p2).toBeDefined();
    if (p2 === undefined) {
      return;
    }
    const onAbsentEntity: ChangeEvent = {
      change: "values",
      key: p2.key,
      order: order(20),
      item: rawComponent({ ...p2, entityKey: ek("zz") }),
    };
    const next = applyChangeEvent(state, onAbsentEntity, LATER);

    expect(keysOf(next)).not.toContain(ck("p2"));
    expect(keysOf(next)).not.toContain(lk("c1"));
    expect(next.lastApplied.get(ck("p2"))).toEqual(order(20));
    expect(next.problems.structure).toContainEqual(
      expect.objectContaining({
        kind: "component-skipped",
        componentKey: ck("p2"),
        reason: "no-entity",
      }),
    );
  });

  it("keeps a relationship to an item not yet arrived and checks it when it arrives", () => {
    const state = first();
    const v3 = {
      ...vm("v3", "h2"),
      pairAssociations: { [HOSTING]: [ek("h2")], [DEPENDENCY]: [ek("a9")] },
    };
    const named = applyChangeEvent(state, values(v3, 20), LATER);
    expect(entityOf(named, ek("v3"))?.pairAssociations?.[DEPENDENCY]).toEqual([ek("a9")]);
    expect(named.reverseIndex).toEqual(buildReverseIndex(named.inventory));

    // a9 arrives as an appliance, which the Fixture_Dependency allows at the other end.
    const appliance = applyChangeEvent(
      named,
      values(entity(FIXTURE_KINDS.appliance, "a9"), 19),
      LATER,
    );
    expect(entityOf(appliance, ek("v3"))?.pairAssociations?.[DEPENDENCY]).toEqual([ek("a9")]);

    // a9 arrives as a segment, which has no Equipment: the relationship goes and is recorded.
    const segment = applyChangeEvent(named, values(entity(FIXTURE_KINDS.segment, "a9"), 19), LATER);
    expect(entityOf(segment, ek("v3"))?.pairAssociations).toEqual({ [HOSTING]: [ek("h2")] });
    expect(segment.reverseIndex).toEqual(buildReverseIndex(segment.inventory));
    expect(segment.problems.structure).toContainEqual(
      expect.objectContaining({
        kind: "pair-association-skipped",
        keys: [ek("v3"), ek("a9")],
        reason: "other-end-kind-not-allowed",
      }),
    );
  });

  it("skips a relationship to an item removed at a newer order", () => {
    const removed = applyChangeEvent(first(), removal(ek("a1"), 30), LATER);
    const v3 = {
      ...vm("v3", "h2"),
      pairAssociations: { [HOSTING]: [ek("h2")], [DEPENDENCY]: [ek("a1")] },
    };
    const next = applyChangeEvent(removed, values(v3, 20), LATER);

    expect(entityOf(next, ek("v3"))?.pairAssociations).toEqual({ [HOSTING]: [ek("h2")] });
    expect(next.problems.structure).toContainEqual(
      expect.objectContaining({
        kind: "pair-association-skipped",
        keys: [ek("v3"), ek("a1")],
        reason: "other-end-absent",
      }),
    );
  });

  it("checks the dependents of an item again: a Link across Data_Halls goes (Req 9.16)", () => {
    const state = first();
    // a1 moves to region-2, so c1 joins p1 on h1 in region-1 to p2 on a1 in region-2.
    const moved = entity(FIXTURE_KINDS.appliance, "a1", { region: "region-2" });
    const next = applyChangeEvent(state, values(moved, 20), LATER);

    expect(keysOf(next)).toContain(ck("p2"));
    expect(keysOf(next)).not.toContain(lk("c1"));
    expect(next.problems.structure).toContainEqual(
      expect.objectContaining({
        kind: "link-skipped",
        linkKey: lk("c1"),
        reason: "different-data-halls",
      }),
    );
  });

  it("clears hostsAbsent when an applied Change_Event reports a Host (Req 3.35)", () => {
    const absent = first(inventoryOf([vm("v1", undefined)]));
    expect(absent.hostsAbsent).toBe(true);
    expect(rackKindsOf(absent)).not.toContain(COMPUTE_KINDS.hostRack);

    // A removal and a value of another kind leave the flag set.
    const still = applyChangeEvent(
      applyChangeEvent(absent, removal(ek("v1"), 20), LATER),
      values(entity(FIXTURE_KINDS.appliance, "a1"), 21),
      LATER,
    );
    expect(still.hostsAbsent).toBe(true);

    const back = applyChangeEvent(still, values(host("h9"), 22), LATER);
    expect(back.hostsAbsent).toBe(false);
    expect(rackKindsOf(back)).toContain(COMPUTE_KINDS.hostRack);
  });

  it("rejects a Change_Event whose key is not that of its item", () => {
    const state = first();
    const wrong: ChangeEvent = { ...values(vm("v2", "h2"), 20), key: ek("v3") };
    expect(() => applyChangeEvent(state, wrong, LATER)).toThrow(/v3/);
  });
});

describe("applyReadResult", () => {
  it("applies a found result as a value and a not-found result as a removal (Req 8.18)", () => {
    const state = first();
    const found = applyReadResult(
      state,
      { result: "found", key: ek("v2"), order: order(20), item: rawOf(vm("v2", "h2")) },
      LATER,
    );
    expect(found.inventory).toEqual(
      applyChangeEvent(state, values(vm("v2", "h2"), 20), LATER).inventory,
    );

    const gone = applyReadResult(
      found,
      { result: "not-found", key: ek("h2"), order: order(21) },
      LATER,
    );
    expect(keysOf(gone)).not.toContain(ek("h2"));
    expect(entityOf(gone, ek("v2"))?.pairAssociations).toBeUndefined();
    expect(gone.lastApplied.get(ek("h2"))).toEqual(order(21));

    // A not-found result for a key the state never held records its order only.
    const absent = applyReadResult(
      gone,
      { result: "not-found", key: ek("zz"), order: order(22) },
      LATER,
    );
    expect(absent.inventory).toEqual(gone.inventory);
    expect(absent.lastApplied.get(ek("zz"))).toEqual(order(22));
    expect(
      applyReadResult(absent, { result: "not-found", key: ek("zz"), order: order(22) }, LATER),
    ).toBe(absent);
  });
});

// ---------------------------------------------------------------------------------------------
// A fixed-seed sample of generated sequences (the full properties are tasks 9.6 to 9.9)
// ---------------------------------------------------------------------------------------------

/** The provider-reported values of an Inventory, without receipt stamps, with every set sorted. */
function reported(inventory: Inventory): unknown {
  const sortedPairs = (pairs: PairAssociations | undefined) =>
    pairs === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(pairs)
            .filter(([, keys]) => keys.length > 0)
            .map(([kind, keys]) => [kind, [...keys].sort()])
            .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
        );
  const groups = (keys: readonly string[] | undefined) =>
    keys === undefined || keys.length === 0 ? undefined : [...keys].sort();
  const signals = (item: Entity | Component | Link) =>
    item.healthSignals.map(({ name, value }) => ({ name, value }));
  const byKey = <T extends { key: string }>(items: readonly T[]) =>
    [...items].sort((a, b) => (a.key < b.key ? -1 : 1));
  return {
    entities: byKey(inventory.entities).map((item) => ({
      ...item,
      healthSignals: signals(item),
      groupEntities: groups(item.groupEntities),
      pairAssociations: sortedPairs(item.pairAssociations),
    })),
    components: byKey(inventory.components).map((item) => ({
      ...item,
      healthSignals: signals(item),
      groupEntities: groups(item.groupEntities),
      pairAssociations: sortedPairs(item.pairAssociations),
    })),
    links: byKey(inventory.links).map((item) => ({
      ...item,
      healthSignals: signals(item),
      groupEntities: groups(item.groupEntities),
    })),
  };
}

describe("a generated Change_Event sequence", () => {
  it("converges from the initial Inventory to the final one (Req 5.5, 8.18)", () => {
    const cases = fc.sample(arbChangeEventSequence(), { seed: 9_3, numRuns: 12 });
    for (const sequence of cases) {
      const at = (value: number): ProviderOrder => ({ basis: sequence.orderBasis, value });
      let state = applyRefresh(
        worldWith(sequence.registry, sequence.capabilitySet, sequence.connectionId),
        { inventory: sequence.initial, order: at(sequence.baselineOrder) },
        NOW,
      );
      for (const step of sequence.steps) {
        state =
          step.via === "change-event"
            ? applyChangeEvent(state, step.event as ChangeEvent, LATER)
            : applyReadResult(state, step.event as ReadResult, LATER);
        expect(state.reverseIndex).toEqual(buildReverseIndex(state.inventory));
      }
      expect(reported(state.inventory)).toEqual(reported(sequence.final));
    }
  });
});
