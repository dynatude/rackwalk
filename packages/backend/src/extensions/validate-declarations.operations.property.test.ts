// Property test of the Operation checks of the Extension_Declaration validator and the public
// projection of Operation declarations (vm-operations tasks.md, task 2.3; design.md, Property 21).
import type {
  ExtensionDeclaration,
  ExtensionModule,
  KindName,
  OperationDecl,
  OperationName,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbFixtureWithOperations,
  OPERATION_BASE_DECLARATIONS,
} from "../../test/support/arb/operation-decls.js";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";
import { buildExtensionRegistry } from "./registry.js";
import {
  type DeclarationFaultType,
  type DeclarationValidationInput,
  validateDeclarations,
} from "./validate-declarations.js";

const RUNS = { numRuns: 100 };

function input(declarations: readonly ExtensionDeclaration[]): DeclarationValidationInput {
  return {
    declarations,
    hostSlotsPerRack: 20,
    vmSlotsPerRack: 40,
    rackKindSlots: {},
    settings: {},
    simulationCounts: [],
  };
}

/** What a Rackwalk_Client receives of an Operation declaration: everything but `conflictsWith`. */
function expectedPublic(operation: OperationDecl): Omit<OperationDecl, "conflictsWith"> {
  const copy = structuredClone(operation);
  delete copy.conflictsWith;
  return copy;
}

/** The single mutations that each break one rule of the Operation checks (Req 3.17). */
const MUTATIONS = [
  "unknown-target-kind",
  "unknown-state-field",
  "entity-state-on-entity-target",
  "conflicts-on-entity-target",
  "missing-pending-value",
  "unparsable-impact-statement",
  "duplicate-name",
] as const;
type Mutation = (typeof MUTATIONS)[number];

const EXPECTED_FAULT: Readonly<Record<Mutation, DeclarationFaultType>> = {
  "unknown-target-kind": "operation-target-kind",
  "unknown-state-field": "operation-state-field",
  "entity-state-on-entity-target": "operation-entity-part",
  "conflicts-on-entity-target": "operation-entity-part",
  "missing-pending-value": "operation-pending-value",
  "unparsable-impact-statement": "operation-impact-statement",
  "duplicate-name": "duplicate-operation",
};

const ENTITY_KINDS = new Set<KindName>(
  OPERATION_BASE_DECLARATIONS.flatMap(({ entityKinds }) => entityKinds.map(({ name }) => name)),
);

interface Located {
  readonly declaration: number;
  readonly operation: number;
}

/** The Operations of the declarations that the mutation can apply to. */
function candidates(declarations: readonly ExtensionDeclaration[], mutation: Mutation): Located[] {
  const located: Located[] = [];
  declarations.forEach(({ name, operations }, declaration) => {
    operations.forEach((operation, index) => {
      const fits =
        mutation === "entity-state-on-entity-target" || mutation === "conflicts-on-entity-target"
          ? ENTITY_KINDS.has(operation.targetKind)
          : mutation === "missing-pending-value" || mutation === "duplicate-name"
            ? name !== COMPUTE_EXTENSION_NAME
            : mutation === "unparsable-impact-statement"
              ? operation.disruptive
              : true;
      if (fits) located.push({ declaration, operation: index });
    });
  });
  return located;
}

/** Applies the mutation to one Operation in place and returns the Operation name the fault names. */
function mutate(
  declarations: ExtensionDeclaration[],
  at: Located,
  mutation: Mutation,
  pick: number,
): OperationName {
  const operation = declarations[at.declaration]?.operations[at.operation];
  if (operation === undefined) throw new Error("the candidate exists");
  switch (mutation) {
    case "unknown-target-kind":
      operation.targetKind = "Generated_Missing_Kind" as KindName;
      break;
    case "unknown-state-field":
      operation.validity.stateField = "generatedMissingField";
      break;
    case "entity-state-on-entity-target":
      operation.validity.entityState = { field: operation.validity.stateField, validFrom: [] };
      break;
    case "conflicts-on-entity-target":
      operation.conflictsWith = [operation.name];
      break;
    case "missing-pending-value":
      delete operation.pendingValue;
      break;
    case "unparsable-impact-statement":
      if (operation.disruptive) operation.impactStatement += " {";
      break;
    case "duplicate-name": {
      const others = declarations
        .flatMap(({ operations }) => operations)
        .map(({ name }) => name)
        .filter((name) => name !== operation.name);
      const name = others[pick % others.length];
      if (name === undefined) throw new Error("the Compute_Extension declares Operations");
      operation.name = name;
      break;
    }
  }
  return operation.name;
}

describe("Feature: vm-operations, Property 21: Operation declarations are validated and projected unchanged", () => {
  /** **Validates: Requirements 3.17** */
  it("accepts generated valid Operation declarations and projects each Operation unchanged", () => {
    fc.assert(
      fc.property(arbFixtureWithOperations(), (fixture) => {
        const declarations = [computeExtension.declaration, fixture];
        expect(validateDeclarations(input(declarations))).toEqual({ ok: true, declarations });

        const module: ExtensionModule = { ...fixtureExtension, declaration: fixture };
        const result = buildExtensionRegistry(
          { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } },
          [computeExtension, module],
        );
        if (!result.ok) throw new Error(result.faults.map(({ message }) => message).join("\n"));
        const parts = result.registry.publicParts();
        for (const declaration of declarations) {
          const projected = parts.find(({ name }) => name === declaration.name)?.operations;
          expect(projected).toEqual(declaration.operations.map(expectedPublic));
        }
      }),
      RUNS,
    );
  });

  /** **Validates: Requirements 3.17** */
  it("rejects a declaration after any single mutation that breaks an Operation rule", () => {
    fc.assert(
      fc.property(
        arbFixtureWithOperations(),
        fc.constantFrom(...MUTATIONS),
        fc.nat(),
        fc.nat(),
        (fixture, mutation, which, pick) => {
          const declarations = [structuredClone(computeExtension.declaration), fixture];
          const located = candidates(declarations, mutation);
          const at = located[which % located.length];
          if (at === undefined) throw new Error(`no Operation fits the mutation ${mutation}`);
          const operation = mutate(declarations, at, mutation, pick);

          const result = validateDeclarations(input(declarations));
          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.faults).toContainEqual(
            expect.objectContaining({ type: EXPECTED_FAULT[mutation], operation }),
          );
        },
      ),
      RUNS,
    );
  });
});
