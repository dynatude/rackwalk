// Feature: keyless-connections, Property 4: AssumeRole input.
// For any AWS Cloud_Connection identifier, `roleArn`, ExternalId, and origin (saved of any
// Connection_Kind, or Backend_Configuration with or without an `externalId` Secret_Reference),
// `assumeRoleInput` gives: for a saved Cloud_Connection, the deployment's ExternalId and
// `roleSessionName(id)`; for a Backend_Configuration Cloud_Connection, the `externalId` value where
// it names one and none otherwise, and `rackwalk-read`. `roleSessionName(id)` matches
// `[\w+=,.@-]{2,64}`, equals `rackwalk-<id>` where that string matches, and differs for different
// identifiers.
//
// **Validates: Requirements 2.15, 3.4, 3.15**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbAssumeRoleCase,
  arbConnectionIdentifier,
  STS_SESSION_NAME_PATTERN,
} from "../../../test/support/arb/keyless.js";
import { SecretValue } from "../../config/secrets.js";
import {
  type AssumeRoleOrigin,
  assumeRoleInput,
  CONFIGURED_ROLE_SESSION_NAME,
  roleSessionName,
} from "./assume-role-input.js";

const RUNS = { numRuns: 200 };

describe("Property 4: AssumeRole input", () => {
  it("gives the input of the origin", () => {
    fc.assert(
      fc.property(arbAssumeRoleCase, ({ origin, roleArn, deploymentExternalId }) => {
        const values: Record<string, SecretValue> = { roleArn: new SecretValue(roleArn) };
        if (origin.kind === "configured" && origin.externalId !== undefined) {
          values.externalId = new SecretValue(origin.externalId);
        }
        const assumeOrigin: AssumeRoleOrigin = { kind: origin.kind, id: origin.id };
        let asked = 0;
        const input = assumeRoleInput(assumeOrigin, values, () => {
          asked += 1;
          return deploymentExternalId;
        });
        if (origin.kind === "saved") {
          expect(input).toStrictEqual({
            RoleArn: roleArn,
            RoleSessionName: roleSessionName(origin.id),
            ExternalId: deploymentExternalId,
          });
          expect(asked).toBe(1);
        } else {
          expect(input).toStrictEqual({
            RoleArn: roleArn,
            RoleSessionName: CONFIGURED_ROLE_SESSION_NAME,
            ...(origin.externalId !== undefined ? { ExternalId: origin.externalId } : {}),
          });
          expect(asked).toBe(0);
        }
      }),
      RUNS,
    );
  });

  it("gives a session name that STS accepts, the plain one where it fits", () => {
    fc.assert(
      fc.property(arbConnectionIdentifier, (id) => {
        const name = roleSessionName(id);
        expect(name).toMatch(STS_SESSION_NAME_PATTERN);
        const plain = `rackwalk-${id}`;
        if (STS_SESSION_NAME_PATTERN.test(plain)) expect(name).toBe(plain);
      }),
      RUNS,
    );
  });

  it("gives different session names for different identifiers", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(arbConnectionIdentifier, { minLength: 2, maxLength: 2 }),
        ([a, b]) => {
          expect(roleSessionName(a as string)).not.toBe(roleSessionName(b as string));
        },
      ),
      RUNS,
    );
  });
});
