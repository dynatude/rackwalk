// The keyboard focus order of the Hall_View and the focus model that the Focus_Switch_Key
// toggles (hall-view design.md, design choices 10 and 13; Requirement 9, criteria 2, 7, 8, 10,
// 12 to 14). Pure: no `three`, no DOM.
//
// A Hall_View focus target is the Front_Panel or the Rear_Panel of an Equipment item, or a
// Component, a Link, or a control on a panel in Interactive_Mode. Every target names the panel it
// belongs to (the entity key and the face), so Tab keeps the face and the Focus_Switch_Key can
// fall back to the panel. The Interactive_Mode panel belongs to the Hall_View focus region, not to
// the Overlay_Panels (design choice 10).
//
// Tab outside Interactive_Mode walks the Equipment items in Row, Rack, and Rack_Slot order, which
// is the canonical order of `DisplayedState.layout` (Rows and Racks by position, placements by
// first Rack_Slot, ties by identifier), and keeps the face of the current target (Requirement 9,
// criterion 2). Only drawable Equipment items (`isEquipmentResolved`) take focus. Tab on a panel
// in Interactive_Mode walks that panel's tab order: its Components and controls in the order the
// panel shows them, each Component followed by the drawn Links that end at it (Requirement 9,
// criterion 14) and then by the Component's Operation controls (vm-operations Req 8.2). The
// Operation controls are an input, so this file does not depend on panel code. Neither walk wraps: past the last target (or, with Shift+Tab, before the first)
// the result is `leave`, and the shell lets the browser's default Tab action move focus out of the
// canvas to the next page element, so the Hall_View has no keyboard trap (Requirement 9,
// criterion 10; WCAG 2.1 success criterion 2.1.2).
import type {
  ComponentKey,
  EntityKey,
  Link,
  LinkKey,
  OperationName,
  PanelFace,
} from "@rackwalk/contract";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";

/** The Front_Panel or the Rear_Panel of one Equipment item, by the entity it represents. */
export interface PanelRef {
  entityKey: EntityKey;
  face: PanelFace;
}

/** Focus on a Front_Panel or a Rear_Panel. */
export interface PanelFocus extends PanelRef {
  kind: "panel";
}

/** Focus on a Component, a Link, or a control of a panel in Interactive_Mode. */
export type PanelEntryFocus =
  | (PanelRef & { kind: "component"; key: ComponentKey })
  /** A Link, at its place directly after the Component `after` of the panel. */
  | (PanelRef & { kind: "link"; key: LinkKey; after: ComponentKey })
  | (PanelRef & { kind: "control"; id: string });

/** A Hall_View focus target. */
export type HallFocusTarget = PanelFocus | PanelEntryFocus;

/** One entry that a panel shows, in the panel's display order. */
export type PanelEntry = { kind: "component"; key: ComponentKey } | { kind: "control"; id: string };

/** What `panelTabOrder` reads of a panel: the panel and its entries in display order. */
export interface PanelTabSource extends PanelRef {
  entries: readonly PanelEntry[];
  /**
   * The Operation controls that the panel shows for each of its Components, offered and
   * not-permitted alike, by Operation name in the order the panel shows them (vm-operations
   * Req 8.2). Each takes its place after the Component and the Links that follow it, before the
   * next entry, with the control id `componentOperationControlId`. A Component without an entry
   * has none; controls of a Component that `entries` does not hold are left out.
   */
  componentOperations?: ReadonlyMap<ComponentKey, readonly OperationName[]>;
}

/**
 * The control id of the control for Operation `operation` of Component `component` in the tab
 * order (vm-operations Req 8.2). The panel gives the control's button this id, so a focus move
 * onto the button matches its place in the order.
 */
export function componentOperationControlId(
  component: ComponentKey,
  operation: OperationName,
): string {
  return `op:${component}:${operation}`;
}

/** The panel in Interactive_Mode and its tab order (`panelTabOrder`). */
export interface InteractivePanel {
  panel: PanelRef;
  order: readonly PanelEntryFocus[];
}

/** The result of Tab or Shift+Tab in the Hall_View. */
export type TabResult = { kind: "focus"; target: HallFocusTarget } | { kind: "leave" };

/** Whether two focus targets are the same target. */
export function sameTarget(a: HallFocusTarget, b: HallFocusTarget): boolean {
  if (a.kind !== b.kind || a.entityKey !== b.entityKey || a.face !== b.face) return false;
  switch (a.kind) {
    case "panel":
      return true;
    case "component":
      return a.key === (b as typeof a).key;
    case "link":
      return a.key === (b as typeof a).key && a.after === (b as typeof a).after;
    case "control":
      return a.id === (b as typeof a).id;
  }
}

