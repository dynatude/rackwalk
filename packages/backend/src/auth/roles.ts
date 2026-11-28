// Role assignment from Identity_Provider groups (access-and-audit design.md, design choice 7).
//
// Pure: no clock, no I/O. The Auth_Service calls it once, at sign-in, with the groups that the
// ID token carries and the `access.roleGroups` mapping of the Backend_Configuration (Req 1.3).
import type { Role, RoleGroupsConfig } from "@rackwalk/contract";

/**
 * The Identity_Provider groups of each Role. `RoleGroupsConfig` from the Backend_Configuration
 * fits this shape (checked below); the readonly form lets tests and callers pass frozen or
 * literal mappings.
 */
export type RoleGroupMapping = Readonly<{ [R in Role]: readonly string[] }>;

// Compile-time check: the configured mapping stays assignable to the one assignRole reads.
type ExpectTrue<T extends true> = T;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConfigFitsMapping = ExpectTrue<RoleGroupsConfig extends RoleGroupMapping ? true : false>;

/**
 * The Role to which `roleGroups` maps the User's `groups`:
 * - Administrator when any group is mapped to Administrator, also where another group or the
 *   same group is mapped to Member (Req 1.4);
 * - otherwise Member when any group is mapped to Member (Req 1.3);
 * - otherwise `undefined`: the groups map to no Role, and the Auth_Service denies access
 *   (Req 1.5).
 *
 * Group names compare exactly and case-sensitively, as the Identity_Provider sends them.
 */
export function assignRole(
  groups: readonly string[],
  roleGroups: RoleGroupMapping,
): Role | undefined {
  if (groups.length === 0) return undefined;
  if (anyGroupIn(groups, roleGroups.Administrator)) return "Administrator";
  if (anyGroupIn(groups, roleGroups.Member)) return "Member";
  return undefined;
}

function anyGroupIn(groups: readonly string[], mapped: readonly string[]): boolean {
  if (mapped.length === 0) return false;
  const set = new Set(mapped);
  return groups.some((group) => set.has(group));
}
