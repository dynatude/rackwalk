// Mapping rules that the AWS and the Azure Provider_Supports share (design.md, "The
// Provider_Supports").

/** The Region of a resource that the provider gives without one (Requirement 4, criterion 4). */
export const GLOBAL_REGION = "global";

/** The record's Region, or `global` where it is absent or empty; `global` stays `global`. */
export function regionOrGlobal(region: string | undefined): string {
  return region === undefined || region === "" ? GLOBAL_REGION : region;
}
