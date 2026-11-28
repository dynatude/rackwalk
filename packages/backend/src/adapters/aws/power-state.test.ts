import { describe, expect, it } from "vitest";
import { AWS_HIBERNATE_REASON_CODE, awsInstanceIsVm, awsPowerState } from "./power-state.js";

describe("awsPowerState", () => {
  it("maps the EC2 instance states as the table of Requirement 2 gives", () => {
    expect(awsPowerState("running", undefined)).toBe("Running");
    expect(awsPowerState("stopped", undefined)).toBe("Stopped");
    expect(awsPowerState("stopped", "Client.UserInitiatedShutdown")).toBe("Stopped");
    expect(awsPowerState("pending", undefined)).toBe("Pending");
    expect(awsPowerState("stopping", undefined)).toBe("Pending");
    expect(awsPowerState("shutting-down", undefined)).toBe("Pending");
  });

  it("reports Suspended for a stop with the hibernation reason (Req 2.15)", () => {
    expect(awsPowerState("stopped", AWS_HIBERNATE_REASON_CODE)).toBe("Suspended");
    // While the hibernation is still in progress the instance is stopping, which is Pending.
    expect(awsPowerState("stopping", AWS_HIBERNATE_REASON_CODE)).toBe("Pending");
  });

  it("reports Unknown for a state that matches no Power_State (Req 2.6)", () => {
    expect(awsPowerState(undefined, undefined)).toBe("Unknown");
    expect(awsPowerState("Running", undefined)).toBe("Unknown");
    expect(awsPowerState("rebooting", undefined)).toBe("Unknown");
    expect(awsPowerState("", undefined)).toBe("Unknown");
  });
});

describe("awsInstanceIsVm", () => {
  it("treats a terminated instance as no VM", () => {
    expect(awsInstanceIsVm("terminated")).toBe(false);
    for (const state of ["running", "stopped", "pending", "stopping", "shutting-down", undefined]) {
      expect(awsInstanceIsVm(state)).toBe(true);
    }
  });
});
