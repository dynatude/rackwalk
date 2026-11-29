// Arbitraries of active Operations over a refreshed WorldState (vm-operations tasks.md, tasks 3.2
// to 3.4; design choice 4; Req 5.8, 5.15 to 5.17).
//
// `arbOperationsWorld` gives the WorldState of one Cloud_Connection after a full refresh of an
// `arbInventory` Inventory, with no active Operation, and a set of active Operations to apply to it.
// Most Operations pair a declared Operation with a target of the declaration's target kind, so the
// overlay is exercised; the rest pair any declared or undeclared name with any held or unheld
// target, so that an Operation without a pending value, an Operation that no declaration declares,
// and a target that the state does not hold also occur. The start times lie in a narrow range and
// several Operations can share a target, so the tie-breaking between overlays of one field occurs.
import type {
  ActiveOperation,
  ComponentKey,
  EntityKey,
  OperationDecl,
  OperationId,
  OperationName,
} from "@rackwalk/contract";
import fc from "fast-check";
import { entityKey } from "../../../src/core/keys.js";
import type { ExtensionRegistry } from "../../../src/extensions/registry.js";
import { resolveLayoutOptions } from "../../../src/layout/options.js";
import { applyRefresh } from "../../../src/sync/apply-refresh.js";
import { createWorldState, type WorldState } from "../../../src/sync/world-state.js";
import { arbInventory, type InventoryOptions } from "./inventory.js";

/** The start time of the earliest generated Operation. */
export const OPERATIONS_T0 = 1_000_000;

/** A name that no declaration declares. */
export const UNDECLARED_OPERATION = "Undeclared_Operation" as OperationName;

/** One refreshed WorldState and active Operations to apply to it. */
export interface OperationsWorldCase {
  readonly registry: ExtensionRegistry;
  /** The WorldState after a full refresh, without active Operations. */
  readonly state: WorldState;
  /** Active Operations with distinct identifiers, in no particular order. */
  readonly operations: readonly ActiveOperation[];
  /** The identifiers of some of `operations`, which a test can remove again. */
  readonly removed: readonly OperationId[];
}

/** The Operation declarations of the registry's enabled Extensions, by name. */
export function operationDeclsOf(
  registry: ExtensionRegistry,
): ReadonlyMap<OperationName, OperationDecl> {
  const decls = new Map<OperationName, OperationDecl>();
  for (const { declaration } of registry.declarations) {
    for (const decl of declaration.operations) {
      decls.set(decl.name, decl);
    }
  }
  return decls;
}

interface Target {
  readonly key: EntityKey | ComponentKey;
  readonly kind: string;
}

interface OperationSpec {
  readonly n: number;
  readonly operation: OperationName;
  readonly target: EntityKey | ComponentKey;
  readonly startedAt: number;
}

function operationSpecArb(
  decls: readonly OperationDecl[],
  targets: readonly Target[],
  unheld: EntityKey,
): fc.Arbitrary<Omit<OperationSpec, "n" | "startedAt">> {
  const names = [...decls.map((decl) => decl.name), UNDECLARED_OPERATION];
  const keys = [...targets.map((target) => target.key), unheld];
  const matched = decls.flatMap((decl) =>
    targets
      .filter((target) => target.kind === decl.targetKind)
      .map((target) => ({ operation: decl.name, target: target.key })),
  );
  const any = fc.record({ operation: fc.constantFrom(...names), target: fc.constantFrom(...keys) });
  return matched.length === 0
    ? any
    : fc.oneof(
        { arbitrary: fc.constantFrom(...matched), weight: 3 },
        { arbitrary: any, weight: 1 },
      );
}

/** A refreshed WorldState of one Cloud_Connection with active Operations (file header). */
export function arbOperationsWorld(
  options: InventoryOptions & { readonly maxOperations?: number } = {},
): fc.Arbitrary<OperationsWorldCase> {
  const { maxOperations = 12, ...inventoryOptions } = options;
  return arbInventory({ ...inventoryOptions, minConnections: 1, maxConnections: 1 }).chain(
    ({ registry, connections }) => {
      const connection = connections[0];
      if (connection === undefined) {
        throw new RangeError("arbInventory gave no Cloud_Connection");
      }
      const { connectionId, capabilitySet, receivedAt } = connection.raw;
      const empty = createWorldState({
        connectionId,
        settings: {
          registry,
          layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
          layoutDefinitions: [],
          configuredRules: [],
        },
        capabilitySet,
        refreshInterval: 30_000,
      });
      const state = applyRefresh(
        empty,
        { inventory: connection.inventory, order: { basis: "sequence", value: 1 } },
        receivedAt,
      );
      const targets: Target[] = [
        ...state.inventory.entities.map(({ key, kind }) => ({ key, kind })),
        ...state.inventory.components.map(({ key, kind }) => ({ key, kind })),
      ];
      const unheld = entityKey(connectionId, "not-held-by-the-inventory");
      const spec = operationSpecArb([...operationDeclsOf(registry).values()], targets, unheld);
      return fc
        .uniqueArray(
          fc.record({
            n: fc.nat(99),
            startedAt: fc.integer({ min: OPERATIONS_T0, max: OPERATIONS_T0 + 3 }),
            spec,
          }),
          { maxLength: maxOperations, selector: ({ n }) => n },
        )
        .map((drawn) =>
          drawn.map(
            ({ n, startedAt, spec: { operation, target } }): ActiveOperation => ({
              id: `op-${n}` as OperationId,
              operation,
              target,
              submittedBy: "Ada",
              startedAt,
            }),
          ),
        )
        .chain((operations) =>
          fc
            .subarray(operations.map(({ id }) => id))
            .map((removed): OperationsWorldCase => ({ registry, state, operations, removed })),
        );
    },
  );
}
