// The texts that the Screen_Reader_Live_Region announces in the Hall_View (hall-view tasks.md,
// task 14.6; design.md, "Accessibility and the frame-rate detector"; Requirement 9, criteria 3,
// 4, 15, and 16). Pure: the functions read the displayed state and change nothing, and the module
// imports neither `three` nor the DOM (design choice 3). `LiveRegion.tsx` speaks the texts.
//
// - Focus on a Front_Panel or a Rear_Panel (criterion 3): the kind of the entity that the
//   Equipment item represents (Host, VM, or the Extension entity's kind), the entity's name, the
//   Equipment item's Health_State (the one its Status_LEDs show), which panel has focus, and, for
//   a VM_Server, the VM's Power_State.
// - A new Selected_Item or Selected_Group_Entity (criterion 4): for each Association_Kind and
//   Link_Kind of the `AssociationResult`, in its order, the kind's name and the count of its
//   Hall_Items. The Association_Panel lists one entry per member of each group of that result
//   (`buildAssociationPanel`), so the counts are the counts that the panel lists.
// - Focus on a Component (criterion 15): its Component_Kind, its name, and its own Health_State.
// - Focus on a Link (criterion 16): its Link_Kind, the name of each of its two Components with the
//   name of the entity that the Component belongs to, and its own Health_State.
//
// Kind names are spoken with their underscores as spaces ("Hosting_Association" reads "Hosting
// Association"), so that a screen reader does not spell the punctuation. A Power_State value that
// is not one of the five Power_States reads Unknown, as on the Association_Panel. A focus target
// whose record the state does not hold yields no text, and so does a control on a panel, whose
// own accessible name is spoken by the overlay that draws it.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type FieldValue,
  type KindName,
  type LinkKey,
  type PanelFace,
  type PowerState,
} from "@rackwalk/contract";
import { componentHealth, equipmentHealthState, linkHealth } from "../health/displayed-health.js";
import type { AssociationResult } from "../selection/associations.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { HallFocusTarget, PanelRef } from "./focus-order.js";

/** What the texts read of the displayed state. */
export type AnnouncementSource = Pick<
  DisplayedState,
  "entities" | "components" | "links" | "health"
>;

const POWER_STATES: ReadonlySet<string> = new Set<PowerState>([
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
]);

const FACE_TEXT: Readonly<Record<PanelFace, string>> = {
  front: "front panel",
  rear: "rear panel",
};

/** A kind name as it is spoken: underscores read as spaces. */
export function spokenKind(kind: KindName): string {
  return kind.replaceAll("_", " ");
}

/**
 * The text for focus on the Front_Panel or the Rear_Panel of an Equipment item (criterion 3), for
 * example "VM web-1, Degraded, front panel, power Running". Undefined when the state does not
 * hold the entity.
 */
export function panelFocusText(state: AnnouncementSource, panel: PanelRef): string | undefined {
  const entity = state.entities.get(panel.entityKey);
  if (entity === undefined) return undefined;
  const parts = [
    `${spokenKind(entity.kind)} ${entity.name}`,
    equipmentHealthState(state, entity.key),
    FACE_TEXT[panel.face],
  ];
  if (entity.kind === COMPUTE_KINDS.vm) {
    parts.push(`power ${powerStateOf(entity.fields.powerState)}`);
  }
  return parts.join(", ");
}

/**
 * The text for focus on a Component (criterion 15), for example "Network Port eth0, Healthy".
 * Undefined when the state does not hold the Component.
 */
export function componentFocusText(
  state: AnnouncementSource,
  key: ComponentKey,
): string | undefined {
  const component = state.components.get(key);
  if (component === undefined) return undefined;
  return `${spokenKind(component.kind)} ${component.name}, ${componentHealth(state, key).state}`;
}

/**
 * The text for focus on a Link (criterion 16), for example "Network Cable from eth0 on host-1 to
 * swp1 on switch-1, Critical". A Component that the state does not hold reads as its key, and an
 * entity that it does not hold as its key. Undefined when the state does not hold the Link.
 */
export function linkFocusText(state: AnnouncementSource, key: LinkKey): string | undefined {
  const link = state.links.get(key);
  if (link === undefined) return undefined;
  const [a, b] = link.endpoints;
  return (
    `${spokenKind(link.kind)} from ${endpointText(state, a)} to ${endpointText(state, b)}, ` +
    linkHealth(state, key).state
  );
}

/**
 * The text for a Hall_View focus target: a panel (criterion 3), a Component (criterion 15), or a
 * Link (criterion 16). Undefined for a control and for a target whose record the state does not
 * hold.
 */
export function focusText(state: AnnouncementSource, target: HallFocusTarget): string | undefined {
  switch (target.kind) {
    case "panel":
      return panelFocusText(state, target);
    case "component":
      return componentFocusText(state, target.key);
    case "link":
      return linkFocusText(state, target.key);
    case "control":
      return undefined;
  }
}

/**
 * The text for a new Selected_Item or Selected_Group_Entity (criterion 4): each Association_Kind
 * and Link_Kind of the result with the count of its Hall_Items, for example "Hosting Association,
 * 3 items; Network Cable, 1 item". "No associated items" when the result has no group.
 */
export function selectionText(result: Pick<AssociationResult, "groups">): string {
  if (result.groups.length === 0) return "No associated items";
  return result.groups
    .map((group) => {
      const count = group.members.length;
      return `${spokenKind(group.kind)}, ${count} ${count === 1 ? "item" : "items"}`;
    })
    .join("; ");
}

function endpointText(state: AnnouncementSource, key: ComponentKey): string {
  const component = state.components.get(key);
  if (component === undefined) return key;
  const entityName = state.entities.get(component.entityKey)?.name ?? component.entityKey;
  return `${component.name} on ${entityName}`;
}

function powerStateOf(value: FieldValue | undefined): PowerState {
  return typeof value === "string" && POWER_STATES.has(value) ? (value as PowerState) : "Unknown";
}
