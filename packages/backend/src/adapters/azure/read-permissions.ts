// Whether an Azure permission list grants every read at a subscription (keyless-connections
// design.md, design choice 6; criterion 2.10).
//
// `permitsAllReads` holds where one entry's `actions` contain `*` or `*/read` and that entry's
// `notActions` contain no `*`, `*/read`, or pattern ending in `/read` or `/*`, all compared
// without regard to letter case. It is conservative: a role that excludes any read does not count,
// because a Cloud_Connection must not show less while one User reads it than while another does.
import type { AzurePermission } from "./compute-provider.js";

const GRANTS_ALL_READS: ReadonlySet<string> = new Set(["*", "*/read"]);

function excludesARead(pattern: string): boolean {
  const lower = pattern.trim().toLowerCase();
  return GRANTS_ALL_READS.has(lower) || lower.endsWith("/read") || lower.endsWith("/*");
}

/** Whether one entry of `permissions` grants every read action (design choice 6). */
export function permitsAllReads(permissions: readonly AzurePermission[]): boolean {
  return permissions.some(
    (entry) =>
      (entry.actions ?? []).some((action) => GRANTS_ALL_READS.has(action.trim().toLowerCase())) &&
      !(entry.notActions ?? []).some(excludesARead),
  );
}
