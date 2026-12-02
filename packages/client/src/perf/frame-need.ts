/**
 * The frame-need accumulator of the on-demand frame loop (hall-polish design,
 * Architecture, "The frame loop becomes on-demand"; Requirement 21, criteria 1 to 4).
 *
 * Pure: no DOM, no `three`. The Hall_Renderer marks the frame dirty when an input
 * of Requirement 21, criterion 1 changes, reports the running animations of
 * criterion 4, and asks once per `requestAnimationFrame` callback whether a
 * frame is wanted and whether the refresh is part of continuous drawing.
 */

/** The running animations of Requirement 21, criterion 4. */
export type Animation =
  | "camera-move"
  | "animated-move"
  | "zoom"
  | "arrival"
  | "guided-walk"
  | "change-pulse";

/** The answer of `FrameNeed.refresh` for one refresh. */
export interface Refresh {
  /** A frame is to be drawn at this refresh. */
  wanted: boolean;
  /** This refresh is part of continuous drawing, so its frame feeds the low-frame-rate detector. */
  continuous: boolean;
}

export class FrameNeed {
  #dirty = false;
  #dirtyAtPreviousRefresh = false;
  readonly #running = new Set<Animation>();

  /** An input of Requirement 21, criterion 1 changed, entering or leaving the Overhead_View included. */
  markDirty(): void {
    this.#dirty = true;
  }

  /**
   * Starts or ends one running animation. The shell also calls `markDirty` at the
   * start and end, so the last state of the animation is drawn.
   */
  setAnimating(animation: Animation, on: boolean): void {
    if (on) this.#running.add(animation);
    else this.#running.delete(animation);
  }

  /** Called once per `requestAnimationFrame` callback. */
  refresh(blinkPhaseChanged: boolean): Refresh {
    const dirty = this.#dirty;
    const animating = this.#running.size > 0;
    const continuous = animating || (dirty && this.#dirtyAtPreviousRefresh);
    this.#dirtyAtPreviousRefresh = dirty;
    return { wanted: dirty || animating || blinkPhaseChanged, continuous };
  }

  /** Clears the dirty flag after a drawn frame. */
  tookFrame(): void {
    this.#dirty = false;
  }
}
