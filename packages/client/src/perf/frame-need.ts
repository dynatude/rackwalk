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
  | "change-pulse"
  | SteppedAnimation;

/**
 * The animations that want a frame only at each of their steps, not at every refresh: the
 * Text_Window scroll (hall-polish Requirement 31, criterion 6) and the Power_Button's Pending
 * pulse with the end of its press form (`power-pulse`; Requirement 36, criterion 8; Requirement
 * 37, criterion 5), both under Requirement 46, criterion 6. Each steps its own timer
 * (`FrameNeed.setNextStep`), and its frames are not continuous drawing, so the `DetectorFeed`
 * hands their spans to the monitor as hidden time.
 */
export type SteppedAnimation = "text-scroll" | "power-pulse";

const STEPPED: ReadonlySet<Animation> = new Set<SteppedAnimation>(["text-scroll", "power-pulse"]);

/** Whether `animation` draws only at its steps (`SteppedAnimation`). */
export function isSteppedAnimation(animation: Animation): animation is SteppedAnimation {
  return STEPPED.has(animation);
}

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
  /** The clock time of the next step of each running stepped animation that has one. */
  readonly #steps = new Map<SteppedAnimation, number>();

  /** An input of Requirement 21, criterion 1 changed, entering or leaving the Overhead_View included. */
  markDirty(): void {
    this.#dirty = true;
  }

  /**
   * Starts or ends one running animation. The shell also calls `markDirty` at the
   * start and end, so the last state of the animation is drawn. Ending a stepped animation
   * drops its next step.
   */
  setAnimating(animation: Animation, on: boolean): void {
    if (on) this.#running.add(animation);
    else {
      this.#running.delete(animation);
      if (isSteppedAnimation(animation)) this.#steps.delete(animation);
    }
  }

  /**
   * The clock time of the next step of a stepped animation, at which `refresh` wants a frame, or
   * `null` for none; it counts only while the animation runs.
   */
  setNextStep(animation: SteppedAnimation, at: number | null): void {
    if (at === null) this.#steps.delete(animation);
    else this.#steps.set(animation, at);
  }

  /**
   * Called once per `requestAnimationFrame` callback, with the clock time of the refresh, against
   * which the steps of the stepped animations are due (absent: none is due). A stepped animation
   * wants a frame only at a due step and never makes the refresh continuous.
   */
  refresh(blinkPhaseChanged: boolean, time?: number): Refresh {
    const dirty = this.#dirty;
    let animating = false;
    let stepDue = false;
    for (const animation of this.#running) {
      if (!isSteppedAnimation(animation)) animating = true;
      else {
        const at = this.#steps.get(animation);
        if (time !== undefined && at !== undefined && time >= at) stepDue = true;
      }
    }
    const continuous = animating || (dirty && this.#dirtyAtPreviousRefresh);
    this.#dirtyAtPreviousRefresh = dirty;
    return { wanted: dirty || animating || blinkPhaseChanged || stepDue, continuous };
  }

  /** Clears the dirty flag after a drawn frame. */
  tookFrame(): void {
    this.#dirty = false;
  }
}
