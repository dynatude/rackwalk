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
//
// Operations (vm-operations tasks.md, task 9.9; Requirement 2, criteria 3, 7 to 9; Requirement 5,
// criterion 2; Requirement 7, criterion 8): with an `operations` context the details list the
// entity's offered and not-permitted Operations (`targetOperations`), the Cloud_Identity name, and
// the Cloud_Sign_In control (`operationAccess`); the name and elapsed time of each active Operation
// on the entity show whether or not a context is given.

import type { ReadonlySignal } from "@preact/signals";
import type { ConnectionId, DataHallId, EntityKey } from "@rackwalk/contract";
import { Fragment, type JSX } from "preact";
import { useEffect } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import { itemHealth } from "../health/displayed-health.js";
import { itemReason } from "../health/reasons.js";
import {
  ActiveOperations,
  OperationButton,
  type OperationPick,
  RunsAs,
  useNow,
} from "../panels/OperationControls.js";
import { declaredFields, panelFields } from "../panels/panel-content.js";
import {
  OPERATION_TEXTS,
  type OperationContext,
  operationAccess,
  targetOperations,
} from "../panels/panel-model.js";
import { fieldValueText } from "../render-model/component-instances.js";
import { activeOperationsOn, type OperationTargetKey } from "../state/displayed-state.js";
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
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface EntityDetailsPanelProps {
  store: AppStore;
  /** The entity of the `details` route. */
  entity: EntityKey;
  /** The Data_Hall that holds the entity. */
  dataHall: DataHallId;
  onClose: () => void;
  /** What the details read to offer Operations (vm-operations Req 2); absent or null shows none. */
  operations?: ReadonlySignal<OperationContext | null>;
  /** The User picked an offered Operation. */
  onOperation?: (pick: OperationPick) => void;
  /** The User picked the Cloud_Sign_In control of the Cloud_Connection (Req 2.7, 7.8). */
  onCloudSignIn?: (connectionId: ConnectionId) => void;
  /** The entity is shown with Operations (Req 6.5); the returned function runs when it no longer is. */
  onOperationTargets?: (targets: readonly OperationTargetKey[]) => (() => void) | undefined;
  /** The clock of the elapsed times of active Operations (Req 5.2). Default `Date.now`. */
  now?: () => number;
}

const HEADING_ID = "rw-entity-details-heading";

/** The entity details panel; see the file header. */
export function EntityDetailsPanel({
  store,
  entity: key,
  dataHall,
  onClose,
  operations,
  onOperation,
  onCloudSignIn,
  onOperationTargets,
  now: clock,
}: EntityDetailsPanelProps): JSX.Element {
  void store.hallVersion.value;
  const state = store.displayed.value;
  const entity = state?.dataHallId === dataHall ? state.entities.get(key) : undefined;
  const context = operations?.value ?? null;
  const active = state === null || entity === undefined ? [] : activeOperationsOn(state, key);
  const now = useNow(active.length > 0, clock);

  const asksPermissions = context !== null && entity !== undefined;
  useEffect(() => {
    if (!asksPermissions || onOperationTargets === undefined) return;
    return onOperationTargets([key]) ?? undefined;
  }, [asksPermissions, key, onOperationTargets]);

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
  const decls = store.declarations.value;
  const fields = panelFields(entity.fields, declaredFields(decls, "entity", entity.kind), "all");
  const list = context === null ? undefined : targetOperations(state, key, decls, context);
  const access =
    context === null || list === undefined ? undefined : operationAccess(state, context, [list]);
  const showOperations =
    list !== undefined &&
    access !== undefined &&
    (list.entries.length > 0 || access.identityName !== undefined || access.signIn !== undefined);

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
      <ActiveOperations active={active} now={now} style={MUTED_STYLE} />
      {showOperations && (
        <section aria-label={OPERATION_TEXTS.heading}>
          <h3 style={SUBHEADING_STYLE}>{OPERATION_TEXTS.heading}</h3>
          <RunsAs name={access.identityName} style={MUTED_STYLE} />
          {list.entries.map((entry) => (
            <OperationButton
              key={entry.controlId}
              entry={entry}
              style={OPERATION_STYLE}
              disabledStyle={NOT_PERMITTED_STYLE}
              onOperation={onOperation}
            />
          ))}
          {access.signIn !== undefined && (
            <button
              type="button"
              style={OPERATION_STYLE}
              data-control="cloud-sign-in"
              onClick={() => {
                if (access.signIn !== undefined) onCloudSignIn?.(access.signIn.connectionId);
              }}
            >
              {access.signIn.label}
            </button>
          )}
        </section>
      )}
      {close}
    </section>
  );
}

const OPERATION_STYLE = { ...BUTTON_STYLE, margin: "4px 4px 0 0" };
const NOT_PERMITTED_STYLE = {
  ...OPERATION_STYLE,
  ...textStyle("panel-muted-text"),
  cursor: "not-allowed",
};