/** Whether the target belongs to the panel. */
export function onPanel(target: HallFocusTarget, panel: PanelRef): boolean {
  return target.entityKey === panel.entityKey && target.face === panel.face;
}

/** The panel that the target belongs to. */
export function panelOf(target: HallFocusTarget): PanelFocus {
  return { kind: "panel", entityKey: target.entityKey, face: target.face };
}

/**
 * The other panel of the target's Equipment item, which the face-the-other-panel key moves focus
 * to (Requirement 9, criteria 12, 13).
 */
export function otherPanel(target: HallFocusTarget): PanelFocus {
  return {
    kind: "panel",
    entityKey: target.entityKey,
    face: target.face === "front" ? "rear" : "front",
  };
}

// ---- Equipment order (Requirement 9, criterion 2) ---------------------------------------------

/** The drawable Equipment items of the Data_Hall in Row, Rack, and Rack_Slot order. */
export function equipmentFocusOrder(state: DisplayedState): EntityKey[] {
  const order: EntityKey[] = [];
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        if (isEquipmentResolved(state, placement.entityKey)) order.push(placement.entityKey);
      }
    }
  }
  return order;
}

/**
 * The panel that Tab moves focus to from `current`: the next Equipment item in Row, Rack, and
 * Rack_Slot order, on the face of `current` (the Front_Panel when `current` is null). Undefined
 * after the last Equipment item, so Tab leaves the canvas. With no current target, or one whose
 * Equipment item the Data_Hall no longer holds, focus enters at the first Equipment item.
 */
export function nextEquipmentFocus(
  state: DisplayedState,
  current: HallFocusTarget | null,
): PanelFocus | undefined {
  return stepEquipment(state, current, 1);
}

/**
 * The panel that Shift+Tab moves focus to from `current`: as `nextEquipmentFocus`, backwards.
 * Undefined before the first Equipment item; focus enters at the last Equipment item.
 */
export function previousEquipmentFocus(
  state: DisplayedState,
  current: HallFocusTarget | null,
): PanelFocus | undefined {
  return stepEquipment(state, current, -1);
}

function stepEquipment(
  state: DisplayedState,
  current: HallFocusTarget | null,
  step: 1 | -1,
): PanelFocus | undefined {
  const order = equipmentFocusOrder(state);
  const face: PanelFace = current?.face ?? "front";
  const at = current === null ? -1 : order.indexOf(current.entityKey);
  const index = at < 0 ? (step === 1 ? 0 : order.length - 1) : at + step;
  const entityKey = order[index];
  return entityKey === undefined ? undefined : { kind: "panel", entityKey, face };
}

// ---- Panel order (Requirement 9, criterion 14) ------------------------------------------------

/**
 * The tab order of a panel in Interactive_Mode: its Components and controls in the panel's
 * display order, each Component directly followed by the drawn Links that end at it, in Link key
 * order, and then by the Component's Operation controls (`componentOperations`, vm-operations
 * Req 8.2), before the next entry. A drawn Link that connects two Components of the panel follows
 * each of them. `drawnLinks` are the Links that the Hall_Renderer draws; a Link that it does not
 * draw is left out.
 */
