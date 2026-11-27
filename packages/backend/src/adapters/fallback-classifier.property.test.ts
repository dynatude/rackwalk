// Feature: hall-model, Property 31: Fallback-kind partition.
// For all raw provider resources, enabled Extension_Declarations with a fallback kind, and
// Cloud_Connection exclusion lists, every reported resource is classified as exactly one of a Host,
// a VM, an Extension entity/Component/Link of a declared kind, or an entity of the fallback kind,
// except resources whose provider type is in the exclusion list, which are reported as nothing; no
// resource is both a declared kind and the fallback kind.
//
// **Validates: Requirements 9.29, 9.31**
//
// Each case holds the resources that a Cloud_Adapter read for the fallback kind, the provider
// identifiers that it reports as Hosts, VMs, Fixture_Appliances, Fixture_Segments, Fixture_Ports,
// and Fixture_Cables, and the Cloud_Connection's excluded resource types. The identifiers come from
// a small pool, so the resources repeat identifiers and overlap the reported ones. The types come
// from the fixture's provider types and their case and space variants, and the exclusion lists
// draw from the same types.
//
// The test reads the criteria as fallback-classifier.ts does:
// - A provider identifier names one resource of the Cloud_Connection (Req 2.7), so the partition
//   is over provider identifiers. A resource that the list gives more than once has the type of
//   each listing, and it is of an excluded type when any of those types is in the exclusion list.
// - The exclusion list holds types as the provider names them (Req 9.31), so only the same string
//   matches: a case or space variant of an excluded type is another type.
// - Req 9.31 governs entities of the fallback kind only. A resource that the Cloud_Adapter reports
//   as a Host, a VM, or an item of another declared kind stays that item whatever its type, so the
//   test checks that a resource of an excluded type is no entity of the fallback kind.
//
// The classifier's result then goes through `normalize`, with the Compute_Extension and the
// fixture Extension enabled and beside the reported items, and the test checks that the normalized
// Inventory holds no key both as an item of a declared kind and as an entity of the fallback kind,
// and that normalization skipped no item for repeating another item's provider identifier.
import {
  type CapabilitySet,
  COMPUTE_KINDS,
  type ConnectionId,
  type FieldValues,
  type ItemKey,
  type KindName,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawInventory,
  type RawLink,
  STATUS_SIGNAL,
  type VmFields,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_APPLIANCE_RESOURCE_TYPE,
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_RESOURCE_TYPES,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { entityKey } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { normalize } from "../inventory/normalize.js";
import { classifyFallbackResources } from "./fallback-classifier.js";

// ---------------------------------------------------------------------------------------------
// The registry: the Compute_Extension and the fixture Extension, whose fallback kind is
// Fixture_Resource
// ---------------------------------------------------------------------------------------------

function fixtureRegistry(): ExtensionRegistry {
  const result = buildExtensionRegistry(
    { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } },
    [computeExtension, fixtureExtension],
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const registry = fixtureRegistry();
const capabilitySet: CapabilitySet = registry.features.map(({ id }) => id);

const CONN = "conn-property-31" as ConnectionId;
const RECEIVED_AT = 1_790_000_000_000;
const REGION = "r1";
const ZONE = "r1a";

/** Identifiers that no generated identifier repeats: longer than any of them. */
const ABSENT_ENTITY = "absent-entity";
const ABSENT_PORTS = ["absent-port-a", "absent-port-b"] as const;

// ---------------------------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------------------------

/** A small pool, with case and space variants of one identifier and the empty identifier. */
const ID_POOL = ["i-1", "i-2", "I-1", "i-1 ", "vol-1", "db/1", "arn:aws:s3:::a", ""] as const;

/** Mostly an identifier of the pool, sometimes any short text. */
const arbProviderId: fc.Arbitrary<ProviderId> = fc.oneof(
  { arbitrary: fc.constantFrom(...ID_POOL), weight: 5 },
  { arbitrary: fc.string({ maxLength: 3 }), weight: 1 },
);

/** The fixture's provider types, the type under which it lists its appliances, and one AWS type. */
const BASE_TYPES = [
  ...FIXTURE_RESOURCE_TYPES,
  FIXTURE_APPLIANCE_RESOURCE_TYPE,
  "AWS::EC2::Volume",
] as const;

/** Variants of a type that exact matching tells apart from the type (Req 9.31). */
const TYPE_VARIANTS = {
  upper: (type: string) => type.toUpperCase(),
  lower: (type: string) => type.toLowerCase(),
  capitalized: (type: string) => `${type.charAt(0).toUpperCase()}${type.slice(1)}`,
  leadingSpace: (type: string) => ` ${type}`,
  trailingSpace: (type: string) => `${type} `,
} as const;

type TypeVariant = keyof typeof TYPE_VARIANTS;

const arbVariantType = fc
  .tuple(
    fc.constantFrom(...BASE_TYPES),
    fc.constantFrom(...(Object.keys(TYPE_VARIANTS) as TypeVariant[])),
  )
  .map(([type, variant]) => TYPE_VARIANTS[variant](type));

/** Mostly a base type, so that resource types and excluded types often meet; sometimes a variant. */
const arbProviderType = fc.oneof(
  { arbitrary: fc.constantFrom(...BASE_TYPES), weight: 3 },
  { arbitrary: arbVariantType, weight: 1 },
);

const arbResource: fc.Arbitrary<RawFallbackResource> = fc
  .record({
    providerId: arbProviderId,
    providerType: arbProviderType,
    name: fc.constantFrom("first", "second", "third"),
    region: fc.constantFrom(REGION, "r2"),
    zoned: fc.boolean(),
    status: fc.constantFrom(undefined, "ok", "fault"),
  })
  .map(({ providerId, providerType, name, region, zoned, status }) => ({
    providerId,
    providerType,
    name,
    region,
    availabilityZone: zoned ? `${region}a` : "none",
    healthSignals: status === undefined ? [] : [{ name: STATUS_SIGNAL, value: status }],
    fields: { resourceType: providerType },
  }));

/** The kinds as which the Cloud_Adapter reports the reported identifiers. */
const REPORTED_CLASSES = ["host", "vm", "appliance", "segment", "port", "cable"] as const;
type ReportedClass = (typeof REPORTED_CLASSES)[number];

interface ReportedItem {
  readonly providerId: ProviderId;
  readonly itemClass: ReportedClass;
}

/** Each reported identifier names one item (Req 2.7). */
const arbReported: fc.Arbitrary<ReportedItem[]> = fc.uniqueArray(
  fc.record({ providerId: arbProviderId, itemClass: fc.constantFrom(...REPORTED_CLASSES) }),
  { selector: ({ providerId }) => providerId, maxLength: 8 },
);

const arbCase = fc.record({
  resources: fc.array(arbResource, { maxLength: 24 }),
  reported: arbReported,
  excludedResourceTypes: fc.array(arbProviderType, { maxLength: 4 }),
});

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The listings of each provider identifier, in read order. */
function listingsById(
  resources: readonly RawFallbackResource[],
): Map<ProviderId, RawFallbackResource[]> {
  const byId = new Map<ProviderId, RawFallbackResource[]>();
  for (const resource of resources) {
    const listings = byId.get(resource.providerId);
    if (listings === undefined) {
      byId.set(resource.providerId, [resource]);
    } else {
      listings.push(resource);
    }
  }
  return byId;
}

/** The item at `index` of a list taken round and round; undefined for an empty list. */
function cyclic<T>(items: readonly T[], index: number): T | undefined {
  return items.length === 0 ? undefined : items[index % items.length];
}

const VM_FIELDS: VmFields = {
  powerState: "Running",
  vcpuCount: 2,
  memoryBytes: 4_294_967_296,
  ipAddresses: ["10.0.0.5"],
  lastPowerChange: 1_789_000_000_000,
};

function rawEntity(
  kind: KindName,
  providerId: ProviderId,
  fields: FieldValues,
  availabilityZone?: string,
): RawEntity {
  return {
    providerId,
    kind,
    name: providerId,
    region: REGION,
    ...(availabilityZone !== undefined ? { availabilityZone } : {}),
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok" }],
    fields,
  };
}

/**
 * The full read: the reported items, each of its class, and the classifier's result as the
 * fallback-kind resources. Each Fixture_Port belongs to a reported Host or Fixture_Appliance where
 * there is one, and each Fixture_Cable connects two reported Fixture_Ports where there are two;
 * normalization skips the others, which does not change what the test checks.
 */
function fullRead(
  reported: readonly ReportedItem[],
  fallbackResources: RawFallbackResource[],
): RawInventory {
  const idsOf = (...classes: ReportedClass[]) =>
    reported
      .filter(({ itemClass }) => classes.includes(itemClass))
      .map(({ providerId }) => providerId);
  const portHolders = idsOf("host", "appliance");
  const ports = idsOf("port");

  const entities: RawEntity[] = [
    ...idsOf("host").map((id) => rawEntity(COMPUTE_KINDS.host, id, {}, ZONE)),
    ...idsOf("vm").map((id) => rawEntity(COMPUTE_KINDS.vm, id, VM_FIELDS, ZONE)),
    ...idsOf("appliance").map((id) =>
      rawEntity(FIXTURE_KINDS.appliance, id, { serial: `serial ${id}` }, ZONE),
    ),
    ...idsOf("segment").map((id, index) =>
      rawEntity(FIXTURE_KINDS.segment, id, { segmentNumber: index }),
    ),
  ];
  const components: RawComponent[] = ports.map((providerId, index) => ({
    providerId,
    kind: FIXTURE_KINDS.port,
    name: providerId,
    entityProviderId: cyclic(portHolders, index) ?? ABSENT_ENTITY,
    healthSignals: [{ name: "linkState", value: "up" }],
    fields: { mac: `02:00:00:00:00:${index.toString(16).padStart(2, "0")}` },
  }));
  const links: RawLink[] = idsOf("cable").map((providerId, index) => ({
    providerId,
    kind: FIXTURE_KINDS.cable,
    endpoints: [
      cyclic(ports, 2 * index) ?? ABSENT_PORTS[0],
      cyclic(ports, 2 * index + 1) ?? ABSENT_PORTS[1],
    ],
    healthSignals: [{ name: "signalLoss", value: 0.5 }],
    fields: { lengthMeters: 3 },
  }));
  return {
    order: { basis: "sequence", value: 1 },
    regions: [{ name: REGION }],
    availabilityZones: [{ name: ZONE, region: REGION }],
    entities,
    components,
    links,
    fallbackResources,
    incompleteReads: [],
  };
}

const show = (value: unknown) => JSON.stringify(value);

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 31: Fallback-kind partition", () => {
  it("makes each read resource one item of a declared kind or one entity of the fallback kind, and a resource of an excluded type no entity of the fallback kind", () => {
    expect(registry.fallbackKind()).toBe(FIXTURE_KINDS.resource);

    fc.assert(
      fc.property(arbCase, ({ resources, reported, excludedResourceTypes }) => {
        const reportedIds = new Set(reported.map(({ providerId }) => providerId));
        const excludedTypes = new Set(excludedResourceTypes);
        const fallback = classifyFallbackResources({
          resources,
          reportedProviderIds: reportedIds,
          excludedResourceTypes,
        });
        const fallbackIds = fallback.map(({ providerId }) => providerId);
        const fallbackIdSet = new Set(fallbackIds);

        // No identifier twice, and each entity of the fallback kind is a read listing whose type is
        // not excluded.
        expect(fallbackIdSet.size, `identifiers ${show(fallbackIds)}`).toBe(fallbackIds.length);
        for (const entity of fallback) {
          expect(resources.includes(entity), `${show(entity)} is a read listing`).toBe(true);
          expect(excludedTypes.has(entity.providerType), `type of ${show(entity)}`).toBe(false);
        }

        // Req 9.31: a resource of an excluded type is no entity of the fallback kind.
        for (const resource of resources) {
          if (excludedTypes.has(resource.providerType)) {
            expect(
              fallbackIdSet.has(resource.providerId),
              `${show(resource.providerId)} has the excluded type ${show(resource.providerType)}`,
            ).toBe(false);
          }
        }

        // Req 9.29: a resource none of whose types is excluded is either an item of a declared
        // kind or an entity of the fallback kind, and not both.
        for (const [providerId, listings] of listingsById(resources)) {
          if (listings.some(({ providerType }) => excludedTypes.has(providerType))) {
            continue;
          }
          const classes = [
            ...(reportedIds.has(providerId) ? ["declared kind"] : []),
            ...(fallbackIdSet.has(providerId) ? ["fallback kind"] : []),
          ];
          expect(classes, `classes of ${show(providerId)}`).toHaveLength(1);
        }

        // No resource is both an item of a declared kind and an entity of the fallback kind.
        for (const providerId of fallbackIds) {
          expect(reportedIds.has(providerId), `${show(providerId)} is reported`).toBe(false);
        }

        // Through normalization, beside the reported items.
        const { inventory, problems } = normalize({
          raw: fullRead(reported, fallback),
          topology: [],
          registry,
          capabilitySet,
          connectionId: CONN,
          receivedAt: RECEIVED_AT,
        });
        const fallbackKeys = inventory.entities
          .filter(({ kind }) => kind === FIXTURE_KINDS.resource)
          .map(({ key }) => key);
        const declared = [
          ...inventory.entities.filter(({ kind }) => kind !== FIXTURE_KINDS.resource),
          ...inventory.components,
          ...inventory.links,
        ];
        const declaredKeys = new Set<ItemKey>(declared.map(({ key }) => key));

        expect(
          problems.filter(({ kind }) => kind === "duplicate-provider-id-skipped"),
          "items skipped for a repeated provider identifier",
        ).toEqual([]);
        expect(
          fallbackKeys.filter((key) => declaredKeys.has(key)),
          "keys both of a declared kind and of the fallback kind",
        ).toEqual([]);
        const expectedKeys = fallbackIds.map((providerId) => entityKey(CONN, providerId));
        expect(fallbackKeys).toHaveLength(expectedKeys.length);
        expect(new Set(fallbackKeys)).toEqual(new Set(expectedKeys));
        for (const item of declared) {
          expect(reportedIds.has(item.providerId), `${item.key} is a reported item`).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });
});
