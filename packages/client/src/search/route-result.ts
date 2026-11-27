// Search result routing by category (hall-view design choice 23; design.md, Property 9;
// Requirement 2, criteria 7 and 9; Requirement 5, criteria 25 and 29).
//
// Selecting a search result routes by the record (`SearchRecord` in `@rackwalk/contract`):
// - a Component record, or an entity record that carries a Row and a Rack, goes to the Equipment:
//   the camera faces the Front_Panel, or the Rear_Panel for a Component whose Panel_Face is rear
//   (Req 2.7), and the result becomes the Selected_Item (Req 5.1, 5.18). An Equipment item is keyed
//   by the key of the entity that it represents, and a Component's Equipment is that of the entity
//   that the Component belongs to;
// - an entity record whose `kind` is the `membershipGroupEntityKind` of a membership
//   Association_Kind in the public declarations is a Group_Entity and becomes the
//   Selected_Group_Entity (Req 5.25);
// - any other entity record shows the entity's details in an Overlay_Panel without moving the
//   camera (Req 2.9).
//
// The current Data_Hall is an input, so each route tells by itself whether the client opens
// another Data_Hall: `openDataHall` is present exactly when the result's Data_Hall is not the
// current one (or no Data_Hall is open). A route that opens a Data_Hall without facing a panel puts
// the camera at that Data_Hall's Hall_Entrance (Req 2.9, 5.29); `camera` states the camera move of
// each route, so the shell does not derive it again.
//
// Pure: no I/O, no DOM, and the inputs are not changed.
import type {
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  KindName,
  PanelFace,
  SearchRecord,
} from "@rackwalk/contract";

/**
 * The camera move of a route: face the panel of the route's Equipment, stand at the Hall_Entrance
 * of the Data_Hall that the route opens, or stay where it is.
 */
export type SearchRouteCamera = "face-panel" | "hall-entrance" | "unchanged";

/** What every route holds. */
interface SearchRouteBase {
  /** The Data_Hall that holds the result. */
  dataHall: DataHallId;
  /** The Data_Hall to open; present exactly when the result's Data_Hall is not the current one. */
  openDataHall?: DataHallId;
}

/** Go to the result's Equipment and make the result the Selected_Item (Req 2.7, 5.1, 5.18). */
export interface PanelRoute extends SearchRouteBase {
  kind: "panel";
  /** The Equipment to face, keyed by the key of the entity that it represents. */
  equipment: EntityKey;
  /** The panel to face: rear for a Component whose Panel_Face is rear, front otherwise. */
  face: PanelFace;
  /** The Hall_Item that becomes the Selected_Item: the Equipment item or the Component. */
  select: ItemKey;
  camera: "face-panel";
}

/** Make the Group_Entity the Selected_Group_Entity (Req 5.25, 5.29). */
export interface GroupRoute extends SearchRouteBase {
  kind: "group";
  groupEntity: EntityKey;
  camera: "hall-entrance" | "unchanged";
}

/** Show the entity's details in an Overlay_Panel without moving the camera (Req 2.9). */
export interface DetailsRoute extends SearchRouteBase {
  kind: "details";
  entity: EntityKey;
  camera: "hall-entrance" | "unchanged";
}

export type SearchRoute = PanelRoute | GroupRoute | DetailsRoute;

/**
 * The entity kinds of the group entities of every membership Association_Kind in the public
 * declarations (Req 9.21).
 */
export function groupEntityKinds(decls: readonly ExtensionDeclarationPublic[]): Set<KindName> {
  const kinds = new Set<KindName>();
  for (const decl of decls) {
    for (const assoc of decl.associationKinds) {
      if (assoc.membershipGroupEntityKind !== undefined) {
        kinds.add(assoc.membershipGroupEntityKind);
      }
    }
  }
  return kinds;
}

/**
 * The route of selecting the search result `record` while `currentDataHall` is open (undefined
 * while no Data_Hall is open), in the order of the file header: Equipment first, then Group_Entity,
 * then details.
 */
export function routeSearchResult(
  record: SearchRecord,
  decls: readonly ExtensionDeclarationPublic[],
  currentDataHall: DataHallId | undefined,
): SearchRoute {
  const opens = record.dataHall !== currentDataHall;
  const base: SearchRouteBase = opens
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
  const camera = opens ? "hall-entrance" : "unchanged";
  if (groupEntityKinds(decls).has(record.kind)) {
    return { ...base, kind: "group", groupEntity: record.key, camera };
  }
  return { ...base, kind: "details", entity: record.key, camera };
}
