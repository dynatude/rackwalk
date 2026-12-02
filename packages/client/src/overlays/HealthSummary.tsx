// The Health_Summary (hall-view tasks.md, task 14.5; Requirement 3, criteria 7, 8, 14, and 16):
// the counts of `healthSummary` (task 8.1) for the current Data_Hall, one table row per
// Equipment_Kind and, while a View_Layer is on, per Link_Kind of its Extension, with one button
// per Health_State in the Severity_Order.
//
// Each count is a toggle button (`aria-pressed`): selecting it calls `store.pickSummaryCount`,
// which highlights the count's Equipment items or Links in the Hall_View and their Racks on the
// Overview_Map (Req 3.8), and selecting the picked count again removes the highlight (Req 3.14).
// The picked count is also shown without colour, by an underline and an inset ring. Each button's
// accessible name states the kind, the count, and the Health_State, so it reads alone.
//
// A count that a State_Sync update changed is marked for 3 seconds by a dashed border and the
// sign `CHANGED_COUNT_SIGN`, and its accessible name ends in "changed" (hall-polish task 15.5,
// Req 16.6); the clock of the marks is injected (`change-marks.ts`).
import { type HealthState, type KindName, SEVERITY_ORDER } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import type { StateCounts, SummaryCounts, SummaryPick } from "../health/summary.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  BROWSER_CHANGE_MARK_CLOCK,
  type ChangeMarkClock,
  changedSummaryCounts,
  ExpiringMarks,
  summaryCountKey,
} from "./change-marks.js";
import { kindLabel, summaryCountLabel } from "./overlay-text.js";
import { HEALTH_BADGE_STYLE, TEXT_COLOURS } from "./palette.js";
import {
  FORCED_ONLY_CLASS,
  HEADING_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
  VISUALLY_HIDDEN,
} from "./styles.js";

export interface HealthSummaryProps {
  store: AppStore;
  /** The clock of the change marks (hall-polish Req 16.6); the browser's when absent. */
  clock?: ChangeMarkClock;
}

/** The visible sign of a changed count, beside the number: a shape, not a colour (Req 16.6). */
export const CHANGED_COUNT_SIGN = "\u0394";

const HEADING_ID = "rw-health-summary-heading";

const TABLE_STYLE: CSSProperties = { borderCollapse: "collapse", width: "100%" };
const CELL_STYLE: CSSProperties = { padding: "2px 4px", textAlign: "left" };
/** A kind name that wraps takes two short lines. */
const ROW_HEAD_STYLE: CSSProperties = { ...CELL_STYLE, fontWeight: 400, lineHeight: 1.2 };
const COLUMN_HEAD_STYLE: CSSProperties = {
  ...textStyle("panel-muted-text"),
  ...CELL_STYLE,
  fontSize: "12px",
  fontWeight: 600,
};

/** The width of the change mark's border, reserved transparent on unchanged counts. */
const CHANGE_MARK_BORDER_WIDTH = "2px";

function countButtonStyle(state: HealthState, pressed: boolean, changed: boolean): CSSProperties {
  return {
    ...textStyle(HEALTH_BADGE_STYLE[state]),
    font: "inherit",
    minWidth: "3em",
    // A changed count (hall-polish Req 16.6): a dashed border and the sign, never colour alone.
    // The border, not the outline, carries the mark, so the `:focus-visible` outline of
    // `OVERLAY_STYLESHEET` still shows on every count. Unchanged counts reserve the same border
    // width, transparent, so a mark does not shift the layout; the padding is 2px smaller on
    // each side to keep the button's size.
    border: changed
      ? `${CHANGE_MARK_BORDER_WIDTH} dashed ${TEXT_COLOURS.primary}`
      : `${CHANGE_MARK_BORDER_WIDTH} solid transparent`,
    borderRadius: "3px",
    padding: "0 4px",
    cursor: "pointer",
    textDecoration: pressed ? "underline" : "none",
    fontWeight: pressed ? 700 : 400,
    boxShadow: pressed ? `inset 0 0 0 2px ${TEXT_COLOURS.onHealth}` : "none",
  };
}

interface CountsTableProps {
  caption: string;
  category: SummaryPick["category"];
  rows: readonly { kind: KindName; counts: StateCounts }[];
  pick: SummaryPick | null;
  onPick: (pick: SummaryPick) => void;
  /** The `summaryCountKey`s of the counts marked as changed. */
  changed: ReadonlySet<string>;
}

