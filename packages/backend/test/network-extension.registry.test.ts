// Unit tests of the Network_Extension as registered in the backend's EXTENSION_MODULES
// (network-topology tasks.md, task 7.2): the registry loads the default modules (Req 1.2), the
// Network_Extension is enabled without a setting and disabled by `enabled: false` (Req 1.2), the
// Network_Slots_Per_Rack defaults to 40 and follows `rackKindSlots.Network_Rack` (Req 2.4), the
// Port_Error_Threshold defaults to 0.1, follows the Backend_Configuration, and aborts startup out of
// range (Req 6.8), an out-of-range simulation count aborts startup (Req 11.1), and the Capability_Sets
// of the AWS and Azure Production_Adapters and of the Simulated_Adapter hold the network features
// exactly while the Network_Extension is enabled (Req 5.1, 5.8, 5.15, 5.16).
import {
  ACTIVITY_FEATURES,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_KINDS,
  type FeatureId,
} from "@rackwalk/contract";
import { GENERIC_EXTENSION_NAME, GENERIC_FEATURE } from "@rackwalk/extension-generic";
import {
  NETWORK_COUNTS,
  NETWORK_EXTENSION_NAME,
  NETWORK_FEATURES,
  NETWORK_KINDS,
  NETWORK_SETTINGS,
  NETWORK_SIGNALS,
  networkExtension,
} from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { AWS_ADAPTER_REGISTRATION } from "../src/adapters/aws/registration.js";
import { AZURE_ADAPTER_REGISTRATION } from "../src/adapters/azure/registration.js";
import { providerCapabilitySet } from "../src/adapters/provider-support.js";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { COMPUTE_EXTENSION_NAME } from "../src/extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryFault,
  type ExtensionRegistryResult,
  type RegistryConfig,
} from "../src/extensions/registry.js";

function registryOf(result: ExtensionRegistryResult): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

function faultsOf(result: ExtensionRegistryResult): readonly ExtensionRegistryFault[] {
  if (result.ok) {
    throw new Error("expected the registry to report startup faults");
  }
  return result.faults;
}

const DISABLE_NETWORK: RegistryConfig = {
  extensions: { [NETWORK_EXTENSION_NAME]: { enabled: false } },
};

const ALL_NETWORK_FEATURES: readonly FeatureId[] = [
  NETWORK_FEATURES.interfaces,
  NETWORK_FEATURES.cabling,
  NETWORK_FEATURES.operations,
  NETWORK_FEATURES.virtualSwitches,
];

/** A configuration that sets the Port_Error_Threshold. */
function withThreshold(value: number): RegistryConfig {
  return {
    extensions: {
      [NETWORK_EXTENSION_NAME]: { settings: { [NETWORK_SETTINGS.portErrorThreshold]: value } },
    },
  };
}

/** A configuration with one simulated Cloud_Connection that sets the network counts. */
function withNetworkCounts(counts: Readonly<Record<string, number>>): RegistryConfig {
  return {
    cloudConnections: [
      {
        id: "sim-1",
        name: "Lab",
        adapterType: "simulated",
        simulated: { extensionCounts: { [NETWORK_EXTENSION_NAME]: counts } },
      },
    ],
  };
}

/** The registry's resolved Network_Extension. */
function networkDeclarationOf(registry: ExtensionRegistry) {
  return registry.declarations.find(({ name }) => name === NETWORK_EXTENSION_NAME);
}

/** The bound default Health_Rule of a Network_Port with that identifier. */
function portRule(registry: ExtensionRegistry, id: string) {
  const found = registry.healthRulesFor(NETWORK_KINDS.networkPort).find((r) => r.id === id);
  if (found === undefined) {
    throw new Error(`no Network_Port rule ${id}`);
  }
  return found;
}

/** An Up, administratively Up Network_Port with the given error rate, as a rule's input. */
function upPort(errorRate: number) {
  return {
    own: {
      [NETWORK_SIGNALS.linkState]: "Up",
      [NETWORK_SIGNALS.administrativeState]: "Up",
      [NETWORK_SIGNALS.errorRate]: errorRate,
    },
    fields: {},
    related: [],
  };
}

