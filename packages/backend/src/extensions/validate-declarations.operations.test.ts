// Example-based tests of the Operation checks of the Extension_Declaration validator
// (vm-operations Req 3.17; design.md, "extensions/validate-declarations.ts"). The Compute
// Operations and the fixture Extension's Operation pass; each broken rule is a startup fault that
// names the Extension, the Operation, and the kinds. Property 21 is tested in task 2.3.
import {
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ExtensionDeclaration,
  type FeatureId,
  type KindName,
  type OperationDecl,
  type OperationName,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_OPERATIONS,
  fixtureDeclaration,
} from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";
import {
  type DeclarationFault,
  type DeclarationValidationInput,
  validateDeclarations,
} from "./validate-declarations.js";

const compute = computeExtension.declaration;
const kind = (name: string) => name as KindName;
const op = (name: string) => name as OperationName;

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

/** A copy of the fixture's declaration with one change to its Isolate Operation. */
function isolateWith(change: (operation: OperationDecl) => void): ExtensionDeclaration {
  const copy = structuredClone(fixtureDeclaration);
  const isolate = copy.operations.find(({ name }) => name === FIXTURE_OPERATIONS.isolate);
  if (isolate === undefined) {
    throw new Error("the fixture declares the Isolate Operation");
  }
  change(isolate);
  return copy;
}

/** A copy of the Compute_Extension's declaration with one change to its Power_On Operation. */
function powerOnWith(change: (operation: OperationDecl) => void): ExtensionDeclaration {
  const copy = structuredClone(compute);
  const powerOn = copy.operations.find(({ name }) => name === op(COMPUTE_FEATURES.powerOn));
  if (powerOn === undefined) {
    throw new Error("the Compute_Extension declares Power_On");
  }
  change(powerOn);
  return copy;
}

function faultsOf(declarations: readonly ExtensionDeclaration[]): readonly DeclarationFault[] {
  const result = validateDeclarations(input(declarations));
  if (result.ok) {
    throw new Error("expected the validator to report faults");
  }
  return result.faults;
}

function expectOneFault(
  declarations: readonly ExtensionDeclaration[],
  expected: Partial<DeclarationFault>,
  ...texts: string[]
): void {
  const faults = faultsOf(declarations);
  expect(faults).toEqual([expect.objectContaining(expected)]);
  for (const text of texts) {
    expect(faults[0]?.message).toContain(text);
  }
}

describe("valid Operation declarations", () => {
  it("passes the Compute Operations, with and without the fixture Extension", () => {
    expect(validateDeclarations(input([compute])).ok).toBe(true);
    expect(validateDeclarations(input([compute, fixtureDeclaration])).ok).toBe(true);
  });

  it("passes Host Operations without a pending value only in the Compute_Extension", () => {
    const hostOperations = compute.operations.filter(
      ({ targetKind }) => targetKind === COMPUTE_KINDS.host,
    );
    expect(hostOperations.length).toBeGreaterThan(0);
    expect(hostOperations.every(({ pendingValue }) => pendingValue === undefined)).toBe(true);
  });
});

