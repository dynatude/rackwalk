// The Preact tree of the Rackwalk_Client shell (hall-view tasks.md, task 17.1; design choices 1, 5,
// 10, and 22). `bootstrap.ts` renders two roots:
// - `HallLayer`, inside the Hall_View focus region beside the canvas: the Start_View or the
//   loading, failure, or empty state over the canvas (hall-polish task 21.2), the Arrival_Card
//   (task 21.3), the Front_Panel or Rear_Panel
//   in Interactive_Mode, the tooltip of the item that the pointer points at or that has keyboard
//   focus (task 21.2; Req 3.11, 3.20, 3.21), and the Screen_Reader_Live_Region. The panel belongs
//   to the Hall_View focus region, not to the Overlay_Panels (design choice 10).
// - `OverlayShell`, the Overlay_Panels over the Hall_View, in the regions of the `#overlay-root`
//   grid (hall-polish tasks.md, task 21.1; Requirement 11, criteria 1 to 7 and 19):
//   - the top bar, pinned: the Position_Readout (task 21.4) with the sound control beside it
//     (task 32.8), the banners and messages, the
//     keyboard hint line with its dismiss control (task 21.3), and search;
//   - the side panel: pinned, the Health_Summary, the Next_Issue_Control, the Back, Overhead_View,
//     and Clear_Selection_Control, the Overview_Map, and the newest notification of the
//     Notification_Center; below them, in a scroll area of its own, the Association_Panel, which
//     shows only while something is selected, and the entity details;
//   - the folded controls, one each: the Hall_Selector, the View_Layer_Control with the Color_By
//     menu below its rows (task 32.3; user decision of task 33), the Filter, the
//     Legend (task 22.1), the Keyboard_Help, the AccountPanel (access-and-audit task 11.8), the Operation list
//     (vm-operations), and, for an Administrator, the admin panels (administration task 14.5),
//     which open in one Overlay_Panel over the open hall with a close control that Escape also
//     activates. An open folded panel takes a line below the controls and scrolls on its own.
//     The Presentation fold holds the controls of the presentation aids (task 22.7).
//   - While the presentation aids hide the panels (H; Req 20.1), every region shows nothing but
//     the banners of hall-view Requirements 6 and 7 (the Disconnected_Banner, the
//     Unavailable_Banner, and the Stale_Indicator), the 3-second hint that names the key that
//     shows them again, and the Confirmation_Dialog. The hidden panels stay mounted.
//   - the toasts of new Critical notifications at the top of the open hall (task 21.5), after the
//     side panel in the DOM order.
//   The DOM order is the order of the Focus_Switch_Key and Tab: the pinned controls, then the
//   Association_Panel and the details, then the folded controls (criterion 19). The
//   Settings_Panel (task 32.1) is a folded control after the Legend. While one is open, the modal
//   Confirmation_Dialog (vm-operations task 9.12) comes last.
// - The panel in Interactive_Mode and the entity details get their Operations from
//   `ShellModel.operations` (vm-operations task 9.12): the offer context, the pick, the
//   Cloud_Sign_In of the AccountPanel's controller, and the permission requests of their targets.
// - The admin panels show only where `SessionInfo.permittedActions` holds their action (Req 1.16;
//   access-and-audit Req 2.5): the ConnectionsPanel for `manage-cloud-connections`, one
//   DefinitionFilesPanel for `manage-layout-definitions` and one for
//   `manage-topology-definitions`, and the RecordsPanel for `view-administrator-records`. They are
//   Overlay_Panels in `overlayHost`, so their native controls join the Overlay_Panels' tab order
//   and the Focus_Switch_Key (hall-view design choice 10), and they speak their results through
//   `ShellModel.announce` in the Screen_Reader_Live_Region. The backend still decides every admin
//   request; hiding a panel only spares a Member controls that the backend would refuse.
//
// Everything that changes lives in the store's signals or in the shell's own signals of
// `ShellModel`; the callbacks of `ShellActions` reach the Navigation_Controller, the input
// controller, and the renderer, which `bootstrap.ts` owns.
import type { ReadonlySignal, Signal } from "@preact/signals";
import type {
  DataHallId,
  EntityKey,
  LinkKey,
  RackwalkAction,
  SearchRecord,
} from "@rackwalk/contract";
import type { ComponentChildren, CSSProperties, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  InteractivePanel as FocusPanel,
  HallFocusTarget,
  PanelEntryFocus,
} from "../a11y/focus-order.js";
import { type Announcement, LiveRegion } from "../a11y/LiveRegion.js";
import type { AdminApi } from "../admin/admin-api.js";
import { ConnectionsPanel, type DraftSignInRunner } from "../admin/ConnectionsPanel.js";
import { DefinitionFilesPanel } from "../admin/DefinitionFilesPanel.js";
import { RecordsPanel } from "../admin/RecordsPanel.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import type { Vec2 } from "../geometry/vec.js";
import type { NextIssueTarget } from "../navigation/next-issue.js";
import type { OperationsController } from "../operations/operations-controller.js";
import { AccountPanel } from "../overlays/AccountPanel.js";
import { ArrivalCard, type ArrivalController, ArrivalHint } from "../overlays/ArrivalCard.js";
import { AssociationPanel } from "../overlays/AssociationPanel.js";
import type { AccountController } from "../overlays/account-controller.js";
import { Banners } from "../overlays/Banners.js";
import { ColorByControl, colorByModeIdOf } from "../overlays/ColorByControl.js";
import { ConfirmationDialog } from "../overlays/ConfirmationDialog.js";
import type { ChangeMarkClock } from "../overlays/change-marks.js";
import {
  type ConsoleLinkContext,
  type CopyIdentifierContext,
  EntityDetailsPanel,
} from "../overlays/EntityDetailsPanel.js";
import { FilterPanel } from "../overlays/FilterPanel.js";
import { HallSelector } from "../overlays/HallSelector.js";
import { HealthSummary } from "../overlays/HealthSummary.js";
import { KeyboardHelp } from "../overlays/KeyboardHelp.js";
import { Legend } from "../overlays/Legend.js";
import {
  NotificationCenter,
  NotificationToasts,
  OperationListPanel,
} from "../overlays/NotificationCenter.js";
import { OffScreenCues, type OffScreenCuesProps } from "../overlays/OffScreenCues.js";
import { mapMaxSize, OverviewMap } from "../overlays/OverviewMap.js";
import { PositionReadout, type PositionReadoutController } from "../overlays/PositionReadout.js";
import { ReducedDetailIndicator, ReducedDetailOfferPanel } from "../overlays/ReducedDetail.js";
import { RemovedDataHallMessage } from "../overlays/RemovedDataHallMessage.js";
import { SearchPanel } from "../overlays/SearchPanel.js";
import { SelectionControls } from "../overlays/SelectionControls.js";
import { SettingsPanel, type SettingsPanelController } from "../overlays/SettingsPanel.js";
import { SoundControl } from "../overlays/SoundControl.js";
import { HallAreaState, type HallAreaStateProps } from "../overlays/StartView.js";
import {
  ADMIN_OVERLAY_STYLE,
  BUTTON_STYLE,
  FOLD_OPEN_ATTRIBUTE,
  FOLD_STYLE,
  FOLDS_STYLE,
  HEADING_STYLE,
  OVERLAY_CLASS,
  OVERLAY_REGION_ATTRIBUTE,
  PANEL_STYLE,
  PINNED_STYLE,
  SELECTION_AREA_STYLE,
  SIDE_PANEL_STYLE,
  TOP_BAR_STYLE,
} from "../overlays/styles.js";
import { HallTooltip, type TooltipTarget } from "../overlays/Tooltip.js";
import { ViewLayerControl } from "../overlays/ViewLayerControl.js";
import { ViewLinkMessage } from "../overlays/ViewLinkMessage.js";
import { InteractivePanel } from "../panels/InteractivePanel.js";
import type { Pixel, ScreenRect, ViewportSize } from "../panels/placement.js";
import type { AppearanceRegistry } from "../render-model/appearances.js";
import type { OfferedColorByMode, ResolvedColorBy } from "../render-model/color-by.js";
import type { SearchRoute } from "../search/route-result.js";
import type { GoToTarget } from "../selection/association-panel.js";
import type { BackendClient } from "../transport/backend-client.js";
import type { PresentationController } from "./presentation.js";
import type { AppStore } from "./store.js";

