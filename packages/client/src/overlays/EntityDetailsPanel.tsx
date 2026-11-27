// The details of an Extension entity without Equipment that is not a Group_Entity (hall-view
// tasks.md, task 14.4; design choice 23; Requirement 2, criterion 9): an Overlay_Panel that shows
// the entity's kind, identifier, name, and Health_State with its recorded reason, and the label and
// value of each field that the Extension_Declaration declares for the entity's kind. The camera
// does not move.
//
// The panel reads the entity from the displayed state of the current Data_Hall and follows
// `hallVersion`, so it stays current with State_Sync updates. While the entity's Data_Hall is still
// loading (a search result in another Data_Hall opens it first) the panel says so; once the
// Data_Hall no longer holds the entity, it says that instead.
import type { DataHallId, EntityKey } from "@rackwalk/contract";
import { Fragment, type JSX } from "preact";
import type { AppStore } from "../app/store.js";
import { itemHealth } from "../health/displayed-health.js";
import { itemReason } from "../health/reasons.js";
import { declaredFields, panelFields } from "../panels/panel-content.js";
import { fieldValueText } from "../render-model/component-instances.js";
import { HEALTH_BADGE_STYLE } from "./palette.js";
import {
  BUTTON_STYLE,
  FIELD_LABEL_STYLE,
  FIELD_LIST_STYLE,
  FIELD_VALUE_STYLE,
  HEADING_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

export interface EntityDetailsPanelProps {
  store: AppStore;
  /** The entity of the `details` route. */
  entity: EntityKey;
  /** The Data_Hall that holds the entity. */
  dataHall: DataHallId;
  onClose: () => void;
}

const HEADING_ID = "rw-entity-details-heading";

/** The entity details panel; see the file header. */
export function EntityDetailsPanel({
  store,
  entity: key,
  dataHall,
  onClose,
}: EntityDetailsPanelProps): JSX.Element {
  void store.hallVersion.value;
  const state = store.displayed.value;
  const entity = state?.dataHallId === dataHall ? state.entities.get(key) : undefined;

  const close = (
    <button type="button" style={BUTTON_STYLE} onClick={onClose}>
      Close details
    </button>
  );

  if (state === null || state.dataHallId !== dataHall || entity === undefined) {
    const loading = state === null || state.dataHallId !== dataHall;
    return (
      <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
        <h2 id={HEADING_ID} style={HEADING_STYLE}>
          Details
        </h2>
        <p style={MUTED_STYLE}>
          {loading ? "Loading the details…" : "This item is no longer in the data hall."}
        </p>
        {close}
      </section>
    );
  }

  const health = itemHealth(state, key);
  const reason = itemReason(state, key);
  const fields = panelFields(
    entity.fields,
    declaredFields(store.declarations.value, "entity", entity.kind),
    "all",
  );

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        {entity.name}
      </h2>
      <dl style={FIELD_LIST_STYLE}>
        <dt style={FIELD_LABEL_STYLE}>Kind</dt>
        <dd style={FIELD_VALUE_STYLE}>{entity.kind}</dd>
        <dt style={FIELD_LABEL_STYLE}>Identifier</dt>
        <dd style={FIELD_VALUE_STYLE}>{entity.providerId}</dd>
        <dt style={FIELD_LABEL_STYLE}>Name</dt>
        <dd style={FIELD_VALUE_STYLE}>{entity.name}</dd>
        <dt style={FIELD_LABEL_STYLE}>Health</dt>
        <dd style={FIELD_VALUE_STYLE}>
          <span
            style={{
              ...textStyle(HEALTH_BADGE_STYLE[health.state]),
              borderRadius: "3px",
              padding: "0 4px",
            }}
          >
            {health.state}
          </span>
        </dd>
        {reason === undefined ? null : (
          <>
            <dt style={FIELD_LABEL_STYLE}>Reason</dt>
            <dd style={FIELD_VALUE_STYLE}>{reason.text}</dd>
          </>
        )}
        {fields.map((field) => (
          <Fragment key={field.name}>
            <dt style={FIELD_LABEL_STYLE}>{field.label}</dt>
            <dd style={FIELD_VALUE_STYLE}>{fieldValueText(field.value)}</dd>
          </Fragment>
        ))}
      </dl>
      {close}
    </section>
  );
}