describe("Network_Extension in the default modules (Req 1.2)", () => {
  it("loads the default modules without a fault and enables the Network_Extension without a setting", () => {
    for (const config of [{}, { extensions: { [NETWORK_EXTENSION_NAME]: {} } }]) {
      const registry = registryOf(buildExtensionRegistry(config));

      expect(registry.declarations.map(({ name }) => name)).toEqual([
        COMPUTE_EXTENSION_NAME,
        GENERIC_EXTENSION_NAME,
        NETWORK_EXTENSION_NAME,
      ]);
      expect(networkDeclarationOf(registry)?.module).toBe(networkExtension);
      for (const name of Object.values(NETWORK_KINDS)) {
        expect(registry.kind(name)?.extension).toBe(NETWORK_EXTENSION_NAME);
      }
      for (const id of ALL_NETWORK_FEATURES) {
        expect(registry.feature(id)?.extensions).toEqual([NETWORK_EXTENSION_NAME]);
      }
      expect(registry.publicParts().map(({ name }) => name)).toContain(NETWORK_EXTENSION_NAME);
    }
  });

  it("is disabled by `enabled: false` and then contributes nothing", () => {
    const registry = registryOf(buildExtensionRegistry(DISABLE_NETWORK));

    expect(registry.declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
    ]);
    for (const name of Object.values(NETWORK_KINDS)) {
      expect(registry.kind(name)).toBeUndefined();
      expect(registry.healthRulesFor(name)).toEqual([]);
    }
    expect(registry.rackKindSlots(NETWORK_KINDS.networkRack)).toBeUndefined();
    for (const id of ALL_NETWORK_FEATURES) {
      expect(registry.feature(id)).toBeUndefined();
    }
    expect(registry.publicParts().map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
    ]);
  });
});

describe("Network_Slots_Per_Rack (Req 2.4)", () => {
  it("is 40 where the Backend_Configuration sets no value", () => {
    const registry = registryOf(buildExtensionRegistry({}));

    expect(registry.rackKindSlots(NETWORK_KINDS.networkRack)).toBe(40);
    expect(registry.kind(NETWORK_KINDS.networkRack)).toMatchObject({
      category: "rack",
      slotCount: 40,
    });
  });

  it.each([1, 24, 48])("follows rackKindSlots.Network_Rack = %i", (slots) => {
    const registry = registryOf(
      buildExtensionRegistry({ rackKindSlots: { [NETWORK_KINDS.networkRack]: slots } }),
    );

    expect(registry.rackKindSlots(NETWORK_KINDS.networkRack)).toBe(slots);
    expect(registry.kind(NETWORK_KINDS.networkRack)).toMatchObject({ slotCount: slots });
    // The Compute_Extension's Rack_Kinds keep their defaults.
    expect(registry.rackKindSlots(COMPUTE_KINDS.hostRack)).toBe(20);
    expect(registry.rackKindSlots(COMPUTE_KINDS.vmRack)).toBe(30);
  });

  it("aborts startup on a Network_Slots_Per_Rack outside 1 to 48", () => {
    for (const slots of [0, 49]) {
      const faults = faultsOf(
        buildExtensionRegistry({ rackKindSlots: { [NETWORK_KINDS.networkRack]: slots } }),
      );
      expect(faults).toEqual([
        expect.objectContaining({
          type: "configured-slot-count",
          extensions: [NETWORK_EXTENSION_NAME],
          kinds: [NETWORK_KINDS.networkRack],
        }),
      ]);
    }
  });
});

