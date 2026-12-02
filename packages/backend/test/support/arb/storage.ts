// fast-check arbitraries for the storage properties of the generic-resources amendment
// (generic-resources design.md, Properties 7 to 16; Req 9.8, 10.7, 11.10, 11.11).
//
// - `arbStorageInventory` gives a normalized Inventory of one Cloud_Connection under the Compute and
//   Generic modules (`arbInventory`) that mixes Generic_Resources and Storage_Resources, each given
//   either no Health_Signal or one fresh `status` of `ok`, `warning`, `fault`, or a value that no
//   default Health_Rule matches, with the choice of each by entity key. In one case in five no
//   resource reports a status, so that Racks that count nothing are common.
// - `arbStoragePartitionCase` gives resource listings with repeated identifiers and types in any
//   letter case, Storage_Types among them, a list of Storage_Types (the default list, a part of the
//   type pool, or none), a list of types to leave out drawn partly from the listed types as listed,
//   partly from the pool in another letter case, and partly from types that nothing lists, and
//   provider identifiers reported as something else: identifiers of listings of no Storage_Type
//   whose identifier no listing of a Storage_Type repeats, and identifiers that nothing lists.
// - `arbFormerGenericLayoutInput` gives the input of one mapping (`arbLayoutInput`) whose
//   Previous_Layout comes from mapping the same Inventory with a generated subset of its
//   Storage_Resources standing as Generic_Resources, so that the Previous_Layout holds their
//   Equipment as Generic_Equipment in Generic_Racks. Keys do not depend on the kind, so each such
//   entity keeps its key.
import {
  type Entity,
  type EntityKey,
  type HealthSignal,
  type Inventory,
  isStorageType,
  type ProviderId,
  type RawFallbackResource,
  type RawHealthSignal,
  STATUS_SIGNAL,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS, genericExtension } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { computeExtension } from "../../../src/extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
} from "../../../src/extensions/registry.js";
import { mapLayout } from "../../../src/layout/map-layout.js";
import { arbHealthClock, type HealthClock } from "./health.js";
import { arbInventory, type InventorySize } from "./inventory.js";
import {
  arbLayoutInput,
  type LayoutArbSize,
  type LayoutInputCase,
  type LayoutMapperInput,
} from "./layout.js";

// ---------------------------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------------------------

/** The Compute_Extension with the compiled Generic_Extension, Storage_Resources included. */
export const STORAGE_REGISTRY: ExtensionRegistry = (() => {
  const built = buildExtensionRegistry({}, [computeExtension, genericExtension]);
  if (!built.ok) {
    throw new Error(built.faults.map((fault) => fault.message).join("; "));
  }
  return built.registry;
})();

/** Whether the entity is a Generic_Resource or a Storage_Resource. */
export function isGenericOrStorage(entity: Pick<Entity, "kind">): boolean {
  return entity.kind === GENERIC_KINDS.resource || entity.kind === GENERIC_KINDS.storageResource;
}

// ---------------------------------------------------------------------------------------------
// Inventories with and without a status
// ---------------------------------------------------------------------------------------------

/** What one resource reports: no Health_Signal, or a `status` with one of these values. */
export const STATUS_CHOICES = ["none", "ok", "warning", "fault", "other"] as const;
export type StatusChoice = (typeof STATUS_CHOICES)[number];

/** A `status` value that no default Health_Rule of the Generic_Extension matches. */
export const UNMATCHED_STATUS = "status-no-rule-knows";

/** The `status` value of a choice, or undefined for `none`. */
export function statusValueOf(choice: StatusChoice): string | undefined {
  return choice === "none" ? undefined : choice === "other" ? UNMATCHED_STATUS : choice;
}

/** An Inventory of Generic_Resources and Storage_Resources with the status choice of each. */
export interface StorageInventoryCase {
  readonly registry: ExtensionRegistry;
  readonly clock: HealthClock;
  readonly inventory: Inventory;
  /** The choice of each Generic_Resource and Storage_Resource, by entity key. */
  readonly choices: ReadonlyMap<EntityKey, StatusChoice>;
}

export interface StorageInventoryOptions {
  /** The counts of the Inventory; up to 8 entities of each kind per Region by default. */
  readonly size?: Partial<InventorySize>;
}

