// Feature: vm-operations, Property 8: Refresh idempotence and convergence exclude the overlay.
// For any WorldState with active Operations and any full refresh or Change_Event batch, applying it
// twice gives the same state as applying it once, and the state with its active Operations removed
// equals the result of the same steps on the state that never had them.
//
// **Validates: Requirements 5.16**
//
// Each case is an `arbOperationsWorld` case (a refreshed WorldState without active Operations, the
// active Operations, and a subset `removed`) and one to three steps. A step is a full refresh or a
// Change_Event batch, built once from the Inventory that the state holds before the step and then
// applied unchanged to every state that the step is applied to:
// - a full refresh reports the Inventory with the declared state fields of some Operation targets
//   set to a valid-from state, the expected result, or the pending value of a declaration, so the
//   provider value can differ from, or equal, the value that the overlay shows;
// - a Change_Event batch removes some entities, Components, or Links, among them targets of active
//   Operations, through `applyChangeEventWindow`.
// Every step has a newer provider order than the one before.
//
// Two runs apply the same steps: the overlaid run starts from the state with every Operation
// upserted (`applyOperations`) and removes `removed` after the first step; the plain run starts
// from the state that never had an Operation. Checked:
// - idempotence: in the overlaid run, applying each step a second time, at the same time, changes
//   nothing: the provider state (Inventory, Layout, Health_States, recorded orders, reverse index,
//   problems), the Layout and state that the clients receive (overlay applied), and `diff` between
//   the two has no part;
// - convergence: after every step, the provider state of the overlaid run equals that of the plain
//   run, so the overlay reaches neither the Inventory nor the Health_States; after the remaining
//   Operations are removed, the Layout and state that the clients receive equal those of the plain
//   run.
import type { DataHallId, FieldScalar, ItemKey, ProviderOrder } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbOperationsWorld,
  OPERATIONS_T0,
  operationDeclsOf,
} from "../../test/support/arb/operations.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { layoutAndStateOf } from "../hall-data/hall-data-service.js";
import { applyOperations } from "./apply-operations.js";
import { applyRefresh, type FullRefresh } from "./apply-refresh.js";
import { diff } from "./diff.js";
import { applyChangeEventWindow, type ReceivedChangeEvent } from "./state-sync.js";
import type { WorldState } from "./world-state.js";

const TEST_TIMEOUT_MS = 180_000;
/** The time of step `i` is `FIRST_STEP_AT + i * STEP_GAP`. */
const FIRST_STEP_AT = OPERATIONS_T0 + 10_000;
const STEP_GAP = 1_000;

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------

type StepSpec =
  | { readonly kind: "refresh"; readonly picks: readonly { n: number; v: number }[] }
  | { readonly kind: "events"; readonly removals: readonly number[] };

const arbStep: fc.Arbitrary<StepSpec> = fc.oneof(
  fc.record({
    kind: fc.constant("refresh" as const),
    picks: fc.array(fc.record({ n: fc.nat(), v: fc.nat() }), { maxLength: 8 }),
  }),
  fc.record({
    kind: fc.constant("events" as const),
    removals: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
  }),
);

const arbCase = fc.record({
  world: arbOperationsWorld(),
  steps: fc.array(arbStep, { minLength: 1, maxLength: 3 }),
});

/** A declared state field of a held target and the values that a refresh may report for it. */
interface StateSlot {
  readonly key: ItemKey;
  readonly field: string;
  readonly values: readonly FieldScalar[];
}

function stateSlots(state: WorldState, registry: ExtensionRegistry): StateSlot[] {
  const decls = [...operationDeclsOf(registry).values()];
  const records = [...state.inventory.entities, ...state.inventory.components];
  return records.flatMap(({ key, kind }) =>
    decls
      .filter((decl) => decl.targetKind === kind)
      .map((decl) => ({
        key,
        field: decl.validity.stateField,
        values: [
          ...decl.validity.validFrom,
          decl.validity.expectedResult,
          ...(decl.pendingValue === undefined ? [] : [decl.pendingValue]),
        ],
      })),
  );
}

/** One fixed full refresh or Change_Event batch, applied as it is to any state. */
type Step = (state: WorldState) => WorldState;

