// The low-frame-rate detector and the once-per-Session offer of the Reduced_Detail_Mode
// (hall-view design.md, design choice 17; Property 24; Requirement 8, criteria 4 and 8). Pure apart
// from the storage that `ReducedDetailOffer` is given: no DOM, no clock, no globals.
//
// Visible time. Hidden intervals are cut out of the clock and the visible time on either side is
// joined. Each interval is half-open, [start, end): a frame at `start` is hidden and a frame at
// `end` is visible. The visible time of a visible frame at `t` is `t` minus the length of the
// hidden time before `t`. So a window that is open when the tab is hidden carries on when the tab
// is visible again, and the hidden time adds no windows and no frames. This is the reading of
// "counting only visible time" in Property 24. It follows the spike's run 2, in which a hidden tab
// delivered no frames and must not count as low frame rate. Overlapping or touching intervals are
// merged. An interval whose start is not finite, or whose end is not above its start, is ignored.
// An end of `Infinity` stands for a tab that is still hidden.
//
// Counted frames. Frame `i` counts when its timestamp is finite, is not below any earlier finite
// timestamp of the array (the frame loop's timestamps rise, so a lower one is skipped as out of
// order), and lies in no hidden interval.
//
// Windows. The windows are consecutive 1-second spans of visible time from the visible time `o`
// of the first counted frame: window `k` is [o + k * 1000, o + (k + 1) * 1000). The frames per
// second of a window is the number of counted frames in it. A window is complete once a counted
// frame lies at or beyond its end, so the window still open at the last counted frame is not
// judged. A window without counted frames, as in a stall of the renderer, has 0 frames per
// second. A window is low when it has fewer than 20 counted frames.
//
// Trigger. `fpsTrigger` reports the first counted frame at which ten consecutive complete windows
// are low (Requirement 8, criterion 4), or `null` when there is none. That frame is the one whose
// arrival completes the tenth low window.
//
// Incremental form. `FpsMonitor` takes the same input one event at a time, so the frame loop does
// not keep all timestamps: `frame(t)` for each frame, `hide(t)` when the tab is hidden, and
// `show(t)` when it is visible again. `frame` returns `true` exactly once, at the frame that
// `fpsTrigger` reports. `fpsTrigger` is the fold of `FpsMonitor` over the frames in array order,
// with the merged interval boundaries handed to the monitor in time order before each frame they
// do not follow, so the two forms cannot disagree: a test of `fpsTrigger` tests `FpsMonitor` fed in
// time order.
//
// The Session. The offer is made at most once per Session (Requirement 8, criterion 8).
// `ReducedDetailOffer` marks the offer with a flag in the storage it is given and never throws on
// a storage error. When the storage cannot be read or written, an in-memory flag still keeps the
// offer to at most once while the page is loaded.
// - With a Session tag (access-and-audit: `SessionInfo.sessionTag`), the flag holds the tag, so
//   the offer is made once per Session: the bootstrap passes `localStorage`, and a reload or a new
//   tab in the same Session does not offer again, while the next Session offers anew.
// - Without a tag, the flag holds a fixed value, and the storage decides what a Session is: with
//   `sessionStorage`, one browser tab lifetime, as before access-and-audit.

/** The length of one window of visible time, in milliseconds (Req 8.4). */
export const FPS_WINDOW_MS = 1000;
/** A window with fewer counted frames than this is low (Req 8.4: below 20 frames per second). */
export const LOW_FPS_THRESHOLD = 20;
/** The number of consecutive low windows that triggers the offer (Req 8.4: 10 consecutive seconds). */
export const LOW_FPS_WINDOWS = 10;

/** A span of clock time in which the tab was hidden, half-open: [start, end). */
export interface HiddenInterval {
  start: number;
  /** `Infinity` while the tab is still hidden. */
  end: number;
}

/** The frame at which `fpsTrigger` first reports ten consecutive low windows. */
export interface FpsTriggerResult {
  /** The index of the frame in `frameTimestamps`. */
  frameIndex: number;
  /** The timestamp of that frame. */
  timestamp: number;
}

/**
 * Follows the frame rate over consecutive 1-second windows of visible time, one event at a time,
 * and reports when ten consecutive windows are each under 20 frames per second. Events are given
 * in time order. `hide` while hidden and `show` while visible are ignored.
 */
export class FpsMonitor {
  /** The highest finite frame timestamp seen; a lower one is out of order and skipped. */
  #lastTimestamp = Number.NEGATIVE_INFINITY;
  /** The total length of the hidden intervals that have ended. */
  #hiddenTotal = 0;
  /** The start of the current hidden interval, or `null` while the tab is visible. */
  #hiddenSince: number | null = null;
  /** The visible time of the first counted frame, or `null` before it. */
  #origin: number | null = null;
  /** The index of the window that holds the latest counted frame. */
  #window = 0;
  /** The counted frames in that window so far. */
  #count = 0;
  /** The number of consecutive low complete windows up to the current window. */
  #lowRun = 0;
  #fired = false;

  /** Whether the monitor has reported its trigger. */
  get fired(): boolean {
    return this.#fired;
  }

