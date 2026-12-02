// The Keyboard_Help (hall-view tasks.md, task 14.4; Requirement 9, criterion 9): the keys of each
// Hall_View keyboard command, built from the key map (`keyboardHelp` in `input/key-map.ts`), so the
// help cannot drift from the bindings. It lists the configured Focus_Switch_Key, the
// face-the-other-panel key, and the keys that reach and operate the View_Layer_Control.
//
// The list is a table of command and keys inside a native `<details>` disclosure, so the User
// opens and closes it with Enter or Space on its summary. The `?` key of the Hall_View
// (hall-polish Requirement 10, criterion 17) opens it through the `open` prop and moves focus to
// its summary, `KEYBOARD_HELP_SUMMARY_ID`; `onToggle` reports each open and close of the
// disclosure, so the owner's open state follows the User's own toggles.
//
// After the key table, a second table captioned "Pointer and touchpad" lists the Pointer_Entries
// of `POINTER_HELP` (bugfix `turning-needs-right-button`, Requirement 9, criteria 5, 6, 9): look
// around with the right mouse button, and turn with a sideways two-finger swipe. Each gesture is
// plain text, not a `<kbd>`, because it is no key.
import type { JSX } from "preact";
import { keyboardHelp, POINTER_HELP } from "../input/key-map.js";
import { OVERLAY_CLASS, PANEL_STYLE, textStyle } from "./styles.js";

export interface KeyboardHelpProps {
  /** The Focus_Switch_Key of the Rackwalk_Settings, as a `KeyboardEvent.key` value. */
  focusSwitchKey: string;
  /** Whether the list is open. */
  open?: boolean;
  /** Called with the disclosure's open state after each open and close. */
  onToggle?: (open: boolean) => void;
}

/** The id of the Keyboard_Help summary, which receives keyboard focus on `?`. */
export const KEYBOARD_HELP_SUMMARY_ID = "rackwalk-keyboard-help-summary";

/** Table cells sit on the raised surface, as the Keyboard_Help list does in `palette.ts`. */
const CELL_STYLE = { ...textStyle("notification-text"), padding: "2px 6px" };

/** The Keyboard_Help; see the file header. */
export function KeyboardHelp({
  focusSwitchKey,
  open = false,
  onToggle,
}: KeyboardHelpProps): JSX.Element {
  const entries = keyboardHelp(focusSwitchKey);
  return (
    <details
      class={OVERLAY_CLASS}
      style={PANEL_STYLE}
      open={open}
      onToggle={
        onToggle === undefined
          ? undefined
          : (event) => onToggle((event.currentTarget as HTMLDetailsElement).open)
      }
    >
      <summary
        id={KEYBOARD_HELP_SUMMARY_ID}
        style={{ ...textStyle("panel-text"), fontWeight: 600, cursor: "pointer" }}
      >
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
      <table style={{ ...textStyle("notification-text"), borderCollapse: "collapse" }}>
        <caption style={{ ...textStyle("panel-muted-text"), textAlign: "left" }}>
          Pointer and touchpad
        </caption>
        <tbody>
          {POINTER_HELP.map((entry) => (
            <tr key={entry.id}>
              <th scope="row" style={{ ...CELL_STYLE, textAlign: "left", fontWeight: "normal" }}>
                {entry.description}
              </th>
              <td style={CELL_STYLE}>{entry.gesture}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
