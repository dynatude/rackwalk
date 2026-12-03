// The client benchmark of hall-view Requirement 8, criteria 1 to 3 (hall-view tasks.md, task 19.4;
// design.md, design choice 26; `.kiro/specs/hall-view/rendering-spike.md`, "Not Yet Measured"). A
// run-once script: `npm run bench:client` at the root runs it through
// `vitest.client-bench.config.ts`, and neither `npm test` nor `npm run bench` runs it. It prints the
// measurements in a table and fails when a bound of Requirement 8, criteria 1 to 3 is exceeded,
// unless `RACKWALK_BENCH_REPORT_ONLY` is set, for machines below the Reference_Hardware. It never
// loosens a bound. Build the backend (`npm run build`) and the client
// (`npm run build --workspace=@rackwalk/client`) first; the Playwright browsers are installed once
// by a developer (`npx playwright install chromium`, and `firefox` or `webkit` where wanted).
//
// The Data_Hall. The scale hall of `bench/support/scale-hall.ts` (task 19.3), which the Requirement
// 7 benchmark also uses: the backend in-process with the Compute_Extension and the fixture
// Extension at `FIXTURE_SCALE_COUNTS`, one Data_Hall at the scale target, Migration_Rate and
// Fault_Rate 0, and a Refresh_Interval of 300 seconds, serving the built Rackwalk_Client at `/`.
// The fixture kinds have no client appearances, so they draw in the plain fallback appearances,
// the heaviest text case (design choice 26). That is the `fixture` profile, the default;
// `RACKWALK_BENCH_PROFILE=generic` runs the walks against the `generic` profile (generic-resources
// design choice 16): the Compute_Extension and the Generic_Extension with 20,000 Generic_Resources
// in at least 502 Generic_Racks, and an update of 500 VMs and 500 Generic_Resources.
// `RACKWALK_BENCH_PROFILE=network` runs them against the `network` profile (network-topology
// design choice 14; Requirement 12, criterion 3): the Compute_Extension and the Network_Extension
// with 416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, and
// 4,000 Networks, drawn in the real network appearances, and an update of 500 Virtual_Interfaces
// to Disconnected and 500 Network_Ports to Down. The scale hall checks the profile's counts before
// anything is measured, and the report names the profile and the profile's own counts
// (`scaleCountsLine`). The bounds are the same for every profile.
//
// `RACKWALK_BENCH_PROFILE=virtual-switch` runs them against the `virtual-switch` profile
// (network-topology design choice 24; Requirement 12, criterion 5): the `network` profile's walks
// with the Network_Layer on, at 4,412 Switches (3,996 Virtual_Switches), 132,760 Network_Ports, and
// 80,000 Virtual_Links, plus a `reduced` walk (`?bench=update,reduced`) with the
// Reduced_Detail_Mode active, so the report gives the slowest 60-second window with the mode
// inactive and active. The bounds stay those of Requirement 8, criteria 1 to 3, held by `main`.
//
// The `all` profile (hall-polish tasks.md, task 34.2; Requirement 27, criteria 1 to 5, 7, and 8):
// `RACKWALK_BENCH_PROFILE=all` runs the walks against the Compute_Extension, the Network_Extension,
// and the Generic_Extension together at the full scale target of Assumption 7 (task 34.1), with the
// View_Layers of all three Extensions turned on by name, every effect on, and every other setting
// at its default. Its walks are `main`, as below; `reduced` (`?bench=reduced,update`), the
// Reduced_Detail_Mode active as the Settings_Panel turns it on; one `row-<row>` walk
// (`?bench=update&rows=<row>`) for each row of the Requirement 27 table that changes what is drawn
// (`REDUCED_DETAIL_ROWS` of the client's `render-model/draw-set.ts`), with that row's
// Reduced_Detail treatment applied alone and the mode inactive; and `nocull`. Each of these walks but
// `nocull` gets its own 1,000-change update halfway, so that every walk is compared with `main`
// like for like. The report gives each 60-second window and the slowest of every walk; the time to
// a navigable Hall_View, with the Arrival_Transition counted as navigable from its first frame; the
// update from receipt to the frame that shows it with its Change_Pulses; and the draw calls per
// frame from the renderer's counters (`renderer.info`). It fails on a bound of Requirement 27,
// criteria 2 to 5 and 8, unless `RACKWALK_BENCH_REPORT_ONLY` is set: the slowest window of `main` at
// least 30 frames per second (2), navigable within 15 seconds at 50 Mbps (3), the update shown
// within 1 second with its Change_Pulses (4), at most 200 draw calls in every frame of `main`,
// `reduced`, and the row walks (5), and the slowest window of `reduced` at least that of `main` (8).
// A walk whose page does not have every declared View_Layer on, or does not apply the requested
// rows, stops the run, because its numbers would not measure Requirement 27.
//
// At 30 Rack_Slots (hall-polish task 66.2; Requirement 40, criteria 5 and 6; Requirement 46,
// criteria 4 and 5): the `all` profile runs with VM_Slots_Per_Rack at its default of 30, which the
// scale hall checks, and the report gives the Racks of each Rack_Kind, as served and as the page
// of `main` drew them, with the frame rates. The row walks also turn off each row of the
// Requirement 46 table on its own (`REQUIREMENT_46_ROWS`: the Pattern_Zone tone and the
// Relief_Highlight), with every other effect of Requirements 29 to 45 drawn, reported as 46.5; the
// bounds of Requirement 27, criteria 2 to 5 hold at 30 Rack_Slots as before.
//
// The browser. One browser for the whole run, chosen by `RACKWALK_BENCH_BROWSER`: `chromium` (the
// default; Playwright's Chromium in its full build, the `chromium` channel), `msedge` (the installed
// Edge), `firefox`, or `webkit` (Playwright's WebKit, the engine of Safari). It runs headless unless
// `RACKWALK_BENCH_HEADED` is set; a headless browser may draw WebGL in software, which the GPU
// renderer string of the report shows. Each walk runs in a new browser context at 1920×1080 with a
// device scale factor of 1 and default Rackwalk_Settings, so every View_Layer is on and the
// Component_Draw_Distance is at its default of 10 m. With the `network` profile, the signed-in
// Administrator's stored Rackwalk_Settings are the defaults with the Network_Layer turned on by
// name (`turnViewLayersOn`, through `PUT /api/settings`, read back through `GET /api/session`),
// so the walk runs with the Network_Layer on whatever the client's defaults become
// (Requirement 12, criterion 3). The page opens the Data_Hall in the client's
// bench mode (`?bench`, `packages/client/src/bench/bench-mode.ts`), which walks the
// Benchmark_Walk and puts its results on `window.__rackwalkBench`; the script polls them.
//
// The walks, in this order:
// 1. `main` (`?bench=update`): the connection is throttled to 50 Mbps down and up through the Chrome
//    DevTools Protocol (Chromium and Edge only; Firefox and WebKit run unthrottled, and the report
//    says so and holds no bound to the load time), and the page loads from a new context with an
//    empty cache. It gives the time from navigation start to the first navigable frame (8.2,
//    15 seconds) and the Benchmark_Walk with every 60-second window and the slowest (8.1, at least
//    30 frames per second). Halfway through the walk, `deliverChangedItems` delivers 1,000
//    Change_Events through the probe at once, and the State_Sync sends them as one update; the
//    bench mode times it from the receipt in the client to the first frame that shows it (8.3,
//    1 second). The report also gives, without a bound, the time from the delivery of the first
//    Change_Event to the receipt in the client, from the two clocks' epoch times.
// 2. `lines` (`?bench=lines`): Links as simple lines without multisampling, as in the
//    Reduced_Detail_Mode, unthrottled: the owed spike items on Link cost (finding 5) and on what the
//    Reduced_Detail_Mode gains.
// 3. `nocull` (`?bench=nocull`): nothing is culled against the view, unthrottled: the owed spike
//    item on what the view cull gains.
// The two variant walks are measured and compared with `main` but hold no bound of their own.
//
// The report prints the browser and its version, the GPU renderer string, whether the browser ran
// headless, and the machine's CPU and memory. Nothing is left running: the browser and the backend
// stop in `finally`.
import { arch, cpus, platform, release, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import {
  ACCESS_ROUTES,
  DEFAULT_SETTINGS,
  type RackwalkSettings,
  type SessionInfo,
} from "@rackwalk/contract";
import { GENERIC_EXTENSION_NAME } from "@rackwalk/extension-generic";
import { NETWORK_EXTENSION_NAME } from "@rackwalk/extension-network";
import { type Browser, chromium, firefox, type Page, webkit } from "playwright";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE_NAME } from "../../src/auth/gate.js";
import { COMPUTE_EXTENSION_NAME } from "../../src/extensions/compute-name.js";
import {
  benchProfile,
  CHANGED_ITEMS,
  type RackKindCount,
  rackCountsLine,
  type ScaleHallProfile,
  type StartedScaleHall,
  scaleCountsLine,
  startScaleHall,
} from "../support/scale-hall.js";

