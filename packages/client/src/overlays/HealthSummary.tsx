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
import { type HealthState, type KindName, SEVERITY_ORDER } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import type { StateCounts, SummaryPick } from "../health/summary.js";
import { kindLabel, summaryCountLabel } from "./overlay-text.js";
import { HEALTH_BADGE_STYLE, TEXT_COLOURS } from "./palette.js";
import {
  HEADING_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface HealthSummaryProps {
  store: AppStore;
}

const HEADING_ID = "rw-health-summary-heading";

const TABLE_STYLE: CSSProperties = { borderCollapse: "collapse", width: "100%" };
const CELL_STYLE: CSSProperties = { padding: "2px 4px", textAlign: "left" };
const COLUMN_HEAD_STYLE: CSSProperties = {
  ...textStyle("panel-muted-text"),
  ...CELL_STYLE,
  fontSize: "12px",
  fontWeight: 600,
};

function countButtonStyle(state: HealthState, pressed: boolean): CSSProperties {
  return {
    ...textStyle(HEALTH_BADGE_STYLE[state]),
    font: "inherit",
    minWidth: "3em",
    border: "none",
    borderRadius: "3px",
    padding: "2px 6px",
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
}

function CountsTable({ caption, category, rows, pick, onPick }: CountsTableProps): JSX.Element {
  return (
    <table style={TABLE_STYLE}>
      <caption style={{ ...SUBHEADING_STYLE, textAlign: "left" }}>{caption}</caption>
      <thead>
        <tr>
          <th scope="col" style={COLUMN_HEAD_STYLE}>
            Kind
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
            <th scope="row" style={{ ...textStyle("panel-text"), ...CELL_STYLE, fontWeight: 400 }}>
              {kindLabel(row.kind)}
            </th>
            {SEVERITY_ORDER.map((state) => {
              const pressed =
                pick !== null &&
                pick.category === category &&
                pick.kind === row.kind &&
                pick.state === state;
              return (
                <td key={state} style={CELL_STYLE}>
                  <button
                    type="button"
                    style={countButtonStyle(state, pressed)}
                    aria-pressed={pressed}
                    aria-label={summaryCountLabel(row.kind, state, row.counts[state])}
                    onClick={() => onPick({ kind: row.kind, category, state })}
                  >
                    {row.counts[state]}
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

/** The Health_Summary; see the file header. */
export function HealthSummary({ store }: HealthSummaryProps): JSX.Element {
  const counts = store.healthSummary.value;
  const pick = store.healthSummaryHighlight.value;
  const onPick = (next: SummaryPick): void => store.pickSummaryCount(next);

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        Health summary
      </h2>
      {counts === null ? (
        <p style={MUTED_STYLE}>No data hall is open.</p>
      ) : (
        <>
          <p style={MUTED_STYLE}>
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
            />
          )}
          {counts.links.length > 0 ? (
            <CountsTable
              caption="Links"
              category="link"
              rows={counts.links}
              pick={pick}
              onPick={onPick}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
