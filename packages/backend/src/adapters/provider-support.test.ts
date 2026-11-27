// Unit tests of Provider_Support coverage and the registration path of the Production_Adapters
// (tasks.md, task 13.5; Req 9.28) with the Compute_Extension and the fixture Extension, whose fake
// `aws` Provider_Support covers some of its features. Task 13.8 adds broader coverage tests.
import {
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  type CloudAdapter,
  type CloudConnection,
  type ConnectionId,
  type FeatureId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_AWS_COVERED_FEATURES,
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { createCloudAdapter, DEFAULT_ADAPTER_CONSTRUCTORS } from "./factory.js";
import {
  coversFeature,
  type ProductionAdapterContext,
  productionAdapterConstructor,
  providerCapabilitySet,
  providerSupportsFor,
} from "./provider-support.js";

function registryOf(withFixture: boolean): ExtensionRegistry {
  const result = buildExtensionRegistry(
    withFixture ? { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } } : {},
    [computeExtension, fixtureExtension],
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const NO_REMOVALS = { changeEvents: false, capabilityRemovals: [] };

function awsConnection(removals: readonly FeatureId[] = []): CloudConnection {
  return {
    id: "aws-1" as ConnectionId,
    name: "Production",
    adapterType: "aws",
    credentials: {},
    capabilityRemovals: [...removals],
    excludedResourceTypes: [],
  };
}

/** A Production_Adapter that exposes the Capability_Set it is given and reads nothing. */
function adapterFor(
  context: ProductionAdapterContext,
  capabilitySet?: CapabilitySet,
): CloudAdapter {
  const adapter: CloudAdapter = {
    capabilitySet: capabilitySet ?? context.capabilitySet,
    cloudSignIn: { method: "provider", displayName: "Test sign-in" },
    authenticate: () => Promise.resolve({ outcome: "ok" }),
    retrieveInventory: () => Promise.resolve({ outcome: "provider-error", problem: "none" }),
    readOne: () => Promise.resolve({ outcome: "provider-error", problem: "none" }),
  };
  return context.capabilitySet.includes(CHANGE_EVENTS_FEATURE)
    ? { ...adapter, subscribeChangeEvents: () => () => {} }
    : adapter;
}

describe("providerCapabilitySet", () => {
  it("includes exactly the features that the Extension's Provider_Support covers (Req 9.28)", () => {
    const registry = registryOf(true);
    expect(providerCapabilitySet(registry, "aws", NO_REMOVALS)).toEqual(
      FIXTURE_AWS_COVERED_FEATURES,
    );
    // The Compute_Extension and the fixture have no Provider_Support for azure.
    expect(providerCapabilitySet(registry, "azure", NO_REMOVALS)).toEqual([]);
    // A disabled Extension brings no feature.
    expect(providerCapabilitySet(registryOf(false), "aws", NO_REMOVALS)).toEqual([]);
  });

  it("adds Change_Events first where the adapter emits them, and applies the removals", () => {
    const registry = registryOf(true);
    expect(
      providerCapabilitySet(registry, "aws", {
        changeEvents: true,
        capabilityRemovals: [FIXTURE_FEATURES.resources],
      }),
    ).toEqual([
      CHANGE_EVENTS_FEATURE,
      ...FIXTURE_AWS_COVERED_FEATURES.filter((id) => id !== FIXTURE_FEATURES.resources),
    ]);
  });
});

describe("coversFeature", () => {
  it("needs every kind read and every Operation carried out", () => {
    const support = fixtureExtension.providerSupports.aws;
    if (support === undefined) {
      throw new Error("expected the fixture's aws Provider_Support");
    }
    const segments = registryOf(true).feature(FIXTURE_FEATURES.segments);
    if (segments === undefined) {
      throw new Error("expected the segments feature");
    }
    // The fake Provider_Support reads the group entity kind but not its membership kind.
    expect(coversFeature(support, segments)).toBe(false);
    expect(coversFeature(support, { kinds: [FIXTURE_KINDS.segment], operations: [] })).toBe(true);
  });
});

describe("productionAdapterConstructor", () => {
  it("registers a Production_Adapter with the Capability_Set that its Provider_Supports cover", () => {
    const registry = registryOf(true);
    const { runtime } = fakeAdapterRuntime();
    let received: ProductionAdapterContext | undefined;
    const aws = productionAdapterConstructor({
      adapterType: "aws",
      changeEvents: false,
      create: (_connection, context) => {
        received = context;
        return adapterFor(context);
      },
    });
    const result = createCloudAdapter(awsConnection(), {
      registry,
      runtime,
      constructors: { ...DEFAULT_ADAPTER_CONSTRUCTORS, aws },
    });
    if (!result.ok) {
      throw new Error(result.fault.message);
    }
    expect(result.created.adapter.capabilitySet).toEqual(FIXTURE_AWS_COVERED_FEATURES);
    expect(received?.providerSupports).toEqual(providerSupportsFor(registry, "aws"));
    expect(received?.providerSupports.map(({ extension }) => extension)).toEqual([
      FIXTURE_EXTENSION_NAME,
    ]);
  });

  it("rejects an adapter that exposes a feature its Provider_Supports do not cover", () => {
    const { runtime } = fakeAdapterRuntime();
    const aws = productionAdapterConstructor({
      adapterType: "aws",
      changeEvents: false,
      create: (_connection, context) =>
        adapterFor(context, [...context.capabilitySet, FIXTURE_FEATURES.interfaces]),
    });
    expect(() => aws(awsConnection(), { registry: registryOf(true), runtime })).toThrow(
      /does not expose the Capability_Set/,
    );
  });
});
