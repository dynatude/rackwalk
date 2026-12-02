// A variant of the Generic_Extension module whose declaration declares no Storage_Resource, no
// Storage_Equipment, and no Storage_Rack: the Generic_Extension as it was before the storage
// amendment (generic-resources design.md, Property 15; Req 11.10). Everything else is the compiled
// module's: the Generic_Resource kinds, the Health_Rules for Generic_Resources, the feature, the
// simulation counts, and the Provider_Supports. The simulation generator runs with an empty list of
// Storage_Types, so that it reports no Storage_Resource either.
import type { ExtensionDeclaration, ExtensionModule, KindName } from "@rackwalk/contract";
import { GENERIC_KINDS, generateGenericItems, genericExtension } from "@rackwalk/extension-generic";
import { computeExtension } from "../../src/extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../../src/extensions/registry.js";

const STORAGE_KINDS: ReadonlySet<KindName> = new Set<KindName>([
  GENERIC_KINDS.storageResource,
  GENERIC_KINDS.storageEquipment,
  GENERIC_KINDS.storageRack,
]);

function withoutStorageKinds(kinds: readonly KindName[]): KindName[] {
  return kinds.filter((kind) => !STORAGE_KINDS.has(kind));
}

const declaration = genericExtension.declaration;

/** The Generic_Extension's declaration without the Storage_Resource kinds. */
export const GENERIC_DECLARATION_WITHOUT_STORAGE: ExtensionDeclaration = {
  ...declaration,
  entityKinds: declaration.entityKinds.filter(({ name }) => !STORAGE_KINDS.has(name)),
  equipmentKinds: declaration.equipmentKinds.filter(({ name }) => !STORAGE_KINDS.has(name)),
  rackKinds: declaration.rackKinds.filter(({ name }) => !STORAGE_KINDS.has(name)),
  healthRules: declaration.healthRules.map((rule) => ({
    ...rule,
    kinds: withoutStorageKinds(rule.kinds),
  })),
  capabilityFeatures: declaration.capabilityFeatures.map((feature) => ({
    ...feature,
    kinds: withoutStorageKinds(feature.kinds),
  })),
  ...(declaration.simulation !== undefined
    ? {
        simulation: {
          ...declaration.simulation,
          faults: declaration.simulation.faults.filter(({ kind }) => !STORAGE_KINDS.has(kind)),
        },
      }
    : {}),
};

/** The Generic_Extension module with `GENERIC_DECLARATION_WITHOUT_STORAGE`. */
export const genericExtensionWithoutStorage: ExtensionModule = {
  ...genericExtension,
  declaration: GENERIC_DECLARATION_WITHOUT_STORAGE,
  ...(genericExtension.simulation !== undefined
    ? {
        simulation: {
          ...genericExtension.simulation,
          generate: (input) => generateGenericItems(input, []),
        },
      }
    : {}),
};

/** The Compute_Extension with the Generic_Extension without Storage_Resources. */
export const GENERIC_WITHOUT_STORAGE_REGISTRY: ExtensionRegistry = (() => {
  const built = buildExtensionRegistry({}, [computeExtension, genericExtensionWithoutStorage]);
  if (!built.ok) {
    throw new Error(built.faults.map((fault) => fault.message).join("; "));
  }
  return built.registry;
})();
