// The Text_Windows of the faces (hall-polish Requirement 31, design choice 37): the one
// text-fitting rule for every face text. Each text has a window of its own and is drawn at the
// one em height that the size table gives it. A text that fits is drawn whole; a longer one is cut
// with a leading ellipsis so that its end stays (criteria 3, 4; decisions item 97). While its
// Equipment item is lit, a cut text scrolls through its window in whole code points (criteria 6,
// 7; decisions item 70), and at most three Equipment items are lit at once (criterion 15).
//
// Pure: no three, no DOM. Widths are measured with a `TextMeasure`, in practice the Mono atlas
// measure of `renderer/glyph-layout.ts`, so a fitted text lies inside its window as drawn.

import type { ComponentKey, EntityKey, ItemKey } from "@rackwalk/contract";
import type { TextMeasure } from "../geometry/face-layout.js";
import type { DisplayedState } from "../state/displayed-state.js";

/** The ellipsis that starts a cut face text. */
export const TEXT_WINDOW_ELLIPSIS = "…";

/** How long a scrolling text shows from its start before it moves (Requirement 31, criterion 6). */
export const SCROLL_START_HOLD_MS = 1000;

/** The time between two steps of one code point (Requirement 31, criterion 6). */
export const SCROLL_STEP_MS = 250;

/** How long a scrolling text pauses with its last code point at the window's end. */
export const SCROLL_END_PAUSE_MS = 1500;

/** At most this many Equipment items have lit Text_Windows (Requirement 31, criterion 15). */
export const MAX_LIT_ITEMS = 3;

/** The drawn width of `text` at em height `em`. */
function widthOf(text: string, em: number, measure: TextMeasure): number {
  if (text.length === 0) return 0;
  const { left, right } = measure.extent(text, em, "start");
  return right - left;
}

function fits(text: string, window: number, em: number, measure: TextMeasure): boolean {
  return widthOf(text, em, measure) <= window;
}

/**
 * The text to draw in a Text_Window `window` metres wide at em height `em`: the whole text where
 * it fits (Requirement 31, criterion 3), else the longest end of the text behind a leading
 * ellipsis that fits (criterion 4). Where not even the ellipsis fits, nothing is drawn, so the
 * drawn text never leaves its window (criterion 5).
 */
export function fitText(text: string, window: number, em: number, measure: TextMeasure): string {
  if (fits(text, window, em, measure)) return text;
  const codePoints = Array.from(text);
  for (let start = 1; start <= codePoints.length; start++) {
    const cut = TEXT_WINDOW_ELLIPSIS + codePoints.slice(start).join("");
    if (fits(cut, window, em, measure)) return cut;
  }
  return "";
}

/** The first code point at which the end of the text fits the window: the last scroll offset. */
function lastOffset(codePoints: readonly string[], window: number, em: number, m: TextMeasure) {
  for (let k = 0; k < codePoints.length; k++) {
    if (fits(codePoints.slice(k).join(""), window, em, m)) return k;
  }
  return codePoints.length;
}

/** The scroll offset, in code points, at `elapsedMs` into a cycle whose last offset is `last`. */
function offsetAt(last: number, elapsedMs: number): number {
  if (last === 0) return 0;
  const cycle = SCROLL_START_HOLD_MS + (last - 1) * SCROLL_STEP_MS + SCROLL_END_PAUSE_MS;
  const t = ((Math.max(0, elapsedMs) % cycle) + cycle) % cycle;
  if (t < SCROLL_START_HOLD_MS) return 0;
  return Math.min(last, 1 + Math.floor((t - SCROLL_START_HOLD_MS) / SCROLL_STEP_MS));
}

/** The longest run of whole code points from `offset` that fits the window. */
function sliceFrom(
  codePoints: readonly string[],
  offset: number,
  window: number,
  em: number,
  measure: TextMeasure,
): string {
  for (let end = codePoints.length; end > offset; end--) {
    const slice = codePoints.slice(offset, end).join("");
    if (fits(slice, window, em, measure)) return slice;
  }
  return "";
}