/** The entity whose details an Overlay_Panel shows, from a search result (Req 2.9). */
export interface DetailsTarget {
  entity: EntityKey;
  dataHall: DataHallId;
}

/** What the shell's controls ask of the Navigation_Controller, the input controller, and the renderer. */
export interface ShellActions {
  /** The Hall_Selector made the Data_Hall current: the camera goes to its Hall_Entrance (Req 1.8). */
  openDataHall(id: DataHallId): void;
  /** A selected search result (design choice 23). */
  route(route: SearchRoute, record: SearchRecord): void;
  /** A Go_To_Control of the Association_Panel (Req 5.9). */
  goTo(target: GoToTarget): void;
  /** The Next_Issue_Control found a target (Req 2.8). */
  nextIssue(target: NextIssueTarget): void;
  /** A point picked on the Overview_Map (Req 2.5). */
  moveTo(point: Vec2): void;
  /** The Back control: the camera returns to the most recent Viewpoint_History pose (hall-polish Req 15.12). */
  back(): void;
  /** The Overhead_View control: enters or leaves the Overhead_View (hall-polish Req 15.1, 15.2). */
  toggleOverheadView(): void;
  /** The User accepted the Reduced_Detail_Mode offer (Req 8.5). */
  acceptReducedDetail(): void;
  /** The Rear_Panel control of the details (Req 4.16, 4.17). */
  goToRearPanel(entityKey: EntityKey): void;
  /** The Power_Button control of a VM_Server's Front_Panel (hall-polish Req 36.10). */
  pressPowerButton?(entityKey: EntityKey): void;
  /** `InteractivePanel.onFocusTarget`. */
  panelFocused(target: PanelEntryFocus): void;
  /** `InteractivePanel.onTabOrder`. */
  panelTabOrder(panel: FocusPanel | null): void;
}

