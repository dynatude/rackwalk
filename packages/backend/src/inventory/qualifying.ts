// The qualifying check of a Quick_Connect Cloud_Connection (keyless-connections design.md, design
// choice 6; criterion 2.10). A pure predicate over what the vault already holds, no I/O.
//
// A Cloud_Identity is a Qualifying_Cloud_Identity of a Quick_Connect Cloud_Connection where it can
// read everything that the Cloud_Connection shows:
// - AWS: the Cloud_Identity's account and role equal the saved `accountId` and `roleName`.
// - Azure: the Cloud_Identity's tenant equals the saved `tenantId` without regard to letter case,
//   and the `Microsoft.Authorization/permissions` answer kept for the saved subscription passes
//   `permitsAllReads`. The readers shell reads that answer with the Cloud_Identity's own token on
//   connect and after each renewal and keeps it with the reader entry; no kept answer, or one for
//   another subscription, does not qualify.
// Every other Cloud_Connection, and a Cloud_Identity of another provider, never qualifies.
import type { CloudConnection } from "@rackwalk/contract";
import type { AzurePermission } from "../adapters/azure/compute-provider.js";
import { permitsAllReads } from "../adapters/azure/read-permissions.js";

/** The kept answer of `Microsoft.Authorization/permissions` at one subscription. */
export interface KeptSubscriptionPermissions {
  readonly subscriptionId: string;
  readonly permissions: readonly AzurePermission[];
}

/** What the qualifying check reads of one connected Cloud_Identity. */
export type QualifyingCandidate =
  | { readonly provider: "aws"; readonly accountId: string; readonly roleName: string }
  | {
      readonly provider: "azure";
      readonly tenantId: string;
      /** Absent until the readers shell has read the permissions with the Cloud_Identity's token. */
      readonly permissions?: KeptSubscriptionPermissions | undefined;
    };

/** What the qualifying check reads of the saved Cloud_Connection. */
export type QualifyingConnection = Pick<
  CloudConnection,
  "adapterType" | "connectionKind" | "cloudSignIn"
>;

function savedOption(connection: QualifyingConnection, name: string): string | undefined {
  const value = connection.cloudSignIn?.options[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function sameIgnoringCase(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Whether the Cloud_Identity is a Qualifying_Cloud_Identity of the Cloud_Connection (Req 2.10). */
export function isQualifyingCloudIdentity(
  connection: QualifyingConnection,
  candidate: QualifyingCandidate,
): boolean {
  if (connection.connectionKind !== "quick-connect") return false;
  if (connection.adapterType === "aws" && candidate.provider === "aws") {
    const accountId = savedOption(connection, "accountId");
    const roleName = savedOption(connection, "roleName");
    return candidate.accountId === accountId && candidate.roleName === roleName;
  }
  if (connection.adapterType === "azure" && candidate.provider === "azure") {
    const tenantId = savedOption(connection, "tenantId");
    const subscriptionId = savedOption(connection, "subscriptionId");
    const kept = candidate.permissions;
    return (
      tenantId !== undefined &&
      subscriptionId !== undefined &&
      kept !== undefined &&
      sameIgnoringCase(candidate.tenantId, tenantId) &&
      sameIgnoringCase(kept.subscriptionId, subscriptionId) &&
      permitsAllReads(kept.permissions)
    );
  }
  return false;
}
