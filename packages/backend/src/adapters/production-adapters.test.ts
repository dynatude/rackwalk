// Unit tests of the Production_Adapter registrations (administration tasks.md, task 7.8; Req 2.1,
// 2.3, 2.11) with the Compute_Extension. No test reaches a provider: the Cloud_Connections hold no
// resolved credentials, so the clients fail before any request.
import { CHANGE_EVENTS_FEATURE, type CloudConnection, type ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { SecretValue } from "../config/secrets.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { AWS_ADAPTER_REGISTRATION } from "./aws/registration.js";
import { AWS_CLOUD_SIGN_IN_FLOW } from "./aws/sign-in-flow.js";
import { AZURE_ADAPTER_REGISTRATION, AZURE_CLOUD_SIGN_IN } from "./azure/registration.js";
import { AZURE_CLOUD_SIGN_IN_FLOW } from "./azure/sign-in-flow.js";
import { createCloudAdapter, DEFAULT_ADAPTER_CONSTRUCTORS } from "./factory.js";
import { ProductionAdapter } from "./production-adapter.js";
import {
  entraAppProductionAdapters,
  PRODUCTION_ADAPTER_CONSTRUCTORS,
  PRODUCTION_CLOUD_SIGN_IN_FLOWS,
} from "./production-adapters.js";
import { providerCapabilitySet } from "./provider-support.js";

function computeRegistry(): ExtensionRegistry {
  const result = buildExtensionRegistry({});
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

function production(adapterType: "aws" | "azure"): CloudConnection {
  return {
    id: `${adapterType}-1` as ConnectionId,
    name: adapterType,
    adapterType,
    credentials: { accessKey: { env: "LAB_ACCESS_KEY" } },
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

describe("PRODUCTION_ADAPTER_CONSTRUCTORS", () => {
  it("registers aws and azure, and the defaults keep the Simulated_Adapter only", () => {
    expect(Object.keys(PRODUCTION_ADAPTER_CONSTRUCTORS)).toEqual(["aws", "azure"]);
    expect(Object.keys(DEFAULT_ADAPTER_CONSTRUCTORS)).toEqual(["simulated"]);
    expect(AWS_ADAPTER_REGISTRATION.changeEvents).toBe(false);
    expect(AZURE_ADAPTER_REGISTRATION.changeEvents).toBe(false);
  });

  for (const adapterType of ["aws", "azure"] as const) {
    it(`creates the ${adapterType} Production_Adapter with the covered Capability_Set and no Change_Events`, async () => {
      const registry = computeRegistry();
      const { runtime } = fakeAdapterRuntime();
      const result = createCloudAdapter(production(adapterType), {
        registry,
        runtime,
        constructors: { ...DEFAULT_ADAPTER_CONSTRUCTORS, ...PRODUCTION_ADAPTER_CONSTRUCTORS },
      });
      if (!result.ok) {
        throw new Error(result.fault.message);
      }
      const { adapter } = result.created;
      expect(adapter).toBeInstanceOf(ProductionAdapter);
      expect([...adapter.capabilitySet]).toEqual([
        ...providerCapabilitySet(registry, adapterType, {
          changeEvents: false,
          capabilityRemovals: [],
        }),
      ]);
      expect(adapter.capabilitySet).not.toContain(CHANGE_EVENTS_FEATURE);
      expect(adapter.subscribeChangeEvents).toBeUndefined();
      // No flow is registered here, so the factory reports no Cloud_Sign_In.
      expect(adapter.cloudSignIn).toBeNull();
      // Without resolved credentials the read client fails before any request.
      const auth = await adapter.authenticate();
      expect(auth.outcome).not.toBe("ok");
    });
  }

  it("registers the AWS and Azure Cloud_Sign_In flows", () => {
    expect(Object.keys(PRODUCTION_CLOUD_SIGN_IN_FLOWS)).toEqual(["aws", "azure"]);
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.aws).toBe(AWS_CLOUD_SIGN_IN_FLOW);
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.azure).toBe(AZURE_CLOUD_SIGN_IN_FLOW);
    expect(PRODUCTION_CLOUD_SIGN_IN_FLOWS.azure?.descriptor).toBe(AZURE_CLOUD_SIGN_IN);
  });

  it("builds the azure constructor and flow of the Rackwalk_Entra_App (keyless-connections task 15)", () => {
    const built = entraAppProductionAdapters({
      clientId: "11111111-2222-3333-4444-555555555555",
      credential: { kind: "client-secret", secret: new SecretValue("entra-secret") },
    });
    expect(Object.keys(built.constructors)).toEqual(["azure"]);
    expect(Object.keys(built.cloudSignInFlows)).toEqual(["azure"]);
    expect(built.constructors.azure).not.toBe(PRODUCTION_ADAPTER_CONSTRUCTORS.azure);
    expect(built.cloudSignInFlows.azure).not.toBe(AZURE_CLOUD_SIGN_IN_FLOW);
    expect(built.cloudSignInFlows.azure?.descriptor).toBe(AZURE_CLOUD_SIGN_IN);
    // An Always_On Azure Cloud_Connection is created over the app's credentials.
    const { runtime } = fakeAdapterRuntime();
    const result = createCloudAdapter(
      {
        ...production("azure"),
        credentials: {},
        connectionKind: "always-on",
        cloudSignIn: { options: { tenantId: "contoso", subscriptionId: "sub-1" }, credentials: {} },
      },
      { registry: computeRegistry(), runtime, constructors: built.constructors },
    );
    expect(result.ok).toBe(true);
  });

  it("refuses a Cloud_Connection of another adapter type", () => {
    const { runtime } = fakeAdapterRuntime();
    const construct = PRODUCTION_ADAPTER_CONSTRUCTORS.aws;
    expect(() =>
      construct?.(production("azure"), { registry: computeRegistry(), runtime }),
    ).toThrow(TypeError);
  });
});
