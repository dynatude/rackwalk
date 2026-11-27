// The Keyboard_Help (hall-view tasks.md, task 14.4; Requirement 9, criterion 9): the keys of each
// Hall_View keyboard command, built from the key map (`keyboardHelp` in `input/key-map.ts`), so the
// help cannot drift from the bindings. It lists the configured Focus_Switch_Key, the
// face-the-other-panel key, and the keys that reach and operate the View_Layer_Control.
//
// The list is a table of command and keys inside a native `<details>` disclosure, so the User
// opens and closes it with Enter or Space on its summary and no script manages the focus.
import type { JSX } from "preact";
import { keyboardHelp } from "../input/key-map.js";
import { OVERLAY_CLASS, PANEL_STYLE, textStyle } from "./styles.js";

export interface KeyboardHelpProps {
  /** The Focus_Switch_Key of the Rackwalk_Settings, as a `KeyboardEvent.key` value. */
  focusSwitchKey: string;
  /** Whether the list starts open. */
  open?: boolean;
}

/** Table cells sit on the raised surface, as the Keyboard_Help list does in `palette.ts`. */
const CELL_STYLE = { ...textStyle("notification-text"), padding: "2px 6px" };

/** The Keyboard_Help; see the file header. */
export function KeyboardHelp({ focusSwitchKey, open = false }: KeyboardHelpProps): JSX.Element {
  const entries = keyboardHelp(focusSwitchKey);
  return (
    <details class={OVERLAY_CLASS} style={PANEL_STYLE} open={open}>
      <summary style={{ ...textStyle("panel-text"), fontWeight: 600, cursor: "pointer" }}>
        Keyboard help
      </summary>
      <table style={{ ...textStyle("notification-text"), borderCollapse: "collapse" }}>
        <caption style={{ ...textStyle("panel-muted-text"), textAlign: "left" }}>
          Hall view keyboard commands
        </caption>
        <thead>
          <tr>
            <th scope="col" style={{ ...CELL_STYLE, textAlign: "left" }}>
              Command
            </th>
            <th scope="col" style={{ ...CELL_STYLE, textAlign: "left" }}>
              Keys
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <th scope="row" style={{ ...CELL_STYLE, textAlign: "left", fontWeight: "normal" }}>
                {entry.description}
              </th>
              <td style={CELL_STYLE}>
                {entry.keys.map((key, index) => (
                  <span key={key}>
                    {index > 0 ? " or " : ""}
                    <kbd>{key}</kbd>
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
