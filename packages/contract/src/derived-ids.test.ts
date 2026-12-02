import { describe, expect, it } from "vitest";
import { DERIVED_ID_PREFIX, derivedProviderId, isDerivedProviderId } from "./derived-ids.js";

describe("derivedProviderId", () => {
  it("joins the prefix, the role, and the source identifier", () => {
    expect(DERIVED_ID_PREFIX).toBe("rackwalk-derived:");
    expect(derivedProviderId("access-port", "arn:aws:ec2:eni-1")).toBe(
      "rackwalk-derived:access-port:arn:aws:ec2:eni-1",
    );
  });

  it("throws RangeError for a role outside /^[a-z][a-z-]*$/", () => {
    for (const role of ["", "Access", "1port", "-port", "access:port", "port_1"]) {
      expect(() => derivedProviderId(role, "sim:x")).toThrow(RangeError);
    }
  });

  it("gives different identifiers for different role and source pairs", () => {
    expect(derivedProviderId("a", "b:c")).not.toBe(derivedProviderId("a-b", "c"));
    expect(derivedProviderId("switch", "sim:x")).not.toBe(derivedProviderId("uplink", "sim:x"));
  });
});

describe("isDerivedProviderId", () => {
  it("accepts derived identifiers and rejects provider and topology identifiers", () => {
    expect(isDerivedProviderId(derivedProviderId("switch", "sim:subnet-1"))).toBe(true);
    expect(isDerivedProviderId("arn:aws:ec2:subnet-1")).toBe(false);
    expect(isDerivedProviderId("/subscriptions/x/virtualNetworks/v")).toBe(false);
    expect(isDerivedProviderId("sim:host-1")).toBe(false);
  });
});
