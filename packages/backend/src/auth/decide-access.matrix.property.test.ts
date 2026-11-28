// Feature: access-and-audit, Property 1: The access decision matches the Permission_Matrix.
// For all access declarations (public, session, action, page), Roles, and Session presence (none,
// or a Session with a Role), `decideAccess` returns `allow` for a public declaration; for a
// session or page declaration, `allow` with a Session and `unauthenticated` without one; and for
// an action declaration, `allow` exactly when a Session is present and `isPermitted(role, action)`
// holds, `unauthenticated` when no Session is present, and `forbidden` otherwise; and
// `isPermitted(role, action)` equals membership of the action in `PERMISSION_MATRIX[role]`.
//
// **Validates: Requirements 1.1, 1.2, 2.1, 2.2, 2.3**
//
// The reference table below is written out from the Permission_Matrix table of requirements.md,
// Requirement 2, row by row, and is not derived from `PERMISSION_MATRIX`. The test checks
// `decideAccess` against a reference decision built on that table, and checks `isPermitted` and
// `PERMISSION_MATRIX` against the table and against each other, as Property 1 states. Every
// combination is also checked once exhaustively beside the generated ones.
import {
  isPermitted,
  PERMISSION_MATRIX,
  RACKWALK_ACTIONS,
  type RackwalkAction,
  ROLES,
  type Role,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ALL_ACCESS_DECLARATIONS,
  ALL_ACCESS_SESSIONS,
  arbAccessDeclaration,
  arbAccessSession,
  arbRackwalkAction,
  arbRole,
} from "../../test/support/arb/access.js";
import {
  type AccessDecision,
  type AccessDeclaration,
  type AccessSession,
  decideAccess,
} from "./decide-access.js";

// ---------------------------------------------------------------------------------------------
// The Permission_Matrix of requirements.md, Requirement 2
// ---------------------------------------------------------------------------------------------

/** One row of the table: the action and the Yes or No of each Role column. */
interface MatrixRow {
  readonly row: string;
  readonly action: RackwalkAction;
  readonly Member: "Yes" | "No";
  readonly Administrator: "Yes" | "No";
}

const REQUIREMENTS_PERMISSION_MATRIX: readonly MatrixRow[] = [
  {
    row: "View every Data_Hall, with health and details",
    action: "view-data-halls",
    Member: "Yes",
    Administrator: "Yes",
  },
  {
    row: "Connect a Cloud_Identity and request Operations, which the provider permits or refuses",
    action: "use-cloud-identity",
    Member: "Yes",
    Administrator: "Yes",
  },
  {
    row: "Manage Cloud_Connections",
    action: "manage-cloud-connections",
    Member: "No",
    Administrator: "Yes",
  },
  {
    row: "Upload, apply, and export Layout_Definitions",
    action: "manage-layout-definitions",
    Member: "No",
    Administrator: "Yes",
  },
  {
    row: "Upload, apply, and export Topology_Definitions",
    action: "manage-topology-definitions",
    Member: "No",
    Administrator: "Yes",
  },
  {
    row: "See the errors and records that Rackwalk keeps for Administrators",
    action: "view-administrator-records",
    Member: "No",
    Administrator: "Yes",
  },
];

/** Whether the table of Requirement 2 permits `action` for `role`. */
function referencePermits(role: Role, action: RackwalkAction): boolean {
  const row = REQUIREMENTS_PERMISSION_MATRIX.find((entry) => entry.action === action);
  if (row === undefined) throw new Error(`The Permission_Matrix has no row for ${action}.`);
  return row[role] === "Yes";
}

/** The decision that Property 1 states, built on the reference table. */
function referenceDecision(declaration: AccessDeclaration, session: AccessSession): AccessDecision {
  switch (declaration.kind) {
    case "public":
      return "allow";
    case "session":
    case "page":
      return session === undefined ? "unauthenticated" : "allow";
    case "action":
      if (session === undefined) return "unauthenticated";
      return referencePermits(session.role, declaration.action) ? "allow" : "forbidden";
  }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 1: The access decision matches the Permission_Matrix", () => {
  it("the reference table has one row per RackwalkAction and the Roles of the contract", () => {
    expect(REQUIREMENTS_PERMISSION_MATRIX.map((entry) => entry.action).sort()).toStrictEqual(
      [...RACKWALK_ACTIONS].sort(),
    );
    expect([...ROLES].sort()).toStrictEqual(["Administrator", "Member"]);
  });

  it("decideAccess returns the decision of Property 1 for generated declarations and Sessions", () => {
    fc.assert(
      fc.property(arbAccessDeclaration, arbAccessSession, (declaration, session) => {
        const decision = decideAccess(declaration, session);
        expect(decision).toBe(referenceDecision(declaration, session));

        // Each clause of Property 1 on its own.
        if (declaration.kind === "public") {
          expect(decision).toBe("allow");
        } else if (declaration.kind === "session" || declaration.kind === "page") {
          expect(decision).toBe(session === undefined ? "unauthenticated" : "allow");
        } else if (session === undefined) {
          expect(decision).toBe("unauthenticated");
        } else {
          const permitted = isPermitted(session.role, declaration.action);
          expect(decision).toBe(permitted ? "allow" : "forbidden");
        }
      }),
      { numRuns: 500 },
    );
  });

  it("isPermitted equals membership in PERMISSION_MATRIX and the table of Requirement 2", () => {
    fc.assert(
      fc.property(arbRole, arbRackwalkAction, (role, action) => {
        const permitted = isPermitted(role, action);
        expect(permitted).toBe(PERMISSION_MATRIX[role].includes(action));
        expect(permitted).toBe(referencePermits(role, action));
      }),
      { numRuns: 200 },
    );
  });

  it("holds for every declaration, Session state, Role, and action", () => {
    for (const declaration of ALL_ACCESS_DECLARATIONS) {
      for (const session of ALL_ACCESS_SESSIONS) {
        expect({
          declaration,
          session,
          decision: decideAccess(declaration, session),
        }).toStrictEqual({
          declaration,
          session,
          decision: referenceDecision(declaration, session),
        });
      }
    }
    for (const role of ROLES) {
      for (const action of RACKWALK_ACTIONS) {
        expect({ role, action, permitted: isPermitted(role, action) }).toStrictEqual({
          role,
          action,
          permitted: referencePermits(role, action),
        });
        expect({ role, action, inMatrix: PERMISSION_MATRIX[role].includes(action) }).toStrictEqual({
          role,
          action,
          inMatrix: referencePermits(role, action),
        });
      }
    }
  });

  it("generates every declaration kind, every Session state, and every decision", () => {
    const cases = fc.sample(fc.tuple(arbAccessDeclaration, arbAccessSession), {
      numRuns: 1_000,
      seed: 1_001,
    });
    const kinds = new Set(cases.map(([declaration]) => declaration.kind));
    expect([...kinds].sort()).toStrictEqual(["action", "page", "public", "session"]);
    const sessions = new Set(cases.map(([, session]) => session?.role ?? "none"));
    expect([...sessions].sort()).toStrictEqual(["Administrator", "Member", "none"]);
    const decisions = new Set(
      cases.map(([declaration, session]) => decideAccess(declaration, session)),
    );
    expect([...decisions].sort()).toStrictEqual(["allow", "forbidden", "unauthenticated"]);
  });
});
