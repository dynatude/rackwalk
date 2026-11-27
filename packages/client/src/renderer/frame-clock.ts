// The animation clock of the Hall_Renderer's frame loop (hall-view design.md, design choice 17).
// Pure: no DOM, no global clock. The frame loop hands it the `requestAnimationFrame` timestamps
// and the visibility changes, in the time base of `performance.now()`.
//
// The clock pauses while the tab is hidden: hidden time is cut out, so the clock time of a frame
// is its timestamp minus the hidden time before it, counted from the first frame. Blinking and
// camera animations read this time, so they continue where they stopped when the tab is shown
// again. The same events go to `FpsMonitor`, which cuts hidden time out of its windows in the same
// way (`../perf/fps-trigger.ts`).

export interface FrameTime {
  /** The clock time of the frame, in milliseconds from the first frame, hidden time excluded. */
  time: number;
  /** The clock time since the previous frame, in milliseconds; 0 on the first frame. */
  delta: number;
}

export class FrameClock {
  #hiddenSince: number | null = null;
  #hiddenTotal = 0;
  /** The timestamp of the first frame, or `null` before it. */
  #origin: number | null = null;
  /** The clock time of the latest frame. */
  #last = 0;
  #lastTimestamp = Number.NEGATIVE_INFINITY;

  /** Whether the tab is hidden. */
  get hidden(): boolean {
    return this.#hiddenSince !== null;
  }

  /** The tab became hidden at `t`. Ignored while hidden. */
  hide(t: number): void {
    if (this.#hiddenSince !== null || !Number.isFinite(t)) return;
    this.#hiddenSince = Math.max(t, this.#lastTimestamp);
  }

  /** The tab became visible at `t`. Ignored while visible. */
  show(t: number): void {
    if (this.#hiddenSince === null || !Number.isFinite(t)) return;
    if (this.#origin !== null) this.#hiddenTotal += Math.max(0, t - this.#hiddenSince);
    this.#hiddenSince = null;
  }

  /**
   * The clock time of a frame at timestamp `t`, or `null` for a frame that is not counted: while
   * hidden, with a timestamp that is not finite, or with one below an earlier frame's.
   */
  frame(t: number): FrameTime | null {
    if (this.#hiddenSince !== null || !Number.isFinite(t) || t < this.#lastTimestamp) return null;
    this.#lastTimestamp = t;
    if (this.#origin === null) {
      this.#origin = t;
      this.#last = 0;
      return { time: 0, delta: 0 };
    }
    const time = Math.max(this.#last, t - this.#origin - this.#hiddenTotal);
    const delta = time - this.#last;
    this.#last = time;
    return { time, delta };
  }
}
