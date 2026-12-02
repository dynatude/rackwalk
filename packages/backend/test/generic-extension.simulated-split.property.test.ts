// Feature: generic-resources, Property 13: The simulation splits by the list and keeps every other
// value.
// For all Simulated_Adapter settings within the allowed ranges, all random seeds, all lists of
// Storage_Types, including the empty list, and all lists of types to leave out, including the empty
// list, the world that `generateWorld` builds with `generateGenericItems` under that list reports
// each generated resource that it reports with the identifier, the name, the provider type, the
// fields, and the Health_Signals that the same resource has with both lists empty. It reports as
// Storage_Resources exactly the generated resources whose type is in the list of Storage_Types and
// is not left out, and it reports no generated resource whose type is left out.
//
// **Validates: Requirements 6.8, 6.9**
//
// The cases come from `arbSimSettings` with a registry of the Compute and Generic modules. The
// Generic module's simulation generator is replaced, per case, by `generateGenericItems` under the
// generated Storage_Type list. Each case's world is compared with the world of the same settings,
// seed, and Capability_Set under an empty Storage_Type list and an empty left-out list, in which
// every generated resource is a fallback-kind resource.
import {
  isStorageType,
  type ProviderId,
  type RawEntity,
  type RawFallbackResource,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import {
  GENERIC_EXTENSION_NAME,
  GENERIC_FIELDS,
  GENERIC_KINDS,
  generateGenericItems,
  genericExtension,
  PROVIDER_TYPES,
} from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import {
  generateWorld,
  type SimulationExtension,
  type SimWorld,
} from "../src/adapters/simulated/generate.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { arbSimSettings, type SimSettingsCase } from "./support/arb/sim-settings.js";
import { arbAnyCase, TYPE_POOL } from "./support/arb/storage.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

const built = buildExtensionRegistry({}, [computeExtension, genericExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;

/** The simulated provider types and the pool of listed types, without repeats. */
const TYPES: readonly string[] = [...new Set<string>([...PROVIDER_TYPES, ...TYPE_POOL])];

/** A type as written or in a generated letter case. */
const arbType: fc.Arbitrary<string> = fc
  .constantFrom(...TYPES)
  .chain((type) => fc.oneof(fc.constant(type), arbAnyCase(type)));

/** A Storage_Type list: the default list, generated types in any letter case, or none. */
const arbStorageTypes: fc.Arbitrary<readonly string[]> = fc.oneof(
  fc.constant(STORAGE_TYPES),
  fc.array(arbType, { maxLength: 8 }),
  fc.constant([] as string[]),
);

/**
 * A left-out list: simulated types as written, types in any letter case, which the exact
 * comparison may not match, and a type that nothing generates; or none.
 */
const arbLeftOut: fc.Arbitrary<readonly string[]> = fc.oneof(
  fc.constant([] as string[]),
  fc
    .record({
      simulated: fc.subarray([...PROVIDER_TYPES]),
      other: fc.array(arbType, { maxLength: 3 }),
      unlisted: fc.subarray(["type-nothing-generates"]),
    })
    .map(({ simulated, other, unlisted }) => [...simulated, ...other, ...unlisted]),
);

const arbCase = fc.record({
  sim: arbSimSettings({ registry: REGISTRY }),
  storageTypes: arbStorageTypes,
  leftOut: arbLeftOut,
});

/** The registry's Extensions with the Generic generator under the given Storage_Types. */
function extensionsWith(storageTypes: readonly string[]): SimulationExtension[] {
  return REGISTRY.declarations.map((resolved) =>
    resolved.name === GENERIC_EXTENSION_NAME
      ? {
          ...resolved,
          module: {
            ...resolved.module,
            simulation: {
              generate: (input) => generateGenericItems(input, storageTypes),
              operationChanges: [],
            },
          },
        }
      : resolved,
  );
}

function worldOf(
  c: SimSettingsCase,
  storageTypes: readonly string[],
  leftOut: readonly string[],
): SimWorld {
  const capabilitySet = simulatedCapabilitySet(c.registry, {
    simSettings: c.settings,
    capabilityRemovals: c.capabilityRemovals,
  });
  return generateWorld(c.settings, extensionsWith(storageTypes), c.seed, {
    capabilitySet,
    excludedResourceTypes: [...leftOut],
    startTime: c.loadedAt,
  });
}

/** The provider type that a resource reports in its fields. */
function providerTypeOf(item: Pick<RawEntity, "fields">): unknown {
  return item.fields?.[GENERIC_FIELDS.providerType];
}

describe("Feature: generic-resources, Property 13: The simulation splits by the list and keeps every other value", () => {
  it(
    "reports Storage_Resources exactly by the list, leaves out the left-out types, and keeps every value",
    () => {
      let withStorage = 0;
      let withLeftOut = 0;
      fc.assert(
        fc.property(arbCase, ({ sim: c, storageTypes, leftOut }) => {
          const baseline = worldOf(c, [], []);
          const world = worldOf(c, storageTypes, leftOut);

          // With both lists empty, no generated resource is a Storage_Resource.
          expect(
            baseline.entities.filter(({ kind }) => kind === GENERIC_KINDS.storageResource),
          ).toEqual([]);
          const generated = new Map<ProviderId, RawFallbackResource>(
            baseline.fallbackResources.map((resource) => [resource.providerId, resource]),
          );
          const excluded = new Set(leftOut);

          const storage = world.entities.filter(
            ({ kind }) => kind === GENERIC_KINDS.storageResource,
          );
          const reportedIds = new Set<ProviderId>();

          // Each Storage_Resource keeps every value of the same generated resource.
          for (const entity of storage) {
            reportedIds.add(entity.providerId);
            const source = generated.get(entity.providerId);
            expect(source, entity.providerId).toBeDefined();
            if (source === undefined) continue;
            expect(entity.name).toBe(source.name);
            expect(entity.region).toBe(source.region);
            expect(entity.availabilityZone).toBe(source.availabilityZone);
            expect(entity.healthSignals).toEqual(source.healthSignals);
            expect(entity.fields).toEqual(source.fields);
            expect(providerTypeOf(entity)).toBe(source.providerType);
          }

          // Each fallback resource is the same generated resource, unchanged.
          for (const resource of world.fallbackResources) {
            reportedIds.add(resource.providerId);
            expect(resource).toEqual(generated.get(resource.providerId));
          }

          // Exactly the resources of a Storage_Type that is not left out are Storage_Resources;
          // the resources of no Storage_Type that are not left out stay; nothing left out stays.
          const expectedStorage = [...generated.values()]
            .filter(
              ({ providerType }) =>
                isStorageType(providerType, storageTypes) && !excluded.has(providerType),
            )
            .map(({ providerId }) => providerId)
            .sort();
          const expectedFallback = [...generated.values()]
            .filter(
              ({ providerType }) =>
                !isStorageType(providerType, storageTypes) && !excluded.has(providerType),
            )
            .map(({ providerId }) => providerId)
            .sort();
          expect(storage.map(({ providerId }) => providerId).sort()).toEqual(expectedStorage);
          expect(world.fallbackResources.map(({ providerId }) => providerId).sort()).toEqual(
            expectedFallback,
          );
          for (const id of reportedIds) {
            const type = generated.get(id)?.providerType;
            expect(type !== undefined && excluded.has(type), id).toBe(false);
          }

          // The rest of the world is unchanged.
          expect(world.regions).toEqual(baseline.regions);
          expect(world.availabilityZones).toEqual(baseline.availabilityZones);
          expect(world.hosts).toEqual(baseline.hosts);
          expect(world.vms).toEqual(baseline.vms);
          expect(
            world.entities.filter(({ kind }) => kind !== GENERIC_KINDS.storageResource),
          ).toEqual(baseline.entities);

          if (storage.length > 0) withStorage += 1;
          if ([...generated.values()].some(({ providerType }) => excluded.has(providerType))) {
            withLeftOut += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );
      // The property is not vacuous: many cases split resources and leave some out.
      expect(withStorage).toBeGreaterThan(NUM_RUNS / 10);
      expect(withLeftOut).toBeGreaterThan(NUM_RUNS / 10);
    },
    TEST_TIMEOUT_MS,
  );
});