// ---------------------------------------------------------------------------------------------
// The bounds and the setup
// ---------------------------------------------------------------------------------------------

/** Req 8.1: at least 30 frames per second over each 60 consecutive seconds of the walk. */
const BOUND_8_1_FPS = 30;
/** Req 8.2: a navigable Hall_View within 15 seconds over a 50 Mbps connection. */
const BOUND_8_2_MS = 15_000;
/** Req 8.3: an update of up to 1,000 changes shown within 1 second of receipt. */
const BOUND_8_3_MS = 1_000;
/** hall-polish Req 27.5: at most 200 draw calls per frame at the full scale target. */
const BOUND_27_5_DRAW_CALLS = 200;

/**
 * The rows of the Requirement 27 table that change what is drawn, as the client's
 * `REDUCED_DETAIL_ROWS` (`packages/client/src/render-model/draw-set.ts`) names them; the backend
 * does not depend on the client package, and a walk whose page does not apply its row stops the run.
 */
const REQUIREMENT_27_ROWS = [
  "slotNumbers",
  "faceFineDetail",
  "perforation",
  "lightFixtures",
  "lighting",
  "rearFittings",
  "linkStyle",
] as const;

/**
 * The rows of the hall-polish Requirement 46 table that change what is drawn (task 66.1), as the
 * client's `REDUCED_DETAIL_ROWS` names them; each is turned off on its own in a walk of its own
 * (Requirement 46, criterion 5; task 66.2).
 */
const REQUIREMENT_46_ROWS = ["patternZoneTone", "reliefHighlight"] as const;

const REDUCED_DETAIL_ROWS = [...REQUIREMENT_27_ROWS, ...REQUIREMENT_46_ROWS] as const;

type ReducedDetailRow = (typeof REDUCED_DETAIL_ROWS)[number];

/** What each row of `REDUCED_DETAIL_ROWS` leaves out, for the report. */
const REDUCED_DETAIL_ROW_LABELS: Readonly<Record<ReducedDetailRow, string>> = {
  slotNumbers: "Rack_Slot numbers left out",
  faceFineDetail: "vent slots, drive bays, port outlines, drive sleds left out",
  perforation: "Cold_Aisle perforation left out",
  lightFixtures: "Light_Fixtures as unlit strips",
  lighting: "pools of light, sheen, contact shadows, shadows between units, glow left out",
  rearFittings: "power strips and cable managers left out",
  linkStyle: "Links as simple lines",
  patternZoneTone: "Pattern_Zone lights and details of servers and Switches as the average tone",
  reliefHighlight: "Relief_Highlight left out",
};

/** Req 8.2: 50 Mbps, in bytes per second as the DevTools Protocol takes it. */
const THROTTLE_BYTES_PER_SECOND = 50_000_000 / 8;

const VIEWPORT = { width: 1920, height: 1080 } as const;

/** How long a page may take from navigation to the first navigable frame. */
const LOAD_LIMIT_MS = 15 * 60_000;
/** How long a walk may overrun its duration, for frames that take seconds each. */
const WALK_OVERRUN_MS = 15 * 60_000;
/** How long the update may take from delivery to its frame in the client. */
const UPDATE_LIMIT_MS = 10 * 60_000;
const POLL_MS = 500;

