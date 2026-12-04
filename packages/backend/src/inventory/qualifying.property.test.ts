// Property test of the qualifying predicate (keyless-connections tasks.md, task 13.2; design
// choice 6).
//
// Feature: keyless-connections, Property 6: Qualifying_Cloud_Identity
// **Validates: Requirements 2.10**
//
// The generated Cloud_Connections are of every adapter type and Connection_Kind, with the saved
// sign-in values present, empty, or absent. The Cloud_Identities come from small pools around the
// saved values (the saved one, another letter case, another value), and on Azure the kept
// permissions answer is for the saved subscription, the saved one in another letter case, another
// subscription, or absent. The oracle restates Property 6 on its own terms.
import type { CloudAdapterType, ConnectionKind, ProviderPermission } from "@rackwalk/contract";
import { CONNECTION_KINDS } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbAwsAccountId, arbAzurePermissions } from "../../test/support/arb/keyless.js";
import {
  isQualifyingCloudIdentity,
  type QualifyingCandidate,
  type QualifyingConnection,
} from "./qualifying.js";

const READ_SUFFIX = "/read";

function grantsEveryRead(actions: readonly string[]): boolean {
  return actions.some((action) => {
    const lower = action.trim().toLowerCase();
    return lower === "*" || lower === "*/read";
  });
}

/** Whether a wildcard pattern matches at least one action that ends in `/read`. */
function matchesSomeRead(pattern: string): boolean {
  const lower = pattern.trim().toLowerCase();
  const star = lower.lastIndexOf("*");
  if (star < 0) return lower.endsWith(READ_SUFFIX);
  const tail = lower.slice(star + 1);
  return tail.endsWith(READ_SUFFIX) || READ_SUFFIX.endsWith(tail);
}

function permissionsGrantAllReads(permissions: readonly ProviderPermission[]): boolean {
  return permissions.some(
    (entry) =>
      grantsEveryRead(entry.actions ?? []) && !(entry.notActions ?? []).some(matchesSomeRead),
  );
}

// ---------------------------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------------------------

const ROLE = "RackwalkReadOnly";
const OTHER_ACCOUNT = "444455556666";

/** A saved option: present (most often), empty, or absent. */
function arbSaved(value: fc.Arbitrary<string>): fc.Arbitrary<string | undefined> {
  return fc.oneof(
    { arbitrary: value, weight: 6 },
    { arbitrary: fc.constant(""), weight: 1 },
    { arbitrary: fc.constant(undefined), weight: 1 },
  );
}

interface Saved {
  readonly accountId: string | undefined;
  readonly roleName: string | undefined;
  readonly tenantId: string | undefined;
  readonly subscriptionId: string | undefined;
}

interface Case {
  readonly adapterType: CloudAdapterType;
  readonly connectionKind: ConnectionKind | undefined;
  readonly hasSignIn: boolean;
  readonly saved: Saved;
  readonly candidate: QualifyingCandidate;
}

const arbAdapterType = fc.constantFrom<CloudAdapterType>("aws", "azure", "simulated");

const arbConnectionKindOrNone: fc.Arbitrary<ConnectionKind | undefined> = fc.oneof(
  { arbitrary: fc.constant<ConnectionKind>("quick-connect"), weight: 4 },
  {
    arbitrary: fc.constantFrom<ConnectionKind | undefined>(...CONNECTION_KINDS, undefined),
    weight: 1,
  },
);

const arbSavedValues: fc.Arbitrary<Saved> = fc.record({
  accountId: arbSaved(arbAwsAccountId),
  roleName: arbSaved(fc.constantFrom(ROLE, "rackwalk-backend", "ReadOnly")),
  tenantId: arbSaved(fc.uuid({ version: 4 })),
  subscriptionId: arbSaved(fc.uuid({ version: 4 })),
});

