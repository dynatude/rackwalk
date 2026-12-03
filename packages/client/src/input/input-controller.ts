// The input controller of the Hall_View (hall-view design.md, design choices 10, 12, 13, and 21;
// tasks.md, task 16.2). It takes the keyboard and pointer events of the Hall_View focus region
// (the canvas and the panel in Interactive_Mode) through the minimal `InputEventSource`, so tests
// drive it without a DOM, and dispatches them:
// - keys through the key map (`matchKey`, `movementOf`, `lookOf`): walking (Req 2.1), the held
//   look keys Page Up and Page Down, which tilt the view, and End, which levels it (bugfix
//   `low-equipment-not-visible`, Req 2.3; their repeats pass as walking's do, their default
//   scrolling is prevented, and their release stops the tilt), the held Turn_Keys Q and the Left
//   arrow, which turn the camera left, and E and the Right arrow, which turn it right, matched by
//   `KeyboardEvent.code` as W, A, S, and D are (`turnOf`; `turning-needs-right-button`, Req 4.1,
//   4.2; their repeats pass, their default is prevented, and their release stops the turn),
//   Enter to select the
//   focused Equipment item, Component, or Link (Req 5.1, 5.18; 9.1), Space to put the focused
//   panel in Interactive_Mode or take it out (Req 4.1), Escape to leave Interactive_Mode with the
//   selection kept (Req 4.7) or, with no panel in Interactive_Mode, to clear the selection, as C
//   does (Req 5.13), Tab and Shift+Tab over the Equipment items and over the panel in
//   Interactive_Mode (`tabInHall`; Req 9.2, 9.14), the comma to face the other panel and, on a
//   panel in Interactive_Mode, to put the other panel in Interactive_Mode instead (`otherPanel`;
//   Req 9.12, 9.13), N for the Next_Issue_Control, M for the Overview_Map, O for the
//   Overhead_View (hall-polish Req 15.1, 15.2; in it no panel enters Interactive_Mode, while
//   clicks still select and the tooltips and the Association_Panel keep working, Req 15.5), and the
//   Focus_Switch_Key (`FocusModel`; Req 9.7, 9.8);
// - a primary click through `pickPointer` against the current draw set (`drawnItems`): the picked
//   Equipment item, Component, or Link becomes the Selected_Item (Req 5.1, 5.18, 5.19), and a
//   picked panel within Interaction_Distance enters Interactive_Mode (Req 4.1); a click on a floor
//   point that `pickFloor` counts and that lies within CLICK_REACH walks the camera to its landing
//   pose along the `floorGuide` path (`clickLandingPoint`, `walkToFloorPoint`; hall-polish
//   Requirement 15, criterion 10, and Requirement 45, criteria 2 to 6), and any other floor click
//   walks nowhere and records no pose;
// - the Landing_Mark: at each hover pick, with no button held and outside the Overhead_View, the
//   point where a click at the pointer would end is reported through `showLandingMark`, and null
//   once the pointer leaves such a point (hall-polish Requirement 45, criterion 7);
// - pointer movement through the same pick, at most once per animation frame (task 21.2): the
//   Equipment item, Component, or Link under the pointer is reported through `showTooltip`, and so
//   is the Hall_View target that has keyboard focus, at its projected position, while the pointer
//   points at nothing (Req 3.11, 3.20, 3.21); leaving the canvas or Pointer_Look_Mode hides the
//   pointer's tooltip;
// - the right button as the hold-to-look Pointer_Look_Mode (design choice 12; Req 2.2);
// - a Sideways_Scroll, a wheel on the canvas only, as a turn (`scrollPixels`, `turnBy`;
//   `turning-needs-right-button`, Req 5): its `deltaX`, converted to CSS pixels by `deltaMode`,
//   turns the camera by `lookRadiansPerPixel` of the look sensitivity per pixel (hall-polish
//   Req 17.8), a positive `deltaX` to the right;
//   `deltaY` is never read. A wheel with `ctrlKey` (browser zoom, touchpad pinch) is left to the
//   browser, and `preventDefault` is called exactly for the wheels that turn or zoom, so a wheel
//   with a `deltaX` and a `deltaY` of 0 keeps its default action;
// - the zoom (hall-polish Requirement 15, criteria 6 to 8; task 19.9): Z held narrows the field of
//   view (`pressZoom`, released through `isZoomKey`), and a wheel's `deltaY` without Control,
//   converted to Scroll_Pixels as `deltaX` is (lines × 16, pages × the canvas height, the
//   vertical page), zooms in 10 percent steps per 100 pixels (`zoomByPixels`). The camera of every
//   pick and of the tooltip positions takes the zoomed `fovY`, and a change of it re-runs the
//   hover pick;
// - each camera pose: once the camera has come to rest beyond Interaction_Distance from the panel
//   in Interactive_Mode, that panel leaves Interactive_Mode with the selection kept (Req 4.7).
//
// - Keyboard_Focus_Visible (hall-polish Requirement 43, criteria 1 and 4; task 63.4): set by Tab,
//   Shift+Tab, Enter, Space, the comma (`SETS_FOCUS_VISIBLE`), and the Focus_Switch_Key into the
//   Hall_View, cleared by a press of a pointer button, and reported with the outline targets
//   through `showOutlines`, so a click focuses the face and its Focus_Outline or the heavier
//   Selected_Item highlight shows only at the next such key (`outlineFor`).
//
// Each focus move and each new Selected_Item is announced through the injected `announce`, which
// the shell connects to the Screen_Reader_Live_Region (`announcements.ts`; Req 9.3, 9.4, 9.15,
// 9.16). Only the selections that this controller makes are announced here.
//
// The decisions are pure functions (`decideKey`, `decidePointer`, `leavesInteraction`, `isClick`,
// `pointerRay`, `cameraViewProjection`); the `InputController` class is the thin shell that reads
// the store, calls the Navigation_Controller, and applies the effects. A key that the controller
// does not handle, such as Enter or Space on a button of the panel, or Tab past the last target,
// keeps its default action, so the browser activates the button or moves focus out of the canvas
// (no keyboard trap; Req 9.10).
import type { EntityKey, ItemKey, OperationName } from "@rackwalk/contract";
import { focusText, selectionText } from "../a11y/announcements.js";
import {
  FocusModel,
  type HallFocusTarget,
  type InteractivePanel as HallTabPanel,
  isHallTargetShown,
  otherPanel,
  type PanelEntryFocus,
  type PanelFocus,
  type PanelRef,
  panelOf,
  tabInHall,
} from "../a11y/focus-order.js";
import type { AppStore, InteractivePanel as StorePanel } from "../app/store.js";
import { componentPosition } from "../geometry/component-position.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import {
  add3,
  cross3,
  distanceToPlaneRect,
  dot3,
  type Mat4,
  normalize3,
  type Ray,
  scale3,
  sub3,
  toFloor,
  transformPoint4,
  type Vec2,
  type Vec3,
  type ViewBasis,
  vec3,
  viewBasis,
} from "../geometry/vec.js";
import { itemName } from "../health/reasons.js";
import { INTERACTION_DISTANCE } from "../navigation/face-panel.js";
import { clickLandingPoint } from "../navigation/landing.js";
import {
  type LookDirection,
  lookRadiansPerPixel,
  type NavigationClock,
  type NavigationController,
  type TurnDirection,
} from "../navigation/navigation-controller.js";
import { type PickHit, type PointerPick, pickPointer } from "../navigation/pick.js";
import type { TooltipTarget } from "../overlays/Tooltip.js";
import { interactivePanelModel, panelOrder } from "../panels/panel-model.js";
import { MIN_PROJECTED_W, type Pixel } from "../panels/placement.js";
import type { AppearanceRegistry } from "../render-model/appearances.js";
import {
  type Camera,
  drawnItems,
  type RenderSettings,
  renderSettings,
} from "../render-model/draw-set.js";
import { faceContentOf } from "../render-model/face-furniture.js";
import {
  type InteractionOutlines,
  NO_OUTLINES,
  type OutlineTarget,
  sameInteractionOutlines,
} from "../render-model/highlight-instances.js";
import {
  displayedPowerState,
  type PowerButtonAction,
  type PowerButtonContext,
  powerButtonAction,
  powerButtonAnnouncement,
  powerButtonOperation,
  powerButtonTooltipLine,
} from "../render-model/power-button.js";
import { hallCamera } from "../renderer/camera.js";
import type { Settings } from "../settings/settings.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  type HallCommand,
  isCodeBound,
  isZoomKey,
  type KeyInput,
  LOOK_OF_COMMAND,
  lookOf,
  MOVEMENT_OF_COMMAND,
  type Movement,
  matchKey,
  movementOf,
  TURN_OF_COMMAND,
  turnOf,
} from "./key-map.js";

