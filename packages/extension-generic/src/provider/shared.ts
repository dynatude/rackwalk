// Mapping rules that the AWS and the Azure Provider_Supports share (design.md, "The
// Provider_Supports").

/** The Region of a resource that the provider gives without one (Requirement 4, criterion 4). */
export const GLOBAL_REGION = "global";

/** The record's Region, or `global` where it is absent or empty; `global` stays `global`. */
export function regionOrGlobal(region: string | undefined): string {
  return region === undefined || region === "" ? GLOBAL_REGION : region;
}

/** The tags as `name=value` entries in name order, by UTF-16 code units (design choice 5). */
export function tagEntries(tags: Record<string, string>): string[] {
  return Object.keys(tags)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => `${name}=${tags[name] ?? ""}`);
}
