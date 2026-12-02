// Feature: vm-operations, Property 15: Simulated permission rule.
//
// For any User groups and `operationPermittedGroups` setting, the Simulated_Adapter answers
// Permitted for every Operation exactly when the setting is absent or empty or shares a group with
// the User's groups, and Refused otherwise.
import type { OperationTarget } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  operationNamesArb,
  permittedGroupsArb,
  userGroupsArb,
} from "../../../test/support/arb/simulated-permission.js";
import { SimulatedCloudCredentials } from "../../auth/cloud-identity/simulated-flow.js";
import { createSimulatedOperations, simulatedPermission } from "./simulated-operations.js";

const RUNS = 200;

function credentialsWith(groups: readonly string[]): SimulatedCloudCredentials {
  return new SimulatedCloudCredentials({
    user: { issuer: "https://idp.example.com", subject: "u1", displayName: "Ana Ruiz" },
    groups,
  });
}

/** The rule of Req 1.2, written independently of the implementation. */
function expected(
  permittedGroups: readonly string[] | undefined,
  userGroups: readonly string[],
): "Permitted" | "Refused" {
  if (permittedGroups === undefined || permittedGroups.length === 0) return "Permitted";
  const user = new Set(userGroups);
  return permittedGroups.some((group) => user.has(group)) ? "Permitted" : "Refused";
}

const TARGET = { kind: "vm", providerId: "i-1", fields: {} } as unknown as OperationTarget;

describe("Feature: vm-operations, Property 15: Simulated permission rule", () => {
  /** **Validates: Requirements 1.2** */
  it("simulatedPermission is Permitted exactly when the setting is absent, empty, or shares a group", () => {
    fc.assert(
      fc.property(permittedGroupsArb, userGroupsArb, (permittedGroups, userGroups) => {
        expect(simulatedPermission(permittedGroups, credentialsWith(userGroups))).toBe(
          expected(permittedGroups, userGroups),
        );
      }),
      { numRuns: RUNS },
    );
  });

  /** **Validates: Requirements 1.2** */
  it("checkPermissions answers the same permission for every Operation asked", async () => {
    await fc.assert(
      fc.asyncProperty(
        permittedGroupsArb,
        userGroupsArb,
        operationNamesArb,
        async (permittedGroups, userGroups, operations) => {
          const simulated = createSimulatedOperations({
            settings: {
              ...(permittedGroups === undefined
                ? {}
                : { operationPermittedGroups: permittedGroups }),
            },
            seed: 1,
            changes: [],
            world: { targetOf: () => undefined, apply: () => false, applyTo: () => false },
            timers: { setTimeout: () => {} },
          });
          const answers = await simulated.checkPermissions(
            TARGET,
            operations,
            credentialsWith(userGroups),
          );
          const want = expected(permittedGroups, userGroups);
          expect([...answers.keys()]).toEqual(operations);
          for (const operation of operations) {
            expect(answers.get(operation)).toBe(want);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });
});
