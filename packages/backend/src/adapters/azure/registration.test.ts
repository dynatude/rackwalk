// Unit tests of the Azure Production_Adapter registration (administration tasks.md, task 7.19;
// Req 2.2, 2.3, 2.4, 2.11) with the Compute_Extension. No test reaches Azure: the context holds no
// credentials, so the read client fails before any request.
import {
  CHANGE_EVENTS_FEATURE,
  type CloudConnection,
  COMPUTE_FEATURES,
  type ConnectionId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../../test/support/fake-runtime.js";
import { buildExtensionRegistry } from "../../extensions/registry.js";
import { azureAdapterConstructor } from "./registration.js";

const CONNECTION: CloudConnection = {
  id: "azure-1" as ConnectionId,
  name: "Azure",
  adapterType: "azure",
  credentials: { clientSecret: { env: "LAB_CLIENT_SECRET" } },
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

describe("azureAdapterConstructor", () => {
  it("gives a Capability_Set with virtual-machines and the VM Operations, and no Host, maintenance, or Change_Event feature", () => {
    const built = buildExtensionRegistry({});
    if (!built.ok) {
      throw new Error(built.faults.map((fault) => fault.message).join("\n"));
    }
    const { runtime } = fakeAdapterRuntime();
    const adapter = azureAdapterConstructor(CONNECTION, { registry: built.registry, runtime });

    expect(adapter.capabilitySet).toContain("virtual-machines");
    for (const feature of [
      COMPUTE_FEATURES.powerOn,
      COMPUTE_FEATURES.powerOff,
      COMPUTE_FEATURES.forcePowerOff,
      COMPUTE_FEATURES.reboot,
      COMPUTE_FEATURES.suspend,
      COMPUTE_FEATURES.resume,
    ]) {
      expect(adapter.capabilitySet).toContain(feature);
    }
    for (const feature of [
      COMPUTE_FEATURES.hosts,
      COMPUTE_FEATURES.hostMaintenance,
      COMPUTE_FEATURES.enterMaintenance,
      COMPUTE_FEATURES.exitMaintenance,
      CHANGE_EVENTS_FEATURE,
    ]) {
      expect(adapter.capabilitySet).not.toContain(feature);
    }
    expect(adapter.subscribeChangeEvents).toBeUndefined();
  });
});
