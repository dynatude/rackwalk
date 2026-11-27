// The Rackwalk_Client entry point (hall-view tasks.md, task 17.1). It supplies the browser's
// globals and the three.js renderer to `bootstrap`, which composes and starts the client. When the
// page URL holds `bench`, the bench mode (`bench/bench-mode.ts`, task 19.1) is loaded through a
// dynamic `import()`, so the main chunk does not carry it, and runs `bootstrap` with its hooks.
import {
  type BenchHooks,
  type BootstrapElements,
  type BootstrapResult,
  bootstrap,
} from "./app/bootstrap.js";
import { createThreeRenderer } from "./app/bootstrap-three.js";
import {
  browserNavigationClock,
  systemPrefersReducedMotion,
} from "./navigation/navigation-controller.js";
import { browserStorage } from "./settings/settings.js";

function element<E extends HTMLElement>(id: string, type: new () => E): E {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`The page has no #${id} element.`);
  return found;
}

/** `sessionStorage`, or null where reading it throws (a security error). */
function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const elements: BootstrapElements = {
  hallRegion: element("hall-view", HTMLElement),
  canvas: element("hall-canvas", HTMLCanvasElement),
  panelHost: element("hall-panel", HTMLElement),
  overlayHost: element("overlay-root", HTMLElement),
};

function start(bench?: BenchHooks): BootstrapResult {
  return bootstrap({
    ...(bench === undefined ? {} : { bench }),
    document,
    elements,
    baseUrl: window.location.origin,
    fetch: (input, init) => window.fetch(input, init),
    WebSocket: window.WebSocket,
    storage: browserStorage(window),
    offerStorage: sessionStorageOrNull(),
    createRenderer: createThreeRenderer,
    logger: { warn: (message, detail) => console.warn(message, detail ?? {}) },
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
  });
}

if (new URLSearchParams(window.location.search).has("bench")) {
  import("./bench/bench-mode.js").then(
    ({ startBenchMode }) => startBenchMode(window, start),
    (error: unknown) => console.warn("The bench mode could not be loaded.", error),
  );
} else {
  start();
}
