import { describe, expect, it } from "vitest";
import { AZURE_HIBERNATED_CODE, azureInstanceViewState, azurePowerState } from "./power-state.js";

describe("azurePowerState", () => {
  it("maps the ARM power-state codes as the table of Requirement 2 gives", () => {
    expect(azurePowerState("PowerState/running", false)).toBe("Running");
    expect(azurePowerState("PowerState/stopped", false)).toBe("Stopped");
    expect(azurePowerState("PowerState/deallocated", false)).toBe("Stopped");
    expect(azurePowerState("PowerState/starting", false)).toBe("Pending");
    expect(azurePowerState("PowerState/stopping", false)).toBe("Pending");
    expect(azurePowerState("PowerState/deallocating", false)).toBe("Pending");
  });

  it("reports Suspended for a deallocated and hibernated virtual machine (Req 2.15)", () => {
    expect(azurePowerState("PowerState/deallocated", true)).toBe("Suspended");
    expect(azurePowerState("PowerState/stopped", true)).toBe("Stopped");
    expect(azurePowerState("PowerState/deallocating", true)).toBe("Pending");
  });

  it("reports Unknown for a code that matches no Power_State (Req 2.6)", () => {
    expect(azurePowerState(undefined, false)).toBe("Unknown");
    expect(azurePowerState("PowerState/unknown", false)).toBe("Unknown");
    expect(azurePowerState("running", false)).toBe("Unknown");
    expect(azurePowerState("PowerState/Running", true)).toBe("Unknown");
  });
});

describe("azureInstanceViewState", () => {
  it("picks the power-state code and the hibernation state from the status codes", () => {
    expect(
      azureInstanceViewState([
        "ProvisioningState/succeeded",
        "PowerState/deallocated",
        AZURE_HIBERNATED_CODE,
      ]),
    ).toEqual({ powerStateCode: "PowerState/deallocated", hibernated: true });
    expect(azureInstanceViewState(["ProvisioningState/succeeded", "PowerState/running"])).toEqual({
      powerStateCode: "PowerState/running",
      hibernated: false,
    });
    expect(azureInstanceViewState([undefined])).toEqual({
      powerStateCode: undefined,
      hibernated: false,
    });
  });
});