  /** The tab became hidden at clock time `t`. */
  hide(t: number): void {
    if (this.#hiddenSince !== null || !Number.isFinite(t)) return;
    // A hidden interval never starts before a frame already counted, so visible time never falls.
    this.#hiddenSince = Math.max(t, this.#lastTimestamp);
  }

  /** The tab became visible again at clock time `t`. */
  show(t: number): void {
    if (this.#hiddenSince === null || !Number.isFinite(t)) return;
    this.#hiddenTotal += Math.max(t, this.#hiddenSince) - this.#hiddenSince;
    this.#hiddenSince = null;
  }

  /**
   * A frame was drawn at clock time `t`. Returns `true` on the one frame at which ten consecutive
   * complete windows are low, and `false` on every other frame.
   */
  frame(t: number): boolean {
    if (!Number.isFinite(t) || t < this.#lastTimestamp) return false;
    this.#lastTimestamp = t;
    if (this.#hiddenSince !== null && t >= this.#hiddenSince) return false;
    const visible = t - this.#hiddenTotal;
    if (this.#origin === null) {
      this.#origin = visible;
      this.#window = 0;
      this.#count = 1;
      return false;
    }
    const index = Math.floor((visible - this.#origin) / FPS_WINDOW_MS);
    if (index > this.#window) {
      // Close the window of the previous counted frame, then the empty windows after it.
      this.#lowRun = this.#count < LOW_FPS_THRESHOLD ? this.#lowRun + 1 : 0;
      this.#lowRun += index - this.#window - 1;
      this.#window = index;
      this.#count = 0;
    }
    this.#count += 1;
    if (!this.#fired && this.#lowRun >= LOW_FPS_WINDOWS) {
      this.#fired = true;
      return true;
    }
    return false;
  }
}

/** Sorts the usable intervals and merges those that overlap or touch. */
function mergeHiddenIntervals(intervals: readonly HiddenInterval[]): HiddenInterval[] {
  const usable = intervals
    .filter((i) => Number.isFinite(i.start) && !Number.isNaN(i.end) && i.end > i.start)
    .map((i) => ({ start: i.start, end: i.end }))
    .sort((a, b) => a.start - b.start);
  const merged: HiddenInterval[] = [];
  for (const interval of usable) {
    const last = merged[merged.length - 1];
    if (last !== undefined && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push(interval);
    }
  }
  return merged;
}

/**
 * Reports the first frame at which ten consecutive 1-second windows of visible time each have
 * fewer than 20 frames, or `null` when there is none (design choice 17; Req 8.4). See the file
 * comment for how hidden intervals, windows, and out-of-order timestamps are handled.
 */
export function fpsTrigger(
  frameTimestamps: readonly number[],
  hiddenIntervals: readonly HiddenInterval[],
): FpsTriggerResult | null {
  const boundaries: { time: number; hide: boolean }[] = [];
  for (const interval of mergeHiddenIntervals(hiddenIntervals)) {
    boundaries.push({ time: interval.start, hide: true }, { time: interval.end, hide: false });
  }
  const monitor = new FpsMonitor();
  let next = 0;
  for (let i = 0; i < frameTimestamps.length; i += 1) {
    const t = frameTimestamps[i] as number;
    // Each boundary at or before the frame comes first, because the intervals are half-open. A
    // non-finite timestamp is skipped by the monitor and must not hand it any boundary: `Infinity`
    // would otherwise pass every boundary, including those of intervals after later frames.
    if (!Number.isFinite(t)) continue;
    for (let b = boundaries[next]; b !== undefined && b.time <= t; b = boundaries[next]) {
      if (b.hide) monitor.hide(b.time);
      else monitor.show(b.time);
      next += 1;
    }
    if (monitor.frame(t)) return { frameIndex: i, timestamp: t };
  }
  return null;
}

/** The part of the Web Storage interface that `ReducedDetailOffer` uses, such as `sessionStorage`. */
export interface OfferFlagStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The storage key of the flag that the offer was made in this Session. */
export const REDUCED_DETAIL_OFFER_KEY = "rackwalk.reducedDetailOffered";
const OFFERED = "1";

/**
 * The once-per-Session offer of the Reduced_Detail_Mode (design choice 17; Req 8.8;
 * access-and-audit tasks.md, task 11.8). The flag holds `sessionTag` where one is given, so a flag
 * of an earlier Session does not count; see the file header. A caller in which reading the storage
 * itself can throw passes `null`, and the offer is then kept to once while the page is loaded. No
 * method throws.
 */
export class ReducedDetailOffer {
  readonly #storage: OfferFlagStorage | null;
  readonly #flag: string;
  /** Set once the offer is made in this page, whether or not the storage took the flag. */
  #offeredHere = false;

  constructor(storage: OfferFlagStorage | null, sessionTag?: string) {
    this.#storage = storage;
    this.#flag = sessionTag === undefined || sessionTag === "" ? OFFERED : sessionTag;
  }

  /** Whether the offer was already made in this Session. */
  get offered(): boolean {
    if (this.#offeredHere) return true;
    try {
      return this.#storage?.getItem(REDUCED_DETAIL_OFFER_KEY) === this.#flag;
    } catch {
      return false;
    }
  }

  /**
   * Returns `true` when the offer may be shown now, which is the first call in the Session, and
   * records that it was made. Returns `false` once the offer was made.
   */
  tryOffer(): boolean {
    if (this.offered) return false;
    this.#offeredHere = true;
    try {
      this.#storage?.setItem(REDUCED_DETAIL_OFFER_KEY, this.#flag);
    } catch {
      // The in-memory flag still keeps the offer to once while the page is loaded.
    }
    return true;
  }
}
