// The Start_View and the loading, failure, and empty states of the Hall_View area (hall-polish
// tasks.md, task 21.2; Requirement 10, criteria 10 to 13 and 18).
//
// `HallAreaState` decides what the Hall_View area shows over the canvas:
// - no Data_Hall open: the Start_View, with Rackwalk's name, the count of Data_Halls of each
//   Cloud_Connection or the statement that the list is loading, a control that opens the
//   Hall_Selector, and a drawn backdrop of an empty hall (criterion 10). The backdrop is an inline
//   SVG of this module, bundled with the build and fetched from nowhere; it drifts slowly, and
//   stands still where reduced motion is requested by the Rackwalk_Settings or the operating
//   system (criterion 18);
// - a Data_Hall open whose Layout and state is loading: the Region name, the stage (waiting for
//   the Rackwalk_Backend, receiving with the megabytes so far, building the hall), and the seconds
//   since the load started, ticking every 250 milliseconds on the injected clock (criterion 11);
// - a failed load: the Data_Hall, the failure, a control that loads it again, and a control that
//   opens the Hall_Selector (criterion 12);
// - a loaded Data_Hall without a Rack: that it holds no Equipment yet, with a control that opens
//   the Hall_Selector (criterion 13).
// The session reports the load status (`transport/hall-session.ts`); a reload while a displayed
// state is shown keeps that state and shows no loading state. Every text sits on the opaque panel
// surface of `PANEL_STYLE` (Requirement 11, criterion 20).
import type { ReadonlySignal } from "@preact/signals";
import type { DataHallId } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import { groupDataHalls } from "../hall-selector/model.js";
import type { HallLoadStage, HallLoadStatus } from "../transport/hall-session.js";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

/** The clock of the elapsed time; the browser's globals and `Date.now` satisfy it. */
export interface HallAreaClock {
  now(): number;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** How often the loading state redraws its elapsed time: four times a second (criterion 11). */
export const LOADING_TICK_MS = 250;

/** The id of the Start_View, the loading, the failure, and the empty states. */
export const HALL_AREA_IDS = {
  start: "rw-start-view",
  loading: "rw-hall-loading",
  failed: "rw-hall-load-failed",
  empty: "rw-hall-empty",
} as const;

/** The text of each loading stage. */
export const LOAD_STAGE_TEXT: Readonly<Record<HallLoadStage, string>> = {
  waiting: "Waiting for the Rackwalk backend",
  receiving: "Receiving the hall data",
  building: "Building the hall",
};

/** Megabytes with one decimal, such as `2.4 MB`. Pure. */
export function formatMegabytes(bytes: number): string {
  return `${(Math.max(0, bytes) / 1_000_000).toFixed(1)} MB`;
}

/** Whole seconds elapsed since `startedAt`, such as `3 s`. Pure. */
export function formatElapsed(startedAt: number, now: number): string {
  return `${Math.max(0, Math.floor((now - startedAt) / 1000))} s`;
}

/** The text of a loading stage, with the megabytes so far while receiving. Pure. */
export function loadStageText(stage: HallLoadStage, bytes: number): string {
  const text = LOAD_STAGE_TEXT[stage];
  return stage === "receiving" ? `${text}: ${formatMegabytes(bytes)} so far` : text;
}

// ---- Layout -------------------------------------------------------------------------------------

/** The layer over the canvas; pointer input passes through to the Hall_View around the card. */
const LAYER_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  pointerEvents: "none",
  overflow: "hidden",
};

const CARD_STYLE: CSSProperties = {
  ...PANEL_STYLE,
  position: "relative",
  pointerEvents: "auto",
  maxWidth: "420px",
  width: "min(420px, calc(100% - 32px))",
};

const TITLE_STYLE: CSSProperties = { ...HEADING_STYLE, fontSize: "24px", margin: "0 0 8px" };

const ACTIONS_STYLE: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "8px" };

const STAGE_STYLE: CSSProperties = { ...textStyle("panel-text"), margin: "4px 0" };