describe("Operation startup faults (vm-operations Req 3.17)", () => {
  it("reports a target kind that no enabled Extension declares as an entity kind or Component_Kind", () => {
    const fixture = isolateWith((operation) => {
      operation.targetKind = FIXTURE_KINDS.cable;
    });
    expectOneFault(
      [compute, fixture],
      {
        type: "operation-target-kind",
        extensions: [FIXTURE_EXTENSION_NAME],
        kinds: [FIXTURE_KINDS.cable],
        operation: FIXTURE_OPERATIONS.isolate,
      },
      FIXTURE_EXTENSION_NAME,
      String(FIXTURE_OPERATIONS.isolate),
      String(FIXTURE_KINDS.cable),
    );
  });

  it("reports a state field that the target kind does not declare", () => {
    const fixture = isolateWith((operation) => {
      operation.validity.stateField = "colour";
    });
    expectOneFault(
      [compute, fixture],
      { type: "operation-state-field", kinds: [FIXTURE_KINDS.interface] },
      "colour",
      String(FIXTURE_KINDS.interface),
    );
  });

  it("reports entityState and conflictsWith on an entity kind target", () => {
    const changed = powerOnWith((operation) => {
      operation.validity.entityState = { field: "powerState", validFrom: ["Stopped"] };
      operation.conflictsWith = [op(COMPUTE_FEATURES.reboot)];
    });
    const faults = faultsOf([changed]);
    expect(faults.map(({ type, operation }) => [type, operation])).toEqual([
      ["operation-entity-part", COMPUTE_FEATURES.powerOn],
      ["operation-entity-part", COMPUTE_FEATURES.powerOn],
    ]);
    expect(faults[0]?.message).toContain("entity state");
    expect(faults[1]?.message).toContain("conflicting Operations");
  });

  it("reports an entity state field and a conflicting Operation of no entity kind of the Component_Kind", () => {
    const fixture = isolateWith((operation) => {
      operation.validity.entityState = { field: "maintenanceMode", validFrom: [true] };
      operation.conflictsWith = [
        op(COMPUTE_FEATURES.powerOff),
        op(COMPUTE_FEATURES.exitMaintenance),
      ];
    });
    const faults = faultsOf([compute, fixture]);
    expect(faults).toEqual([
      expect.objectContaining({
        type: "operation-entity-part",
        kinds: [FIXTURE_KINDS.interface, COMPUTE_KINDS.vm],
      }),
      expect.objectContaining({
        type: "operation-entity-part",
        kinds: [FIXTURE_KINDS.interface, COMPUTE_KINDS.vm],
      }),
    ]);
    expect(faults[0]?.message).toContain("maintenanceMode");
    expect(faults[1]?.message).toContain(COMPUTE_FEATURES.exitMaintenance);
  });

  it("reports a Capability_Set feature that no enabled Extension declares", () => {
    const fixture = isolateWith((operation) => {
      operation.feature = "fixture-missing" as FeatureId;
    });
    expectOneFault([compute, fixture], { type: "operation-feature" }, "fixture-missing");
  });

  it("reports a missing pending value outside the Compute_Extension", () => {
    const fixture = isolateWith((operation) => {
      delete operation.pendingValue;
    });
    expectOneFault(
      [compute, fixture],
      { type: "operation-pending-value", operation: FIXTURE_OPERATIONS.isolate },
      FIXTURE_EXTENSION_NAME,
      "pending value",
    );
  });

  it("reports an impact statement that does not parse", () => {
    const fixture = isolateWith((operation) => {
      if (operation.disruptive) operation.impactStatement = "Interface {target.address stops.";
    });
    expectOneFault([compute, fixture], { type: "operation-impact-statement" }, "does not parse");
  });

  it("reports impact statement placeholders that name undeclared fields", () => {
    const fixture = isolateWith((operation) => {
      if (operation.disruptive) {
        operation.impactStatement = "{target.colour} of {entity.flavour} on {entity.vcpuCount}.";
      }
    });
    const faults = faultsOf([compute, fixture]);
    expect(faults.map(({ type }) => type)).toEqual([
      "operation-impact-statement",
      "operation-impact-statement",
    ]);
    expect(faults[0]?.message).toContain("{target.colour}");
    expect(faults[1]?.message).toContain("{entity.flavour}");
  });

  it("passes a non-disruptive Operation with a valid impact statement (network-topology design choice 9)", () => {
    const changed = powerOnWith((operation) => {
      if (operation.disruptive) {
        throw new Error("Power_On is not a Disruptive_Operation");
      }
      operation.impactStatement = "The VM with {target.vcpuCount} vCPUs starts on {groupEntities}.";
    });
    expect(validateDeclarations(input([changed, fixtureDeclaration])).ok).toBe(true);
  });

  it("reports a non-disruptive Operation's impact statement placeholder that names an undeclared field", () => {
    const changed = powerOnWith((operation) => {
      if (!operation.disruptive) operation.impactStatement = "The VM {target.colour} starts.";
    });
    expectOneFault(
      [changed],
      {
        type: "operation-impact-statement",
        extensions: [COMPUTE_EXTENSION_NAME],
        operation: op(COMPUTE_FEATURES.powerOn),
        kinds: [COMPUTE_KINDS.vm],
      },
      "{target.colour}",
      COMPUTE_FEATURES.powerOn,
    );
  });

  it("reports an {entity.<field>} placeholder on an entity kind target", () => {
    const changed = structuredClone(compute);
    const powerOff = changed.operations.find(({ name }) => name === op(COMPUTE_FEATURES.powerOff));
    if (powerOff?.disruptive) powerOff.impactStatement = "{entity.powerState} stops.";
    expectOneFault(
      [changed],
      { type: "operation-impact-statement", extensions: [COMPUTE_EXTENSION_NAME] },
      "{entity.powerState}",
    );
  });

  it("reports an Operation name that another enabled declaration already declares", () => {
    const fixture = isolateWith((operation) => {
      operation.name = op(COMPUTE_FEATURES.reboot);
    });
    // The renamed Operation is still listed under its feature by its old name, which no check reads.
    expectOneFault(
      [compute, fixture],
      {
        type: "duplicate-operation",
        extensions: [FIXTURE_EXTENSION_NAME, COMPUTE_EXTENSION_NAME],
        operation: COMPUTE_FEATURES.reboot,
      },
      FIXTURE_EXTENSION_NAME,
      COMPUTE_EXTENSION_NAME,
    );
  });

  it("reports only the target kind where it is undeclared, not the parts that depend on it", () => {
    const fixture = isolateWith((operation) => {
      operation.targetKind = kind("Fixture_Missing");
      operation.validity.stateField = "colour";
    });
    expect(faultsOf([compute, fixture]).map(({ type }) => type)).toEqual(["operation-target-kind"]);
  });
});
