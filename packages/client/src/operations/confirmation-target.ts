// The inputs of the Confirmation_Dialog model, read from the client hall data (vm-operations
// tasks.md, task 9.12; Requirement 4, criteria 1, 2, and 9). Pure: `confirmation-model.ts` takes
// what these functions return.
//
// - `findOperationDecl` gives the public declaration of an Operation on a target kind.
// - `confirmationTargetOf` gives the target's name, provider identifier, fields, entity (for a
//   Component), the names of its Group_Entities, and the Data_Hall, Row, Rack, and Rack_Slots of
//   its Equipment. A Component's Equipment is the Equipment of its entity.
// - `hostVmPowerStates` gives the Power_States of the VMs that a Host runs, by the
//   Hosting_Associations in the hall data, for the counts of Enter_Maintenance (Req 4.2).
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  KindName,
  OperationName,
  OperationPublic,
  PowerState,
} from "@rackwalk/contract";
import { dataHallLabel, dataHallName } from "../health/notifications.js";
import { itemName } from "../health/reasons.js";
import { equipmentLocation, powerStateOf, vmsOfHost } from "../panels/panel-content.js";
import type { DataHallListState } from "../state/data-hall-list.js";
import type { DisplayedState, OperationTargetKey } from "../state/displayed-state.js";
import type { ConfirmationLocation, ConfirmationTarget } from "./confirmation-model.js";

/** The declaration of `operation` whose target kind is `kind`, or undefined where none is. */
export function findOperationDecl(
  decls: readonly ExtensionDeclarationPublic[],
  kind: KindName,
  operation: OperationName,
): OperationPublic | undefined {
  for (const decl of decls) {
    const found = decl.operations.find((op) => op.name === operation && op.targetKind === kind);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The kind of the entity or Component with the key, or undefined where the state lacks it. */
export function targetKindOf(
  state: DisplayedState,
  target: OperationTargetKey,
): KindName | undefined {
  return (
    state.components.get(target as ComponentKey)?.kind ??
    state.entities.get(target as EntityKey)?.kind
  );
}

/**
 * The current hall data of the target of a requested Operation, or undefined where the state
 * holds neither the target nor, for a Component, its entity.
 */
export function confirmationTargetOf(
  state: DisplayedState,
  list: DataHallListState | null,
  target: OperationTargetKey,
): ConfirmationTarget | undefined {
  const component = state.components.get(target as ComponentKey);
  const entity = state.entities.get(
    component === undefined ? (target as EntityKey) : component.entityKey,
  );
  if (entity === undefined) return undefined;
  const own = component ?? entity;
  const groups = [...(state.groupsByMember.get(target) ?? [])].map((key) => itemName(state, key));
  const result: ConfirmationTarget = {
    key: target,
    kind: own.kind,
    name: own.name,
    identifier: own.providerId,
    fields: own.fields,
    groupEntities: groups,
    location: locationOf(state, list, entity.key),
  };
  if (component !== undefined) result.entity = { name: entity.name, fields: entity.fields };
  return result;
}

/** The Power_States of the VMs that the Host runs, by the Hosting_Associations (Req 4.2). */
export function hostVmPowerStates(state: DisplayedState, hostKey: EntityKey): PowerState[] {
  return vmsOfHost(state, hostKey).map((vm) =>
    powerStateOf(state.entities.get(vm)?.fields.powerState),
  );
}

function locationOf(
  state: DisplayedState,
  list: DataHallListState | null,
  equipment: EntityKey,
): ConfirmationLocation {
  const dataHall =
    list === null ? state.dataHallId : dataHallLabel(dataHallName(list, state.dataHallId));
  const slot = equipmentLocation(state, equipment);
  if (slot === undefined) return { dataHall, row: "Not placed", rack: "Not placed", rackSlots: [] };
  const rackSlots = Array.from(
    { length: Math.max(1, slot.slotSpan) },
    (_, i) => slot.firstSlot + i,
  );
  return {
    dataHall,
    row: `Row ${slot.rowPosition}`,
    rack: `Rack ${slot.rackPosition}`,
    rackSlots,
  };
}
