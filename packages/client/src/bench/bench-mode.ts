// The bench mode of the Rackwalk_Client (hall-view design.md, design choice 26 and "Performance:
// the Benchmark_Walk and the owed measurements"; tasks.md, task 19.1; Requirement 8, criteria 1 to
// 3). `main.ts` loads this module through a dynamic `import()` only when the page URL holds `bench`,
// so the main chunk carries none of it. Impure: it reads the clock, the animation frames, and the
// page visibility through `BenchEnvironment`, and drives the client through the `BenchHooks` of
// `bootstrap`.
//
// The URL: `?bench` runs the plain walk; `?bench=lines,nocull,update` adds variants, and
// `&hall=<Data_Hall id>` picks the Data_Hall (the first of the list by default).
// - `lines`: the renderer draws Links as simple lines without multisampling, as in the
//   Reduced_Detail_Mode, and the stored Rackwalk_Settings stay unchanged.
// - `nocull`: every frame's `RenderSettings.cullDisabled` is set, so nothing is culled against the
//   view frustum.
// - `update`: each State_Sync update with changes to the open Data_Hall that arrives after the
//   Data_Hall is navigable is timed from its receipt to the first frame that shows it. The update
//   is applied synchronously on receipt, and an animation frame requested at receipt runs after the
//   renderer's frame in the same rendering step, because the renderer's request is older; the
//   time read in that callback is the time at which the frame was drawn. The timing also records
//   whether a Change_Pulse runs in that frame (hall-polish Requirement 27, criterion 4).
// - `reduced` (hall-polish task 34.2): the Reduced_Detail_Mode is active for the whole run, as the
//   Settings_Panel turns it on (the shorter Component_Draw_Distance and every row of the
//   Requirement 27 table, without multisampling), and the stored Rackwalk_Settings stay unchanged.
// - `&rows=<row>,...` (hall-polish task 34.2): the rows of `REDUCED_DETAIL_ROWS` whose
//   Reduced_Detail treatment applies with the mode inactive (`RenderSettings.reducedRows`), so that
//   each row of the table is turned off on its own; unknown names are ignored.
//
// The flow, one animation frame at a time: once the Data_Hall list arrives, the bench opens the
// Data_Hall as the Hall_Selector does, with the Arrival_Transition. The first frame with its
// geometry draws it, the first frame of the Arrival_Transition, and the start of the next frame is
// the time of the first navigable frame, in milliseconds from navigation start (the time base of
// `performance.now()`): the Arrival_Transition counts as navigable from its first frame, because
// the movement keys end it (hall-polish Requirement 27, criterion 3). From that frame on the frame
// timestamps are recorded: the first 30 hold the start pose as the warm-up, the 30th starts the
// walk clock, and the walk runs on visible time, paused while the tab is hidden, until it has
// lasted its duration. Then `windowStats` gives the window averages, the slowest window, the
// frame-time percentiles, and the longest time below 20 frames per second. The draw calls of each
// frame of the walk come from the renderer's counters (`renderer.info`; Requirement 27,
// criterion 5). At the first navigable frame the bench also counts the Racks of each Rack_Kind
// of the open Data_Hall with their Rack_Slot counts (`benchRackCounts`), which the client benchmark
// reports with the frame rates (hall-polish task 66.2; Requirement 40, criterion 5). Everything is
// on `window.__rackwalkBench`.
import type { DataHallId, ExtensionDeclarationPublic, StateSyncUpdate } from "@rackwalk/contract";
import type { BenchHooks, BenchRendererCounters, StartResult } from "../app/bootstrap.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import type { ArriveOptions } from "../navigation/navigation-controller.js";
import type { HiddenInterval } from "../perf/fps-trigger.js";
import { REDUCED_DETAIL_ROWS, type ReducedDetailRow } from "../render-model/draw-set.js";
import type { DataHallListState } from "../state/data-hall-list.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { type BenchmarkWalk, benchmarkWalk, walkPoseAt } from "./benchmark-walk.js";
import { BENCH_WARMUP_FRAMES, type WindowStats, windowStats } from "./window-stats.js";

export const BENCH_VARIANTS = ["lines", "nocull", "update", "reduced"] as const;
export type BenchVariant = (typeof BENCH_VARIANTS)[number];

export interface BenchOptions {
  variants: BenchVariant[];
  /** The Data_Hall to walk; null for the first of the list. */
  dataHall: DataHallId | null;
  /** The `rows` option: the Reduced_Detail rows applied with the mode inactive; absent: none. */
  reducedRows?: ReducedDetailRow[];
}

function words(params: URLSearchParams, name: string): Set<string> {
  return new Set(
    params
      .getAll(name)
      .flatMap((value) => value.split(","))
      .map((word) => word.trim()),
  );
}

