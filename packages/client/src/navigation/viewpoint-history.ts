// The Viewpoint_History (hall-polish Requirement 15, criteria 11 and 12; design choice 16; tasks.md,
// task 19.7): a stack of the VIEWPOINT_HISTORY_LIMIT most recent camera poses from before the
// recorded camera moves, to which Back returns. Recording a pose onto a full stack drops the
// oldest one, and Back takes the most recent one off the stack.
//
// Pure: no clock, no DOM, no `three`. The Navigation_Controller (`navigation-controller.ts`) is the
// one writer; it records `{ dataHall, pose }` entries, so Back can return across Data_Halls.
import type { DataHallId } from "@rackwalk/contract";
import type { Pose } from "../geometry/place-hall.js";

/** The number of poses that the Viewpoint_History keeps (Requirement 15, criterion 11). */
export const VIEWPOINT_HISTORY_LIMIT = 20;

/**
 * The camera moves of Requirement 15, criterion 11, each of which records the pose from before the
 * move (`NavigationController.recordedMove`).
 */
export type ViewpointMove =
  | "go-to"
  | "search-result"
  | "next-issue"
  | "off-screen-cue"
  | "rear-panel"
  | "overview-map"
  | "floor-click"
  | "overhead-view"
  | "view-link";

/**
 * One recorded viewpoint: the camera pose, the Data_Hall that the camera stood in, and the move
 * that left it.
 */
export interface Viewpoint {
  dataHall: DataHallId;
  pose: Pose;
  move: ViewpointMove;
}

/** A stack of at most `limit` entries; the newest is on top. */
export class ViewpointHistory<T = Viewpoint> {
  readonly limit: number;
  readonly #entries: T[] = [];

  constructor(limit = VIEWPOINT_HISTORY_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`Viewpoint_History limit must be a positive integer, got ${limit}`);
    }
    this.limit = limit;
  }

  /** The number of entries held, at most `limit`. */
  get size(): number {
    return this.#entries.length;
  }

  /** The entries from the oldest to the most recent. */
  entries(): readonly T[] {
    return [...this.#entries];
  }

  /** The most recent entry, without removing it; undefined when the stack is empty. */
  peek(): T | undefined {
    return this.#entries[this.#entries.length - 1];
  }

  /** Puts `entry` on top; the oldest entry is dropped once more than `limit` are held. */
  record(entry: T): void {
    this.#entries.push(entry);
    if (this.#entries.length > this.limit)
      this.#entries.splice(0, this.#entries.length - this.limit);
  }

  /** Takes the most recent entry off the stack and returns it; undefined when the stack is empty. */
  back(): T | undefined {
    return this.#entries.pop();
  }

  /**
   * Replaces each entry with `update(entry)`, keeping the order; the Navigation_Controller uses it
   * to move the poses of a Data_Hall whose side width changed (hall-polish Req 44.8).
   */
  update(update: (entry: T) => T): void {
    for (let i = 0; i < this.#entries.length; i++) {
      this.#entries[i] = update(this.#entries[i] as T);
    }
  }

  /** Removes every entry. */
  clear(): void {
    this.#entries.length = 0;
  }
}
