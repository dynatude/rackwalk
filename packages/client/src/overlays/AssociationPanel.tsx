// The Association_Panel (hall-view tasks.md, task 14.5; Requirement 5, criteria 7 to 11, 24, and
// 28): the model of `buildAssociationPanel` (task 7.3) for the store's selection, rendered as one
// section per Association_Kind or Link_Kind with one list entry per Associated_Item.
//
// - An Equipment entry shows the entity's kind and name, the Equipment item's Health_State, the
//   VM's Power_State for a VM_Server, the Row, Rack, and Rack_Slots, and a Go_To_Control.
// - A Component entry shows its Component_Kind and name, its entity's name, its Health_State, the
//   Row, Rack, and Rack_Slots of its Equipment, and a Go_To_Control.
// - A Link entry shows its Link_Kind and Health_State and the entry of each of its Components.
// - The statements that a Host runs no VMs or that no Host is reported for a VM (criteria 10, 11).
// - For a Selected_Group_Entity, the header of criterion 28: identifier, name, kind, Health_State
//   with the recorded reason, and every declared field.
//
// A Go_To_Control calls `onGoTo` with the model's target, the Front_Panel or, for a Component
// whose Panel_Face is rear, the Rear_Panel; the Navigation_Controller moves the camera, and the
// panel changes neither the Selected_Item nor the Selected_Group_Entity (criterion 9). An entry
// whose Equipment the Hall_View does not place has no target and so no Go_To_Control.
//
// Health_States are written out in text, in their colour, so they never rest on colour alone. The
// panel renders nothing while nothing is selected.
import type { HealthState, ItemKey } from "@rackwalk/contract";
import { type CSSProperties, Fragment, type JSX } from "preact";
import type { AppStore } from "../app/store.js";
import { itemName } from "../health/reasons.js";
import {
  buildAssociationPanel,
  type ComponentEntry,
  type EquipmentEntry,
  type GoToTarget,
  type GroupEntityHeader,
  type PanelEntry,
  STATEMENT_TEXT,
} from "../selection/association-panel.js";
import { fieldValueText, kindLabel, locationText } from "./overlay-text.js";
import { HEALTH_TEXT_STYLE } from "./palette.js";
import {
  BUTTON_STYLE,
  FIELD_LABEL_STYLE,
  FIELD_LIST_STYLE,
  FIELD_VALUE_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface AssociationPanelProps {
  store: AppStore;
  /** Moves the camera to face the target panel (Req 5.9); the selection stays as it is. */
  onGoTo: (target: GoToTarget) => void;
}

const HEADING_ID = "rw-association-panel-heading";

const ENTRY_STYLE: CSSProperties = { margin: "0 0 6px" };
const ENTRY_TITLE_STYLE: CSSProperties = { ...textStyle("panel-text"), margin: 0 };
const ENTRY_LINE_STYLE: CSSProperties = { ...textStyle("panel-muted-text"), margin: 0 };
const GO_TO_STYLE: CSSProperties = { ...BUTTON_STYLE, ...textStyle("control-text") };
const NESTED_LIST_STYLE: CSSProperties = { ...LIST_STYLE, paddingLeft: "12px" };

function HealthText({ state }: { state: HealthState }): JSX.Element {
  return <span style={textStyle(HEALTH_TEXT_STYLE[state])}>{state}</span>;
}

function GoTo({
  name,
  target,
  onGoTo,
}: {
  name: string;
  target: GoToTarget | undefined;
  onGoTo: (target: GoToTarget) => void;
}): JSX.Element {
  if (target === undefined) return <p style={ENTRY_LINE_STYLE}>Not placed in the hall.</p>;
  const face = target.face === "rear" ? "rear panel" : "front panel";
  return (
    <button
      type="button"
      style={GO_TO_STYLE}
      aria-label={`Go to the ${face} of ${name}`}
      onClick={() => onGoTo(target)}
    >
      Go to
    </button>
  );
}

function EquipmentItem({
  entry,
  onGoTo,
}: {
  entry: EquipmentEntry;
  onGoTo: (target: GoToTarget) => void;
}): JSX.Element {
  return (
    <>
      <p style={ENTRY_TITLE_STYLE}>
        {kindLabel(entry.entityKind)} {entry.name}: <HealthText state={entry.health} />
      </p>
      {entry.powerState !== undefined ? (
        <p style={ENTRY_LINE_STYLE}>Power state: {entry.powerState}</p>
      ) : null}
      {entry.location !== undefined ? (
        <p style={ENTRY_LINE_STYLE}>{locationText(entry.location)}</p>
      ) : null}
      <GoTo name={entry.name} target={entry.goTo} onGoTo={onGoTo} />
    </>
  );
}

function ComponentItem({
  entry,
  onGoTo,
}: {
  entry: ComponentEntry;
  onGoTo: (target: GoToTarget) => void;
}): JSX.Element {
  const name = `${entry.name} of ${entry.entityName}`;
  return (
    <>
      <p style={ENTRY_TITLE_STYLE}>
        {kindLabel(entry.componentKind)} {entry.name}: <HealthText state={entry.health} />
      </p>
      <p style={ENTRY_LINE_STYLE}>On {entry.entityName}</p>
      {entry.location !== undefined ? (
        <p style={ENTRY_LINE_STYLE}>{locationText(entry.location)}</p>
      ) : null}
      <GoTo name={name} target={entry.goTo} onGoTo={onGoTo} />
    </>
  );
}

function Entry({
  entry,
  onGoTo,
}: {
  entry: PanelEntry;
  onGoTo: (target: GoToTarget) => void;
}): JSX.Element {
  switch (entry.type) {
    case "equipment":
      return <EquipmentItem entry={entry} onGoTo={onGoTo} />;
    case "component":
      return <ComponentItem entry={entry} onGoTo={onGoTo} />;
    case "link":
      return (
        <>
          <p style={ENTRY_TITLE_STYLE}>
            {kindLabel(entry.linkKind)}: <HealthText state={entry.health} />
          </p>
          <ul style={NESTED_LIST_STYLE} aria-label={`Ends of the ${kindLabel(entry.linkKind)}`}>
            {entry.endpoints.map((end) => (
              <li key={end.key} style={ENTRY_STYLE}>
                <ComponentItem entry={end} onGoTo={onGoTo} />
              </li>
            ))}
          </ul>
        </>
      );
  }
}

function GroupEntity({ header }: { header: GroupEntityHeader }): JSX.Element {
  return (
    <dl style={FIELD_LIST_STYLE}>
      <dt style={FIELD_LABEL_STYLE}>Name</dt>
      <dd style={FIELD_VALUE_STYLE}>{header.name}</dd>
      <dt style={FIELD_LABEL_STYLE}>Identifier</dt>
      <dd style={FIELD_VALUE_STYLE}>{header.identifier}</dd>
      <dt style={FIELD_LABEL_STYLE}>Kind</dt>
      <dd style={FIELD_VALUE_STYLE}>{kindLabel(header.kind)}</dd>
      <dt style={FIELD_LABEL_STYLE}>Health</dt>
      <dd style={FIELD_VALUE_STYLE}>
        <HealthText state={header.health} />
        {header.reason !== undefined ? ` (${header.reason.text})` : null}
      </dd>
      {header.fields.map((field) => (
        <Fragment key={field.name}>
          <dt style={FIELD_LABEL_STYLE}>{field.label}</dt>
          <dd style={FIELD_VALUE_STYLE}>{fieldValueText(field.value)}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The Association_Panel; see the file header. */
export function AssociationPanel({ store, onGoTo }: AssociationPanelProps): JSX.Element | null {
  const state = store.displayed.value;
  const selection = store.selection.value;
  const result = store.associations.value;
  const decls = store.declarations.value;
  void store.hallVersion.value;
  if (state === null || selection.kind === "none") return null;

  const model = buildAssociationPanel(state, selection, result, decls);
  const selectedName =
    selection.kind === "group"
      ? (model.groupEntity?.name ?? selection.key)
      : itemName(state, selection.key as ItemKey);

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        {selection.kind === "group" ? "Members of " : "Associated with "}
        {selectedName}
      </h2>
      {model.groupEntity !== undefined ? <GroupEntity header={model.groupEntity} /> : null}
      {model.statements.map((statement) => (
        <p key={statement} style={MUTED_STYLE}>
          {STATEMENT_TEXT[statement]}
        </p>
      ))}
      {model.groups.length === 0 && model.statements.length === 0 ? (
        <p style={MUTED_STYLE}>No associated items.</p>
      ) : null}
      {model.groups.map((group, index) => {
        const groupHeadingId = `${HEADING_ID}-${index}`;
        return (
          <section key={`${group.category}:${group.kind}`} aria-labelledby={groupHeadingId}>
            <h3 id={groupHeadingId} style={SUBHEADING_STYLE}>
              {kindLabel(group.kind)} ({group.entries.length})
            </h3>
            <ul style={LIST_STYLE}>
              {group.entries.map((entry) => (
                <li key={entry.key} style={ENTRY_STYLE}>
                  <Entry entry={entry} onGoTo={onGoTo} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
