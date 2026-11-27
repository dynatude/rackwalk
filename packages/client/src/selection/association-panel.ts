// The model of the Association_Panel (hall-view tasks.md, task 7.3; Requirement 5, criteria 7, 8,
// 10, 11, 24, and 28). Pure: it reads the displayed state and the `AssociationResult` of
// `resolveAssociations` and changes nothing. The module imports neither `three` nor the DOM
// (design choice 3); the overlay (task 10) renders the model.
//
// The model holds one group per Association_Kind or Link_Kind of the `AssociationResult`, in its
// order, with one entry per Associated_Item in the order of its keys:
// - An Equipment item, given by the key of its entity: the entity's kind and name, the Equipment
//   item's Health_State, its Row, Rack, and Rack_Slots, and, for a VM_Server, the VM's Power_State
//   (criteria 7, 8, 24).
// - A Component: its Component_Kind and name, the name of its entity, its own Health_State, and
//   the Row, Rack, and Rack_Slots of its Equipment (criterion 24).
// - A Link: its Link_Kind, its own Health_State, and the entry of each of its two Components
//   (criterion 24).
// Each Equipment and Component entry carries its Go_To target: the Equipment item, and the face of
// it that the camera turns to, the Rear_Panel for a Component whose Panel_Face is rear and the
// Front_Panel otherwise (criterion 9; the Go_To_Control glossary entry). The target and the
// location are undefined while the Equipment is not drawable (`isEquipmentResolved`), so no
// Go_To_Control is offered for Equipment that the Hall_View does not place.
//
// For a selected Host_Server or VM_Server without a Hosting_Association group, the model states
// that the Host runs no VMs (criterion 10) or that no Host is reported for the VM (criterion 11).
// `resolveAssociations` leaves empty groups out, so the absence of the group is the signal. The
// statement is made only where the displayed state also holds no Hosting_Association relationship
// of the item: a relationship whose other end has not arrived yet is reported, just not listed.
//
// For a Selected_Group_Entity, the model also carries the header of criterion 28: the
// identifier, name, and kind of the Group_Entity, its own Health_State with the recorded reason,
// and the label and value of each field that the declaration of its kind declares.
//
// Labels of kinds are the kind names of the declarations; labels of fields are the declared
// labels. The cost is proportional to the Associated_Items plus one pass over the Racks of the
// Layout to find the Row of each Rack.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldValue,
  type HealthState,
  type ItemKey,
  type KindName,
  type LinkKey,
  type PanelFace,
  type PowerState,
  type ProviderId,
  type RackId,
  type RowId,
} from "@rackwalk/contract";
import {
  componentHealth,
  equipmentHealth,
  itemHealth,
  linkHealth,
} from "../health/displayed-health.js";
import { itemReason, type RecordedReason } from "../health/reasons.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import type { AssociationCategory, AssociationResult } from "./associations.js";
import type { Selection } from "./types.js";

/** Where the camera goes when the User activates a Go_To_Control (Requirement 5, criterion 9). */
export interface GoToTarget {
  /** The Equipment item, by the key of the entity that it represents. */
  equipment: EntityKey;
  /** The Front_Panel or, for a Component whose Panel_Face is rear, the Rear_Panel. */
  face: PanelFace;
}

/** The Row, Rack, and Rack_Slots of one Equipment item; positions count from 1. */
export interface SlotLocation {
  row: RowId;
  rowPosition: number;
  rack: RackId;
  rackPosition: number;
  /** The first Rack_Slot of the Equipment item. */
  firstSlot: number;
  /** The number of consecutive Rack_Slots that the Equipment item occupies. */
  slotSpan: number;
}

/** An Associated_Item that is an Equipment item (criteria 7, 8, 24). */
export interface EquipmentEntry {
  type: "equipment";
  key: EntityKey;
  /** The kind of the entity that the Equipment item represents. */
  entityKind: KindName;
  /** The entity's name. */
  name: string;
  /** The Equipment item's Health_State, the one its Status_LEDs show. */
  health: HealthState;
  /** The VM's Power_State, for the VM_Server of a VM; undefined for every other kind (criterion 7). */
  powerState: PowerState | undefined;
  location: SlotLocation | undefined;
  goTo: GoToTarget | undefined;
}

/** An Associated_Item that is a Component (criterion 24). */
export interface ComponentEntry {
  type: "component";
  key: ComponentKey;
  componentKind: KindName;
  name: string;
  entityKey: EntityKey;
  /** The name of the Component's entity, or its key where the state does not hold the entity. */
  entityName: string;
  /** The Component's own Health_State. */
  health: HealthState;
  /** The Row, Rack, and Rack_Slots of the Component's Equipment. */
  location: SlotLocation | undefined;
  goTo: GoToTarget | undefined;
}