/** The state and callbacks that the shell renders from. */
export interface ShellModel {
  store: AppStore;
  registry: AppearanceRegistry;
  backend: Pick<BackendClient, "search">;
  /** The Focus_Switch_Key of the Rackwalk_Settings, for the Keyboard_Help. */
  focusSwitchKey(): string;
  geometry: ReadonlySignal<HallGeometry | null>;
  pose: ReadonlySignal<Pose | null>;
  anchor: ReadonlySignal<Pixel | null>;
  /** The Overlay_Panels that the panel in Interactive_Mode docks clear of; absent: none. */
  panelAvoid?: ReadonlySignal<readonly ScreenRect[]>;
  viewport: ReadonlySignal<ViewportSize>;
  drawnLinks: ReadonlySignal<ReadonlySet<LinkKey>>;
  focusRequest: ReadonlySignal<HallFocusTarget | null>;
  /** The item under the pointer or keyboard focus whose tooltip shows, or null for none. */
  tooltip: ReadonlySignal<TooltipTarget | null>;
  announcement: ReadonlySignal<Announcement | null>;
  details: Signal<DetailsTarget | null>;
  overviewOpen: Signal<boolean>;
  /** Whether the Keyboard_Help is open; `?` in the Hall_View opens it (hall-polish Req 10.17). */
  keyboardHelpOpen: Signal<boolean>;
  /** Whether the Filter panel's groups are open; `i` in the Hall_View opens them (task 20.6). */
  filterOpen?: Signal<boolean>;
  /** Whether the Legend is open; `l` in the Hall_View opens it (hall-polish task 22.1). */
  legendOpen?: Signal<boolean>;
  /** The Color_By_Mode of the open Data_Hall, whose palette the Legend lists; absent: None. */
  colorBy?: ReadonlySignal<ResolvedColorBy>;
  reducedDetail: ReadonlySignal<boolean>;
  /** Whether the Viewpoint_History holds a pose, for the Back control (hall-polish Req 15.12). */
  canGoBack: ReadonlySignal<boolean>;
  /** Whether the Overhead_View is active, for the pressed state of its control (Req 15.1, 15.2). */
  overheadView: ReadonlySignal<boolean>;
  /** The AccountPanel's state and actions (access-and-audit Req 1.8, 3.1, 3.10, 3.11). */
  account: AccountController;
  /** The admin panels' API and the Session's permitted actions (administration task 14.5). */
  admin: AdminShellModel;
  /** The Operation flow: offers, the Confirmation_Dialog, and the notifications (vm-operations). */
  operations: OperationsController;
  /** Speaks a text in the Screen_Reader_Live_Region. */
  announce(text: string): void;
  /** The Off_Screen_Cues over the Hall_View (hall-polish task 20.3); absent: none. */
  offScreen?: Omit<OffScreenCuesProps, "viewport">;
  /** The Start_View and the loading, failure, and empty states (hall-polish task 21.2). */
  hallArea: Omit<HallAreaStateProps, "store">;
  /** The Arrival_Card and the keyboard hint line (hall-polish task 21.3). */
  arrival: ArrivalController;
  /** The Position_Readout of the top bar (hall-polish task 21.4); absent: none. */
  positionReadout?: PositionReadoutController;
  /** The clock of the notification toasts (hall-polish task 21.5); absent: the browser's. */
  toastClock?: ChangeMarkClock;
  /** The View_Link messages and the Copy link control (hall-polish task 22.5); absent: none. */
  viewLink?: ViewLinkShellModel;
  /** The Copy identifier control of the details (hall-polish task 22.6); absent: none. */
  copyIdentifier?: CopyIdentifierContext;
  /** The open-at-the-provider control of the details (hall-polish task 32.7); absent: none. */
  consoleLink?: ConsoleLinkContext;
  /** Hiding the panels, full screen, and the picture (hall-polish task 22.7); absent: none. */
  presentation?: PresentationController;
  /** The Settings_Panel (hall-polish task 32.1); `u` in the Hall_View opens it; absent: none. */
  settingsPanel?: SettingsShellModel;
  /** The sound control beside the Position_Readout (hall-polish task 32.8); absent: none. */
  sound?: SoundShellModel;
  actions: ShellActions;
}

