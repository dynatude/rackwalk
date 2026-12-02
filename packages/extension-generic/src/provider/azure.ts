// The Azure Provider_Support of the Generic_Extension (design.md, "The Provider_Supports").
//
// One reader reports Generic_Resource and Storage_Resource, the kinds of the `generic-resources`
// feature. It lists the resources of the subscription once through the backend's Azure client,
// which reads the list from Resource Manager and the zones from Resource Graph, maps each record by
// the Requirement 4 table, and splits the records of a Storage_Type into Storage_Resources
// (`splitStorage`, design choice 18). The fallback-kind classifier of the backend later drops the
// fallback resources that another kind reports and those of excluded types. No credential reaches
// this module.
//
// `azureGenericConsoleLink` builds the Console_Link of each Generic_Resource (hall-polish
// Req 19.8, design choice 20; decisions item 32) from its resource identifier alone, without a
// provider request: the Azure portal's overview of the resource,
// `https://portal.azure.com/#@/resource<resourceId>/overview`, which the portal opens for any
// resource type. Each segment of the identifier is percent-encoded, so that the identifier cannot
// end the fragment's path early or add a query. A Storage_Resource gets the same Console_Link as
// a Generic_Resource of the same identifier (Requirement 4, criterion 13; design choice 22).
import {
  type AzureResourceReadClient,
  type ConsoleLinkTarget,
  type IncompleteRead,
  type ProviderResource,
  type ProviderSupport,
  type RawFallbackResource,
  tagEntries,
  zoneOrRegion,
} from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS } from "../declaration.js";
import { splitStorage } from "../storage.js";
import { regionOrGlobal } from "./shared.js";

/**
 * The problem text where Resource Graph refused the zone query (Requirement 4, criterion 7). It
 * names the service and the error code and no provider message.
 */
export const AZURE_ZONES_UNAVAILABLE_PROBLEM =
  "Azure Resource Graph refused the query for the zones of the resources (AuthorizationFailed), " +
  "so every Generic_Resource and every Storage_Resource stands in the Availability_Zone named " +
  "after its Region and the Availability_Zones of the Generic_Resources and the Storage_Resources " +
  "may be wrong";

/** The resource name where present, else the id's last segment after its final `/`. */
function azureName(record: ProviderResource): string {
  if (record.name !== undefined && record.name !== "") {
    return record.name;
  }
  const id = record.id;
  const last = id.slice(id.lastIndexOf("/") + 1);
  return last === "" ? id : last;
}

/**
 * The zone where the record has exactly one and the zones could be read, otherwise the
 * Availability_Zone named after the Region (Requirement 4, criteria 3 and 7).
 */
function azureZone(record: ProviderResource, region: string, zonesUnavailable: boolean): string {
  const zones = record.zones;
  const zone =
    !zonesUnavailable && zones !== undefined && zones.length === 1 ? zones[0] : undefined;
  return zoneOrRegion(region, zone);
}

/** Maps one listed record to a fallback resource by the Requirement 4 table. */
function toFallbackResource(
  record: ProviderResource,
  zonesUnavailable: boolean,
): RawFallbackResource {
  const region = regionOrGlobal(record.region);
  return {
    providerId: record.id,
    providerType: record.providerType,
    name: azureName(record),
    region,
    availabilityZone: azureZone(record, region, zonesUnavailable),
    healthSignals: [],
    fields: {
      [GENERIC_FIELDS.providerType]: record.providerType,
      [GENERIC_FIELDS.tags]: tagEntries(record.tags),
    },
  };
}

/**
 * The Console_Link of a Generic_Resource or a Storage_Resource: the Azure portal's overview of the
 * resource, or undefined for any other kind and for an identifier that does not start with `/` or
 * holds an empty, `.`, or `..` segment. Pure.
 */
export function azureGenericConsoleLink(target: ConsoleLinkTarget): string | undefined {
  if (target.kind !== GENERIC_KINDS.resource && target.kind !== GENERIC_KINDS.storageResource) {
    return undefined;
  }
  const id = target.providerId;
  if (!id.startsWith("/")) return undefined;
  const segments = id.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return undefined;
  }
  const path = segments.map((segment) => `/${encodeURIComponent(segment)}`).join("");
  return `https://portal.azure.com/#@/resource${path}/overview`;
}

/**
 * The Azure Provider_Support: it covers `generic-resources` through its reader's kind, and
 * `consoleLink` builds the Console_Link of each Generic_Resource and Storage_Resource.
 */
export const AZURE_GENERIC_SUPPORT: ProviderSupport<AzureResourceReadClient> = {
  readers: [
    {
      kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      async read({ client, isLeftOut }) {
        const { resources, zonesUnavailable } = await client.listResources();
        const { entities, fallbackResources } = splitStorage(
          resources.map((record) => toFallbackResource(record, zonesUnavailable)),
          { ...(isLeftOut !== undefined ? { isLeftOut } : {}) },
        );
        // The Resource Graph query covers the whole subscription, so the record names no Region.
        const incompleteReads: IncompleteRead[] = zonesUnavailable
          ? [{ kind: GENERIC_KINDS.resource, problem: AZURE_ZONES_UNAVAILABLE_PROBLEM }]
          : [];
        return {
          entities,
          fallbackResources,
          ...(incompleteReads.length > 0 ? { incompleteReads } : {}),
        };
      },
    },
  ],
  operations: [],
  consoleLink: azureGenericConsoleLink,
};
