// Unit tests of the Simulated_Adapter's Capability_Set (tasks.md, task 10.3; Req 1.12, 1.14, 9.35)
// with the Compute_Extension and the test-only fixture Extension. Task 10.7 checks the same rules
// over generated settings (Property 2).
import {
  ACTIVITY_FEATURES,
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  type ExtensionModule,
  type FeatureId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_OPERATIONS,
  fixtureExtension,
} from "../../../test/support/fixture-extension.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryConfig,
} from "../../extensions/registry.js";
import { capabilitySetOperations, simulatedCapabilitySet } from "./capabilities.js";

const MODULES: readonly ExtensionModule[] = [computeExtension, fixtureExtension];

const FIXTURE_FEATURE_IDS: readonly FeatureId[] = Object.values(FIXTURE_FEATURES);

/** Every feature that the Compute_Extension declares: those of COMPUTE_FEATURES, then vm-activity. */
const COMPUTE_DECLARED_FEATURES: readonly FeatureId[] = [
  ...COMPUTE_FEATURE_IDS,
  ACTIVITY_FEATURES.vmActivity,
];

/** The fixture Extension without a simulation definition, as data and as code. */
const fixtureWithoutSimulation: ExtensionModule = (() => {
  const { simulation: _code, ...module } = fixtureExtension;
  const { simulation: _data, ...declaration } = fixtureExtension.declaration;
  return { ...module, declaration };
})();

