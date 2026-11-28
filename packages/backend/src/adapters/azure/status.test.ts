import { describe, expect, it } from "vitest";
import { azureReasonIsCustomerAction, azureStatus } from "./status.js";

describe("azureStatus", () => {
  it("reports fault for Unavailable for a reason other than a customer action", () => {
    expect(azureStatus({ availabilityState: "Unavailable", reasonType: "Unplanned" })).toBe(
      "fault",
    );
    expect(azureStatus({ availabilityState: "Unavailable", reasonType: "Planned" })).toBe("fault");
    expect(azureStatus({ availabilityState: "Unavailable" })).toBe("fault");
  });

  it("reports ok for Unavailable through a customer action", () => {
    for (const reasonType of ["UserInitiated", "User Initiated", "Customer Initiated"]) {
      expect(azureStatus({ availabilityState: "Unavailable", reasonType })).toBe("ok");
    }
  });

  it("reports warning for Degraded", () => {
    expect(azureStatus({ availabilityState: "Degraded" })).toBe("warning");
    expect(azureStatus({ availabilityState: "Degraded", reasonType: "UserInitiated" })).toBe(
      "warning",
    );
  });

  it("reports ok otherwise, an undetermined status included", () => {
    expect(azureStatus({ availabilityState: "Available" })).toBe("ok");
    expect(azureStatus({ availabilityState: "Unknown" })).toBe("ok");
    expect(azureStatus({})).toBe("ok");
  });
});

describe("azureReasonIsCustomerAction", () => {
  it("recognizes only customer reason types", () => {
    expect(azureReasonIsCustomerAction("UserInitiated")).toBe(true);
    expect(azureReasonIsCustomerAction("Unplanned")).toBe(false);
    expect(azureReasonIsCustomerAction(undefined)).toBe(false);
  });
});
