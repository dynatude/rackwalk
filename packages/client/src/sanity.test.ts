import { HALL_DATA_ROUTES } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";

// Checks that the client package resolves the contract package through the workspace link and
// that the root Vitest configuration runs the client's tests as their own project.
describe("@rackwalk/client package", () => {
  it("imports the hall data routes from @rackwalk/contract", () => {
    expect(HALL_DATA_ROUTES.dataHallList).toBe("/api/data-halls");
  });
});
