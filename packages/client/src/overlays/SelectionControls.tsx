// The panel with the Next_Issue_Control and the Clear_Selection_Control (hall-view tasks.md,
// task 14.4; design choice 20; Requirement 2, criterion 8; Requirement 3, criterion 15;
// Requirement 5, criterion 13).
//
// The Next_Issue_Control asks the store for the next Critical or Degraded Equipment item after the
// cursor, which becomes the cursor, and hands the target to `onNextIssue`, which moves the camera to
// face its Front_Panel or Rear_Panel. Where the Data_Hall holds no such item, the panel says so.
// The Clear_Selection_Control clears the Selected_Item, the Selected_Group_Entity, the
// Association_Highlights, and the Health_Summary highlight. The same commands have the keys N and
// C in the Hall_View (`input/key-map.ts`).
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
}

/** The Next_Issue_Control and the Clear_Selection_Control; see the file header. */
export function SelectionControls({
  store,
  geometry,
  onNextIssue,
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
    <fieldset class={OVERLAY_CLASS} style={{ ...PANEL_STYLE, border: "none", margin: 0 }}>
      <legend style={VISUALLY_HIDDEN}>Issues and selection</legend>
      <div style={{ display: "flex", gap: "6px" }}>
        <button type="button" style={BUTTON_STYLE} disabled={!hallOpen} onClick={next}>
          Next issue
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
      </div>
      <p style={MUTED_STYLE} aria-live="polite">
        {noIssue ? "No Critical or Degraded equipment in this data hall." : ""}
      </p>
    </fieldset>
  );
}
