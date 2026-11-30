// The Rackwalk tags of the Azure network resources (network-topology design.md, design choice 11;
// the second table of network-topology Requirement 8). The network reads of `AzureClient` and the
// interface-operation steps of `interface-operations.ts` share these keys, so that both find the
// same isolation group and the same record.
//
// - The isolation group is the network security group that carries `AZURE_ISOLATION_GROUP_TAG`
//   with the value `AZURE_ISOLATION_GROUP_TAG_VALUE`; there is one per subscription and region.
// - The record of a Disconnect_Interface is a set of tags on the network interface:
//   `AZURE_RECORD_TAG` holds the method (`block`), `AZURE_RECORD_NSG_PARTS_TAG` the number of parts
//   of the earlier network security group's id (`0` where it had none), and
//   `AZURE_RECORD_NSG_PART_TAG_PREFIX` followed by 1, 2, ... each part, because an ARM id can be
//   longer than the 256 characters of a tag value.
//
// Azure compares tag names without case and tag values with case, so the helpers do the same.
// Pure: no I/O.
import type { AzureInterfaceRecord, ProviderId } from "@rackwalk/contract";

/** The tag that marks a network security group as Rackwalk's isolation group. */
export const AZURE_ISOLATION_GROUP_TAG = "rackwalk-isolation-group";
/** The value of `AZURE_ISOLATION_GROUP_TAG` on the isolation group. */
export const AZURE_ISOLATION_GROUP_TAG_VALUE = "true";

/** The record tag that holds the record's method. */
export const AZURE_RECORD_TAG = "rackwalk-record";
/** The record tag that holds the number of parts of the earlier network security group's id. */
export const AZURE_RECORD_NSG_PARTS_TAG = "rackwalk-record-nsg-parts";
/** The prefix of the record tags that hold the parts, numbered from 1. */
export const AZURE_RECORD_NSG_PART_TAG_PREFIX = "rackwalk-record-nsg-";

/** The longest tag value that Azure accepts, in characters. */
export const AZURE_TAG_VALUE_LIMIT = 256;

type Tags = Readonly<Record<string, string>>;

/** The value of the tag, its name compared without case; `undefined` where it is absent. */
function tagValue(tags: Tags | undefined, name: string): string | undefined {
  if (tags === undefined) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(tags)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** Whether the tags mark a network security group as the isolation group. */
export function isAzureIsolationGroup(tags: Tags | undefined): boolean {
  return tagValue(tags, AZURE_ISOLATION_GROUP_TAG) === AZURE_ISOLATION_GROUP_TAG_VALUE;
}

/** The tags of the isolation group. */
export function azureIsolationGroupTags(): Record<string, string> {
  return { [AZURE_ISOLATION_GROUP_TAG]: AZURE_ISOLATION_GROUP_TAG_VALUE };
}

/** Whether the tag name is one of the record tags. */
export function isAzureRecordTag(name: string): boolean {
  const key = name.toLowerCase();
  if (key === AZURE_RECORD_TAG || key === AZURE_RECORD_NSG_PARTS_TAG) return true;
  return (
    key.startsWith(AZURE_RECORD_NSG_PART_TAG_PREFIX) &&
    /^[1-9]\d*$/.test(key.slice(AZURE_RECORD_NSG_PART_TAG_PREFIX.length))
  );
}

/** The record tags of the record, the id split into parts within the tag-value limit. */
export function azureRecordTags(record: AzureInterfaceRecord): Record<string, string> {
  const id = record.networkSecurityGroupId;
  const parts: string[] = [];
  if (id !== null) {
    for (let start = 0; start < id.length; start += AZURE_TAG_VALUE_LIMIT) {
      parts.push(id.slice(start, start + AZURE_TAG_VALUE_LIMIT));
    }
  }
  const tags: Record<string, string> = {
    [AZURE_RECORD_TAG]: record.method,
    [AZURE_RECORD_NSG_PARTS_TAG]: String(parts.length),
  };
  parts.forEach((part, index) => {
    tags[`${AZURE_RECORD_NSG_PART_TAG_PREFIX}${index + 1}`] = part;
  });
  return tags;
}

/** The tags without the record tags. */
export function withoutAzureRecordTags(tags: Tags | undefined): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags ?? {})) {
    if (!isAzureRecordTag(key)) kept[key] = value;
  }
  return kept;
}

/**
 * The record that the tags hold; `undefined` where they hold none, or one that is incomplete, so
 * that the earlier network security group is not known.
 */
export function readAzureRecord(tags: Tags | undefined): AzureInterfaceRecord | undefined {
  if (tagValue(tags, AZURE_RECORD_TAG) !== "block") return undefined;
  const count = tagValue(tags, AZURE_RECORD_NSG_PARTS_TAG);
  if (count === undefined || !/^(0|[1-9]\d*)$/.test(count)) return undefined;
  const parts: string[] = [];
  for (let index = 1; index <= Number(count); index += 1) {
    const part = tagValue(tags, `${AZURE_RECORD_NSG_PART_TAG_PREFIX}${index}`);
    if (part === undefined || part === "") return undefined;
    parts.push(part);
  }
  return {
    method: "block",
    networkSecurityGroupId: parts.length === 0 ? null : (parts.join("") as ProviderId),
  };
}
