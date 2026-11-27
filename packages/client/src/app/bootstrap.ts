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
import { effect, signal } from "@preact/signals";
import type { EntityKey, LinkKey, PanelFace, StateSyncUpdate } from "@rackwalk/contract";
import { h, render } from "preact";
import type { HallFocusTarget } from "../a11y/focus-order.js";
import { type Announcement, nextAnnouncement } from "../a11y/LiveRegion.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import {
  cameraViewProjection,
  createInputController,
  domInputSource,
  type InputController,
} from "../input/input-controller.js";
import { isFocusSwitchKey } from "../input/key-map.js";
import { type NavigationClock, NavigationController } from "../navigation/navigation-controller.js";
import { OVERLAY_STYLESHEET } from "../overlays/styles.js";
import type { TooltipTarget } from "../overlays/Tooltip.js";
import { interactiveFaceAnchor, type Pixel, type ViewportSize } from "../panels/placement.js";
import { type OfferFlagStorage, ReducedDetailOffer } from "../perf/fps-trigger.js";
import { type AppearanceRegistry, buildAppearanceRegistry } from "../render-model/appearances.js";
import { type RenderSettings, renderSettings, visibleLinks } from "../render-model/draw-set.js";
import { hallCamera } from "../renderer/camera.js";
import { HallSync, type HallSyncLayers } from "../renderer/hall-renderer.js";
import { WebGL2UnavailableError } from "../renderer/viewport.js";
import {
  LocalStorageSettings,
  type Settings,
  type SettingsStorage,
  setReducedDetailMode,
} from "../settings/settings.js";
import {
  createBackendClient,
  type FetchLike,
  type TransportLogger,
  type WebSocketCtor,
} from "../transport/backend-client.js";
import {
  createHallSession,
  type HallSession,
  type SessionTimers,
} from "../transport/hall-session.js";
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
  /** The geometry of the open Data_Hall, from `HallSync`, or null while none is drawn. */
  geometry(): HallGeometry | null;
  /** The settings of the frame: the effective Component_Draw_Distance and the View_Layers. */
  renderSettings(): RenderSettings;
  /** Whether the Rackwalk_Settings or the operating system ask for reduced motion (Req 9.5). */
  reducedMotion(): boolean;
  /** Ten consecutive seconds under 20 frames per second (Req 8.4). */
  onLowFrameRate(): void;
}

/** A renderer as the client uses it: the layers that `HallSync` keeps current, and its frame loop. */
export interface HallRendererHandle {
  readonly layers: HallSyncLayers;
  setReducedDetail(on: boolean): void;
  start(): void;
  dispose(): void;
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
  /** The storage of the Rackwalk_Settings (`browserStorage()`), or null for none. */
  storage: SettingsStorage | null;
  /** The storage of the once-per-Session Reduced_Detail_Mode offer, such as `sessionStorage`. */
  offerStorage: OfferFlagStorage | null;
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
}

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
  /** Called on receipt of each State_Sync update of the current socket, before it is applied. */
  onUpdateReceived(update: StateSyncUpdate): void;
}

/** The running client. */
export interface RackwalkClient {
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

/** The plain message shown in place of the client without WebGL 2 (Assumption 5). */
export const WEBGL2_UNAVAILABLE_MESSAGE =
  "Rackwalk cannot show the data hall: its 3D view needs WebGL 2, which this browser did not " +
  "provide. Use a current version of Chrome, Edge, Firefox, or Safari with hardware " +
  "acceleration turned on.";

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

function showWebGL2Message(document: Document, elements: BootstrapElements): void {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.className = "rw-webgl2-unavailable";
  message.textContent = WEBGL2_UNAVAILABLE_MESSAGE;
  elements.overlayHost.replaceChildren();
  elements.hallRegion.replaceChildren(message);
}

/** Creates and connects every part of the client and runs the startup flow; see the file header. */
export function bootstrap(deps: BootstrapDeps): BootstrapResult {
  const { document, elements } = deps;
  const { canvas, hallRegion, panelHost, overlayHost } = elements;
  addStylesheet(document);

  const settings = new LocalStorageSettings(deps.storage);

  // ---- The session ----
  // Its listener hands the store what the session built (see the file header). The session calls
  // no listener before `session.start()` below, by which time `store` exists.
  const backend = createBackendClient({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    WebSocket: deps.WebSocket,
    logger: deps.logger,
    now: deps.now,
  });
  const bench = deps.bench;
  const session = createHallSession({
    client: backend,
    logger: deps.logger,
    timers: deps.timers,
    random: deps.random,
    now: deps.now,
    listener: {
      onConnectionStatus: (status) => store.setConnected(status === "connected"),
      onDataHallList: (list) => store.setDataHallList(list),
      onHallLoaded: (state) => {
        store.setDisplayedState(state);
      },
      onHallChanged: (state, changes) => store.applyHallChange(state, changes),
      onHallRemoved: (removed) => store.reportDataHallRemoved(removed.dataHall),
      onUpdateReceived: (update) => bench?.onUpdateReceived(update),
      onUpdateApplied: (update) => store.takeUpdate(update),
    },
  });

  const store = new AppStore({
    settings,
    timers: deps.timers,
    serverNow: () => session.serverNow(),
  });
  const { registry, conflicts } = buildAppearanceRegistry([COMPUTE_CLIENT_PART]);
  for (const conflict of conflicts) {
    deps.logger.warn("An appearance registration was left out.", { ...conflict });
  }
  const reducedMotion = (): boolean => settings.get().reducedMotion || deps.prefersReducedMotion();
  const frameSettings = (): RenderSettings => {
    const frame = renderSettings(settings.get(), store.layersOn.peek(), store.declarations.peek());
    return deps.bench?.cullDisabled === true ? { ...frame, cullDisabled: true } : frame;
  };

  const navigation = new NavigationController({
    store,
    settings,
    clock: deps.navigationClock,
    prefersReducedMotion: deps.prefersReducedMotion,
  });
  const offer = new ReducedDetailOffer(deps.offerStorage);
  let sync: HallSync | undefined;

  let renderer: HallRendererHandle;
  try {
    renderer = deps.createRenderer({
      canvas,
      store,
      settings,
      registry,
      pose: () => deps.bench?.pose() ?? navigation.pose,
      geometry: () => sync?.geometry ?? null,
      renderSettings: frameSettings,
      reducedMotion,
      onLowFrameRate: () => {
        if (offer.tryOffer()) store.markReducedDetailOffered();
      },
    });
  } catch (error) {
    session.dispose();
    navigation.dispose();
    store.dispose();
    if (!(error instanceof WebGL2UnavailableError)) throw error;
    showWebGL2Message(document, elements);
    return { kind: "webgl2-unavailable", message: WEBGL2_UNAVAILABLE_MESSAGE };
  }
  if (deps.bench?.simpleLines === true) renderer.setReducedDetail(true);

  // ---- The shell's own signals ----
  const geometry = signal<HallGeometry | null>(null);
  const pose = signal<Pose | null>(navigation.pose);
  const anchor = signal<Pixel | null>(null);
  const viewport = signal<ViewportSize>(sizeOf(canvas));
  const drawnLinks = signal<ReadonlySet<LinkKey>>(new Set());
  const focusRequest = signal<HallFocusTarget | null>(null);
  const tooltip = signal<TooltipTarget | null>(null);
  const announcement = signal<Announcement | null>(null);
  const details = signal<DetailsTarget | null>(null);
  const overviewOpen = signal(false);
  const reducedDetail = signal(settings.get().reducedDetailMode);

  /** The anchor and the drawn Links of the panel in Interactive_Mode, for the current camera. */
  const updatePanelView = (): void => {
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
    );
    anchor.value = interactiveFaceAnchor(hall, panel, cameraViewProjection(camera), size);
    drawnLinks.value = new Set(visibleLinks(state, hall, camera, frameSettings()));
  };

