import { describe, expect, it } from "vitest";
import {
  isPermitted,
  PERMISSION_MATRIX,
  permittedActions,
  RACKWALK_ACTIONS,
  type RackwalkAction,
  ROLES,
  type Role,
} from "./access.js";

/**
 * The Permission_Matrix of access-and-audit requirements.md, Requirement 2, written out row by row
 * (action, Member, Administrator), independently of `PERMISSION_MATRIX`.
 */
const REQUIREMENTS_TABLE: readonly [RackwalkAction, boolean, boolean][] = [
  ["view-data-halls", true, true],
  ["use-cloud-identity", true, true],
  ["manage-cloud-connections", false, true],
  ["manage-layout-definitions", false, true],
  ["manage-topology-definitions", false, true],
  ["view-administrator-records", false, true],
];

const permittedIn = (role: Role): RackwalkAction[] =>
  REQUIREMENTS_TABLE.filter(([, member, administrator]) =>
    role === "Member" ? member : administrator,
  ).map(([action]) => action);

describe("the Permission_Matrix", () => {
  it("holds one action per row of the table in requirements.md", () => {
    expect([...RACKWALK_ACTIONS]).toEqual(REQUIREMENTS_TABLE.map(([action]) => action));
  });

  it("has a row for each Role and no other", () => {
    expect([...ROLES]).toEqual(["Member", "Administrator"]);
    expect(Object.keys(PERMISSION_MATRIX).sort()).toEqual([...ROLES].sort());
  });

  it.each(
    REQUIREMENTS_TABLE.flatMap(([action, member, administrator]) => [
      ["Member" as Role, action, member] as const,
      ["Administrator" as Role, action, administrator] as const,
    ]),
  )("permits %s to %s: %s", (role, action, expected) => {
    expect(isPermitted(role, action)).toBe(expected);
  });

  it("permits every Role to view Data_Halls and use a Cloud_Identity", () => {
    for (const role of ROLES) {
      expect(isPermitted(role, "view-data-halls")).toBe(true);
      expect(isPermitted(role, "use-cloud-identity")).toBe(true);
    }
  });
});

describe("permittedActions", () => {
  it.each([...ROLES])("lists exactly the actions permitted for %s, in row order", (role) => {
    expect(permittedActions(role)).toEqual(permittedIn(role));
    expect(permittedActions(role)).toEqual(
      RACKWALK_ACTIONS.filter((action) => isPermitted(role, action)),
    );
  });

  it("returns a fresh array that the caller may change", () => {
    const first = permittedActions("Member");
    first.push("manage-cloud-connections");
    expect(permittedActions("Member")).toEqual(["view-data-halls", "use-cloud-identity"]);
    expect(isPermitted("Member", "manage-cloud-connections")).toBe(false);
  });
});
