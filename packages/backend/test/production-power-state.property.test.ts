// Feature: administration, Property 12: Power_State mapping is total and follows the table
// **Validates: Requirements 2.6, 2.15, 2.20**
//
// For all provider power-state values, each Production_Adapter maps the value to exactly one
// Power_State following the table of Requirement 2: Running, Stopped, Suspended (for a hibernated
// VM), or Pending for the listed states, and Unknown for every value that matches none of them.
// The expected Power_State comes from an oracle written from the table, independent of the code.
import type { PowerState } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AWS_HIBERNATE_REASON_CODE, awsPowerState } from "../src/adapters/aws/power-state.js";
import {
  AZURE_HIBERNATED_CODE,
  azureInstanceViewState,
  azurePowerState,
} from "../src/adapters/azure/power-state.js";
import { arbProviderInstances } from "./support/arb/provider.js";

const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];

/** The AWS column of the table of Requirement 2. */
function awsTable(state: string | undefined, reason: string | undefined): PowerState {
  switch (state) {
    case "running":
      return "Running";
    case "stopped":
      return reason === "Client.UserInitiatedHibernate" ? "Suspended" : "Stopped";
    case "pending":
    case "stopping":
    case "shutting-down":
      return "Pending";
    default:
      return "Unknown";
  }
}

/** The Azure column of the table of Requirement 2. */
function azureTable(code: string | undefined, hibernated: boolean): PowerState {
  switch (code) {
    case "PowerState/running":
      return "Running";
    case "PowerState/deallocated":
      return hibernated ? "Suspended" : "Stopped";
    case "PowerState/stopped":
      return "Stopped";
    case "PowerState/starting":
    case "PowerState/stopping":
    case "PowerState/deallocating":
      return "Pending";
    default:
      return "Unknown";
  }
}

/** Arbitrary strings, prefixed variants, near-misses of documented values, and no value. */
const arbAnyValue = (prefix: string): fc.Arbitrary<string | undefined> =>
  fc.oneof(
    fc.string({ maxLength: 24 }),
    fc.string({ maxLength: 24 }).map((text) => `${prefix}${text}`),
    fc
      .constantFrom("Running", "RUNNING", " running", "running ", "Stopped", "PowerState/Running")
      .map((text) => (prefix === "" ? text : `${prefix}${text}`)),
    fc.constant(undefined),
  );

describe("Property 12: Power_State mapping is total and follows the table", () => {
  it("AWS: provider instance states map to exactly the table's Power_State", () => {
    fc.assert(
      fc.property(arbProviderInstances({ minLength: 1 }), (instances) => {
        for (const { aws } of instances) {
          const mapped = awsPowerState(aws.stateName, aws.stateReasonCode);
          expect(POWER_STATES).toContain(mapped);
          expect(mapped).toBe(awsTable(aws.stateName, aws.stateReasonCode));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("AWS: arbitrary state and reason strings map to one Power_State, Unknown off the table", () => {
    fc.assert(
      fc.property(
        arbAnyValue(""),
        fc.oneof(arbAnyValue(""), fc.constant(AWS_HIBERNATE_REASON_CODE)),
        (state, reason) => {
          const mapped = awsPowerState(state, reason);
          expect(POWER_STATES).toContain(mapped);
          expect(mapped).toBe(awsTable(state, reason));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("Azure: provider instance views map to exactly the table's Power_State", () => {
    fc.assert(
      fc.property(arbProviderInstances({ minLength: 1 }), (instances) => {
        for (const { azure } of instances) {
          const mapped = azurePowerState(azure.powerStateCode, azure.hibernated);
          expect(POWER_STATES).toContain(mapped);
          expect(mapped).toBe(azureTable(azure.powerStateCode, azure.hibernated));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("Azure: arbitrary codes map to one Power_State, Unknown off the table", () => {
    fc.assert(
      fc.property(arbAnyValue("PowerState/"), fc.boolean(), (code, hibernated) => {
        const mapped = azurePowerState(code, hibernated);
        expect(POWER_STATES).toContain(mapped);
        expect(mapped).toBe(azureTable(code, hibernated));
      }),
      { numRuns: 300 },
    );
  });

  it("Azure: the instance view status codes give the table's Power_State", () => {
    fc.assert(
      fc.property(arbProviderInstances({ minLength: 1 }), fc.boolean(), (instances, reversed) => {
        for (const { azure } of instances) {
          const codes = [
            "ProvisioningState/succeeded",
            ...(azure.powerStateCode?.startsWith("PowerState/") ? [azure.powerStateCode] : []),
            ...(azure.hibernated ? [AZURE_HIBERNATED_CODE] : []),
          ];
          const view = azureInstanceViewState(reversed ? [...codes].reverse() : codes);
          const expectedCode = azure.powerStateCode?.startsWith("PowerState/")
            ? azure.powerStateCode
            : undefined;
          expect(azurePowerState(view.powerStateCode, view.hibernated)).toBe(
            azureTable(expectedCode, azure.hibernated),
          );
        }
      }),
      { numRuns: 200 },
    );
  });
});