  sync = new HallSync({
    store,
    layers: renderer.layers,
    onGeometry: (next) => {
      navigation.setGeometry(next);
      geometry.value = next;
      updatePanelView();
    },
  });
  const unpose = navigation.onPoseChange((next) => {
    pose.value = next;
    updatePanelView();
  });

  // ---- Input and focus ----
  const input = createInputController({
    source: domInputSource({ region: hallRegion, canvas }),
    store,
    navigation,
    settings,
    viewport: () => viewport.peek(),
    frames: deps.navigationClock,
    effects: {
      showTooltip: (target) => {
        tooltip.value = target;
      },
      announce: (text) => {
        announcement.value = nextAnnouncement(announcement.peek(), text);
      },
      focusHallTarget: (target) => {
        if (target === null || target.kind === "panel") {
          canvas.focus();
          return;
        }
        focusRequest.value = null;
        focusRequest.value = target;
      },
      focusOverlays: () => {
        const first = [...overlayHost.querySelectorAll<HTMLElement>(TABBABLE)].find(
          (element) => element.tabIndex >= 0,
        );
        first?.focus();
      },
      openOverviewMap: () => {
        overviewOpen.value = !overviewOpen.peek();
      },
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

  /** Faces the Front_Panel or the Rear_Panel of the Equipment item (Req 2.8, 5.9). */
  const moveToPanel = (equipment: EntityKey, face: PanelFace): void => {
    if (face === "rear") navigation.faceRearPanel(equipment);
    else navigation.goTo(equipment);
  };

  const disposers: (() => void)[] = [
    // The store's current Data_Hall is the open set that the session reports (Req 6.12).
    effect(() => {
      const current = store.currentDataHall.value;
      if (current === null) session.leaveDataHall();
      else session.openDataHall(current);
    }),
    // The panel in Interactive_Mode follows the hall and the View_Layers (Req 4.8).
    effect(() => {
      void store.interactive.value;
      void store.hallVersion.value;
      void store.layersOn.value;
      void viewport.value;
      updatePanelView();
    }),
  ];
  const unresize = deps.observeResize?.(canvas, () => {
    const size = sizeOf(canvas);
    const previous = viewport.peek();
    if (size.width !== previous.width || size.height !== previous.height) viewport.value = size;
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
    viewport,
    drawnLinks,
    focusRequest,
    tooltip,
    announcement,
    details,
    overviewOpen,
    reducedDetail,
    actions: {
      openDataHall: (id) => {
        details.value = null;
        navigation.openDataHall(id);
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
      goTo: (target) => {
        moveToPanel(target.equipment, target.face);
      },
      nextIssue: (target) => {
        moveToPanel(target.entityKey, target.face);
      },
      moveTo: (point) => {
        navigation.moveToPoint(point);
      },
      acceptReducedDetail: () => {
        setReducedDetailMode(settings, true);
        renderer.setReducedDetail(true);
        reducedDetail.value = true;
      },
      goToRearPanel: (entityKey) => {
        if (navigation.faceRearPanel(entityKey)) store.enterInteractive(entityKey, "rear");
      },
      panelFocused: (target) => input.panelFocused(target),
      panelTabOrder: (panel) => input.panelTabOrder(panel),
    },
  };
  render(h(HallLayer, { model }), panelHost);
  render(h(OverlayShell, { model }), overlayHost);

  renderer.start();
  session.start();

  let disposed = false;
  const client: RackwalkClient = {
    store,
    settings,
    session,
    navigation,
    input,
    registry,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      session.dispose();
      for (const dispose of disposers) dispose();
      unresize?.();
      unpose();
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