/**
 * The text to draw while a text scrolls, `elapsedMs` after its Equipment item became lit
 * (Requirement 31, criteria 6, 7): the start for `SCROLL_START_HOLD_MS`, then one code point
 * further every `SCROLL_STEP_MS` until the last code point stands at the window's end, a pause of
 * `SCROLL_END_PAUSE_MS`, then the start again. Only whole code points, never an ellipsis. A text
 * that fits its window is returned whole. The caller scrolls only lit items and not under reduced
 * motion (criteria 8, 9).
 */
export function scrollStep(
  text: string,
  window: number,
  em: number,
  elapsedMs: number,
  measure: TextMeasure,
): string {
  if (fits(text, window, em, measure)) return text;
  const codePoints = Array.from(text);
  const offset = offsetAt(lastOffset(codePoints, window, em, measure), elapsedMs);
  return sliceFrom(codePoints, offset, window, em, measure);
}

/**
 * The time from `elapsedMs` to the next change of `scrollStep`, so that the frame loop draws a
 * frame only at a scroll step (Requirement 46, criterion 6). `undefined` for a text that fits and
 * so never scrolls.
 */
export function msToNextScrollStep(
  text: string,
  window: number,
  em: number,
  elapsedMs: number,
  measure: TextMeasure,
): number | undefined {
  if (fits(text, window, em, measure)) return undefined;
  const last = lastOffset(Array.from(text), window, em, measure);
  if (last === 0) return undefined;
  const cycle = SCROLL_START_HOLD_MS + (last - 1) * SCROLL_STEP_MS + SCROLL_END_PAUSE_MS;
  const t = Math.max(0, elapsedMs) % cycle;
  if (t < SCROLL_START_HOLD_MS) return SCROLL_START_HOLD_MS - t;
  const lastAt = SCROLL_START_HOLD_MS + (last - 1) * SCROLL_STEP_MS;
  if (t >= lastAt) return cycle - t;
  return SCROLL_STEP_MS - ((t - SCROLL_START_HOLD_MS) % SCROLL_STEP_MS);
}

/**
 * The Equipment items whose Text_Windows are lit (Requirement 31, criteria 11, 15): the one under
 * the pointer, the one with keyboard focus, and the Selected_Item, each once, in that order. Each
 * argument is the Equipment item of that state, or `null`; the caller maps a Component under the
 * pointer to its Equipment item. At most `MAX_LIT_ITEMS` items.
 */
export function litItems(
  pointer: EntityKey | null,
  focus: EntityKey | null,
  selected: EntityKey | null,
): readonly EntityKey[] {
  const lit: EntityKey[] = [];
  for (const key of [pointer, focus, selected]) {
    if (key !== null && !lit.includes(key)) lit.push(key);
  }
  return lit.slice(0, MAX_LIT_ITEMS);
}

/**
 * The placed Equipment item of a Hall_Item: the item itself where it is placed Equipment, the
 * Equipment item of a Component's entity where that is placed, else null (a Link, or an item not
 * in the Layout).
 */
export function equipmentOfItem(
  state: Pick<DisplayedState, "placements" | "components">,
  key: ItemKey | null,
): EntityKey | null {
  if (key === null) return null;
  if (state.placements.has(key as EntityKey)) return key as EntityKey;
  const owner = state.components.get(key as ComponentKey)?.entityKey;
  return owner !== undefined && state.placements.has(owner) ? owner : null;
}

/**
 * `litItems` for the Hall_Items under the pointer, with keyboard focus, and selected, each mapped
 * to its Equipment item (`equipmentOfItem`).
 */
export function litItemsOf(
  state: Pick<DisplayedState, "placements" | "components">,
  pointer: ItemKey | null,
  focus: ItemKey | null,
  selected: ItemKey | null,
): readonly EntityKey[] {
  return litItems(
    equipmentOfItem(state, pointer),
    equipmentOfItem(state, focus),
    equipmentOfItem(state, selected),
  );
}
