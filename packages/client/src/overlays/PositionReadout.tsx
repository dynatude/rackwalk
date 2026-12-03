// The Position_Readout in the top bar (hall-polish tasks.md, task 21.4; Requirement 10,
// criteria 14 and 15), built from `position-readout-model.ts`. The line names the block or the
// Block_Aisle before the place (hall-polish task 45.1, design choice 34); the throttle compares the
// whole text, so a change of block alone also updates the readout within 250 ms.
//
// `PositionReadoutController` holds the shown readout. `bootstrap.ts` calls `cameraMoved` from
// `NavigationController.onPoseChange` and `refresh` when the geometry, the current Data_Hall, or
// the Data_Hall list changes:
// - `cameraMoved()` is throttled on the injected timers: the first move after a quiet period
//   updates at once, and the moves within the next `POSITION_READOUT_THROTTLE_MS` are folded into
//   one update when that timer fires, so the readout follows each camera move within 250 ms
//   (criterion 14) without a Preact render per frame. The signal changes only when the text does;
// - `refresh()` updates at once;
// - `announce()`, the `r` key, speaks the readout of the camera's current position through the
//   Screen_Reader_Live_Region (criterion 15), computed fresh rather than read from the throttle.
import { type ReadonlySignal, signal } from "@preact/signals";
import type { JSX } from "preact";
import type { AppStore } from "../app/store.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import type { Vec2 } from "../geometry/vec.js";
import {
  positionAnnouncement,
  positionReadout,
  positionReadoutText,
  type PositionReadout as Readout,
} from "./position-readout-model.js";
import { OVERLAY_CLASS, PANEL_STYLE } from "./styles.js";

/** The throttle period of the readout's updates; under the 250 ms of criterion 14. */
export const POSITION_READOUT_THROTTLE_MS = 200;

export const POSITION_READOUT_ID = "rw-position-readout";

/** The timers of the throttle; the browser's globals satisfy them. */
export interface PositionReadoutTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PositionReadoutDeps {
  store: AppStore;
  /** The geometry of the open Data_Hall, or null. */
  geometry(): HallGeometry | null;
  /** The camera's floor point. */
  position(): Vec2;
  timers: PositionReadoutTimers;
  /** Speaks a text in the Screen_Reader_Live_Region. */
  announce(text: string): void;
}

/** The state of the Position_Readout; see the file header. */
export class PositionReadoutController {
  readonly #deps: PositionReadoutDeps;
  readonly #readout = signal<Readout | null>(null);
  #timer: unknown = null;
  #moved = false;

  constructor(deps: PositionReadoutDeps) {
    this.#deps = deps;
  }

  /** The shown readout, or null while no Data_Hall is open. */
  get readout(): ReadonlySignal<Readout | null> {
    return this.#readout;
  }

  /** The readout of the camera's position now, or null while no Data_Hall is open. */
  current(): Readout | null {
    const { store } = this.#deps;
    const geometry = this.#deps.geometry();
    const open = store.currentDataHall.peek();
    if (geometry === null || open === null || geometry.dataHallId !== open) return null;
    const summary = store.dataHallList.peek()?.dataHalls.get(open);
    return positionReadout(geometry, this.#deps.position(), summary?.regionName ?? open);
  }

  /** The camera pose changed: update now, or at the end of the running throttle period. */
  cameraMoved(): void {
    if (this.#timer !== null) {
      this.#moved = true;
      return;
    }
    this.#update();
    this.#startTimer();
  }

  /** Update at once. */
  refresh(): void {
    this.#update();
  }

  /** The `r` key: speak the readout of the camera's position. */
  announce(): void {
    const readout = this.current();
    if (readout !== null) this.#deps.announce(positionAnnouncement(readout));
  }

  dispose(): void {
    if (this.#timer !== null) this.#deps.timers.clearTimeout(this.#timer);
    this.#timer = null;
  }

  #startTimer(): void {
    this.#moved = false;
    this.#timer = this.#deps.timers.setTimeout(() => {
      this.#timer = null;
      if (!this.#moved) return;
      this.#update();
      this.#startTimer();
    }, POSITION_READOUT_THROTTLE_MS);
  }

  #update(): void {
    const next = this.current();
    const previous = this.#readout.peek();
    const same =
      next === null || previous === null
        ? next === previous
        : next.dataHall === previous.dataHall &&
          positionReadoutText(next) === positionReadoutText(previous);
    if (!same) this.#readout.value = next;
  }
}

export interface PositionReadoutProps {
  store: AppStore;
  controller: PositionReadoutController;
}

/** The Position_Readout line while a Data_Hall is open. No control, so Tab passes it by. */
export function PositionReadout({ store, controller }: PositionReadoutProps): JSX.Element | null {
  const readout = controller.readout.value;
  if (readout === null || store.currentDataHall.value !== readout.dataHall) return null;
  return (
    <div id={POSITION_READOUT_ID} class={OVERLAY_CLASS} style={PANEL_STYLE}>
      {positionReadoutText(readout)}
    </div>
  );
}
