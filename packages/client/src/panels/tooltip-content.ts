// The content of the tooltip that the Hall_Renderer shows when the User points at or focuses an
// Equipment item, a Component, or a Link (hall-view tasks.md, task 14.2; Requirement 3, criteria
// 11, 20, and 21).
//
// Pure: it reads the displayed state and the public Extension_Declarations and changes nothing.
// The module imports neither `three` nor the DOM (design choice 3); `overlays/Tooltip.tsx` (task
// 14.3) renders what it returns.
//
// Each tooltip holds the kind and name of what it describes, its Health_State with the recorded
// reason of a Degraded, Critical, or Unknown Health_State (task 8.3), and the label and value of
// each field that the Extension_Declaration marks for display for its kind. An Equipment tooltip
// shows the Equipment item's Health_State, which counts its Components, and, for a VM_Server, the
// Power_State and the Host name or the statement that no Host is reported (3.11). A Component
// tooltip names the Component's entity (3.20). A Link tooltip names both Components with the name
// of each Component's entity (3.21). While the Activity_Values are stale, the tooltip of an item
// whose kind has Activity_Values in the Cloud_Connection gives the time of the last activity read,
// as the empty outlines of its activity gauges or traffic mark call for (hall-polish Req 26.18).
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldDeclPublic,
  type HealthState,
  type ItemKey,
  type KindName,
  type LinkKey,
} from "@rackwalk/contract";
import { componentHealth, equipmentHealthState, linkHealth } from "../health/displayed-health.js";
import { equipmentReason, itemName, itemReason, type RecordedReason } from "../health/reasons.js";
import { activityReported } from "../render-model/activity.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  declaredFields,
  hostOfVm,
  type PanelField,
  type PowerIndicator,
  panelFields,
  type VmHostRef,
  vmPowerIndicator,
} from "./panel-content.js";

interface TooltipBase {
  name: string;
  health: HealthState;
  /** The recorded reason of a Degraded, Critical, or Unknown Health_State; undefined for Healthy. */
  reason: RecordedReason | undefined;
  /** The fields that the declaration marks for display for the kind, in declaration order. */
  displayFields: PanelField[];
}

/** The time of the last activity read, shown while the Activity_Values are stale (Req 26.18). */
interface ActivityTooltip {
  /**
   * Present while the Activity_Values of the Cloud_Connection are stale and the item's kind has
   * Activity_Values in it (`activityReported`): epoch ms of the last successful activity read.
   */
  activityLastRead?: number;
}

/** The tooltip of an Equipment item (3.11). */
export interface EquipmentTooltip extends TooltipBase, ActivityTooltip {
  type: "equipment";
  entityKey: EntityKey;
  /** The kind of the entity: Host, VM, or the kind of the Extension entity. */
  entityKind: KindName;
  /** For a VM_Server: the Power_State and the Host; undefined for every other kind. */
  vm: { power: PowerIndicator; host: VmHostRef } | undefined;
}

/** The tooltip of a Component (3.20). */
export interface ComponentTooltip extends TooltipBase, ActivityTooltip {
  type: "component";
  key: ComponentKey;
  componentKind: KindName;
  entityKey: EntityKey;
  /** The name of the Component's entity, or its key where the state does not hold the entity. */
  entityName: string;
}

/** One end of a Link in its tooltip. */
export interface LinkTooltipEndpoint {
  componentKey: ComponentKey;
  /** The Component's name, or its key where the state does not hold the Component. */
  componentName: string;
  /** The name of the Component's entity, or its key where the state does not hold it. */
  entityName: string;
}

/** The tooltip of a Link (3.21). A Link has no name of its own; `name` joins its two ends. */
export interface LinkTooltip extends TooltipBase {
  type: "link";
  key: LinkKey;
  linkKind: KindName;
  endpoints: [LinkTooltipEndpoint, LinkTooltipEndpoint];
}

export type TooltipContent = EquipmentTooltip | ComponentTooltip | LinkTooltip;

