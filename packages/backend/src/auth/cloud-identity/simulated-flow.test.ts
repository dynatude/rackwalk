// Unit tests of the simulated Cloud_Sign_In flow (access-and-audit tasks.md, task 5.9; design
// choice 10; Req 3.2): it connects at once with the name `Simulated identity of <displayed name>`
// and credentials that carry the User identity and groups.
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { SIMULATED_CLOUD_SIGN_IN } from "../../adapters/simulated/simulated-adapter.js";
import { CloudCredentials } from "./credentials.js";
import type { CloudSignInContext } from "./flow.js";
import {
  SIMULATED_CLOUD_SIGN_IN_FLOW,
  SimulatedCloudCredentials,
  simulatedCloudIdentityOf,
  simulatedIdentityName,
} from "./simulated-flow.js";

const CONNECTION: CloudConnection = {
  id: "sim-1" as ConnectionId,
  name: "Lab",
  adapterType: "simulated",
  credentials: {},
  simSettings: {
    seed: 7,
    regionCount: 1,
    availabilityZonesPerRegion: 1,
    hostsPerAvailabilityZone: 1,
    vmsPerAvailabilityZone: 1,
    extensionCounts: {},
  },
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

function context(groups: string[]): CloudSignInContext {
  return {
    purpose: "connect",
    connection: CONNECTION,
    settings: { options: {}, credentials: {} },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups,
    pendingId: "pending-1",
    callbackUrl: "https://rackwalk.example.com/auth/cloud/callback",
  };
}

describe("SIMULATED_CLOUD_SIGN_IN_FLOW", () => {
  it("names the Simulated_Adapter's Cloud_Sign_In and offers no renewal or revocation", () => {
    expect(SIMULATED_CLOUD_SIGN_IN_FLOW.descriptor).toBe(SIMULATED_CLOUD_SIGN_IN);
    expect(SIMULATED_CLOUD_SIGN_IN_FLOW.renew).toBeUndefined();
    expect(SIMULATED_CLOUD_SIGN_IN_FLOW.revoke).toBeUndefined();
  });

  it("connects at once with the simulated name, no expiry, and the User and groups", async () => {
    const groups = ["rackwalk-users", "operators"];
    const step = await SIMULATED_CLOUD_SIGN_IN_FLOW.begin(context(groups));
    if (step.kind !== "connected") throw new Error(`expected connected, got ${step.kind}`);
    expect(step.identityName).toBe("Simulated identity of Ana Ruiz");
    expect(step.identityName).toBe(simulatedIdentityName("Ana Ruiz"));
    expect(step.renewable).toBe(false);
    expect(step.expiresAt).toBeUndefined();
    expect(step.credentials).toBeInstanceOf(SimulatedCloudCredentials);
    expect(simulatedCloudIdentityOf(step.credentials)).toEqual({
      user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
      groups: ["rackwalk-users", "operators"],
    });

    // The credentials keep the groups of the sign-in, and print as [redacted].
    groups.push("added-later");
    expect(simulatedCloudIdentityOf(step.credentials)?.groups).toEqual([
      "rackwalk-users",
      "operators",
    ]);
    expect(String(step.credentials)).toBe("[redacted]");
    expect(JSON.stringify(step)).not.toContain("8d1f");
  });

  it("carries no simulated identity in credentials of another flow", () => {
    expect(simulatedCloudIdentityOf(new CloudCredentials({ token: "t" }))).toBeUndefined();
  });

  it("fails a callback, which the simulated sign-in never expects", async () => {
    const step = await SIMULATED_CLOUD_SIGN_IN_FLOW.callback(
      context([]),
      undefined,
      new URLSearchParams("state=pending-1"),
    );
    expect(step.kind).toBe("failed");
  });
});
