// The View_Link messages (hall-polish tasks.md, task 22.5; Requirement 18, criteria 5 to 7, 11): a
// linked Data_Hall that the list no longer holds, a linked item that the Data_Hall no longer holds,
// and each malformed View_Link parameter that was ignored. The messages name the identifier, key, or
// parameter as text only; nothing of the page address is written into the page as markup.
import type { JSX } from "preact";
import { BUTTON_STYLE, NOTICE_STYLE, OVERLAY_CLASS } from "./styles.js";

export interface ViewLinkMessageProps {
  messages: readonly string[];
  onDismiss: () => void;
}

/** The View_Link messages; renders nothing while there are none. */
export function ViewLinkMessage({ messages, onDismiss }: ViewLinkMessageProps): JSX.Element | null {
  if (messages.length === 0) return null;
  return (
    <div class={OVERLAY_CLASS} style={NOTICE_STYLE} role="alert">
      {messages.map((text) => (
        <p key={text} style={{ margin: "0 0 4px" }}>
          {text}
        </p>
      ))}
      <button type="button" style={BUTTON_STYLE} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