/** The sound part of the shell (hall-polish task 32.8; Requirement 22, criteria 2, 3, and 8). */
export interface SoundShellModel {
  /** Whether the `sound` setting is on. */
  on(): boolean;
  /** Whether the browser has not yet allowed sound while the setting is on. */
  pending: ReadonlySignal<boolean>;
  /** Turns the setting on or off and stores it, as the `v` key does. */
  toggle(): void;
}

/** The Settings_Panel part of the shell (hall-polish task 32.1; Requirement 17). */
export interface SettingsShellModel {
  controller: SettingsPanelController;
  /** Whether the Settings_Panel is open. */
  open: Signal<boolean>;
  /** The Color_By_Modes offered in the open Data_Hall; absent: the core modes (task 32.3). */
  colorByModes?: ReadonlySignal<readonly OfferedColorByMode[]>;
}

/** The View_Link part of the shell (hall-polish Requirement 18, criteria 3 and 5 to 7). */
export interface ViewLinkShellModel {
  /** The messages of the View_Link that the client started with, as text. */
  messages: ReadonlySignal<readonly string[]>;
  dismissMessages(): void;
  /** Copies the page address with the View_Link parameters and announces it. */
  copyLink(): void;
}

/** What the admin panels need from the shell (file header). */
export interface AdminShellModel {
  api: AdminApi;
  /** The actions of `SessionInfo.permittedActions`. */
  permitted: ReadonlySet<RackwalkAction>;
  /** Runs the sign-in of a ConnectionDraft (keyless-connections design choice 5). */
  draftSignIn?: DraftSignInRunner;
}

export interface ShellProps {
  model: ShellModel;
}

/** The element id of the Hall_View tooltip. */
export const TOOLTIP_ID = "rw-hall-tooltip";

/** The part of the shell inside the Hall_View focus region; see the file header. */
export function HallLayer({ model }: ShellProps): JSX.Element {
  const { store, actions } = model;
  return (
    <>
      <HallAreaState store={store} {...model.hallArea} />
      <ArrivalCard store={store} arrival={model.arrival} />
      <InteractivePanel
        store={store}
        anchor={model.anchor}
        {...(model.panelAvoid === undefined ? {} : { avoid: model.panelAvoid })}
        viewport={model.viewport}
        drawnLinks={model.drawnLinks}
        focusRequest={model.focusRequest}
        onFocusTarget={actions.panelFocused}
        onTabOrder={actions.panelTabOrder}
        onGoToRearPanel={actions.goToRearPanel}
        {...operationProps(model)}
        {...(actions.pressPowerButton === undefined
          ? {}
          : { onPowerButton: actions.pressPowerButton })}
        {...(model.copyIdentifier === undefined ? {} : { copy: model.copyIdentifier })}
        {...(model.consoleLink === undefined ? {} : { consoleLink: model.consoleLink })}
      />
      {model.offScreen !== undefined && (
        <OffScreenCues {...model.offScreen} viewport={model.viewport} />
      )}
      <HallTooltip store={store} target={model.tooltip} viewport={model.viewport} id={TOOLTIP_ID} />
      <LiveRegion announcement={model.announcement.value} />
    </>
  );
}

