// The composition of the Rackwalk_Client (hall-view tasks.md, task 17.1; design.md, Architecture,
// "Startup and open flow"; Requirement 1, criteria 7 and 8; Requirement 6, criterion 12;
// Requirement 10, criterion 15). `bootstrap` creates the Rackwalk_Settings, the BackendClient, the
// session controller, the store, the appearance registry with the Compute client part, the
// renderer, the Navigation_Controller, the input controller, and the Preact tree, connects them,
// and runs the startup flow. Every browser global arrives through `BootstrapDeps`, so a test runs
// the whole client with a fake `fetch`, a fake socket, and `createNullRenderer`; `main.ts` supplies
// the browser's globals and the three.js renderer of `bootstrap-three.ts`.
//
// The session controller holds the one Data_Hall list and the one `DisplayedState` of the current
// Data_Hall: it fetches, applies the State_Sync reducers, and its listener hands the store what it
// built (Req 6.1, 6.2, 6.13):
// - Each Data_Hall list that the session reports, after it has applied the buffered
//   `data-hall-list` parts, goes to `store.setDataHallList`, which applies the stored View_Layers
//   on each list (Req 10.15) and closes a current Data_Hall that the list no longer holds.
// - Each `DisplayedState` that the session loads, with the `hall` parts since the gating
//   acknowledgement replayed, goes to `store.setDisplayedState`, and each `HallChangeSet` of a
//   `hall` part applied in place goes to `store.applyHallChange`, which reconciles the selection
//   and evaluates the banners.
// - Each update, once the session has applied it, goes to `store.takeUpdate` for the Critical
//   notifications; the bench mode hears each update on receipt, before the session applies it.
// - The store reads the estimated server time from the session (design choice 19).
// - The store's current Data_Hall drives the session: the Hall_Selector, a search result, and the
//   removal of a Data_Hall change it, and the session reports the open set (Req 6.12).
//
// The input controller reports the item under the pointer or keyboard focus into the shell's
// `tooltip` signal, from which `HallTooltip` shows its tooltip (Req 3.11, 3.20, 3.21).
//
// When the browser gives no WebGL 2 context (Assumption 5), the renderer factory throws a
// `WebGL2UnavailableError`, and the page shows a plain message instead of the client.
//
// Access (access-and-audit tasks.md, task 11.8; design choices 6, 15, and 17; Req 1.10 to 1.12,
// 1.15, 2.5, 3.9, 3.10):
// - `startClient` fetches the `SessionInfo` (`GET /api/session`) before the hall-view startup flow
//   and hands it to `bootstrap` together with the BackendClient that fetched it. A 401 there
//   leaves for the Identity_Provider sign-in (`signInUrl`) at once and starts nothing; any other
//   failure shows a plain message.
// - The Rackwalk_Settings are a `BackendSettings` started from `SessionInfo.settings`, which moves
//   the settings that this browser stored before access-and-audit to the backend.
// - The activity reporter reports keyboard and pointer input at the document (Req 1.12).
// - The State_Sync session messages (`cloud-identities`, `cloud-sign-in-result`) reach the
//   AccountPanel's controller through one `SessionMessageSource` (Req 3.9, 3.10).
// - When the transport reports the end of the Session (an HTTP 401 of any request, or the close
//   code 4401 on the State_Sync socket), the client leaves for `signInUrl(location)`; the session
//   controller has already stopped reconnecting and shows no Disconnected_Banner (Req 1.10, 1.11).
// - The Role and the permitted actions of the `SessionInfo` are the client's view of the
//   Permission_Matrix (Req 2.5): the AccountPanel shows the Role, and `RackwalkClient.sessionInfo`
//   carries both for the controls of later specs. The shell shows the admin panels by the permitted
//   actions, over `createAdminApi(backend)`, and they announce through the same `announce` as the
//   Hall_View (administration task 14.5; Req 1.16).
// - The Reduced_Detail_Mode offer is made once per `sessionTag` (hall-view design choice 17).
//
// Operations (vm-operations tasks.md, task 9.12): one `OperationsController` holds the Session's
// Operations, the Operation_Permissions, the Pending overlay, and the open Confirmation_Dialog.
// It reads `GET /api/operations` on the first State_Sync connection and on each reconnect
// (Req 5.23), takes every `operation-update` message of the BackendClient (Req 5.22), and leaves
// for the sign-in when an Operation route answers 401.
//
// View_Links (hall-polish tasks.md, task 22.5; Req 15.11, 18.1 to 18.7, 18.9, 18.11): while a drawn
// Data_Hall is open, the current history entry (`deps.history`) takes the encoded View_Link at most
// once every VIEW_LINK_WRITE_INTERVAL_MS, on the injected clock and timers. The View_Link of the
// starting address is applied once the first Data_Hall list arrives: its Data_Hall opens without
// the Arrival_Transition, the camera goes from the Hall_Entrance to the linked pose, clamped into
// the Walkable_Area, through `recordedMove("view-link")`, and the linked key is selected in the
// displayed state only. A missing Data_Hall, a missing item, and a malformed parameter each show a
// message, as text. The Copy link control copies the address through `deps.clipboard`, and so does
// the Copy identifier control of the entity details (task 22.6).
import { effect, signal } from "@preact/signals";
import type {
  EntityKey,
  ItemKey,
  LinkKey,
  PanelFace,
  SessionInfo,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { h, render } from "preact";
import type { HallFocusTarget } from "../a11y/focus-order.js";
import { type Announcement, nextAnnouncement } from "../a11y/LiveRegion.js";
import { startActivityReporter } from "../access/activity.js";
import {
  type PopupDeps,
  type SessionMessage,
  type SessionMessageSource,
  startDraftSignIn,
  submitCloudSignInChoice,
} from "../access/cloud-sign-in.js";
import { fetchSessionInfo } from "../access/session-info.js";
import { type LocationParts, signInUrl } from "../access/sign-in-redirect.js";
import { createAdminApi } from "../admin/admin-api.js";
import { type SoundContextCtor, SoundController } from "../audio/sound.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { GENERIC_CLIENT_PART } from "../extensions/generic/appearances.js";
import { NETWORK_CLIENT_PART } from "../extensions/network/appearances.js";
import type { TextMeasure } from "../geometry/face-layout.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import type { Vec2 } from "../geometry/vec.js";
import {
  cameraViewProjection,
  createInputController,
  domInputSource,
  type InputController,
} from "../input/input-controller.js";
import { isFocusSwitchKey, keyLabel } from "../input/key-map.js";
import { panelTargetOf } from "../navigation/face-panel.js";
import { type NavigationClock, NavigationController } from "../navigation/navigation-controller.js";
import { type OffScreenCue, offScreenCues } from "../navigation/off-screen.js";
import type { PendingOverlay } from "../operations/operations-api.js";
import {
  createOperationsController,
  type OperationsController,
} from "../operations/operations-controller.js";
import { ArrivalController } from "../overlays/ArrivalCard.js";
import { type AccountController, createAccountController } from "../overlays/account-controller.js";
import { FILTER_PANEL_SUMMARY_ID } from "../overlays/FilterPanel.js";
import { KEYBOARD_HELP_SUMMARY_ID } from "../overlays/KeyboardHelp.js";
import { LEGEND_SUMMARY_ID } from "../overlays/Legend.js";
import type { ScreenRect } from "../overlays/OffScreenCues.js";
import { PositionReadoutController } from "../overlays/PositionReadout.js";
import {
  createSettingsPanelController,
  SETTINGS_PANEL_SUMMARY_ID,
} from "../overlays/SettingsPanel.js";
import { OVERLAY_STYLESHEET } from "../overlays/styles.js";
import type { TooltipTarget } from "../overlays/Tooltip.js";
import {
  type DecodedViewLink,
  decodeViewLink,
  encodeViewLink,
  VIEW_LINK_PARAMETERS,
  viewLinkQueryBudget,
} from "../overlays/view-link.js";
import { overlayObstacles } from "../panels/overlay-obstacles.js";
import {
  interactiveFaceAnchor,
  type ScreenRect as PanelRect,
  type Pixel,
  type ViewportSize,
} from "../panels/placement.js";
import { type OfferFlagStorage, ReducedDetailOffer } from "../perf/fps-trigger.js";
import type { Animation } from "../perf/frame-need.js";
import { type AppearanceRegistry, buildAppearanceRegistry } from "../render-model/appearances.js";
import {
  type ReducedDetailRow,
  type RenderSettings,
  renderSettings,
  visibleLinks,
} from "../render-model/draw-set.js";
import { faceFurnitureTable } from "../render-model/face-furniture.js";
import { type InteractionOutlines, NO_OUTLINES } from "../render-model/highlight-instances.js";
import { hallCamera } from "../renderer/camera.js";
import type { PowerPress } from "../renderer/equipment-layer.js";
import { HallSync, type HallSyncLayers } from "../renderer/hall-renderer.js";
import { WebGL2UnavailableError } from "../renderer/viewport.js";
import {
  BackendSettings,
  onDocumentHidden,
  type Settings,
  type SettingsStorage,
  setReducedDetailMode,
} from "../settings/settings.js";
import {
  type BackendClient,
  createBackendClient,
  type FetchLike,
  type TransportLogger,
  type WebSocketCtor,
} from "../transport/backend-client.js";
import {
  createHallSession,
  type HallLoadStatus,
  type HallSession,
  type SessionTimers,
} from "../transport/hall-session.js";
import {
  documentFullScreen,
  downloadSaver,
  type FileSaver,
  type FullScreenTarget,
  PresentationController,
} from "./presentation.js";
import { type DetailsTarget, HallLayer, OverlayShell, type ShellModel } from "./Shell.js";
import { AppStore, type StoreTimers } from "./store.js";

// ---- The renderer seam --------------------------------------------------------------------------

/** What a renderer factory gets: the canvas and read access to everything a frame draws from. */
export interface RendererContext {
  canvas: HTMLCanvasElement;
  store: AppStore;
  settings: Settings;
  registry: AppearanceRegistry;
  /** The camera pose of the current frame, from the Navigation_Controller. */
  pose(): Pose;
  /** The zoomed vertical field of view in radians, from the Navigation_Controller (Req 15.8). */
  fovY(): number;
  /** The geometry of the open Data_Hall, from `HallSync`, or null while none is drawn. */
  geometry(): HallGeometry | null;
  /** The settings of the frame: the effective Component_Draw_Distance and the View_Layers. */
  renderSettings(): RenderSettings;
  /** Whether the Rackwalk_Settings or the operating system ask for reduced motion (Req 9.5). */
  reducedMotion(): boolean;
  /** Ten consecutive seconds under 20 frames per second (Req 8.4). */
  onLowFrameRate(): void;
  /** The hovered and the focused Hall_Item, from the input controller (hall-polish Req 10.1). */
  outlines(): InteractionOutlines;
  /**
   * The floor point of the Landing_Mark, from the input controller, or null while none is shown
   * (hall-polish Req 45.7); absent: never shown.
   */
  landingMark?(): Vec2 | null;
  /** Whether the Overhead_View is active, from the Navigation_Controller (hall-polish Req 5.12). */
  overheadView?(): boolean;
  /**
   * The Pending overlay of the accepted Operations (`OperationContext.pending`), which the
   * Power_Button's ring reads (hall-polish Req 36.12); absent: none.
   */
  pendingOverlay?(): PendingOverlay | undefined;
  /** The latest press of a Power_Button, for its press form (hall-polish Req 36.8); absent: none. */
  powerPress?(): PowerPress | null;
  /**
   * How far the door is open during the Arrival_Transition, 0 to 1, from the Navigation_Controller
   * (hall-polish Req 10.6).
   */
  doorOpen?(): number;
  /**
   * The client log, where the renderer records a Face_Design that did not paint (hall-polish
   * design.md, Error Handling); absent: nothing is recorded.
   */
  logger?: TransportLogger;
}

/** A renderer as the client uses it: the layers that `HallSync` keeps current, and its frame loop. */
export interface HallRendererHandle {
  readonly layers: HallSyncLayers;
  setReducedDetail(on: boolean): void;
  /** An input of the frame changed: the on-demand frame loop draws at the next refresh. */
  markDirty(): void;
  /** One source of an animation started or ended (hall-polish Requirement 21, criterion 4). */
  setAnimating(animation: Animation, on: boolean): void;
  start(): void;
  dispose(): void;
  /** The draw calls of the last drawn frame (`renderer.info`); absent, as in the null renderer. */
  drawCalls?(): number;
  /** Whether an animation runs; absent, as in the null renderer: none. */
  animating?(animation: Animation): boolean;
  /**
   * Draws the current frame and reads it as a PNG in the same task (hall-polish Req 20.4); absent,
   * as in the null renderer: no picture.
   */
  captureFrame?(): Promise<Blob | null>;
  /**
   * Measures texts with the renderer's glyph atlas, for the face furniture table that places the
   * Components clear of the face furniture. Without it the geometry uses `DEFAULT_FACE_FURNITURE`.
   */
  readonly textMeasure?: TextMeasure;
}

/** Creates the renderer; throws a `WebGL2UnavailableError` when the browser has no WebGL 2. */
export type RendererFactory = (context: RendererContext) => HallRendererHandle;

const ignore = (): void => undefined;

/** A renderer that draws nothing, for tests of the client without WebGL. */
export const createNullRenderer: RendererFactory = () => ({
  layers: {
    staticHall: { setHall: ignore, rebuild: ignore },
    equipment: { setHall: ignore, rebuild: () => [] },
    components: { rebuild: ignore },
    links: { rebuild: ignore },
    highlights: { rebuild: ignore },
  },
  setReducedDetail: ignore,
  markDirty: ignore,
  setAnimating: ignore,
  start: ignore,
  dispose: ignore,
});

// ---- Dependencies -------------------------------------------------------------------------------

/** The page elements of the client. */
export interface BootstrapElements {
  /** The Hall_View focus region: holds the canvas and `panelHost`, and takes the keys. */
  hallRegion: HTMLElement;
  canvas: HTMLCanvasElement;
  /** Inside `hallRegion`: the Interactive_Mode panel and the live region render here. */
  panelHost: HTMLElement;
  /** The Overlay_Panels render here. */
  overlayHost: HTMLElement;
}

export interface BootstrapDeps {
  document: Document;
  elements: BootstrapElements;
  /** The origin of the Rackwalk_Backend, such as `location.origin`. */
  baseUrl: string;
  fetch: FetchLike;
  WebSocket: WebSocketCtor;
  /**
   * The browser storage in which the Rackwalk_Settings lived before access-and-audit
   * (`browserStorage()`), or null for none. `BackendSettings` reads it only where the backend
   * stores no settings for the User, moves them to the backend, and removes the local key.
   */
  storage: SettingsStorage | null;
  /**
   * The storage of the once-per-Session Reduced_Detail_Mode offer, such as `localStorage`: the
   * flag holds the `sessionTag`, so it lasts across reloads and tabs of one Session.
   */
  offerStorage: OfferFlagStorage | null;
  /** The SessionInfo of the signed-in User; `startClient` fetches it. */
  sessionInfo: SessionInfo;
  /** The BackendClient that fetched `sessionInfo`; created from `fetch` and `WebSocket` if absent. */
  backend?: BackendClient;
  /** The page location, read when the client leaves for the sign-in, such as `window.location`. */
  location: LocationParts;
  /** Leaves the page for `url`, such as `location.assign`. */
  navigate(url: string): void;
  /** `window.open`, for the Cloud_Sign_In popup; returns null where the browser blocks it. */
  openWindow: PopupDeps["open"];
  createRenderer: RendererFactory;
  logger: TransportLogger;
  timers: SessionTimers & StoreTimers;
  /** The client clock in epoch milliseconds. */
  now: () => number;
  /** The jitter factor of the reconnection backoff, in [0, 1). */
  random: () => number;
  /** The clock and animation frames of the Navigation_Controller. */
  navigationClock: NavigationClock;
  /** Whether the operating system asks for reduced motion. */
  prefersReducedMotion: () => boolean;
  /** Calls `onResize` when the element's size changes; returns the removal. Absent: never. */
  observeResize?: (element: HTMLElement, onResize: () => void) => () => void;
  /** The hooks of the bench mode (`../bench/bench-mode.ts`); absent outside the benchmark. */
  bench?: BenchHooks;
  /**
   * The page history, such as `window.history`, whose current entry takes the View_Link of the
   * open Data_Hall (hall-polish Req 18.1). Absent: the page address is left as it is.
   */
  history?: ViewLinkHistory;
  /** The clipboard, such as `navigator.clipboard`, for the Copy link and Copy identifier controls (Req 18.3, 19.1). */
  clipboard?: ClipboardLike;
  /**
   * The page's full screen (hall-polish Req 20.3); null: not offered. Absent: the document's own
   * `requestFullscreen` and `exitFullscreen` where the browser has them.
   */
  fullScreen?: FullScreenTarget | null;
  /** Saves the PNG of the picture key (hall-polish Req 20.4); absent: a download link. */
  saveFile?: FileSaver;
  /**
   * The AudioContext constructor of the sound (hall-polish task 32.8), such as
   * `window.AudioContext`; null or absent: the sound setting is stored but nothing plays.
   */
  AudioContext?: SoundContextCtor | null;
}

/** The part of `window.history` that keeps the View_Link in the page address. */
export interface ViewLinkHistory {
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

/** The part of `navigator.clipboard` that the copy controls use. */
export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

/** The shortest time between two replacements of the history entry (hall-polish Req 18.1). */
export const VIEW_LINK_WRITE_INTERVAL_MS = 500;

/** The View_Link messages (hall-polish Req 18.3, 18.5 to 18.7); every value appears as text only. */
export const VIEW_LINK_TEXTS = {
  copied: "Link copied.",
  copyRefused: "The browser did not allow copying the link.",
  missingDataHall: (id: string) => `The linked data hall "${id}" is no longer available.`,
  missingItem: (key: string) => `The linked item "${key}" no longer exists.`,
  ignored: (name: string) => `The link parameter "${name}" was malformed and was ignored.`,
} as const;

/**
 * What the bench mode changes in the client (hall-view tasks.md, task 19.1). `main.ts` loads the
 * bench mode, and so these hooks, only when the page URL holds `bench`.
 */
export interface BenchHooks {
  /** The camera pose that the renderer draws in place of the Navigation_Controller's, or null. */
  pose(): Pose | null;
  /** The `nocull` variant: `RenderSettings.cullDisabled` for every frame. */
  readonly cullDisabled: boolean;
  /**
   * The `lines` variant: the renderer draws Links as simple lines without multisampling, as in the
   * Reduced_Detail_Mode, while the stored Rackwalk_Settings stay unchanged.
   */
  readonly simpleLines: boolean;
  /**
   * The `reduced` variant (hall-polish task 34.2): the Reduced_Detail_Mode is active for the whole
   * run, in the renderer and in `RenderSettings`, while the stored Rackwalk_Settings stay unchanged.
   */
  readonly reducedDetail: boolean;
  /** The `rows` option (hall-polish task 34.2): `RenderSettings.reducedRows` for every frame. */
  readonly reducedRows: ReadonlySet<ReducedDetailRow>;
  /** Called once, after the renderer is created, with the renderer's per-frame counters. */
  attachRenderer(counters: BenchRendererCounters): void;
  /** Called on receipt of each State_Sync update of the current socket, before it is applied. */
  onUpdateReceived(update: StateSyncUpdate): void;
}

/** What the bench mode reads of the renderer at each frame (hall-polish task 34.2). */
export interface BenchRendererCounters {
  /** The draw calls of the last drawn frame (`renderer.info`), or null where not counted. */
  drawCalls(): number | null;
  /** Whether a Change_Pulse runs. */
  pulsing(): boolean;
}

/** The running client. */
export interface RackwalkClient {
  /** The Session as `GET /api/session` gave it: the Role and its permitted actions (Req 2.5). */
  readonly sessionInfo: SessionInfo;
  readonly account: AccountController;
  /** The Operation flow: offers, the Confirmation_Dialog, the Session's Operations (vm-operations). */
  readonly operations: OperationsController;
  readonly store: AppStore;
  readonly settings: Settings;
  readonly session: HallSession;
  readonly navigation: NavigationController;
  readonly input: InputController;
  readonly registry: AppearanceRegistry;
  /** Stops the session, the renderer, and every listener, and empties the page elements. */
  dispose(): void;
}

export type BootstrapResult =
  | { kind: "started"; client: RackwalkClient }
  /** The browser gave no WebGL 2 context; the page shows `message`. */
  | { kind: "webgl2-unavailable"; message: string };

/** What `startClient` needs: `BootstrapDeps` without the SessionInfo, which it fetches. */
export type StartDeps = Omit<BootstrapDeps, "sessionInfo" | "backend">;

export type StartResult =
  | BootstrapResult
  /** `GET /api/session` answered 401: the page is leaving for the sign-in. */
  | { kind: "session-ended"; message: string }
  /** The SessionInfo could not be loaded; the page shows `message`. */
  | { kind: "session-unavailable"; message: string };

/** The plain message shown in place of the client without WebGL 2 (Assumption 5). */
export const WEBGL2_UNAVAILABLE_MESSAGE =
  "Rackwalk cannot show the data hall: its 3D view needs WebGL 2, which this browser did not " +
  "provide. Use a current version of Chrome, Edge, Firefox, or Safari with hardware " +
  "acceleration turned on.";

/** The result message of a start whose Session has ended (Req 1.11). */
export const SESSION_ENDED_MESSAGE = "The Session has ended; Rackwalk is opening the sign-in.";

const STYLESHEET_ID = "rw-overlay-stylesheet";
const TABBABLE = "button, input, select, textarea, summary, a[href], [tabindex]";

// ---- Bootstrap ----------------------------------------------------------------------------------

function addStylesheet(document: Document): void {
  if (document.getElementById(STYLESHEET_ID) !== null) return;
  const style = document.createElement("style");
  style.id = STYLESHEET_ID;
  style.textContent = OVERLAY_STYLESHEET;
  document.head.append(style);
}

/** Shows a plain message in place of the client. */
function showPlainMessage(
  document: Document,
  elements: BootstrapElements,
  className: string,
  text: string,
): void {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.className = className;
  message.textContent = text;
  elements.overlayHost.replaceChildren();
  elements.hallRegion.replaceChildren(message);
}

function createBackend(deps: StartDeps): BackendClient {
  return createBackendClient({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    WebSocket: deps.WebSocket,
    logger: deps.logger,
    now: deps.now,
  });
}

/**
 * Fetches the SessionInfo and then runs `bootstrap` with it (file header, "Access"). A 401 leaves
 * for the sign-in; another failure shows the reason in place of the client.
 */
export async function startClient(deps: StartDeps): Promise<StartResult> {
  const backend = createBackend(deps);
  const result = await fetchSessionInfo(backend);
  switch (result.kind) {
    case "session-ended":
      deps.navigate(signInUrl(deps.location));
      return { kind: "session-ended", message: SESSION_ENDED_MESSAGE };
    case "failed":
      addStylesheet(deps.document);
      showPlainMessage(deps.document, deps.elements, "rw-session-unavailable", result.reason);
      return { kind: "session-unavailable", message: result.reason };
    case "ok":
      return bootstrap({ ...deps, sessionInfo: result.info, backend });
  }
}

/** Creates and connects every part of the client and runs the startup flow; see the file header. */
export function bootstrap(deps: BootstrapDeps): BootstrapResult {
  const { document, elements, sessionInfo } = deps;
  const { canvas, hallRegion, panelHost, overlayHost } = elements;
  addStylesheet(document);

  // ---- The session ----
  // Its listener hands the store what the session built (see the file header). The session calls
  // no listener before `session.start()` below, by which time `store` exists.
  const backend = deps.backend ?? createBackend(deps);
  /** Marks the renderer's frame dirty once the renderer exists (hall-polish task 16.4). */
  let markFrameDirty: () => void = ignore;
  const settings = new BackendSettings({
    initial: sessionInfo.settings,
    backend,
    localStorage: deps.storage,
    onPageHidden: onDocumentHidden(document),
    timers: deps.timers,
    logger: deps.logger,
    // Every Rackwalk_Settings change is an input of the frame (Requirement 21, criterion 1).
    onUpdate: () => markFrameDirty(),
  });

  /** Leaves for the Identity_Provider sign-in, once (design choice 17; Req 1.11). */
  let leaving = false;
  const leaveForSignIn = (): void => {
    if (leaving) return;
    leaving = true;
    deps.navigate(signInUrl(deps.location));
  };

  /** The session messages of the State_Sync socket, for the AccountPanel (Req 3.9, 3.11). */
  const sessionListeners = new Set<(message: SessionMessage) => void>();
  const sessionMessages: SessionMessageSource = {
    subscribe: (listener) => {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
  };

  const bench = deps.bench;
  /** The load status of the current Data_Hall, for the Hall_View area (hall-polish task 21.2). */
  const hallLoadStatus = signal<HallLoadStatus | null>(null);
  const session = createHallSession({
    client: backend,
    logger: deps.logger,
    timers: deps.timers,
    random: deps.random,
    now: deps.now,
    listener: {
      // An ended Session shows no Disconnected_Banner (access-and-audit design choice 17).
      onConnectionStatus: (status) => {
        if (status !== "session-ended") store.setConnected(status === "connected");
        operations.connectionChanged(status === "connected");
      },
      onDataHallList: (list) => store.setDataHallList(list),
      onHallLoadStatus: (status) => {
        hallLoadStatus.value = status;
      },
      onHallLoaded: (state) => {
        store.setDisplayedState(state);
      },
      onHallChanged: (state, changes) => store.applyHallChange(state, changes),
      onHallRemoved: (removed) => store.reportDataHallRemoved(removed.dataHall),
      onUpdateReceived: (update) => bench?.onUpdateReceived(update),
      onUpdateApplied: (update) => {
        const before = store.notifications.peek();
        store.takeUpdate(update);
        // The store replaces the list only when the update adds Critical notifications: one
        // Critical_Chime for the update (hall-polish Req 22.5).
        if (store.notifications.peek() !== before) sound.criticalAdded();
      },
      onSessionMessage: (message) => {
        for (const listener of [...sessionListeners]) listener(message);
      },
    },
  });

  const { registry, conflicts } = buildAppearanceRegistry([
    COMPUTE_CLIENT_PART,
    GENERIC_CLIENT_PART,
    NETWORK_CLIENT_PART,
  ]);
  // The store offers the registered Color_By_Modes and resolves the stored one (task 32.3).
  const store = new AppStore({
    settings,
    timers: deps.timers,
    serverNow: () => session.serverNow(),
    colorByRegistry: registry,
  });
  for (const conflict of conflicts) {
    deps.logger.warn("An appearance registration was left out.", { ...conflict });
  }
  const reducedMotion = (): boolean => settings.get().reducedMotion || deps.prefersReducedMotion();
  const frameSettings = (): RenderSettings => {
    const stored = settings.get();
    const frame: RenderSettings = {
      ...renderSettings(
        deps.bench?.reducedDetail === true ? { ...stored, reducedDetailMode: true } : stored,
        store.layersOn.peek(),
        store.declarations.peek(),
      ),
      colorBy: store.colorBy.peek(),
    };
    if (deps.bench === undefined) return frame;
    if (deps.bench.cullDisabled) frame.cullDisabled = true;
    if (deps.bench.reducedRows.size > 0) frame.reducedRows = deps.bench.reducedRows;
    return frame;
  };

  const navigation = new NavigationController({
    store,
    settings,
    clock: deps.navigationClock,
    prefersReducedMotion: deps.prefersReducedMotion,
    // Read at each frame, so a Settings_Panel change applies by the next frame (Req 17.10).
    baseFovDegrees: () => settings.get().fieldOfView,
    timers: deps.timers,
  });
  const offer = new ReducedDetailOffer(deps.offerStorage, sessionInfo.sessionTag);
  let sync: HallSync | undefined;

  const outlines = signal<InteractionOutlines>(NO_OUTLINES);
  // The Landing_Mark point that the input controller reports (hall-polish Req 45.7).
  const landingMark = signal<Vec2 | null>(null);
  // The latest Power_Button press, for its press form (hall-polish task 62.4; Req 36.8).
  const powerPress = signal<PowerPress | null>(null);
  // The Pending overlay of the Operations controller, which is created after the renderer.
  let pendingOverlay: () => PendingOverlay | undefined = () => undefined;
  let renderer: HallRendererHandle;
  try {
    renderer = deps.createRenderer({
      outlines: () => outlines.peek(),
      landingMark: () => landingMark.peek(),
      pendingOverlay: () => pendingOverlay(),
      powerPress: () => powerPress.peek(),
      canvas,
      store,
      settings,
      registry,
      pose: () => deps.bench?.pose() ?? navigation.pose,
      fovY: () => navigation.fovY,
      overheadView: () => navigation.overheadView,
      doorOpen: () => navigation.doorOpen,
      geometry: () => sync?.geometry ?? null,
      renderSettings: frameSettings,
      reducedMotion,
      logger: deps.logger,
      onLowFrameRate: () => {
        if (offer.tryOffer()) store.markReducedDetailOffered();
      },
    });
  } catch (error) {
    session.dispose();
    navigation.dispose();
    store.dispose();
    settings.dispose();
    if (!(error instanceof WebGL2UnavailableError)) throw error;
    showPlainMessage(document, elements, "rw-webgl2-unavailable", WEBGL2_UNAVAILABLE_MESSAGE);
    return { kind: "webgl2-unavailable", message: WEBGL2_UNAVAILABLE_MESSAGE };
  }
  if (deps.bench?.simpleLines === true || deps.bench?.reducedDetail === true) {
    renderer.setReducedDetail(true);
  }
  if (deps.bench !== undefined) {
    const handle = renderer;
    deps.bench.attachRenderer({
      drawCalls: () => handle.drawCalls?.() ?? null,
      pulsing: () => handle.animating?.("change-pulse") ?? false,
    });
  }
  markFrameDirty = () => renderer.markDirty();
  // The Benchmark_Walk moves the camera at every refresh, so the bench draws every frame and keeps
  // measuring (hall-polish task 16.4).
  if (deps.bench !== undefined) renderer.setAnimating("camera-move", true);

  // ---- The shell's own signals ----
  const geometry = signal<HallGeometry | null>(null);
  const pose = signal<Pose | null>(navigation.pose);
  const anchor = signal<Pixel | null>(null);
  const panelAvoid = signal<readonly PanelRect[]>([]);
  const viewport = signal<ViewportSize>(sizeOf(canvas));
  const drawnLinks = signal<ReadonlySet<LinkKey>>(new Set());
  const focusRequest = signal<HallFocusTarget | null>(null);
  const tooltip = signal<TooltipTarget | null>(null);
  const announcement = signal<Announcement | null>(null);
  const details = signal<DetailsTarget | null>(null);
  // The Overview_Map is pinned in view; M and its button still hide it (hall-polish Req 11.1).
  const overviewOpen = signal(true);
  const keyboardHelpOpen = signal(false);
  const filterOpen = signal(false);
  const legendOpen = signal(false);
  const reducedDetail = signal(settings.get().reducedDetailMode);
  // The Settings_Panel (hall-polish task 32.1): `settings.update` stores each change and marks the
  // frame dirty; the Reduced_Detail_Mode also reaches the renderer here, and a reset turns every
  // View_Layer on through the store.
  const settingsOpen = signal(false);
  // The Ambient_Sound and the Critical_Chime (hall-polish task 32.8; Requirement 22), generated
  // with Web Audio; the next click or key press on the page starts a sound the browser held back.
  const sound = new SoundController({
    AudioContext: deps.AudioContext ?? null,
    enabled: () => settings.get().sound,
    visibility: document,
    gestures: document,
    now: deps.now,
    timers: deps.timers,
  });
  const settingsPanel = createSettingsPanelController({
    settings,
    applied: (next) => {
      sound.update();
      store.settingsChanged();
      if (next.reducedDetailMode !== reducedDetail.peek()) {
        renderer.setReducedDetail(next.reducedDetailMode);
        reducedDetail.value = next.reducedDetailMode;
      }
    },
    beforeReset: () => {
      for (const decl of store.declarations.peek()) {
        if (decl.viewLayer !== undefined) store.setViewLayer(decl.name, true);
      }
    },
  });
  /** The `v` key and the sound control: the choice is stored like any setting (Req 22.2, 22.3). */
  const toggleSound = (): void => settingsPanel.change({ sound: !settings.get().sound });
  const announce = (text: string): void => {
    announcement.value = nextAnnouncement(announcement.peek(), text);
  };

  // ---- Access: the AccountPanel and the activity reports ----
  const account = createAccountController({
    session: sessionInfo,
    messages: sessionMessages,
    baseUrl: deps.baseUrl,
    open: deps.openWindow,
    timers: deps.timers,
    fetch: deps.fetch,
    backend,
    navigate: (url) => deps.navigate(url),
    announce,
    onSessionEnded: leaveForSignIn,
  });
  // ---- Operations (vm-operations task 9.12) ----
  const operations = createOperationsController({
    store,
    identities: account.identities,
    backend,
    api: { baseUrl: deps.baseUrl, fetch: deps.fetch },
    announce,
    onSessionEnded: leaveForSignIn,
    logger: deps.logger,
    timers: deps.timers,
    now: deps.now,
  });
  pendingOverlay = () => operations.context.peek()?.pending;
  const activity = startActivityReporter({
    target: document,
    client: backend,
    timers: deps.timers,
    logger: deps.logger,
  });

  /**
   * The Overlay_Panels over the Hall_View that the panel in Interactive_Mode docks clear of,
   * measured while a panel is in Interactive_Mode (hall-polish task 23; `dockRect`).
   */
  const refreshPanelAvoid = (): void => {
    const next = store.interactive.peek() === null ? [] : overlayObstacles(overlayHost, canvas);
    if (JSON.stringify(next) !== JSON.stringify(panelAvoid.peek())) panelAvoid.value = next;
  };
  /** The anchor and the drawn Links of the panel in Interactive_Mode, for the current camera. */
  const updatePanelView = (): void => {
    refreshPanelAvoid();
    const panel = store.interactive.peek();
    const hall = navigation.geometry;
    const state = store.displayed.peek();
    if (panel === null || hall === null || state === null || state.dataHallId !== hall.dataHallId) {
      anchor.value = null;
      if (drawnLinks.peek().size > 0) drawnLinks.value = new Set();
      return;
    }
    const size = viewport.peek();
    const camera = hallCamera(
      navigation.pose,
      size.height > 0 ? size.width / size.height : 1,
      hall.bounds,
      navigation.fovY,
    );
    anchor.value = interactiveFaceAnchor(hall, panel, cameraViewProjection(camera), size);
    drawnLinks.value = new Set(visibleLinks(state, hall, camera, frameSettings()));
  };

  /** The Off_Screen_Cues of the current camera and selection (hall-polish task 20.3; Req 13.1-4). */
  const cues = signal<readonly OffScreenCue[]>([]);
  const updateCues = (): void => {
    const hall = navigation.geometry;
    const state = store.displayed.peek();
    const size = viewport.peek();
    let next: OffScreenCue[] = [];
    if (
      hall !== null &&
      state !== null &&
      state.dataHallId === hall.dataHallId &&
      size.width > 0 &&
      size.height > 0
    ) {
      const camera = hallCamera(
        navigation.pose,
        size.width / size.height,
        hall.bounds,
        navigation.fovY,
      );
      next = offScreenCues(state, hall, camera, store.selection.peek(), store.associations.peek());
    }
    if (JSON.stringify(next) !== JSON.stringify(cues.peek())) cues.value = next;
  };
  /** The controls of the Overlay_Panels that lie over the Hall_View, in its pixels (Req 13.4). */
  const cueAvoid = (): ScreenRect[] => {
    const box = canvas.getBoundingClientRect();
    const rects: ScreenRect[] = [];
    for (const element of overlayHost.querySelectorAll<HTMLElement>(TABBABLE)) {
      const r = element.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (
        r.right <= box.left ||
        r.left >= box.right ||
        r.bottom <= box.top ||
        r.top >= box.bottom
      ) {
        continue;
      }
      rects.push({
        left: r.left - box.left,
        top: r.top - box.top,
        right: r.right - box.left,
        bottom: r.bottom - box.top,
      });
    }
    return rects;
  };

  // The Position_Readout, throttled on the injected timers (hall-polish task 21.4; Req 10.14).
  const positionReadout = new PositionReadoutController({
    store,
    geometry: () => navigation.geometry,
    position: () => navigation.pose.position,
    timers: deps.timers,
    announce,
  });

  const { textMeasure } = renderer;
  sync = new HallSync({
    store,
    layers: renderer.layers,
    ...(textMeasure === undefined
      ? {}
      : { faceFurniture: (d) => faceFurnitureTable(d, registry, textMeasure) }),
    onGeometry: (next) => {
      navigation.setGeometry(next);
      geometry.value = next;
      updatePanelView();
      updateCues();
      positionReadout.refresh();
    },
    // Each load, change set, and close is drawn at the next refresh (Requirement 21, criterion 2).
    onApplied: () => renderer.markDirty(),
  });
  // The Arrival_Card and the keyboard hint line (hall-polish task 21.3; Req 10.9, 10.16).
  const arrival = new ArrivalController({
    store,
    timers: deps.timers,
    announce,
    arriving: () => navigation.arriving,
  });
  const unarrived = navigation.onArrived((dataHall) => arrival.arrived(dataHall));
  const unpose = navigation.onPoseChange((next) => {
    renderer.markDirty();
    pose.value = next;
    updatePanelView();
    updateCues();
    arrival.cameraMoved();
    positionReadout.cameraMoved();
  });
  // The camera moves of the held keys, the animated moves, and the zoom changes are animations of
  // the frame loop.
  const unmotion = navigation.onMotionChange((animation, on) => {
    renderer.setAnimating(animation, on);
  });
  // Each zoom step, eased or at once under reduced motion, is drawn and moves the panel anchor
  // (hall-polish Req 15.6 to 15.8, 15.14).
  const unfov = navigation.onFovChange(() => {
    renderer.markDirty();
    updatePanelView();
    updateCues();
  });
  // Entering or leaving the Overhead_View is an input of the frame: the decoration layer leaves out
  // or draws the ceiling and the Light_Fixtures (hall-polish Req 5.12, 21.1).
  // The Overhead_View control shows the state as pressed (hall-polish Req 15.1, 15.2).
  const overheadView = signal(navigation.overheadView);
  const unoverhead = navigation.onOverheadChange((active) => {
    overheadView.value = active;
    renderer.markDirty();
  });
  // The Back control is enabled while the Viewpoint_History holds a pose (hall-polish Req 15.12).
  const canGoBack = signal(navigation.historySize > 0);
  const unhistory = navigation.onHistoryChange((size) => {
    canGoBack.value = size > 0;
  });

  // ---- The View_Link (hall-polish task 22.5; Req 15.11, 18.1 to 18.7, 18.9, 18.11) ----
  // The query of the page address as this client last wrote it; every other parameter stays.
  let currentSearch = deps.location.search;
  /** The View_Link that the page started with, until the first Data_Hall list applies it. */
  let startLink: DecodedViewLink | null = null;
  {
    const startParams = new URLSearchParams(deps.location.search);
    if (Object.values(VIEW_LINK_PARAMETERS).some((name) => startParams.has(name))) {
      startLink = decodeViewLink(startParams);
    }
  }
  /** Whether the start link has not been applied yet: from the start until its hall is placed. */
  let linkPending = startLink !== null;
  const viewLinkMessages = signal<readonly string[]>(
    startLink?.ignored.map((name) => VIEW_LINK_TEXTS.ignored(name)) ?? [],
  );
  const addViewLinkMessage = (text: string): void => {
    if (!viewLinkMessages.peek().includes(text)) {
      viewLinkMessages.value = [...viewLinkMessages.peek(), text];
    }
  };
  for (const text of viewLinkMessages.peek()) announce(text);

  /** The query of the current view: the View_Link while a drawn Data_Hall is open. */
  const viewQuery = (): string | undefined => {
    const current = store.currentDataHall.peek();
    const params = new URLSearchParams(currentSearch);
    // The start link stays in the address until it has been applied.
    if (linkPending) return undefined;
    if (current === null) {
      for (const name of Object.values(VIEW_LINK_PARAMETERS)) params.delete(name);
    } else {
      if (navigation.geometry?.dataHallId !== current || navigation.arriving) return undefined;
      const selection = store.selection.peek();
      const encoded = encodeViewLink(
        params,
        {
          dataHall: current,
          pose: navigation.pose,
          ...(selection.kind === "none" ? {} : { selection: selection.key }),
        },
        viewLinkQueryBudget(deps.location.pathname),
      );
      const query = encoded.toString();
      return query === "" ? "" : `?${query}`;
    }
    const query = params.toString();
    return query === "" ? "" : `?${query}`;
  };
  let addressTimer: unknown = null;
  let lastAddressWrite = Number.NEGATIVE_INFINITY;
  const writeAddress = (): void => {
    const history = deps.history;
    const search = viewQuery();
    if (history === undefined || search === undefined || search === currentSearch) return;
    lastAddressWrite = deps.now();
    currentSearch = search;
    history.replaceState(null, "", `${deps.location.pathname}${search}`);
  };
  /** Replaces the history entry now, or once 500 ms have passed since the last replacement. */
  const scheduleAddress = (): void => {
    if (deps.history === undefined || addressTimer !== null) return;
    const wait = lastAddressWrite + VIEW_LINK_WRITE_INTERVAL_MS - deps.now();
    if (wait <= 0) {
      writeAddress();
      return;
    }
    addressTimer = deps.timers.setTimeout(() => {
      addressTimer = null;
      writeAddress();
    }, wait);
  };
  const copyLink = (): void => {
    if (addressTimer !== null) {
      deps.timers.clearTimeout(addressTimer);
      addressTimer = null;
    }
    writeAddress();
    const search = viewQuery() ?? currentSearch;
    const address = `${deps.baseUrl}${deps.location.pathname}${search}`;
    const clipboard = deps.clipboard;
    if (clipboard === undefined) {
      announce(VIEW_LINK_TEXTS.copyRefused);
      return;
    }
    clipboard.writeText(address).then(
      () => announce(VIEW_LINK_TEXTS.copied),
      () => announce(VIEW_LINK_TEXTS.copyRefused),
    );
  };
  /** Selects the linked key in the displayed state only; false where it names nothing there. */
  const selectLinked = (key: ItemKey): boolean => {
    store.selectItem(key);
    let selection = store.selection.peek();
    if (selection.kind === "item" && selection.key === key) return true;
    store.selectGroupEntity(key as EntityKey);
    selection = store.selection.peek();
    return selection.kind === "group" && selection.key === key;
  };
  let unlinkArrival: () => void = ignore;
  /** Opens the start link once the Data_Hall list is known (Req 18.4 to 18.6). */
  const linkApplied = (): void => {
    linkPending = false;
    scheduleAddress();
  };
  const applyStartLink = (link: DecodedViewLink): void => {
    const { dataHall, pose: linkedPose, selection } = link.state;
    if (dataHall === undefined) {
      linkApplied();
      return;
    }
    if (store.dataHallList.peek()?.dataHalls.has(dataHall) !== true) {
      store.setHallSelectorOpen(true);
      const text = VIEW_LINK_TEXTS.missingDataHall(dataHall);
      addViewLinkMessage(text);
      announce(text);
      linkApplied();
      return;
    }
    const off = navigation.onArrived((arrived) => {
      off();
      unlinkArrival = ignore;
      if (arrived === dataHall) {
        // The Hall_Entrance is the earlier pose that Back returns to (Req 15.11).
        if (linkedPose !== undefined) {
          navigation.recordedMove("view-link", () => navigation.placeAt(linkedPose));
        }
        if (selection !== undefined && !selectLinked(selection)) {
          const text = VIEW_LINK_TEXTS.missingItem(selection);
          addViewLinkMessage(text);
          announce(text);
        }
      }
      linkApplied();
    });
    unlinkArrival = off;
    details.value = null;
    // A View_Link opens its Data_Hall without the Arrival_Transition (Req 18.4).
    if (!navigation.openDataHall(dataHall, { transition: false })) {
      off();
      unlinkArrival = ignore;
      linkApplied();
    }
  };
  const unposeLink = navigation.onPoseChange(() => scheduleAddress());
  const unarrivedLink = navigation.onArrived(() => scheduleAddress());

  // ---- Input and focus ----
  /** Moves DOM keyboard focus to the first tabbable control of the Overlay_Panels. */
  const focusFirstOverlay = (): void => {
    const first = [...overlayHost.querySelectorAll<HTMLElement>(TABBABLE)].find(
      (element) => element.tabIndex >= 0,
    );
    first?.focus();
  };
  // The presentation aids (hall-polish task 22.7; Req 20.1 to 20.4).
  const captureFrame = renderer.captureFrame?.bind(renderer);
  const fullScreen =
    deps.fullScreen === undefined
      ? typeof document.documentElement.requestFullscreen === "function"
        ? documentFullScreen(document)
        : undefined
      : (deps.fullScreen ?? undefined);
  const presentation = new PresentationController({
    timers: deps.timers,
    ...(fullScreen === undefined ? {} : { fullScreen }),
    ...(captureFrame === undefined ? {} : { captureFrame }),
    saveFile: deps.saveFile ?? downloadSaver(document),
    region: () => {
      const open = store.currentDataHall.peek();
      if (open === null) return null;
      return store.dataHallList.peek()?.dataHalls.get(open)?.regionName ?? null;
    },
    now: deps.now,
    focusSwitchLabel: () => keyLabel(settings.get().focusSwitchKey),
    focusOverlays: focusFirstOverlay,
    leaveOverlays: () => {
      if (overlayHost.contains(document.activeElement)) input.focusSwitch();
    },
    announce,
    // The bench drives the camera itself, so it offers no Guided_Walk (Req 20.5).
    ...(deps.bench === undefined ? { startGuidedWalk: () => navigation.startGuidedWalk() } : {}),
  });
  const uncaption = navigation.onGuidedCaption((caption) => presentation.showCaption(caption));
  // Any key, a click, or a pointer move over the Hall_View stops the Guided_Walk where the camera
  // is (Req 20.7). The key or click that stops it does nothing else, so G or the control does not
  // start it again at once.
  let swallowClick = false;
  const stopGuidedOnKey = (event: KeyboardEvent): void => {
    if (!navigation.stopGuidedWalk()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const stopGuidedOnPress = (event: PointerEvent): void => {
    swallowClick = navigation.stopGuidedWalk();
    if (!swallowClick) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const swallowStoppingClick = (event: MouseEvent): void => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const stopGuidedOnMove = (event: PointerEvent): void => {
    if (event.movementX !== 0 || event.movementY !== 0) navigation.stopGuidedWalk();
  };
  document.addEventListener("keydown", stopGuidedOnKey, true);
  document.addEventListener("pointerdown", stopGuidedOnPress, true);
  document.addEventListener("click", swallowStoppingClick, true);
  canvas.addEventListener("pointermove", stopGuidedOnMove);
  const input = createInputController({
    source: domInputSource({ region: hallRegion, canvas }),
    store,
    navigation,
    settings,
    viewport: () => viewport.peek(),
    frames: deps.navigationClock,
    // The Power_Button presses go to the same Operation request as the Front_Panel controls
    // (hall-polish task 62.3; Req 36.16).
    powerButton: {
      registry,
      context: () => {
        const context = operations.context.peek();
        return context === null
          ? null
          : {
              ...context,
              decls: store.declarations.peek(),
              permissionDeterminedAt: operations.permissionDeterminedAt,
              now: deps.now(),
            };
      },
      request: (target, operation) => operations.pick({ target, operation, invoker: null }),
      // The press form of the cap (Req 36.8), numbered so that a second press restarts it.
      pressed: (key) => {
        powerPress.value = { key, seq: (powerPress.peek()?.seq ?? 0) + 1 };
      },
    },
    effects: {
      showTooltip: (target) => {
        tooltip.value = target;
      },
      showOutlines: (next) => {
        outlines.value = next;
      },
      showLandingMark: (point) => {
        landingMark.value = point;
      },
      announce,
      focusHallTarget: (target) => {
        if (target === null || target.kind === "panel") {
          canvas.focus();
          return;
        }
        focusRequest.value = null;
        focusRequest.value = target;
      },
      focusOverlays: focusFirstOverlay,
      togglePanels: () => presentation.togglePanels(),
      panelsHidden: () => presentation.panelsHidden.peek(),
      showPanelsAndFocus: () => presentation.showPanelsAndFocus(),
      toggleFullScreen: () => presentation.toggleFullScreen(),
      savePicture: () => void presentation.savePicture(),
      startGuidedWalk: () => presentation.startGuidedWalk(),
      openOverviewMap: () => {
        overviewOpen.value = !overviewOpen.peek();
      },
      openKeyboardHelp: () => {
        keyboardHelpOpen.value = true;
        // The summary is focusable whether or not the disclosure has re-rendered open yet.
        overlayHost.querySelector<HTMLElement>(`#${KEYBOARD_HELP_SUMMARY_ID}`)?.focus();
      },
      openFilterPanel: () => {
        filterOpen.value = true;
        overlayHost.querySelector<HTMLElement>(`#${FILTER_PANEL_SUMMARY_ID}`)?.focus();
      },
      openLegend: () => {
        legendOpen.value = true;
        overlayHost.querySelector<HTMLElement>(`#${LEGEND_SUMMARY_ID}`)?.focus();
      },
      openSettingsPanel: () => {
        settingsOpen.value = true;
        overlayHost.querySelector<HTMLElement>(`#${SETTINGS_PANEL_SUMMARY_ID}`)?.focus();
      },
      announcePosition: () => positionReadout.announce(),
      toggleSound,
    },
  });
  const onOverlayKey = (event: KeyboardEvent): void => {
    if (!isFocusSwitchKey(event, settings.get().focusSwitchKey)) return;
    event.preventDefault();
    input.focusSwitch();
  };
  const onOverlayFocus = (): void => input.overlaysFocused();
  overlayHost.addEventListener("keydown", onOverlayKey);
  overlayHost.addEventListener("focusin", onOverlayFocus);

  /**
   * Faces the Front_Panel or the Rear_Panel of the Equipment item (Req 2.8, 5.9); true when the
   * camera moves.
   */
  const moveToPanel = (equipment: EntityKey, face: PanelFace): boolean =>
    face === "rear" ? navigation.faceRearPanel(equipment) : navigation.goTo(equipment);

  const disposers: (() => void)[] = [
    () => presentation.dispose(),
    uncaption,
    () => {
      document.removeEventListener("keydown", stopGuidedOnKey, true);
      document.removeEventListener("pointerdown", stopGuidedOnPress, true);
      document.removeEventListener("click", swallowStoppingClick, true);
      canvas.removeEventListener("pointermove", stopGuidedOnMove);
    },
    // The store's current Data_Hall is the open set that the session reports (Req 6.12).
    effect(() => {
      const current = store.currentDataHall.value;
      if (current === null) session.leaveDataHall();
      else session.openDataHall(current);
    }),
    // The first Data_Hall list applies the View_Link of the page address (hall-polish Req 18.4).
    effect(() => {
      const list = store.dataHallList.value;
      const link = startLink;
      if (list === null || link === null) return;
      startLink = null;
      applyStartLink(link);
    }),
    // The open Data_Hall and the selection are kept in the page address (hall-polish Req 18.1).
    effect(() => {
      void store.currentDataHall.value;
      void store.selection.value;
      scheduleAddress();
    }),
    // The panel in Interactive_Mode follows the hall and the View_Layers (Req 4.8).
    effect(() => {
      void store.interactive.value;
      void store.hallVersion.value;
      void store.layersOn.value;
      void viewport.value;
      updatePanelView();
    }),
    // The Ambient_Sound plays while a Data_Hall is open (hall-polish Req 22.4).
    effect(() => {
      sound.setHallOpen(store.currentDataHall.value !== null);
    }),
    // The Position_Readout follows the open Data_Hall and its Region name (Req 10.14).
    effect(() => {
      void store.currentDataHall.value;
      void store.dataHallList.value;
      positionReadout.refresh();
    }),
    // The Off_Screen_Cues follow the selection, the hall, and the view size (Req 13.1 to 13.3).
    effect(() => {
      void store.selection.value;
      void store.associations.value;
      void store.displayed.value;
      void store.hallVersion.value;
      void viewport.value;
      updateCues();
    }),
    // The highlight, hover, and focus signals are inputs of the frame (Requirement 21,
    // criterion 1); the View_Layers and the declarations change what the frame draws.
    effect(() => {
      void store.selection.value;
      void store.associations.value;
      void store.healthSummaryHighlight.value;
      void store.equipmentChanges.value;
      void store.interactive.value;
      void store.layersOn.value;
      void store.declarations.value;
      // The Filter's Dimmed_Items change what the frame draws (hall-polish task 20.6).
      void store.dimming.value;
      // A flip of the activity staleness redraws the activity gauges and traffic marks (Req 26.18).
      void store.activityStale.value;
      void outlines.value;
      // The Landing_Mark shows from the next frame and leaves with the pointer (Req 45.7).
      void landingMark.value;
      // A Power_Button press and a new Pending overlay change the Power_Button (Req 36.8, 36.13).
      void powerPress.value;
      void operations.context.value?.pending;
      renderer.markDirty();
    }),
  ];
  const unresize = deps.observeResize?.(canvas, () => {
    const size = sizeOf(canvas);
    const previous = viewport.peek();
    if (size.width !== previous.width || size.height !== previous.height) viewport.value = size;
  });
  // An Overlay_Panel that opens, folds, or grows moves the panel in Interactive_Mode clear of it.
  // The panel itself renders outside `overlayHost`, so its own changes do not come back here.
  const Observer = document.defaultView?.MutationObserver;
  const overlayObserver =
    Observer === undefined
      ? null
      : new Observer(() => {
          if (store.interactive.peek() !== null) refreshPanelAvoid();
        });
  overlayObserver?.observe(overlayHost, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });

  // ---- The Preact tree ----
  const model: ShellModel = {
    store,
    registry,
    backend,
    focusSwitchKey: () => settings.get().focusSwitchKey,
    geometry,
    pose,
    anchor,
    panelAvoid,
    viewport,
    drawnLinks,
    focusRequest,
    tooltip,
    announcement,
    details,
    overviewOpen,
    keyboardHelpOpen,
    filterOpen,
    legendOpen,
    colorBy: store.colorBy,
    reducedDetail,
    canGoBack,
    overheadView,
    account,
    admin: {
      api: createAdminApi(backend),
      permitted: new Set(sessionInfo.permittedActions),
      // The sign-in of a new Cloud_Connection's ConnectionDraft (keyless-connections design
      // choice 5), over the same popup, timers, and session messages as the AccountPanel.
      draftSignIn: {
        start: (draftId, handlers) =>
          startDraftSignIn(draftId, {
            baseUrl: deps.baseUrl,
            open: deps.openWindow,
            timers: deps.timers,
            messages: sessionMessages,
            onOutcome: handlers.onOutcome,
            onProgress: handlers.onProgress,
          }),
        choose: (pendingId, choiceId) =>
          submitCloudSignInChoice(pendingId, choiceId, {
            baseUrl: deps.baseUrl,
            fetch: deps.fetch,
          }),
      },
    },
    operations,
    announce,
    // Activating a cue faces its nearest item as the Go_To_Control does (hall-polish Req 13.5),
    // recorded in the Viewpoint_History (Req 15.11).
    offScreen: {
      cues,
      avoid: cueAvoid,
      onActivate: (key) => {
        const state = store.displayed.peek();
        const target = state === null ? undefined : panelTargetOf(state, key);
        if (target === undefined) return;
        navigation.recordedMove("off-screen-cue", () => moveToPanel(target.equipment, target.face));
      },
    },
    hallArea: {
      loadStatus: hallLoadStatus,
      clock: {
        now: deps.now,
        setInterval: (callback, ms) => deps.timers.setInterval(callback, ms),
        clearInterval: (handle) => deps.timers.clearInterval(handle),
      },
      reducedMotion,
      onRetry: () => session.retryDataHall(),
    },
    arrival,
    positionReadout,
    presentation,
    settingsPanel: {
      controller: settingsPanel,
      open: settingsOpen,
      colorByModes: store.colorByModes,
    },
    sound: {
      on: () => settings.get().sound,
      pending: sound.pending,
      toggle: toggleSound,
    },
    viewLink: {
      messages: viewLinkMessages,
      dismissMessages: () => {
        viewLinkMessages.value = [];
      },
      copyLink,
    },
    // The Copy identifier control of the entity details and of a Component's details in the
    // panel in Interactive_Mode (hall-polish task 22.6; Req 19.1 to 19.3).
    copyIdentifier: {
      ...(deps.clipboard === undefined ? {} : { clipboard: deps.clipboard }),
      announce,
      timers: deps.timers,
    },
    // The open-at-the-provider control of the same details (hall-polish task 32.7; Req 19.4,
    // 19.11): the Console_Link route, and `window.open` with `noopener,noreferrer`.
    consoleLink: {
      request: (key) => backend.fetchConsoleLink(key),
      opener: { open: (url, target, features) => deps.openWindow(url, target, features) },
    },
    actions: {
      openDataHall: (id) => {
        details.value = null;
        arrival.opening();
        // A Data_Hall opened from the Hall_Selector plays the Arrival_Transition, or places the
        // camera at the Hall_Entrance at once under reduced motion (hall-polish Req 10.6 to 10.8).
        navigation.openDataHall(id, { transition: true });
      },
      route: (_route, record) => {
        navigation.goToSearchResult(record, (route) => {
          switch (route.kind) {
            case "panel":
              store.selectItem(route.select);
              return;
            case "group":
              store.selectGroupEntity(route.groupEntity);
              return;
            case "details":
              details.value = { entity: route.entity, dataHall: route.dataHall };
              return;
          }
        });
      },
      // Each of these moves records the pose before it in the Viewpoint_History through the one
      // entry point `recordedMove` (hall-polish Req 15.11); search results record in
      // `goToSearchResult`.
      goTo: (target) => {
        navigation.recordedMove("go-to", () => moveToPanel(target.equipment, target.face));
      },
      nextIssue: (target) => {
        navigation.recordedMove("next-issue", () => moveToPanel(target.entityKey, target.face));
      },
      moveTo: (point) => {
        navigation.recordedMove("overview-map", () => navigation.moveToPoint(point));
      },
      back: () => {
        navigation.back();
      },
      toggleOverheadView: () => {
        // No panel stays in Interactive_Mode in the Overhead_View (hall-polish Req 15.5).
        if (!navigation.overheadView && store.interactive.peek() !== null) store.exitInteractive();
        navigation.toggleOverheadView();
      },
      acceptReducedDetail: () => {
        setReducedDetailMode(settings, true);
        renderer.setReducedDetail(true);
        reducedDetail.value = true;
      },
      goToRearPanel: (entityKey) => {
        const moved = navigation.recordedMove("rear-panel", () =>
          navigation.faceRearPanel(entityKey),
        );
        if (moved) store.enterInteractive(entityKey, "rear");
      },
      pressPowerButton: (entityKey) => {
        input.pressPowerButton(entityKey);
      },
      panelFocused: (target) => input.panelFocused(target),
      panelTabOrder: (panel) => input.panelTabOrder(panel),
    },
  };
  render(h(HallLayer, { model }), panelHost);
  render(h(OverlayShell, { model }), overlayHost);

  renderer.start();
  session.start();
  // The end of the Session, from any request or the socket, leaves for the sign-in (Req 1.11).
  // Called at once where the Session has already ended.
  const unended = backend.onSessionEnded(leaveForSignIn);

  let disposed = false;
  const client: RackwalkClient = {
    sessionInfo,
    account,
    operations,
    store,
    settings,
    session,
    navigation,
    input,
    registry,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unended();
      activity.stop();
      operations.dispose();
      account.dispose();
      settings.dispose();
      session.dispose();
      for (const dispose of disposers) dispose();
      unresize?.();
      overlayObserver?.disconnect();
      unpose();
      unarrived();
      arrival.dispose();
      positionReadout.dispose();
      sound.dispose();
      unmotion();
      unfov();
      unoverhead();
      unhistory();
      unposeLink();
      unarrivedLink();
      unlinkArrival();
      if (addressTimer !== null) deps.timers.clearTimeout(addressTimer);
      overlayHost.removeEventListener("keydown", onOverlayKey);
      overlayHost.removeEventListener("focusin", onOverlayFocus);
      input.dispose();
      sync?.dispose();
      renderer.dispose();
      navigation.dispose();
      render(null, panelHost);
      render(null, overlayHost);
      store.dispose();
    },
  };
  return { kind: "started", client };
}

function sizeOf(element: HTMLElement): ViewportSize {
  return { width: element.clientWidth, height: element.clientHeight };
}
