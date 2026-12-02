// The fallback-kind classifier (design.md, "Inventory_Service", the paragraph on the fallback-kind
// classifier, and design choice 16; Req 9.29, 9.31). A pure function, no I/O.
//
// A Cloud_Adapter reads, for the fallback kind, the provider's list of resources, which also holds
// the resources that the Cloud_Adapter reports as Hosts, VMs, or items of other kinds, as the
// fixture Extension's generator lists every Fixture_Appliance under `fixture::appliance`. The
// classifier keeps exactly the resources that are neither reported as anything else nor of a type
// that the Cloud_Connection lists to be left out, so that no resource appears twice and none is
// missing by accident. The Cloud_Adapter puts what it keeps into `RawInventory.fallbackResources`,
// whose entries are the entities of the fallback kind at the raw boundary. The Simulated_Adapter
// calls it (task 10.1), and administration's Production_Adapters reuse it. The caller passes
// resources only where the WHERE clause of Req 9.29 holds: an enabled declaration declares a
// fallback kind and the Capability_Set includes a feature that holds that kind.
//
// Rules:
// - Excluded types match the provider type exactly: the same string, case-sensitive, with no
//   trimming and no patterns. Req 9.31 names the type "as the provider names it", and says nothing
//   about case or patterns, so `AWS::EC2::Volume` excludes `AWS::EC2::Volume` only. The check comes
//   from `buildLeftOutCheck` in `left-out-check.ts`, which the readers and the simulation
//   generators share, so they all leave out the same types (generic-resources Req 10.11, 10.12).
// - A provider identifier that the input lists more than once gives at most one entity. Where any
//   listing of the identifier is reported as something else or has an excluded type, the
//   identifier gives none, so a conflicting second type never shows a resource whose other listing
//   the Cloud_Connection leaves out (Req 9.31). Otherwise the first listing in input order is kept.
// - Provider identifiers compare exactly unless `caseInsensitiveProviderIds` is true (generic-resources
//   design choice 10, for Azure, whose resource ids are case-insensitive and whose APIs can give
//   different casing). Where it is true, reported identifiers and listings match, and listings
//   de-duplicate, by their `toLowerCase()` form, which covers the ASCII characters that ARM ids use.
//   The kept listing keeps its own identifier, unchanged in case.
// - The result is ordered by provider identifier in UTF-16 code unit order, which does not depend
//   on the locale or on the order of the provider's list.
// The inputs are not changed; the result holds the kept input objects.
import type { ProviderId, RawFallbackResource } from "@rackwalk/contract";
import { buildLeftOutCheck } from "./left-out-check.js";

/** What the fallback-kind classifier receives. */
export interface FallbackClassifierInput {
  /** The resources that the Cloud_Adapter read for the fallback kind, each with its provider type. */
  readonly resources: readonly RawFallbackResource[];
  /**
   * The provider identifiers that the Cloud_Adapter reports for the same Cloud_Connection as Hosts,
   * VMs, or Extension entities, Components, or Links of other kinds.
   */
  readonly reportedProviderIds: Iterable<ProviderId>;
  /** The Cloud_Connection's `excludedResourceTypes`: provider types to leave out (Req 9.31). */
  readonly excludedResourceTypes: readonly string[];
  /**
   * Whether provider identifiers compare by their lower-cased form (generic-resources design
   * choice 10). Absent or false compares them exactly.
   */
  readonly caseInsensitiveProviderIds?: boolean;
}

function byProviderId(a: RawFallbackResource, b: RawFallbackResource): number {
  if (a.providerId < b.providerId) {
    return -1;
  }
  return a.providerId > b.providerId ? 1 : 0;
}

/**
 * The entities of the fallback kind: each resource read for the fallback kind that is neither
 * reported as anything else nor of an excluded type, once per provider identifier, ordered by
 * provider identifier (Req 9.29, 9.31).
 */
export function classifyFallbackResources(input: FallbackClassifierInput): RawFallbackResource[] {
  const compareKey: (id: ProviderId) => string =
    input.caseInsensitiveProviderIds === true ? (id) => id.toLowerCase() : (id) => id;
  const reported = new Set<string>();
  for (const id of input.reportedProviderIds) {
    reported.add(compareKey(id));
  }
  const isLeftOut = buildLeftOutCheck(input.excludedResourceTypes);
  const kept = new Map<string, RawFallbackResource>();
  const dropped = new Set<string>();
  for (const resource of input.resources) {
    const id = compareKey(resource.providerId);
    if (dropped.has(id)) {
      continue;
    }
    if (reported.has(id) || isLeftOut(resource.providerType)) {
      dropped.add(id);
      kept.delete(id);
    } else if (!kept.has(id)) {
      kept.set(id, resource);
    }
  }
  return [...kept.values()].sort(byProviderId);
}