export function panelTabOrder(
  panel: PanelTabSource,
  drawnLinks: Iterable<Pick<Link, "key" | "endpoints">>,
): PanelEntryFocus[] {
  const onPanelComponents = new Set<ComponentKey>();
  for (const entry of panel.entries) {
    if (entry.kind === "component") onPanelComponents.add(entry.key);
  }
  const linksAt = new Map<ComponentKey, Set<LinkKey>>();
  for (const link of drawnLinks) {
    for (const end of link.endpoints) {
      if (!onPanelComponents.has(end)) continue;
      let set = linksAt.get(end);
      if (set === undefined) {
        set = new Set();
        linksAt.set(end, set);
      }
      set.add(link.key);
    }
  }

  const ref: PanelRef = { entityKey: panel.entityKey, face: panel.face };
  const order: PanelEntryFocus[] = [];
  const seen = new Set<string>();
  for (const entry of panel.entries) {
    // A panel lists each Component and control once; a repeat is skipped.
    const id = entry.kind === "component" ? `c:${entry.key}` : `k:${entry.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (entry.kind === "control") {
      order.push({ ...ref, kind: "control", id: entry.id });
      continue;
    }
    order.push({ ...ref, kind: "component", key: entry.key });
    const links = [...(linksAt.get(entry.key) ?? [])].sort(compareText);
    for (const key of links) order.push({ ...ref, kind: "link", key, after: entry.key });
    for (const operation of panel.componentOperations?.get(entry.key) ?? []) {
      const controlId = componentOperationControlId(entry.key, operation);
      if (seen.has(`k:${controlId}`)) continue;
      seen.add(`k:${controlId}`);
      order.push({ ...ref, kind: "control", id: controlId });
    }
  }
  return order;
}

/**
 * The entry that Tab (or, with `backwards`, Shift+Tab) moves focus to on a panel in
 * Interactive_Mode: from the panel itself, the first (or last) entry; from an entry, the next (or
 * previous) one. Undefined past either end. A current entry that the order no longer holds
 * restarts at the first (or last) entry.
 */
export function nextPanelFocus(
  order: readonly PanelEntryFocus[],
  current: HallFocusTarget,
  backwards = false,
): PanelEntryFocus | undefined {
  const step = backwards ? -1 : 1;
  const at = current.kind === "panel" ? -1 : order.findIndex((t) => sameTarget(t, current));
  const index = at < 0 ? (backwards ? order.length - 1 : 0) : at + step;
  return order[index];
}

/**
 * Tab (or Shift+Tab with `backwards`) in the Hall_View: on the panel in Interactive_Mode it walks
 * the panel's tab order, and elsewhere it walks the Equipment items keeping the face. `leave`
 * past either end (no keyboard trap; see the file header).
 */
export function tabInHall(
  state: DisplayedState,
  current: HallFocusTarget | null,
  interactive: InteractivePanel | null,
  backwards = false,
): TabResult {
  if (current !== null && interactive !== null && onPanel(current, interactive.panel)) {
    const target = nextPanelFocus(interactive.order, current, backwards);
    return target === undefined ? { kind: "leave" } : { kind: "focus", target };
  }
  const target = backwards
    ? previousEquipmentFocus(state, current)
    : nextEquipmentFocus(state, current);
  return target === undefined ? { kind: "leave" } : { kind: "focus", target };
}

// ---- Shown targets and the Focus_Switch_Key (design choice 10) --------------------------------

/**
 * Whether the target is still shown: a panel while its Equipment item is drawable, and a
 * Component, Link, or control while it is in the tab order of the panel in Interactive_Mode.
 */
export function isHallTargetShown(
  state: DisplayedState,
  target: HallFocusTarget,
  interactive: InteractivePanel | null,
): boolean {
  if (!isEquipmentResolved(state, target.entityKey)) return false;
  if (target.kind === "panel") return true;
  return (
    interactive !== null &&
    onPanel(target, interactive.panel) &&
    interactive.order.some((entry) => sameTarget(entry, target))
  );
}

/** Where keyboard focus is: in the Hall_View (with its panels) or in the Overlay_Panels. */
export type FocusRegion = "hall" | "overlays";

/** The result of the Focus_Switch_Key. */
export type FocusSwitch =
  | { region: "overlays" }
  /** Back in the Hall_View, on `target`, or on the canvas itself when `target` is null. */
  | { region: "hall"; target: HallFocusTarget | null };

/**
 * The focus manager of design choice 10. The shell reports each focus move through `focusHall`
 * and `focusOverlays`, and calls `switchFocus` on the Focus_Switch_Key. From the Hall_View,
 * including a panel in Interactive_Mode, the key moves focus to the Overlay_Panels (Requirement 9,
 * criterion 7). From the Overlay_Panels it moves focus back to the Hall_View target that last had
 * focus there when that target is still shown (Requirement 9, criterion 8); when only its panel is
 * still shown, to that panel; and otherwise to the canvas.
 */
export class FocusModel {
  #region: FocusRegion;
  #last: HallFocusTarget | null = null;

  constructor(region: FocusRegion = "hall") {
    this.#region = region;
  }

  get region(): FocusRegion {
    return this.#region;
  }

  /** The Hall_View target that last had keyboard focus, or null when none has had it. */
  get lastHallTarget(): HallFocusTarget | null {
    return this.#last;
  }

  /**
   * Focus moved into the Hall_View, onto `target`, or onto the canvas without a target when
   * `target` is null, which keeps the last target for the next restore.
   */
  focusHall(target: HallFocusTarget | null): void {
    this.#region = "hall";
    if (target !== null) this.#last = target;
  }

  /** Focus moved into the Overlay_Panels by other means than the Focus_Switch_Key. */
  focusOverlays(): void {
    this.#region = "overlays";
  }

  /** The Focus_Switch_Key; `isShown` tells which Hall_View targets are still shown. */
  switchFocus(isShown: (target: HallFocusTarget) => boolean): FocusSwitch {
    if (this.#region === "hall") {
      this.#region = "overlays";
      return { region: "overlays" };
    }
    this.#region = "hall";
    return { region: "hall", target: this.#restoreTarget(isShown) };
  }

  #restoreTarget(isShown: (target: HallFocusTarget) => boolean): HallFocusTarget | null {
    const last = this.#last;
    if (last === null) return null;
    if (isShown(last)) return last;
    const panel = panelOf(last);
    return last.kind !== "panel" && isShown(panel) ? panel : null;
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
