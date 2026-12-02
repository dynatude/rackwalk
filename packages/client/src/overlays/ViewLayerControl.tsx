// The View_Layer_Control (hall-view tasks.md, task 14.4; design choice 28; Requirement 9,
// criterion 11; Requirement 10, criteria 12 and 13): one row per enabled Extension that declares a
// View_Layer, with the View_Layer's name and whether it is on.
//
// Each row is a native checkbox, so Tab reaches it and Space turns it on or off without a pointer
// (Req 9.11). A change goes to `store.setViewLayer`, keyed by the Extension name, which stores it in
// the Rackwalk_Settings and clears what depends on a View_Layer that is turned off (Req 10.13,
// 10.14). An Extension without a View_Layer has no row, because its kinds are always shown.
//
// The shell puts the Color_By menu below the rows, in the same panel (`children`), so that the
// folded controls take one fold for both (hall-polish, user decision of task 33).
import type { ComponentChildren, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import {
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

export interface ViewLayerControlProps {
  store: AppStore;
  /** Further controls shown below the rows, in the same panel, such as the Color_By menu. */
  children?: ComponentChildren;
}

const HEADING_ID = "rw-view-layers-heading";

/** The View_Layer_Control; see the file header. */
export function ViewLayerControl({ store, children }: ViewLayerControlProps): JSX.Element {
  const layersOn = store.layersOn.value;
  const layers = store.declarations.value.flatMap((decl) =>
    decl.viewLayer === undefined ? [] : [{ extension: decl.name, name: decl.viewLayer }],
  );

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        View layers
      </h2>
      {layers.length === 0 ? (
        <p style={MUTED_STYLE}>No enabled extension adds a view layer.</p>
      ) : (
        <ul style={LIST_STYLE}>
          {layers.map((layer) => {
            const on = layersOn.has(layer.extension);
            return (
              <li key={layer.extension}>
                <label style={{ ...textStyle("panel-text"), display: "flex", gap: "6px" }}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(event) =>
                      store.setViewLayer(layer.extension, event.currentTarget.checked)
                    }
                  />
                  <span>{layer.name}</span>
                  <span style={textStyle("panel-muted-text")} aria-hidden="true">
                    {on ? "On" : "Off"}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {children}
    </section>
  );
}
