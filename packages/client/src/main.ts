// The Rackwalk_Client entry point (hall-view tasks.md, task 17.1; access-and-audit tasks.md, task
// 11.8). It supplies the browser's globals and the three.js renderer to `startClient`, which
// fetches the SessionInfo and then composes and starts the client through `bootstrap`. When the
// page URL holds `bench`, the bench mode (`bench/bench-mode.ts`, task 19.1) is loaded through a
// dynamic `import()`, so the main chunk does not carry it, and runs `startClient` with its hooks.
// The bundled font is loaded before the renderer factory is handed over (hall-polish task 12.1).
import {
  type BenchHooks,
  type BootstrapElements,
  type StartResult,
  startClient,
} from "./app/bootstrap.js";
import { loadThreeRenderer } from "./app/bootstrap-three.js";
import {
  browserNavigationClock,
  systemPrefersReducedMotion,
} from "./navigation/navigation-controller.js";
import { browserStorage } from "./settings/settings.js";
import type { TransportLogger } from "./transport/backend-client.js";

function element<E extends HTMLElement>(id: string, type: new () => E): E {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`The page has no #${id} element.`);
  return found;
}

const elements: BootstrapElements = {
  hallRegion: element("hall-view", HTMLElement),
  canvas: element("hall-canvas", HTMLCanvasElement),
  panelHost: element("hall-panel", HTMLElement),
  overlayHost: element("overlay-root", HTMLElement),
};

const logger: TransportLogger = {
  warn: (message, detail) => console.warn(message, detail ?? {}),
};

// The bundled font loads from the page's start; the renderer factory waits for it, so the glyph
// atlas is never built before it (hall-polish design choice 10). It never rejects.
const rendererReady = loadThreeRenderer({
  FontFace: window.FontFace,
  fonts: document.fonts,
  logger,
});

async function start(bench?: BenchHooks): Promise<StartResult> {
  // `localStorage` holds the settings of the browser from before access-and-audit, which move to
  // the backend once, and the once-per-Session flag of the Reduced_Detail_Mode offer.
  const storage = browserStorage(window);
  const createRenderer = await rendererReady;
  return startClient({
    ...(bench === undefined ? {} : { bench }),
    document,
    elements,
    baseUrl: window.location.origin,
    fetch: (input, init) => window.fetch(input, init),
    WebSocket: window.WebSocket,
    storage,
    offerStorage: storage,
    location: window.location,
    // The View_Link of the open Data_Hall replaces the current history entry (hall-polish Req 18.1).
    history: window.history,
    // `navigator.clipboard` is absent outside secure contexts.
    ...(navigator.clipboard === undefined ? {} : { clipboard: navigator.clipboard }),
    navigate: (url) => window.location.assign(url),
    openWindow: (url, target, features) => window.open(url, target, features),
    createRenderer,
    logger,
    timers: {
      setTimeout: (callback, ms) => window.setTimeout(callback, ms),
      clearTimeout: (handle) => window.clearTimeout(handle as number),
      setInterval: (callback, ms) => window.setInterval(callback, ms),
      clearInterval: (handle) => window.clearInterval(handle as number),
    },
    now: () => Date.now(),
    random: () => Math.random(),
    navigationClock: browserNavigationClock(),
    prefersReducedMotion: () => systemPrefersReducedMotion(window),
    observeResize: (target, onResize) => {
      const observer = new ResizeObserver(() => onResize());
      observer.observe(target);
      return () => observer.disconnect();
    },
    // The generated sound (hall-polish task 32.8); a browser without Web Audio plays none.
    AudioContext: typeof window.AudioContext === "function" ? window.AudioContext : null,
  });
}

if (new URLSearchParams(window.location.search).has("bench")) {
  import("./bench/bench-mode.js").then(
    ({ startBenchMode }) => startBenchMode(window, start),
    (error: unknown) => console.warn("The bench mode could not be loaded.", error),
  );
} else {
  start().catch((error: unknown) => console.warn("The Rackwalk_Client did not start.", error));
}
