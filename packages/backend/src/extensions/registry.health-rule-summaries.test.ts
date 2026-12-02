// Unit tests of the Health_Rule summaries (hall-polish tasks.md, task 26.1; Req 11.14, 11.15): the
// length check of a default rule's summary at startup, the length check of a configured rule's
// summary in the Backend_Configuration schema, and the summaries in the public parts.
import {
  COMPUTE_KINDS,
  configuredHealthRuleSchema,
  type ExtensionModule,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_HEALTH_RULES,
  FIXTURE_KINDS,
  fixtureDeclaration,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";
import { buildExtensionRegistry, type RegistryConfig } from "./registry.js";

const ENABLE_FIXTURE: RegistryConfig = {
  extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
};

/** The fixture module whose default rule `fixture-port-down` has the given summary. */
function fixtureWithSummary(summary: string): ExtensionModule {
  const declaration = structuredClone(fixtureDeclaration);
  for (const rule of declaration.healthRules) {
    if (rule.id === FIXTURE_HEALTH_RULES.portDown) {
      rule.summary = summary;
    }
  }
  return { ...fixtureExtension, declaration };
}

describe("Health_Rule summaries (hall-polish Req 11.14, 11.15)", () => {
  it.each([0, 81])("aborts startup on a default rule's summary of %i characters", (length) => {
    const result = buildExtensionRegistry(ENABLE_FIXTURE, [
      computeExtension,
      fixtureWithSummary("x".repeat(length)),
    ]);

    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.faults).toEqual([
      expect.objectContaining({
        type: "health-rule-summary",
        extensions: [FIXTURE_EXTENSION_NAME],
        healthRule: FIXTURE_HEALTH_RULES.portDown,
        value: length,
        range: { min: 1, max: 80 },
      }),
    ]);
  });

  it("accepts a configured rule's summary of 1 to 80 characters and rejects one outside", () => {
    const rule = (summary: string) => ({
      id: "configured",
      kinds: [COMPUTE_KINDS.vm],
      conditions: [{ signal: "status", op: "equals", value: "fault" }],
      result: "Critical",
      summary,
    });

    expect(configuredHealthRuleSchema.safeParse(rule("x")).success).toBe(true);
    expect(configuredHealthRuleSchema.safeParse(rule("x".repeat(80))).success).toBe(true);
    expect(configuredHealthRuleSchema.safeParse(rule("")).success).toBe(false);
    expect(configuredHealthRuleSchema.safeParse(rule("x".repeat(81))).success).toBe(false);
  });

  it("publishes default summaries with their Extension and configured ones with each Extension of a listed kind", () => {
    const result = buildExtensionRegistry(
      {
        ...ENABLE_FIXTURE,
        healthRules: [
          { id: "vm-only", kinds: [COMPUTE_KINDS.vm], summary: "VM rule" },
          { id: "both", kinds: [FIXTURE_KINDS.port, COMPUTE_KINDS.host], summary: "Shared rule" },
          { id: "no-summary", kinds: [FIXTURE_KINDS.port] },
        ],
      },
      [computeExtension, fixtureWithSummary("Port is down")],
    );
    if (!result.ok) throw new Error(result.faults.map(({ message }) => message).join("\n"));
    const parts = result.registry.publicParts();
    const summariesOf = (name: string) =>
      parts.find((part) => part.name === name)?.healthRuleSummaries;

    expect(summariesOf(FIXTURE_EXTENSION_NAME)).toStrictEqual({
      [FIXTURE_HEALTH_RULES.portDown]: "Port is down",
      both: "Shared rule",
    });
    expect(summariesOf(COMPUTE_EXTENSION_NAME)).toMatchObject({
      "vm-only": "VM rule",
      both: "Shared rule",
    });
    expect(summariesOf(COMPUTE_EXTENSION_NAME)).not.toHaveProperty("no-summary");
  });

  it("leaves healthRuleSummaries out where no rule of the Extension has a summary", () => {
    const result = buildExtensionRegistry(ENABLE_FIXTURE, [computeExtension, fixtureExtension]);
    if (!result.ok) throw new Error(result.faults.map(({ message }) => message).join("\n"));
    const fixture = result.registry
      .publicParts()
      .find(({ name }) => name === FIXTURE_EXTENSION_NAME);

    expect(fixture).not.toHaveProperty("healthRuleSummaries");
  });
});