function CountsTable({
  caption,
  category,
  rows,
  pick,
  onPick,
  changed,
}: CountsTableProps): JSX.Element {
  // The caption names the table for screen readers; the first column head shows the same name, so
  // the table spends no line on a visible caption (hall-polish task 22.11; Req 11.5).
  return (
    <table style={TABLE_STYLE}>
      <caption style={VISUALLY_HIDDEN}>{caption}</caption>
      <thead>
        <tr>
          <th scope="col" style={{ ...COLUMN_HEAD_STYLE, ...textStyle("panel-text") }}>
            {caption}
          </th>
          {SEVERITY_ORDER.map((state) => (
            <th key={state} scope="col" style={COLUMN_HEAD_STYLE}>
              {state}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.kind}>
            <th scope="row" style={{ ...textStyle("panel-text"), ...ROW_HEAD_STYLE }}>
              {kindLabel(row.kind)}
            </th>
            {SEVERITY_ORDER.map((state) => {
              const pressed =
                pick !== null &&
                pick.category === category &&
                pick.kind === row.kind &&
                pick.state === state;
              const isChanged = changed.has(summaryCountKey(category, row.kind, state));
              const label = summaryCountLabel(row.kind, state, row.counts[state]);
              return (
                <td key={state} style={CELL_STYLE}>
                  <button
                    type="button"
                    style={countButtonStyle(state, pressed, isChanged)}
                    aria-pressed={pressed}
                    aria-label={isChanged ? `${label}, changed` : label}
                    data-changed={isChanged ? "true" : undefined}
                    onClick={() => onPick({ kind: row.kind, category, state })}
                  >
                    {row.counts[state]}
                    {/* Under forced colors the badge names its Health_State (Req 23.2). */}
                    <span class={FORCED_ONLY_CLASS} aria-hidden="true">
                      {` ${state}`}
                    </span>
                    {isChanged ? <span aria-hidden="true"> {CHANGED_COUNT_SIGN}</span> : null}
                  </button>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface CountTracking {
  state: DisplayedState | null;
  counts: SummaryCounts | null;
  marks: ExpiringMarks<string>;
}

/**
 * The counts that a State_Sync update changed within the last 3 seconds (hall-polish Req 16.6):
 * the counts differing from the last Health_Summary of the same displayed state. A new displayed
 * state, as a Data_Hall's opening or a reconnection loads, marks nothing (Req 16.5). The overlay
 * renders again when the next mark expires.
 */
function useChangedCounts(
  state: DisplayedState | null,
  counts: SummaryCounts | null,
  clock: ChangeMarkClock,
): ReadonlySet<string> {
  const tracking = useRef<CountTracking | null>(null);
  const [, setTick] = useState(0);
  if (tracking.current === null) {
    tracking.current = { state, counts, marks: new ExpiringMarks<string>() };
  }
  const track = tracking.current;
  const now = clock.now();
  if (track.state !== state) {
    track.state = state;
    track.marks.clear();
  } else if (track.counts !== counts && track.counts !== null && counts !== null) {
    track.marks.mark(changedSummaryCounts(track.counts, counts), now);
  }
  track.counts = counts;
  const live = track.marks.live(now);
  const wait = track.marks.nextExpiry(now);
  useEffect(() => {
    if (wait === undefined) return;
    const handle = clock.setTimeout(() => setTick((tick) => tick + 1), wait);
    return () => clock.clearTimeout(handle);
  }, [wait, clock]);
  return live;
}

/** The Health_Summary; see the file header. */
export function HealthSummary({
  store,
  clock = BROWSER_CHANGE_MARK_CLOCK,
}: HealthSummaryProps): JSX.Element {
  const counts = store.healthSummary.value;
  const pick = store.healthSummaryHighlight.value;
  const onPick = (next: SummaryPick): void => store.pickSummaryCount(next);
  const changed = useChangedCounts(store.displayed.value, counts, clock);

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        Health summary
      </h2>
      {counts === null ? (
        <p style={MUTED_STYLE}>No data hall is open.</p>
      ) : (
        <>
          {/* Read by screen readers before the counts; each count is a toggle button, which
              sighted Users see (hall-polish task 22.11; Req 11.5). */}
          <p style={VISUALLY_HIDDEN}>
            Select a count to highlight its items; select it again to clear.
          </p>
          {counts.equipment.length === 0 ? (
            <p style={MUTED_STYLE}>This data hall holds no equipment.</p>
          ) : (
            <CountsTable
              caption="Equipment"
              category="equipment"
              rows={counts.equipment}
              pick={pick}
              onPick={onPick}
              changed={changed}
            />
          )}
          {counts.links.length > 0 ? (
            <CountsTable
              caption="Links"
              category="link"
              rows={counts.links}
              pick={pick}
              onPick={onPick}
              changed={changed}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
