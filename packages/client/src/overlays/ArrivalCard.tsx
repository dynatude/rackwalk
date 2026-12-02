// The Arrival_Card and the keyboard hint line (hall-polish tasks.md, task 21.3; Requirement 10,
// criteria 9 and 16).
//
// `ArrivalController` holds both states. `bootstrap.ts` calls `arrived` from
// `NavigationController.onArrived`, `cameraMoved` from `onPoseChange`, and `opening` before the
// Hall_Selector opens a Data_Hall:
// - `arrived(dataHall)` shows the Arrival_Card with the Region name, the Cloud_Connection name,
//   the counts of Rows and Equipment items, and the keys that walk, turn, and look, announces the
//   card's text once through the Screen_Reader_Live_Region, and starts a 10-second timer on the
//   injected timers that hides the card (criterion 9);
// - `cameraMoved()` hides the card and the hint line for the rest of the Session at the first
//   camera move after an arrival. A pose change while the Arrival_Transition plays, before the
//   first arrival, or while the camera is being placed in another Data_Hall is no move of the
//   User and is ignored;
// - the hint line shows the same keys and the key of the Keyboard_Help while the User has not
//   moved the camera in the Session, with a control that dismisses it for the Session
//   (criterion 16). The flag lives in memory only.
// The key labels come from `HALL_KEY_BINDINGS` of `input/key-map.ts`, so both follow the key
// table. Neither part moves keyboard focus. The card has no control, so it lies in the Hall_View
// area with `pointer-events: none`; the hint line holds the dismiss control and sits in the top bar
// of the Overlay_Panels, where the Focus_Switch_Key and Tab reach it and the Off_Screen_Cues keep
// clear of it. Both draw on the opaque panel surface (Requirement 11, criterion 20).
import { type ReadonlySignal, signal } from "@preact/signals";
import type { DataHallId } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import { HALL_KEY_BINDINGS, type HallCommand } from "../input/key-map.js";
import { BUTTON_STYLE, HEADING_STYLE, MUTED_STYLE, OVERLAY_CLASS, PANEL_STYLE } from "./styles.js";

/** How long the Arrival_Card shows without a camera move (criterion 9). */
export const ARRIVAL_CARD_MS = 10_000;

export const ARRIVAL_CARD_ID = "rw-arrival-card";
export const ARRIVAL_HINT_ID = "rw-arrival-hint";

// ---- The keys (pure) ----------------------------------------------------------------------------

/** The key labels of the card and the hint line, from the key table. */
export interface ArrivalKeys {
  walk: string[];
  turn: string[];
  look: string[];
  /** The key that opens the Keyboard_Help. */
  help: string;
}

function labelsOf(commands: readonly HallCommand[]): string[] {
  const labels: string[] = [];
  for (const binding of HALL_KEY_BINDINGS) {
    if (commands.includes(binding.command) && !labels.includes(binding.label)) {
      labels.push(binding.label);
    }
  }
  return labels;
}

/** The keys that walk, turn, and look, and the Keyboard_Help key, in key-table order. Pure. */
export function arrivalKeys(): ArrivalKeys {
  return {
    walk: labelsOf(["moveForward", "moveLeft", "moveBackward", "moveRight"]),
    turn: labelsOf(["turnLeft", "turnRight"]),
    look: labelsOf(["lookUp", "lookDown"]),
    help: labelsOf(["keyboardHelp"])[0] ?? "?",
  };
}

/** The key sentences shared by the card, its announcement, and the hint line. Pure. */
export function keySentences(keys: ArrivalKeys): string[] {
  return [
    `Walk: ${keys.walk.join(", ")}.`,
    `Turn: ${keys.turn.join(", ")}.`,
    `Look: ${keys.look.join(", ")}.`,
  ];
}

// ---- The card's content (pure) ------------------------------------------------------------------

export interface ArrivalCardContent {
  dataHall: DataHallId;
  regionName: string;
  connectionName: string;
  rows: number;
  equipment: number;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The counts line of the card, such as `3 rows, 120 equipment items`. Pure. */
export function countsText(content: ArrivalCardContent): string {
  return `${plural(content.rows, "row", "rows")}, ${plural(
    content.equipment,
    "equipment item",
    "equipment items",
  )}`;
}

/** The text that the Screen_Reader_Live_Region speaks once at the arrival. Pure. */
export function arrivalAnnouncement(content: ArrivalCardContent, keys: ArrivalKeys): string {
  return [
    `Arrived in ${content.regionName}, ${content.connectionName}: ${countsText(content)}.`,
    ...keySentences(keys),
  ].join(" ");
}

/** The card's content for the Data_Hall from the store's list and displayed state. */
export function arrivalCardContent(store: AppStore, dataHall: DataHallId): ArrivalCardContent {
  const summary = store.dataHallList.peek()?.dataHalls.get(dataHall);
  const state = store.displayed.peek();
  let rows = 0;
  let equipment = 0;
  if (state !== null && state.dataHallId === dataHall) {
    rows = state.layout.rows.length;
    for (const row of state.layout.rows) {
      for (const rack of row.racks) equipment += rack.placements.length;
    }
  }
  return {
    dataHall,
    regionName: summary?.regionName ?? dataHall,
    connectionName: summary?.connectionName ?? "",
    rows,
    equipment,
  };
}

// ---- The controller -----------------------------------------------------------------------------

/** The timers of the card; the browser's globals satisfy them. */
export interface ArrivalTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ArrivalControllerDeps {
  store: AppStore;
  timers: ArrivalTimers;
  /** Speaks a text in the Screen_Reader_Live_Region. */
  announce(text: string): void;
  /** Whether the Arrival_Transition plays (`NavigationController.arriving`). */
  arriving(): boolean;
}

/** The state of the Arrival_Card and the hint line; see the file header. */
export class ArrivalController {
  readonly #deps: ArrivalControllerDeps;
  readonly #card = signal<ArrivalCardContent | null>(null);
  readonly #hint = signal(false);
  readonly keys: ArrivalKeys = arrivalKeys();
  /** The Data_Hall of the last arrival, or null before one or while another one opens. */
  #arrivedIn: DataHallId | null = null;
  /** Whether the User has moved the camera, or dismissed the hint line, in the Session. */
  #hintDone = false;
  #timer: unknown = null;

