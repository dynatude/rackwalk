import {
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type Entity,
  type Inventory,
  type KindName,
  type Link,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { componentKey, dataHallId, entityKey, linkKey } from "../core/keys.js";
import { buildMembershipIndex, type MembershipIndex } from "./memberships.js";

const conn = "conn" as ConnectionId;
const hall1 = dataHallId(conn, "region-1");
const hall2 = dataHallId(conn, "region-2");
const group = (id: string) => entityKey(conn, id);

function entity(id: string, kind: KindName, region: string, groups?: string[]): Entity {
  return {
    key: entityKey(conn, id),
    providerId: id,
    kind,
    name: id,
    region,
    healthSignals: [],
    fields: {},
    ...(groups === undefined ? {} : { groupEntities: groups.map(group) }),
  };
}

function port(id: string, entityId: string, groups: string[]): Component {
  return {
    key: componentKey(conn, id),
    providerId: id,
    kind: FIXTURE_KINDS.port,
    name: id,
    entityKey: entityKey(conn, entityId),
    panelFace: "rear",
    healthSignals: [],
    fields: {},
    groupEntities: groups.map(group),
  };
}

function cable(id: string, from: string, to: string, groups: string[]): Link {
  return {
    key: linkKey(conn, id),
    providerId: id,
    kind: FIXTURE_KINDS.cable,
    endpoints: [componentKey(conn, from), componentKey(conn, to)],
    healthSignals: [],
    fields: {},
    groupEntities: groups.map(group),
  };
}

/**
 * Two Data_Halls. seg-1 lies in region-1 and has members in both Data_Halls; seg-2 lies in
 * region-2 and has its one member in region-1. The members are an entity, Components, and a Link.
 */
function inventory(): Inventory {
  return {
    connectionId: conn,
    regions: [{ name: "region-1" }, { name: "region-2" }],
    availabilityZones: [],
    entities: [
      entity("seg-1", FIXTURE_KINDS.segment, "region-1"),
      entity("seg-2", FIXTURE_KINDS.segment, "region-2"),
      entity("appliance-1", FIXTURE_KINDS.appliance, "region-1", ["seg-1"]),
      entity("host-1", COMPUTE_KINDS.host, "region-1"),
      entity("host-2", COMPUTE_KINDS.host, "region-2"),
    ],
    components: [
      // port-1 lists seg-1 twice, which counts once.
      port("port-1", "host-1", ["seg-1", "seg-1"]),
      port("port-2", "host-1", ["seg-2", "seg-1"]),
      port("port-3", "host-2", ["seg-1"]),
    ],
    links: [cable("cable-1", "port-1", "port-2", ["seg-1"])],
  };
}

/** The index as nested entry lists, so that the comparison also checks the order of the maps. */
function entries(index: MembershipIndex) {
  return {
    byDataHall: [...index.byDataHall].map(([hall, groups]) => [hall, [...groups]]),
    byGroupEntity: [...index.byGroupEntity],
  };
}

describe("buildMembershipIndex", () => {
  it("lists the members of each group entity per Data_Hall of the members, and in all", () => {
    const k = (id: string) => `conn:${id}`;
    expect(entries(buildMembershipIndex(inventory()))).toEqual({
      byDataHall: [
        [
          hall1,
          [
            [k("seg-1"), [k("appliance-1"), k("cable-1"), k("port-1"), k("port-2")]],
            [k("seg-2"), [k("port-2")]],
          ],
        ],
        [hall2, [[k("seg-1"), [k("port-3")]]]],
      ],
      byGroupEntity: [
        [k("seg-1"), [k("appliance-1"), k("cable-1"), k("port-1"), k("port-2"), k("port-3")]],
        [k("seg-2"), [k("port-2")]],
      ],
    });
  });

  it("does not depend on the order of the Inventory's lists", () => {
    const forward = inventory();
    const reversed: Inventory = {
      ...forward,
      entities: [...forward.entities].reverse(),
      components: [...forward.components].reverse(),
      links: [...forward.links].reverse(),
    };
    expect(entries(buildMembershipIndex(reversed))).toEqual(entries(buildMembershipIndex(forward)));
  });

  it("is empty for an Inventory without memberships", () => {
    const index = buildMembershipIndex({
      ...inventory(),
      entities: [entity("host-1", COMPUTE_KINDS.host, "region-1")],
      components: [port("port-1", "host-1", [])],
      links: [],
    });
    expect(index.byDataHall.size).toBe(0);
    expect(index.byGroupEntity.size).toBe(0);
  });
});
