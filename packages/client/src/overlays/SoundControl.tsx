// The sound control beside the Position_Readout in the top bar (hall-polish tasks.md, task 32.8;
// Requirement 22, criteria 2, 3, and 8): one toggle button whose pressed state is the `sound`
// setting, and, while the browser has not yet allowed the page to play sound, the statement that
// the sound starts with the next click or key press. The `v` key and the Settings_Panel's checkbox
// change the same setting.
//
// The button stands bare in the top bar, as tall as the toggles of the folded controls, with no
// panel around it (user decision of task 33, which keeps the coverage limit of Requirement 11,
// criterion 5). The statement shows only while the sound is pending. Its live region stays in the
// page, hidden visually and out of the top bar's flow while empty, so that screen readers announce
// the statement when it appears and no empty gap is kept for it.
import type { CSSProperties, JSX } from "preact";
import { SOUND_PENDING_TEXT } from "../audio/sound.js";
import {
  BUTTON_STYLE,
  FORCED_BORDER,
  OVERLAY_CLASS,
  textStyle,
  VISUALLY_HIDDEN,
} from "./styles.js";

export const SOUND_CONTROL_ID = "rw-sound-control";
export const SOUND_PENDING_ID = "rw-sound-pending";

export interface SoundControlProps {
  /** Whether the `sound` setting is on. */
  on: boolean;
  /** Whether the browser has not yet allowed sound while the setting is on. */
  pending: boolean;
  onToggle(): void;
}

/** The pending statement while it shows: on its own opaque surface, beside the button. */
const PENDING_STYLE: CSSProperties = {
  ...textStyle("panel-muted-text"),
  border: FORCED_BORDER,
  borderRadius: "4px",
  padding: "4px 8px",
  margin: "2px 0",
};

/** The sound control; see the file header. */
export function SoundControl({ on, pending, onToggle }: SoundControlProps): JSX.Element {
  return (
    // `display: contents` adds no box: the button and the statement are items of the top bar.
    <div class={OVERLAY_CLASS} style={{ display: "contents" }}>
      <button
        id={SOUND_CONTROL_ID}
        type="button"
        style={BUTTON_STYLE}
        aria-pressed={on}
        aria-keyshortcuts="V"
        {...(pending ? { "aria-describedby": SOUND_PENDING_ID } : {})}
        onClick={onToggle}
      >
        Sound
        {/* The state shows as text too; screen readers hear it as the pressed state. */}
        <span aria-hidden="true">{on ? ": on" : ": off"}</span>
      </button>
      <span id={SOUND_PENDING_ID} role="status" style={pending ? PENDING_STYLE : VISUALLY_HIDDEN}>
        {pending ? SOUND_PENDING_TEXT : ""}
      </span>
    </div>
  );
}
