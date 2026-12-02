// Unit tests of `splitStorage` (design choice 18; Req 10.2, 10.3, 10.4).
import type { ProviderId, RawFallbackResource } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { splitStorage } from "./storage.js";

function listing(id: string, providerType: string, name = id): RawFallbackResource {
  return {
    providerId: id as ProviderId,
    providerType,
    name,
    region: "us-east-1",
    availabilityZone: "none",
    healthSignals: [],
    fields: { providerType, tags: [] },
  };
}

describe("splitStorage", () => {
  it("gives one entity for a repeated storage listing, the first", () => {
    const { entities, fallbackResources } = splitStorage([
      listing("vol-1", "ec2:volume", "first"),
      listing("vol-1", "ec2:volume", "second"),
    ]);
    expect(fallbackResources).toEqual([]);
    expect(entities).toEqual([
      {
        providerId: "vol-1",
        kind: "Storage_Resource",
        name: "first",
        region: "us-east-1",
        availabilityZone: "none",
        healthSignals: [],
        fields: { providerType: "ec2:volume", tags: [] },
      },
    ]);
  });

  it("gives nothing for a left-out storage listing, also where its identifier is listed again under a type not left out", () => {
    const isLeftOut = (type: string) => type === "ec2:volume";
    expect(splitStorage([listing("vol-1", "ec2:volume")], { isLeftOut })).toEqual({
      entities: [],
      fallbackResources: [],
    });
    const { entities } = splitStorage(
      [listing("res-1", "s3:bucket"), listing("res-1", "ec2:volume")],
      { isLeftOut },
    );
    expect(entities).toEqual([]);
  });

  it("passes a non-storage listing unchanged", () => {
    const db = listing("db-1", "rds:db");
    const { entities, fallbackResources } = splitStorage([db]);
    expect(entities).toEqual([]);
    expect(fallbackResources).toEqual([db]);
    expect(fallbackResources[0]).toBe(db);
  });

  it("treats EC2:Volume as a Storage_Type, without regard to letter case", () => {
    const { entities, fallbackResources } = splitStorage([listing("vol-2", "EC2:Volume")]);
    expect(fallbackResources).toEqual([]);
    expect(entities.map((e) => e.kind)).toEqual(["Storage_Resource"]);
  });

  it("orders the entities by identifier in UTF-16 code unit order", () => {
    const { entities } = splitStorage([
      listing("vol-b", "ec2:volume"),
      listing("Vol-z", "ec2:volume"),
      listing("vol-a", "s3:bucket"),
    ]);
    expect(entities.map((e) => e.providerId)).toEqual(["Vol-z", "vol-a", "vol-b"]);
  });
});
