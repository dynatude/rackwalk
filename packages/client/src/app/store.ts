// The application store of the Rackwalk_Client (hall-view design.md, Data Models, "DataHallListState
// and UiState"; design choices 1, 18, 19, 20, 25, and 28; tasks.md, task 14.1).
//
// The store holds the design's `UiState` as `@preact/signals`, and the `DataHallListState` and the
// `DisplayedState` of the current Data_Hall that the session controller (transport/hall-session.ts)
// built: the store keeps no copy of its own. Its actions tie the pure core together:
// - `setDataHallList`, `setDisplayedState`, and `applyHallChange` take the list, the displayed
//   state, and each `HallChangeSet` from the session. Each change set goes to the `onHallEvent`
//   listeners, which the Hall_Renderer uses to rebuild only the named instance buffers (design
//   choice 25).
// - `takeUpdate` adds the Critical notifications of each update that the session has applied
//   (Req 3.12, 3.13).
// - After each change set and each View_Layer change it reconciles the selection (Req 5.14, 5.31,
//   5.32), the Health_Summary highlight (Req 3.22), and the Interactive_Mode panel.
// - It evaluates the banners again on each received status and on a one-second timer against the
//   estimated server time (design choice 19; Req 6.4, 6.8, 7.1 to 7.3).
// - It turns View_Layers on and off through the Settings (Req 10.13, 10.14) and applies the stored
//   View_Layers on each receipt of the Data_Hall list (Req 10.15, 10.22).
// - It records the Next_Issue cursor (design choice 20).
// - It holds the Filter and its `Dimming` (hall-polish task 20.6), applies the Filter again at
//   each change set that names Equipment, entities, or Racks (Req 14.8), and clears it when the
//   current Data_Hall changes (Req 14.9).
// - It closes the current Data_Hall when it leaves the Data_Hall list, with the message of design
//   choice 18 (Req 6.11).
// - It offers the Color_By_Modes of the open Data_Hall (`offeredColorByModes`: the enabled
//   Extensions of the Data_Hall list and the Capability_Set of the displayed state; decisions item
//   49), stores the User's choice in the Rackwalk_Settings, and resolves the stored mode, or None
//   where the Data_Hall does not offer it, as `colorBy` (hall-polish task 32.3; Req 4.4, 4.5, 4.13).
//   The stored mode is kept where it is not offered, so it applies again in a Data_Hall that does.
//
// The store does no I/O. The session controller fetches, applies the State_Sync reducers, and
// reports to the store through `bootstrap.ts`, which also watches `currentDataHall` to send the
// open set. The timer and the estimated server time are injected.
//
// The session advances the `DisplayedState` in place (design choice 25), so its identity does not
// change with an update: readers that depend on its content read `hallVersion`, which every
// applied change set and every new state increments.
import { batch, computed, type ReadonlySignal, type Signal, signal } from "@preact/signals";
import type {
  CloudConnectionStatus,
  ColorByModeId,
  ConnectionId,
  DataHallId,
  DataHallSummary,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  PanelFace,
  StateSyncUpdate,
} from "@rackwalk/contract";
import type { HallGeometry } from "../geometry/place-hall.js";
import { criticalNotifications, type Notification } from "../health/notifications.js";
import {
  healthSummary,
  type SummaryCounts,
  type SummaryPick,
  summaryPickAfterLayerOff,
  toggleSummaryPick,
} from "../health/summary.js";
import {
  issueCursor,
  type NextIssueCursor,
  type NextIssueTarget,
  nextIssue,
} from "../navigation/next-issue.js";
import type { ClientAppearanceRegistry } from "../render-model/appearances.js";
import { ChangeBaseline, type EquipmentChanges } from "../render-model/change-pulse.js";
import {
  CORE_OFFERED_MODES,
  type OfferedColorByMode,
  offeredColorByModes,
  type ResolvedColorBy,
  resolveOfferedColorBy,
} from "../render-model/color-by.js";
import { type Dimming, NO_DIMMING } from "../render-model/dim.js";
import { EMPTY_SEARCH_PANEL, type SearchPanelState } from "../search/search-panel.js";
import { type AssociationResult, resolveAssociations } from "../selection/associations.js";
import {
  emptyFilter,
  type Filter,
  filterActive,
  filterDimming,
  sameDimming,
} from "../selection/filter.js";
import {
  clearSelection,
  NO_SELECTION,
  reconcileAfterHallPart,
  reconcileAfterLayerOff,
  type SelectionTransition,
  selectGroupEntity,
  selectItem,
} from "../selection/selection.js";
import type { Selection } from "../selection/types.js";
import { applyStoredViewLayers, type Settings, setViewLayer } from "../settings/settings.js";
import type { DataHallListState } from "../state/data-hall-list.js";
import {
  type DisplayedState,
  type HallChangeSet,
  isEquipmentResolved,
} from "../state/displayed-state.js";
import { type BannerModel, bannerModel, statusesOf } from "../status/banners.js";
import { isActivityStale } from "../status/staleness.js";

