// The AWS Provider_Support of the Generic_Extension (design.md, "The Provider_Supports").
//
// One reader reports Generic_Resource and Storage_Resource, the kinds of the `generic-resources`
// feature. It lists the resources of the account through the backend's AWS client once, maps each
// record by the Requirement 4 table, and splits the records of a Storage_Type into
// Storage_Resources (`splitStorage`, design choice 18). The fallback-kind classifier of the
// backend later drops the fallback resources that another kind reports and those of excluded
// types. No credential reaches this module.
import {
  type AwsResourceReadClient,
  type IncompleteRead,
  type ProviderResource,
  type ProviderSupport,
  type RawFallbackResource,
  tagEntries,
} from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS } from "../declaration.js";
import { splitStorage } from "../storage.js";
import { regionOrGlobal } from "./shared.js";

/** The tag whose non-empty value names an AWS resource. */
const NAME_TAG = "Name";

/** The value of the `Name` tag where non-empty, else the ARN's part after its final `/` or `:`. */
function awsName(record: ProviderResource): string {
  const tagged = record.tags[NAME_TAG];
  if (tagged !== undefined && tagged !== "") {
    return tagged;
  }
  const arn = record.id;
  const cut = Math.max(arn.lastIndexOf("/"), arn.lastIndexOf(":"));
  const last = arn.slice(cut + 1);
  return last === "" ? arn : last;
}

/** Maps one listed record to a fallback resource by the Requirement 4 table. */
function toFallbackResource(record: ProviderResource): RawFallbackResource {
  return {
    providerId: record.id,
    providerType: record.providerType,
    name: awsName(record),
    region: regionOrGlobal(record.region),
    availabilityZone: "none",
    healthSignals: [],
    fields: {
      [GENERIC_FIELDS.providerType]: record.providerType,
      [GENERIC_FIELDS.tags]: tagEntries(record.tags),
    },
  };
}

/**
 * The AWS Provider_Support: it covers `generic-resources` through its reader's kind. It builds no
 * Console_Link, because no documented AWS console address form covers every resource type
 * (hall-polish decisions item 32), so it has no `consoleLink`.
 */
export const AWS_GENERIC_SUPPORT: ProviderSupport<AwsResourceReadClient> = {
  readers: [
    {
      kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      async read({ client, isLeftOut }) {
        const { resources, incompleteRegions } = await client.listResources();
        const { entities, fallbackResources } = splitStorage(resources.map(toFallbackResource), {
          ...(isLeftOut !== undefined ? { isLeftOut } : {}),
        });
        // One record per Region keeps the kind Generic_Resource and names both kinds in its text
        // (design choice 23).
        const incompleteReads: IncompleteRead[] = incompleteRegions.map(({ region, problem }) => ({
          kind: GENERIC_KINDS.resource,
          region,
          problem: `${problem}; the Generic_Resources and the Storage_Resources of ${region} may be incomplete`,
        }));
        return {
          entities,
          fallbackResources,
          ...(incompleteReads.length > 0 ? { incompleteReads } : {}),
        };
      },
    },
  ],
  operations: [],
};