  constructor(deps: ArrivalControllerDeps) {
    this.#deps = deps;
  }

  /** The content of the shown Arrival_Card, or null while it is hidden. */
  get card(): ReadonlySignal<ArrivalCardContent | null> {
    return this.#card;
  }

  /** Whether the hint line shows. */
  get hint(): ReadonlySignal<boolean> {
    return this.#hint;
  }

  /** The camera reached the Hall_Entrance of a newly opened Data_Hall. */
  arrived(dataHall: DataHallId): void {
    this.#arrivedIn = dataHall;
    const content = arrivalCardContent(this.#deps.store, dataHall);
    this.#clearTimer();
    this.#card.value = content;
    this.#timer = this.#deps.timers.setTimeout(() => {
      this.#timer = null;
      this.#card.value = null;
    }, ARRIVAL_CARD_MS);
    if (!this.#hintDone) this.#hint.value = true;
    this.#deps.announce(arrivalAnnouncement(content, this.keys));
  }

  /** A Data_Hall is about to open: its placement is no camera move of the User. */
  opening(): void {
    this.#arrivedIn = null;
    this.#hideCard();
  }

  /** The camera pose changed. */
  cameraMoved(): void {
    const arrivedIn = this.#arrivedIn;
    if (arrivedIn === null || this.#deps.arriving()) return;
    if (this.#deps.store.currentDataHall.peek() !== arrivedIn) return;
    this.#hideCard();
    this.#endHint();
  }

  /** The dismiss control of the hint line. */
  dismissHint(): void {
    this.#endHint();
  }

  dispose(): void {
    this.#clearTimer();
  }

  #endHint(): void {
    this.#hintDone = true;
    this.#hint.value = false;
  }

  #hideCard(): void {
    this.#clearTimer();
    this.#card.value = null;
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    this.#deps.timers.clearTimeout(this.#timer);
    this.#timer = null;
  }
}

// ---- The views ----------------------------------------------------------------------------------

/** Low in the Hall_View area, clear of the top bar and the side panel; no pointer input. */
const CARD_LAYER_STYLE: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: "48px",
  display: "flex",
  justifyContent: "center",
  pointerEvents: "none",
};

const CARD_STYLE: CSSProperties = {
  ...PANEL_STYLE,
  maxWidth: "420px",
  width: "min(420px, calc(100% - 32px))",
};

const HINT_STYLE: CSSProperties = {
  ...PANEL_STYLE,
  display: "flex",
  alignItems: "center",
  gap: "8px",
};

export interface ArrivalViewProps {
  store: AppStore;
  arrival: ArrivalController;
}

/** The Arrival_Card in the Hall_View area while it shows for the current Data_Hall. */
export function ArrivalCard({ store, arrival }: ArrivalViewProps): JSX.Element | null {
  const content = arrival.card.value;
  if (content === null || store.currentDataHall.value !== content.dataHall) return null;
  return (
    <div style={CARD_LAYER_STYLE}>
      <section
        id={ARRIVAL_CARD_ID}
        class={OVERLAY_CLASS}
        style={CARD_STYLE}
        aria-labelledby={`${ARRIVAL_CARD_ID}-title`}
      >
        <h2 id={`${ARRIVAL_CARD_ID}-title`} style={HEADING_STYLE}>
          {content.regionName}
        </h2>
        <p style={MUTED_STYLE}>{content.connectionName}</p>
        <p style={MUTED_STYLE}>{countsText(content)}</p>
        {keySentences(arrival.keys).map((sentence) => (
          <p key={sentence} style={MUTED_STYLE}>
            {sentence}
          </p>
        ))}
      </section>
    </div>
  );
}

/** The hint line with its dismiss control, while a Data_Hall is open (criterion 16). */
export function ArrivalHint({ store, arrival }: ArrivalViewProps): JSX.Element | null {
  if (!arrival.hint.value || store.currentDataHall.value === null) return null;
  const keys = arrival.keys;
  return (
    <div id={ARRIVAL_HINT_ID} class={OVERLAY_CLASS} style={HINT_STYLE}>
      <span>
        {keySentences(keys).join(" ")} Keyboard help: {keys.help}
      </span>
      <button
        type="button"
        style={BUTTON_STYLE}
        aria-label="Dismiss the keyboard hint"
        onClick={() => arrival.dismissHint()}
      >
        Dismiss
      </button>
    </div>
  );
}
