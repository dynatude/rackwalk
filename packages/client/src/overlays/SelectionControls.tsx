// The panel with the Next_Issue_Control and the Clear_Selection_Control (hall-view tasks.md,
// task 14.4; design choice 20; Requirement 2, criterion 8; Requirement 3, criterion 15;
// Requirement 5, criterion 13).
//
// The Next_Issue_Control asks the store for the next Critical or Degraded Equipment item after the
// cursor, which becomes the cursor, and hands the target to `onNextIssue`, which moves the camera to
// face its Front_Panel or Rear_Panel. Where the Data_Hall holds no such item, the panel says so.
// The Clear_Selection_Control clears the Selected_Item, the Selected_Group_Entity, the
// Association_Highlights, and the Health_Summary highlight. The Back control returns the camera to
// the most recent pose of the Viewpoint_History and is disabled while it is empty (hall-polish
// Requirement 15, criterion 12). The Overhead_View control enters and leaves the Overhead_View and
// is pressed while it is active (hall-polish Requirement 15, criteria 1 and 2). The same commands
// have the keys N, Backspace, O, and C in the Hall_View (`input/key-map.ts`). The Copy link control
// copies the page address with the View_Link parameters (hall-polish Requirement 18, criterion 3).
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import type { NextIssueTarget } from "../navigation/next-issue.js";
import {
  BUTTON_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  VISUALLY_HIDDEN,
} from "./styles.js";

export interface SelectionControlsProps {
  store: AppStore;
  /** The geometry of the current Data_Hall, or null while none is drawn. */
  geometry: HallGeometry | null;
  /** Moves the camera to the target (Req 2.8). */
  onNextIssue: (target: NextIssueTarget) => void;
  /** Whether the Viewpoint_History holds a pose to go back to. */
  canGoBack: boolean;
  /** The Back control (hall-polish Requirement 15, criterion 12). */
  onBack: () => void;
  /** Whether the Overhead_View is active, which the Overhead_View control shows as pressed. */
  overheadView: boolean;
  /** The Overhead_View control (hall-polish Requirement 15, criteria 1 and 2). */
  onToggleOverhead: () => void;
  /** The Copy link control (hall-polish Requirement 18, criterion 3); absent: no control. */
  onCopyLink?: (() => void) | undefined;
}

/** The Next_Issue_Control, the Back control, and the Clear_Selection_Control; see the file header. */
export function SelectionControls({
  store,
  geometry,
  onNextIssue,
  canGoBack,
  onBack,
  overheadView,
  onToggleOverhead,
  onCopyLink,
}: SelectionControlsProps): JSX.Element {
  const [noIssue, setNoIssue] = useState(false);
  const hallOpen = store.displayed.value !== null && geometry !== null;

  const next = (): void => {
    if (geometry === null) return;
    const target = store.nextIssue(geometry);
    setNoIssue(target === undefined);
    if (target !== undefined) onNextIssue(target);
  };

  return (
    // `minWidth: 0` keeps the fieldset in its column, whose width its buttons share.
    <fieldset class={OVERLAY_CLASS} style={{ ...PANEL_STYLE, margin: 0, minWidth: 0 }}>
      <legend style={VISUALLY_HIDDEN}>Issues and selection</legend>
      <div style={{ display: "flex", gap: "6px" }}>
        <button type="button" style={BUTTON_STYLE} disabled={!hallOpen} onClick={next}>
          Next issue
        </button>
        <button
          type="button"
          style={BUTTON_STYLE}
          disabled={!canGoBack}
          aria-keyshortcuts="Backspace"
          onClick={onBack}
        >
          Back
        </button>
        <button
          type="button"
          style={BUTTON_STYLE}
          disabled={!hallOpen}
          aria-pressed={overheadView}
          aria-keyshortcuts="O"
          onClick={onToggleOverhead}
        >
          Overhead view
        </button>
        <button
          type="button"
          style={BUTTON_STYLE}
          onClick={() => {
            setNoIssue(false);
            store.clearSelection();
          }}
        >
          Clear selection
        </button>
        {onCopyLink === undefined ? null : (
          <button type="button" style={BUTTON_STYLE} disabled={!hallOpen} onClick={onCopyLink}>
            Copy link
          </button>
        )}
      </div>
      {/* Takes no space while empty, so the pinned controls fit (hall-polish Req 11.5). */}
      <p style={noIssue ? MUTED_STYLE : { ...MUTED_STYLE, margin: 0 }} aria-live="polite">
        {noIssue ? "No Critical or Degraded equipment in this data hall." : ""}
      </p>
    </fieldset>
  );
}