/** The bench options of the page URL's query, or null when it holds no `bench`. Pure. */
export function parseBenchOptions(search: string): BenchOptions | null {
  const params = new URLSearchParams(search);
  if (!params.has("bench")) return null;
  const variants = words(params, "bench");
  const rows = words(params, "rows");
  const hall = params.get("hall");
  return {
    variants: BENCH_VARIANTS.filter((variant) => variants.has(variant)),
    dataHall: hall === null || hall === "" ? null : (hall as DataHallId),
    reducedRows: REDUCED_DETAIL_ROWS.filter((row) => rows.has(row)),
  };
}

export type BenchStatus = "loading" | "warming-up" | "walking" | "done" | "failed";

/** The time from the receipt of one State_Sync update to the first frame that shows it. */
export interface UpdateTiming {
  receivedAt: number;
  shownAt: number | null;
  latency: number | null;
  /** The changes of the update's `hall` parts for the open Data_Hall. */
  changes: number;
  /** Whether a Change_Pulse runs in the frame that shows the update; null before that frame. */
  pulsing: boolean | null;
}

/** The draw calls per frame of the walk, from the renderer's counters. */
export interface DrawCallStats {
  frames: number;
  min: number;
  max: number;
  mean: number;
}

/** The View_Layers of the open Data_Hall when it became navigable. */
export interface BenchViewLayers {
  /** The names of the enabled Extensions whose declaration has a View_Layer. */
  declared: string[];
  /** The names of the Extensions whose View_Layer is on. */
  on: string[];
}

/**
 * The block geometry that the walk ran on (task 25.13): the floor inside the walls and the
 * length of one lap of the Benchmark_Walk, in metres.
 */
export interface BenchFloor {
  /** Along x, from side wall to side wall. */
  width: number;
  /** Along z, from the wall behind the Hall_Entrance to the far wall. */
  depth: number;
  /** The summed length of the walking segments of one lap; 0 for a hall without Racks. */
  loopLength: number;
}

/** The floor of `geometry` and the loop length of `walk`. Pure. */
export function benchFloor(geometry: HallGeometry, walk: BenchmarkWalk): BenchFloor {
  let loopLength = 0;
  for (const segment of walk.segments) {
    if (segment.kind === "walk") {
      loopLength += Math.hypot(segment.to.x - segment.from.x, segment.to.z - segment.from.z);
    }
  }
  return {
    width: geometry.bounds.maxX - geometry.bounds.minX,
    depth: geometry.bounds.maxZ - geometry.bounds.minZ,
    loopLength,
  };
}

/** The Racks of one Rack_Kind in the open Data_Hall (hall-polish Requirement 40, criterion 5). */
export interface BenchRackCount {
  rackKind: string;
  racks: number;
  /** The distinct Rack_Slot counts of those Racks, ascending. */
  slotCounts: number[];
}

/** The Racks of each Rack_Kind of the Layout, by Rack_Kind name in code-unit order. Pure. */
export function benchRackCounts(state: Pick<DisplayedState, "layout">): BenchRackCount[] {
  const byKind = new Map<string, { racks: number; slotCounts: Set<number> }>();
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      const entry = byKind.get(rack.rackKind) ?? { racks: 0, slotCounts: new Set<number>() };
      entry.racks += 1;
      entry.slotCounts.add(rack.slotCount);
      byKind.set(rack.rackKind, entry);
    }
  }
  return [...byKind.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([rackKind, { racks, slotCounts }]) => ({
      rackKind,
      racks,
      slotCounts: [...slotCounts].sort((a, b) => a - b),
    }));
}

export interface BenchResults {
  status: BenchStatus;
  variants: BenchVariant[];
  /** The `rows` option: the Reduced_Detail rows applied with the mode inactive. */
  reducedRows: ReducedDetailRow[];
  error: string | null;
  dataHall: DataHallId | null;
  /** The first navigable frame, in milliseconds from navigation start. */
  navigable: number | null;
  /** Whether the Arrival_Transition played in the first frame that drew the Data_Hall. */
  arrival: boolean | null;
  viewLayers: BenchViewLayers | null;
  drawCalls: DrawCallStats | null;
  walk: Omit<BenchmarkWalk, "segments"> | null;
  /** The floor and the loop length of the walk; null until the Data_Hall is navigable. */
  floor: BenchFloor | null;
  /** The Racks of each Rack_Kind of the open Data_Hall; null until it is navigable. */
  racks: BenchRackCount[] | null;
  walkStartedAt: number | null;
  walkEndedAt: number | null;
  hiddenIntervals: HiddenInterval[];
  stats: WindowStats | null;
  updates: UpdateTiming[];
}

declare global {
  interface Window {
    __rackwalkBench?: BenchResults;
  }
}