const OVERVIEW_TOGGLE_ID = "rw-overview-toggle";

/**
 * The Overview_Map with the button that shows or hides it in its heading row; M does the same
 * (design choice 13). The button stays mounted while the map hides, so it keeps keyboard focus.
 * A short viewport takes the smaller map (hall-polish task 22.11; Req 11.5).
 */
function OverviewSection({ model }: ShellProps): JSX.Element {
  const open = model.overviewOpen.value;
  const label = open ? "Hide overview map" : "Show overview map";
  return (
    <OverviewMap
      store={model.store}
      geometry={model.geometry.value}
      pose={model.pose.value}
      registry={model.registry}
      onMove={model.actions.moveTo}
      open={open}
      maxSize={mapMaxSize(model.viewport.value)}
      headerAction={
        <button
          id={OVERVIEW_TOGGLE_ID}
          type="button"
          style={BUTTON_STYLE}
          aria-label={label}
          aria-expanded={open}
          onClick={() => {
            model.overviewOpen.value = !model.overviewOpen.peek();
          }}
        >
          {open ? "Hide" : "Show"}
        </button>
      }
    />
  );
}

/** The admin panels that the Session's permitted actions allow; see the file header. */
function AdminPanels({ model }: ShellProps): JSX.Element {
  const { api, permitted, draftSignIn } = model.admin;
  const announce = model.announce;
  // Read only where a DefinitionFilesPanel shows, so a Member's shell does not follow the list.
  const definitions =
    permitted.has("manage-layout-definitions") || permitted.has("manage-topology-definitions");
  const dataHalls = definitions ? model.store.dataHallList.value : null;
  return (
    <>
      {permitted.has("manage-cloud-connections") ? (
        <ConnectionsPanel
          api={api}
          announce={announce}
          {...(draftSignIn === undefined ? {} : { draftSignIn })}
        />
      ) : null}
      {permitted.has("manage-layout-definitions") ? (
        <DefinitionFilesPanel kind="layout" api={api} dataHalls={dataHalls} announce={announce} />
      ) : null}
      {permitted.has("manage-topology-definitions") ? (
        <DefinitionFilesPanel kind="topology" api={api} dataHalls={dataHalls} announce={announce} />
      ) : null}
      {permitted.has("view-administrator-records") ? (
        <RecordsPanel api={api} announce={announce} />
      ) : null}
    </>
  );
}

/** The Operation props of the panel in Interactive_Mode and of the entity details. */
function operationProps(model: ShellModel) {
  const { operations, account } = model;
  return {
    operations: operations.context,
    onOperation: operations.pick,
    onCloudSignIn: account.startSignIn,
    onOperationTargets: operations.openTargets,
  };
}

/** The Confirmation_Dialog while one is open. */
function OperationDialog({ operations }: { operations: OperationsController }): JSX.Element | null {
  const dialog = operations.dialog.value;
  if (dialog === null) return null;
  return (
    <ConfirmationDialog
      dialog={dialog}
      onTypeName={operations.typeName}
      onAcknowledge={operations.acknowledge}
      onConfirm={operations.confirm}
      onCancel={operations.cancel}
    />
  );
}

/** The ids of the folded controls and their panels (hall-polish task 21.1). */
export const FOLD_IDS = {
  viewLayers: "rw-fold-view-layers",
  account: "rw-fold-account",
  operations: "rw-fold-operations",
  admin: "rw-fold-admin",
} as const;

/** The id of the Color_By menu in the View layers fold (hall-polish task 32.3, task 33). */
export const COLOR_BY_FOLD_SELECT_ID = "rw-fold-color-by-select";

/** The id of the toggle of a folded panel. */
export function foldToggleId(foldId: string): string {
  return `${foldId}-toggle`;
}