type BrowserChoice = "chromium" | "msedge" | "firefox" | "webkit";

function isSet(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

function browserChoice(): BrowserChoice {
  const value = (process.env.RACKWALK_BENCH_BROWSER ?? "chromium").trim().toLowerCase();
  switch (value) {
    case "":
    case "chromium":
      return "chromium";
    case "edge":
    case "msedge":
      return "msedge";
    case "firefox":
      return "firefox";
    case "webkit":
    case "safari":
      return "webkit";
    default:
      throw new Error(
        `RACKWALK_BENCH_BROWSER is "${value}"; expected chromium, msedge, firefox, or webkit`,
      );
  }
}

/** Keeps the page's animation frames and timers running when the window is not in front. */
const CHROMIUM_ARGS = [
  "--ignore-gpu-blocklist",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
];

function launch(choice: BrowserChoice, headless: boolean): Promise<Browser> {
  switch (choice) {
    case "chromium":
      return chromium.launch({ channel: "chromium", headless, args: CHROMIUM_ARGS });
    case "msedge":
      return chromium.launch({ channel: "msedge", headless, args: CHROMIUM_ARGS });
    case "firefox":
      return firefox.launch({ headless });
    case "webkit":
      return webkit.launch({ headless });
  }
}

// ---------------------------------------------------------------------------------------------
// The bench results of the page (`BenchResults` of `packages/client/src/bench/bench-mode.ts`, as
// the page serializes them; the backend does not depend on the client package)
// ---------------------------------------------------------------------------------------------

interface WindowAverage {
  readonly start: number;
  readonly end: number;
  readonly frames: number;
  readonly fps: number;
}

interface WindowStats {
  readonly frames: number;
  readonly duration: number;
  readonly averageFps: number;
  readonly windows: readonly WindowAverage[];
  readonly slowestWindow: WindowAverage | null;
  readonly frameTimes: {
    readonly percentiles: Readonly<Record<"50" | "90" | "95" | "99", number>>;
    readonly max: number;
    readonly mean: number;
  } | null;
  readonly longestBelowLowFps: number;
}

interface UpdateTiming {
  readonly receivedAt: number;
  readonly shownAt: number | null;
  readonly latency: number | null;
  readonly changes: number;
  /** Whether a Change_Pulse ran in the frame that showed the update; null before that frame. */
  readonly pulsing: boolean | null;
}

interface DrawCallStats {
  readonly frames: number;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
}

interface BenchSnapshot {
  readonly status: "loading" | "warming-up" | "walking" | "done" | "failed";
  readonly variants: readonly string[];
  readonly reducedRows: readonly string[];
  readonly error: string | null;
  readonly dataHall: string | null;
  readonly navigable: number | null;
  /** Whether the Arrival_Transition played in the first frame that drew the Data_Hall. */
  readonly arrival: boolean | null;
  readonly viewLayers: {
    readonly declared: readonly string[];
    readonly on: readonly string[];
  } | null;
  readonly drawCalls: DrawCallStats | null;
  readonly walk: {
    readonly lapDuration: number;
    readonly laps: number;
    readonly duration: number;
    readonly row: string | null;
    readonly target: {
      readonly rack: string;
      readonly face: string;
      readonly components: number;
    } | null;
  } | null;
  /** The floor inside the walls and the length of one lap of the walk, in metres. */
  readonly floor: {
    readonly width: number;
    readonly depth: number;
    readonly loopLength: number;
  } | null;
  /** The Racks of each Rack_Kind that the page drew (`benchRackCounts`); null until navigable. */
  readonly racks: readonly RackKindCount[] | null;
  readonly walkStartedAt: number | null;
  readonly walkEndedAt: number | null;
  readonly hiddenIntervals: readonly { readonly start: number; readonly end: number }[];
  readonly stats: WindowStats | null;
  readonly updates: readonly UpdateTiming[];
}

/** The page's WebGL 2 vendor and renderer, unmasked where the browser allows it. */
const GPU_SCRIPT = `(() => {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  if (!gl) return "no WebGL 2 context";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const vendor = info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
  const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return String(vendor) + " / " + String(renderer);
})()`;

function snapshotOf(page: Page): Promise<BenchSnapshot | null> {
  return page.evaluate<BenchSnapshot | null>("window.__rackwalkBench ?? null");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls the page's bench results until `done` holds or the bench mode failed. */
async function pollPage(
  page: Page,
  done: (snapshot: BenchSnapshot) => boolean,
  limitMs: number,
  what: string,
): Promise<BenchSnapshot> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const snapshot = await snapshotOf(page);
    if (snapshot !== null && (snapshot.status === "failed" || done(snapshot))) return snapshot;
    if (performance.now() > deadline) {
      throw new Error(
        `timed out after ${limitMs} ms waiting for ${what} (bench status: ${snapshot?.status ?? "no bench results"})`,
      );
    }
    await sleep(POLL_MS);
  }
}

// ---------------------------------------------------------------------------------------------
// The View_Layers of the walk
// ---------------------------------------------------------------------------------------------

/**
 * The Extensions whose View_Layers the profile turns on by name in the User's stored
 * Rackwalk_Settings (file header, "The browser"); the other profiles walk with the defaults.
 */
const PROFILE_VIEW_LAYERS: Readonly<Record<ScaleHallProfile, readonly string[]>> = {
  fixture: [],
  generic: [],
  network: [NETWORK_EXTENSION_NAME],
  "virtual-switch": [NETWORK_EXTENSION_NAME],
  // Every View_Layer on (hall-polish Requirement 27, criterion 2): those of all three Extensions.
  all: [COMPUTE_EXTENSION_NAME, NETWORK_EXTENSION_NAME, GENERIC_EXTENSION_NAME],
};

/**
 * Stores the Rackwalk_Settings of the scale hall's Administrator as the defaults with the
 * View_Layers of `extensions` on, through `PUT /api/settings` as the client sends them, and reads
 * them back through `GET /api/session`, from which the client takes them at startup. Throws where
 * the backend does not store them.
 */
