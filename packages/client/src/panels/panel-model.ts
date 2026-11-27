// What the Interactive_Mode panel shows and in which order (hall-view tasks.md, task 14.3; design
// choices 10 and 22; Requirement 4, criteria 2 to 17 and 20; Requirement 5, criterion 18;
// Requirement 9, criterion 14).
//
// Pure: it reads the displayed state, the panel in Interactive_Mode, the selection, and whether
// View_Details is open, and returns the content of task 14.2 together with the panel's entries in
// display order, which `panelTabOrder` (a11y/focus-order.ts) turns into the tab order. The panel
// renders its sections in exactly that order, so the DOM order and the tab order agree.
//
// Display order:
// 1. The Components on the panel's face (4.13 on the Front_Panel, 4.14 on the Rear_Panel).
// 2. On the Front_Panel, the View_Details control (4.2, 4.3, 4.11).
// 3. With View_Details open: the Components of the details list that the face does not already
//    show (4.16), then the control that moves to the Rear_Panel where a Component is on the rear
//    face (4.16, 4.17). A Component that the face already shows is listed in the details but takes
//    no second place in the tab order.
// 4. With a Component of this Equipment item as the Selected_Item: the Component's details (4.15)
//    and one control per Group_Entity of the Component (5.30).
// 5. The control that takes the panel out of Interactive_Mode.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  Link,
  LinkKey,
  PanelFace,
} from "@rackwalk/contract";
import {
  type PanelEntry,
  type PanelEntryFocus,
  type PanelTabSource,
  panelTabOrder,
} from "../a11y/focus-order.js";
import type { Selection } from "../selection/types.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  type ComponentDetails,
  componentDetails,
  type EquipmentDetails,
  equipmentDetails,
  type FrontPanelContent,
  frontPanelContent,
  type RearPanelContent,
  rearPanelContent,
} from "./panel-content.js";

/** The control identifiers of the panel. */
export const PANEL_CONTROLS = {
  viewDetails: "view-details",
  rearPanel: "rear-panel",
  close: "close",
} as const;

const GROUP_CONTROL_PREFIX = "group:";

/** The control identifier of the Group_Entity in a Component's details. */
export function groupControlId(key: EntityKey): string {
  return `${GROUP_CONTROL_PREFIX}${key}`;
}

/** The Group_Entity that a control identifier names, or undefined for another control. */
export function groupOfControl(id: string): EntityKey | undefined {
  return id.startsWith(GROUP_CONTROL_PREFIX)
    ? (id.slice(GROUP_CONTROL_PREFIX.length) as EntityKey)
    : undefined;
}

/** The panel in Interactive_Mode, as the store holds it. */
export interface InteractivePanelRef {
  readonly equipment: EntityKey;
  readonly face: PanelFace;
}

/** The face content of the panel. */
export type FaceContent =
  | { face: "front"; content: FrontPanelContent }
  | { face: "rear"; content: RearPanelContent };

export interface InteractivePanelModel {
  entityKey: EntityKey;
  face: PanelFace;
  faceContent: FaceContent;
  /** The View_Details content, while View_Details is open on a Front_Panel. */
  details: EquipmentDetails | undefined;
  /** The Selected_Item when it is a Component of this Equipment item. */
  selectedComponent: ComponentKey | undefined;
  /** The details of `selectedComponent` (4.15, 5.30). */
  componentDetails: ComponentDetails | undefined;
  /** The Components of the details list that take a place in the tab order. */
  detailsTabComponents: ReadonlySet<ComponentKey>;
  /** The panel's Components and controls in display order (see the file header). */
  tabSource: PanelTabSource;
}

/**
 * The model of the panel in Interactive_Mode, or undefined when no panel is in Interactive_Mode or
 * the displayed state does not hold its entity. `detailsOpen` applies to a Front_Panel only.
 */
