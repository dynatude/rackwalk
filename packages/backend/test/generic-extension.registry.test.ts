// Unit tests of the Generic_Extension as registered in the backend's EXTENSION_MODULES
// (generic-resources tasks.md, task 7.2): the registry loads the default modules (Req 1.2), the
// Generic_Extension is enabled without a setting and disabled by `enabled: false` (Req 1.2), the
// Generic_Slots_Per_Rack defaults to 40 and follows `rackKindSlots.Generic_Rack` (Req 2.3), an
// out-of-range simulation count aborts startup (Req 6.1), and the AWS and Azure Capability_Sets
// include `generic-resources` exactly while the Generic_Extension is enabled (Req 1.3, 4.1, 4.5).
// Task 17.4 adds: the Generic Provider_Supports read both kinds, Generic_Resource and
// Storage_Resource, through one reader (Req 1.6, 4.5), and the Storage_Slots_Per_Rack defaults to
// 40 and follows `rackKindSlots.Storage_Rack` (Req 11.2).
import { COMPUTE_FEATURES, COMPUTE_KINDS, type FeatureId } from "@rackwalk/contract";
import {
  GENERIC_COUNTS,
  GENERIC_EXTENSION_NAME,
  GENERIC_FEATURE,
  GENERIC_KINDS,
  genericExtension,
} from "@rackwalk/extension-generic";
import {
  NETWORK_EXTENSION_NAME,
  NETWORK_FEATURES,
  networkExtension,
} from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { AWS_ADAPTER_REGISTRATION } from "../src/adapters/aws/registration.js";
import { AZURE_ADAPTER_REGISTRATION } from "../src/adapters/azure/registration.js";
import { providerCapabilitySet, providerSupportsFor } from "../src/adapters/provider-support.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../src/extensions/compute.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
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

const DISABLE_GENERIC: RegistryConfig = {
  extensions: { [GENERIC_EXTENSION_NAME]: { enabled: false } },
};

/** A configuration with one simulated Cloud_Connection that sets the Generic counts. */
function withGenericCounts(counts: Readonly<Record<string, number>>): RegistryConfig {
  return {
    cloudConnections: [
      {
        id: "sim-1",
        name: "Lab",
        adapterType: "simulated",
        simulated: { extensionCounts: { [GENERIC_EXTENSION_NAME]: counts } },
      },
    ],
  };
}

