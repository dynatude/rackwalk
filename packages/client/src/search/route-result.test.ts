// Example-based tests of search result routing (hall-view tasks.md, task 11.3; design choice 23;
// Requirement 2, criteria 7 and 9; Requirement 5, criteria 25 and 29). Property 9 is tested in
// route-result.property.test.ts (task 11.4).
import type {
  ComponentKey,
  ComponentSearchRecord,
  DataHallId,
  EntityKey,
  EntitySearchRecord,
  ExtensionDeclarationPublic,
  KindName,
  ProviderId,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { groupEntityKinds, routeSearchResult } from "./route-result.js";

const k = (name: string) => name as KindName;
const hallA = "c1:region-a" as DataHallId;
const hallB = "c1:region-b" as DataHallId;

const NETWORK: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    { name: k("Net"), fields: [], features: [] },
    { name: k("Zone"), fields: [], features: [] },
  ],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [
    { name: k("Net_Membership"), membershipGroupEntityKind: k("Net"), features: [] },
    { name: k("Peering"), features: [] },
  ],
  viewLayer: "Network",
  operations: [],
};

function entity(
  kind: string,
  key: string,
  dataHall: DataHallId,
  place?: { row: string; rack: string },
): EntitySearchRecord {
  return {
    category: "entity",
    key: key as EntityKey,
    kind: k(kind),
    name: key,
    providerId: key as ProviderId,
    dataHall,
    searchFields: {},
    ...(place === undefined
      ? {}
      : { row: place.row as RowId, rack: place.rack as RackId, slots: [3, 3] as [number, number] }),
  };
}

function component(face: "front" | "rear", dataHall: DataHallId): ComponentSearchRecord {
  return {
    category: "component",
    key: "c1:port-1" as ComponentKey,
    kind: k("Port"),
    name: "eth0",
    providerId: "port-1" as ProviderId,
    dataHall,
    searchFields: {},
    entityKey: "c1:host-1" as EntityKey,
    entityName: "host-1",
    panelFace: face,
  };
}

describe("routeSearchResult", () => {
  it("faces the Front_Panel of an entity's Equipment and selects it (Req 2.7)", () => {
    const record = entity("Host", "c1:host-1", hallA, { row: "r1", rack: "k1" });
    expect(routeSearchResult(record, [NETWORK], hallA)).toEqual({
      kind: "panel",
      dataHall: hallA,
      equipment: record.key,
      face: "front",
      select: record.key,
      camera: "face-panel",
    });
  });

  it("faces the Rear_Panel of a rear Component's Equipment and selects the Component", () => {
    const record = component("rear", hallA);
    expect(routeSearchResult(record, [], hallA)).toEqual({
      kind: "panel",
      dataHall: hallA,
      equipment: record.entityKey,
      face: "rear",
      select: record.key,
      camera: "face-panel",
    });
  });

  it("faces the Front_Panel for a front Component", () => {
    const route = routeSearchResult(component("front", hallA), [], hallA);
    expect(route).toMatchObject({ kind: "panel", face: "front" });
  });

  it("names the Data_Hall to open when the result lies in another one", () => {
    const route = routeSearchResult(component("rear", hallB), [], hallA);
    expect(route.openDataHall).toBe(hallB);
    expect(route.dataHall).toBe(hallB);
    const noneOpen = routeSearchResult(component("rear", hallB), [], undefined);
    expect(noneOpen.openDataHall).toBe(hallB);
  });

  it("makes a group entity the Selected_Group_Entity (Req 5.25)", () => {
    const record = entity("Net", "c1:net-1", hallA);
    expect(routeSearchResult(record, [NETWORK], hallA)).toEqual({
      kind: "group",
      dataHall: hallA,
      groupEntity: record.key,
      camera: "unchanged",
    });
  });

  it("opens another Data_Hall at its Hall_Entrance for a group entity there (Req 5.29)", () => {
    const record = entity("Net", "c1:net-1", hallB);
    expect(routeSearchResult(record, [NETWORK], hallA)).toEqual({
      kind: "group",
      dataHall: hallB,
      openDataHall: hallB,
      groupEntity: record.key,
      camera: "hall-entrance",
    });
  });

  it("shows details without moving the camera for another entity without Equipment (Req 2.9)", () => {
    const record = entity("Zone", "c1:zone-1", hallA);
    expect(routeSearchResult(record, [NETWORK], hallA)).toEqual({
      kind: "details",
      dataHall: hallA,
      entity: record.key,
      camera: "unchanged",
    });
    const elsewhere = routeSearchResult(entity("Zone", "c1:zone-2", hallB), [NETWORK], hallA);
    expect(elsewhere).toMatchObject({
      kind: "details",
      openDataHall: hallB,
      camera: "hall-entrance",
    });
  });

  it("shows details for an entity of a group kind when no declaration is enabled", () => {
    const route = routeSearchResult(entity("Net", "c1:net-1", hallA), [], hallA);
    expect(route.kind).toBe("details");
  });

  it("treats an entity with only a Row and no Rack as without Equipment", () => {
    const record: EntitySearchRecord = {
      ...entity("Zone", "c1:zone-1", hallA),
      row: "r1" as RowId,
    };
    expect(routeSearchResult(record, [NETWORK], hallA).kind).toBe("details");
  });
});

describe("groupEntityKinds", () => {
  it("lists only the group entity kinds of membership Association_Kinds", () => {
    expect([...groupEntityKinds([NETWORK])]).toEqual([k("Net")]);
  });
});