/** The interval of the banner timer, in milliseconds (design choice 19). */
export const BANNER_TIMER_MS = 1_000;

/**
 * The most notifications that the store keeps. The oldest leave first, so that a long Session
 * with many faults does not grow the Notification_Center without bound.
 */
export const MAX_NOTIFICATIONS = 200;

/** The injected timer of the banner re-evaluation. */
export interface StoreTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface StoreDeps {
  settings: Settings;
  timers: StoreTimers;
  /**
   * The estimated server time in epoch milliseconds: the session's `serverNow`, which takes the
   * clock offset from the `Date` header of each response (design choice 19).
   */
  serverNow: () => number;
  /**
   * The Color_By_Modes that the client parts register (hall-polish task 32.3); absent: only the
   * core modes None and Availability_Zone are offered.
   */
  colorByRegistry?: Pick<ClientAppearanceRegistry, "colorByModes">;
}

const NO_REGISTERED_MODES: Pick<ClientAppearanceRegistry, "colorByModes"> = {
  colorByModes: () => [],
};

/** The Front_Panel or Rear_Panel in Interactive_Mode (design.md, UiState `interactive`). */
export interface InteractivePanel {
  equipment: EntityKey;
  face: PanelFace;
}

/** The banners of design.md, UiState `banners`. */
export interface BannerFlags {
  stale: ConnectionId[];
  unavailable: ConnectionId[];
  disconnected: boolean;
}

/** The dismissible message of design choice 18. */
export interface RemovedDataHallMessage {
  dataHallId: DataHallId;
  text: string;
}

/** What the Hall_Renderer hears about the displayed state of the current Data_Hall. */
export type HallEvent =
  /** A new displayed state, built from a Layout and state response: rebuild everything. */
  | { kind: "loaded"; state: DisplayedState }
  /** One `hall` part applied in place: rebuild what the change set names (design choice 25). */
  | { kind: "changed"; state: DisplayedState; changes: HallChangeSet }
  /** The Data_Hall is no longer current: drop what was drawn for it. */
  | { kind: "closed"; dataHallId: DataHallId };

export type HallEventListener = (event: HallEvent) => void;

/** The text of the removed-Data_Hall message (design choice 18). */
export function removedDataHallText(summary: DataHallSummary | DataHallId): string {
  const name =
    typeof summary === "string" ? summary : `${summary.regionName} (${summary.connectionName})`;
  return `The data hall ${name} is no longer available.`;
}

const EMPTY_LIST: DataHallListState = { dataHalls: new Map(), declarations: [] };
const NO_DECLARATIONS: readonly ExtensionDeclarationPublic[] = Object.freeze([]);
const NO_ASSOCIATIONS: AssociationResult = { groups: [], highlighted: new Set<ItemKey>() };
const EMPTY_BANNERS: BannerModel = {
  staleIndicators: [],
  refreshNotices: [],
  unavailableBanners: [],
};