// ---- The event source ---------------------------------------------------------------------------

/** A key event of the Hall_View focus region: the key-map fields, `repeat`, and the default. */
export interface InputKeyEvent extends KeyInput {
  readonly repeat: boolean;
  preventDefault(): void;
}

/** A pointer event on the canvas, with `x` and `y` in CSS pixels from its top-left corner. */
export interface InputPointerEvent {
  /** 0 for the primary button, 2 for the secondary (right) button. */
  readonly button: number;
  readonly x: number;
  readonly y: number;
  /** The horizontal movement since the last pointer event, in CSS pixels. */
  readonly movementX: number;
  /**
   * The vertical movement since the last pointer event, in CSS pixels, positive downward. In
   * Pointer_Look_Mode it tilts the view (bugfix `low-equipment-not-visible`).
   */
  readonly movementY: number;
  preventDefault(): void;
}

/** A wheel event on the canvas, with `x`/`y` in CSS pixels from its top-left corner. */
export interface InputWheelEvent {
  readonly deltaX: number;
  /** The vertical scroll, positive downward, which zooms (hall-polish Req 15.7); absent: 0. */
  readonly deltaY?: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly x: number;
  readonly y: number;
  preventDefault(): void;
}

/** The CSS-pixel height of one wheel "line" for DOM_DELTA_LINE (Req 5.2). */
export const WHEEL_LINE_PX = 16;

/**
 * The Scroll_Pixels of a wheel event: `deltaX` for DOM_DELTA_PIXEL (0) and any other mode,
 * `deltaX` × 16 for DOM_DELTA_LINE (1), and `deltaX` × the canvas width in CSS pixels for
 * DOM_DELTA_PAGE (2). 0 when `deltaX` is 0 or not finite (Req 5.2, 5.5).
 */
export function scrollPixels(deltaX: number, deltaMode: number, canvasWidth: number): number {
  if (!Number.isFinite(deltaX) || deltaX === 0) return 0;
  switch (deltaMode) {
    case 1:
      return deltaX * WHEEL_LINE_PX;
    case 2:
      return deltaX * (Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 0);
    default:
      return deltaX;
  }
}

/** What the controller hears from the event source. */
export interface InputHandlers {
  keyDown(event: InputKeyEvent): void;
  keyUp(event: InputKeyEvent): void;
  pointerDown(event: InputPointerEvent): void;
  pointerMove(event: InputPointerEvent): void;
  pointerUp(event: InputPointerEvent): void;
  /** The pointer left the canvas. */
  pointerLeave(): void;
  /** The context menu of the canvas, which the right button would open. */
  contextMenu(event: { preventDefault(): void }): void;
  /** A wheel event on the canvas; its `deltaX` turns the camera (Sideways_Scroll), `deltaY` zooms. */
  wheel(event: InputWheelEvent): void;
  /** Keyboard focus entered the Hall_View focus region. */
  focus(): void;
  /** Keyboard focus left the Hall_View focus region, or the window lost focus. */
  blur(): void;
}

/** The minimal event source; `listen` returns the function that removes the handlers. */
export interface InputEventSource {
  listen(handlers: InputHandlers): () => void;
}

/** The effects of the controller that need the DOM or other overlays. */
export interface InputEffects {
  /** Speaks the text through the Screen_Reader_Live_Region. */
  announce(text: string): void;
  /**
   * Puts DOM keyboard focus on the Hall_View target: the canvas for a panel or null, and the
   * button of the entry for a Component, Link, or control of the panel in Interactive_Mode.
   */
  focusHallTarget(target: HallFocusTarget | null): void;
  /** Moves DOM keyboard focus to the Overlay_Panels (Req 9.7). */
  focusOverlays(): void;
  /** Opens the Overview_Map (M). */
  openOverviewMap(): void;
  /**
   * Opens the Keyboard_Help and moves DOM keyboard focus to it (?; hall-polish Req 10.17). The
   * controller records the move into the Overlay_Panels first, so the Focus_Switch_Key returns
   * to the Hall_View target that had focus.
   */
  openKeyboardHelp(): void;
  /** Opens the Filter panel and moves DOM keyboard focus to it (I; hall-polish task 20.6). */
  openFilterPanel?(): void;
  /** Opens the Legend and moves DOM keyboard focus to it (L; hall-polish task 22.1). */
  openLegend?(): void;
  /** Opens the Settings_Panel and moves DOM keyboard focus to it (U; hall-polish task 32.1). */
  openSettingsPanel?(): void;
  /** Turns the sound on or off and stores the choice (V; hall-polish task 32.8; Req 22.2, 22.3). */
  toggleSound?(): void;
  /** Speaks the Position_Readout in the Screen_Reader_Live_Region (R; hall-polish Req 10.15). */
  announcePosition?(): void;
  /** Hides the Overlay_Panels, or shows them again (H; hall-polish Req 20.1, 20.2). */
  togglePanels?(): void;
  /** Whether the Overlay_Panels are hidden, so the Focus_Switch_Key shows them (Req 20.2). */
  panelsHidden?(): boolean;
  /**
   * Shows the hidden Overlay_Panels and moves DOM keyboard focus to them once they are drawn, for
   * the Focus_Switch_Key (Req 20.2).
   */
  showPanelsAndFocus?(): void;
  /** Enters or leaves full screen (F; hall-polish Req 20.3). */
  toggleFullScreen?(): void;
  /** Saves the current Hall_View frame as a PNG (P; hall-polish Req 20.4). */
  savePicture?(): void;
  /** Starts the Guided_Walk (G; hall-polish Req 20.5). */
  startGuidedWalk?(): void;
  /**
   * Shows the tooltip of the item under the pointer or, while the pointer points at nothing, of
   * the Hall_View target that has keyboard focus; null hides it (Req 3.11, 3.20, 3.21).
   */
  showTooltip(target: TooltipTarget | null): void;
  /**
   * Sets the Hover_Outline on the item under the pointer and the Focus_Outline on the Hall_View
   * target that has keyboard focus, the same targets as the tooltip's, for the highlight layer
   * to draw in the next frame (hall-polish Req 10.1, 10.2); called only when they changed.
   */
  showOutlines?(outlines: InteractionOutlines): void;
  /**
   * Shows the Landing_Mark at the floor point where the walk of a click would end, or hides it
   * with null (hall-polish Req 45.7); called only when it changed.
   */
  showLandingMark?(point: Vec2 | null): void;
}

/** The viewport size of the canvas, in CSS pixels. */
export interface Viewport {
  width: number;
  height: number;
}

/** The part of the `AppStore` that the controller uses. */
export type InputStore = Pick<
  AppStore,
  | "displayed"
  | "declarations"
  | "layersOn"
  | "selection"
  | "interactive"
  | "associations"
  | "selectItem"
  | "escape"
  | "clearSelection"
  | "enterInteractive"
  | "exitInteractive"
  | "recordFocusedEquipment"
>;

/** The part of the Navigation_Controller that the controller uses. */
export type InputNavigation = Pick<
  NavigationController,
  | "pose"
  | "geometry"
  | "moving"
  | "press"
  | "release"
  | "setRunning"
  | "releaseAll"
  | "pressLook"
  | "releaseLook"
  | "pressTurn"
  | "releaseTurn"
  | "turnBy"
  | "levelView"
  | "beginLook"
  | "endLook"
  | "look"
  | "goTo"
  | "faceRearPanel"
  | "faceOtherPanel"
  | "nextIssue"
  | "back"
  | "walkToFloorPoint"
  | "onPoseChange"
  | "fovY"
  | "pressZoom"
  | "releaseZoom"
  | "zoomByPixels"
  | "onFovChange"
  | "overheadView"
  | "toggleOverheadView"