// ---- The backdrop -------------------------------------------------------------------------------

const DRIFT_CLASS = "rw-start-drift";

/** The drift of the backdrop: slow, and none under `prefers-reduced-motion` either way. */
const BACKDROP_CSS = `
@keyframes rw-start-drift {
  from { transform: translate(-24px, 0) scale(1.04); }
  to { transform: translate(24px, -8px) scale(1.08); }
}
.${DRIFT_CLASS} {
  transform-origin: 800px 400px;
  animation: rw-start-drift 40s ease-in-out infinite alternate;
}
@media (prefers-reduced-motion: reduce) {
  .${DRIFT_CLASS} { animation: none; }
}
`;

/** The vanishing point and the back wall of the drawn hall, in the 1600 by 900 view box. */
const VP = { x: 800, y: 390 };
const WALL = { left: 520, right: 1080, top: 250, bottom: 530 };

/** The point where the line from the vanishing point through (x, y) reaches the row `toY`. */
function towards(x: number, y: number, toY: number): number {
  return VP.x + ((x - VP.x) * (toY - VP.y)) / (y - VP.y);
}

const FLOOR_LINES = Array.from({ length: 11 }, (_, i) => {
  const x = WALL.left + ((WALL.right - WALL.left) * i) / 10;
  return { x1: x, y1: WALL.bottom, x2: towards(x, WALL.bottom, 900), y2: 900 };
});
const CEILING_LINES = Array.from({ length: 11 }, (_, i) => {
  const x = WALL.left + ((WALL.right - WALL.left) * i) / 10;
  return { x1: x, y1: WALL.top, x2: towards(x, WALL.top, 0), y2: 0 };
});
/** Floor tile edges across the hall, closer together towards the back wall. */
const FLOOR_ROWS = [548, 572, 606, 654, 724, 828];
/** Light strips along the ceiling, as their depth between the back wall and the viewer. */
const LIGHT_DEPTHS = [0.15, 0.4, 0.72];

/** The x of the hall's side at height `y` on the floor or the ceiling. */
function sideAt(side: "left" | "right", y: number, wallY: number): number {
  return towards(side === "left" ? WALL.left : WALL.right, wallY, y);
}

/** The drawn backdrop of an empty hall; decorative, so hidden from assistive technology. */
export function HallBackdrop({ reducedMotion }: { reducedMotion: boolean }): JSX.Element {
  const ceilingY = (depth: number): number => WALL.top - (WALL.top - 0) * depth;
  return (
    <svg
      data-testid="rw-start-backdrop"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
    >
      <style>{BACKDROP_CSS}</style>
      <rect width="1600" height="900" fill="#14181d" />
      <g class={reducedMotion ? undefined : DRIFT_CLASS}>
        {/* The side walls, the ceiling, the floor, and the back wall. */}
        <polygon
          points={`0,0 ${WALL.left},${WALL.top} ${WALL.left},${WALL.bottom} 0,900`}
          fill="#1d232a"
        />
        <polygon
          points={`1600,0 ${WALL.right},${WALL.top} ${WALL.right},${WALL.bottom} 1600,900`}
          fill="#1d232a"
        />
        <polygon
          points={`0,0 1600,0 ${WALL.right},${WALL.top} ${WALL.left},${WALL.top}`}
          fill="#181d23"
        />
        <polygon
          points={`0,900 1600,900 ${WALL.right},${WALL.bottom} ${WALL.left},${WALL.bottom}`}
          fill="#232a32"
        />
        <rect
          x={WALL.left}
          y={WALL.top}
          width={WALL.right - WALL.left}
          height={WALL.bottom - WALL.top}
          fill="#262d36"
        />
        {/* The door in the back wall. */}
        <rect x="770" y="420" width="60" height="110" fill="#1a1f25" stroke="#3a4450" />
        {/* The floor tiles. */}
        <g stroke="#323b46" stroke-width="1.5">
          {FLOOR_LINES.map((line) => (
            <line key={`f${line.x1}`} {...line} />
          ))}
          {FLOOR_ROWS.map((y) => (
            <line
              key={`r${y}`}
              x1={sideAt("left", y, WALL.bottom)}
              y1={y}
              x2={sideAt("right", y, WALL.bottom)}
              y2={y}
            />
          ))}
        </g>
        {/* The empty Cable_Trays along the ceiling. */}
        <g stroke="#2c343e" stroke-width="2">
          {CEILING_LINES.filter((_, i) => i % 5 !== 0).map((line) => (
            <line key={`c${line.x1}`} {...line} />
          ))}
        </g>
        {/* The light strips. */}
        <g fill="#5c6b7a" opacity="0.55">
          {LIGHT_DEPTHS.map((depth) => {
            const y = ceilingY(depth);
            const left = sideAt("left", y, WALL.top);
            const right = sideAt("right", y, WALL.top);
            const width = (right - left) * 0.5;
            return (
              <rect
                key={`l${depth}`}
                x={(left + right) / 2 - width / 2}
                y={y}
                width={width}
                height={4 + depth * 14}
              />
            );
          })}
        </g>
      </g>
    </svg>
  );
}