/** An Associated_Item that is a Link, with the entries of the two Components it connects. */
export interface LinkEntry {
  type: "link";
  key: LinkKey;
  linkKind: KindName;
  /** The Link's own Health_State. */
  health: HealthState;
  endpoints: [ComponentEntry, ComponentEntry];
}

export type PanelEntry = EquipmentEntry | ComponentEntry | LinkEntry;

/** The Associated_Items of one Association_Kind or Link_Kind. */
export interface PanelGroup {
  kind: KindName;
  category: AssociationCategory;
  entries: PanelEntry[];
}

/** A statement in place of the Hosting_Association group (criteria 10, 11). */
export type PanelStatement = "host-runs-no-vms" | "no-host-reported";

/** The text of each statement. */
export const STATEMENT_TEXT: Readonly<Record<PanelStatement, string>> = {
  "host-runs-no-vms": "This Host runs no VMs.",
  "no-host-reported": "No Host is reported for this VM.",
};

/** The label and value of one declared field. */
export interface PanelField {
  name: string;
  label: string;
  /** Undefined where the item gives no value for the field. */
  value: FieldValue | undefined;
}

/** The header of a Selected_Group_Entity (criterion 28). */
export interface GroupEntityHeader {
  key: EntityKey;
  /** The Group_Entity's identifier at the provider. */
  identifier: ProviderId;
  name: string;
  kind: KindName;
  health: HealthState;
  /** The recorded reason of a Degraded, Critical, or Unknown Health_State; undefined for Healthy. */
  reason: RecordedReason | undefined;
  /** Each field that the declaration of the Group_Entity's kind declares, in declaration order. */
  fields: PanelField[];
}

export interface AssociationPanelModel {
  /** The header of the Selected_Group_Entity; undefined for a Selected_Item or no selection. */
  groupEntity: GroupEntityHeader | undefined;
  /** The statements of criteria 10 and 11 that hold for the Selected_Item. */
  statements: PanelStatement[];
  groups: PanelGroup[];
}

const POWER_STATES: ReadonlySet<string> = new Set<PowerState>([
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
]);

/**
 * The Association_Panel of the selection, from the `AssociationResult` that `resolveAssociations`
 * returned for the same state and selection (see the header).
 */
export function buildAssociationPanel(
  state: DisplayedState,
  selection: Selection,
  result: AssociationResult,
  decls: readonly ExtensionDeclarationPublic[],
): AssociationPanelModel {
  if (selection.kind === "none") return { groupEntity: undefined, statements: [], groups: [] };

  const locate = rackLocator(state);
  const groups: PanelGroup[] = [];
  for (const group of result.groups) {
    const entries: PanelEntry[] = [];
    for (const member of group.members) {
      const entry = entryOf(state, member, locate);
      if (entry !== undefined) entries.push(entry);
    }
    if (entries.length > 0) {
      groups.push({ kind: group.kind, category: group.category, entries });
    }
  }

  if (selection.kind === "group") {
    return {
      groupEntity: groupEntityHeader(state, selection.key, decls),
      statements: [],
      groups,
    };
  }
  return { groupEntity: undefined, statements: statementsOf(state, selection.key, groups), groups };
}

// ---------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------

type RackLocator = (
  rack: RackId,
) => { row: RowId; rowPosition: number; rackPosition: number } | undefined;

/** Finds the Row and positions of a Rack, from one pass over the Layout made on first use. */
function rackLocator(state: DisplayedState): RackLocator {
  let index: Map<RackId, { row: RowId; rowPosition: number; rackPosition: number }> | undefined;
  return (rack) => {
    if (index === undefined) {
      index = new Map();
      for (const row of state.layout.rows) {
        for (const r of row.racks) {
          index.set(r.id, { row: row.id, rowPosition: row.position, rackPosition: r.position });
        }
      }
    }
    return index.get(rack);
  };
}

function entryOf(state: DisplayedState, key: ItemKey, locate: RackLocator): PanelEntry | undefined {
  if (state.entities.has(key as EntityKey)) return equipmentEntry(state, key as EntityKey, locate);
  if (state.components.has(key as ComponentKey)) {
    return componentEntry(state, key as ComponentKey, locate);
  }
  return linkEntry(state, key as LinkKey, locate);
}

