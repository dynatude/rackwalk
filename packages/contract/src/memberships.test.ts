import { describe, expect, it } from "vitest";
import type { AssociationKindPublic } from "./extension.js";
import type { Component, Entity, Link } from "./inventory.js";
import type { ComponentKey, EntityKey, ItemKey, KindName, LinkKey } from "./keys.js";
import {
  type GroupEntityRecord,
  isMembershipKind,
  type MemberRecord,
  type MembershipKind,
  membershipPairs,
  membersOfGroupEntity,
} from "./memberships.js";
import type { WireComponent, WireEntity } from "./wire.js";

const kind = (name: string) => name as KindName;
const entityKey = (key: string) => key as EntityKey;
const itemKey = (key: string) => key as ItemKey;

const SEGMENT = kind("Segment");
const ZONE_GROUP = kind("Zone_Group");
const segmentMembership: MembershipKind = {
  name: kind("Segment_Membership"),
  membershipGroupEntityKind: SEGMENT,
};

const s1 = entityKey("c:s1");
const s2 = entityKey("c:s2");
const s3 = entityKey("c:s3");
const z1 = entityKey("c:z1");
const segments: GroupEntityRecord[] = [s1, s2, s3].map((key) => ({ key, kind: SEGMENT }));
const zones: GroupEntityRecord[] = [{ key: z1, kind: ZONE_GROUP }];

const member = (key: string, ...groups: EntityKey[]): MemberRecord => ({
  key: itemKey(key),
  groupEntities: groups,
});

/** The pairs as `[first, second]` key tuples. */
const keysOf = (pairs: ReturnType<typeof membershipPairs>) => pairs.map((pair) => pair.keys);

