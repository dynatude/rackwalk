// The Next_Issue order and cursor (hall-view design.md, design choice 20; Requirement 2,
// criterion 8; Requirement 4, criterion 22). Pure: no `three`, no DOM.
//
// The order holds every Equipment item of the current Data_Hall, of any Equipment_Kind, whose
// Health_State is Critical or Degraded, each once: by Severity_Order, then by Row, Rack, and
// Rack_Slot position. Rows and Racks compare by `position` and then by identifier, and Equipment
// items by first Rack_Slot and then by entity key, which is the canonical order of
// `DisplayedState.layout`. An Equipment item is in the order only while it is drawable: its
// placement, entity, Rack, and Row are held and the geometry places it.
//
// The cursor records the key of its item, the item's position, and the Health_State that the item
// had when it became the cursor, with an item that was then neither Critical nor Degraded counted
// as Critical. `nextIssue` returns the item after the cursor's item while that item is in the
// order, and otherwise the first item that the order places after the recorded position and
// Health_State; in both cases it wraps to the first item when none follows. Nothing here reads the
// View_Layers, so the order and the face are the same whichever View_Layers are on.
import {
  type EntityKey,
  type ExtensionDeclarationPublic,
  type PanelFace,
  type RackId,
  type RowId,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import { facePanel, whichFace } from "./face-panel.js";

/** The Health_States that the Next_Issue_Control visits. */
export type IssueState = "Critical" | "Degraded";

/** The Row, Rack, and Rack_Slot position of one Equipment item. */
export interface SlotPosition {
  rowPosition: number;
  row: RowId;
  rackPosition: number;
  rack: RackId;
  firstSlot: number;
}

/** The cursor of design choice 20. */
export interface NextIssueCursor {
  entityKey: EntityKey;
  position: SlotPosition;
  /** The item's Health_State when it became the cursor; Critical for a Healthy or Unknown item. */
  health: IssueState;
}

/** One entry of the Next_Issue order. */
export interface IssueEntry {
  entityKey: EntityKey;
  position: SlotPosition;
  health: IssueState;
}

/** Where the Next_Issue_Control moves the camera. */
export interface NextIssueTarget {
  entityKey: EntityKey;
  /** The Rear_Panel when a rear Component determines the Health_State, else the Front_Panel. */
  face: PanelFace;
  /** The pose that faces that panel from within Interaction_Distance. */
  pose: Pose;
  /** The cursor for the next activation: the target, with its position and Health_State. */
  cursor: NextIssueCursor;
}

/**
 * The cursor for the Equipment item of the entity, as the last Next_Issue target or the focused
 * Equipment item; undefined when the Data_Hall holds no drawable Equipment item of the entity.
 */
export function issueCursor(
  state: DisplayedState,
  entityKey: EntityKey,
): NextIssueCursor | undefined {
  if (!isEquipmentResolved(state, entityKey)) return undefined;
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        if (placement.entityKey !== entityKey) continue;
        const health = state.health.equipment[entityKey]?.state;
        return {
          entityKey,
          position: {
            rowPosition: row.position,
            row: row.id,
            rackPosition: rack.position,
            rack: rack.id,
            firstSlot: placement.firstSlot,
          },
          health: health === "Degraded" ? "Degraded" : "Critical",
        };
      }
    }
  }
  return undefined;
}

/** The Next_Issue order of the Data_Hall (see the file header). */
export function issueOrder(state: DisplayedState, geometry: HallGeometry): IssueEntry[] {
  const entries: IssueEntry[] = [];
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        const key = placement.entityKey;
        const health = state.health.equipment[key]?.state;
        if (health !== "Critical" && health !== "Degraded") continue;
        if (!isEquipmentResolved(state, key) || !geometry.equipment.has(key)) continue;
        entries.push({
          entityKey: key,
          position: {
            rowPosition: row.position,
            row: row.id,
            rackPosition: rack.position,
            rack: rack.id,
            firstSlot: placement.firstSlot,
          },
          health,
        });
      }
    }
  }
  return entries.sort(compareEntries);
}

/**
 * The Equipment item that the Next_Issue_Control moves the camera to from the cursor (none for
 * the first activation), with the face and the pose; undefined when the Data_Hall holds no
 * Critical or Degraded Equipment item. `decls` gives each Component_Kind's
 * `countsTowardEquipment`, which decides the face (`whichFace`).
 */
export function nextIssue(
  state: DisplayedState,
  geometry: HallGeometry,
  cursor: NextIssueCursor | null,
  decls: readonly ExtensionDeclarationPublic[],
): NextIssueTarget | undefined {
  const order = issueOrder(state, geometry);
  const entry = nextEntry(order, cursor);
  if (entry === undefined) return undefined;
  const face = whichFace(state, decls, entry.entityKey);
  const pose = facePanel(geometry, entry.entityKey, face);
  if (pose === undefined) return undefined;
  return { entityKey: entry.entityKey, face, pose, cursor: { ...entry } };
}

/** The entry of the order that follows the cursor, wrapping (design choice 20). */
export function nextEntry(
  order: readonly IssueEntry[],
  cursor: NextIssueCursor | null,
): IssueEntry | undefined {
  const first = order[0];
  if (first === undefined || cursor === null) return first;
  const at = order.findIndex((entry) => entry.entityKey === cursor.entityKey);
  if (at >= 0) return order[(at + 1) % order.length];
  return order.find((entry) => compareEntries(entry, cursor) > 0) ?? first;
}

// ---- Order ------------------------------------------------------------------------------------

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function severityRank(health: IssueState): number {
  return SEVERITY_ORDER.indexOf(health);
}

/** Severity_Order, then Row, Rack, and Rack_Slot position, then entity key. */
export function compareEntries(a: IssueEntry, b: IssueEntry): number {
  const pa = a.position;
  const pb = b.position;
  return (
    severityRank(a.health) - severityRank(b.health) ||
    pa.rowPosition - pb.rowPosition ||
    compareText(pa.row, pb.row) ||
    pa.rackPosition - pb.rackPosition ||
    compareText(pa.rack, pb.rack) ||
    pa.firstSlot - pb.firstSlot ||
    compareText(a.entityKey, b.entityKey)
  );
}