/** The application store; see the file header. */
export class AppStore {
  // ---- UiState (design.md) ------------------------------------------------------------------
  readonly currentDataHall: ReadonlySignal<DataHallId | null>;
  readonly selection: ReadonlySignal<Selection>;
  readonly interactive: ReadonlySignal<InteractivePanel | null>;
  readonly searchPanel: ReadonlySignal<SearchPanelState>;
  readonly healthSummaryHighlight: ReadonlySignal<SummaryPick | null>;
  readonly notifications: ReadonlySignal<readonly Notification[]>;
  readonly banners: ReadonlySignal<BannerFlags>;
  readonly reducedDetailOffered: ReadonlySignal<boolean>;

  // ---- Hall data ----------------------------------------------------------------------------
  /** The Data_Hall list; null until the first list response. */
  readonly dataHallList: ReadonlySignal<DataHallListState | null>;
  /** The public declarations of the enabled Extensions. */
  readonly declarations: ReadonlySignal<readonly ExtensionDeclarationPublic[]>;
  /** The displayed state of the current Data_Hall; null until its Layout and state arrive. */
  readonly displayed: ReadonlySignal<DisplayedState | null>;
  /** Incremented by every new displayed state and every applied `hall` part (see the header). */
  readonly hallVersion: ReadonlySignal<number>;
  /** The Extension names whose View_Layer is on (design choice 28). */
  readonly layersOn: ReadonlySignal<ReadonlySet<string>>;
  /**
   * The Equipment items whose Health_State or Power_State the last applied `hall` part changed,
   * for the Change_Pulse and the change marks (hall-polish Req 16); null after each new displayed
   * state, so a Data_Hall's opening or a reconnection marks nothing (criterion 5).
   */
  readonly equipmentChanges: ReadonlySignal<EquipmentChanges | null>;
  /** The Filter of the current Data_Hall (hall-polish Req 14.1); empty when none is active. */
  readonly filter: ReadonlySignal<Filter>;
  /**
   * The Dimmed_Items of the Filter, the Racks with a matching item, and the matching count
   * (hall-polish Req 14.2 to 14.8). A new value only when one of them changed, so the layers
   * rewrite their dim factors only then.
   */
  readonly dimming: ReadonlySignal<Dimming>;
  /**
   * The Color_By_Modes offered in the open Data_Hall, in menu order (hall-polish Req 4.4, 4.5).
   * Without a displayed state the Capability_Set is taken as empty.
   */
  readonly colorByModes: ReadonlySignal<readonly OfferedColorByMode[]>;
  /** The Color_By_Mode that applies in the open Data_Hall: the stored one, or None (Req 4.13). */
  readonly colorBy: ReadonlySignal<ResolvedColorBy>;

  // ---- Derived ------------------------------------------------------------------------------
  /** The Associated_Items of the selection (Req 5.12, 6.1, 6.13). */
  readonly associations: ReadonlySignal<AssociationResult>;
  /** The Health_Summary counts of the current Data_Hall; null without one (Req 6.1). */
  readonly healthSummary: ReadonlySignal<SummaryCounts | null>;
  /** The indicators and banners of every Cloud_Connection whose status the client holds. */
  readonly bannerModel: ReadonlySignal<BannerModel>;
  /**
   * Whether the Activity_Values of the open Data_Hall's Cloud_Connection are stale at the
   * estimated server time (`isActivityStale`; hall-polish Req 26.18). Evaluated with the banners,
   * at each displayed state and applied part and on the banner timer, and a new value only when it
   * flips, so the layers rebuild and the frame is drawn again only then.
   */
  readonly activityStale: ReadonlySignal<boolean>;

  // ---- Overlays -----------------------------------------------------------------------------
  readonly hallSelectorOpen: ReadonlySignal<boolean>;
  readonly removedDataHallMessage: ReadonlySignal<RemovedDataHallMessage | null>;
  readonly connected: ReadonlySignal<boolean>;
  /** The Next_Issue cursor (design choice 20); null before the first Next_Issue in a Data_Hall. */
  readonly nextIssueCursor: ReadonlySignal<NextIssueCursor | null>;

