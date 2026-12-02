// The Color_By control (hall-polish tasks.md, task 32.3; Requirement 4, criteria 4, 5, and 13):
// a labelled menu of the Color_By_Modes that the open Data_Hall offers (`AppStore.colorByModes`,
// from `offeredColorByModes`: decisions item 49), showing the mode that applies there. The shell
// shows it below the rows of the View_Layer_Control, in the View layers fold (task 21.1 pins only
// the controls used every minute; a fold of its own took the top bar past the coverage limit of
// Requirement 11, criterion 5: user decision of task 33), and the Settings_Panel shows it among
// the other Rackwalk_Settings.
//
// The control only reports the choice. Its owner stores it in the Rackwalk_Settings
// (`AppStore.chooseColorBy`, or the Settings_Panel's `change`), and the store applies the stored
// mode, or None where the Data_Hall does not offer it, as `RenderSettings.colorBy` and as the
// Legend's palette.
import type { ColorByModeId } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { OfferedColorByMode, ResolvedColorBy } from "../render-model/color-by.js";
import { textStyle } from "./styles.js";

export interface ColorByControlProps {
  /** The id of the menu, so that each instance has its own label. */
  id: string;
  /** The offered modes, in menu order. */
  modes: readonly OfferedColorByMode[];
  /** The mode shown as chosen; a mode that `modes` does not hold shows as None. */
  value: ColorByModeId;
  onChoose: (mode: ColorByModeId) => void;
}

/** The identifier of a resolved Color_By_Mode. */
export function colorByModeIdOf(resolved: ResolvedColorBy): ColorByModeId {
  switch (resolved.kind) {
    case "none":
      return "none";
    case "availability-zone":
      return "availability-zone";
    case "quantity":
      return resolved.id;
  }
}

/** The mode that the menu shows: `value` where it is offered, None otherwise (Req 4.13). */
export function shownColorByMode(
  value: ColorByModeId,
  modes: readonly OfferedColorByMode[],
): ColorByModeId {
  return modes.some((mode) => mode.id === value) ? value : "none";
}

const ROW_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  display: "flex",
  alignItems: "center",
  gap: "8px",
  margin: "4px 0",
};

/** The Color_By control; see the file header. */
export function ColorByControl({ id, modes, value, onChoose }: ColorByControlProps): JSX.Element {
  return (
    <div style={ROW_STYLE}>
      <label for={id}>Color by</label>
      <select
        id={id}
        value={shownColorByMode(value, modes)}
        onChange={(event) => {
          const chosen = (event.currentTarget as HTMLSelectElement).value;
          const mode = modes.find((m) => m.id === chosen);
          if (mode !== undefined) onChoose(mode.id);
        }}
      >
        {modes.map((mode) => (
          <option key={mode.id} value={mode.id}>
            {mode.label}
          </option>
        ))}
      </select>
    </div>
  );
}