function equipmentEntry(
  state: DisplayedState,
  key: EntityKey,
  locate: RackLocator,
): EquipmentEntry | undefined {
  const entity = state.entities.get(key);
  if (entity === undefined) return undefined;
  const location = locationOf(state, key, locate);
  return {
    type: "equipment",
    key,
    entityKind: entity.kind,
    name: entity.name,
    health: equipmentHealth(state, key).state,
    powerState:
      entity.kind === COMPUTE_KINDS.vm ? powerStateOf(entity.fields.powerState) : undefined,
    location,
    goTo: location === undefined ? undefined : { equipment: key, face: "front" },
  };
}

function componentEntry(
  state: DisplayedState,
  key: ComponentKey,
  locate: RackLocator,
): ComponentEntry | undefined {
  const component = state.components.get(key);
  if (component === undefined) return undefined;
  const location = locationOf(state, component.entityKey, locate);
  return {
    type: "component",
    key,
    componentKind: component.kind,
    name: component.name,
    entityKey: component.entityKey,
    entityName: state.entities.get(component.entityKey)?.name ?? component.entityKey,
    health: componentHealth(state, key).state,
    location,
    goTo:
      location === undefined
        ? undefined
        : {
            equipment: component.entityKey,
            face: component.panelFace === "rear" ? "rear" : "front",
          },
  };
}

function linkEntry(
  state: DisplayedState,
  key: LinkKey,
  locate: RackLocator,
): LinkEntry | undefined {
  const link = state.links.get(key);
  if (link === undefined) return undefined;
  const a = componentEntry(state, link.endpoints[0], locate);
  const b = componentEntry(state, link.endpoints[1], locate);
  if (a === undefined || b === undefined) return undefined;
  return {
    type: "link",
    key,
    linkKind: link.kind,
    health: linkHealth(state, key).state,
    endpoints: [a, b],
  };
}

/** The Row, Rack, and Rack_Slots of the Equipment item, where it is drawable. */
function locationOf(
  state: DisplayedState,
  entityKey: EntityKey,
  locate: RackLocator,
): SlotLocation | undefined {
  if (!isEquipmentResolved(state, entityKey)) return undefined;
  const placement = state.placements.get(entityKey);
  if (placement === undefined) return undefined;
  const rack = locate(placement.rack);
  if (rack === undefined) return undefined;
  return {
    row: rack.row,
    rowPosition: rack.rowPosition,
    rack: placement.rack,
    rackPosition: rack.rackPosition,
    firstSlot: placement.firstSlot,
    slotSpan: placement.slotSpan,
  };
}

function powerStateOf(value: FieldValue | undefined): PowerState {
  return typeof value === "string" && POWER_STATES.has(value) ? (value as PowerState) : "Unknown";
}

// ---------------------------------------------------------------------------------------------
// Statements and the Group_Entity header
// ---------------------------------------------------------------------------------------------

/** The statements of criteria 10 and 11 for a selected Host_Server or VM_Server. */
function statementsOf(
  state: DisplayedState,
  key: ItemKey,
  groups: readonly PanelGroup[],
): PanelStatement[] {
  const entity = state.entities.get(key as EntityKey);
  if (entity === undefined || !state.placements.has(entity.key)) return [];
  const isHost = entity.kind === COMPUTE_KINDS.host;
  const isVm = entity.kind === COMPUTE_KINDS.vm;
  if (!isHost && !isVm) return [];
  const listed = groups.some(
    (g) => g.category === "association" && g.kind === COMPUTE_KINDS.hostingAssociation,
  );
  if (listed) return [];
  const held = (state.pairsByItem.get(key) ?? []).some(
    (entry) => entry.kind === COMPUTE_KINDS.hostingAssociation,
  );
  if (held) return [];
  return [isHost ? "host-runs-no-vms" : "no-host-reported"];
}

function groupEntityHeader(
  state: DisplayedState,
  key: EntityKey,
  decls: readonly ExtensionDeclarationPublic[],
): GroupEntityHeader | undefined {
  const entity = state.entities.get(key);
  if (entity === undefined) return undefined;
  const declared = decls
    .flatMap((decl) => decl.entityKinds)
    .find((entityKind) => entityKind.name === entity.kind);
  const fields: PanelField[] = (declared?.fields ?? []).map((field) => ({
    name: field.name,
    label: field.label,
    value: Object.hasOwn(entity.fields, field.name) ? entity.fields[field.name] : undefined,
  }));
  return {
    key,
    identifier: entity.providerId,
    name: entity.name,
    kind: entity.kind,
    health: itemHealth(state, key).state,
    reason: itemReason(state, key),
    fields,
  };
}