  readonly #deps: StoreDeps;
  readonly #current = signal<DataHallId | null>(null);
  readonly #selection = signal<Selection>(NO_SELECTION);
  readonly #interactive = signal<InteractivePanel | null>(null);
  readonly #searchPanel = signal<SearchPanelState>(EMPTY_SEARCH_PANEL);
  readonly #pick = signal<SummaryPick | null>(null);
  readonly #notifications = signal<readonly Notification[]>([]);
  readonly #reducedDetailOffered = signal(false);
  readonly #list = signal<DataHallListState | null>(null);
  readonly #displayed = signal<DisplayedState | null>(null);
  readonly #hallVersion = signal(0);
  readonly #layersOn = signal<ReadonlySet<string>>(new Set());
  readonly #equipmentChanges = signal<EquipmentChanges | null>(null);
  readonly #changeBaseline = new ChangeBaseline();
  #changeSequence = 0;
  readonly #filter = signal<Filter>(emptyFilter());
  readonly #dimming = signal<Dimming>(NO_DIMMING);
  readonly #colorByStored: Signal<ColorByModeId>;
  readonly #bannerModel = signal<BannerModel>(EMPTY_BANNERS);
  readonly #activityStale = signal(false);
  readonly #hallSelectorOpen = signal(true);
  readonly #removedMessage = signal<RemovedDataHallMessage | null>(null);
  readonly #connected = signal(false);
  readonly #cursor = signal<NextIssueCursor | null>(null);
  readonly #listeners = new Set<HallEventListener>();
  readonly #timer: unknown;
  #updateSequence = 0;
  #disposed = false;