/** The saved value, the saved value in another letter case, or another value. */
function aroundSaved(saved: string | undefined, other: fc.Arbitrary<string>): fc.Arbitrary<string> {
  const base = saved !== undefined && saved !== "" ? saved : undefined;
  if (base === undefined) return other;
  return fc.oneof(
    { arbitrary: fc.constant(base), weight: 3 },
    { arbitrary: fc.constantFrom(base.toUpperCase(), base.toLowerCase()), weight: 1 },
    { arbitrary: other, weight: 1 },
  );
}

function arbCandidate(saved: Saved): fc.Arbitrary<QualifyingCandidate> {
  const aws = fc.record({
    provider: fc.constant("aws" as const),
    accountId: aroundSaved(saved.accountId, fc.constantFrom(OTHER_ACCOUNT, "")),
    roleName: aroundSaved(saved.roleName, fc.constantFrom("Operator", ROLE.toLowerCase(), "")),
  });
  const azure = fc
    .record({
      tenantId: aroundSaved(saved.tenantId, fc.uuid({ version: 4 })),
      kept: fc.option(
        fc.record({
          subscriptionId: aroundSaved(saved.subscriptionId, fc.uuid({ version: 4 })),
          permissions: arbAzurePermissions,
        }),
        { nil: undefined, freq: 4 },
      ),
    })
    .map(
      ({ tenantId, kept }): QualifyingCandidate =>
        kept === undefined
          ? { provider: "azure", tenantId }
          : { provider: "azure", tenantId, permissions: kept },
    );
  return fc.oneof(aws, azure);
}

const arbCase: fc.Arbitrary<Case> = fc
  .record({
    adapterType: arbAdapterType,
    connectionKind: arbConnectionKindOrNone,
    hasSignIn: fc.oneof(
      { arbitrary: fc.constant(true), weight: 6 },
      { arbitrary: fc.constant(false), weight: 1 },
    ),
    saved: arbSavedValues,
  })
  .chain((base) => arbCandidate(base.saved).map((candidate) => ({ ...base, candidate })));

function toConnection(c: Case): QualifyingConnection {
  const options: Record<string, string> = {};
  for (const [name, value] of Object.entries(c.saved)) {
    if (value !== undefined) options[name] = value;
  }
  return {
    adapterType: c.adapterType,
    ...(c.connectionKind !== undefined ? { connectionKind: c.connectionKind } : {}),
    ...(c.hasSignIn ? { cloudSignIn: { options, credentials: {} } } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Oracle: Property 6
// ---------------------------------------------------------------------------------------------

function present(c: Case, value: string | undefined): string | undefined {
  return c.hasSignIn && value !== undefined && value !== "" ? value : undefined;
}

function expected(c: Case): boolean {
  if (c.connectionKind !== "quick-connect") return false;
  const { candidate } = c;
  if (c.adapterType === "aws" && candidate.provider === "aws") {
    const accountId = present(c, c.saved.accountId);
    const roleName = present(c, c.saved.roleName);
    return (
      accountId !== undefined &&
      roleName !== undefined &&
      candidate.accountId === accountId &&
      candidate.roleName === roleName
    );
  }
  if (c.adapterType === "azure" && candidate.provider === "azure") {
    const tenantId = present(c, c.saved.tenantId);
    const subscriptionId = present(c, c.saved.subscriptionId);
    const kept = candidate.permissions;
    return (
      tenantId !== undefined &&
      subscriptionId !== undefined &&
      kept !== undefined &&
      candidate.tenantId.toLowerCase() === tenantId.toLowerCase() &&
      kept.subscriptionId.toLowerCase() === subscriptionId.toLowerCase() &&
      permissionsGrantAllReads(kept.permissions)
    );
  }
  return false;
}

describe("isQualifyingCloudIdentity (Property 6)", () => {
  it("holds exactly as Property 6 states, on AWS and on Azure", () => {
    fc.assert(
      fc.property(arbCase, (c) => {
        expect(isQualifyingCloudIdentity(toConnection(c), c.candidate)).toBe(expected(c));
      }),
      { numRuns: 300 },
    );
  });
});
