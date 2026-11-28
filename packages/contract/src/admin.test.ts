import { describe, expect, it } from "vitest";
import type { ConnectionView } from "./admin.js";
import type { ConnectionId, FeatureId } from "./keys.js";

/** Every key at any depth of a JSON value. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(keysOf);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
  }
  return [];
}

describe("ConnectionView", () => {
  // administration Req 1.10: a Cloud_Connection is shown without any credential value.
  const view: ConnectionView = {
    id: "sim-1" as ConnectionId,
    name: "Demo",
    adapterType: "simulated",
    endpoint: "https://simulated.example",
    simSettings: {
      seed: 7,
      regionCount: 1,
      availabilityZonesPerRegion: 2,
      hostsPerAvailabilityZone: 3,
      vmsPerAvailabilityZone: 4,
      operationDelay: 5_000,
      operationFailurePercentage: 10,
      operationPermittedGroups: ["ops"],
      extensionCounts: {},
    },
    capabilityRemovals: ["host-maintenance" as FeatureId],
    excludedResourceTypes: ["disk"],
    credentialNames: ["apiKey"],
    cloudSignIn: { options: { tenant: "demo" }, secretNames: ["clientSecret"] },
    definedInConfiguration: false,
  };

  it("serializes without any credential field or Secret_Reference", () => {
    const json = JSON.stringify(view);
    expect(JSON.parse(json)).toEqual(view);
    const keys = keysOf(JSON.parse(json));
    for (const forbidden of ["credentials", "secretRef", "env", "store", "saved", "value"]) {
      expect(keys).not.toContain(forbidden);
    }
    // The credentials appear by name only.
    expect(keys).toContain("credentialNames");
    expect(keys).toContain("secretNames");
  });
});