function registryOf(
  config: RegistryConfig,
  modules: readonly ExtensionModule[] = MODULES,
): ExtensionRegistry {
  const result = buildExtensionRegistry(config, modules);
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const WITH_FIXTURE: RegistryConfig = {
  extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
};

const computeOnly = registryOf({});
const computeAndFixture = registryOf(WITH_FIXTURE);

const NO_REMOVALS = { capabilityRemovals: [] };

const feature = (id: string) => id as FeatureId;

function sorted(items: CapabilitySet): FeatureId[] {
  return [...items].sort();
}

describe("simulatedCapabilitySet", () => {
  it("holds Change_Events and every feature of the Compute_Extension by default (Req 1.12)", () => {
    const capabilitySet = simulatedCapabilitySet(computeOnly, NO_REMOVALS);
    expect(capabilitySet[0]).toBe(CHANGE_EVENTS_FEATURE);
    expect(sorted(capabilitySet)).toEqual(
      sorted([CHANGE_EVENTS_FEATURE, ...COMPUTE_DECLARED_FEATURES]),
    );
    expect(capabilitySet).toContain(COMPUTE_FEATURES.hostMaintenance);
  });

  it("adds every feature of an enabled Extension with a simulation definition, each once", () => {
    const capabilitySet = simulatedCapabilitySet(computeAndFixture, NO_REMOVALS);
    expect(sorted(capabilitySet)).toEqual(
      sorted([CHANGE_EVENTS_FEATURE, ...COMPUTE_DECLARED_FEATURES, ...FIXTURE_FEATURE_IDS]),
    );
    expect(new Set(capabilitySet).size).toBe(capabilitySet.length);
  });

  it("leaves out `hosts` while the hide-Hosts setting is enabled, and nothing else (Req 1.14)", () => {
    const shown = simulatedCapabilitySet(computeAndFixture, {
      ...NO_REMOVALS,
      simSettings: { hideHosts: false },
    });
    const hidden = simulatedCapabilitySet(computeAndFixture, {
      ...NO_REMOVALS,
      simSettings: { hideHosts: true },
    });
    expect(shown).toContain(COMPUTE_FEATURES.hosts);
    expect(hidden).not.toContain(COMPUTE_FEATURES.hosts);
    expect(hidden).toEqual(shown.filter((item) => item !== COMPUTE_FEATURES.hosts));
  });

  it("holds vm-activity only while the Activity_Interval is above 0 (hall-polish Req 26.5)", () => {
    const byDefault = simulatedCapabilitySet(computeAndFixture, NO_REMOVALS);
    const on = simulatedCapabilitySet(computeAndFixture, {
      ...NO_REMOVALS,
      simSettings: { activityInterval: 10_000 },
    });
    const off = simulatedCapabilitySet(computeAndFixture, {
      ...NO_REMOVALS,
      simSettings: { activityInterval: 0 },
    });
    expect(byDefault).toContain(ACTIVITY_FEATURES.vmActivity);
    expect(on).toEqual(byDefault);
    expect(off).toEqual(byDefault.filter((item) => item !== ACTIVITY_FEATURES.vmActivity));
  });

  it("leaves out each item that the Backend_Configuration removes (Req 1.12)", () => {
    const removals = [
      CHANGE_EVENTS_FEATURE,
      COMPUTE_FEATURES.reboot,
      FIXTURE_FEATURES.segments,
      feature("not-a-feature"),
    ];
    const full = simulatedCapabilitySet(computeAndFixture, NO_REMOVALS);
    const reduced = simulatedCapabilitySet(computeAndFixture, { capabilityRemovals: removals });
    expect(reduced).toEqual(full.filter((item) => !removals.includes(item)));
    expect(reduced).not.toContain(CHANGE_EVENTS_FEATURE);
  });

  it("matches removals exactly and case-sensitively", () => {
    const capabilitySet = simulatedCapabilitySet(computeOnly, {
      capabilityRemovals: [feature("HOSTS"), feature(" hosts")],
    });
    expect(capabilitySet).toContain(COMPUTE_FEATURES.hosts);
  });

  it("holds no feature of a disabled Extension (Req 9.35)", () => {
    const capabilitySet = simulatedCapabilitySet(computeOnly, NO_REMOVALS);
    for (const id of FIXTURE_FEATURE_IDS) {
      expect(capabilitySet).not.toContain(id);
    }
    const computeDisabled = registryOf(
      { extensions: { [COMPUTE_EXTENSION_NAME]: { enabled: false } } },
      [computeExtension],
    );
    expect(simulatedCapabilitySet(computeDisabled, NO_REMOVALS)).toEqual([CHANGE_EVENTS_FEATURE]);
  });

  it("holds no feature of an enabled Extension without a simulation definition (Req 1.12)", () => {
    const registry = registryOf(WITH_FIXTURE, [computeExtension, fixtureWithoutSimulation]);
    expect(registry.declarations.map(({ name }) => name)).toContain(FIXTURE_EXTENSION_NAME);
    const capabilitySet = simulatedCapabilitySet(registry, NO_REMOVALS);
    expect(sorted(capabilitySet)).toEqual(
      sorted([CHANGE_EVENTS_FEATURE, ...COMPUTE_DECLARED_FEATURES]),
    );
    expect(capabilitySetOperations(registry, capabilitySet)).not.toContain(
      FIXTURE_OPERATIONS.isolate,
    );
  });
});

describe("capabilitySetOperations", () => {
  it("includes an Operation exactly when the Capability_Set includes its feature", () => {
    const full = simulatedCapabilitySet(computeAndFixture, NO_REMOVALS);
    expect(capabilitySetOperations(computeAndFixture, full)).toContain(FIXTURE_OPERATIONS.isolate);

    const withoutIsolate = simulatedCapabilitySet(computeAndFixture, {
      capabilityRemovals: [FIXTURE_FEATURES.isolate],
    });
    expect(capabilitySetOperations(computeAndFixture, withoutIsolate)).not.toContain(
      FIXTURE_OPERATIONS.isolate,
    );

    // Removing the Operation's name, which is not its feature, leaves the feature and the Operation.
    const operationNamed = simulatedCapabilitySet(computeAndFixture, {
      capabilityRemovals: [feature(FIXTURE_OPERATIONS.isolate)],
    });
    expect(operationNamed).toContain(FIXTURE_FEATURES.isolate);
    expect(capabilitySetOperations(computeAndFixture, operationNamed)).toContain(
      FIXTURE_OPERATIONS.isolate,
    );
  });

  it("gives no Operation for an empty Capability_Set or an unknown feature", () => {
    expect(capabilitySetOperations(computeAndFixture, [])).toEqual([]);
    expect(capabilitySetOperations(computeAndFixture, [feature("not-a-feature")])).toEqual([]);
  });
});
