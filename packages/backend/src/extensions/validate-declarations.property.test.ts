// Feature: hall-model, Property 30: Extension_Declaration validation error conditions.
// For all Extension_Declarations that declare a duplicate or undeclared kind name, a
// cross-reference to an undeclared counterpart, an Equipment_Kind/Rack_Kind membership
// disagreement, a Rack_Slot count outside 1..48, an Equipment_Kind height exceeding every holding
// Rack_Kind's in-effect slot count, a Rack position other than first, middle, or last, a setting
// outside its declared range, or (across the enabled set) more than one fallback kind, startup
// aborts with a message naming the offending Extension and kinds or values; and for all
// declaration sets with none of these faults, startup proceeds.
//
// **Validates: Requirements 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.23, 9.26, 9.30**
//
// The cases come from the arbitraries of task 3.6, which also inject a simulation count outside its
// declared range (Req 1.28), a fault that the same validator reports. Each invalid case carries the
// label of its one injected fault and the Extension, kind, setting, and count names that the fault
// message must name. Beyond those names, the test checks the values that the criterion of each
// label has the message report: the allowed range (Req 9.6, 9.7, 9.26, 1.28), the height
// (Req 9.8), and the allowed values (Req 9.23).
import {
  type ExtensionDeclaration,
  RACK_POSITIONS,
  RACK_SLOT_COUNT_RANGE,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbExtensionDeclarations,
  type DeclarationSetCase,
  type FaultLabel,
  type InjectedFault,
} from "../../test/support/arb/declarations.js";
import {
  type DeclarationFaultType,
  type DeclarationValidationInput,
  validateDeclarations,
} from "./validate-declarations.js";

/** The Cloud_Connection whose Simulated_Adapter settings set the simulation counts of a case. */
const SIMULATED_CONNECTION = "Simulated test connection";

/** A case as the validator's input: the case's simulation counts belong to one Cloud_Connection. */
function toValidationInput(c: DeclarationSetCase): DeclarationValidationInput {
  return {
    declarations: c.declarations,
    hostSlotsPerRack: c.hostSlotsPerRack,
    vmSlotsPerRack: c.vmSlotsPerRack,
    rackKindSlots: c.rackKindSlots,
    settings: c.extensionSettings,
    simulationCounts: [{ connection: SIMULATED_CONNECTION, extensionCounts: c.simulationCounts }],
  };
}

/** The type of the validator fault that each injected fault must produce. */
const EXPECTED_FAULT_TYPE: Readonly<Record<FaultLabel, DeclarationFaultType>> = {
  "duplicate-kind-within": "duplicate-kind",
  "duplicate-kind-across": "duplicate-kind",
  "undeclared-reference": "undeclared-kind",
  "equipment-rack-disagree": "rack-membership-mismatch",
  "declared-slot-count-out-of-range": "declared-slot-count",
  "configured-slot-count-out-of-range": "configured-slot-count",
  "too-tall-equipment": "equipment-too-tall",
  "bad-rack-position": "rack-position",
  "setting-out-of-range": "setting-out-of-range",
  "simulation-count-out-of-range": "simulation-count-out-of-range",
  "second-fallback-kind": "multiple-fallback-kinds",
};

/** What a correct message must report: names and words as whole words, and numbers. */
interface ExpectedReport {
  readonly words: readonly string[];
  readonly numbers: readonly number[];
}

function found<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`the case holds no ${what}`);
  }
  return value;
}

/** The declaration of the Extension that the injected fault names first. */
function faultDeclaration(c: DeclarationSetCase, fault: InjectedFault): ExtensionDeclaration {
  const name = found(fault.extensions[0], "Extension name in its fault");
  return found(
    c.declarations.find((declaration) => declaration.name === name),
    `declaration of ${name}`,
  );
}

/** The numbers and words, beyond the recorded names, that the label's criterion has reported. */
function expectedValues(c: DeclarationSetCase, fault: InjectedFault): ExpectedReport {
  const name = found(fault.names[0], "kind, setting, or count name in its fault");
  switch (fault.label) {
    case "declared-slot-count-out-of-range":
    case "configured-slot-count-out-of-range":
      return { words: [], numbers: [RACK_SLOT_COUNT_RANGE.min, RACK_SLOT_COUNT_RANGE.max] };
    case "too-tall-equipment": {
      const equipment = found(
        faultDeclaration(c, fault).equipmentKinds.find((kind) => kind.name === name),
        `Equipment_Kind ${name}`,
      );
      return { words: [], numbers: [equipment.height] };
    }
    case "bad-rack-position":
      return { words: RACK_POSITIONS, numbers: [] };
    case "setting-out-of-range": {
      const setting = found(
        faultDeclaration(c, fault).settings.find((candidate) => candidate.name === name),
        `setting ${name}`,
      );
      return { words: [], numbers: [setting.min, setting.max] };
    }
    case "simulation-count-out-of-range": {
      const count = found(
        faultDeclaration(c, fault).simulation?.counts.find((candidate) => candidate.name === name),
        `simulation count ${name}`,
      );
      return { words: [], numbers: [count.min, count.max] };
    }
    default:
      return { words: [], numbers: [] };
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether the message holds the text as a whole word, so `Ext1` does not count for `Ext10`. */
function holdsWord(message: string, word: string): boolean {
  return new RegExp(`(?<!\\w)${escapeRegExp(word)}(?!\\w)`).test(message);
}

/** The numbers that the message holds as whole tokens, with thousands separators removed. */
function numbersIn(message: string): number[] {
  return [...message.matchAll(/(?<![\w.-])-?\d+(?:,\d{3})*(?:\.\d+)?(?!\w)/g)].map(([token]) =>
    Number(token.replaceAll(",", "")),
  );
}

/** What the message fails to report, empty where it reports everything expected. */
function missingFrom(message: string, expected: ExpectedReport): string[] {
  const numbers = numbersIn(message);
  return [
    ...expected.words.filter((word) => !holdsWord(message, word)),
    ...expected.numbers.filter((value) => !numbers.includes(value)).map(String),
  ];
}

describe("Feature: hall-model, Property 30: Extension_Declaration validation error conditions", () => {
  it("aborts on each injected fault with a message naming the Extension and the kinds or values, and passes every valid set", () => {
    fc.assert(
      fc.property(arbExtensionDeclarations, (c) => {
        const result = validateDeclarations(toValidationInput(c));
        const faults = result.ok ? [] : result.faults;
        const fault = c.fault;

        if (fault === undefined) {
          expect(
            result.ok,
            `a valid set was rejected: ${JSON.stringify(faults.map(({ message }) => message))}`,
          ).toBe(true);
          return;
        }

        expect(result.ok, `the injected fault ${fault.label} was not reported`).toBe(false);
        const expectedType = EXPECTED_FAULT_TYPE[fault.label];
        const candidates = faults.filter(({ type }) => type === expectedType);
        expect(
          candidates.length,
          `the injected fault ${fault.label} gave no ${expectedType} fault, only ${JSON.stringify(
            faults.map(({ type }) => type),
          )}`,
        ).toBeGreaterThan(0);

        const values = expectedValues(c, fault);
        const expected: ExpectedReport = {
          words: [...fault.extensions, ...fault.names, ...values.words],
          numbers: values.numbers,
        };
        const reports = candidates.map(({ message }) => ({
          message,
          missing: missingFrom(message, expected),
        }));
        expect(
          reports.some(({ missing }) => missing.length === 0),
          `no ${expectedType} message reports all of ${JSON.stringify(expected)}: ${JSON.stringify(
            reports,
          )}`,
        ).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });
});
