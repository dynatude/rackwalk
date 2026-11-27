// The removed-Data_Hall message (hall-view tasks.md, task 14.4; design choice 18; Requirement 6,
// criterion 11). When the current Data_Hall leaves the Data_Hall list, the store closes it, clears
// the selection, opens the Hall_Selector, and records the message naming the Data_Hall from its
// last known summary. This component shows that message until the User dismisses it or opens a
// Data_Hall.
import type { JSX } from "preact";
import type { AppStore } from "../app/store.js";
import { BUTTON_STYLE, NOTICE_STYLE, OVERLAY_CLASS } from "./styles.js";

export interface RemovedDataHallMessageProps {
  store: AppStore;
}

/** The removed-Data_Hall message; renders nothing while there is none. */
export function RemovedDataHallMessage({ store }: RemovedDataHallMessageProps): JSX.Element | null {
  const message = store.removedDataHallMessage.value;
  if (message === null) return null;
  return (
    <div class={OVERLAY_CLASS} style={NOTICE_STYLE} role="alert">
      <p style={{ margin: "0 0 4px" }}>{message.text}</p>
      <button
        type="button"
        style={BUTTON_STYLE}
        onClick={() => store.dismissRemovedDataHallMessage()}
      >
        Dismiss
      </button>
    </div>
  );
}