/** The clock, the animation frames, and the page visibility of the bench mode. */
export interface BenchEnvironment {
  /** Milliseconds from navigation start, as `performance.now()`. */
  now(): number;
  requestFrame(callback: (timestamp: number) => void): void;
  hidden(): boolean;
  onVisibilityChange(listener: () => void): void;
}

interface Peekable<T> {
  peek(): T;
}

/** The part of the running client that the bench mode reads; `RackwalkClient` has it. */
export interface BenchClient {
  readonly store: {
    readonly dataHallList: Peekable<DataHallListState | null>;
    readonly displayed: Peekable<DisplayedState | null>;
    readonly declarations: Peekable<readonly ExtensionDeclarationPublic[]>;
    readonly layersOn: Peekable<ReadonlySet<string>>;
  };
  readonly navigation: {
    readonly geometry: HallGeometry | null;
    /** Whether the Arrival_Transition is playing. */
    readonly arriving: boolean;
    openDataHall(id: DataHallId, arrival?: ArriveOptions): boolean;
  };
}

export class BenchMode {
  readonly results: BenchResults;
  readonly hooks: BenchHooks;
  readonly #env: BenchEnvironment;
  readonly #options: BenchOptions;
  #client: BenchClient | null = null;
  #walk: BenchmarkWalk | null = null;
  #requested: DataHallId | null = null;
  #drawn = false;
  readonly #frames: number[] = [];
  #hiddenSince: number | null = null;
  #hiddenTotal = 0;
  #origin = 0;
  #counters: BenchRendererCounters | null = null;
  #drawCallSum = 0;