/** The id of the administration Overlay_Panel and of its close control. */
export const ADMIN_OVERLAY_ID = "rw-admin-overlay";
export const ADMIN_CLOSE_ID = "rw-admin-overlay-close";
const ADMIN_HEADING_ID = "rw-admin-overlay-heading";

/** One item of the `folds` region, marked while its panel is open. */
function FoldSlot({ open, children }: { open: boolean; children: ComponentChildren }): JSX.Element {
  return (
    <div
      class={OVERLAY_CLASS}
      style={FOLD_STYLE}
      {...{ [FOLD_OPEN_ATTRIBUTE]: open ? "true" : undefined }}
    >
      {children}
    </div>
  );
}

/**
 * A panel folded into one control (Req 11.2). The folded panel stays mounted and hidden, so it
 * keeps its state and its subscriptions while folded.
 */
function Fold({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: ComponentChildren;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <FoldSlot open={open}>
      <button
        id={foldToggleId(id)}
        type="button"
        style={BUTTON_STYLE}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {label}
      </button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </FoldSlot>
  );
}

/** Whether the Session may see any admin panel. */
function hasAdminPanels(permitted: ReadonlySet<RackwalkAction>): boolean {
  return (
    permitted.has("manage-cloud-connections") ||
    permitted.has("manage-layout-definitions") ||
    permitted.has("manage-topology-definitions") ||
    permitted.has("view-administrator-records")
  );
}

/**
 * The administration panels in one Overlay_Panel over the open hall, with a close control that
 * Escape also activates (Req 11.7). Opening it moves focus to the close control; closing it returns
 * focus to its folded control.
 */
function AdminOverlay({
  model,
  open,
  onClose,
}: ShellProps & { open: boolean; onClose: () => void }): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);
  return (
    <section
      id={ADMIN_OVERLAY_ID}
      class={OVERLAY_CLASS}
      style={ADMIN_OVERLAY_STYLE}
      aria-labelledby={ADMIN_HEADING_ID}
      hidden={!open}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
        <h2 id={ADMIN_HEADING_ID} style={HEADING_STYLE}>
          Administration
        </h2>
        <button
          ref={closeRef}
          id={ADMIN_CLOSE_ID}
          type="button"
          style={BUTTON_STYLE}
          onClick={onClose}
        >
          Close administration
        </button>
      </div>
      <AdminPanels model={model} />
    </section>
  );
}