>;

export interface InputControllerDeps {
  source: InputEventSource;
  store: InputStore;
  navigation: InputNavigation;
  settings: Pick<Settings, "get">;
  effects: InputEffects;
  viewport: () => Viewport;
  /** The animation frames on which the pointer's pick runs, at most once per frame. */
  frames: Pick<NavigationClock, "requestFrame" | "cancelFrame">;
  /** The focus model; a new one, with focus in the Hall_View, when absent. */
  focus?: FocusModel;
  /** The Power_Button presses (hall-polish Requirement 36); absent: no face carries one. */
  powerButton?: PowerButtonDeps;
}

/** What a press of the Power_Button reads and calls (hall-polish Requirement 36). */
export interface PowerButtonDeps {
  /** The appearances, which tell the faces that carry a Power_Button (`faceContentOf`). */
  registry: AppearanceRegistry;
  /** What `powerButtonAction` reads now, or null while no Operations are offered. */
  context(): PowerButtonContext | null;
  /**
   * The same request to the Operation_Service as the Front_Panel controls make
   * (`OperationsController.pick`), so Power_Off opens the Confirmation_Dialog (Req 36.16).
   */
  request(target: EntityKey, operation: OperationName): void;
  /**
   * A press taken under Req 36.3 to 36.5, before its request: the Hall_Renderer draws the press
   * form of the VM's cap (Req 36.8; `EquipmentLayerOptions.powerPress`); absent: none is drawn.
   */
  pressed?(target: EntityKey): void;
}

// ---- Pure decisions -----------------------------------------------------------------------------

/** The primary button: a press and release within this many CSS pixels is a click. */
export const CLICK_TOLERANCE_PX = 5;
/** The pointer button that holds Pointer_Look_Mode (design choice 12). */
export const LOOK_BUTTON = 2;
const PRIMARY_BUTTON = 0;

/**
 * The commands whose keys set Keyboard_Focus_Visible (hall-polish Req 43.1): Tab, Shift with Tab,
 * Enter, Space, and the face-the-other-panel key. The Focus_Switch_Key sets it only when it moves
 * keyboard focus into the Hall_View (`InputController.focusSwitch`).
 */
export const SETS_FOCUS_VISIBLE: ReadonlySet<HallCommand> = new Set<HallCommand>([
  "nextFocus",
  "previousFocus",
  "select",
  "toggleInteractive",
  "faceOtherPanel",
]);

/** What a key press does. `none` and `leave` keep the key's default action. */
export type KeyAction =
  | { kind: "none" }
  | { kind: "move"; movement: Movement }
  /** A held look key tilts the view (Page Up, Page Down). */
  | { kind: "look"; direction: LookDirection }
  /** A held Turn_Key turns the camera (Q and the Left arrow, E and the Right arrow). */
  | { kind: "turn"; direction: TurnDirection }
  /** Level the view (End). */
  | { kind: "levelView" }
  | { kind: "select"; key: ItemKey }
  | { kind: "enterInteractive"; panel: PanelFocus }
  | { kind: "exitInteractive" }
  | { kind: "escape" }
  | { kind: "clearSelection" }
  /** Focus moves to `target`; a panel target is also faced by the camera (Req 9.2). */
  | { kind: "focus"; target: HallFocusTarget }
  /** Tab past either end: focus leaves the canvas through the browser's default (Req 9.10). */
  | { kind: "leave" }
  /** Face the other panel; `swapInteractive` when the focused panel is in Interactive_Mode. */
  | { kind: "faceOtherPanel"; from: PanelFocus; swapInteractive: boolean }
  | { kind: "nextIssue" }
  | { kind: "overviewMap" }
  | { kind: "keyboardHelp" }
  /** Back to the most recent pose of the Viewpoint_History (hall-polish Req 15.12). */
  | { kind: "back" }
  /** The zoom key went down: narrow the field of view while held (hall-polish Req 15.6). */
  | { kind: "zoomHold" }
  /** Enter or leave the Overhead_View (O; hall-polish Req 15.1, 15.2). */
  | { kind: "overheadView" }
  /** Open the Filter panel (I; hall-polish task 20.6). */
  | { kind: "filterPanel" }
  /** Announce the Position_Readout (R; hall-polish Req 10.15). */
  | { kind: "positionReadout" }
  /** Open the Legend (L; hall-polish task 22.1). */
  | { kind: "legend" }
  /** Open the Settings_Panel (U; hall-polish task 32.1). */
  | { kind: "settingsPanel" }
  /** Turn the sound on or off (V; hall-polish task 32.8). */
  | { kind: "toggleSound" }
  /** The presentation aids (H, F, P; hall-polish task 22.7). */
  | { kind: "hidePanels" }
  | { kind: "fullScreen" }
  | { kind: "picture" }
  /** Start the Guided_Walk (G; hall-polish task 22.7). */
  | { kind: "guidedWalk" }
  | { kind: "focusSwitch" };

/** What `decideKey` reads. */
export interface KeyContext {
  state: DisplayedState | null;
  /** The Hall_View target that has keyboard focus, or null for the canvas alone. */
  current: HallFocusTarget | null;
  /** The panel in Interactive_Mode, as the store holds it. */
  interactive: StorePanel | null;
  /** The panel in Interactive_Mode with its tab order, for `tabInHall`. */
  tabPanel: HallTabPanel | null;
}

/** Whether the store's panel in Interactive_Mode is the panel. */
export function isInteractivePanel(interactive: StorePanel | null, panel: PanelRef): boolean {
  return (
    interactive !== null &&
    interactive.equipment === panel.entityKey &&
    interactive.face === panel.face
  );
}

/** The action of a Hall_View command in the context (see the file header). */
export function decideKey(command: HallCommand, ctx: KeyContext): KeyAction {
  const movement = MOVEMENT_OF_COMMAND[command];
  if (movement !== undefined) return { kind: "move", movement };
  const look = LOOK_OF_COMMAND[command];
  if (look !== undefined) return { kind: "look", direction: look };
  const turn = TURN_OF_COMMAND[command];
  if (turn !== undefined) return { kind: "turn", direction: turn };
  const { current, interactive } = ctx;
  switch (command) {
    case "levelView":
      return { kind: "levelView" };
    case "select":
      if (current === null || current.kind === "control") return { kind: "none" };
      return { kind: "select", key: current.kind === "panel" ? current.entityKey : current.key };
    case "toggleInteractive":
      // On an entry of the panel, Space is the button's own activation.
      if (current === null || current.kind !== "panel") return { kind: "none" };
      return isInteractivePanel(interactive, current)
        ? { kind: "exitInteractive" }
        : { kind: "enterInteractive", panel: current };
    case "escape":
      return { kind: "escape" };
    case "clearSelection":
      return { kind: "clearSelection" };
    case "nextFocus":
    case "previousFocus": {
      if (ctx.state === null) return { kind: "leave" };
      const result = tabInHall(ctx.state, current, ctx.tabPanel, command === "previousFocus");
      return result.kind === "leave" ? result : { kind: "focus", target: result.target };
    }
    case "faceOtherPanel": {
      if (current === null) return { kind: "none" };
      const from = panelOf(current);
      return {
        kind: "faceOtherPanel",
        from,
        swapInteractive: isInteractivePanel(interactive, from),
      };
    }
    case "nextIssue":
      return { kind: "nextIssue" };
    case "overviewMap":
      return { kind: "overviewMap" };
    case "keyboardHelp":
      return { kind: "keyboardHelp" };
    case "back":
      return { kind: "back" };
    case "zoomHold":
      return { kind: "zoomHold" };
    case "overheadView":
      return { kind: "overheadView" };
    case "filterPanel":
      return { kind: "filterPanel" };
    case "positionReadout":
      return { kind: "positionReadout" };
    case "legend":
      return { kind: "legend" };
    case "settingsPanel":
      return { kind: "settingsPanel" };
    case "toggleSound":
      return { kind: "toggleSound" };
    case "hidePanels":
      return { kind: "hidePanels" };
    case "fullScreen":
      return { kind: "fullScreen" };
    case "picture":
      return { kind: "picture" };
    case "guidedWalk":
      return { kind: "guidedWalk" };
    case "focusSwitch":
      return { kind: "focusSwitch" };
    default:
      return { kind: "none" };
  }
}

