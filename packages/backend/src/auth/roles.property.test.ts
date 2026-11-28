// Feature: access-and-audit, Property 3: Role assignment from Identity_Provider groups.
// For all group lists and group-to-Role mappings, `assignRole` returns Administrator when any of
// the groups maps to Administrator, otherwise Member when any maps to Member, otherwise no Role;
// in particular groups that map to both Roles give Administrator, and groups that map to no Role
// give no Role.
//
// **Validates: Requirements 1.3, 1.4, 1.5**
//
// The reference below states the rule of Property 3 directly over the arrays, with exact,
// case-sensitive string equality (design choice 7), and does not share code with `roles.ts`.
// Near misses of mapped group names (case-differing or space-padded) must never match.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbGroups,
  arbRoleGroupCase,
  arbRoleGroupMapping,
  nearMissesOf,
  type RoleGroupCase,
} from "../../test/support/arb/access.js";
import { assignRole, type RoleGroupMapping } from "./roles.js";

/** Whether any of `groups` is exactly one of `mapped`. */
function anyMapped(groups: readonly string[], mapped: readonly string[]): boolean {
  return groups.some((group) => mapped.some((name) => name === group));
}

/** The Role that Property 3 states. */
function referenceRole(
  groups: readonly string[],
  roleGroups: RoleGroupMapping,
): "Administrator" | "Member" | undefined {
  if (anyMapped(groups, roleGroups.Administrator)) return "Administrator";
  if (anyMapped(groups, roleGroups.Member)) return "Member";
  return undefined;
}

/** Both arbitraries of task 4.4: one shared pool, and independent groups and mappings. */
const arbCase: fc.Arbitrary<RoleGroupCase> = fc.oneof(
  { arbitrary: arbRoleGroupCase, weight: 3 },
  {
    arbitrary: fc.record({ groups: arbGroups, roleGroups: arbRoleGroupMapping }),
    weight: 1,
  },
);

describe("Feature: access-and-audit, Property 3: Role assignment from Identity_Provider groups", () => {
  it("assignRole returns Administrator, else Member, else no Role, by exact group match", () => {
    fc.assert(
      fc.property(arbCase, ({ groups, roleGroups }) => {
        const role = assignRole(groups, roleGroups);
        expect(role).toBe(referenceRole(groups, roleGroups));

        // Each clause of Property 3 on its own.
        const toAdministrator = anyMapped(groups, roleGroups.Administrator);
        const toMember = anyMapped(groups, roleGroups.Member);
        if (toAdministrator) {
          // Req 1.4: also where a group maps to Member, or the same group to both Roles.
          expect(role).toBe("Administrator");
        } else if (toMember) {
          expect(role).toBe("Member");
        } else {
          // Req 1.5: groups that map to no Role give no Role.
          expect(role).toBeUndefined();
        }
      }),
      { numRuns: 500 },
    );
  });

  it("a group listed under both Roles gives Administrator", () => {
    fc.assert(
      fc.property(arbCase, fc.string({ maxLength: 24 }), ({ groups, roleGroups }, shared) => {
        const mapping: RoleGroupMapping = {
          Member: [...roleGroups.Member, shared],
          Administrator: [shared, ...roleGroups.Administrator],
        };
        expect(assignRole([...groups, shared], mapping)).toBe("Administrator");
      }),
      { numRuns: 200 },
    );
  });

  it("near misses of mapped group names never match", () => {
    fc.assert(
      fc.property(arbRoleGroupMapping, (roleGroups) => {
        const mapped = new Set([...roleGroups.Member, ...roleGroups.Administrator]);
        const nearMisses = [...mapped]
          .flatMap(nearMissesOf)
          .filter((variant) => !mapped.has(variant));
        expect(assignRole(nearMisses, roleGroups)).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  it("adding unmapped near misses to the groups leaves the Role unchanged", () => {
    fc.assert(
      fc.property(arbCase, ({ groups, roleGroups }) => {
        const mapped = new Set([...roleGroups.Member, ...roleGroups.Administrator]);
        const nearMisses = [...mapped]
          .flatMap(nearMissesOf)
          .filter((variant) => !mapped.has(variant));
        expect(assignRole([...groups, ...nearMisses], roleGroups)).toBe(
          assignRole(groups, roleGroups),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("generates every outcome: Administrator, Member, and no Role", () => {
    const cases = fc.sample(arbCase, { numRuns: 1_000, seed: 3_003 });
    const outcomes = new Set(
      cases.map(({ groups, roleGroups }) => assignRole(groups, roleGroups) ?? "none"),
    );
    expect([...outcomes].sort()).toStrictEqual(["Administrator", "Member", "none"]);
    // Groups that map to both Roles occur among the generated cases.
    expect(
      cases.some(
        ({ groups, roleGroups }) =>
          anyMapped(groups, roleGroups.Administrator) && anyMapped(groups, roleGroups.Member),
      ),
    ).toBe(true);
  });
});