// ---- The states ---------------------------------------------------------------------------------

export interface StartViewProps {
  store: AppStore;
  reducedMotion: boolean;
  onOpenHallSelector(): void;
}

/** The Start_View (criteria 10 and 18). */
export function StartView({
  store,
  reducedMotion,
  onOpenHallSelector,
}: StartViewProps): JSX.Element {
  const list = store.dataHallList.value;
  const groups = list === null ? null : groupDataHalls(list);
  return (
    <div id={HALL_AREA_IDS.start} style={LAYER_STYLE}>
      <HallBackdrop reducedMotion={reducedMotion} />
      <section class={OVERLAY_CLASS} style={CARD_STYLE} aria-labelledby="rw-start-title">
        <h1 id="rw-start-title" style={TITLE_STYLE}>
          Rackwalk
        </h1>
        {groups === null ? (
          <p style={MUTED_STYLE} role="status">
            Loading the list of data halls…
          </p>
        ) : groups.length === 0 ? (
          <p style={MUTED_STYLE}>No data halls are available.</p>
        ) : (
          <ul style={{ ...LIST_STYLE, margin: "0 0 8px" }}>
            {groups.map((group) => (
              <li key={group.connectionId} style={MUTED_STYLE}>
                {group.connectionName}: {group.dataHalls.length}{" "}
                {group.dataHalls.length === 1 ? "data hall" : "data halls"}
              </li>
            ))}
          </ul>
        )}
        <button type="button" style={BUTTON_STYLE} onClick={onOpenHallSelector}>
          Choose a data hall
        </button>
      </section>
    </div>
  );
}

/** Redraws every `LOADING_TICK_MS` on the clock while mounted; returns the clock's time. */
function useTick(clock: HallAreaClock): number {
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    const handle = clock.setInterval(() => setNow(clock.now()), LOADING_TICK_MS);
    return () => clock.clearInterval(handle);
  }, [clock]);
  return now;
}

export interface HallLoadingViewProps {
  status: Extract<HallLoadStatus, { kind: "loading" }>;
  regionName: string;
  clock: HallAreaClock;
}

/** The loading state (criterion 11). Only the stage is a live region, not the ticking time. */
export function HallLoadingView({ status, regionName, clock }: HallLoadingViewProps): JSX.Element {
  const now = useTick(clock);
  return (
    <div id={HALL_AREA_IDS.loading} style={LAYER_STYLE}>
      <section class={OVERLAY_CLASS} style={CARD_STYLE} aria-labelledby="rw-hall-loading-title">
        <h2 id="rw-hall-loading-title" style={HEADING_STYLE}>
          Opening {regionName}
        </h2>
        <p style={STAGE_STYLE} role="status">
          {LOAD_STAGE_TEXT[status.stage]}
        </p>
        <p style={MUTED_STYLE}>
          {status.stage === "receiving" ? `${formatMegabytes(status.bytes)} received, ` : ""}
          {formatElapsed(status.startedAt, now)} elapsed
        </p>
      </section>
    </div>
  );
}