/** Whether the action takes the key from its default action. */
export function isHandled(action: KeyAction): boolean {
  return action.kind !== "none" && action.kind !== "leave";
}

/**
 * Whether a key repeat of the action is applied: walking, tilting, and turning (whose held state
 * ignores the repeats) and Tab. Other repeats are still taken from their default action.
 */
export function repeats(action: KeyAction): boolean {
  return (
    action.kind === "move" ||
    action.kind === "look" ||
    action.kind === "turn" ||
    action.kind === "focus"
  );
}

/** What a primary click does: the new Selected_Item, the focused panel, and Interactive_Mode. */
export interface PointerDecision {
  select: ItemKey;
  /** The panel that was hit, which takes keyboard focus; absent for a Link. */
  focus?: PanelFocus;
  /** The panel to put in Interactive_Mode: the hit panel within Interaction_Distance (Req 4.1). */
  interactive?: PanelFocus;
}

/** The decision for a pointer pick, or undefined when the pointer picked nothing. */
export function decidePointer(hit: PickHit | undefined): PointerDecision | undefined {
  if (hit === undefined) return undefined;
  if (hit.kind === "link") return { select: hit.linkKey };
  const panel: PanelFocus = { kind: "panel", entityKey: hit.entityKey, face: hit.face };
  const select = hit.kind === "component" ? hit.componentKey : hit.entityKey;
  return hit.withinInteractionDistance
    ? { select, focus: panel, interactive: panel }
    : { select, focus: panel };
}

/** The Equipment item (by its entity), Component, or Link that a pick hit. */
export function hitKey(hit: PickHit): ItemKey {
  switch (hit.kind) {
    case "link":
      return hit.linkKey;
    case "component":
      return hit.componentKey;
    case "equipment":
      return hit.entityKey;
  }
}

/**
 * The Hover_Outline target of a pick: the Equipment item with the face under the pointer, or the
 * Component or Link.
 */
export function hitOutline(hit: PickHit): OutlineTarget {
  switch (hit.kind) {
    case "link":
      return { key: hit.linkKey };
    case "component":
      return { key: hit.componentKey };
    case "equipment":
      return { key: hit.entityKey, face: hit.face };
  }
}

/**
 * The Focus_Outline target of a Hall_View focus target: the focused panel's Equipment face, or the
 * focused Component or Link; null for a control of the panel, which is none of them (Req 10.2).
 */
export function focusOutline(target: HallFocusTarget): OutlineTarget | null {
  switch (target.kind) {
    case "panel":
      return { key: target.entityKey, face: target.face };
    case "component":
    case "link":
      return { key: target.key };
    case "control":
      return null;
  }
}

/** The item whose tooltip a Hall_View focus target shows; null for a control of the panel. */
export function focusTooltipKey(target: HallFocusTarget): ItemKey | null {
  switch (target.kind) {
    case "panel":
      return target.entityKey;
    case "component":
    case "link":
      return target.key;
    case "control":
      return null;
  }
}

/**
 * The viewport pixel of a world point in front of the camera, moved onto the nearest edge of the
 * viewport where it lies outside, or null for a point behind the camera. A focused panel can lie
 * outside the view, for example below a level camera or above one pitched down, and its tooltip
 * still shows.
 */
export function screenPointOf(viewProjection: Mat4, point: Vec3, viewport: Viewport): Pixel | null {
  const clip = transformPoint4(viewProjection, point);
  if (!(clip.w > MIN_PROJECTED_W)) return null;
  const nx = Math.min(1, Math.max(-1, clip.x / clip.w));
  const ny = Math.min(1, Math.max(-1, clip.y / clip.w));
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
  return { x: ((nx + 1) / 2) * viewport.width, y: ((1 - ny) / 2) * viewport.height };
}

/**
 * Whether the camera at `position` stands beyond Interaction_Distance from the panel, so the
 * panel leaves Interactive_Mode (Req 4.7). False when the geometry does not place the Equipment.
 */
export function leavesInteraction(
  geometry: HallGeometry,
  position: Vec3,
  panel: StorePanel,
): boolean {
  const placed = geometry.equipment.get(panel.equipment);
  if (placed === undefined) return false;
  const face = panel.face === "front" ? placed.frontFace : placed.rearFace;
  return distanceToPlaneRect(position, face) > INTERACTION_DISTANCE;
}

/** Whether a primary press at `down` and its release at `up` form a click. */
export function isClick(down: { x: number; y: number }, up: { x: number; y: number }): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) <= CLICK_TOLERANCE_PX;
}

/** The camera's forward, right, and up axes (see `draw-set.ts`, `Camera`). */
function cameraAxes(pose: Pose): ViewBasis {
  return viewBasis(pose.heading, pose.pitch);
}

/**
 * The ray from the camera's eye through the viewport pixel (`x`, `y`), in CSS pixels from the
 * top-left corner of a viewport `width` by `height`, for the draw-set camera.
 */
export function pointerRay(camera: Camera, x: number, y: number, viewport: Viewport): Ray {
  const { forward, right, up } = cameraAxes(camera.pose);
  const width = viewport.width > 0 ? viewport.width : 1;
  const height = viewport.height > 0 ? viewport.height : 1;
  const nx = (2 * x) / width - 1;
  const ny = 1 - (2 * y) / height;
  const tan = Math.tan(camera.fovY / 2);
  const direction = add3(
    forward,
    add3(scale3(right, nx * tan * camera.aspect), scale3(up, ny * tan)),
  );
  return { origin: camera.pose.position, direction: normalize3(direction) };
}

/**
 * The view-projection of the draw-set camera, as three.js builds it for the same camera
 * (`projectionMatrix` times `matrixWorldInverse`), so clip-space w is the view depth.
 */
export function cameraViewProjection(camera: Camera): Mat4 {
  const eye = camera.pose.position;
  const { forward, right } = cameraAxes(camera.pose);
  const back = sub3(vec3(0, 0, 0), forward);
  // right × forward: the camera's up for any pitch, computed as before the pitch was added.
  const up = cross3(back, right);
  // biome-ignore format: column-major
  const view = [
    right.x, up.x, back.x, 0,
    right.y, up.y, back.y, 0,
    right.z, up.z, back.z, 0,
    -dot3(right, eye), -dot3(up, eye), -dot3(back, eye), 1,
  ];
  const { near, far } = camera;
  const f = 1 / Math.tan(camera.fovY / 2);
  // biome-ignore format: column-major
  const projection = [
    f / camera.aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ];
  const out: number[] = [];
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (projection[k * 4 + r] ?? 0) * (view[c * 4 + k] ?? 0);
      out.push(sum);
    }
  }
  return out as unknown as Mat4;
}

// ---- The shell ----------------------------------------------------------------------------------

/** The input controller; see the file header. */
export class InputController {
  readonly #deps: InputControllerDeps;
  readonly #focus: FocusModel;
  readonly #unlisten: () => void;
  readonly #unpose: () => void;
  readonly #unfov: () => void;
  /** The tab order that the panel in Interactive_Mode reported (`InteractivePanel.onTabOrder`). */
  #reported: HallTabPanel | null = null;
  #down: { x: number; y: number } | null = null;
  /** The last pointer position over the canvas; null once the pointer left it. */
  #pointer: { x: number; y: number } | null = null;
  /** Whether the right button holds Pointer_Look_Mode. */
  #looking = false;
  /** The pending frame of the pointer's pick, or null. */
  #hoverFrame: unknown = null;
  /** The tooltip of the item under the pointer, as of the last pick. */
  #hovered: TooltipTarget | null = null;
  /** The Hall_View target that has keyboard focus, for its tooltip; null outside the Hall_View. */
  #focusTip: HallFocusTarget | null = null;
  /** The tooltip last reported through `showTooltip`. */
  #shownTip: TooltipTarget | null = null;
  /** The Hover_Outline target of the item under the pointer, as of the last pick. */
  #hoverOutline: OutlineTarget | null = null;
  /** The outlines last reported through `showOutlines`. */
  #shownOutlines: InteractionOutlines = NO_OUTLINES;
  /** Keyboard_Focus_Visible (hall-polish Req 43.1): set by the keys of `SETS_FOCUS_VISIBLE`. */
  #keyboardFocusVisible = false;
  /** The Landing_Mark point as of the last pick: where a click at the pointer would end. */
  #landing: Vec2 | null = null;
  /** The Landing_Mark point last reported through `showLandingMark`. */
  #shownLanding: Vec2 | null = null;
  #disposed = false;

