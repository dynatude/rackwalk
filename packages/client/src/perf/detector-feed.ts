// The combined hidden state of the low-frame-rate detector (hall-polish design.md, Architecture,
// "The frame loop becomes on-demand"; Requirement 21, criteria 5 and 6). Pure: no DOM, no clock.
//
// The frame loop draws only wanted frames, so idle spans and blink-only frames would reach
// `FpsMonitor` as empty or low windows and trigger the Reduced_Detail_Mode offer. `DetectorFeed`
// hands the monitor every span without continuous drawing as hidden time, the same way as a hidden
// tab. It keeps the two causes, a hidden tab and the absence of continuous drawing, and calls
// `monitor.hide(t)` when the first cause begins and `monitor.show(t)` only when both have ended,
// because `FpsMonitor` ignores a second `hide` while hidden. It calls `monitor.frame(t)` only for a
// frame drawn at a continuous refresh in a visible tab. `FpsMonitor` itself is unchanged.
//
// The steps of a stepped animation (`SteppedAnimation` of `frame-need.ts`), the Text_Window scroll
// (hall-polish task 60.5) and the Power_Button's Pending pulse and press form (`power-pulse`, task
// 62.4), are frames drawn at refreshes that are not continuous: a span whose
// only frames are such steps, like one whose only frames are blink phase changes, reaches the
// monitor as hidden time, so it never counts toward the low-frame-rate offer (Requirement 46,
// criterion 6).
//
// Before the first refresh no cause of idle time is recorded with the monitor: the monitor's
// windows start at its first counted frame, so time before it needs no hiding.

import type { FpsMonitor } from "./fps-trigger.js";
import type { Refresh } from "./frame-need.js";

export class DetectorFeed {
  readonly #monitor: FpsMonitor;
  #tabHidden = false;
  /** Whether continuous drawing has stopped, as of the latest refresh. */
  #idle = true;
  /** Whether the monitor is currently in a hidden interval that this feed started. */
  #monitorHidden = false;
  /** Whether any refresh has been seen; before it, idle time is not handed to the monitor. */
  #started = false;

  constructor(monitor: FpsMonitor) {
    this.#monitor = monitor;
  }

  /** The page's visibility changed at clock time `t`. */
  tabHidden(t: number, hidden: boolean): void {
    this.#tabHidden = hidden;
    this.#sync(t);
  }

  /**
   * One requestAnimationFrame callback at clock time `t`, with the `FrameNeed` answer for it and
   * whether a frame was drawn. Returns `true` once, at the frame at which the offer triggers.
   */
  refresh(t: number, refresh: Refresh, drawn: boolean): boolean {
    this.#started = true;
    this.#idle = !refresh.continuous;
    // A hidden interval is half-open, so a frame at the time it ends is visible: sync first.
    this.#sync(t);
    if (!drawn || !refresh.continuous || this.#tabHidden) return false;
    return this.#monitor.frame(t);
  }

  #sync(t: number): void {
    const hidden = this.#tabHidden || (this.#started && this.#idle);
    if (hidden && !this.#monitorHidden) {
      this.#monitor.hide(t);
      this.#monitorHidden = true;
    } else if (!hidden && this.#monitorHidden) {
      this.#monitor.show(t);
      this.#monitorHidden = false;
    }
  }
}