describe("Generic_Extension in the default modules", () => {
  it("is compiled into EXTENSION_MODULES after the Compute_Extension", () => {
    expect(EXTENSION_MODULES).toEqual([computeExtension, genericExtension, networkExtension]);
  });

  it("loads the default modules without a fault and enables the Generic_Extension without a setting (Req 1.2)", () => {
    for (const config of [{}, { extensions: { [GENERIC_EXTENSION_NAME]: {} } }]) {
      const registry = registryOf(buildExtensionRegistry(config));

      expect(registry.declarations.map(({ name }) => name)).toEqual([
        COMPUTE_EXTENSION_NAME,
        GENERIC_EXTENSION_NAME,
        NETWORK_EXTENSION_NAME,
      ]);
      expect(registry.declarations[1]?.module).toBe(genericExtension);
      expect(registry.kind(GENERIC_KINDS.resource)).toMatchObject({
        category: "entity",
        extension: GENERIC_EXTENSION_NAME,
        equipmentKind: GENERIC_KINDS.equipment,
        features: [GENERIC_FEATURE],
      });
      expect(registry.feature(GENERIC_FEATURE)?.kinds).toEqual([
        GENERIC_KINDS.resource,
        GENERIC_KINDS.storageResource,
      ]);
      expect(registry.fallbackKind()).toBe(GENERIC_KINDS.resource);
    }
  });

  it("is disabled by `enabled: false` and then contributes nothing (Req 1.2)", () => {
    const registry = registryOf(buildExtensionRegistry(DISABLE_GENERIC));

    expect(registry.declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
    for (const name of Object.values(GENERIC_KINDS)) {
      expect(registry.kind(name)).toBeUndefined();
      expect(registry.healthRulesFor(name)).toEqual([]);
    }
    expect(registry.rackKindSlots(GENERIC_KINDS.rack)).toBeUndefined();
    expect(registry.feature(GENERIC_FEATURE)).toBeUndefined();
    expect(registry.fallbackKind()).toBeUndefined();
    expect(registry.publicParts().map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
  });
});

describe("Generic_Slots_Per_Rack (Req 2.3)", () => {
  it("is 40 where the Backend_Configuration sets no value", () => {
    const registry = registryOf(buildExtensionRegistry({}));

    expect(registry.rackKindSlots(GENERIC_KINDS.rack)).toBe(40);
    expect(registry.kind(GENERIC_KINDS.rack)).toMatchObject({ category: "rack", slotCount: 40 });
  });

  it.each([1, 12, 48])("follows rackKindSlots.Generic_Rack = %i", (slots) => {
    const registry = registryOf(
      buildExtensionRegistry({ rackKindSlots: { [GENERIC_KINDS.rack]: slots } }),
    );

    expect(registry.rackKindSlots(GENERIC_KINDS.rack)).toBe(slots);
    expect(registry.kind(GENERIC_KINDS.rack)).toMatchObject({ slotCount: slots });
    // The Compute_Extension's Rack_Kinds keep their defaults.
    expect(registry.rackKindSlots(COMPUTE_KINDS.hostRack)).toBe(20);
    expect(registry.rackKindSlots(COMPUTE_KINDS.vmRack)).toBe(40);
  });

  it("aborts startup on a Generic_Slots_Per_Rack outside 1 to 48", () => {
    for (const slots of [0, 49]) {
      const faults = faultsOf(
        buildExtensionRegistry({ rackKindSlots: { [GENERIC_KINDS.rack]: slots } }),
      );
      expect(faults).toEqual([
        expect.objectContaining({
          type: "configured-slot-count",
          extensions: [GENERIC_EXTENSION_NAME],
          kinds: [GENERIC_KINDS.rack],
        }),
      ]);
    }
  });
});

describe("Storage_Slots_Per_Rack (Req 11.2)", () => {
  it("is 40 where the Backend_Configuration sets no value", () => {
    const registry = registryOf(buildExtensionRegistry({}));

    expect(registry.rackKindSlots(GENERIC_KINDS.storageRack)).toBe(40);
    expect(registry.kind(GENERIC_KINDS.storageRack)).toMatchObject({
      category: "rack",
      slotCount: 40,
    });
  });

  it.each([1, 12, 48])("follows rackKindSlots.Storage_Rack = %i", (slots) => {
    const registry = registryOf(
      buildExtensionRegistry({ rackKindSlots: { [GENERIC_KINDS.storageRack]: slots } }),
    );

    expect(registry.rackKindSlots(GENERIC_KINDS.storageRack)).toBe(slots);
    expect(registry.kind(GENERIC_KINDS.storageRack)).toMatchObject({ slotCount: slots });
    // The Generic_Rack keeps its default.
    expect(registry.rackKindSlots(GENERIC_KINDS.rack)).toBe(40);
  });
});

describe("Generic simulation counts (Req 6.1)", () => {
  it("accepts every count at the ends of its declared range", () => {
    for (const counts of [
      {
        [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 0,
        [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 0,
        [GENERIC_COUNTS.percentWithoutStatus]: 0,
      },
      {
        [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 10_000,
        [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 10_000,
        [GENERIC_COUNTS.percentWithoutStatus]: 100,
      },
    ]) {
      expect(buildExtensionRegistry(withGenericCounts(counts)).ok).toBe(true);
    }
  });

  it.each([
    { count: GENERIC_COUNTS.resourcesPerAvailabilityZone, value: 10_001, max: 10_000 },
    { count: GENERIC_COUNTS.resourcesPerDataHallWithoutZone, value: -1, max: 10_000 },
    { count: GENERIC_COUNTS.percentWithoutStatus, value: 101, max: 100 },
  ])(
    "aborts startup on $count = $value, naming the Extension, the count, and the range",
    ({ count, value, max }) => {
      const faults = faultsOf(buildExtensionRegistry(withGenericCounts({ [count]: value })));

      expect(faults).toEqual([
        expect.objectContaining({
          type: "simulation-count-out-of-range",
          extensions: [GENERIC_EXTENSION_NAME],
          setting: count,
          connection: "Lab",
          value,
          range: { min: 0, max },
        }),
      ]);
      const message = faults[0]?.message ?? "";
      expect(message).toContain(`Extension ${GENERIC_EXTENSION_NAME}`);
      expect(message).toContain(count);
      expect(message).toContain(`from 0 to ${max.toLocaleString("en-US")}`);
    },
  );
});

describe("AWS and Azure Capability_Sets (Req 1.3, 4.1, 4.5)", () => {
  const registrations = [AWS_ADAPTER_REGISTRATION, AZURE_ADAPTER_REGISTRATION];
  // The Compute features that the AWS and Azure Provider_Supports cover: VMs and the VM Operations.
  const COMPUTE_COVERED = [
    COMPUTE_FEATURES.virtualMachines,
    COMPUTE_FEATURES.powerOn,
    COMPUTE_FEATURES.powerOff,
    COMPUTE_FEATURES.forcePowerOff,
    COMPUTE_FEATURES.reboot,
    COMPUTE_FEATURES.suspend,
    COMPUTE_FEATURES.resume,
  ];
  // The network features that the AWS and Azure Provider_Supports of the Network_Extension cover,
  // which the Capability_Set lists after the Generic feature in module order; neither provider
  // reports cabling (network-topology Req 5.1, 5.8, 5.15, 5.16, 5.21).
  const NETWORK_COVERED = [
    NETWORK_FEATURES.interfaces,
    NETWORK_FEATURES.operations,
    NETWORK_FEATURES.virtualSwitches,
  ];
  const capabilitySetOf = (
    registry: ExtensionRegistry,
    registration: (typeof registrations)[number],
    capabilityRemovals: readonly FeatureId[] = [],
  ) =>
    providerCapabilitySet(registry, registration.adapterType, {
      changeEvents: registration.changeEvents,
      capabilityRemovals,
    });

  it.each(registrations)(
    "$adapterType includes generic-resources beside virtual-machines",
    (registration) => {
      const registry = registryOf(buildExtensionRegistry({}));

      expect(capabilitySetOf(registry, registration)).toEqual([
        ...COMPUTE_COVERED,
        GENERIC_FEATURE,
        ...NETWORK_COVERED,
      ]);
    },
  );

  it.each(registrations)(
    "$adapterType does not include generic-resources with the Generic_Extension disabled",
    (registration) => {
      const registry = registryOf(buildExtensionRegistry(DISABLE_GENERIC));

      expect(capabilitySetOf(registry, registration)).toEqual([
        ...COMPUTE_COVERED,
        ...NETWORK_COVERED,
      ]);
    },
  );

  it.each(registrations)(
    "$adapterType reads both kinds of generic-resources through one reader (Req 1.6, 4.5)",
    (registration) => {
      const registry = registryOf(buildExtensionRegistry({}));
      const generic = providerSupportsFor(registry, registration.adapterType).find(
        (entry) => entry.extension === GENERIC_EXTENSION_NAME,
      );

      expect(generic?.support.readers.map((reader) => reader.kinds)).toEqual([
        [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      ]);
      expect(capabilitySetOf(registry, registration)).toContain(GENERIC_FEATURE);
    },
  );

  it.each(registrations)(
    "$adapterType has no Generic Provider_Support with the Generic_Extension disabled",
    (registration) => {
      const registry = registryOf(buildExtensionRegistry(DISABLE_GENERIC));

      expect(
        providerSupportsFor(registry, registration.adapterType).map(({ extension }) => extension),
      ).not.toContain(GENERIC_EXTENSION_NAME);
    },
  );
});