/** The Overlay_Panels; see the file header. */
export function OverlayShell({ model }: ShellProps): JSX.Element {
  const { store, actions } = model;
  const details = model.details.value;
  const reducedDetail = model.reducedDetail.value;
  const [adminOpen, setAdminOpen] = useState(false);
  const adminToggleRef = useRef<HTMLButtonElement>(null);
  const admin = hasAdminPanels(model.admin.permitted);
  const region = (name: string) => ({ [OVERLAY_REGION_ATTRIBUTE]: name });
  const closeAdmin = (): void => {
    setAdminOpen(false);
    adminToggleRef.current?.focus();
  };
  // The presentation aids (hall-polish task 22.7): while hidden, only the banners of hall-view
  // Requirements 6 and 7, the hint, and the Confirmation_Dialog show.
  const presentation = model.presentation;
  const hidden = presentation?.panelsHidden.value ?? false;
  const hint = presentation?.hint.value ?? null;
  useLayoutEffect(() => {
    if (!hidden) presentation?.panelsDrawn();
  }, [hidden, presentation]);
  const hiddenStyle = (style: CSSProperties): CSSProperties =>
    hidden ? { ...style, display: "none" } : style;
  // A Settings_Panel change renders the shell again, so the Keyboard_Help names the new
  // Focus_Switch_Key (hall-polish task 32.1).
  const settingsPanel = model.settingsPanel;
  void settingsPanel?.controller.revision.value;
  return (
    <>
      <div style={TOP_BAR_STYLE} {...region("top")}>
        <Hideable hidden={hidden}>
          {model.positionReadout !== undefined && (
            <PositionReadout store={store} controller={model.positionReadout} />
          )}
          {model.sound !== undefined && (
            <SoundControl
              on={model.sound.on()}
              pending={model.sound.pending.value}
              onToggle={model.sound.toggle}
            />
          )}
        </Hideable>
        <Banners store={store} onConnect={model.account.startSignIn} />
        <OverlayLine text={hint} />
        {/* The Guided_Walk's caption shows while it runs, also with the panels hidden (Req 20.6). */}
        <OverlayLine text={presentation?.caption.value ?? null} />
        <Hideable hidden={hidden}>
          <BannersAndMessages model={model} reducedDetail={reducedDetail} />
          <ArrivalHint store={store} arrival={model.arrival} />
          <SearchPanel store={store} backend={model.backend} onRoute={actions.route} />
        </Hideable>
      </div>
      <div style={hiddenStyle(SIDE_PANEL_STYLE)} {...region("side")}>
        <div style={PINNED_STYLE} {...region("pinned")}>
          <HealthSummary store={store} />
          <SelectionControls
            store={store}
            geometry={model.geometry.value}
            onNextIssue={actions.nextIssue}
            canGoBack={model.canGoBack.value}
            onBack={actions.back}
            overheadView={model.overheadView.value}
            onToggleOverhead={actions.toggleOverheadView}
            onCopyLink={model.viewLink?.copyLink}
          />
          <OverviewSection model={model} />
          <NotificationCenter
            store={store}
            operations={model.operations}
            newestOnly
            showOperationList={false}
          />
        </div>
        <div style={SELECTION_AREA_STYLE} {...region("selection")}>
          <AssociationPanel store={store} onGoTo={actions.goTo} />
          {details === null ? null : (
            <EntityDetailsPanel
              store={store}
              entity={details.entity}
              dataHall={details.dataHall}
              onClose={() => {
                model.details.value = null;
              }}
              {...operationProps(model)}
              {...(model.copyIdentifier === undefined ? {} : { copy: model.copyIdentifier })}
              {...(model.consoleLink === undefined ? {} : { consoleLink: model.consoleLink })}
            />
          )}
        </div>
      </div>
      <Hideable hidden={hidden}>
        <NotificationToasts
          store={store}
          onGoTo={actions.goTo}
          reducedMotion={() => model.hallArea.reducedMotion()}
          {...(model.toastClock === undefined ? {} : { clock: model.toastClock })}
        />
      </Hideable>
      <div style={hiddenStyle(FOLDS_STYLE)} {...region("folds")}>
        <FoldSlot open={store.hallSelectorOpen.value}>
          <HallSelector store={store} onOpen={actions.openDataHall} />
        </FoldSlot>
        {/* The Color_By_Modes of the open Data_Hall share the View layers fold (hall-polish task
            32.3; Req 4.4, 4.5, 4.13; user decision of task 33, which keeps Req 11.5's coverage). */}
        <Fold id={FOLD_IDS.viewLayers} label="View layers">
          <ViewLayerControl store={store}>
            <ColorByControl
              id={COLOR_BY_FOLD_SELECT_ID}
              modes={store.colorByModes.value}
              value={colorByModeIdOf(store.colorBy.value)}
              onChoose={(mode) => store.chooseColorBy(mode)}
            />
          </ViewLayerControl>
        </Fold>
        <FoldSlot open={model.filterOpen?.value ?? false}>
          <FilterPanel
            store={store}
            open={model.filterOpen?.value ?? false}
            onToggle={(open) => {
              if (model.filterOpen !== undefined) model.filterOpen.value = open;
            }}
          />
        </FoldSlot>
        <FoldSlot open={model.legendOpen?.value ?? false}>
          <Legend
            store={store}
            registry={model.registry}
            geometry={model.geometry.value}
            {...(model.colorBy === undefined ? {} : { colorBy: model.colorBy.value })}
            open={model.legendOpen?.value ?? false}
            onToggle={(open) => {
              if (model.legendOpen !== undefined) model.legendOpen.value = open;
            }}
          />
        </FoldSlot>
        {settingsPanel === undefined ? null : (
          <FoldSlot open={settingsPanel.open.value}>
            <SettingsPanel
              controller={settingsPanel.controller}
              {...(settingsPanel.colorByModes === undefined
                ? {}
                : { colorByModes: settingsPanel.colorByModes.value })}
              open={settingsPanel.open.value}
              onToggle={(open) => {
                settingsPanel.open.value = open;
              }}
              soundPending={model.sound?.pending.value ?? false}
            />
          </FoldSlot>
        )}
        <FoldSlot open={model.keyboardHelpOpen.value}>
          <KeyboardHelp
            focusSwitchKey={model.focusSwitchKey()}
            open={model.keyboardHelpOpen.value}
            onToggle={(open) => {
              model.keyboardHelpOpen.value = open;
            }}
          />
        </FoldSlot>
        <Fold id={FOLD_IDS.account} label="Account">
          <AccountPanel account={model.account} />
        </Fold>
        <Fold id={FOLD_IDS.operations} label="Operations">
          <div class={OVERLAY_CLASS} style={PANEL_STYLE}>
            <OperationListPanel operations={model.operations} />
          </div>
        </Fold>
        {presentation === undefined ? null : (
          <Fold id={PRESENTATION_FOLD_ID} label="Presentation">
            <PresentationControls presentation={presentation} />
          </Fold>
        )}
        {admin ? (
          <FoldSlot open={false}>
            <button
              ref={adminToggleRef}
              id={foldToggleId(FOLD_IDS.admin)}
              type="button"
              style={BUTTON_STYLE}
              aria-expanded={adminOpen}
              aria-controls={ADMIN_OVERLAY_ID}
              onClick={() => setAdminOpen(!adminOpen)}
            >
              Administration
            </button>
          </FoldSlot>
        ) : null}
      </div>
      {admin ? (
        <Hideable hidden={hidden}>
          <AdminOverlay model={model} open={adminOpen} onClose={closeAdmin} />
        </Hideable>
      ) : null}
      <OperationDialog operations={model.operations} />
    </>
  );
}

