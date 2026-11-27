// Feature: hall-view, Property 9: Search result routing by category. For all search records and
// public Extension_Declarations, selecting a result routes to the result's Equipment or Rear_Panel
// when the record is a Component or an entity with a Row and Rack, makes the result the
// Selected_Group_Entity when the record's kind is the group-entity kind of a membership
// Association_Kind, and otherwise shows the entity's details in an Overlay_Panel without moving
// the camera.
//
// **Validates: Requirements 2.7, 2.9, 5.25**
//
// The records draw their kinds from the generated declaration set (entity kinds with and without
// Equipment, group entity kinds, Component_Kinds) and from names that no declaration holds, with
// every combination of Row and Rack on entity records, and Data_Halls that are and are not the
// current one (or none open). The oracle takes the group entity kinds from the set's test-only
// `structure` (`group: true`), not from the public `membershipGroupEntityKind` that
// `routeSearchResult` reads, and builds the whole expected route.
import type {
  ComponentKey,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  KindName,
  PanelFace,
  ProviderId,
  RackId,
  RowId,
  SearchRecord,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbPublicDeclarations,
  type PublicDeclarationSet,
} from "../../test/support/arb/declarations.js";
import { routeSearchResult, type SearchRoute } from "./route-result.js";

const NUM_RUNS = 200;

const HALLS = ["c1:region-a", "c1:region-b", "c2:region-a"] as DataHallId[];
const arbHall = fc.constantFrom(...HALLS);
const arbCurrentHall = fc.option(arbHall, { nil: undefined });

/** Kind names that no generated declaration holds. */
const FOREIGN_KINDS = ["Unknown_Kind", "Group_9_9", "Ent_9_0"] as KindName[];

/** Any entity kind of the set or a foreign one, with the group entity kinds drawn more often. */
function arbEntityKind(set: PublicDeclarationSet): fc.Arbitrary<KindName> {
  const any = fc.constantFrom(...set.structure.entityKinds.map((ek) => ek.name), ...FOREIGN_KINDS);
  const groups = set.structure.entityKinds.filter((ek) => ek.group).map((ek) => ek.name);
  return groups.length === 0 ? any : fc.oneof(any, fc.constantFrom(...groups));
}

function arbComponentKind(set: PublicDeclarationSet): fc.Arbitrary<KindName> {
  return fc.constantFrom(...set.structure.componentKinds.map((ck) => ck.name), ...FOREIGN_KINDS);
}

function arbRecord(set: PublicDeclarationSet): fc.Arbitrary<SearchRecord> {
  const entityRecord = fc
    .record({
      kind: arbEntityKind(set),
      id: fc.nat({ max: 50 }),
      dataHall: arbHall,
      row: fc.option(fc.constantFrom("r1", "r2"), { nil: undefined }),
      rack: fc.option(fc.constantFrom("k1", "k2"), { nil: undefined }),
    })
    .map(
      ({ kind, id, dataHall, row, rack }): SearchRecord => ({
        category: "entity",
        key: `c1:e${id}` as EntityKey,
        kind,
        name: `entity ${id}`,
        providerId: `e${id}` as ProviderId,
        dataHall,
        searchFields: {},
        ...(row !== undefined ? { row: row as RowId } : {}),
        ...(rack !== undefined ? { rack: rack as RackId } : {}),
        ...(row !== undefined && rack !== undefined ? { slots: [1, 1] as [number, number] } : {}),
      }),
    );
  const componentRecord = fc
    .record({
      kind: arbComponentKind(set),
      id: fc.nat({ max: 50 }),
      owner: fc.nat({ max: 50 }),
      dataHall: arbHall,
      panelFace: fc.constantFrom<PanelFace>("front", "rear"),
    })
    .map(
      ({ kind, id, owner, dataHall, panelFace }): SearchRecord => ({
        category: "component",
        key: `c1:p${id}` as ComponentKey,
        kind,
        name: `port ${id}`,
        providerId: `p${id}` as ProviderId,
        dataHall,
        searchFields: {},
        entityKey: `c1:e${owner}` as EntityKey,
        entityName: `entity ${owner}`,
        panelFace,
      }),
    );
  return fc.oneof(entityRecord, componentRecord);
}

const arbCase = arbPublicDeclarations().chain((set) =>
  fc.record({
    set: fc.constant(set),
    record: arbRecord(set),
    current: arbCurrentHall,
  }),
);

/** The expected route, from the record and the set's structure. */
function oracle(
  record: SearchRecord,
  set: PublicDeclarationSet,
  current: DataHallId | undefined,
): SearchRoute {
  const elsewhere = current === undefined || current !== record.dataHall;
  const base = elsewhere
    ? { dataHall: record.dataHall, openDataHall: record.dataHall }
    : { dataHall: record.dataHall };
  if (record.category === "component") {
    return {
      ...base,
      kind: "panel",
      equipment: record.entityKey,
      face: record.panelFace,
      select: record.key,
      camera: "face-panel",
    };
  }
  if (record.row !== undefined && record.rack !== undefined) {
    return {
      ...base,
      kind: "panel",
      equipment: record.key,
      face: "front",
      select: record.key,
      camera: "face-panel",
    };
  }
  const camera = elsewhere ? "hall-entrance" : "unchanged";
  const isGroup = set.structure.entityKinds.some((ek) => ek.group && ek.name === record.kind);
  return isGroup
    ? { ...base, kind: "group", groupEntity: record.key, camera }
    : { ...base, kind: "details", entity: record.key, camera };
}

describe("Property 9: search result routing by category", () => {
  it("routes each record to its Equipment, its Group_Entity, or its details", () => {
    const seen = { panelFront: 0, panelRear: 0, group: 0, details: 0, opens: 0, stays: 0 };
    fc.assert(
      fc.property(arbCase, ({ set, record, current }) => {
        const decls: readonly ExtensionDeclarationPublic[] = set.declarations;
        const before = structuredClone({ record, decls });

        const route = routeSearchResult(record, decls, current);

        expect(route).toEqual(oracle(record, set, current));
        // The camera moves only to face a panel or to the Hall_Entrance of another Data_Hall.
        if (route.kind !== "panel") {
          expect(route.camera).toBe(
            route.openDataHall === undefined ? "unchanged" : "hall-entrance",
          );
        }
        // The inputs are not changed.
        expect({ record, decls }).toEqual(before);

        if (route.kind === "panel") {
          if (route.face === "rear") seen.panelRear += 1;
          else seen.panelFront += 1;
        } else {
          seen[route.kind] += 1;
        }
        if (route.openDataHall === undefined) seen.stays += 1;
        else seen.opens += 1;
      }),
      { numRuns: NUM_RUNS },
    );
    for (const count of Object.values(seen)) {
      expect(count).toBeGreaterThan(0);
    }
  });
});
