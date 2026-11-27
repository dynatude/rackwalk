// The Hall_Selector (hall-view tasks.md, task 14.4; Requirement 1, criteria 7 and 8; Requirement 6,
// criterion 10): every Data_Hall of the Data_Hall list, grouped by Cloud_Connection, from which the
// User opens a Data_Hall.
//
// The groups come from `groupDataHalls` over the store's Data_Hall list, which the store replaces
// on each `data-hall-list` part, so an added or removed Data_Hall and a renamed Cloud_Connection
// show at the next State_Sync update (Req 6.10). Each Data_Hall is a button that names its Region
// and its Health_State in text, so the state does not rest on colour alone. Selecting one calls
// `store.openDataHall`; the session controller watches `currentDataHall` and loads the Layout and
// state, and `onOpen` lets the shell put the camera at the Hall_Entrance (Req 1.8).
//
// While the Hall_Selector is closed, one button opens it again.
import type { DataHallId } from "@rackwalk/contract";
import type { JSX } from "preact";
import type { AppStore } from "../app/store.js";
import { groupDataHalls } from "../hall-selector/model.js";
import { HEALTH_BADGE_STYLE } from "./palette.js";
import {
  BUTTON_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  ROW_BUTTON_STYLE,
  SELECTED_ROW_BUTTON_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface HallSelectorProps {
  store: AppStore;
  /** Called after the store has made the Data_Hall current, for the camera move of Req 1.8. */
  onOpen?: (id: DataHallId) => void;
}

const HEADING_ID = "rw-hall-selector-heading";

/** The Hall_Selector; see the file header. */
export function HallSelector({ store, onOpen }: HallSelectorProps): JSX.Element {
  const list = store.dataHallList.value;
  const current = store.currentDataHall.value;
  const open = store.hallSelectorOpen.value;

  if (!open) {
    return (
      <div class={OVERLAY_CLASS} style={PANEL_STYLE}>
        <button
          type="button"
          style={BUTTON_STYLE}
          aria-expanded={false}
          onClick={() => store.setHallSelectorOpen(true)}
        >
          Data halls
        </button>
      </div>
    );
  }

  const groups = list === null ? [] : groupDataHalls(list);
  const select = (id: DataHallId): void => {
    if (store.openDataHall(id)) onOpen?.(id);
  };

  return (
    <nav class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        Data halls
      </h2>
      {list === null ? (
        <p style={MUTED_STYLE}>Loading the data halls…</p>
      ) : groups.length === 0 ? (
        <p style={MUTED_STYLE}>No data halls are available.</p>
      ) : (
        groups.map((group, index) => {
          const groupHeadingId = `${HEADING_ID}-${index}`;
          return (
            <section key={group.connectionId} aria-labelledby={groupHeadingId}>
              <h3 id={groupHeadingId} style={SUBHEADING_STYLE}>
                {group.connectionName}
              </h3>
              <ul style={LIST_STYLE}>
                {group.dataHalls.map((hall) => {
                  const isCurrent = hall.id === current;
                  return (
                    <li key={hall.id}>
                      <button
                        type="button"
                        style={isCurrent ? SELECTED_ROW_BUTTON_STYLE : ROW_BUTTON_STYLE}
                        aria-current={isCurrent ? "true" : undefined}
                        onClick={() => select(hall.id)}
                      >
                        <span>{hall.regionName}</span>
                        <span
                          style={{
                            ...textStyle(HEALTH_BADGE_STYLE[hall.health]),
                            borderRadius: "3px",
                            padding: "0 4px",
                          }}
                        >
                          {hall.health}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
      {current !== null ? (
        <button
          type="button"
          style={BUTTON_STYLE}
          aria-expanded={true}
          onClick={() => store.setHallSelectorOpen(false)}
        >
          Close the data hall list
        </button>
      ) : null}
    </nav>
  );
}