/**
 * Children that the presentation aids hide (hall-polish Req 20.1). `display: contents` keeps them
 * items of the region's own grid or flex layout while shown; `none` hides them from view, the tab
 * order, and screen readers, and they stay mounted, so they keep their state.
 */
function Hideable({
  hidden,
  children,
}: {
  hidden: boolean;
  children: ComponentChildren;
}): JSX.Element {
  return <div style={{ display: hidden ? "none" : "contents" }}>{children}</div>;
}

/**
 * One line over the Hall_View: the hint that names the key for showing the panels, for 3 seconds
 * after they hide (Req 20.1), or the Guided_Walk's caption (Req 20.6).
 */
function OverlayLine({ text }: { text: string | null }): JSX.Element | null {
  if (text === null) return null;
  return (
    <p class={OVERLAY_CLASS} style={{ ...PANEL_STYLE, margin: 0 }}>
      {text}
    </p>
  );
}

/** The id of the folded presentation controls (hall-polish task 22.7). */
export const PRESENTATION_FOLD_ID = "rw-fold-presentation";

/** The controls of the presentation aids, beside their keys H, F, P, and G (Req 20.1 to 20.5). */
function PresentationControls({
  presentation,
}: {
  presentation: PresentationController;
}): JSX.Element {
  return (
    <div class={OVERLAY_CLASS} style={{ ...PANEL_STYLE, display: "flex", gap: "8px" }}>
      <button type="button" style={BUTTON_STYLE} onClick={() => presentation.togglePanels()}>
        Hide panels (H)
      </button>
      {presentation.canFullScreen ? (
        <button type="button" style={BUTTON_STYLE} onClick={() => presentation.toggleFullScreen()}>
          Full screen (F)
        </button>
      ) : null}
      {presentation.canSavePicture ? (
        <button type="button" style={BUTTON_STYLE} onClick={() => void presentation.savePicture()}>
          Save picture (P)
        </button>
      ) : null}
      {presentation.canGuidedWalk ? (
        <button type="button" style={BUTTON_STYLE} onClick={() => presentation.startGuidedWalk()}>
          Guided walk (G)
        </button>
      ) : null}
    </div>
  );
}

/** The shell's messages in the top bar; the banners of hall-view Requirements 6 and 7 are apart. */
function BannersAndMessages({
  model,
  reducedDetail,
}: ShellProps & { reducedDetail: boolean }): JSX.Element {
  const { store, actions } = model;
  return (
    <>
      <RemovedDataHallMessage store={store} />
      {model.viewLink === undefined ? null : (
        <ViewLinkMessage
          messages={model.viewLink.messages.value}
          onDismiss={model.viewLink.dismissMessages}
        />
      )}
      <ReducedDetailOfferPanel
        store={store}
        active={reducedDetail}
        onAccept={actions.acceptReducedDetail}
      />
      <ReducedDetailIndicator active={reducedDetail} />
    </>
  );
}
