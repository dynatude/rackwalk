import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { modelVirtualSwitches } from "../test/support/virtual-switch-model.js";
import { virtualSwitchSourceArb } from "../test/support/virtual-switch-source.js";
import { deriveVirtualSwitches } from "./virtual-switches.js";

describe("deriveVirtualSwitches", () => {
  // Feature: network-topology, Property 12: The derivation follows Requirement 14
  // **Validates: Requirements 2.9, 5.21, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11**
  it("returns exactly the items of the model of Requirement 14", () => {
    fc.assert(
      fc.property(virtualSwitchSourceArb, (source) => {
        expect(deriveVirtualSwitches(source)).toEqual(modelVirtualSwitches(source));
      }),
      { numRuns: 200 },
    );
  });
});
