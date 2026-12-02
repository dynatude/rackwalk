// fast-check arbitraries of the `ProviderResource` records that the AWS and the Azure resource
// read clients list (generic-resources design.md, Property 3). Each generated record comes with
// the values that the Requirement 4 table derives from it, built from the generated parts and not
// by the readers' own string rules, so that a test can compare a reader's output with them.
import {
  type IncompleteResourceRegion,
  type ProviderResource,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import fc from "fast-check";

/** A generated record and what the Requirement 4 table derives from it. */
export interface GeneratedResource {
  record: ProviderResource;
  /** The expected name: the non-empty `Name` tag or the ARN's last part (AWS), or the resource name or the id's last segment (Azure). */
  expectedName: string;
  /** The expected Region: the record's Region, or `global` where absent or empty. */
  expectedRegion: string;
  /** The expected `tags` field: `name=value` entries in name order by UTF-16 code units. */
  expectedTags: string[];
}

const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const DIGITS = "0123456789".split("");

/** A string of the given characters, of the given length range. */
function chars(alphabet: string[], minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc.string({ unit: fc.constantFrom(...alphabet), minLength, maxLength });
}

/** A segment of an ARN or a resource id, with no `/` and no `:`. */
const arbSegment = chars([...LOWER, ...UPPER, ...DIGITS, "-", "_", "."], 1, 12);

/** A Region name as both providers give them. */
const arbRegionName = fc.constantFrom(
  "us-east-1",
  "eu-west-2",
  "ap-southeast-1",
  "eastus",
  "westeurope",
  "northeurope",
);

/** The Region of a record: absent, empty, `global`, or named. */
const arbRegion: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant(""),
  fc.constant("global"),
  arbRegionName,
);

/** A tag value, empty included. */
const arbTagValue = chars([...LOWER, ...UPPER, ...DIGITS, " ", "=", "-", "/"], 0, 10);

/**
 * Tags as distinct name/value pairs. The names mix cases and digits so that the name order by
 * code units differs from a case-insensitive order, and never equal `Name`.
 */
const arbOtherTags: fc.Arbitrary<[string, string][]> = fc.uniqueArray(
  fc.tuple(
    chars([...LOWER, ...UPPER, ...DIGITS, "-", ":", "_"], 1, 8).filter((name) => name !== "Name"),
    arbTagValue,
  ),
  { maxLength: 5, selector: ([name]) => name },
);