describe("membershipPairs", () => {
  it("relates every two members of one group entity, each unordered pair once", () => {
    const pairs = membershipPairs(
      [member("c:a", s1), member("c:b", s1), member("c:c", s1)],
      segments,
      segmentMembership,
    );
    expect(keysOf(pairs)).toEqual([
      ["c:a", "c:b"],
      ["c:a", "c:c"],
      ["c:b", "c:c"],
    ]);
    expect(pairs.every((pair) => pair.associationKind === segmentMembership.name)).toBe(true);
  });

  it("relates two members that share several group entities once", () => {
    const pairs = membershipPairs(
      [member("c:a", s1, s2), member("c:b", s2, s1)],
      segments,
      segmentMembership,
    );
    expect(keysOf(pairs)).toEqual([["c:a", "c:b"]]);
  });

  it("never relates a member to itself", () => {
    // A group entity listed twice, a key in two records, and a group entity with one member.
    const pairs = membershipPairs(
      [member("c:a", s1, s1), member("c:b", s2), member("c:a", s2), member("c:d", s3)],
      segments,
      segmentMembership,
    );
    expect(keysOf(pairs)).toEqual([["c:a", "c:b"]]);
  });

  it("reads only the group entities of the Association_Kind's group entity kind", () => {
    const records = [member("c:a", z1, s1), member("c:b", z1), member("c:c", s1)];
    const groups = [...segments, ...zones];
    expect(keysOf(membershipPairs(records, groups, segmentMembership))).toEqual([["c:a", "c:c"]]);
    const zoneMembership: MembershipKind = {
      name: kind("Zone_Membership"),
      membershipGroupEntityKind: ZONE_GROUP,
    };
    expect(membershipPairs(records, groups, zoneMembership)).toEqual([
      { associationKind: zoneMembership.name, keys: ["c:a", "c:b"] },
    ]);
  });

  it("keeps to the member record kinds where the Association_Kind lists them", () => {
    const records: MemberRecord[] = [
      { key: itemKey("c:port"), kind: kind("Port"), groupEntities: [s1] },
      { key: itemKey("c:switch"), kind: kind("Switch"), groupEntities: [s1] },
      { key: itemKey("c:port2"), kind: kind("Port"), groupEntities: [s1] },
      { key: itemKey("c:nokind"), groupEntities: [s1] },
    ];
    const portsOnly: MembershipKind = { ...segmentMembership, memberRecordKinds: [kind("Port")] };
    expect(keysOf(membershipPairs(records, segments, portsOnly))).toEqual([["c:port", "c:port2"]]);
    // Without the list, every record is a member.
    expect(membershipPairs(records, segments, segmentMembership)).toHaveLength(6);
  });

  it("makes no pair through a group entity whose record it is not given", () => {
    const records = [member("c:a", s1), member("c:b", s1)];
    expect(membershipPairs(records, [], segmentMembership)).toEqual([]);
  });

  it("returns no pair for no members and for members without group entities", () => {
    expect(membershipPairs([], segments, segmentMembership)).toEqual([]);
    expect(
      membershipPairs([member("c:a"), { key: itemKey("c:b") }], segments, segmentMembership),
    ).toEqual([]);
  });

  it("orders the pairs by the input order alone", () => {
    const records = [
      member("c:d", s1, s2),
      member("c:e", s2),
      member("c:f", s1),
      member("c:g", s3),
    ];
    const expected = [
      ["c:d", "c:e"],
      ["c:d", "c:f"],
    ];
    expect(keysOf(membershipPairs(records, segments, segmentMembership))).toEqual(expected);
    expect(keysOf(membershipPairs(records, [...segments].reverse(), segmentMembership))).toEqual(
      expected,
    );
    // The member that comes first in the input comes first in its pairs.
    expect(keysOf(membershipPairs([...records].reverse(), segments, segmentMembership))).toEqual([
      ["c:f", "c:d"],
      ["c:e", "c:d"],
    ]);
  });

  it("accepts the records of the normalized Inventory and of the wire alike", () => {
    const group: Entity = {
      key: s1,
      providerId: "s1",
      kind: SEGMENT,
      name: "segment-1",
      region: "region-1",
      healthSignals: [],
      fields: {},
    };
    const appliance: WireEntity = {
      key: entityKey("c:appliance-1"),
      providerId: "appliance-1",
      kind: kind("Appliance"),
      name: "appliance-1",
      region: "region-1",
      availabilityZone: "none",
      healthSignals: [],
      fields: {},
      groupEntities: [s1],
    };
    const wirePort = (id: string): WireComponent => ({
      key: `c:${id}` as ComponentKey,
      providerId: id,
      kind: kind("Port"),
      name: id,
      entityKey: appliance.key,
      panelFace: "rear",
      healthSignals: [],
      fields: {},
      groupEntities: [s1],
    });
    const port1: Component = { ...wirePort("port-1"), pairAssociations: {} };
    const port2 = wirePort("port-2");
    const cable: Link = {
      key: "c:cable-1" as LinkKey,
      providerId: "cable-1",
      kind: kind("Cable"),
      endpoints: [port1.key, port2.key],
      healthSignals: [],
      fields: {},
      groupEntities: [s1],
    };
    const pairs = membershipPairs(
      [group, appliance, port1, port2, cable],
      [group, appliance],
      segmentMembership,
    );
    expect(keysOf(pairs)).toEqual([
      ["c:appliance-1", "c:port-1"],
      ["c:appliance-1", "c:port-2"],
      ["c:port-1", "c:port-2"],
      ["c:appliance-1", "c:cable-1"],
      ["c:port-1", "c:cable-1"],
      ["c:port-2", "c:cable-1"],
    ]);
  });
});

describe("membersOfGroupEntity", () => {
  it("returns each member of the group entity once, in the order of first appearance", () => {
    const records = [
      member("c:b", s1, s2),
      member("c:a", s2),
      member("c:c", s1, s1),
      member("c:b", s1),
      { key: itemKey("c:d") },
    ];
    expect(membersOfGroupEntity(records, s1)).toEqual(["c:b", "c:c"]);
    expect(membersOfGroupEntity(records, s2)).toEqual(["c:b", "c:a"]);
    expect(membersOfGroupEntity(records, s3)).toEqual([]);
  });
});

describe("isMembershipKind", () => {
  it("tells the membership Association_Kinds of the public parts from the pair ones", () => {
    const kinds: AssociationKindPublic[] = [
      { name: kind("Hosting_Association"), features: [] },
      { name: segmentMembership.name, membershipGroupEntityKind: SEGMENT, features: [] },
    ];
    const memberships = kinds.filter(isMembershipKind);
    expect(memberships.map((entry) => entry.name)).toEqual([segmentMembership.name]);
    // A kind that the guard accepts is a MembershipKind.
    const [first] = memberships;
    if (first !== undefined) {
      expect(membershipPairs([member("c:a", s1), member("c:b", s1)], segments, first)).toHaveLength(
        1,
      );
    }
  });
});