/**
 * The time of the last activity read for a kind with `fields`, while `activityStale` holds and
 * the kind has Activity_Values in the Cloud_Connection (Req 26.18); else nothing.
 */
function activityOf(
  state: DisplayedState,
  fields: readonly FieldDeclPublic[],
  activityStale: boolean,
): ActivityTooltip {
  const last = state.connectionStatus.lastActivityRead;
  if (!activityStale || typeof last !== "number") return {};
  return activityReported(fields, state.capabilitySet) ? { activityLastRead: last } : {};
}

/** The tooltip of the entity's Equipment item, or undefined where the entity is not held. */
export function equipmentTooltip(
  state: DisplayedState,
  entityKey: EntityKey,
  decls: readonly ExtensionDeclarationPublic[],
  activityStale = false,
): EquipmentTooltip | undefined {
  const entity = state.entities.get(entityKey);
  if (entity === undefined) return undefined;
  const isVm = entity.kind === COMPUTE_KINDS.vm;
  return {
    ...activityOf(state, declaredFields(decls, "entity", entity.kind), activityStale),
    type: "equipment",
    entityKey,
    entityKind: entity.kind,
    name: entity.name,
    health: equipmentHealthState(state, entityKey),
    reason: equipmentReason(state, entityKey),
    displayFields: panelFields(
      entity.fields,
      declaredFields(decls, "entity", entity.kind),
      "display",
    ),
    vm: isVm
      ? {
          power: vmPowerIndicator(entity),
          host: hostOfVm(state, entityKey),
        }
      : undefined,
  };
}

/** The tooltip of the Component, or undefined where the state does not hold it. */
export function componentTooltip(
  state: DisplayedState,
  key: ComponentKey,
  decls: readonly ExtensionDeclarationPublic[],
  activityStale = false,
): ComponentTooltip | undefined {
  const component = state.components.get(key);
  if (component === undefined) return undefined;
  return {
    ...activityOf(state, declaredFields(decls, "component", component.kind), activityStale),
    type: "component",
    key,
    componentKind: component.kind,
    name: component.name,
    entityKey: component.entityKey,
    entityName: itemName(state, component.entityKey),
    health: componentHealth(state, key).state,
    reason: itemReason(state, key),
    displayFields: panelFields(
      component.fields,
      declaredFields(decls, "component", component.kind),
      "display",
    ),
  };
}

/** The tooltip of the Link, or undefined where the state does not hold it. */
export function linkTooltip(
  state: DisplayedState,
  key: LinkKey,
  decls: readonly ExtensionDeclarationPublic[],
): LinkTooltip | undefined {
  const link = state.links.get(key);
  if (link === undefined) return undefined;
  const endpoint = (componentKey: ComponentKey): LinkTooltipEndpoint => {
    const component = state.components.get(componentKey);
    return {
      componentKey,
      componentName: component?.name ?? componentKey,
      entityName: component === undefined ? componentKey : itemName(state, component.entityKey),
    };
  };
  return {
    type: "link",
    key,
    linkKind: link.kind,
    name: itemName(state, key),
    endpoints: [endpoint(link.endpoints[0]), endpoint(link.endpoints[1])],
    health: linkHealth(state, key).state,
    reason: itemReason(state, key),
    displayFields: panelFields(link.fields, declaredFields(decls, "link", link.kind), "display"),
  };
}

/**
 * The tooltip of an Equipment item (given by its entity's key), a Component, or a Link, or
 * undefined where the state holds none of them under the key.
 */
export function tooltipContent(
  state: DisplayedState,
  key: ItemKey,
  decls: readonly ExtensionDeclarationPublic[],
  activityStale = false,
): TooltipContent | undefined {
  if (state.entities.has(key as EntityKey)) {
    return equipmentTooltip(state, key as EntityKey, decls, activityStale);
  }
  if (state.components.has(key as ComponentKey)) {
    return componentTooltip(state, key as ComponentKey, decls, activityStale);
  }
  return linkTooltip(state, key as LinkKey, decls);
}