  constructor(deps: InputControllerDeps) {
    this.#deps = deps;
    this.#focus = deps.focus ?? new FocusModel("hall");
    this.#unlisten = deps.source.listen({
      keyDown: (event) => this.#keyDown(event),
      keyUp: (event) => this.#keyUp(event),
      pointerDown: (event) => this.#pointerDown(event),
      pointerMove: (event) => this.#pointerMove(event),
      pointerUp: (event) => this.#pointerUp(event),
      pointerLeave: () => this.#pointerLeave(),
      contextMenu: (event) => event.preventDefault(),
      wheel: (event) => this.#wheel(event),
      focus: () => this.#focus.focusHall(null),
      blur: () => this.#blur(),
    });
    this.#unpose = deps.navigation.onPoseChange((pose) => this.#poseChanged(pose));
    // A zoom change moves what lies under the pointer and where the focused item shows (Req 15.8).
    this.#unfov = deps.navigation.onFovChange(() => {
      this.#scheduleHover();
      this.#reportTooltip();
    });
  }

  /** The focus model of the Hall_View and the Overlay_Panels. */
  get focus(): FocusModel {
    return this.#focus;
  }

  /** The Hall_View target that has keyboard focus, or null; see `#current`. */
  get focusTarget(): HallFocusTarget | null {
    const state = this.#deps.store.displayed.peek();
    return state === null ? null : this.#current(state);
  }

  /**
   * The Focus_Switch_Key, from the Hall_View or from the Overlay_Panels' own key handling
   * (`isFocusSwitchKey`): to the Overlay_Panels (Req 9.7), or back to the Hall_View target that
   * last had focus where it is still shown (Req 9.8).
   */
  focusSwitch(): void {
    const { effects } = this.#deps;
    // While the Overlay_Panels are hidden, the key shows them and moves focus to them (hall-polish
    // Req 20.2), from either region; the last Hall_View target is kept for the way back.
    if (effects.panelsHidden?.() === true && effects.showPanelsAndFocus !== undefined) {
      this.overlaysFocused();
      effects.showPanelsAndFocus();
      return;
    }
    const state = this.#deps.store.displayed.peek();
    const tabPanel = state === null ? null : this.#tabPanel(state);
    const result = this.#focus.switchFocus(
      (target) => state !== null && isHallTargetShown(state, target, tabPanel),
    );
    if (result.region === "overlays") {
      this.#setFocusTip(null);
      this.#deps.effects.focusOverlays();
      return;
    }
    this.#deps.effects.focusHallTarget(result.target);
    // The Focus_Switch_Key into the Hall_View sets Keyboard_Focus_Visible (hall-polish Req 43.1).
    this.#keyboardFocusVisible = true;
    this.#setFocusTip(result.target);
    if (result.target !== null) this.#announceFocus(result.target);
  }

  /** Focus moved into the Overlay_Panels by other means than the Focus_Switch_Key. */
  overlaysFocused(): void {
    this.#focus.focusOverlays();
    this.#setFocusTip(null);
  }

  /** `InteractivePanel.onFocusTarget`: focus moved onto an entry of the panel (Req 9.15, 9.16). */
  panelFocused(target: PanelEntryFocus): void {
    this.#focus.focusHall(target);
    this.#setFocusTip(target);
    this.#announceFocus(target);
  }

  /** `InteractivePanel.onTabOrder`: the panel's tab order changed, or the panel closed. */
  panelTabOrder(panel: HallTabPanel | null): void {
    this.#reported = panel;
  }

  /**
   * A press of the VM's Power_Button within Interaction_Distance, by the pointer or by Enter on
   * the Power_Button control of the Front_Panel (hall-polish Req 36.3 to 36.5, 36.10): Power_On
   * is requested, Power_Off goes to the Confirmation_Dialog, both by the same request as the
   * Front_Panel controls, or the Front_Panel enters Interactive_Mode. The Selected_Item stays
   * (Req 36.7), and the action taken is announced (Req 36.11). Returns the action, or undefined
   * where the press does nothing of these, so a pointer press counts as a press on the face.
   */
  pressPowerButton(vmKey: EntityKey): Exclude<PowerButtonAction, "select"> | undefined {
    const { store, navigation, effects, powerButton } = this.#deps;
    const state = store.displayed.peek();
    const context = powerButton?.context() ?? null;
    if (powerButton === undefined || state === null || context === null) return undefined;
    const action = powerButtonAction(state, vmKey, context, true);
    if (action === "select") return undefined;
    powerButton.pressed?.(vmKey);
    const operation = powerButtonOperation(action);
    if (operation !== undefined) {
      powerButton.request(vmKey, operation);
    } else if (!navigation.overheadView) {
      store.enterInteractive(vmKey, "front");
    }
    const text = powerButtonAnnouncement(action, itemName(state, vmKey));
    if (text !== undefined) effects.announce(text);
    return action;
  }

  /** The action line of the VM_Server's tooltip on the Power_Button's pick target (Req 36.9). */
  #powerButtonLine(hit: PickHit): string | undefined {
    if (hit.kind !== "equipment" || hit.powerButton !== true) return undefined;
    const state = this.#deps.store.displayed.peek();
    const context = this.#deps.powerButton?.context() ?? null;
    if (state === null || context === null) return undefined;
    const within = hit.withinInteractionDistance && !this.#deps.navigation.overheadView;
    const action = powerButtonAction(state, hit.entityKey, context, within);
    return powerButtonTooltipLine(
      action,
      itemName(state, hit.entityKey),
      displayedPowerState(state, hit.entityKey, context.pending),
      state.entities.get(hit.entityKey)?.fields.cpuUtilization,
    );
  }

  /** Removes the event handlers and the pose listener. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unlisten();
    this.#unpose();
    this.#unfov();
    if (this.#hoverFrame !== null) this.#deps.frames.cancelFrame(this.#hoverFrame);
    this.#hoverFrame = null;
    this.#deps.navigation.releaseAll();
    this.#deps.navigation.endLook();
  }

  // ---- Keys -------------------------------------------------------------------------------------

  #keyDown(event: InputKeyEvent): void {
    // Shift with a movement key runs (hall-polish Req 15.9): every key event reports Shift's state,
    // including the press and release of Shift itself, which start no command.
    this.#deps.navigation.setRunning(event.shiftKey);
    const command = matchKey(event, this.#deps.settings.get().focusSwitchKey);
    if (command === undefined) return;
    // Tab, Shift with Tab, Enter, Space, and the comma set Keyboard_Focus_Visible, also where the
    // key keeps its default action, such as Enter on a button of the panel (hall-polish Req
    // 43.1); the Focus_Switch_Key sets it in `focusSwitch` when it moves focus into the Hall_View.
    if (SETS_FOCUS_VISIBLE.has(command)) this.#setKeyboardFocusVisible(true);
    const state = this.#deps.store.displayed.peek();
    const action = decideKey(command, {
      state,
      current: state === null ? null : this.#current(state),
      interactive: this.#deps.store.interactive.peek(),
      tabPanel: state === null ? null : this.#tabPanel(state),
    });
    if (!isHandled(action)) return;
    event.preventDefault();
    // A held key repeats only walking, tilting, and turning (ignored by `press`, `pressLook`, and
    // `pressTurn`) and Tab.
    if (event.repeat && !repeats(action)) return;
    this.#apply(action);
  }

  #keyUp(event: InputKeyEvent): void {
    this.#deps.navigation.setRunning(event.shiftKey);
    // Code bindings win (`matchKey`): a code-bound key released its movement or turn only, and
    // its `key` is not read for a look release.
    if (isCodeBound(event)) {
      const movement = movementOf(event);
      if (movement !== undefined) this.#deps.navigation.release(movement);
      const turn = turnOf(event);
      if (turn !== undefined) this.#deps.navigation.releaseTurn(turn);
      return;
    }
    const look = lookOf(event);
    if (look !== undefined) this.#deps.navigation.releaseLook(look);
    if (isZoomKey(event)) this.#deps.navigation.releaseZoom();
  }

  #apply(action: KeyAction): void {
    const { store, navigation, effects } = this.#deps;
    switch (action.kind) {
      case "move":
        navigation.press(action.movement);
        return;
      case "look":
        navigation.pressLook(action.direction);
        return;
      case "turn":
        navigation.pressTurn(action.direction);
        return;
      case "levelView":
        navigation.levelView();
        return;
      case "select":
        this.#select(action.key);
        return;
      case "enterInteractive":
        this.#enterInteractive(action.panel);
        return;
      case "exitInteractive":
        store.exitInteractive();
        return;
      case "escape": {
        const panel = store.interactive.peek();
        store.escape();
        if (panel !== null) this.#afterExit(panel);
        return;
      }
      case "clearSelection":
        store.clearSelection();
        return;
      case "focus":
        if (action.target.kind === "panel") this.#facePanel(action.target);
        this.#moveFocus(action.target);
        return;
      case "faceOtherPanel":
        this.#faceOther(action.from, action.swapInteractive);
        return;
      case "nextIssue": {
        const target = navigation.nextIssue();
        if (target !== undefined) {
          this.#moveFocus({ kind: "panel", entityKey: target.entityKey, face: target.face });
        }
        return;
      }
      case "overviewMap":
        effects.openOverviewMap();
        return;
      case "keyboardHelp":
        this.overlaysFocused();
        effects.openKeyboardHelp();
        return;
      case "filterPanel":
        if (effects.openFilterPanel === undefined) return;
        this.overlaysFocused();
        effects.openFilterPanel();
        return;
      case "legend":
        if (effects.openLegend === undefined) return;
        this.overlaysFocused();
        effects.openLegend();
        return;
      case "settingsPanel":
        if (effects.openSettingsPanel === undefined) return;
        this.overlaysFocused();
        effects.openSettingsPanel();
        return;
      case "toggleSound":
        // Keyboard focus stays where it is; the key press itself lets the browser start the sound.
        effects.toggleSound?.();
        return;
      case "positionReadout":
        // Keyboard focus stays where it is; the live region speaks (hall-polish Req 10.15).
        effects.announcePosition?.();
        return;
      case "hidePanels":
        effects.togglePanels?.();
        return;
      case "fullScreen":
        effects.toggleFullScreen?.();
        return;
      case "picture":
        effects.savePicture?.();
        return;
      case "guidedWalk":
        effects.startGuidedWalk?.();
        return;
      case "back":
        navigation.back();
        return;
      case "zoomHold":
        navigation.pressZoom();
        return;
      case "overheadView": {
        // No panel stays in Interactive_Mode in the Overhead_View (Req 15.5).
        const panel = store.interactive.peek();
        if (!navigation.overheadView && panel !== null) {
          store.exitInteractive();
          this.#afterExit(panel);
        }
        navigation.toggleOverheadView();
        return;
      }
      case "focusSwitch":
        this.focusSwitch();
        return;
      case "none":
      case "leave":
        return;
    }
  }

  /** Space on a panel: faced from within Interaction_Distance first when needed (Req 4.1). */
  #enterInteractive(panel: PanelFocus): void {
    const geometry = this.#deps.navigation.geometry;
    // No panel enters Interactive_Mode in the Overhead_View (hall-polish Req 15.5).
    if (geometry === null || this.#deps.navigation.overheadView) return;
    const ref: StorePanel = { equipment: panel.entityKey, face: panel.face };
    if (leavesInteraction(geometry, this.#deps.navigation.pose.position, ref)) {
      if (!this.#facePanel(panel)) return;
    }
    this.#deps.store.enterInteractive(panel.entityKey, panel.face);
  }

  /** The comma (Req 9.12, 9.13): face the other panel, which takes focus and Interactive_Mode. */
  #faceOther(from: PanelFocus, swapInteractive: boolean): void {
    const face = this.#deps.navigation.faceOtherPanel(from.entityKey, from.face);
    if (face === undefined) return;
    const target = otherPanel(from);
    if (swapInteractive && !this.#deps.navigation.overheadView) {
      this.#deps.store.enterInteractive(target.entityKey, target.face);
    }
    this.#moveFocus(target);
  }

  // ---- Pointer ----------------------------------------------------------------------------------

  #pointerDown(event: InputPointerEvent): void {
    // A press of any pointer button over the Hall_View clears Keyboard_Focus_Visible, so a click
    // moves keyboard focus to the face without its Focus_Outline (hall-polish Req 43.1, 43.4).
    this.#setKeyboardFocusVisible(false);
    if (event.button === LOOK_BUTTON) {
      event.preventDefault();
      this.#deps.navigation.beginLook();
      this.#looking = true;
      this.#hovered = null;
      this.#hoverOutline = null;
      this.#landing = null;
      this.#reportTooltip();
    } else if (event.button === PRIMARY_BUTTON) {
      this.#down = { x: event.x, y: event.y };
      // No Landing_Mark while a button is held (Req 45.7).
      this.#landing = null;
      this.#reportLanding();
    }
  }

  /**
   * Turns and tilts the camera in Pointer_Look_Mode; otherwise picks the hovered item on the next
   * frame.
   */
  #pointerMove(event: InputPointerEvent): void {
    this.#deps.navigation.look(event.movementX, event.movementY);
    this.#pointer = { x: event.x, y: event.y };
    if (!this.#looking) this.#scheduleHover();
  }

  /**
   * A Sideways_Scroll turns the camera by `lookRadiansPerPixel` of the look sensitivity, read at
   * each wheel, per Scroll_Pixel of `deltaX` (hall-polish Req 17.8), positive to the right; its `deltaY` zooms (hall-polish Req 15.7). A pinch (`ctrlKey`) and a
   * wheel that neither turns nor zooms keep their default (Req 5.1-5.7). The pose listener then runs the hover pick at the wheel
   * position on the next frame (Req 8.1, 8.2).
   */
  #wheel(event: InputWheelEvent): void {
    if (event.ctrlKey) return;
    const viewport = this.#deps.viewport();
    const px = scrollPixels(event.deltaX, event.deltaMode, viewport.width);
    // The vertical scroll zooms; a page is the canvas height (hall-polish Req 15.7).
    const zoomPx = scrollPixels(event.deltaY ?? 0, event.deltaMode, viewport.height);
    if (px === 0 && zoomPx === 0) return;
    event.preventDefault();
    this.#pointer = { x: event.x, y: event.y };
    if (px !== 0) {
      const perPixel = lookRadiansPerPixel(this.#deps.settings.get().lookSensitivity);
      this.#deps.navigation.turnBy(-px * perPixel);
    }
    if (zoomPx !== 0) this.#deps.navigation.zoomByPixels(zoomPx);
  }

  #pointerLeave(): void {
    this.#pointer = null;
    this.#hovered = null;
    this.#hoverOutline = null;
    this.#landing = null;
    this.#reportTooltip();
  }

  #pointerUp(event: InputPointerEvent): void {
    if (event.button === LOOK_BUTTON) {
      this.#deps.navigation.endLook();
      this.#looking = false;
      this.#pointer = { x: event.x, y: event.y };
      this.#scheduleHover();
      return;
    }
    if (event.button !== PRIMARY_BUTTON) return;
    const down = this.#down;
    this.#down = null;
    // With the button released, the Landing_Mark may show again at the pointer (Req 45.7).
    this.#pointer = { x: event.x, y: event.y };
    this.#scheduleHover();
    if (down === null || !isClick(down, event)) return;
    this.#click(event.x, event.y);
  }

  /**
   * Where the walk of a click on the floor hit would end (`clickLandingPoint`), or undefined where
   * the click walks nowhere: beyond CLICK_REACH of the camera's floor position (Req 45.2, 45.4).
   */
  #landingOf(hit: PointerPick | undefined): Vec2 | undefined {
    const geometry = this.#deps.navigation.geometry;
    if (hit?.kind !== "floor" || geometry === null) return undefined;
    return clickLandingPoint(
      geometry,
      { x: hit.point.x, z: hit.point.z },
      toFloor(this.#deps.navigation.pose.position),
    );
  }

  /**
   * The Hall_Item that the pointer at (`x`, `y`) picks in the current draw set or, where it picks
   * none, the floor point of the Walkable_Area under it (`pickPointer`; task 8.3).
   */
  #pointerPick(x: number, y: number): PointerPick | undefined {
    const { store, navigation } = this.#deps;
    const geometry = navigation.geometry;
    const state = store.displayed.peek();
    if (geometry === null || state === null) return undefined;
    const viewport = this.#deps.viewport();
    const camera = this.#camera(geometry, viewport);
    const items = drawnItems(state, geometry, camera, this.#renderSettings());
    const powerButton = this.#deps.powerButton;
    const drawn =
      powerButton === undefined
        ? items
        : {
            ...items,
            hasPowerButton: (key: EntityKey) => {
              const placed = geometry.equipment.get(key);
              return (
                placed !== undefined &&
                faceContentOf(
                  placed.equipmentKind,
                  store.declarations.peek(),
                  powerButton.registry,
                ).powerFaces.includes("front")
              );
            },
          };
    return pickPointer(
      geometry,
      state,
      pointerRay(camera, x, y, viewport),
      camera.pose.position,
      drawn,
      {
        viewProjection: cameraViewProjection(camera),
        width: viewport.width,
        height: viewport.height,
      },
    );
  }

  /**
   * A primary click: picks, selects, and enters Interactive_Mode (Req 4.1, 5.1, 5.18, 5.19). A
   * click on a floor point of the Walkable_Area under which no Hall_Item lies walks the camera
   * there instead, with the selection kept (hall-polish Requirement 15, criterion 10).
   */
  #click(x: number, y: number): void {
    const { store, navigation } = this.#deps;
    const hit = this.#pointerPick(x, y);
    if (hit?.kind === "floor") {
      // In the Overhead_View the click centres the view on the point (Req 15.3); elsewhere it
      // walks to the landing pose within CLICK_REACH, or nowhere, recording no pose (Req 45.2-45.6).
      if (navigation.overheadView) {
        navigation.walkToFloorPoint({ x: hit.point.x, z: hit.point.z });
        return;
      }
      const landing = this.#landingOf(hit);
      if (landing !== undefined) navigation.walkToFloorPoint(landing);
      return;
    }
    // A press on the Power_Button within Interaction_Distance acts on the VM and keeps the
    // Selected_Item (hall-polish Req 36.3 to 36.5, 36.7); beyond it, or in the Overhead_View,
    // where no panel enters Interactive_Mode, it is a press on the face (Req 36.6).
    if (
      hit?.kind === "equipment" &&
      hit.powerButton === true &&
      hit.withinInteractionDistance &&
      !navigation.overheadView
    ) {
      const panel: PanelFocus = { kind: "panel", entityKey: hit.entityKey, face: "front" };
      this.#focus.focusHall(panel);
      this.#setFocusTip(panel);
      store.recordFocusedEquipment(hit.entityKey);
      if (this.pressPowerButton(hit.entityKey) !== undefined) return;
    }
    const decision = decidePointer(hit);
    if (decision === undefined) return;
    if (decision.focus !== undefined) {
      this.#focus.focusHall(decision.focus);
      this.#setFocusTip(decision.focus);
      store.recordFocusedEquipment(decision.focus.entityKey);
    }
    // In the Overhead_View a click still selects, and no panel enters Interactive_Mode (Req 15.5).
    if (decision.interactive !== undefined && !navigation.overheadView) {
      store.enterInteractive(decision.interactive.entityKey, decision.interactive.face);
    }
    this.#select(decision.select);
  }

  #blur(): void {
    this.#deps.navigation.releaseAll();
    this.#deps.navigation.endLook();
    this.#looking = false;
    this.#down = null;
    this.#setFocusTip(null);
  }

  // ---- Tooltip ----------------------------------------------------------------------------------

  /** Requests the pointer's pick on the next frame, unless one is pending (one pick per frame). */
  #scheduleHover(): void {
    if (this.#disposed || this.#hoverFrame !== null || this.#pointer === null) return;
    this.#hoverFrame = this.#deps.frames.requestFrame(() => {
      this.#hoverFrame = null;
      this.#hover();
    });
  }

  /** The pick of the frame: the item under the pointer, at the pointer. */
  #hover(): void {
    const pointer = this.#pointer;
    const picked =
      pointer === null || this.#looking ? undefined : this.#pointerPick(pointer.x, pointer.y);
    const hit = picked === undefined || picked.kind === "floor" ? undefined : picked;
    const actionLine = hit === undefined ? undefined : this.#powerButtonLine(hit);
    this.#hovered =
      hit === undefined || pointer === null
        ? null
        : {
            key: hitKey(hit),
            at: { ...pointer },
            ...(actionLine === undefined ? {} : { actionLine }),
          };
    this.#hoverOutline = hit === undefined || pointer === null ? null : hitOutline(hit);
    // The Landing_Mark: where a click here would walk, while no button is held and outside the
    // Overhead_View, whose click centres the view instead of walking (Req 45.7).
    this.#landing =
      this.#down === null && !this.#deps.navigation.overheadView
        ? (this.#landingOf(picked) ?? null)
        : null;
    this.#reportTooltip();
  }

  /** Reports the Landing_Mark point; only when it changed. */
  #reportLanding(): void {
    const show = this.#deps.effects.showLandingMark;
    if (show === undefined || this.#disposed) return;
    const next = this.#landing;
    const shown = this.#shownLanding;
    if (
      next === shown ||
      (next !== null && shown !== null && next.x === shown.x && next.z === shown.z)
    ) {
      return;
    }
    this.#shownLanding = next;
    show(next);
  }

  #setKeyboardFocusVisible(visible: boolean): void {
    if (this.#keyboardFocusVisible === visible) return;
    this.#keyboardFocusVisible = visible;
    this.#reportOutlines();
  }

  #setFocusTip(target: HallFocusTarget | null): void {
    this.#focusTip = target;
    this.#reportTooltip();
  }

  /**
   * The tooltip of the focused target: its item at the projected position of the Component (for
   * a Link, of the Component it follows on the panel), else of the panel's face, held on the
   * screen (`screenPointOf`); null for a control, without a drawn hall, or while that position
   * lies behind the camera.
   */
  #focusTooltip(): TooltipTarget | null {
    const target = this.#focusTip;
    if (target === null) return null;
    const key = focusTooltipKey(target);
    const geometry = this.#deps.navigation.geometry;
    const state = this.#deps.store.displayed.peek();
    if (key === null || geometry === null || state === null) return null;
    const placed = geometry.equipment.get(target.entityKey);
    const component =
      target.kind === "component" ? target.key : target.kind === "link" ? target.after : undefined;
    const point =
      (component === undefined ? undefined : componentPosition(geometry, state, component)) ??
      (target.face === "front" ? placed?.frontFace : placed?.rearFace)?.center;
    if (point === undefined) return null;
    const viewport = this.#deps.viewport();
    const camera = this.#camera(geometry, viewport);
    const at = screenPointOf(cameraViewProjection(camera), point, viewport);
    return at === null ? null : { key, at };
  }

  /**
   * Reports the Hover_Outline and the Focus_Outline: on the item under the pointer and on the
   * Hall_View target that has keyboard focus, both at once where both exist; only when changed.
   */
  #reportOutlines(): void {
    const show = this.#deps.effects.showOutlines;
    if (show === undefined) return;
    const hover = this.#hoverOutline;
    const focus = this.#focusTip === null ? null : focusOutline(this.#focusTip);
    const keyboardFocusVisible = this.#keyboardFocusVisible;
    const next: InteractionOutlines =
      hover === null && focus === null && !keyboardFocusVisible
        ? NO_OUTLINES
        : { hover, focus, keyboardFocusVisible };
    if (sameInteractionOutlines(next, this.#shownOutlines)) return;
    this.#shownOutlines = next;
    show(next);
  }

  /** Reports the tooltip: the hovered item's, else the focused target's; only when it changed. */
  #reportTooltip(): void {
    if (this.#disposed) return;
    this.#reportOutlines();
    this.#reportLanding();
    const next = this.#hovered ?? this.#focusTooltip();
    const shown = this.#shownTip;
    if (
      next === shown ||
      (next !== null &&
        shown !== null &&
        next.key === shown.key &&
        next.actionLine === shown.actionLine &&
        next.at.x === shown.at.x &&
        next.at.y === shown.at.y)
    ) {
      return;
    }
    this.#shownTip = next;
    this.#deps.effects.showTooltip(next);
  }

  // ---- Pose -------------------------------------------------------------------------------------

  /** Leaves Interactive_Mode once the camera rests beyond Interaction_Distance (Req 4.7). */
  #poseChanged(pose: Pose): void {
    // The camera moved: the item under a resting pointer and the focused item's position change.
    this.#scheduleHover();
    this.#reportTooltip();
    const { store, navigation } = this.#deps;
    const panel = store.interactive.peek();
    const geometry = navigation.geometry;
    if (panel === null || geometry === null || navigation.moving) return;
    if (!leavesInteraction(geometry, pose.position, panel)) return;
    store.exitInteractive();
    this.#afterExit(panel);
  }

  // ---- Helpers ----------------------------------------------------------------------------------

  /**
   * The Hall_View target that has focus: the last target where it is still shown, else its panel
   * where that is shown, else null.
   */
  #current(state: DisplayedState): HallFocusTarget | null {
    const last = this.#focus.lastHallTarget;
    if (last === null) return null;
    const tabPanel = this.#tabPanel(state);
    if (isHallTargetShown(state, last, tabPanel)) return last;
    const panel = panelOf(last);
    return isHallTargetShown(state, panel, tabPanel) ? panel : null;
  }

  /**
   * The panel in Interactive_Mode with its tab order: the order the panel reported, or, before it
   * reports one, the order of `panel-model.ts` with View_Details closed.
   */
  #tabPanel(state: DisplayedState): HallTabPanel | null {
    const { store } = this.#deps;
    const panel = store.interactive.peek();
    if (panel === null) return null;
    const ref: PanelRef = { entityKey: panel.equipment, face: panel.face };
    const reported = this.#reported;
    if (
      reported !== null &&
      reported.panel.entityKey === ref.entityKey &&
      reported.panel.face === ref.face
    ) {
      return reported;
    }
    const model = interactivePanelModel(
      state,
      panel,
      store.selection.peek(),
      false,
      store.declarations.peek(),
    );
    if (model === undefined) return { panel: ref, order: [] };
    const geometry = this.#deps.navigation.geometry;
    const links =
      geometry === null
        ? new Map()
        : drawnItems(
            state,
            geometry,
            this.#camera(geometry, this.#deps.viewport()),
            this.#renderSettings(),
          ).links;
    return { panel: ref, order: panelOrder(state, model, (key) => links.has(key)) };
  }

  #camera(geometry: HallGeometry, viewport: Viewport): Camera {
    const aspect = viewport.height > 0 ? viewport.width / viewport.height : 1;
    const { navigation } = this.#deps;
    return hallCamera(navigation.pose, aspect, geometry.bounds, navigation.fovY);
  }

  #renderSettings(): RenderSettings {
    const { store, settings } = this.#deps;
    return renderSettings(settings.get(), store.layersOn.peek(), store.declarations.peek());
  }

  /** Faces the panel from within Interaction_Distance; false when its Equipment is not drawn. */
  #facePanel(panel: PanelRef): boolean {
    const { navigation } = this.#deps;
    return panel.face === "front"
      ? navigation.goTo(panel.entityKey)
      : navigation.faceRearPanel(panel.entityKey);
  }

  /** Keyboard focus moves to the target: recorded, put on the DOM, and announced. */
  #moveFocus(target: HallFocusTarget): void {
    this.#focus.focusHall(target);
    if (target.kind === "panel") this.#deps.store.recordFocusedEquipment(target.entityKey);
    this.#deps.effects.focusHallTarget(target);
    this.#setFocusTip(target);
    this.#announceFocus(target);
  }

  /** After the panel left Interactive_Mode, focus on one of its entries returns to the panel. */
  #afterExit(panel: StorePanel): void {
    const last = this.#focus.lastHallTarget;
    if (last === null || last.kind === "panel" || this.#focus.region !== "hall") return;
    if (last.entityKey !== panel.equipment || last.face !== panel.face) return;
    this.#moveFocus(panelOf(last));
  }

  #select(key: ItemKey): void {
    const { store } = this.#deps;
    const before = store.selection.peek();
    store.selectItem(key);
    if (store.selection.peek() !== before) {
      this.#deps.effects.announce(selectionText(store.associations.peek()));
    }
  }

  #announceFocus(target: HallFocusTarget): void {
    const state = this.#deps.store.displayed.peek();
    if (state === null) return;
    const text = focusText(state, target);
    if (text !== undefined) this.#deps.effects.announce(text);
  }
}

