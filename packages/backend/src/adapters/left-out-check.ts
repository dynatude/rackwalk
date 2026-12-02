// The Left_Out_Check (generic-resources design choice 19; Req 10.11, 10.12). A pure function, no I/O.
//
// Builds, from a Cloud_Connection's `excludedResourceTypes`, the `LeftOutCheck` that the
// fallback-kind classifier, the readers of the Production_Adapter, and the simulation generators
// share, so that every place that leaves a type out decides it the same way. A provider type is left
// out exactly when the list holds the same string: case-sensitive, with no trimming and no patterns.
import type { LeftOutCheck } from "@rackwalk/contract";

/** The Left_Out_Check over a Cloud_Connection's list of the types of resources to leave out. */
export function buildLeftOutCheck(excludedResourceTypes: readonly string[]): LeftOutCheck {
  const excluded = new Set(excludedResourceTypes);
  return (providerType) => excluded.has(providerType);
}
