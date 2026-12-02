// Unit tests of the AWS reader of the Generic_Extension (design choices 18, 22, 23;
// Req 4.11, 4.12, 10.2, 10.4).
import type {
  AwsResourceList,
  ComputeItems,
  LeftOutCheck,
  ProviderId,
  ProviderResource,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { GENERIC_KINDS } from "../declaration.js";
import { AWS_GENERIC_SUPPORT } from "./aws.js";

const NO_COMPUTE: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

function record(id: string, providerType: string): ProviderResource {
  return { id: id as ProviderId, providerType, region: "us-east-1", tags: {} };
}

function read(list: AwsResourceList, isLeftOut?: LeftOutCheck) {
  const reader = AWS_GENERIC_SUPPORT.readers[0];
  if (reader === undefined) throw new Error("no reader");
  return reader.read({
    client: { listResources: () => Promise.resolve(list) },
    compute: NO_COMPUTE,
    ...(isLeftOut !== undefined ? { isLeftOut } : {}),
  });
}

const VOLUME = "arn:aws:ec2:us-east-1:111122223333:volume/vol-1";
const DB = "arn:aws:rds:us-east-1:111122223333:db:orders";

describe("AWS_GENERIC_SUPPORT reader", () => {
  it("reports both kinds", () => {
    expect(AWS_GENERIC_SUPPORT.readers.map((r) => r.kinds)).toEqual([
      [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
    ]);
  });

  it("splits a volume into a Storage_Resource and keeps a database as a fallback resource", async () => {
    const items = await read({
      resources: [record(VOLUME, "ec2:volume"), record(DB, "rds:db")],
      incompleteRegions: [],
    });
    expect(items.entities?.map((e) => [e.providerId, e.kind])).toEqual([
      [VOLUME, "Storage_Resource"],
    ]);
    expect(items.fallbackResources?.map((r) => r.providerId)).toEqual([DB]);
    expect(items.incompleteReads).toBeUndefined();
  });

  it("names both kinds in the text of each incomplete Region's record, which keeps the kind Generic_Resource", async () => {
    const items = await read({
      resources: [],
      incompleteRegions: [{ region: "eu-west-2", problem: "No index" }],
    });
    expect(items.incompleteReads).toEqual([
      {
        kind: "Generic_Resource",
        region: "eu-west-2",
        problem:
          "No index; the Generic_Resources and the Storage_Resources of eu-west-2 may be incomplete",
      },
    ]);
  });

  it("reports no Storage_Resource of a left-out type", async () => {
    const items = await read(
      { resources: [record(VOLUME, "ec2:volume"), record(DB, "rds:db")], incompleteRegions: [] },
      (type) => type === "ec2:volume",
    );
    expect(items.entities).toEqual([]);
    expect(items.fallbackResources?.map((r) => r.providerId)).toEqual([DB]);
  });
});