describe("Port_Error_Threshold (Req 6.8)", () => {
  it("is 0.1 where the Backend_Configuration sets none, and the port rules use it", () => {
    const registry = registryOf(buildExtensionRegistry({}));

    expect(networkDeclarationOf(registry)?.settings).toEqual({
      [NETWORK_SETTINGS.portErrorThreshold]: 0.1,
    });
    for (const id of ["port-errors", "port-up"]) {
      expect(portRule(registry, id).settings).toEqual({
        [NETWORK_SETTINGS.portErrorThreshold]: 0.1,
      });
    }
    expect(portRule(registry, "port-errors").matches(upPort(0.2))).toBe(true);
    expect(portRule(registry, "port-up").matches(upPort(0.1))).toBe(true);
    expect(portRule(registry, "port-errors").matches(upPort(0.1))).toBe(false);
  });

  it.each([0, 5, 100])("follows the Backend_Configuration value %s", (value) => {
    const registry = registryOf(buildExtensionRegistry(withThreshold(value)));

    expect(networkDeclarationOf(registry)?.settings).toEqual({
      [NETWORK_SETTINGS.portErrorThreshold]: value,
    });
    for (const id of ["port-errors", "port-up"]) {
      expect(portRule(registry, id).settings).toEqual({
        [NETWORK_SETTINGS.portErrorThreshold]: value,
      });
    }
    // An error rate at the threshold is Healthy; above it, Degraded.
    expect(portRule(registry, "port-up").matches(upPort(value))).toBe(true);
    expect(portRule(registry, "port-errors").matches(upPort(value))).toBe(false);
    expect(portRule(registry, "port-errors").matches(upPort(value + 0.5))).toBe(true);
  });

  it.each([-0.1, 100.5])("aborts startup on the value %s outside 0 to 100", (value) => {
    const faults = faultsOf(buildExtensionRegistry(withThreshold(value)));

    expect(faults).toEqual([
      expect.objectContaining({
        type: "setting-out-of-range",
        extensions: [NETWORK_EXTENSION_NAME],
        setting: NETWORK_SETTINGS.portErrorThreshold,
        value,
        range: { min: 0, max: 100 },
      }),
    ]);
    const message = faults[0]?.message ?? "";
    expect(message).toContain(`Extension ${NETWORK_EXTENSION_NAME}`);
    expect(message).toContain(NETWORK_SETTINGS.portErrorThreshold);
    expect(message).toContain("from 0 to 100");
  });
});

