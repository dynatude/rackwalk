// The contract of measured activity (hall-polish Req 26.1, 26.2, 26.14; decisions item 15).
import { describe, expect, it } from "vitest";
import { ACTIVITY_FEATURE_IDS, ACTIVITY_FEATURES, ACTIVITY_VALUE_FIELDS } from "./adapter.js";
import { activityIntervalSecondsOf } from "./connection.js";
import {
  activityIntervalAllowed,
  adminConnectionRequestSchema,
  backendConfigSchema,
} from "./schemas/backend-config.js";

const SIMULATED = {
  id: "sim-1",
  name: "Demo",
  adapterType: "simulated",
  simulated: {
    regionCount: 1,
    availabilityZonesPerRegion: 1,
    hostsPerAvailabilityZone: 1,
    vmsPerAvailabilityZone: 1,
  },
};
const AWS = { id: "aws-1", name: "Prod", adapterType: "aws" };

function parsedConnection(connection: unknown) {
  return backendConfigSchema.safeParse({ cloudConnections: [connection] });
}

describe("the Activity_Interval in the Backend_Configuration", () => {
  it("defaults to 60 seconds for the Simulated_Adapter and 0 for AWS and Azure", () => {
    const simulated = backendConfigSchema.parse({ cloudConnections: [SIMULATED] })
      .cloudConnections[0];
    expect(simulated?.adapterType === "simulated" && simulated.simulated).toMatchObject({
      activityIntervalSeconds: 60,
    });
    for (const adapterType of ["aws", "azure"]) {
      const [production] = backendConfigSchema.parse({
        cloudConnections: [{ ...AWS, adapterType }],
      }).cloudConnections;
      expect(production).toMatchObject({ activityIntervalSeconds: 0 });
    }
  });

  it.each([
    ["simulated", 0, true],
    ["simulated", 9, false],
    ["simulated", 10, true],
    ["simulated", 3_600, true],
    ["simulated", 3_601, false],
    ["simulated", 10.5, false],
    ["aws", 0, true],
    ["aws", 10, false],
    ["aws", 299, false],
    ["aws", 300, true],
    ["azure", 3_600, true],
    ["azure", 3_601, false],
  ] as const)("%s accepts %d: %s", (adapterType, seconds, allowed) => {
    expect(activityIntervalAllowed(adapterType, seconds)).toBe(allowed);
    const connection =
      adapterType === "simulated"
        ? { ...SIMULATED, simulated: { ...SIMULATED.simulated, activityIntervalSeconds: seconds } }
        : { ...AWS, adapterType, activityIntervalSeconds: seconds };
    const result = parsedConnection(connection);
    expect(result.success).toBe(allowed);
    if (!result.success) {
      expect(result.error.issues.map(({ message }) => message).join("\n")).toContain(
        "Activity_Interval must be 0 or a whole number from",
      );
    }
  });

  it("is optional in an AWS or Azure admin request and checked against its range", () => {
    expect(adminConnectionRequestSchema.safeParse({ adapterType: "aws" }).success).toBe(true);
    expect(
      adminConnectionRequestSchema.safeParse({ adapterType: "azure", activityIntervalSeconds: 600 })
        .success,
    ).toBe(true);
    expect(
      adminConnectionRequestSchema.safeParse({ adapterType: "aws", activityIntervalSeconds: 60 })
        .success,
    ).toBe(false);
  });
});

describe("activityIntervalSecondsOf", () => {
  it("reads the loaded Activity_Interval in seconds, or the adapter type's default", () => {
    const sim = { regionCount: 0, availabilityZonesPerRegion: 0, hostsPerAvailabilityZone: 0 };
    const simSettings = { ...sim, vmsPerAvailabilityZone: 0, extensionCounts: {} };
    expect(activityIntervalSecondsOf({ adapterType: "simulated", simSettings })).toBe(60);
    expect(
      activityIntervalSecondsOf({
        adapterType: "simulated",
        simSettings: { ...simSettings, activityInterval: 0 },
      }),
    ).toBe(0);
    expect(activityIntervalSecondsOf({ adapterType: "aws" })).toBe(0);
    expect(activityIntervalSecondsOf({ adapterType: "azure", activityInterval: 900_000 })).toBe(
      900,
    );
  });
});

describe("the activity features and fields", () => {
  it("names the features vm-activity and interface-activity", () => {
    expect(ACTIVITY_FEATURES.vmActivity).toBe("vm-activity");
    expect(ACTIVITY_FEATURES.interfaceActivity).toBe("interface-activity");
    expect(ACTIVITY_FEATURE_IDS).toEqual(["vm-activity", "interface-activity"]);
  });

  it("lists the declared Activity_Value fields of Req 26.3 and 26.4", () => {
    expect(ACTIVITY_VALUE_FIELDS).toEqual([
      "cpuUtilization",
      "memoryUtilization",
      "networkInBitsPerSecond",
      "networkOutBitsPerSecond",
      "trafficInBitsPerSecond",
      "trafficOutBitsPerSecond",
    ]);
  });
});