export interface HallLoadFailedViewProps {
  status: Extract<HallLoadStatus, { kind: "failed" }>;
  regionName: string;
  onRetry(): void;
  onOpenHallSelector(): void;
}

/** The failure of a load (criterion 12). */
export function HallLoadFailedView({
  status,
  regionName,
  onRetry,
  onOpenHallSelector,
}: HallLoadFailedViewProps): JSX.Element {
  return (
    <div id={HALL_AREA_IDS.failed} style={LAYER_STYLE}>
      <section class={OVERLAY_CLASS} style={CARD_STYLE} role="alert">
        <h2 style={HEADING_STYLE}>The data hall {regionName} did not load</h2>
        <p style={ERROR_STYLE}>{status.failure}</p>
        <div style={ACTIONS_STYLE}>
          <button type="button" style={BUTTON_STYLE} onClick={onRetry}>
            Load it again
          </button>
          <button type="button" style={BUTTON_STYLE} onClick={onOpenHallSelector}>
            Choose a data hall
          </button>
        </div>
      </section>
    </div>
  );
}

/** A loaded Data_Hall without a Rack (criterion 13). */
export function EmptyHallView({
  regionName,
  onOpenHallSelector,
}: {
  regionName: string;
  onOpenHallSelector(): void;
}): JSX.Element {
  return (
    <div id={HALL_AREA_IDS.empty} style={LAYER_STYLE}>
      <section class={OVERLAY_CLASS} style={CARD_STYLE} role="status">
        <h2 style={HEADING_STYLE}>{regionName}</h2>
        <p style={MUTED_STYLE}>This data hall holds no equipment yet.</p>
        <button type="button" style={BUTTON_STYLE} onClick={onOpenHallSelector}>
          Choose a data hall
        </button>
      </section>
    </div>
  );
}

export interface HallAreaStateProps {
  store: AppStore;
  /** The session's load status of the current Data_Hall. */
  loadStatus: ReadonlySignal<HallLoadStatus | null>;
  clock: HallAreaClock;
  /** Whether the Rackwalk_Settings or the operating system ask for reduced motion. */
  reducedMotion(): boolean;
  /** Loads the current Data_Hall again (`HallSession.retryDataHall`). */
  onRetry(): void;
}

/** The Region name of a Data_Hall from the list, or its identifier where the list lacks it. */
function regionNameOf(store: AppStore, id: DataHallId): string {
  return store.dataHallList.value?.dataHalls.get(id)?.regionName ?? id;
}

/** What the Hall_View area shows over the canvas; see the file header. */
export function HallAreaState({
  store,
  loadStatus,
  clock,
  reducedMotion,
  onRetry,
}: HallAreaStateProps): JSX.Element | null {
  const current = store.currentDataHall.value;
  const displayed = store.displayed.value;
  const status = loadStatus.value;
  const openHallSelector = (): void => store.setHallSelectorOpen(true);
  if (current === null) {
    return (
      <StartView
        store={store}
        reducedMotion={reducedMotion()}
        onOpenHallSelector={openHallSelector}
      />
    );
  }
  const regionName = regionNameOf(store, current);
  if (displayed === null || displayed.dataHallId !== current) {
    if (status === null || status.dataHall !== current) return null;
    return status.kind === "failed" ? (
      <HallLoadFailedView
        status={status}
        regionName={regionName}
        onRetry={onRetry}
        onOpenHallSelector={openHallSelector}
      />
    ) : (
      <HallLoadingView status={status} regionName={regionName} clock={clock} />
    );
  }
  const hasRack = displayed.layout.rows.some((row) => row.racks.length > 0);
  return hasRack ? null : (
    <EmptyHallView regionName={regionName} onOpenHallSelector={openHallSelector} />
  );
}
