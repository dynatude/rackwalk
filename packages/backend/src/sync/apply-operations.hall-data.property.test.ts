// Feature: vm-operations, Property 9: Active Operations in the hall data.
// For any WorldState and sequence of `applyOperations` steps, the `operations` of each Data_Hall's
// Layout and state are exactly the active Operations whose targets lie in that Data_Hall, and
// applying the emitted `HallPart` changes in order to the previous Layout and state gives the new
// Layout and state.
//
// **Validates: Requirements 5.17**
//
// Each case is an `arbOperationsWorld` case and a sequence of steps. Each step upserts some
// Operations and removes some identifiers, active or not. The upserted Operations are the case's
// Operations, each as drawn, started one millisecond later, or moved to the target of another of
// the case's Operations, so that a step also changes an active Operation and moves one between
// Data_Halls. The oracle finds the Data_Hall of each target from the Inventory: an entity lies in
// the Data_Hall of its Region, a Component in that of its entity, and a target that the Inventory
// does not hold lies in none. The test applies the step's `hall` parts to the previous Layout and
// state with a reducer of the four changes that the step may send (`entity`, `component`,
// `operation`, `operation-ended`); any other change, part, or association fails the case.
import type {
  ActiveOperation,
  DataHallId,
  EntityKey,
  HallPart,
  ItemKey,
  LayoutAndState,
  OperationId,
  StateSyncUpdate,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbOperationsWorld, type OperationsWorldCase } from "../../test/support/arb/operations.js";
import { dataHallId } from "../core/keys.js";
import { layoutAndStateOf } from "../hall-data/hall-data-service.js";
import { applyOperations, type OperationsChange } from "./apply-operations.js";
import type { WorldState } from "./world-state.js";

interface StepsCase {
  readonly world: OperationsWorldCase;
  readonly steps: readonly OperationsChange[];
}

function arbSteps(world: OperationsWorldCase): fc.Arbitrary<StepsCase> {
  const { operations } = world;
  const pool: ActiveOperation[] = [
    ...operations,
    ...operations.map((op) => ({ ...op, startedAt: op.startedAt + 1 })),
    ...operations.flatMap((op, i) => {
      const other = operations[(i + 1) % operations.length];
      return other === undefined || other.target === op.target
        ? []
        : [{ ...op, target: other.target }];
    }),
  ];
  const ids = [...operations.map(({ id }) => id), "op-missing" as OperationId];
  const step = fc.record({
    upsert: fc.shuffledSubarray(pool, { maxLength: Math.min(8, pool.length) }),
    remove: fc.shuffledSubarray(ids, { maxLength: Math.min(4, ids.length) }),
  });
  return fc
    .array(step, { minLength: 1, maxLength: 5 })
    .map((steps): StepsCase => ({ world, steps: [{ upsert: operations }, ...steps] }));
}

/** The Data_Hall of each entity and Component of the Inventory, restated from the Inventory. */
function hallsOfTargets(state: WorldState): Map<ItemKey, DataHallId> {
  const inLayout = new Set(state.layout.dataHalls.map(({ id }) => id));
  const halls = new Map<ItemKey, DataHallId>();
  for (const entity of state.inventory.entities) {
    const id = dataHallId(state.connectionId, entity.region);
    if (inLayout.has(id)) {
      halls.set(entity.key, id);
    }
  }
  for (const component of state.inventory.components) {
    const id = halls.get(component.entityKey as EntityKey);
    if (id !== undefined) {
      halls.set(component.key, id);
    }
  }
  return halls;
}

const byKey = <T extends { readonly key: string }>(a: T, b: T): number =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
const byId = (a: ActiveOperation, b: ActiveOperation): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Applies one `hall` part to a copy of the Layout and state (file header). */
function applyPart(data: LayoutAndState, part: HallPart): LayoutAndState {
  expect(part.associations).toEqual({ added: [], removed: [] });
  const entities = new Map(data.entities.map((e) => [e.key, e]));
  const components = new Map(data.components.map((c) => [c.key, c]));
  const operations = new Map(data.operations.map((op) => [op.id, op]));
  for (const change of part.changes) {
    switch (change.change) {
      case "entity":
        expect(entities.has(change.entity.key)).toBe(true);
        entities.set(change.entity.key, change.entity);
        break;
      case "component":
        expect(components.has(change.component.key)).toBe(true);
        components.set(change.component.key, change.component);
        break;
      case "operation":
        operations.set(change.operation.id, change.operation);
        break;
      case "operation-ended":
        expect(operations.has(change.id)).toBe(true);
        operations.delete(change.id);
        break;
      default:
        throw new Error(`an operations step sent a ${change.change} change`);
    }
  }
  return {
    ...data,
    entities: [...entities.values()].sort(byKey),
    components: [...components.values()].sort(byKey),
    operations: [...operations.values()].sort(byId),
  };
}

/** Checks both halves of the property for one step from `prev` to `next`. */
function checkStep(prev: WorldState, next: WorldState, update: StateSyncUpdate): number {
  const targets = hallsOfTargets(next);
  const halls = next.layout.dataHalls.map(({ id }) => id);
  const parts = new Map<DataHallId, HallPart[]>();
  for (const part of update.parts) {
    if (part.kind !== "hall") {
      throw new Error(`an operations step sent a ${part.kind} part`);
    }
    expect(halls).toContain(part.dataHall);
    parts.set(part.dataHall, [...(parts.get(part.dataHall) ?? []), part]);
  }
  let shown = 0;
  for (const id of halls) {
    const after = layoutAndStateOf(next, id);
    const before = layoutAndStateOf(prev, id);
    expect(after).toBeDefined();
    expect(before).toBeDefined();
    if (after === undefined || before === undefined) {
      return shown;
    }
    // The active Operations whose targets lie in the Data_Hall, in identifier order.
    const expected = [...next.operations.values()]
      .filter((op) => targets.get(op.target) === id)
      .sort(byId);
    expect(after.operations).toEqual(expected);
    shown += expected.length;
    // The emitted changes take the previous Layout and state to the new one.
    let applied = before;
    for (const part of parts.get(id) ?? []) {
      applied = applyPart(applied, part);
    }
    expect(applied).toEqual(after);
  }
  return shown;
}

describe("Feature: vm-operations, Property 9: Active Operations in the hall data", () => {
  it("serves exactly the active Operations of each Data_Hall, and the step's changes reach the new Layout and state (Req 5.17)", () => {
    let shownCases = 0;
    let endedCases = 0;
    fc.assert(
      fc.property(arbOperationsWorld().chain(arbSteps), ({ world, steps }) => {
        let state = world.state;
        let shown = 0;
        let ended = false;
        for (const change of steps) {
          const step = applyOperations(state, change);
          shown += checkStep(state, step.state, step.update);
          ended ||= step.update.parts.some(
            (part) =>
              part.kind === "hall" && part.changes.some((c) => c.change === "operation-ended"),
          );
          state = step.state;
        }
        if (shown > 0) shownCases += 1;
        if (ended) endedCases += 1;
      }),
      { numRuns: 100 },
    );
    // The property is not met by hall data that never shows or ends an Operation.
    expect(shownCases).toBeGreaterThan(10);
    expect(endedCases).toBeGreaterThan(5);
  });
});
