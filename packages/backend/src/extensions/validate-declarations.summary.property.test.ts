// Feature: hall-polish, Property 32: Health_Rule summary length.
// For all strings given as the summary of a default Health_Rule of an Extension_Declaration or of
// a configured Health_Rule of the Backend_Configuration, the Rackwalk_Backend accepts a summary of
// 1 to 80 characters and aborts startup on a summary outside that length, through the declaration
// validator and the Backend_Configuration schema.
//
// **Validates: Requirements 11.14**
//
// The summaries come from `arbSummary` (0 to 200 characters, weighted to the boundaries). For the
// declaration validator, each case is a valid declaration set of task 3.6 with the
// Compute_Extension among its declarations, so that it holds default Health_Rules, and one of those
// rules is given the generated summary. For the Backend_Configuration, the summary is set on an
// otherwise valid configured Health_Rule and parsed with `configuredHealthRuleSchema`.
import {
  configuredHealthRuleSchema,
  type ExtensionDeclaration,
  HEALTH_RULE_SUMMARY_MAX_LENGTH,
  HEALTH_RULE_SUMMARY_MIN_LENGTH,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbSummary,
  arbValidDeclarationSet,
  type DeclarationSetCase,
} from "../../test/support/arb/declarations.js";
import { computeExtension } from "./compute.js";
import { type DeclarationValidationInput, validateDeclarations } from "./validate-declarations.js";

/** Whether a summary has an accepted length: the oracle of the property. */
function acceptedLength(summary: string): boolean {
  return (
    summary.length >= HEALTH_RULE_SUMMARY_MIN_LENGTH &&
    summary.length <= HEALTH_RULE_SUMMARY_MAX_LENGTH
  );
}

/** A case as the validator's input, as in Property 30's test. */
function toValidationInput(c: DeclarationSetCase): DeclarationValidationInput {
  return {
    declarations: c.declarations,
    hostSlotsPerRack: c.hostSlotsPerRack,
    vmSlotsPerRack: c.vmSlotsPerRack,
    rackKindSlots: c.rackKindSlots,
    settings: c.extensionSettings,
    simulationCounts: [
      { connection: "Simulated test connection", extensionCounts: c.simulationCounts },
    ],
  };
}

/** The case with the Compute_Extension among its declarations, so that it has default rules. */
function withCompute(c: DeclarationSetCase): DeclarationSetCase {
  const name = computeExtension.declaration.name;
  if (c.declarations.some((declaration) => declaration.name === name)) {
    return c;
  }
  const compute = JSON.parse(JSON.stringify(computeExtension.declaration)) as ExtensionDeclaration;
  return { ...c, declarations: [compute, ...c.declarations] };
}

/** The numbers that a message holds as whole tokens. */
function numbersIn(message: string): number[] {
  return [...message.matchAll(/(?<![\w.-])-?\d+(?:,\d{3})*(?!\w)/g)].map(([token]) =>
    Number(token.replaceAll(",", "")),
  );
}

describe("Feature: hall-polish, Property 32: Health_Rule summary length", () => {
  it("the declaration validator accepts a default rule's summary of 1 to 80 characters and reports a health-rule-summary fault otherwise", () => {
    fc.assert(
      fc.property(arbValidDeclarationSet, fc.nat(), arbSummary, (generated, pick, summary) => {
        const c = withCompute(generated);
        const rules = c.declarations.flatMap((declaration) =>
          declaration.healthRules.map((rule) => ({ declaration, rule })),
        );
        const target = rules[pick % rules.length];
        if (target === undefined) {
          throw new Error("the case holds no default Health_Rule");
        }
        target.rule.summary = summary;

        const result = validateDeclarations(toValidationInput(c));

        if (acceptedLength(summary)) {
          expect(
            result.ok,
            `a ${summary.length}-character summary was rejected: ${JSON.stringify(
              result.ok ? [] : result.faults.map(({ message }) => message),
            )}`,
          ).toBe(true);
          return;
        }

        expect(result.ok, `a ${summary.length}-character summary was accepted`).toBe(false);
        const faults = result.ok ? [] : result.faults;
        // The summary is the only fault of the case, and the fault names it.
        expect(faults.map(({ type }) => type)).toEqual(["health-rule-summary"]);
        const [fault] = faults;
        expect(fault?.extensions).toEqual([target.declaration.name]);
        expect(fault?.healthRule).toBe(target.rule.id);
        expect(fault?.value).toBe(summary.length);
        expect(fault?.range).toMatchObject({
          min: HEALTH_RULE_SUMMARY_MIN_LENGTH,
          max: HEALTH_RULE_SUMMARY_MAX_LENGTH,
        });
        const message = fault?.message ?? "";
        expect(message).toContain(target.declaration.name);
        expect(message).toContain(target.rule.id);
        expect(numbersIn(message)).toEqual(
          expect.arrayContaining([
            summary.length,
            HEALTH_RULE_SUMMARY_MIN_LENGTH,
            HEALTH_RULE_SUMMARY_MAX_LENGTH,
          ]),
        );
        // The fault reports the length, not the summary text.
        if (summary.length > 0) {
          expect(message).not.toContain(summary);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("the Backend_Configuration schema accepts a configured rule's summary of 1 to 80 characters and refuses it otherwise", () => {
    fc.assert(
      fc.property(arbSummary, (summary) => {
        const parsed = configuredHealthRuleSchema.safeParse({
          id: "configured-rule",
          kinds: ["VM"],
          conditions: [{ signal: "statusCheck", op: "equals", value: "failed" }],
          result: "Degraded",
          summary,
        });

        if (acceptedLength(summary)) {
          expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
          expect(parsed.data?.summary).toBe(summary);
          return;
        }

        expect(parsed.success, `a ${summary.length}-character summary was accepted`).toBe(false);
        const issues = parsed.error?.issues ?? [];
        // Only the summary is at fault, and its issue states the allowed length.
        expect(issues.map(({ path }) => path)).toEqual([["summary"]]);
        expect(numbersIn(issues[0]?.message ?? "")).toEqual(
          expect.arrayContaining([HEALTH_RULE_SUMMARY_MIN_LENGTH, HEALTH_RULE_SUMMARY_MAX_LENGTH]),
        );
      }),
      { numRuns: 300 },
    );
  });
});
