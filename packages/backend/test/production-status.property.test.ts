// Property 13: Status mapping follows the table (administration design.md, "Correctness
// Properties"; tasks.md, task 7.13).
//
// For all provider status inputs, the Production_Adapter maps the input to exactly one of ok,
// warning, or fault following the table for its provider: impaired or customer-independent
// unavailability to fault, a scheduled event or degraded availability to warning, everything else,
// an undetermined or absent status included, to ok. The inputs come from `arbProviderInstances`,
// which gives documented values most of the time and arbitrary strings and absent values the rest.
// An instance without a status record maps as the VM readers map it, through an empty input.
//
// **Validates: Requirements 2.19**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type AwsStatusInput, awsStatus } from "../src/adapters/aws/status.js";
import { type AzureStatusInput, azureStatus } from "../src/adapters/azure/status.js";
import { arbProviderInstances } from "./support/arb/provider.js";

const STATUSES = ["ok", "warning", "fault"] as const;

/** The AWS table: an impaired check gives fault, a still-scheduled event warning, else ok. */
function expectedAws(input: AwsStatusInput): (typeof STATUSES)[number] {
  const checks = [input.instanceCheck, input.systemCheck, input.ebsCheck];
  if (checks.includes("impaired")) return "fault";
  const scheduled = (input.events ?? []).some((event) => {
    const description = event.description ?? "";
    return !description.startsWith("[Completed]") && !description.startsWith("[Canceled]");
  });
  return scheduled ? "warning" : "ok";
}

/** Whether an Azure reason type names an action of the customer, in any spelling. */
function isCustomerAction(reasonType: string | undefined): boolean {
  if (reasonType === undefined) return false;
  const letters = reasonType.toLowerCase().replace(/[^a-z]/g, "");
  return letters === "userinitiated" || letters === "customerinitiated";
}

/** The Azure table: Unavailable not caused by the customer gives fault, Degraded warning, else ok. */
function expectedAzure(input: AzureStatusInput): (typeof STATUSES)[number] {
  if (input.availabilityState === "Unavailable") {
    return isCustomerAction(input.reasonType) ? "ok" : "fault";
  }
  return input.availabilityState === "Degraded" ? "warning" : "ok";
}

describe("Property 13: Status mapping follows the table", () => {
  it("maps every AWS status input to exactly one status, as the AWS table gives", () => {
    fc.assert(
      fc.property(arbProviderInstances({ minLength: 1 }), (instances) => {
        for (const instance of instances) {
          const input = instance.aws.status ?? {};
          const status = awsStatus(input);
          expect(STATUSES).toContain(status);
          expect(status).toBe(expectedAws(input));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("maps every Azure status input to exactly one status, as the Azure table gives", () => {
    fc.assert(
      fc.property(arbProviderInstances({ minLength: 1 }), (instances) => {
        for (const instance of instances) {
          const input = instance.azure.availability ?? {};
          const status = azureStatus(input);
          expect(STATUSES).toContain(status);
          expect(status).toBe(expectedAzure(input));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("reaches every row of both tables", () => {
    // The arbitrary covers each status for each provider, so the properties above test every row.
    const seen = { aws: new Set<string>(), azure: new Set<string>() };
    fc.assert(
      fc.property(arbProviderInstances({ minLength: 1 }), (instances) => {
        for (const instance of instances) {
          seen.aws.add(awsStatus(instance.aws.status ?? {}));
          seen.azure.add(azureStatus(instance.azure.availability ?? {}));
        }
      }),
      { numRuns: 200 },
    );
    expect([...seen.aws].sort()).toEqual([...STATUSES].sort());
    expect([...seen.azure].sort()).toEqual([...STATUSES].sort());
  });
});