  constructor(env: BenchEnvironment, options: BenchOptions) {
    this.#env = env;
    this.#options = options;
    const reducedRows = [...(options.reducedRows ?? [])];
    this.results = {
      status: "loading",
      variants: [...options.variants],
      reducedRows,
      error: null,
      dataHall: null,
      navigable: null,
      arrival: null,
      viewLayers: null,
      drawCalls: null,
      walk: null,
      floor: null,
      racks: null,
      walkStartedAt: null,
      walkEndedAt: null,
      hiddenIntervals: [],
      stats: null,
      updates: [],
    };
    const variants = new Set(options.variants);
    this.hooks = {
      pose: () => this.#pose(),
      cullDisabled: variants.has("nocull"),
      simpleLines: variants.has("lines"),
      reducedDetail: variants.has("reduced"),
      reducedRows: new Set(reducedRows),
      attachRenderer: (counters) => {
        this.#counters = counters;
      },
      onUpdateReceived: (update) => {
        if (variants.has("update")) this.#timeUpdate(update);
      },
    };
    if (env.hidden()) this.#hiddenSince = env.now();
    env.onVisibilityChange(() => this.#visibilityChanged());
  }

  /** Starts the frame loop on the running client. */
  attach(client: BenchClient): void {
    if (this.#client !== null) return;
    this.#client = client;
    this.#env.requestFrame(this.#tick);
  }

  fail(message: string): void {
    this.results.status = "failed";
    this.results.error = message;
  }

  #visibleNow(): number {
    return (this.#hiddenSince ?? this.#env.now()) - this.#hiddenTotal;
  }

  #pose(): Pose | null {
    const walk = this.#walk;
    if (walk === null) return null;
    switch (this.results.status) {
      case "walking":
        return walkPoseAt(walk, this.#visibleNow() - this.#origin);
      case "done":
        return walkPoseAt(walk, walk.duration);
      default:
        return walkPoseAt(walk, 0);
    }
  }

  #visibilityChanged(): void {
    const now = this.#env.now();
    if (this.#env.hidden()) {
      if (this.#hiddenSince === null) this.#hiddenSince = now;
      return;
    }
    if (this.#hiddenSince === null) return;
    const interval = { start: this.#hiddenSince, end: Math.max(now, this.#hiddenSince) };
    this.#hiddenTotal += interval.end - interval.start;
    this.results.hiddenIntervals.push(interval);
    this.#hiddenSince = null;
  }

  readonly #tick = (timestamp: number): void => {
    const client = this.#client;
    if (client === null || this.#finished()) return;
    if (this.results.status === "loading") this.#load(client, timestamp);
    else this.#record(timestamp);
    if (!this.#finished()) this.#env.requestFrame(this.#tick);
  };

  #finished(): boolean {
    return this.results.status === "done" || this.results.status === "failed";
  }

  #load(client: BenchClient, timestamp: number): void {
    if (this.#requested === null) {
      const list = client.store.dataHallList.peek();
      if (list === null) return;
      const id = this.#options.dataHall ?? list.dataHalls.keys().next().value ?? null;
      if (id === null || !list.dataHalls.has(id)) return;
      // As the Hall_Selector opens it: with the Arrival_Transition (hall-polish Req 10.6).
      if (!client.navigation.openDataHall(id, {})) return;
      this.#requested = id;
      this.results.dataHall = id;
      return;
    }
    const geometry = client.navigation.geometry;
    const state = client.store.displayed.peek();
    if (geometry?.dataHallId !== this.#requested || state?.dataHallId !== this.#requested) return;
    if (!this.#drawn) {
      // The renderer draws the Data_Hall in this frame, the first of the Arrival_Transition; the
      // next frame starts once it is shown.
      this.#drawn = true;
      this.results.arrival = client.navigation.arriving;
      return;
    }
    const layersOn = client.store.layersOn.peek();
    this.results.viewLayers = {
      declared: client.store.declarations
        .peek()
        .filter((declaration) => declaration.viewLayer !== undefined)
        .map(({ name }) => name),
      on: [...layersOn],
    };
    const walk = benchmarkWalk(geometry, state);
    this.#walk = walk;
    this.results.walk = {
      dataHallId: walk.dataHallId,
      lapDuration: walk.lapDuration,
      laps: walk.laps,
      duration: walk.duration,
      row: walk.row,
      target: walk.target,
    };
    this.results.floor = benchFloor(geometry, walk);
    this.results.racks = benchRackCounts(state);
    this.results.navigable = timestamp;
    this.results.status = "warming-up";
    this.#record(timestamp);
  }

  #record(timestamp: number): void {
    const walk = this.#walk;
    if (walk === null) return;
    this.#frames.push(timestamp);
    const visible = timestamp - this.#hiddenTotal;
    if (this.results.status === "warming-up") {
      if (this.#frames.length < BENCH_WARMUP_FRAMES) return;
      this.#origin = visible;
      this.results.walkStartedAt = timestamp;
      this.results.status = "walking";
      return;
    }
    this.#countDrawCalls();
    if (visible - this.#origin < walk.duration) return;
    this.results.walkEndedAt = timestamp;
    this.results.stats = windowStats(this.#frames, this.results.hiddenIntervals);
    this.results.status = "done";
  }

  /** Adds the draw calls of the renderer's last frame to the walk's draw-call statistics. */
  #countDrawCalls(): void {
    const calls = this.#counters?.drawCalls() ?? null;
    if (calls === null || !Number.isFinite(calls)) return;
    const stats = this.results.drawCalls;
    this.#drawCallSum += calls;
    if (stats === null) {
      this.results.drawCalls = { frames: 1, min: calls, max: calls, mean: calls };
      return;
    }
    stats.frames += 1;
    stats.min = Math.min(stats.min, calls);
    stats.max = Math.max(stats.max, calls);
    stats.mean = this.#drawCallSum / stats.frames;
  }

  #timeUpdate(update: StateSyncUpdate): void {
    const status = this.results.status;
    if (status === "loading" || status === "failed") return;
    let changes = 0;
    for (const part of update.parts) {
      if (part.kind === "hall" && part.dataHall === this.#requested) changes += part.changes.length;
    }
    if (changes === 0) return;
    const timing: UpdateTiming = {
      receivedAt: this.#env.now(),
      shownAt: null,
      latency: null,
      changes,
      pulsing: null,
    };
    this.results.updates.push(timing);
    this.#env.requestFrame(() => {
      const shownAt = this.#env.now();
      timing.shownAt = shownAt;
      timing.latency = shownAt - timing.receivedAt;
      timing.pulsing = this.#counters?.pulsing() ?? null;
    });
  }
}

/** The browser's clock, animation frames, and page visibility. */
export function browserBenchEnvironment(win: Window): BenchEnvironment {
  return {
    now: () => win.performance.now(),
    requestFrame: (callback) => {
      win.requestAnimationFrame(callback);
    },
    hidden: () => win.document.hidden,
    onVisibilityChange: (listener) => win.document.addEventListener("visibilitychange", listener),
  };
}

/**
 * Runs the client in bench mode: `start` runs the client's startup (`startClient`, which fetches
 * the SessionInfo before `bootstrap`) with the given hooks. The results are on
 * `window.__rackwalkBench` from the start, and the status is "failed" when the client did not start.
 */
export function startBenchMode(
  win: Window,
  start: (hooks: BenchHooks) => StartResult | Promise<StartResult>,
): BenchMode {
  const options = parseBenchOptions(win.location.search) ?? { variants: [], dataHall: null };
  const mode = new BenchMode(browserBenchEnvironment(win), options);
  win.__rackwalkBench = mode.results;
  Promise.resolve()
    .then(() => start(mode.hooks))
    .then(
      (result) => {
        if (result.kind === "started") mode.attach(result.client);
        else mode.fail(result.message);
      },
      (error: unknown) => mode.fail(error instanceof Error ? error.message : String(error)),
    );
  return mode;
}
