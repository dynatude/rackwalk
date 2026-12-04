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
import { SecretValue } from "../../config/secrets.js";
import { buildExtensionRegistry } from "../../extensions/registry.js";
import type { CredentialSource } from "../factory.js";
import { AzureClient } from "./client.js";
import { EntraAppCredentials } from "./entra-app.js";
import { azureAdapterConstructor, azureReadAuth } from "./registration.js";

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

describe("azureReadAuth (keyless-connections design choice 12)", () => {
  const credentials: CredentialSource = { current: () => undefined };
  const app = new EntraAppCredentials({
    clientId: "app",
    credential: { kind: "client-secret", secret: new SecretValue("s") },
  });
  const signIn = { options: { tenantId: " t-1 ", subscriptionId: "sub-1" }, credentials: {} };

  it("reads an Always_On Cloud_Connection through the Rackwalk_Entra_App in its tenant", () => {
    const always: CloudConnection = {
      ...CONNECTION,
      connectionKind: "always-on",
      cloudSignIn: signIn,
    };
    expect(azureReadAuth(always, { credentials }, { entraApp: app })).toEqual({
      kind: "entra-app",
      app,
      tenantId: "t-1",
      subscriptionId: "sub-1",
      credentials,
    });
  });

  it("reads Stored_Key and configured Cloud_Connections with their service principal", () => {
    const stored: CloudConnection = {
      ...CONNECTION,
      connectionKind: "stored-key",
      cloudSignIn: signIn,
    };
    for (const connection of [stored, CONNECTION]) {
      expect(azureReadAuth(connection, { credentials }, { entraApp: app })).toEqual({
        kind: "service-principal",
        credentials,
      });
    }
  });

  it("fails the authentication of an Always_On Cloud_Connection without a Rackwalk_Entra_App", async () => {
    const always: CloudConnection = {
      ...CONNECTION,
      connectionKind: "always-on",
      cloudSignIn: signIn,
    };
    const client = new AzureClient({ auth: azureReadAuth(always, { credentials }) });
    expect(await client.authenticate()).toEqual({
      outcome: "authentication-error",
      problem:
        "The Backend_Configuration names no Rackwalk_Entra_App, through which this Always_On Cloud_Connection reads",
    });
  });
});
