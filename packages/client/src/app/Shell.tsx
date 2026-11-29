// The Preact tree of the Rackwalk_Client shell (hall-view tasks.md, task 17.1; design choices 1, 5,
// 10, and 22). `bootstrap.ts` renders two roots:
// - `HallLayer`, inside the Hall_View focus region beside the canvas: the Front_Panel or Rear_Panel
//   in Interactive_Mode, the tooltip of the item that the pointer points at or that has keyboard
//   focus (task 21.2; Req 3.11, 3.20, 3.21), and the Screen_Reader_Live_Region. The panel belongs
//   to the Hall_View focus region, not to the Overlay_Panels (design choice 10).
// - `OverlayShell`, the Overlay_Panels: banners and messages, the Hall_Selector, search, entity
//   details, the View_Layer_Control, the Health_Summary, the Next_Issue_Control and the
//   Clear_Selection_Control, the Association_Panel, the Overview_Map, the Notification_Center, the
//   AccountPanel (access-and-audit task 11.8), the admin panels (administration task 14.5), the
//   Keyboard_Help, and, while one is open, the modal Confirmation_Dialog (vm-operations task 9.12).
//   The AccountPanel comes after the hall's panels, so the Focus_Switch_Key does not land on its
//   sign-out control first.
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
import type { JSX } from "preact";
import type {
  InteractivePanel as FocusPanel,
  HallFocusTarget,
  PanelEntryFocus,
} from "../a11y/focus-order.js";
import { type Announcement, LiveRegion } from "../a11y/LiveRegion.js";
import type { AdminApi } from "../admin/admin-api.js";
import { ConnectionsPanel } from "../admin/ConnectionsPanel.js";
import { DefinitionFilesPanel } from "../admin/DefinitionFilesPanel.js";
import { RecordsPanel } from "../admin/RecordsPanel.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import type { Vec2 } from "../geometry/vec.js";
import type { NextIssueTarget } from "../navigation/next-issue.js";
import type { OperationsController } from "../operations/operations-controller.js";
import { AccountPanel } from "../overlays/AccountPanel.js";
import { AssociationPanel } from "../overlays/AssociationPanel.js";
import type { AccountController } from "../overlays/account-controller.js";
import { Banners } from "../overlays/Banners.js";
import { ConfirmationDialog } from "../overlays/ConfirmationDialog.js";
import { EntityDetailsPanel } from "../overlays/EntityDetailsPanel.js";
import { HallSelector } from "../overlays/HallSelector.js";
import { HealthSummary } from "../overlays/HealthSummary.js";
import { KeyboardHelp } from "../overlays/KeyboardHelp.js";
import { NotificationCenter } from "../overlays/NotificationCenter.js";
import { OverviewMap } from "../overlays/OverviewMap.js";
import { ReducedDetailIndicator, ReducedDetailOfferPanel } from "../overlays/ReducedDetail.js";
import { RemovedDataHallMessage } from "../overlays/RemovedDataHallMessage.js";
import { SearchPanel } from "../overlays/SearchPanel.js";
import { SelectionControls } from "../overlays/SelectionControls.js";
import { BUTTON_STYLE, OVERLAY_CLASS, PANEL_STYLE } from "../overlays/styles.js";
import { HallTooltip, type TooltipTarget } from "../overlays/Tooltip.js";
import { ViewLayerControl } from "../overlays/ViewLayerControl.js";
import { InteractivePanel } from "../panels/InteractivePanel.js";
import type { Pixel, ViewportSize } from "../panels/placement.js";
import type { AppearanceRegistry } from "../render-model/appearances.js";
import type { SearchRoute } from "../search/route-result.js";
import type { GoToTarget } from "../selection/association-panel.js";
import type { BackendClient } from "../transport/backend-client.js";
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
  /** The User accepted the Reduced_Detail_Mode offer (Req 8.5). */
  acceptReducedDetail(): void;
  /** The Rear_Panel control of the details (Req 4.16, 4.17). */
  goToRearPanel(entityKey: EntityKey): void;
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
  viewport: ReadonlySignal<ViewportSize>;
  drawnLinks: ReadonlySignal<ReadonlySet<LinkKey>>;
  focusRequest: ReadonlySignal<HallFocusTarget | null>;
  /** The item under the pointer or keyboard focus whose tooltip shows, or null for none. */
  tooltip: ReadonlySignal<TooltipTarget | null>;
  announcement: ReadonlySignal<Announcement | null>;
  details: Signal<DetailsTarget | null>;
  overviewOpen: Signal<boolean>;
  reducedDetail: ReadonlySignal<boolean>;
  /** The AccountPanel's state and actions (access-and-audit Req 1.8, 3.1, 3.10, 3.11). */
  account: AccountController;
  /** The admin panels' API and the Session's permitted actions (administration task 14.5). */
  admin: AdminShellModel;
  /** The Operation flow: offers, the Confirmation_Dialog, and the notifications (vm-operations). */
  operations: OperationsController;
  /** Speaks a text in the Screen_Reader_Live_Region. */
  announce(text: string): void;
  actions: ShellActions;
}