async function turnViewLayersOn(
  hall: StartedScaleHall,
  extensions: readonly string[],
): Promise<void> {
  const settings: RackwalkSettings = {
    ...DEFAULT_SETTINGS,
    viewLayersOn: Object.fromEntries(extensions.map((name) => [name, true])),
  };
  const stored = await fetch(`${hall.address.url}${ACCESS_ROUTES.settings}`, {
    method: "PUT",
    headers: { ...hall.user.headers, "content-type": "application/json" },
    body: JSON.stringify(settings),
  });
  if (stored.status !== 204) {
    throw new Error(
      `PUT ${ACCESS_ROUTES.settings} answered ${stored.status}: ${(await stored.text()).slice(0, 500)}`,
    );
  }
  const session = await fetch(`${hall.address.url}${ACCESS_ROUTES.session}`, {
    headers: { cookie: hall.user.cookie },
  });
  if (session.status !== 200) {
    throw new Error(`GET ${ACCESS_ROUTES.session} answered ${session.status}`);
  }
  const info = (await session.json()) as SessionInfo;
  const off = extensions.filter((name) => info.settings?.viewLayersOn[name] !== true);
  if (off.length > 0) {
    throw new Error(
      `the stored Rackwalk_Settings do not turn on the View_Layer of ${off.join(", ")}`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// One walk
// ---------------------------------------------------------------------------------------------

interface WalkSpec {
  readonly name: string;
  readonly variants: readonly ("lines" | "nocull" | "update" | "reduced")[];
  /** The Reduced_Detail rows applied with the mode inactive (the page's `rows` option). */
  readonly rows?: readonly ReducedDetailRow[];
  readonly throttle: boolean;
  readonly deliverUpdate: boolean;
  /** Whether the page must have every declared View_Layer on (hall-polish Req 27.2). */
  readonly allLayersOn?: boolean;
}

/** The update delivered during a walk, as both clocks saw it. */
interface Delivered {
  readonly events: number;
  /** Epoch milliseconds of the delivery of the first Change_Event, on the backend's clock. */
  readonly deliveredAtEpoch: number;
  /** The page's `performance.timeOrigin`, epoch milliseconds. */
  readonly pageOrigin: number;
}

interface WalkRun {
  readonly spec: WalkSpec;
  readonly snapshot: BenchSnapshot;
  readonly throttled: boolean;
  readonly delivered: Delivered | null;
  readonly gpu: string;
  readonly errors: readonly string[];
}

function chromiumBased(choice: BrowserChoice): boolean {
  return choice === "chromium" || choice === "msedge";
}

/** Throws where the page does not walk as `spec` asks: its rows, and every View_Layer on. */
function checkWalkSetup(spec: WalkSpec, snapshot: BenchSnapshot): void {
  const rows = spec.rows ?? [];
  if (
    snapshot.reducedRows.length !== rows.length ||
    rows.some((row) => !snapshot.reducedRows.includes(row))
  ) {
    throw new Error(
      `${spec.name}: the page applies the Reduced_Detail rows [${snapshot.reducedRows.join(", ")}], ` +
        `not [${rows.join(", ")}]; check REDUCED_DETAIL_ROWS against the client's draw-set.ts`,
    );
  }
  if (spec.allLayersOn !== true) return;
  const layers = snapshot.viewLayers;
  const off =
    layers === null ? ["(not read)"] : layers.declared.filter((name) => !layers.on.includes(name));
  if (off.length > 0) {
    throw new Error(
      `${spec.name}: the View_Layer of ${off.join(", ")} is off; every View_Layer must be on`,
    );
  }
}

async function runWalk(
  browser: Browser,
  choice: BrowserChoice,
  hall: StartedScaleHall,
  spec: WalkSpec,
  round: number,
  progress: (step: string) => void,
): Promise<WalkRun> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  try {
    // Every page and route sits behind the access gate since access-and-audit, and the fake
    // Identity_Provider has no sign-in page a browser could reach, so the context starts with the
    // Session cookie of the Administrator that `startScaleHall` signed in. The cookie carries the
    // attributes that the backend sets (`__Host-` needs `Secure` and `Path=/`); browsers send a
    // `Secure` cookie to the loopback address over plain HTTP. The browser's own `Origin` header
    // on the socket is the scale hall's `server.publicUrl`.
    await context.addCookies([
      {
        name: SESSION_COOKIE_NAME,
        value: hall.user.cookieValue,
        domain: new URL(hall.address.url).hostname,
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    let throttled = false;
    if (spec.throttle && chromiumBased(choice)) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: THROTTLE_BYTES_PER_SECOND,
        uploadThroughput: THROTTLE_BYTES_PER_SECOND,
      });
      throttled = true;
    }
    const variants = spec.variants.length > 0 ? `bench=${spec.variants.join(",")}` : "bench";
    const query =
      spec.rows === undefined || spec.rows.length === 0
        ? variants
        : `${variants}&rows=${spec.rows.join(",")}`;
    const url = `${hall.address.url}/?${query}&hall=${encodeURIComponent(hall.hallId)}`;
    progress(`${spec.name}: opening ${url}${throttled ? " at 50 Mbps" : ""}`);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_LIMIT_MS });
    let snapshot = await pollPage(
      page,
      ({ status }) => status === "walking" || status === "done",
      LOAD_LIMIT_MS,
      `${spec.name}: the first navigable frame and the warm-up`,
    );
    if (snapshot.status === "failed") {
      throw new Error(`${spec.name}: the bench mode failed: ${snapshot.error ?? "no message"}`);
    }
    const walk = snapshot.walk;
    const walkStartedAt = snapshot.walkStartedAt;
    if (walk === null || walkStartedAt === null) {
      throw new Error(`${spec.name}: the walk started without its path`);
    }
    checkWalkSetup(spec, snapshot);
    progress(
      `${spec.name}: navigable at ${snapshot.navigable ?? Number.NaN} ms; walking ${Math.round(walk.duration / 1000)} s`,
    );

    let delivered: Delivered | null = null;
    if (spec.deliverUpdate) {
      const halfway = walkStartedAt + walk.duration / 2;
      const deadline = performance.now() + walk.duration + WALK_OVERRUN_MS;
      while ((await page.evaluate<number>("performance.now()")) < halfway) {
        if (performance.now() > deadline) throw new Error(`${spec.name}: the walk did not advance`);
        await sleep(POLL_MS);
      }
      const pageOrigin = await page.evaluate<number>("performance.timeOrigin");
      const { events, deliveredAt } = hall.deliverChangedItems(round);
      delivered = {
        events: events.length,
        deliveredAtEpoch: performance.timeOrigin + deliveredAt,
        pageOrigin,
      };
      progress(`${spec.name}: delivered ${events.length} Change_Events halfway through the walk`);
    }

    snapshot = await pollPage(
      page,
      ({ status }) => status === "done",
      walk.duration + WALK_OVERRUN_MS,
      `${spec.name}: the end of the walk`,
    );
    if (snapshot.status === "failed") {
      throw new Error(`${spec.name}: the bench mode failed: ${snapshot.error ?? "no message"}`);
    }
    if (spec.deliverUpdate) {
      snapshot = await pollPage(
        page,
        ({ updates }) => updates.length > 0 && updates.every(({ latency }) => latency !== null),
        UPDATE_LIMIT_MS,
        `${spec.name}: the frame that shows the update`,
      );
    }
    const gpu = await page.evaluate<string>(GPU_SCRIPT);
    progress(`${spec.name}: done`);
    return { spec, snapshot, throttled, delivered, gpu, errors };
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------

interface Bound {
  /** "max": the value may not exceed the bound; "min": the value may not fall below it. */
  readonly kind: "max" | "min";
  readonly value: number;
}

interface Row {
  readonly measurement: string;
  readonly value: number;
  readonly unit: "ms" | "fps" | "%" | "calls";
  readonly bound?: Bound;
}

function passes(row: Row): boolean {
  if (row.bound === undefined) return true;
  if (!Number.isFinite(row.value)) return false;
  return row.bound.kind === "max" ? row.value <= row.bound.value : row.value >= row.bound.value;
}

function formatValue(value: number, unit: Row["unit"]): string {
  if (!Number.isFinite(value)) return "n/a";
  const digits = unit === "ms" || unit === "calls" ? 0 : 1;
  return `${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}`;
}

function formatRows(rows: readonly Row[]): string {
  const width = Math.max(...rows.map(({ measurement }) => measurement.length));
  const header = `${"Measurement".padEnd(width)}  ${"Value".padStart(12)}  ${"Bound".padStart(14)}  Result`;
  const lines = rows.map((row) => {
    const bound =
      row.bound === undefined
        ? ""
        : `${row.bound.kind === "max" ? "<=" : ">="} ${formatValue(row.bound.value, row.unit)}`;
    const result = row.bound === undefined ? "" : passes(row) ? "pass" : "FAIL";
    return `${row.measurement.padEnd(width)}  ${formatValue(row.value, row.unit).padStart(12)}  ${bound.padStart(14)}  ${result}`;
  });
  return [header, "-".repeat(header.length), ...lines].join("\n");
}

function machine(): string {
  const cpu = cpus();
  return (
    `${cpu[0]?.model.trim() ?? "unknown CPU"}, ${cpu.length} logical CPUs, ` +
    `${Math.round(totalmem() / 2 ** 30)} GB RAM, ${platform()} ${release()} ${arch()}, Node ${process.version}`
  );
}

/** The rows of one walk's statistics; the slowest window is held to 8.1 where `bounded`. */
function walkRows(label: string, stats: WindowStats | null, bounded: boolean): Row[] {
  if (stats === null) {
    return [{ measurement: `${label}: no statistics`, value: Number.NaN, unit: "fps" }];
  }
  const slowest: Row = {
    measurement: `${label}: slowest 60 s window`,
    value: stats.slowestWindow?.fps ?? Number.NaN,
    unit: "fps",
    ...(bounded ? { bound: { kind: "min", value: BOUND_8_1_FPS } as const } : {}),
  };
  const rows: Row[] = [slowest];
  for (const [index, window] of stats.windows.entries()) {
    rows.push({
      measurement: `    window ${index + 1} (${Math.round(window.start / 1000)} to ${Math.round(window.end / 1000)} s)`,
      value: window.fps,
      unit: "fps",
    });
  }
  rows.push({
    measurement: `    average over ${Math.round(stats.duration / 1000)} s (${stats.frames} frames)`,
    value: stats.averageFps,
    unit: "fps",
  });
  if (stats.frameTimes !== null) {
    const { percentiles, max } = stats.frameTimes;
    rows.push(
      { measurement: "    frame time, median", value: percentiles["50"], unit: "ms" },
      { measurement: "    frame time, 95th percentile", value: percentiles["95"], unit: "ms" },
      { measurement: "    frame time, 99th percentile", value: percentiles["99"], unit: "ms" },
      { measurement: "    frame time, longest", value: max, unit: "ms" },
    );
  }
  rows.push({
    measurement: "    longest time below 20 fps",
    value: stats.longestBelowLowFps,
    unit: "ms",
  });
  return rows;
}

/** The change from `base` to `value`, in percent of `base`. */
function percentChange(value: number | undefined, base: number | undefined): number {
  if (value === undefined || base === undefined || base === 0) return Number.NaN;
  return ((value - base) / base) * 100;
}

const benchStart = performance.now();

function progress(step: string): void {
  console.log(`[bench:client +${Math.round(performance.now() - benchStart)} ms] ${step}`);
}

// ---------------------------------------------------------------------------------------------
// The benchmark
// ---------------------------------------------------------------------------------------------

/** The walks of the `fixture`, `generic`, and `network` profiles (hall-view Requirement 8). */
const REQUIREMENT_8_WALKS: readonly WalkSpec[] = [
  { name: "main", variants: ["update"], throttle: true, deliverUpdate: true },
  { name: "lines", variants: ["lines"], throttle: false, deliverUpdate: false },
  { name: "nocull", variants: ["nocull"], throttle: false, deliverUpdate: false },
];

/** The walks of the `all` profile (hall-polish Requirement 27; file header). */
const REQUIREMENT_27_WALKS: readonly WalkSpec[] = [
  { name: "main", variants: ["update"], throttle: true, deliverUpdate: true, allLayersOn: true },
  {
    name: "reduced",
    variants: ["update", "reduced"],
    throttle: false,
    deliverUpdate: true,
    allLayersOn: true,
  },
  ...REDUCED_DETAIL_ROWS.map(
    (row): WalkSpec => ({
      name: `row-${row}`,
      variants: ["update"],
      rows: [row],
      throttle: false,
      deliverUpdate: true,
      allLayersOn: true,
    }),
  ),
  {
    name: "nocull",
    variants: ["nocull"],
    throttle: false,
    deliverUpdate: false,
    allLayersOn: true,
  },
];

/**
 * The walks of the `virtual-switch` profile (network-topology design choice 24; Requirement 12,
 * criterion 5): those of hall-view Requirement 8, and `reduced`, the Reduced_Detail_Mode active,
 * with its own update halfway so that it compares with `main` like for like.
 */
const VIRTUAL_SWITCH_WALKS: readonly WalkSpec[] = [
  ...REQUIREMENT_8_WALKS,
  { name: "reduced", variants: ["update", "reduced"], throttle: false, deliverUpdate: true },
];

function walksOf(profile: ScaleHallProfile): readonly WalkSpec[] {
  if (profile === "all") return REQUIREMENT_27_WALKS;
  if (profile === "virtual-switch") return VIRTUAL_SWITCH_WALKS;
  return REQUIREMENT_8_WALKS;
}

/**
 * The rows of network-topology Requirement 12, criterion 5: the average frame rate of the slowest
 * 60 consecutive seconds of the Benchmark_Walk with the Reduced_Detail_Mode inactive (`main`) and
 * active (`reduced`). The bounds stay those of hall-view Requirement 8, which `main` carries.
 */
function virtualSwitchRows(runs: readonly WalkRun[], rows: Row[], notes: string[]): void {
  const main = runNamed(runs, "main");
  const reduced = runNamed(runs, "reduced");
  rows.push(
    {
      measurement: "12.5 slowest 60 s window, Reduced_Detail_Mode inactive (main)",
      value: main.snapshot.stats?.slowestWindow?.fps ?? Number.NaN,
      unit: "fps",
    },
    ...walkRows("12.5 reduced: Reduced_Detail_Mode active", reduced.snapshot.stats, false),
    ...updateRows("12.5 reduced:", reduced, false, false, notes),
  );
  notes.push("reduced is unthrottled, gets its own update halfway, and holds no bound of its own");
}

function runNamed(runs: readonly WalkRun[], name: string): WalkRun {
  const run = runs.find(({ spec }) => spec.name === name);
  if (run === undefined) throw new Error(`expected the ${name} walk`);
  return run;
}

/** The load row: from navigation start to the first navigable frame, bounded where throttled. */
function loadRow(label: string, run: WalkRun): Row {
  return {
    measurement: run.throttled
      ? `${label} navigation start to the first navigable frame, 50 Mbps`
      : `${label} navigation start to the first navigable frame, unthrottled (no bound)`,
    value: run.snapshot.navigable ?? Number.NaN,
    unit: "ms",
    ...(run.throttled ? { bound: { kind: "max", value: BOUND_8_2_MS } as const } : {}),
  };
}

/**
 * The rows of the walk's update: receipt to the first frame showing it, held to 1 second where
 * `bounded`; with `pulses`, a frame without a running Change_Pulse does not show the update.
 */
function updateRows(
  label: string,
  run: WalkRun,
  bounded: boolean,
  pulses: boolean,
  notes: string[],
): Row[] {
  const timing = run.snapshot.updates[0];
  const pulsed = timing?.pulsing === true;
  const rows: Row[] = [
    {
      measurement: `${label} update of ${CHANGED_ITEMS} Hall_Items: receipt to the first frame showing it${pulses ? " with its Change_Pulses" : ""}`,
      value: pulses && !pulsed ? Number.NaN : (timing?.latency ?? Number.NaN),
      unit: "ms",
      ...(bounded ? { bound: { kind: "max", value: BOUND_8_3_MS } as const } : {}),
    },
  ];
  if (timing !== undefined && run.delivered !== null) {
    rows.push({
      measurement: "    part: delivery of the first Change_Event to the receipt (no bound)",
      value: run.delivered.pageOrigin + timing.receivedAt - run.delivered.deliveredAtEpoch,
      unit: "ms",
    });
    notes.push(
      `${run.spec.name}: ${run.delivered.events} Change_Events delivered; the client timed ${run.snapshot.updates.length} update(s), ` +
        `the first with ${timing.changes} changes (Hall_Items and Health_State changes)` +
        (pulses
          ? `; a Change_Pulse ${pulsed ? "ran" : "did NOT run"} in the frame that showed it`
          : ""),
    );
  }
  return rows;
}

/** The most draw calls in one frame of the walk, from the renderer's counters. */
function mostDrawCalls(run: WalkRun): number {
  return run.snapshot.drawCalls?.max ?? Number.NaN;
}

/** The rows of hall-view Requirement 8, criteria 1 to 3, and the owed spike items. */
function requirement8Rows(
  runs: readonly WalkRun[],
  choice: BrowserChoice,
  rows: Row[],
  notes: string[],
): void {
  const main = runNamed(runs, "main");
  const lines = runNamed(runs, "lines");
  const nocull = runNamed(runs, "nocull");

  // 8.2: the load over 50 Mbps.
  rows.push(loadRow("8.2", main));
  if (!main.throttled) {
    notes.push(`${choice} has no DevTools Protocol throttling; 8.2 was measured unthrottled`);
  }

  // 8.1: the walk with every View_Layer on, the update arriving halfway.
  rows.push(...walkRows("8.1 Benchmark_Walk, every View_Layer on", main.snapshot.stats, true));

  // 8.3: the 1,000-change update.
  rows.push(...updateRows("8.3", main, true, false, notes));

  // The draw calls per frame, without a bound outside the `all` profile.
  for (const run of runs) {
    rows.push({
      measurement: `${run.spec.name}: draw calls per frame, most (no bound)`,
      value: mostDrawCalls(run),
      unit: "calls",
    });
  }

  // The owed spike measurements: Links as lines without multisampling, and no culling.
  const mainSlowest = main.snapshot.stats?.slowestWindow?.fps;
  const mainAverage = main.snapshot.stats?.averageFps;
  rows.push(
    ...walkRows("lines: Links as simple lines, no multisampling", lines.snapshot.stats, false),
  );
  rows.push(
    {
      measurement: "    gain over main, slowest window",
      value: percentChange(lines.snapshot.stats?.slowestWindow?.fps, mainSlowest),
      unit: "%",
    },
    {
      measurement: "    gain over main, average",
      value: percentChange(lines.snapshot.stats?.averageFps, mainAverage),
      unit: "%",
    },
  );
  rows.push(...nocullRows(nocull, mainSlowest, mainAverage));
  notes.push(
    "main includes the 1,000-change update halfway; lines and nocull are unthrottled and hold no bound",
  );
}

function nocullRows(
  nocull: WalkRun,
  mainSlowest: number | undefined,
  mainAverage: number | undefined,
): Row[] {
  return [
    ...walkRows("nocull: nothing culled against the view", nocull.snapshot.stats, false),
    {
      measurement: "    cull gain (main over nocull), slowest window",
      value: percentChange(mainSlowest, nocull.snapshot.stats?.slowestWindow?.fps),
      unit: "%",
    },
    {
      measurement: "    cull gain (main over nocull), average",
      value: percentChange(mainAverage, nocull.snapshot.stats?.averageFps),
      unit: "%",
    },
  ];
}

/** The rows of hall-polish Requirement 27, criteria 2 to 5, 7, and 8 (file header). */
function requirement27Rows(
  runs: readonly WalkRun[],
  choice: BrowserChoice,
  rows: Row[],
  notes: string[],
): void {
  const main = runNamed(runs, "main");
  const reduced = runNamed(runs, "reduced");
  const nocull = runNamed(runs, "nocull");
  const mainSlowest = main.snapshot.stats?.slowestWindow?.fps;
  const mainAverage = main.snapshot.stats?.averageFps;

  // 27.3: the load over 50 Mbps, the Arrival_Transition navigable from its first frame.
  rows.push(loadRow("27.3 (Arrival_Transition navigable from its first frame)", main));
  notes.push(
    `27.3: the Arrival_Transition ${main.snapshot.arrival === true ? "played" : "did not play"} in the first frame that drew the Data_Hall`,
  );
  if (!main.throttled) {
    notes.push(`${choice} has no DevTools Protocol throttling; 27.3 was measured unthrottled`);
  }

  // 27.2: the walk with the Reduced_Detail_Mode inactive, the update arriving halfway.
  rows.push(
    ...walkRows(
      "27.2 Benchmark_Walk, Reduced_Detail_Mode inactive, every View_Layer on",
      main.snapshot.stats,
      true,
    ),
  );

  // 27.4: the 1,000-change update with its Change_Pulses.
  rows.push(...updateRows("27.4", main, true, true, notes));

  // 27.5: the draw calls of every frame of every walk the Hall_Renderer draws as shipped.
  const shipped = runs.filter(({ spec }) => spec.name !== "nocull");
  rows.push({
    measurement: "27.5 draw calls per frame, most in main, reduced, and the row walks",
    value: Math.max(...shipped.map(mostDrawCalls)),
    unit: "calls",
    bound: { kind: "max", value: BOUND_27_5_DRAW_CALLS },
  });
  rows.push({
    measurement: "    main: draw calls per frame, mean",
    value: main.snapshot.drawCalls?.mean ?? Number.NaN,
    unit: "calls",
  });
  for (const run of runs) {
    rows.push({
      measurement: `    ${run.spec.name}: draw calls per frame, most`,
      value: mostDrawCalls(run),
      unit: "calls",
    });
  }

  // 27.7 and 27.8: the Reduced_Detail_Mode active.
  rows.push(
    ...walkRows("27.7 Benchmark_Walk, Reduced_Detail_Mode active", reduced.snapshot.stats, false),
  );
  rows.push({
    measurement: "27.8 Reduced_Detail_Mode active: slowest window, at least that of main",
    value: reduced.snapshot.stats?.slowestWindow?.fps ?? Number.NaN,
    unit: "fps",
    bound: { kind: "min", value: mainSlowest ?? Number.NaN },
  });
  rows.push(...updateRows("    reduced:", reduced, false, true, notes));

  // 27.7 and 46.5: each row of the tables of Requirements 27 and 46 turned off on its own, the
  // mode inactive, with every other effect of Requirements 29 to 45 drawn.
  for (const row of REDUCED_DETAIL_ROWS) {
    const run = runNamed(runs, `row-${row}`);
    const criterion = (REQUIREMENT_46_ROWS as readonly string[]).includes(row) ? "46.5" : "27.7";
    rows.push(
      ...walkRows(
        `${criterion} row ${row} turned off (${REDUCED_DETAIL_ROW_LABELS[row]})`,
        run.snapshot.stats,
        false,
      ),
      {
        measurement: "    gain over main, slowest window",
        value: percentChange(run.snapshot.stats?.slowestWindow?.fps, mainSlowest),
        unit: "%",
      },
      {
        measurement: "    gain over main, average",
        value: percentChange(run.snapshot.stats?.averageFps, mainAverage),
        unit: "%",
      },
    );
  }

  rows.push(...nocullRows(nocull, mainSlowest, mainAverage));
  notes.push(
    "Every walk but nocull gets its own 1,000-change update halfway; only main is throttled; " +
      "the walks other than main hold no bound of their own except reduced (27.8) and the draw calls (27.5)",
  );
}

describe("hall-view Requirement 8 and hall-polish Requirement 27: client rendering performance at the scale target", () => {
  it("walks the Benchmark_Walk at 30 fps or more, is navigable within 15 s at 50 Mbps, shows a 1,000-change update within 1 s, and, with the all profile, draws at most 200 draw calls per frame and is no slower with the Reduced_Detail_Mode", async () => {
    const choice = browserChoice();
    const headless = !isSet(process.env.RACKWALK_BENCH_HEADED);
    const reportOnly = isSet(process.env.RACKWALK_BENCH_REPORT_ONLY);
    const profile = benchProfile();
    const requirement27 = profile === "all";
    const title = requirement27
      ? "hall-polish Requirement 27 client benchmark (the all profile)"
      : "hall-view Requirement 8 client benchmark";
    const boundsName = requirement27
      ? "the bounds of hall-polish Requirement 27, criteria 2 to 5 and 8"
      : "the bounds of Requirement 8, criteria 1 to 3";
    const rows: Row[] = [];
    const notes: string[] = [];
    const runs: WalkRun[] = [];
    let browserLine = `${choice} (not started)`;
    let gpu = "not measured";
    let reported = false;
    const report = (): void => {
      if (reported) return;
      reported = true;
      console.log(
        [
          "",
          title,
          `Browser: ${browserLine}, ${headless ? "headless" : "headed"}, ${VIEWPORT.width}x${VIEWPORT.height}`,
          `GPU: ${gpu}`,
          `Machine: ${machine()}`,
          "The bounds are those of the Reference_Hardware (an Intel Iris Xe class GPU, 16 GB RAM,",
          "1920x1080, current Chrome). On other machines the results are measurements, not a verdict.",
          reportOnly
            ? "RACKWALK_BENCH_REPORT_ONLY is set: exceeded bounds are reported and do not fail the run."
            : "Exceeded bounds fail the run (set RACKWALK_BENCH_REPORT_ONLY to report only).",
          ...notes,
          "",
          rows.length > 0 ? formatRows(rows) : "(nothing was measured)",
          "",
        ].join("\n"),
      );
    };

    let hall: StartedScaleHall | undefined;
    let browser: Browser | undefined;
    try {
      // `startScaleHall` checks the profile's counts in the served state before anything is
      // measured, and throws where the Data_Hall does not hold them.
      hall = await startScaleHall({ onProgress: progress, profile });
      const { scale } = hall;
      notes.push(
        `Profile: ${hall.profile}; ${scale.hosts} Hosts, ${scale.vms} VMs, ` +
          `${scale.genericResources} Generic_Resources, ${scale.storageResources} Storage_Resources, ` +
          `${scale.racks} Racks (${scale.genericRacks} Generic_Racks, ` +
          `${scale.storageRacks} Storage_Racks), ${scale.rows} Rows`,
        `The ${hall.profile} profile's counts, checked before measuring: ${scaleCountsLine(scale, hall.profile)}`,
        // hall-polish Requirement 40, criterion 5: the Racks of each Rack_Kind with the frame rates.
        `Racks of each Rack_Kind (served): ${rackCountsLine(hall.rackCounts)}`,
      );
      const layers = PROFILE_VIEW_LAYERS[hall.profile];
      if (layers.length > 0) {
        await turnViewLayersOn(hall, layers);
        notes.push(
          `View_Layers turned on in the stored Rackwalk_Settings: ${layers.join(", ")} (every other View_Layer at its default)`,
        );
      }
      progress(`launching ${choice}${headless ? " headless" : ""}`);
      browser = await launch(choice, headless);
      browserLine = `${choice} ${browser.version()}`;

      // Each walk's update is its own round of changed Hall_Items.
      for (const [round, spec] of walksOf(hall.profile).entries()) {
        const run = await runWalk(browser, choice, hall, spec, round, progress);
        runs.push(run);
        if (gpu === "not measured") gpu = run.gpu;
        if (run.errors.length > 0) {
          notes.push(
            `${spec.name}: ${run.errors.length} page error(s), the first: ${run.errors[0] ?? ""}`,
          );
        }
        if (run.snapshot.hiddenIntervals.length > 0) {
          notes.push(
            `${spec.name}: the tab was hidden ${run.snapshot.hiddenIntervals.length} time(s); the walk clock paused`,
          );
        }
      }

      // The Racks of each Rack_Kind that the page of `main` drew, against those served.
      const drawnRacks = runNamed(runs, "main").snapshot.racks;
      if (drawnRacks === null) {
        notes.push("Racks of each Rack_Kind (drawn): not read from the page");
      } else {
        const same = rackCountsLine(drawnRacks) === rackCountsLine(hall.rackCounts);
        notes.push(
          `Racks of each Rack_Kind (drawn in main): ${rackCountsLine(drawnRacks)}` +
            (same ? " (the served counts)" : " (DIFFERS from the served counts)"),
        );
      }

      const walk = runNamed(runs, "main").snapshot.walk;
      // The block geometry that every measurement of Requirement 8, criteria 1 to 3 ran on.
      const floor = runNamed(runs, "main").snapshot.floor;
      if (floor !== null) {
        notes.push(
          `Floor: ${floor.width.toFixed(1)} m wide and ${floor.depth.toFixed(1)} m deep; ` +
            `Benchmark_Walk loop ${floor.loopLength.toFixed(1)} m`,
        );
      }
      if (walk !== null) {
        notes.push(
          `Benchmark_Walk: ${walk.laps} lap(s) of ${(walk.lapDuration / 1000).toFixed(1)} s, ` +
            `${(walk.duration / 1000).toFixed(1)} s in total, along Row ${walk.row ?? "none"}, ` +
            `stopping at Rack ${walk.target?.rack ?? "none"} (${walk.target?.components ?? 0} Components on its ${walk.target?.face ?? "no"} face)`,
        );
      }

      if (requirement27) requirement27Rows(runs, choice, rows, notes);
      else requirement8Rows(runs, choice, rows, notes);
      if (hall.profile === "virtual-switch") virtualSwitchRows(runs, rows, notes);
      if (hall.problems.length > 0) {
        notes.push(`The backend reported ${hall.problems.length} problem(s) during the run`);
      }
    } finally {
      try {
        await browser?.close();
      } finally {
        await hall?.dispose();
        report();
      }
    }

    const exceeded = rows.filter((row) => !passes(row)).map(({ measurement }) => measurement);
    if (!reportOnly) {
      expect(exceeded, boundsName).toEqual([]);
    }
  });
});