  constructor(deps: StoreDeps) {
    this.#deps = deps;
    this.currentDataHall = this.#current;
    this.selection = this.#selection;
    this.interactive = this.#interactive;
    this.searchPanel = this.#searchPanel;
    this.healthSummaryHighlight = this.#pick;
    this.notifications = this.#notifications;
    this.reducedDetailOffered = this.#reducedDetailOffered;
    this.dataHallList = this.#list;
    this.displayed = this.#displayed;
    this.hallVersion = this.#hallVersion;
    this.layersOn = this.#layersOn;
    this.equipmentChanges = this.#equipmentChanges;
    this.filter = this.#filter;
    this.dimming = this.#dimming;
    this.bannerModel = this.#bannerModel;
    this.activityStale = this.#activityStale;
    this.hallSelectorOpen = this.#hallSelectorOpen;
    this.removedDataHallMessage = this.#removedMessage;
    this.connected = this.#connected;
    this.nextIssueCursor = this.#cursor;

    this.declarations = computed(() => this.#list.value?.declarations ?? NO_DECLARATIONS);

    // The offered modes are a new value only when the modes themselves change, not at every
    // applied `hall` part, so the Settings_Panel and the Legend render again only then.
    const colorByRegistry = deps.colorByRegistry ?? NO_REGISTERED_MODES;
    let lastModes: readonly OfferedColorByMode[] = CORE_OFFERED_MODES;
    this.colorByModes = computed(() => {
      void this.#hallVersion.value;
      const next = offeredColorByModes(
        colorByRegistry,
        this.declarations.value.map((decl) => decl.name),
        this.#displayed.value?.capabilitySet ?? [],
      );
      const same =
        next.length === lastModes.length &&
        next.every(
          (mode, i) =>
            mode.id === lastModes[i]?.id &&
            mode.registered?.mode === lastModes[i]?.registered?.mode,
        );
      if (!same) lastModes = next;
      return lastModes;
    });
    this.#colorByStored = signal(deps.settings.get().colorByMode);
    this.colorBy = computed(() =>
      resolveOfferedColorBy(this.#colorByStored.value, this.colorByModes.value),
    );
    this.associations = computed(() => {
      void this.#hallVersion.value;
      const state = this.#displayed.value;
      if (state === null) return NO_ASSOCIATIONS;
      return resolveAssociations(
        state,
        this.#selection.value,
        this.#layersOn.value,
        this.declarations.value,
      );
    });
    this.healthSummary = computed(() => {
      void this.#hallVersion.value;
      const state = this.#displayed.value;
      if (state === null) return null;
      return healthSummary(state, this.declarations.value, this.#layersOn.value);
    });
    this.banners = computed(() => {
      const model = this.#bannerModel.value;
      return {
        stale: model.staleIndicators.map((item) => item.connectionId),
        unavailable: model.unavailableBanners.map((item) => item.connectionId),
        disconnected: !this.#connected.value,
      };
    });

    this.#timer = deps.timers.setInterval(() => this.#evaluateBanners(), BANNER_TIMER_MS);
  }

  /** Stops the banner timer and drops the listeners. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#deps.timers.clearInterval(this.#timer);
    this.#listeners.clear();
  }

  /** Adds a listener for the displayed state of the current Data_Hall; returns its removal. */
  onHallEvent(listener: HallEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** The estimated server time (design choice 19). */
  serverNow(): number {
    return this.#deps.serverNow();
  }

  // ---- Session controller actions -----------------------------------------------------------

  /** Whether the State_Sync socket is connected; false shows the Disconnected_Banner. */
  setConnected(connected: boolean): void {
    this.#connected.value = connected;
  }

  /**
   * Takes the session's Data_Hall list, a new one on each response and each applied
   * `data-hall-list` part: applies the stored View_Layers (Req 10.15, 10.22), and closes the
   * current Data_Hall when the list no longer holds it (Req 6.11).
   */
  setDataHallList(next: DataHallListState): void {
    const events: HallEvent[] = [];
    batch(() => {
      const previous = this.#list.peek();
      this.#list.value = next;
      this.#closeIfRemoved(previous, next, events);

      const before = this.#layersOn.peek();
      const after = applyStoredViewLayers(next.declarations, this.#deps.settings);
      this.#layersOn.value = after;
      for (const name of before) {
        if (!after.has(name)) this.#reconcileAfterLayerOff(name);
      }
      this.#evaluateBanners();
    });
    this.#emit(events);
  }

  /**
   * Takes the displayed state that the session built for a Data_Hall from its Layout and state and
   * the replayed `hall` parts. A state whose Data_Hall is no longer current is discarded, and the
   * result is false. Otherwise it becomes the displayed state, the selection and the
   * Interactive_Mode panel keep what the new state still holds, and the result is true.
   */
  setDisplayedState(state: DisplayedState): boolean {
    if (state.dataHallId !== this.#current.peek()) return false;
    batch(() => {
      this.#displayed.value = state;
      this.#hallVersion.value += 1;
      this.#changeBaseline.reset(state);
      this.#equipmentChanges.value = null;
      this.#applyFilter(state);
      this.#reconcileAfterChange(state);
      this.#evaluateBanners();
    });
    this.#emit([{ kind: "loaded", state }]);
    return true;
  }

  /**
   * The session applied one `hall` part to the displayed state in place (Req 6.1, 6.13, 5.12);
   * `changes` names what it touched. A change to a state other than the displayed one is ignored.
   */
  applyHallChange(state: DisplayedState, changes: HallChangeSet): void {
    if (state !== this.#displayed.peek()) return;
    batch(() => {
      this.#hallVersion.value += 1;
      // Only the Equipment whose Health_State or Power_State changed gets the Change_Pulse:
      // the change set also names items that only moved or were re-placed (hall-polish Req 16.1).
      const changed = this.#changeBaseline.narrow(state, changes);
      if (changed.length > 0) {
        this.#changeSequence += 1;
        this.#equipmentChanges.value = {
          sequence: this.#changeSequence,
          dataHallId: state.dataHallId,
          equipment: changed,
        };
      }
      // The Filter applies to the changed Equipment items at this update (hall-polish Req 14.8).
      if (changes.equipment.size > 0 || changes.entities.size > 0 || changes.racks.size > 0) {
        this.#applyFilter(state);
      }
      this.#reconcileAfterChange(state);
      this.#evaluateBanners();
    });
    this.#emit([{ kind: "changed", state, changes }]);
  }

  /**
   * Takes one State_Sync update that the session has applied, list and `hall` parts included, and
   * adds its Critical notifications (Req 3.12, 3.13), which name each Data_Hall from the list
   * after the update.
   */
  takeUpdate(update: StateSyncUpdate): void {
    this.#updateSequence += 1;
    const added = criticalNotifications(
      update,
      this.#list.peek() ?? EMPTY_LIST,
      this.#updateSequence,
    );
    if (added.length > 0) {
      this.#notifications.value = [...this.#notifications.peek(), ...added].slice(
        -MAX_NOTIFICATIONS,
      );
    }
  }

  /**
   * The session closed the Data_Hall as removed, for example because its Layout and state answered
   * 404 (tasks.md, task 13.2), with the message of design choice 18 when it is current.
   */
  reportDataHallRemoved(id: DataHallId): void {
    if (this.#current.peek() !== id) return;
    const events: HallEvent[] = [];
    batch(() => this.#closeRemoved(id, this.#list.peek()?.dataHalls.get(id), events));
    this.#emit(events);
  }

  // ---- User actions -------------------------------------------------------------------------

  /**
   * Makes the listed Data_Hall current, from the Hall_Selector: it starts without a displayed
   * state, a selection, a panel in Interactive_Mode, a Health_Summary highlight, or a Next_Issue
   * cursor, until the session controller hands over its displayed state. False for a Data_Hall
   * that the list does not hold.
   */
  openDataHall(id: DataHallId): boolean {
    if (this.#list.peek()?.dataHalls.has(id) !== true) return false;
    const events: HallEvent[] = [];
    batch(() => {
      if (this.#current.peek() !== id) {
        this.#resetCurrent(events);
        this.#current.value = id;
      }
      this.#hallSelectorOpen.value = false;
      this.#removedMessage.value = null;
      this.#evaluateBanners();
    });
    this.#emit(events);
    return true;
  }

  /** Leaves the current Data_Hall and opens the Hall_Selector. */
  leaveDataHall(): void {
    const events: HallEvent[] = [];
    batch(() => {
      this.#resetCurrent(events);
      this.#hallSelectorOpen.value = true;
      this.#evaluateBanners();
    });
    this.#emit(events);
  }

  setHallSelectorOpen(open: boolean): void {
    this.#hallSelectorOpen.value = open;
  }

  dismissRemovedDataHallMessage(): void {
    this.#removedMessage.value = null;
  }

  /** Makes the Hall_Item the Selected_Item (Req 5.1, 5.18, 5.19). */
  selectItem(key: ItemKey): void {
    const state = this.#displayed.peek();
    if (state === null) return;
    this.#takeSelection(selectItem(state, this.#selection.peek(), key));
  }

  /** Makes the group entity the Selected_Group_Entity and turns its View_Layers on (Req 5.25, 5.26). */
  selectGroupEntity(key: EntityKey): void {
    const state = this.#displayed.peek();
    if (state === null) return;
    this.#takeSelection(
      selectGroupEntity(
        state,
        this.#selection.peek(),
        key,
        this.#layersOn.peek(),
        this.declarations.peek(),
      ),
    );
  }

  /** The Clear_Selection_Control: clears the selection and the Health_Summary highlight (Req 3.15, 5.13). */
  clearSelection(): void {
    batch(() => {
      this.#takeSelection(clearSelection(this.#selection.peek()));
      this.#pick.value = null;
    });
  }

  /**
   * Escape: takes the panel out of Interactive_Mode with the selection unchanged (Req 4.7), and
   * otherwise clears the selection (Req 5.13).
   */
  escape(): void {
    if (this.#interactive.peek() !== null) {
      this.#interactive.value = null;
      return;
    }
    this.#takeSelection(clearSelection(this.#selection.peek()));
  }

  /** Puts the Front_Panel or Rear_Panel of a drawable Equipment item in Interactive_Mode. */
  enterInteractive(equipment: EntityKey, face: PanelFace): void {
    const state = this.#displayed.peek();
    if (state === null || !isEquipmentResolved(state, equipment)) return;
    this.#interactive.value = { equipment, face };
  }

  exitInteractive(): void {
    this.#interactive.value = null;
  }

  /** The User selects a Health_Summary count; the same count again removes the highlight (Req 3.14). */
  pickSummaryCount(pick: SummaryPick): void {
    this.#pick.value = toggleSummaryPick(this.#pick.peek(), pick);
  }

  /**
   * Turns the View_Layer of the Extension on or off and stores it (Req 10.13, 10.14). Turning it
   * off clears a selection or a highlight that depends on it (Req 3.22, 5.31, 5.32). An Extension
   * without a View_Layer is ignored.
   */
  setViewLayer(extensionName: string, on: boolean): void {
    const decl = this.declarations.peek().find((d) => d.name === extensionName);
    if (decl?.viewLayer === undefined) return;
    batch(() => this.#setLayer(extensionName, on));
  }

  /**
   * The User chooses a Color_By_Mode (hall-polish Req 4.13): it is stored in the Rackwalk_Settings
   * and applies in this and every later Data_Hall that offers it.
   */
  chooseColorBy(mode: ColorByModeId): void {
    this.#deps.settings.update({ colorByMode: mode });
    this.#colorByStored.value = this.#deps.settings.get().colorByMode;
  }

  /** Reads the stored Color_By_Mode again, after the Settings_Panel changed or reset the settings. */
  settingsChanged(): void {
    this.#colorByStored.value = this.#deps.settings.get().colorByMode;
  }

  /**
   * The Next_Issue_Control: the target after the cursor, which becomes the cursor (design choice
   * 20). Undefined, with the cursor unchanged, when the Data_Hall holds no Critical or Degraded
   * Equipment item or none is open.
   */
  nextIssue(geometry: HallGeometry): NextIssueTarget | undefined {
    const state = this.#displayed.peek();
    if (state === null) return undefined;
    const target = nextIssue(state, geometry, this.#cursor.peek(), this.declarations.peek());
    if (target !== undefined) this.#cursor.value = target.cursor;
    return target;
  }

  /** The focused Equipment item becomes the Next_Issue cursor (design choice 20). */
  recordFocusedEquipment(entityKey: EntityKey): void {
    const state = this.#displayed.peek();
    if (state === null) return;
    const cursor = issueCursor(state, entityKey);
    if (cursor !== undefined) this.#cursor.value = cursor;
  }

  setSearchPanel(next: SearchPanelState): void {
    this.#searchPanel.value = next;
  }

  /** Records that the Reduced_Detail_Mode was offered (Req 8.4, 8.8). */
  markReducedDetailOffered(): void {
    this.#reducedDetailOffered.value = true;
  }

  /**
   * Sets the Filter of the current Data_Hall (hall-polish Req 14.1). The Filter dims the
   * non-matching Equipment items and changes neither the selection nor the order of Tab and of the
   * Next_Issue_Control (Req 14.5).
   */
  setFilter(filter: Filter): void {
    batch(() => {
      this.#filter.value = filter;
      this.#applyFilter(this.#displayed.peek());
    });
  }

  /** The clear control of the Filter (hall-polish Req 14.6). */
  clearFilter(): void {
    if (!filterActive(this.#filter.peek())) return;
    this.setFilter(emptyFilter());
  }

  dismissNotification(id: string): void {
    const list = this.#notifications.peek();
    const next = list.filter((item) => item.id !== id);
    if (next.length !== list.length) this.#notifications.value = next;
  }

  // ---- Internals ----------------------------------------------------------------------------

  /** The Filter applied to the drawable Equipment of `state`; the signal changes only on a change. */
  #applyFilter(state: DisplayedState | null): void {
    const next = state === null ? NO_DIMMING : filterDimming(state, this.#filter.peek());
    if (!sameDimming(next, this.#dimming.peek())) this.#dimming.value = next;
  }

  #emit(events: readonly HallEvent[]): void {
    for (const event of events) {
      for (const listener of [...this.#listeners]) listener(event);
    }
  }

  #takeSelection(transition: SelectionTransition): void {
    batch(() => {
      if (transition.selection !== this.#selection.peek()) {
        this.#selection.value = transition.selection;
      }
      for (const name of transition.layersToTurnOn) this.#setLayer(name, true);
    });
  }

  #setLayer(name: string, on: boolean): void {
    setViewLayer(this.#deps.settings, name, on);
    const current = this.#layersOn.peek();
    if (current.has(name) === on) return;
    const next = new Set(current);
    if (on) next.add(name);
    else next.delete(name);
    this.#layersOn.value = next;
    if (!on) this.#reconcileAfterLayerOff(name);
  }

  #reconcileAfterLayerOff(name: string): void {
    const decls = this.declarations.peek();
    this.#pick.value = summaryPickAfterLayerOff(this.#pick.peek(), decls, name);
    const state = this.#displayed.peek();
    if (state === null) return;
    this.#takeSelection(reconcileAfterLayerOff(state, this.#selection.peek(), name, decls));
  }

  /** After a change to the displayed state: the selection (Req 5.14) and the Interactive_Mode panel. */
  #reconcileAfterChange(state: DisplayedState): void {
    this.#takeSelection(reconcileAfterHallPart(state, this.#selection.peek()));
    const panel = this.#interactive.peek();
    if (panel !== null && !isEquipmentResolved(state, panel.equipment)) {
      this.#interactive.value = null;
    }
  }

  #closeIfRemoved(
    previous: DataHallListState | null,
    next: DataHallListState,
    events: HallEvent[],
  ): void {
    const current = this.#current.peek();
    if (current === null || next.dataHalls.has(current)) return;
    this.#closeRemoved(current, previous?.dataHalls.get(current), events);
  }

  /** Design choice 18: close, clear the selection, open the Hall_Selector, and show the message. */
  #closeRemoved(id: DataHallId, summary: DataHallSummary | undefined, events: HallEvent[]): void {
    this.#resetCurrent(events);
    this.#hallSelectorOpen.value = true;
    this.#removedMessage.value = { dataHallId: id, text: removedDataHallText(summary ?? id) };
    this.#evaluateBanners();
  }

  /** No current Data_Hall, and nothing that belonged to it. */
  #resetCurrent(events: HallEvent[]): void {
    const current = this.#current.peek();
    if (current !== null) events.push({ kind: "closed", dataHallId: current });
    this.#current.value = null;
    this.#displayed.value = null;
    this.#changeBaseline.reset(null);
    this.#equipmentChanges.value = null;
    this.#selection.value = NO_SELECTION;
    this.#interactive.value = null;
    this.#pick.value = null;
    this.#cursor.value = null;
    // Opening another Data_Hall clears the Filter (hall-polish Req 14.9).
    if (filterActive(this.#filter.peek())) this.#filter.value = emptyFilter();
    this.#dimming.value = NO_DIMMING;
  }

  /** The banners at the estimated server time; the signal changes only when the model does. */
  #evaluateBanners(): void {
    const statuses: Map<ConnectionId, CloudConnectionStatus> = statusesOf(
      this.#displayed.peek() ?? undefined,
    );
    const model = bannerModel(this.#list.peek() ?? EMPTY_LIST, statuses, this.serverNow());
    if (JSON.stringify(model) !== JSON.stringify(this.#bannerModel.peek())) {
      this.#bannerModel.value = model;
    }
    const displayed = this.#displayed.peek();
    this.#activityStale.value =
      displayed !== null && isActivityStale(displayed.connectionStatus, this.serverNow());
  }
}

/** Creates the application store; its banner timer runs until `dispose`. */
export function createAppStore(deps: StoreDeps): AppStore {
  return new AppStore(deps);
}
