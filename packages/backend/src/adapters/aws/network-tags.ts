// The Rackwalk tags on AWS network interfaces and security groups (network-topology design.md,
// design choice 10; Requirement 8, the second table, and criteria 13, 14, 16, and 17).
//
// One place for the tag keys and the record encoding, so that the read client (`client.ts`, which
// reports the Connection_State and the detached interfaces from them) and the interface-operation
// steps (`interface-operations.ts`, which write and remove them) agree.
//
// - The isolation group of a VPC carries the tag `rackwalk:isolation-group` with the value `true`.
//   The read client finds the isolation groups of a Region by the tag key alone.
// - The record of a Disconnect_Interface is one text, written as the tag `rackwalk:interface-record`
//   where it fits in one tag value, and otherwise split over the numbered tags
//   `rackwalk:interface-record:1`, `rackwalk:interface-record:2`, and so on, in order. The text
//   is `block` followed by the recorded security group ids, or `detach` followed by the instance
//   id and the device index, separated by single spaces: characters that every AWS service allows
//   in tag values.
//
// No I/O.
import type { AwsInterfaceRecord } from "@rackwalk/contract";

/** The tag key that marks a security group as the isolation group of Rackwalk in its VPC. */
export const AWS_ISOLATION_GROUP_TAG_KEY = "rackwalk:isolation-group";

/** The value of the isolation-group tag. */
export const AWS_ISOLATION_GROUP_TAG_VALUE = "true";

/** The tag key of a record that fits in one tag value. */
export const AWS_INTERFACE_RECORD_TAG_KEY = "rackwalk:interface-record";

/** The most characters of one EC2 tag value. */
export const AWS_TAG_VALUE_LIMIT = 256;

/** The tag key of part `index` (from 1) of a record split over numbered tags. */
export function awsInterfaceRecordPartKey(index: number): string {
  return `${AWS_INTERFACE_RECORD_TAG_KEY}:${index}`;
}

/** One tag as EC2 takes and gives it. */
export interface AwsTag {
  readonly Key: string;
  readonly Value: string;
}

/** The record as one text: `block sg-1 sg-2` or `detach i-0123 1`. */
function recordText(record: AwsInterfaceRecord): string {
  return record.method === "block"
    ? ["block", ...record.securityGroupIds].join(" ")
    : `detach ${record.instanceId} ${record.deviceIndex}`;
}

/**
 * The tags that hold the record: one `rackwalk:interface-record` tag where the text fits in one
 * tag value, the numbered tags otherwise.
 */
export function awsInterfaceRecordTags(record: AwsInterfaceRecord): AwsTag[] {
  const text = recordText(record);
  if (text.length <= AWS_TAG_VALUE_LIMIT) {
    return [{ Key: AWS_INTERFACE_RECORD_TAG_KEY, Value: text }];
  }
  const tags: AwsTag[] = [];
  for (let start = 0; start < text.length; start += AWS_TAG_VALUE_LIMIT) {
    tags.push({
      Key: awsInterfaceRecordPartKey(tags.length + 1),
      Value: text.slice(start, start + AWS_TAG_VALUE_LIMIT),
    });
  }
  return tags;
}

/** Whether the tag key is the record tag or one of its numbered parts. */
export function isAwsInterfaceRecordTagKey(key: string): boolean {
  return (
    key === AWS_INTERFACE_RECORD_TAG_KEY || /^rackwalk:interface-record:[1-9][0-9]*$/.test(key)
  );
}

const SECURITY_GROUP_ID = /^sg-[0-9a-zA-Z]+$/;
const INSTANCE_ID = /^i-[0-9a-zA-Z]+$/;
const DEVICE_INDEX = /^(0|[1-9][0-9]{0,3})$/;

/** The record of a text, or undefined where the text is no record. */
function parseRecordText(text: string): AwsInterfaceRecord | undefined {
  const [method, ...rest] = text.split(" ");
  if (method === "block") {
    return rest.every((id) => SECURITY_GROUP_ID.test(id))
      ? { method: "block", securityGroupIds: rest }
      : undefined;
  }
  if (method === "detach" && rest.length === 2) {
    const [instanceId = "", deviceIndex = ""] = rest;
    return INSTANCE_ID.test(instanceId) && DEVICE_INDEX.test(deviceIndex)
      ? { method: "detach", instanceId, deviceIndex: Number(deviceIndex) }
      : undefined;
  }
  return undefined;
}

/**
 * The record that the tags hold, or undefined where they hold none or none that reads as a
 * record. The single record tag is read where present; otherwise the numbered parts from 1 up to
 * the first missing number are joined.
 */
export function awsInterfaceRecordOf(
  tags: readonly { readonly Key?: string | undefined; readonly Value?: string | undefined }[],
): AwsInterfaceRecord | undefined {
  const values = new Map<string, string>();
  for (const tag of tags) {
    if (tag.Key !== undefined && isAwsInterfaceRecordTagKey(tag.Key)) {
      values.set(tag.Key, tag.Value ?? "");
    }
  }
  const single = values.get(AWS_INTERFACE_RECORD_TAG_KEY);
  if (single !== undefined) {
    return parseRecordText(single);
  }
  let text = "";
  for (let index = 1; ; index += 1) {
    const part = values.get(awsInterfaceRecordPartKey(index));
    if (part === undefined) {
      break;
    }
    text += part;
  }
  return text === "" ? undefined : parseRecordText(text);
}