/** Creates the input controller; its handlers stay until `dispose`. */
export function createInputController(deps: InputControllerDeps): InputController {
  return new InputController(deps);
}

// ---- The browser event source -------------------------------------------------------------------

/** The elements of the Hall_View focus region that the browser event source listens on. */
export interface DomInputTargets {
  /** The element that holds the canvas and the panel in Interactive_Mode; it takes the keys. */
  region: HTMLElement;
  /** The canvas; it takes the pointer events. */
  canvas: HTMLElement;
}

/** The `InputEventSource` of the browser: key, pointer, and focus events of the elements. */
export function domInputSource(targets: DomInputTargets): InputEventSource {
  return {
    listen(handlers) {
      const { region, canvas } = targets;
      const pointer = (handler: (event: InputPointerEvent) => void) => (event: PointerEvent) => {
        const box = canvas.getBoundingClientRect();
        handler({
          button: event.button,
          x: event.clientX - box.left,
          y: event.clientY - box.top,
          movementX: event.movementX,
          movementY: event.movementY,
          preventDefault: () => event.preventDefault(),
        });
      };
      const keyDown = (event: KeyboardEvent) => handlers.keyDown(event);
      const keyUp = (event: KeyboardEvent) => handlers.keyUp(event);
      const down = pointer((event) => handlers.pointerDown(event));
      const move = pointer((event) => handlers.pointerMove(event));
      const up = pointer((event) => handlers.pointerUp(event));
      const leave = () => handlers.pointerLeave();
      const menu = (event: Event) => handlers.contextMenu(event);
      const wheel = (event: WheelEvent) => {
        const box = canvas.getBoundingClientRect();
        handlers.wheel({
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
          x: event.clientX - box.left,
          y: event.clientY - box.top,
          preventDefault: () => event.preventDefault(),
        });
      };
      const focusIn = () => handlers.focus();
      const focusOut = (event: FocusEvent) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !region.contains(next)) handlers.blur();
      };
      const windowBlur = () => handlers.blur();
      region.addEventListener("keydown", keyDown);
      region.addEventListener("keyup", keyUp);
      region.addEventListener("focusin", focusIn);
      region.addEventListener("focusout", focusOut);
      canvas.addEventListener("pointerdown", down);
      canvas.addEventListener("pointermove", move);
      canvas.addEventListener("pointerup", up);
      canvas.addEventListener("pointerleave", leave);
      canvas.addEventListener("contextmenu", menu);
      // Not passive, so preventDefault keeps a turning wheel from scrolling the page (Req 5.8).
      canvas.addEventListener("wheel", wheel, { passive: false });
      globalThis.addEventListener("blur", windowBlur);
      return () => {
        region.removeEventListener("keydown", keyDown);
        region.removeEventListener("keyup", keyUp);
        region.removeEventListener("focusin", focusIn);
        region.removeEventListener("focusout", focusOut);
        canvas.removeEventListener("pointerdown", down);
        canvas.removeEventListener("pointermove", move);
        canvas.removeEventListener("pointerup", up);
        canvas.removeEventListener("pointerleave", leave);
        canvas.removeEventListener("contextmenu", menu);
        canvas.removeEventListener("wheel", wheel);
        globalThis.removeEventListener("blur", windowBlur);
      };
    },
  };
}
