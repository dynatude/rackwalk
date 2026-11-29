// Feature: vm-operations, Property 7: The pending overlay.
// For any WorldState and set of active Operations, the projected records show the pending value of
// the Operation's declaration in the declared state field of each target with an active Operation
// that declares one, and the provider-reported values of every other field and of every other
// record; after the active Operation is removed, the projected record equals the provider-reported
// record.
//
// **Validates: Requirements 5.8, 5.15**
//
// Each case is an `arbOperationsWorld` case: a refreshed WorldState and active Operations, some of
// which are removed again. The Operations are applied with `applyOperations` in three steps: all
// upserted, then `removed` removed, then the rest removed. After each step, the projected records
// are the entities and Components of `layoutAndStateOf` in every Data_Hall, and the records that
// the step's update sends. The oracle restates the overlay rule independently of `overlay.ts`: for
// each record, the provider-reported record (the Inventory's, which no step changes) with each
// state field that an active Operation on the record overlays set to the pending value of the
// Operation started last, the greater identifier breaking a tie. After the last step, every
// projected record equals the provider-reported record.

import { isDeepStrictEqual } from "node:util";
import type {
  ActiveOperation,
  Component,
  Entity,
  FieldScalar,
  HallChange,
  ItemKey,
  OperationDecl,
  OperationId,
  OperationName,
  StateSyncUpdate,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbOperationsWorld, operationDeclsOf } from "../../test/support/arb/operations.js";
import { layoutAndStateOf } from "../hall-data/hall-data-service.js";
import { applyOperations } from "./apply-operations.js";
import { diff, toWireComponent, toWireEntity } from "./diff.js";
import type { WorldState } from "./world-state.js";

type WireRecord = WireEntity | WireComponent;

/** The overlaid fields of the record under the oracle's restatement of the rule (file header). */
function expectedFields(
  record: Entity | Component,
  operations: Iterable<ActiveOperation>,
  decls: ReadonlyMap<OperationName, OperationDecl>,
): Record<string, unknown> {
  const winners = new Map<string, { value: FieldScalar; startedAt: number; id: OperationId }>();
  for (const op of operations) {
    const decl = decls.get(op.operation);
    if (op.target !== record.key || decl?.pendingValue === undefined) {
      continue;
    }
    const field = decl.validity.stateField;
    const best = winners.get(field);
    if (
      best === undefined ||
      op.startedAt > best.startedAt ||
      (op.startedAt === best.startedAt && op.id > best.id)
    ) {
      winners.set(field, { value: decl.pendingValue, startedAt: op.startedAt, id: op.id });
    }
  }
  const fields: Record<string, unknown> = { ...record.fields };
  for (const [field, { value }] of winners) {
    fields[field] = value;
  }
  return fields;
}

/** The expected wire record of every entity and Component of the Inventory, by key. */
function expectedRecords(state: WorldState): Map<ItemKey, WireRecord> {
  const decls = operationDeclsOf(state.settings.registry);
  const ops = [...state.operations.values()];
  const result = new Map<ItemKey, WireRecord>();
  for (const entity of state.inventory.entities) {
    result.set(entity.key, {
      ...toWireEntity(entity),
      fields: expectedFields(entity, ops, decls),
    } as WireEntity);
  }
  for (const component of state.inventory.components) {
    result.set(component.key, {
      ...toWireComponent(component),
      fields: expectedFields(component, ops, decls),
    } as WireComponent);
  }
  return result;
}

/** The provider-reported wire record of every entity and Component of the Inventory, by key. */
function providerRecords(state: WorldState): Map<ItemKey, WireRecord> {
  return new Map<ItemKey, WireRecord>([
    ...state.inventory.entities.map((e): [ItemKey, WireRecord] => [e.key, toWireEntity(e)]),
    ...state.inventory.components.map((c): [ItemKey, WireRecord] => [c.key, toWireComponent(c)]),
  ]);
}

/** The entities and Components of the Layout and state of every Data_Hall. */
function projectedRecords(state: WorldState): WireRecord[] {
  return state.layout.dataHalls.flatMap(({ id }) => {
    const data = layoutAndStateOf(state, id);
    return data === undefined ? [] : [...data.entities, ...data.components];
  });
}

/** The entity and Component records that the update sends. */
function sentRecords(update: StateSyncUpdate): WireRecord[] {
  return update.parts.flatMap((part) =>
    part.kind === "hall"
      ? part.changes.flatMap((change: HallChange): WireRecord[] =>
          change.change === "entity"
            ? [change.entity]
            : change.change === "component"
              ? [change.component]
              : [],
        )
      : [],
  );
}

function expectProjection(
  prev: WorldState,
  next: WorldState,
  update: StateSyncUpdate,
  expected: ReadonlyMap<ItemKey, WireRecord>,
): void {
  // The Inventory keeps the provider values (design choice 4).
  expect(next.inventory).toBe(prev.inventory);
  for (const record of projectedRecords(next)) {
    expect(record).toEqual(expected.get(record.key));
  }
  expect(update).toEqual(diff(prev, next));
  for (const record of sentRecords(update)) {
    expect(record).toEqual(expected.get(record.key));
  }
}

describe("Feature: vm-operations, Property 7: The pending overlay", () => {
  it("projects the pending value of each active Operation and the provider values otherwise (Req 5.8, 5.15)", () => {
    // Cases in which at least one projected record differs from its provider record, so the
    // property is not met by an overlay that never applies.
    let overlaidCases = 0;
    fc.assert(
      fc.property(arbOperationsWorld(), ({ state, operations, removed }) => {
        const removedSet = new Set(removed);
        const rest = operations.filter(({ id }) => !removedSet.has(id)).map(({ id }) => id);

        const upserted = applyOperations(state, { upsert: operations });
        expect(upserted.state.operations.size).toBe(operations.length);
        const expected = expectedRecords(upserted.state);
        expectProjection(state, upserted.state, upserted.update, expected);
        const provider = providerRecords(state);
        if ([...expected].some(([key, record]) => !isDeepStrictEqual(record, provider.get(key)))) {
          overlaidCases += 1;
        }

        const partly = applyOperations(upserted.state, { remove: removed });
        expectProjection(
          upserted.state,
          partly.state,
          partly.update,
          expectedRecords(partly.state),
        );

        const ended = applyOperations(partly.state, { remove: rest });
        expect(ended.state.operations.size).toBe(0);
        expectProjection(partly.state, ended.state, ended.update, providerRecords(ended.state));
      }),
      { numRuns: 100 },
    );
    expect(overlaidCases).toBeGreaterThan(10);
  });
});