/** The step of the spec, built once from the Inventory of the state it is first applied to. */
function stepOf(
  spec: StepSpec,
  index: number,
  registry: ExtensionRegistry,
  state: WorldState,
): Step {
  const order: ProviderOrder = { basis: "sequence", value: 2 + index };
  const at = FIRST_STEP_AT + index * STEP_GAP;
  const { inventory } = state;
  if (spec.kind === "refresh") {
    const slots = stateSlots(state, registry);
    const changed = new Map<ItemKey, Record<string, FieldScalar>>();
    if (slots.length > 0) {
      for (const { n, v } of spec.picks) {
        const slot = slots[n % slots.length] as StateSlot;
        const fields = changed.get(slot.key) ?? {};
        fields[slot.field] = slot.values[v % slot.values.length] as FieldScalar;
        changed.set(slot.key, fields);
      }
    }
    const withFields = <R extends { readonly key: ItemKey; readonly fields: object }>(
      record: R,
    ): R => {
      const fields = changed.get(record.key);
      return fields === undefined ? record : { ...record, fields: { ...record.fields, ...fields } };
    };
    const refresh: FullRefresh = {
      inventory: {
        ...inventory,
        entities: inventory.entities.map(withFields),
        components: inventory.components.map(withFields),
      },
      order,
      problems: state.problems.structure,
      incompleteData: state.problems.incompleteData,
    };
    return (target) => applyRefresh(target, refresh, at);
  }
  const keys: ItemKey[] = [
    ...inventory.entities.map(({ key }) => key),
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ];
  const batch: ReceivedChangeEvent[] =
    keys.length === 0
      ? []
      : spec.removals.map((n, offset) => ({
          event: { change: "removal", key: keys[n % keys.length] as ItemKey, order },
          receivedAt: at + offset,
        }));
  return (target) =>
    applyChangeEventWindow(target, batch, (error) => {
      throw error;
    });
}

// ---------------------------------------------------------------------------------------------
// What is compared
// ---------------------------------------------------------------------------------------------

/** Compares the provider states part by part, so a failure names the part. */
function expectSameProviderState(actual: WorldState, expected: WorldState, label: string): void {
  const a = providerState(actual);
  const b = providerState(expected);
  for (const part of Object.keys(b) as (keyof typeof b)[]) {
    expect(a[part], `${label}: ${part}`).toStrictEqual(b[part]);
  }
}

/** The provider state: everything that the reducers keep, without the active Operations. */
function providerState(state: WorldState) {
  return {
    inventory: state.inventory,
    layout: state.layout,
    health: state.health,
    lastApplied: state.lastApplied,
    hostsAbsent: state.hostsAbsent,
    fullRefreshApplied: state.fullRefreshApplied,
    reverseIndex: state.reverseIndex,
    problems: state.problems,
  };
}

/** The Layout and state of every Data_Hall as the clients receive it, overlay applied. */
function wire(state: WorldState): unknown {
  return state.layout.dataHalls.map(({ id }: { id: DataHallId }) => layoutAndStateOf(state, id));
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: vm-operations, Property 8: Refresh idempotence and convergence exclude the overlay", () => {
  it(
    "applies each full refresh and Change_Event batch idempotently with active Operations, and converges to the run without them once they are removed",
    () => {
      fc.assert(
        fc.property(arbCase, ({ world, steps }) => {
          const { registry, state: start, operations, removed } = world;
          const all = operations.map(({ id }) => id);
          let overlaid = applyOperations(start, { upsert: operations }).state;
          let plain = start;
          steps.forEach((spec, index) => {
            // The overlaid and the plain run hold the same Inventory, so either can build it.
            const step = stepOf(spec, index, registry, overlaid);
            const once = step(overlaid);
            const twice = step(once);
            expectSameProviderState(twice, once, `step ${index}, applied twice`);
            expect(wire(twice), `step ${index}, applied twice, wire`).toStrictEqual(wire(once));
            expect(diff(once, twice).parts, `step ${index}, diff`).toStrictEqual([]);

            overlaid = index === 0 ? applyOperations(once, { remove: removed }).state : once;
            plain = step(plain);
            expectSameProviderState(overlaid, plain, `step ${index}, convergence`);
          });
          const cleared = applyOperations(overlaid, { remove: all }).state;
          expect(cleared.operations.size).toBe(0);
          expectSameProviderState(cleared, plain, "after the Operations are removed");
          expect(wire(cleared)).toStrictEqual(wire(plain));
          expect(diff(plain, cleared).parts).toStrictEqual([]);
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );
});