/** What the admin panels need from the shell (file header). */
export interface AdminShellModel {
  api: AdminApi;
  /** The actions of `SessionInfo.permittedActions`. */
  permitted: ReadonlySet<RackwalkAction>;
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
      <InteractivePanel
        store={store}
        anchor={model.anchor}
        viewport={model.viewport}
        drawnLinks={model.drawnLinks}
        focusRequest={model.focusRequest}
        onFocusTarget={actions.panelFocused}
        onTabOrder={actions.panelTabOrder}
        onGoToRearPanel={actions.goToRearPanel}
        {...operationProps(model)}
      />
      <HallTooltip store={store} target={model.tooltip} viewport={model.viewport} id={TOOLTIP_ID} />
      <LiveRegion announcement={model.announcement.value} />
    </>
  );
}

const OVERVIEW_TOGGLE_ID = "rw-overview-toggle";

/** The Overview_Map with the button that shows or hides it; M does the same (design choice 13). */
function OverviewSection({ model }: ShellProps): JSX.Element {
  const open = model.overviewOpen.value;
  return (
    <>
      <div class={OVERLAY_CLASS} style={PANEL_STYLE}>
        <button
          id={OVERVIEW_TOGGLE_ID}
          type="button"
          style={BUTTON_STYLE}
          aria-expanded={open}
          onClick={() => {
            model.overviewOpen.value = !model.overviewOpen.peek();
          }}
        >
          {open ? "Hide overview map" : "Show overview map"}
        </button>
      </div>
      {open ? (
        <OverviewMap
          store={model.store}
          geometry={model.geometry.value}
          pose={model.pose.value}
          registry={model.registry}
          onMove={model.actions.moveTo}
        />
      ) : null}
    </>
  );
}

/** The admin panels that the Session's permitted actions allow; see the file header. */
function AdminPanels({ model }: ShellProps): JSX.Element {
  const { api, permitted } = model.admin;
  const announce = model.announce;
  // Read only where a DefinitionFilesPanel shows, so a Member's shell does not follow the list.
  const definitions =
    permitted.has("manage-layout-definitions") || permitted.has("manage-topology-definitions");
  const dataHalls = definitions ? model.store.dataHallList.value : null;
  return (
    <>
      {permitted.has("manage-cloud-connections") ? (
        <ConnectionsPanel api={api} announce={announce} />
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

/** The Overlay_Panels; see the file header. */
export function OverlayShell({ model }: ShellProps): JSX.Element {
  const { store, actions } = model;
  const details = model.details.value;
  const reducedDetail = model.reducedDetail.value;
  return (
    <>
      <Banners store={store} />
      <RemovedDataHallMessage store={store} />
      <ReducedDetailOfferPanel
        store={store}
        active={reducedDetail}
        onAccept={actions.acceptReducedDetail}
      />
      <ReducedDetailIndicator active={reducedDetail} />
      <HallSelector store={store} onOpen={actions.openDataHall} />
      <SearchPanel store={store} backend={model.backend} onRoute={actions.route} />
      {details === null ? null : (
        <EntityDetailsPanel
          store={store}
          entity={details.entity}
          dataHall={details.dataHall}
          onClose={() => {
            model.details.value = null;
          }}
          {...operationProps(model)}
        />
      )}
      <ViewLayerControl store={store} />
      <HealthSummary store={store} />
      <SelectionControls
        store={store}
        geometry={model.geometry.value}
        onNextIssue={actions.nextIssue}
      />
      <AssociationPanel store={store} onGoTo={actions.goTo} />
      <OverviewSection model={model} />
      <NotificationCenter store={store} operations={model.operations} />
      <AccountPanel account={model.account} />
      <AdminPanels model={model} />
      <KeyboardHelp focusSwitchKey={model.focusSwitchKey()} />
      <OperationDialog operations={model.operations} />
    </>
  );
}
