// The selection transitions of the Rackwalk_Client (hall-view design.md, Components and
// Interfaces, "Selection and associations"; Requirement 5, criteria 1, 13, 14, 18, 19, 25, 26, 31,
// and 32; Requirement 6, criterion 11).
//
// Each transition is pure: it reads the displayed state, the declarations, and the current
// selection, changes none of them, and returns the new `Selection` together with the View_Layers
// that the client turns on. A transition that leaves the selection as it is returns the same
// `Selection` object it was given, so the shell can tell "unchanged" by identity.
//
// View_Layers are named by Extension name (`ExtensionDeclarationPublic.name`, design choice 28),
// as `layersOn` and `RackwalkSettings.viewLayersOn` key them. An Extension without a `viewLayer`
// has nothing to turn on or off.
//
// The Association_Highlights follow from the selection: `resolveAssociations` (associations.ts)
// yields nothing for `{ kind: "none" }`, so clearing the selection removes every
// Association_Highlight (Req 5.13, 5.14, 5.31, 5.32).
//
// The module imports neither `three` nor the DOM (design choice 3).
import type {
  ComponentKey,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  KindName,
  LinkKey,
} from "@rackwalk/contract";
import type { DataHallListState } from "../state/data-hall-list.js";
import {
  type DisplayedState,
  holdsItem,
  isComponentResolved,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import type { Selection } from "./types.js";

/** The result of one selection transition. */
export interface SelectionTransition {
  selection: Selection;
  /** The Extension names whose View_Layer the client turns on (Req 5.26), in declaration order. */
  layersToTurnOn: readonly string[];
}

/** The selection with no Selected_Item and no Selected_Group_Entity. */
export const NO_SELECTION: Selection = Object.freeze({ kind: "none" });

function unchanged(selection: Selection): SelectionTransition {
  return { selection, layersToTurnOn: [] };
}

function cleared(): SelectionTransition {
  return { selection: NO_SELECTION, layersToTurnOn: [] };
}

/** Whether the key names a Hall_Item that the displayed state draws and lists. */
function isDisplayedHallItem(state: DisplayedState, key: ItemKey): boolean {
  return (
    isEquipmentResolved(state, key as EntityKey) ||
    isComponentResolved(state, key as ComponentKey) ||
    isLinkResolved(state, key as LinkKey)
  );
}

/**
 * Makes the Equipment item, Component, or Link with the key the Selected_Item, in place of any
 * previous Selected_Item or Selected_Group_Entity (Req 5.1, 5.18, 5.19). An Equipment item is keyed
 * by the key of the entity that it represents. A key that names no Hall_Item that the displayed
 * state draws, such as an entity without Equipment, leaves the selection unchanged.
 */
export function selectItem(
  state: DisplayedState,
  current: Selection,
  key: ItemKey,
): SelectionTransition {
  if (!isDisplayedHallItem(state, key)) {
    return unchanged(current);
  }
  if (current.kind === "item" && current.key === key) {
    return unchanged(current);
  }
  return { selection: { kind: "item", key }, layersToTurnOn: [] };
}

/**
 * The Extensions that declare an Association_Kind through which Hall_Items belong to group
 * entities of the kind: the membership Association_Kinds whose `membershipGroupEntityKind` is the
 * kind (Req 5.26, 5.32). Only Extensions that declare a View_Layer are returned.
 */
export function membershipLayerExtensions(
  groupEntityKind: KindName,
  decls: readonly ExtensionDeclarationPublic[],
): string[] {
  const names: string[] = [];
  for (const decl of decls) {
    if (decl.viewLayer === undefined || names.includes(decl.name)) {
      continue;
    }
    if (decl.associationKinds.some((kind) => kind.membershipGroupEntityKind === groupEntityKind)) {
      names.push(decl.name);
    }
  }
  return names;
}

/** Whether any enabled Extension declares a membership Association_Kind for the entity kind. */
function isGroupEntityKind(kind: KindName, decls: readonly ExtensionDeclarationPublic[]): boolean {
  return decls.some((decl) =>
    decl.associationKinds.some((assoc) => assoc.membershipGroupEntityKind === kind),
  );
}

/**
 * Makes the group entity with the key the Selected_Group_Entity, in place of any Selected_Item or
 * previous Selected_Group_Entity (Req 5.25), and names the View_Layers to turn on: the View_Layer of
 * each Extension that declares an Association_Kind through which Hall_Items belong to the group
 * entity and whose View_Layer is off (Req 5.26). A key that names no entity of the displayed state,
 * or an entity whose kind no membership Association_Kind names, leaves the selection unchanged.
 */
export function selectGroupEntity(
  state: DisplayedState,
  current: Selection,
  key: EntityKey,
  layersOn: ReadonlySet<string>,
  decls: readonly ExtensionDeclarationPublic[],
): SelectionTransition {
  const entity = state.entities.get(key);
  if (entity === undefined || !isGroupEntityKind(entity.kind, decls)) {
    return unchanged(current);
  }
  const layersToTurnOn = membershipLayerExtensions(entity.kind, decls).filter(
    (name) => !layersOn.has(name),
  );
  const selection: Selection =
    current.kind === "group" && current.key === key ? current : { kind: "group", key };
  return { selection, layersToTurnOn };
}

/**
 * Clears the Selected_Item and the Selected_Group_Entity (Req 5.13): the Clear_Selection_Control,
 * or Escape while no Front_Panel or Rear_Panel is in Interactive_Mode.
 */
export function clearSelection(current: Selection): SelectionTransition {
  return current.kind === "none" ? unchanged(current) : cleared();
}

/**
 * The selection after a `hall` part was applied to the displayed state (Req 5.14): it is cleared
 * when the state no longer holds the entity that the Selected_Item represents, the Component or
 * Link that is the Selected_Item, or the Selected_Group_Entity. Each check is one map lookup, so
 * the cost does not grow with the Data_Hall.
 */
export function reconcileAfterHallPart(
  state: DisplayedState,
  current: Selection,
): SelectionTransition {
  switch (current.kind) {
    case "none":
      return unchanged(current);
    case "item":
      return holdsItem(state, current.key) ? unchanged(current) : cleared();
    case "group":
      return state.entities.has(current.key) ? unchanged(current) : cleared();
  }
}

/**
 * The selection after a change to the Data_Hall list (Req 6.11): it is cleared when the current
 * Data_Hall left the list, because the client then closes that Data_Hall. Without a current
 * Data_Hall the selection is left as it is.
 */
export function reconcileAfterDataHallList(
  current: Selection,
  currentDataHall: DataHallId | undefined,
  list: DataHallListState,
): SelectionTransition {
  if (current.kind === "none" || currentDataHall === undefined) {
    return unchanged(current);
  }
  return list.dataHalls.has(currentDataHall) ? unchanged(current) : cleared();
}

/**
 * The selection after the User turned off the View_Layer of the named Extension. It is cleared
 * when a Link is the Selected_Item and the Extension declares the Link's Link_Kind (Req 5.31), or
 * when the Extension declares an Association_Kind through which Hall_Items belong to the
 * Selected_Group_Entity (Req 5.32). A selected Equipment item or Component stays selected: its
 * Association_Highlights of that Extension go out through `resolveAssociations`.
 */
export function reconcileAfterLayerOff(
  state: DisplayedState,
  current: Selection,
  extensionName: string,
  decls: readonly ExtensionDeclarationPublic[],
): SelectionTransition {
  const decl = decls.find((d) => d.name === extensionName);
  if (decl === undefined || decl.viewLayer === undefined) {
    return unchanged(current);
  }
  switch (current.kind) {
    case "none":
      return unchanged(current);
    case "item": {
      const link = state.links.get(current.key as LinkKey);
      if (link !== undefined && decl.linkKinds.some((kind) => kind.name === link.kind)) {
        return cleared();
      }
      return unchanged(current);
    }
    case "group": {
      const entity = state.entities.get(current.key);
      if (
        entity !== undefined &&
        decl.associationKinds.some((kind) => kind.membershipGroupEntityKind === entity.kind)
      ) {
        return cleared();
      }
      return unchanged(current);
    }
  }
}
