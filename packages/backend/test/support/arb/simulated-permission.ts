// Arbitraries for the simulated permission rule (vm-operations Property 15, Req 1.2).
//
// Groups come from a small pool, so that the User's groups and the `operationPermittedGroups`
// setting overlap in some cases and are disjoint in others.
import type { OperationName } from "@rackwalk/contract";
import fc from "fast-check";

/** The pool of Identity_Provider group names. */
export const GROUP_POOL = ["ops", "dev", "sre", "admins", "audit", "net"] as const;

/** One Identity_Provider group name, mostly from the pool and sometimes any string. */
export const groupArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...GROUP_POOL) },
  { weight: 1, arbitrary: fc.string({ maxLength: 8 }) },
);

/** A User's Identity_Provider groups. */
export const userGroupsArb: fc.Arbitrary<string[]> = fc.array(groupArb, { maxLength: 4 });

/** The `operationPermittedGroups` setting: absent, empty, or a list of groups. */
export const permittedGroupsArb: fc.Arbitrary<string[] | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant<string[]>([]),
  fc.array(groupArb, { minLength: 1, maxLength: 4 }),
);

/** A list of Operation names, including names that Extensions might declare. */
export const operationNamesArb: fc.Arbitrary<OperationName[]> = fc.uniqueArray(
  fc
    .constantFrom(
      "Power_On",
      "Power_Off",
      "Force_Power_Off",
      "Reboot",
      "Suspend",
      "Resume",
      "Enter_Maintenance",
      "Exit_Maintenance",
      "Connect_Interface",
      "Disconnect_Interface",
    )
    .map((name) => name as OperationName),
  { maxLength: 10 },
);