/** The Inventory with each Generic_Resource and Storage_Resource given the chosen status. */
export function arbStorageInventory(
  options: StorageInventoryOptions = {},
): fc.Arbitrary<StorageInventoryCase> {
  return arbInventory({
    registry: STORAGE_REGISTRY,
    maxConnections: 1,
    size: { maxEntitiesPerKind: 8, ...options.size },
  }).chain((c) => {
    const source = c.inventories[0];
    if (source === undefined) {
      throw new Error("arbInventory gave no Cloud_Connection");
    }
    return fc
      .record({
        clock: arbHealthClock,
        noneOnly: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
        picks: fc.array(fc.constantFrom(...STATUS_CHOICES), { minLength: 1, maxLength: 64 }),
        ages: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
      })
      .map(({ clock, noneOnly, picks, ages }): StorageInventoryCase => {
        const choices = new Map<EntityKey, StatusChoice>();
        let index = 0;
        const withStatus = (entity: Entity): Entity => {
          if (!isGenericOrStorage(entity)) {
            return entity;
          }
          const at = index;
          index += 1;
          const choice: StatusChoice = noneOnly ? "none" : (picks[at % picks.length] ?? "none");
          choices.set(entity.key, choice);
          const age = (ages[at % ages.length] ?? 0) % clock.stalenessThresholdMs;
          const value = statusValueOf(choice);
          const healthSignals: HealthSignal[] =
            value === undefined
              ? []
              : [{ name: STATUS_SIGNAL, value, reportedAt: clock.now - age }];
          return { ...entity, healthSignals };
        };
        const inventory: Inventory = { ...source, entities: source.entities.map(withStatus) };
        return { registry: STORAGE_REGISTRY, clock, inventory, choices };
      });
  });
}

// ---------------------------------------------------------------------------------------------
// Listings, Storage_Type lists, and left-out lists
// ---------------------------------------------------------------------------------------------

/** Provider types that are no default Storage_Type. */
export const OTHER_PROVIDER_TYPES = [
  "rds:db",
  "elasticloadbalancing:loadbalancer",
  "lambda:function",
  "ec2:snapshot",
  "Microsoft.Sql/servers/databases",
  "Microsoft.Network/loadBalancers",
  "snapshot",
] as const;

/** The pool of listed types: the default Storage_Types and other types. */
export const TYPE_POOL: readonly string[] = [...STORAGE_TYPES, ...OTHER_PROVIDER_TYPES];

/** The type in a generated letter case, its own case included. */
export function arbAnyCase(type: string): fc.Arbitrary<string> {
  return fc
    .array(fc.boolean(), { minLength: type.length, maxLength: type.length })
    .map((upper) =>
      [...type]
        .map((char, index) => (upper[index] === true ? char.toUpperCase() : char.toLowerCase()))
        .join(""),
    );
}

/** A Storage_Type of the default list in any letter case. */
export const arbStorageTypeAnyCase: fc.Arbitrary<string> = fc
  .constantFrom(...STORAGE_TYPES)
  .chain(arbAnyCase);

/** A type of the pool, half the time as written and half the time in any letter case. */
const arbPoolType: fc.Arbitrary<string> = fc
  .constantFrom(...TYPE_POOL)
  .chain((type) => fc.oneof(fc.constant(type), arbAnyCase(type)));

/** A list of Storage_Types: the default list, a part of the type pool, or the empty list. */
export const arbStorageTypeList: fc.Arbitrary<readonly string[]> = fc.oneof(
  { arbitrary: fc.constant(STORAGE_TYPES), weight: 3 },
  { arbitrary: fc.subarray([...TYPE_POOL]), weight: 3 },
  { arbitrary: fc.constant([] as string[]), weight: 1 },
);

/** Identifiers from a small pool, so that listings repeat them often. */
const arbListingId: fc.Arbitrary<ProviderId> = fc
  .nat({ max: 11 })
  .map((n) => `resource-${n}` as ProviderId);

/** A status, or none. */
const arbRawSignals: fc.Arbitrary<RawHealthSignal[]> = fc.oneof(
  fc.constant([] as RawHealthSignal[]),
  fc
    .constantFrom("ok", "warning", "fault", UNMATCHED_STATUS)
    .map((value) => [{ name: STATUS_SIGNAL, value }]),
);

/** One listing of a resource. */
export const arbListing: fc.Arbitrary<RawFallbackResource> = fc
  .record({
    providerId: arbListingId,
    providerType: arbPoolType,
    name: fc.constantFrom("alpha", "beta", "gamma", "delta"),
    region: fc.constantFrom("us-east-1", "westeurope", "global"),
    zone: fc.option(fc.constantFrom("us-east-1a", "1", "none"), { nil: undefined }),
    healthSignals: arbRawSignals,
    tags: fc.subarray(["env=prod", "team=storage", "Name=x"]),
  })
  .map(
    ({
      providerId,
      providerType,
      name,
      region,
      zone,
      healthSignals,
      tags,
    }): RawFallbackResource => ({
      providerId,
      providerType,
      name,
      region,
      ...(zone !== undefined ? { availabilityZone: zone } : {}),
      healthSignals,
      fields: { [GENERIC_FIELDS.providerType]: providerType, [GENERIC_FIELDS.tags]: tags },
    }),
  );

/** Listings with repeated identifiers, the same identifier at times under different types. */
export const arbListings: fc.Arbitrary<RawFallbackResource[]> = fc.array(arbListing, {
  maxLength: 24,
});

/**
 * A list of types to leave out: some of the listed types exactly as listed, some types of the pool
 * in any letter case, which the exact comparison may not match, and types that nothing lists.
 */