export function interactivePanelModel(
  state: DisplayedState,
  panel: InteractivePanelRef | null,
  selection: Selection,
  detailsOpen: boolean,
  decls: readonly ExtensionDeclarationPublic[],
): InteractivePanelModel | undefined {
  if (panel === null) return undefined;
  const { equipment, face } = panel;
  let faceContent: FaceContent;
  if (face === "front") {
    const content = frontPanelContent(state, equipment, decls);
    if (content === undefined) return undefined;
    faceContent = { face, content };
  } else {
    const content = rearPanelContent(state, equipment, decls);
    if (content === undefined) return undefined;
    faceContent = { face, content };
  }

  const entries: PanelEntry[] = [];
  const onFace = new Set<ComponentKey>();
  for (const component of faceContent.content.components) {
    onFace.add(component.key);
    entries.push({ kind: "component", key: component.key });
  }

  let details: EquipmentDetails | undefined;
  const detailsTabComponents = new Set<ComponentKey>();
  if (face === "front") {
    entries.push({ kind: "control", id: PANEL_CONTROLS.viewDetails });
    if (detailsOpen) details = equipmentDetails(state, equipment, decls);
  }
  if (details !== undefined) {
    for (const component of details.components) {
      if (onFace.has(component.key)) continue;
      detailsTabComponents.add(component.key);
      entries.push({ kind: "component", key: component.key });
    }
    if (details.rearPanelControl) entries.push({ kind: "control", id: PANEL_CONTROLS.rearPanel });
  }

  const selectedComponent = selectedComponentOf(state, selection, equipment);
  const selectedDetails =
    selectedComponent === undefined ? undefined : componentDetails(state, selectedComponent, decls);
  for (const group of selectedDetails?.groupEntities ?? []) {
    entries.push({ kind: "control", id: groupControlId(group.key) });
  }
  entries.push({ kind: "control", id: PANEL_CONTROLS.close });

  return {
    entityKey: equipment,
    face,
    faceContent,
    details,
    selectedComponent,
    componentDetails: selectedDetails,
    detailsTabComponents,
    tabSource: { entityKey: equipment, face, entries },
  };
}

/**
 * The drawn Links that end at a Component of the panel, for `panelTabOrder`. `isDrawn` tells which
 * Links the Hall_Renderer draws; the others take no place in the tab order (Req 9.14).
 */
export function panelLinks(
  state: DisplayedState,
  source: PanelTabSource,
  isDrawn: (key: LinkKey) => boolean,
): Link[] {
  const links = new Map<LinkKey, Link>();
  for (const entry of source.entries) {
    if (entry.kind !== "component") continue;
    for (const key of state.linksByComponent.get(entry.key) ?? []) {
      if (links.has(key) || !isDrawn(key)) continue;
      const link = state.links.get(key);
      if (link !== undefined) links.set(key, link);
    }
  }
  return [...links.values()];
}

/** The tab order of the panel: its entries with the drawn Links after their Components. */
export function panelOrder(
  state: DisplayedState,
  model: InteractivePanelModel,
  isDrawn: (key: LinkKey) => boolean,
): PanelEntryFocus[] {
  return panelTabOrder(model.tabSource, panelLinks(state, model.tabSource, isDrawn));
}

/** A DOM-safe identifier of one entry of the panel's tab order, unique within the panel. */
export function focusEntryId(target: PanelEntryFocus): string {
  switch (target.kind) {
    case "component":
      return `c:${target.key}`;
    case "link":
      return `l:${target.after}:${target.key}`;
    case "control":
      return `k:${target.id}`;
  }
}

/** The Selected_Item when it is a Component of the Equipment item's entity. */
function selectedComponentOf(
  state: DisplayedState,
  selection: Selection,
  equipment: EntityKey,
): ComponentKey | undefined {
  if (selection.kind !== "item") return undefined;
  const component = state.components.get(selection.key as ComponentKey);
  return component?.entityKey === equipment ? component.key : undefined;
}
