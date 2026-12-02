// The latest-value activity queue of one Data_Hall (hall-polish design.md, "Backend data flow for
// measured activity"; decisions item 50, option A; Req 26.11, 26.12). Pure: no I/O, no clock
// reads, no timers.
//
// The State_Sync keeps one `ActivityQueue` per Data_Hall. It holds each item with an unsent change
// of its Activity_Values, by key, with the latest stepped values:
// - `offer(changes, lastSent)` folds each offered item's values over its pending values, so a
//   later read replaces an unsent value field by field (a field that the later read leaves out
//   keeps its pending value, as an item that a read leaves out keeps its last values). An item
//   whose resulting values all equal the values last sent for it leaves the queue, because sending
//   it would change nothing.
// - `take(max)` removes and returns up to `max` pending items, in code-unit order of their keys,
//   from a cursor that stands after the key last taken and wraps around at the end. Because the
//   cursor moves past every item that it takes, an item that is pending is taken within
//   ceil(M / max) takes, where M is the number of items that the queue has seen pending.
//
// The order of the keys is kept in a sorted array that is rebuilt only when a key that it does not
// hold becomes pending; a key taken from the queue stays in the array, skipped while not pending,
// so a read that changes the same items again rebuilds nothing. A walk of `take` costs at most one
// pass over the array.
import { ACTIVITY_VALUE_FIELDS, type ActivityValues, type ItemKey } from "@rackwalk/contract";

/** Gives the Activity_Values last sent for an item; undefined where none were sent. */
export type LastSentActivity = (key: ItemKey) => ActivityValues | undefined;

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The values of `over` laid over those of `base`, field by field; absent fields keep `base`. */
export function foldActivityValues(
  base: ActivityValues | undefined,
  over: ActivityValues,
): ActivityValues {
  const folded: ActivityValues = { ...base };
  for (const field of ACTIVITY_VALUE_FIELDS) {
    const value = over[field];
    if (value !== undefined) {
      folded[field] = value;
    }
  }
  return folded;
}

/** Whether every value of `values` equals the same field of `sent`. */
export function activitySent(values: ActivityValues, sent: ActivityValues | undefined): boolean {
  return ACTIVITY_VALUE_FIELDS.every(
    (field) => values[field] === undefined || values[field] === sent?.[field],
  );
}

export class ActivityQueue {
  /** The items with an unsent change, by key, with their latest values. */
  readonly #pending = new Map<ItemKey, ActivityValues>();
  /** The keys in code-unit order: every pending key and possibly keys taken since the rebuild. */
  #order: ItemKey[] = [];
  /** The keys that `#order` holds. */
  #ordered = new Set<ItemKey>();
  /** Whether a pending key is missing from `#order`. */
  #stale = false;
  /** The key last taken; the next `take` starts after it. Undefined before the first take. */
  #cursor: ItemKey | undefined;

  /** The number of items with an unsent change. */
  get pending(): number {
    return this.#pending.size;
  }

  /**
   * Offers the changed Activity_Values of a read (file header): each item's values are folded over
   * its pending values, and an item whose values then all equal `lastSent(key)` leaves the queue.
   */
  offer(changes: ReadonlyMap<ItemKey, ActivityValues>, lastSent: LastSentActivity): void {
    for (const [key, values] of changes) {
      const folded = foldActivityValues(this.#pending.get(key), values);
      if (activitySent(folded, lastSent(key))) {
        this.#pending.delete(key);
        continue;
      }
      this.#pending.set(key, folded);
      if (!this.#ordered.has(key)) {
        this.#stale = true;
      }
    }
  }

  /**
   * Removes and returns up to `max` pending items, from the cursor in key order, wrapping around
   * at the end (file header). The returned map iterates in the order taken.
   *
   * @throws RangeError when `max` is not a non-negative integer.
   */
  take(max: number): Map<ItemKey, ActivityValues> {
    if (!Number.isInteger(max) || max < 0) {
      throw new RangeError(`take needs a non-negative integer, got ${max}`);
    }
    const taken = new Map<ItemKey, ActivityValues>();
    if (max === 0 || this.#pending.size === 0) {
      return taken;
    }
    if (this.#stale) {
      this.#order = [...this.#pending.keys()].sort(compareCodeUnits);
      this.#ordered = new Set(this.#order);
      this.#stale = false;
    }
    const order = this.#order;
    const start = this.#cursor === undefined ? 0 : upperBound(order, this.#cursor);
    for (let step = 0; step < order.length && taken.size < max; step += 1) {
      const key = order[(start + step) % order.length] as ItemKey;
      const values = this.#pending.get(key);
      if (values !== undefined) {
        taken.set(key, values);
        this.#pending.delete(key);
        this.#cursor = key;
      }
    }
    return taken;
  }
}

/** The index of the first key of the sorted array that comes after `key`. */
function upperBound(order: readonly ItemKey[], key: ItemKey): number {
  let low = 0;
  let high = order.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (compareCodeUnits(order[mid] as ItemKey, key) <= 0) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}
