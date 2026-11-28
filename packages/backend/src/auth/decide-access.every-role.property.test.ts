// Feature: access-and-audit, Property 2: Every signed-in User may view every Data_Hall and use a
// Cloud_Identity. For all Roles, `isPermitted(role, "view-data-halls")` and
// `isPermitted(role, "use-cloud-identity")` are true, so the access decision for the hall data
// routes, the search route, the State_Sync socket, and the Cloud_Identity routes is `allow` for any
// Session whatever its Role.
//
// **Validates: Requirements 2.4**
//
// The routes and the actions they declare are those of design.md, design choice 8: the hall data
// routes, the search route, and the State_Sync socket declare `view-data-halls`; the Cloud_Identity
// routes declare `use-cloud-identity`. The paths come from the contract. Each generated case also
// carries a route parameter (a Data_Hall identifier or a Cloud_Connection identifier), the target of
// the request, which the decision does not read: the access decision is the same for every
// Data_Hall and every target (Req 2.4, "on every target").
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  HALL_DATA_ROUTES,
  isPermitted,
  type RackwalkAction,
  ROLES,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbRole } from "../../test/support/arb/access.js";
import { type AccessDeclaration, decideAccess } from "./decide-access.js";

/** One route of Property 2 and the action it declares (design choice 8). */
interface EveryRoleRoute {
  readonly path: string;
  readonly action: Extract<RackwalkAction, "view-data-halls" | "use-cloud-identity">;
}

const EVERY_ROLE_ROUTES: readonly EveryRoleRoute[] = [
  { path: HALL_DATA_ROUTES.dataHallList, action: "view-data-halls" },
  { path: HALL_DATA_ROUTES.layoutAndState, action: "view-data-halls" },
  { path: HALL_DATA_ROUTES.search, action: "view-data-halls" },
  { path: STATE_SYNC_PATH, action: "view-data-halls" },
  { path: AUTH_PATHS.cloudSignInStart, action: "use-cloud-identity" },
  { path: AUTH_PATHS.cloudSignInCallback, action: "use-cloud-identity" },
  { path: AUTH_PATHS.cloudSignInChoose, action: "use-cloud-identity" },
  { path: ACCESS_ROUTES.cloudIdentity, action: "use-cloud-identity" },
];

const arbEveryRoleRoute: fc.Arbitrary<EveryRoleRoute> = fc.constantFrom(...EVERY_ROLE_ROUTES);

/** A route parameter: a Data_Hall or Cloud_Connection identifier, any text. */
const arbTarget: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("aws-prod::eu-west-1", "sim-1::region-a", "azure-dev"),
  fc.string({ maxLength: 40 }),
);

function declarationOf(route: EveryRoleRoute): AccessDeclaration {
  return { kind: "action", action: route.action };
}

describe("Feature: access-and-audit, Property 2: Every signed-in User may view every Data_Hall and use a Cloud_Identity", () => {
  it("every Role is permitted view-data-halls and use-cloud-identity", () => {
    fc.assert(
      fc.property(arbRole, (role) => {
        expect(isPermitted(role, "view-data-halls")).toBe(true);
        expect(isPermitted(role, "use-cloud-identity")).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it("the hall data, search, State_Sync, and Cloud_Identity routes allow any Session on any target", () => {
    fc.assert(
      fc.property(arbEveryRoleRoute, arbRole, arbTarget, (route, role, target) => {
        const request = { path: route.path, target, role };
        expect({
          ...request,
          decision: decideAccess(declarationOf(route), { role }),
        }).toStrictEqual({ ...request, decision: "allow" });
      }),
      { numRuns: 500 },
    );
  });

  it("holds for every route and every Role", () => {
    for (const route of EVERY_ROLE_ROUTES) {
      for (const role of ROLES) {
        expect({
          path: route.path,
          role,
          decision: decideAccess(declarationOf(route), { role }),
        }).toStrictEqual({ path: route.path, role, decision: "allow" });
      }
    }
  });
});