export function arbLeftOutList(listings: readonly RawFallbackResource[]): fc.Arbitrary<string[]> {
  const listedTypes = [...new Set(listings.map(({ providerType }) => providerType))];
  return fc
    .record({
      listed: fc.subarray(listedTypes),
      pool: fc.array(arbPoolType, { maxLength: 3 }),
      unlisted: fc.subarray(["type-nothing-lists", "Disk ", "S3:Bucket:extra"]),
    })
    .map(({ listed, pool, unlisted }) => [...listed, ...pool, ...unlisted]);
}

/** One case of the storage partition (Property 9). */
export interface StoragePartitionCase {
  readonly listings: readonly RawFallbackResource[];
  readonly storageTypes: readonly string[];
  readonly leftOut: readonly string[];
  /**
   * Identifiers reported as something else: never the identifier of a listing of a Storage_Type
   * of `storageTypes`.
   */
  readonly reportedIds: readonly ProviderId[];
}

/** The listings, the lists, and the identifiers reported as something else. */
export const arbStoragePartitionCase: fc.Arbitrary<StoragePartitionCase> = fc
  .record({ listings: arbListings, storageTypes: arbStorageTypeList })
  .chain(({ listings, storageTypes }) => {
    const storageIds = new Set(
      listings
        .filter(({ providerType }) => isStorageType(providerType, storageTypes))
        .map(({ providerId }) => providerId),
    );
    const otherIds = [
      ...new Set(
        listings
          .map(({ providerId }) => providerId)
          .filter((providerId) => !storageIds.has(providerId)),
      ),
    ];
    return fc
      .record({
        leftOut: arbLeftOutList(listings),
        reported: fc.subarray(otherIds),
        unlisted: fc.subarray(["reported-0", "reported-1"].map((id) => id as ProviderId)),
      })
      .map(
        ({ leftOut, reported, unlisted }): StoragePartitionCase => ({
          listings,
          storageTypes,
          leftOut,
          reportedIds: [...reported, ...unlisted],
        }),
      );
  });

// ---------------------------------------------------------------------------------------------
// Previous_Layouts that hold former Generic_Equipment
// ---------------------------------------------------------------------------------------------

/** The Inventory with the given Storage_Resources standing as Generic_Resources. */
export function asGenericResources(
  inventory: Inventory,
  formerGeneric: ReadonlySet<EntityKey>,
): Inventory {
  return {
    ...inventory,
    entities: inventory.entities.map((entity) =>
      formerGeneric.has(entity.key) ? { ...entity, kind: GENERIC_KINDS.resource } : entity,
    ),
  };
}

/** A mapping input whose Previous_Layout holds former Generic_Equipment. */
export interface FormerGenericLayoutCase {
  /** The underlying case; its `input.previousLayout` is the Layout before the former mapping. */
  readonly layoutCase: LayoutInputCase;
  /** The current input, with `previousLayout` from mapping `formerInventory`. */
  readonly input: LayoutMapperInput;
  /** The current Inventory with the `formerGeneric` entities as Generic_Resources. */
  readonly formerInventory: Inventory;
  /** The Storage_Resources of the current Inventory that the Previous_Layout holds as Generic. */
  readonly formerGeneric: ReadonlySet<EntityKey>;
}

export interface FormerGenericOptions {
  readonly size?: Partial<LayoutArbSize>;
  /** Whether the current input may carry a Layout_Definition; true by default. */
  readonly layoutDefinition?: boolean;
}

/**
 * The input of one mapping under `STORAGE_REGISTRY` whose Previous_Layout is the Layout of the same
 * Inventory with a generated subset of its Storage_Resources as Generic_Resources, mapped by
 * `mapLayout` over the case's own Previous_Layout without a Layout_Definition. The current input
 * carries no `previousMiddleOut`, as every Data_Hall that `mapLayout` gives carries the marker.
 */
export function arbFormerGenericLayoutInput(
  options: FormerGenericOptions = {},
): fc.Arbitrary<FormerGenericLayoutCase> {
  return arbLayoutInput({
    registry: STORAGE_REGISTRY,
    mapper: mapLayout,
    layoutDefinition: options.layoutDefinition ?? true,
    ...(options.size !== undefined ? { size: options.size } : {}),
  }).chain((layoutCase) => {
    const storageKeys = layoutCase.input.inventory.entities
      .filter(({ kind }) => kind === GENERIC_KINDS.storageResource)
      .map(({ key }) => key);
    return fc.subarray(storageKeys).map((chosen): FormerGenericLayoutCase => {
      const formerGeneric = new Set(chosen);
      const { previousMiddleOut: marker, ...current } = layoutCase.input;
      const formerInventory = asGenericResources(current.inventory, formerGeneric);
      const { layout: previousLayout } = mapLayout({
        ...current,
        inventory: formerInventory,
        layoutDefinitions: [],
        ...(marker !== undefined ? { previousMiddleOut: marker } : {}),
      });
      return {
        layoutCase,
        input: { ...current, previousLayout },
        formerInventory,
        formerGeneric,
      };
    });
  });
}
