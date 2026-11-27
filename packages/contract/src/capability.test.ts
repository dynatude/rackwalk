import { describe, expect, it } from "vitest";
import { CHANGE_EVENTS_FEATURE, COMPUTE_FEATURE_IDS, COMPUTE_FEATURES } from "./capability.js";

describe("Capability_Set features of the Compute_Extension", () => {
  it("are virtual-machines, hosts, host-maintenance, and the eight Operations", () => {
    expect([...COMPUTE_FEATURE_IDS].sort()).toEqual(
      [
        "virtual-machines",
        "hosts",
        "host-maintenance",
        "Power_On",
        "Power_Off",
        "Force_Power_Off",
        "Reboot",
        "Suspend",
        "Resume",
        "Enter_Maintenance",
        "Exit_Maintenance",
      ].sort(),
    );
  });

  it("list each identifier once, as COMPUTE_FEATURES names them", () => {
    expect(new Set(COMPUTE_FEATURE_IDS).size).toBe(COMPUTE_FEATURE_IDS.length);
    expect(COMPUTE_FEATURE_IDS).toEqual(Object.values(COMPUTE_FEATURES));
  });

  it("leave change-events out, because no Extension declares it", () => {
    expect(CHANGE_EVENTS_FEATURE).toBe("change-events");
    expect(COMPUTE_FEATURE_IDS).not.toContain(CHANGE_EVENTS_FEATURE);
  });
});
