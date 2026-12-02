// The split of resource listings into Storage_Resources and fallback resources (design choice 18;
// Req 4.8, 6.8, 10.2, 10.3, 10.4, 10.7). Pure: no I/O.
import {
  isStorageType,
  type LeftOutCheck,
  type ProviderId,
  type RawEntity,
  type RawFallbackResource,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import { GENERIC_KINDS } from "./declaration.js";

/** The options of `splitStorage`. */
export interface StorageSplitOptions {
  /** The Storage_Types; production code always uses the default `STORAGE_TYPES`. */
  readonly storageTypes?: readonly string[];
  /** The Cloud_Connection's Left_Out_Check; absent, nothing is left out. */
  readonly isLeftOut?: LeftOutCheck;
}

/**
 * Splits resource listings by type. A listing of no Storage_Type goes unchanged into
 * `fallbackResources`, in input order. A listing of a Storage_Type that `isLeftOut` marks gives
 * nothing, and its identifier gives no Storage_Resource from any other listing. Any other listing of
 * a Storage_Type gives one Storage_Resource entity with the listing's values; the first listing of
 * an identifier is kept, identifiers compare exactly, and the entities are ordered by provider
 * identifier in UTF-16 code unit order.
 */
export function splitStorage(
  resources: readonly RawFallbackResource[],
  options: StorageSplitOptions = {},
): { entities: RawEntity[]; fallbackResources: RawFallbackResource[] } {
  const storageTypes = options.storageTypes ?? STORAGE_TYPES;
  const isLeftOut = options.isLeftOut;
  const fallbackResources: RawFallbackResource[] = [];
  const storage: RawFallbackResource[] = [];
  const leftOutIds = new Set<ProviderId>();

  for (const resource of resources) {
    if (!isStorageType(resource.providerType, storageTypes)) {
      fallbackResources.push(resource);
    } else if (isLeftOut?.(resource.providerType) === true) {
      leftOutIds.add(resource.providerId);
    } else {
      storage.push(resource);
    }
  }

  const byId = new Map<ProviderId, RawEntity>();
  for (const resource of storage) {
    if (leftOutIds.has(resource.providerId) || byId.has(resource.providerId)) continue;
    byId.set(resource.providerId, toStorageEntity(resource));
  }

  const entities = [...byId.values()].sort((a, b) =>
    a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0,
  );
  return { entities, fallbackResources };
}

function toStorageEntity(resource: RawFallbackResource): RawEntity {
  return {
    providerId: resource.providerId,
    kind: GENERIC_KINDS.storageResource,
    name: resource.name,
    region: resource.region,
    ...(resource.availabilityZone !== undefined
      ? { availabilityZone: resource.availabilityZone }
      : {}),
    healthSignals: resource.healthSignals,
    fields: resource.fields,
  };
}