describe("Network simulation counts (Req 11.1)", () => {
  it("accepts every count at the ends of its declared range", () => {
    for (const counts of [
      {
        [NETWORK_COUNTS.leafSwitchesPerZone]: 1,
        [NETWORK_COUNTS.spineSwitchesPerDataHall]: 0,
        [NETWORK_COUNTS.networkPortsPerHost]: 0,
        [NETWORK_COUNTS.virtualInterfacesPerVm]: 0,
        [NETWORK_COUNTS.networksPerZone]: 1,
        [NETWORK_COUNTS.percentBlock]: 0,
        [NETWORK_COUNTS.percentDetach]: 0,
      },
      {
        [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
        [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
        [NETWORK_COUNTS.networkPortsPerHost]: 8,
        [NETWORK_COUNTS.virtualInterfacesPerVm]: 8,
        [NETWORK_COUNTS.networksPerZone]: 1_000,
        [NETWORK_COUNTS.percentBlock]: 100,
        [NETWORK_COUNTS.percentDetach]: 100,
      },
    ]) {
      expect(buildExtensionRegistry(withNetworkCounts(counts)).ok).toBe(true);
    }
  });

  it.each([
    { count: NETWORK_COUNTS.leafSwitchesPerZone, value: 0, min: 1, max: 100 },
    { count: NETWORK_COUNTS.spineSwitchesPerDataHall, value: 17, min: 0, max: 16 },
    { count: NETWORK_COUNTS.networkPortsPerHost, value: 1.5, min: 0, max: 8 },
    { count: NETWORK_COUNTS.virtualInterfacesPerVm, value: -1, min: 0, max: 8 },
    { count: NETWORK_COUNTS.networksPerZone, value: 1_001, min: 1, max: 1_000 },
    { count: NETWORK_COUNTS.percentBlock, value: 101, min: 0, max: 100 },
    { count: NETWORK_COUNTS.percentDetach, value: 101, min: 0, max: 100 },
  ])(
    "aborts startup on $count = $value, naming the Extension, the count, and the range",
    ({ count, value, min, max }) => {
      const faults = faultsOf(buildExtensionRegistry(withNetworkCounts({ [count]: value })));

      expect(faults).toEqual([
        expect.objectContaining({
          type: "simulation-count-out-of-range",
          extensions: [NETWORK_EXTENSION_NAME],
          setting: count,
          connection: "Lab",
          value,
          range: { min, max },
        }),
      ]);
      const message = faults[0]?.message ?? "";
      expect(message).toContain(`Extension ${NETWORK_EXTENSION_NAME}`);
      expect(message).toContain(count);
      expect(message).toContain(`from ${min} to ${max.toLocaleString("en-US")}`);
    },
  );
});

describe("Capability_Sets (Req 5.1, 5.8, 5.15, 5.16)", () => {
  const registrations = [AWS_ADAPTER_REGISTRATION, AZURE_ADAPTER_REGISTRATION];
  const capabilitySetOf = (
    registry: ExtensionRegistry,
    registration: (typeof registrations)[number],
  ) =>
    providerCapabilitySet(registry, registration.adapterType, {
      changeEvents: registration.changeEvents,
      capabilityRemovals: [],
    });
  const simulatedSetOf = (registry: ExtensionRegistry) =>
    simulatedCapabilitySet(registry, { capabilityRemovals: [] });

  it.each(registrations)(
    "$adapterType includes network-interfaces, interface-operations, and virtual-switches and not network-cabling",
    (registration) => {
      const set = capabilitySetOf(registryOf(buildExtensionRegistry({})), registration);

      expect(set).toContain(NETWORK_FEATURES.interfaces);
      expect(set).toContain(NETWORK_FEATURES.operations);
      expect(set).toContain(NETWORK_FEATURES.virtualSwitches);
      expect(set).not.toContain(NETWORK_FEATURES.cabling);
      // The network features follow the Generic feature, in module order.
      expect(set.slice(-4)).toEqual([
        GENERIC_FEATURE,
        NETWORK_FEATURES.interfaces,
        NETWORK_FEATURES.operations,
        NETWORK_FEATURES.virtualSwitches,
      ]);
    },
  );

  it("the Simulated_Adapter's includes all four network features and interface-activity", () => {
    const set = simulatedSetOf(registryOf(buildExtensionRegistry({})));

    expect(set[0]).toBe(CHANGE_EVENTS_FEATURE);
    expect(set.slice(-5)).toEqual([...ALL_NETWORK_FEATURES, ACTIVITY_FEATURES.interfaceActivity]);
  });

  it("the Simulated_Adapter's holds neither activity feature while the Activity_Interval is 0", () => {
    const set = simulatedCapabilitySet(registryOf(buildExtensionRegistry({})), {
      capabilityRemovals: [],
      simSettings: { activityInterval: 0 },
    });

    expect(set).not.toContain(ACTIVITY_FEATURES.vmActivity);
    expect(set).not.toContain(ACTIVITY_FEATURES.interfaceActivity);
    expect(set.slice(-4)).toEqual(ALL_NETWORK_FEATURES);
  });

  it("none includes a network feature with the Network_Extension disabled", () => {
    const registry = registryOf(buildExtensionRegistry(DISABLE_NETWORK));
    const sets = [
      ...registrations.map((registration) => capabilitySetOf(registry, registration)),
      simulatedSetOf(registry),
    ];

    for (const set of sets) {
      for (const id of ALL_NETWORK_FEATURES) {
        expect(set).not.toContain(id);
      }
      expect(set).toContain(GENERIC_FEATURE);
    }
  });
});

describe("membership Association_Kinds in the public parts (Req 4.15; design choice 20)", () => {
  it("give Network_Membership its Component_Kinds and Network_Representation the Switch entity kind", () => {
    const network = registryOf(buildExtensionRegistry({}))
      .publicParts()
      .find(({ name }) => name === NETWORK_EXTENSION_NAME);
    const byName = new Map((network?.associationKinds ?? []).map((kind) => [kind.name, kind]));
    expect(byName.get(NETWORK_KINDS.networkMembership)?.memberRecordKinds).toEqual([
      NETWORK_KINDS.networkPort,
      NETWORK_KINDS.virtualInterface,
    ]);
    expect(byName.get(NETWORK_KINDS.networkRepresentation)?.memberRecordKinds).toEqual([
      NETWORK_KINDS.switch,
    ]);
  });
});