/** The expected `tags` field of the pairs. */
function expectedTagEntries(pairs: [string, string][]): string[] {
  return [...pairs]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`);
}

/** The Region the table gives for a record's Region. */
function expectedRegionOf(region: string | undefined): string {
  return region === undefined || region === "" ? "global" : region;
}

/** A record with the optional Region set only where it is defined. */
function withRegion(record: ProviderResource, region: string | undefined): ProviderResource {
  return region === undefined ? record : { ...record, region };
}

/** A Storage_Type (Requirement 10, criterion 1) in any letter case. */
export const arbStorageType: fc.Arbitrary<string> = fc
  .constantFrom(...STORAGE_TYPES)
  .chain((type) =>
    fc
      .array(fc.boolean(), { minLength: type.length, maxLength: type.length })
      .map((upper) =>
        [...type]
          .map((char, index) => (upper[index] === true ? char.toUpperCase() : char.toLowerCase()))
          .join(""),
      ),
  );

/** An AWS resource type, Storage_Types in any letter case included. */
const arbAwsType = fc.oneof(
  fc.constantFrom("ec2:volume", "s3:bucket", "rds:db", "elasticloadbalancing:loadbalancer"),
  arbStorageType,
  chars([...LOWER, ":", "-"], 1, 16),
);

/** An Azure resource type, Storage_Types in any letter case included. */
const arbAzureType = fc.oneof(
  fc.constantFrom(
    "Microsoft.Compute/disks",
    "Microsoft.Sql/servers/databases",
    "Microsoft.Network/loadBalancers",
    "Microsoft.Storage/storageAccounts",
  ),
  arbStorageType,
  chars([...LOWER, ...UPPER, ".", "/"], 1, 24),
);

/**
 * AWS-shaped records: ARNs whose last part follows a `/` or a `:` and may be empty, no zones, no
 * resource name, a `Name` tag present, empty, or absent, and a Region absent, empty, `global`, or
 * named.
 */
export const arbAwsResource: fc.Arbitrary<GeneratedResource> = fc
  .record({
    service: chars(LOWER, 2, 8),
    arnRegion: fc.oneof(fc.constant(""), arbRegionName),
    account: chars(DIGITS, 0, 12),
    middle: fc.array(fc.tuple(fc.constantFrom("/", ":"), arbSegment), { maxLength: 3 }),
    lastSeparator: fc.constantFrom("/", ":"),
    last: fc.oneof(fc.constant(""), arbSegment),
    nameTag: fc.oneof(fc.constant(undefined), fc.constant(""), arbSegment),
    otherTags: arbOtherTags,
    providerType: arbAwsType,
    region: arbRegion,
  })
  .map((parts) => {
    const middle = parts.middle.map(([separator, segment]) => `${separator}${segment}`).join("");
    const arn = `arn:aws:${parts.service}:${parts.arnRegion}:${parts.account}${middle}${parts.lastSeparator}${parts.last}`;
    const pairs: [string, string][] =
      parts.nameTag === undefined ? parts.otherTags : [...parts.otherTags, ["Name", parts.nameTag]];
    const record = withRegion(
      { id: arn, providerType: parts.providerType, tags: Object.fromEntries(pairs) },
      parts.region,
    );
    const fromArn = parts.last === "" ? arn : parts.last;
    return {
      record,
      expectedName: parts.nameTag !== undefined && parts.nameTag !== "" ? parts.nameTag : fromArn,
      expectedRegion: expectedRegionOf(parts.region),
      expectedTags: expectedTagEntries(pairs),
    };
  });

/** A generated Azure record with its zones. */
export interface GeneratedAzureResource extends GeneratedResource {
  /** The zones of the record; absent where the record has no `zones`. */
  zones: string[] | undefined;
}

/**
 * Azure-shaped records: resource ids, zero, one, or several zones (or no `zones`), a resource
 * name present or absent, and a Region absent, empty, `global`, or named.
 */
export const arbAzureResource: fc.Arbitrary<GeneratedAzureResource> = fc
  .record({
    subscription: chars([...LOWER, ...DIGITS, "-"], 1, 12),
    group: arbSegment,
    namespace: fc.constantFrom("Microsoft.Compute", "Microsoft.Sql", "Microsoft.Network"),
    typeSegments: fc.array(arbSegment, { minLength: 1, maxLength: 3 }),
    last: arbSegment,
    name: fc.oneof(fc.constant(undefined), arbSegment),
    zones: fc.oneof(
      fc.constant(undefined),
      fc.uniqueArray(fc.constantFrom("1", "2", "3"), { maxLength: 3 }),
    ),
    tags: arbOtherTags,
    providerType: arbAzureType,
    region: arbRegion,
  })
  .map((parts) => {
    const id = `/subscriptions/${parts.subscription}/resourceGroups/${parts.group}/providers/${parts.namespace}/${parts.typeSegments.join("/")}/${parts.last}`;
    let record = withRegion(
      { id, providerType: parts.providerType, tags: Object.fromEntries(parts.tags) },
      parts.region,
    );
    if (parts.name !== undefined) {
      record = { ...record, name: parts.name };
    }
    if (parts.zones !== undefined) {
      record = { ...record, zones: parts.zones };
    }
    return {
      record,
      zones: parts.zones,
      expectedName: parts.name ?? parts.last,
      expectedRegion: expectedRegionOf(parts.region),
      expectedTags: expectedTagEntries(parts.tags),
    };
  });

/** The `incompleteRegions` of an AWS list: distinct Regions, each with a problem text. */
export const arbIncompleteRegions: fc.Arbitrary<IncompleteResourceRegion[]> = fc.uniqueArray(
  fc.record({
    region: fc.oneof(arbRegionName, chars([...LOWER, ...DIGITS, "-"], 1, 12)),
    problem: fc.constantFrom(
      "The Region has no AWS Resource Explorer index of its own",
      "AWS Resource Explorer refused the Region",
    ),
  }),
  { maxLength: 4, selector: ({ region }) => region },
);
