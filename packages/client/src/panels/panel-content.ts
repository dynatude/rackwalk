// The content of the Front_Panel and the Rear_Panel in Interactive_Mode, of View_Details, and of a
// selected Component's details (hall-view tasks.md, task 14.2; Requirement 3, criterion 6;
// Requirement 4, criteria 2 to 6, 9 to 16, 19, and 20; Requirement 5, criterion 30).
//
// Pure: every function reads the displayed state and the public Extension_Declarations and changes
// nothing. The module imports neither `three` nor the DOM (design choice 3); the Interactive_Mode
// panel (task 14.3) renders what it returns, and re-reads it on each store update (criterion 8).
//
// What each content holds:
// - Front_Panel (`frontPanelContent`): the entity's name and kind and the Equipment item's
//   Health_State; for a VM_Server the Power_Indicator (3.6, 4.2); for a Host_Server the count of
//   the Host's VMs (4.3) and, where the Capability_Set includes Host maintenance, the
//   Maintenance_Mode status (4.9); for Extension Equipment the fields marked for display (4.11);
//   and the Components whose Panel_Face is front, each with its fields marked for display (4.13).
//   Every Front_Panel offers View_Details.
// - Rear_Panel (`rearPanelContent`): the Status_LED, the entity's name, for an Extension entity its
//   fields marked for display, and the Components whose Panel_Face is rear (4.14).
// - View_Details (`equipmentDetails`): the values of criteria 4, 5, 6, 10, and 12 for the kind,
//   the Health_State with the recorded reason of task 8.3 (4.19), and the list of every Component
//   with the Rear_Panel control where a Component is on the rear face (4.16).
// - Component details (`componentDetails`): the values of criterion 4.15 with every declared field
//   and the recorded reason, and the name and kind of each Group_Entity of the Component (5.30).
//
// No function takes a View_Layer setting, so the Components appear whatever View_Layers are on
// (4.20). Components are listed by name, then key, in code-unit order. A Group_Entity that the
// displayed state does not hold yet is left out until its record arrives. Entities of the
// Compute_Extension show no fields marked for display on the panels: criteria 4.11 and 4.14 name
// them for Extension entities only, and the Compute_Extension marks none.
import {
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldDeclPublic,
  type FieldValue,
  type FieldValues,
  type HealthState,
  type KindName,
  type PanelFace,
  type PowerState,
  type ProviderId,
  SEVERITY_ORDER,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import { componentHealth, equipmentHealthState } from "../health/displayed-health.js";
import { equipmentReason, itemName, itemReason, type RecordedReason } from "../health/reasons.js";
import {
  type PanelField,
  type SlotLocation,
  STATEMENT_TEXT,
} from "../selection/association-panel.js";
import { type DisplayedState, isEquipmentResolved, pairKey } from "../state/displayed-state.js";

export type { PanelField, SlotLocation } from "../selection/association-panel.js";

// ---------------------------------------------------------------------------------------------
// The Power_Indicator (Requirement 3, criterion 6)
// ---------------------------------------------------------------------------------------------

/** The Power_Indicator of one Power_State: a symbol distinct from every other, and its name. */
export interface PowerIndicator {
  state: PowerState;
  symbol: string;
  label: string;
}

/** One distinct symbol for each Power_State (Requirement 3, criterion 6). */
export const POWER_INDICATORS: Readonly<Record<PowerState, PowerIndicator>> = {
  Running: { state: "Running", symbol: "\u25B6", label: "Running" },
  Stopped: { state: "Stopped", symbol: "\u25A0", label: "Stopped" },
  Suspended: { state: "Suspended", symbol: "\u275A\u275A", label: "Suspended" },
  Pending: { state: "Pending", symbol: "\u27F3", label: "Pending" },
  Unknown: { state: "Unknown", symbol: "?", label: "Unknown" },
};

/** Every Power_State, in the order of the glossary. */
export const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];

/** The Power_State that a VM's `powerState` field gives, or Unknown for any other value. */
export function powerStateOf(value: FieldValue | undefined): PowerState {
  return typeof value === "string" && (POWER_STATES as readonly string[]).includes(value)
    ? (value as PowerState)
    : "Unknown";
}

/** The Power_Indicator of a VM, from its provider-reported `powerState` field. */
export function vmPowerIndicator(vm: WireEntity): PowerIndicator {
  return POWER_INDICATORS[powerStateOf(fieldValue(vm.fields, "powerState"))];
}

// ---------------------------------------------------------------------------------------------
// Shared values
// ---------------------------------------------------------------------------------------------

/** The Host of a VM, or the statement that no Host is reported for the VM (4.4, 3.11). */
export type VmHostRef =
  | { type: "host"; key: EntityKey; name: string }
  | { type: "no-host-reported" };

/** The text of the statement that no Host is reported for a VM, as the Association_Panel gives it. */
export const NO_HOST_REPORTED_TEXT = STATEMENT_TEXT["no-host-reported"];

/** A Host's Maintenance_Mode status, where the Capability_Set includes Host maintenance. */
export type MaintenanceModeStatus = "in-maintenance" | "not-in-maintenance" | "unknown";

export const MAINTENANCE_MODE_TEXT: Readonly<Record<MaintenanceModeStatus, string>> = {
  "in-maintenance": "In Maintenance_Mode",
  "not-in-maintenance": "Not in Maintenance_Mode",
  unknown: "Maintenance_Mode status not reported",
};

/** An Extension entity's Availability_Zone, or that it belongs to no single one (4.12). */
export type ZoneValue = { type: "zone"; name: string } | { type: "no-single-zone" };

export const NO_SINGLE_ZONE_TEXT = "Belongs to no single Availability_Zone.";

/** Which fields a field list holds: those marked for display, or every declared field. */
export type FieldSelection = "display" | "all";

/** The kind categories whose declarations carry fields. */
export type FieldedCategory = "entity" | "component" | "link";

/** The fields that the public declarations declare for the kind, in declaration order. */
export function declaredFields(
  decls: readonly ExtensionDeclarationPublic[],
  category: FieldedCategory,
  kind: KindName,
): readonly FieldDeclPublic[] {
  for (const decl of decls) {
    const kinds =
      category === "entity"
        ? decl.entityKinds
        : category === "component"
          ? decl.componentKinds
          : decl.linkKinds;
    const found = kinds.find((k) => k.name === kind);
    if (found !== undefined) return found.fields;
  }
  return [];
}

/** The label and value of each selected field, in declaration order. */
export function panelFields(
  values: FieldValues,
  fields: readonly FieldDeclPublic[],
  which: FieldSelection,
): PanelField[] {
  return fields
    .filter((field) => which === "all" || field.forDisplay === true)
    .map((field) => ({
      name: field.name,
      label: field.label,
      value: fieldValue(values, field.name),
    }));
}

function fieldValue(values: FieldValues, name: string): FieldValue | undefined {
  return Object.hasOwn(values, name) ? values[name] : undefined;
}

function numberField(values: FieldValues, name: string): number | undefined {
  const value = fieldValue(values, name);
  return typeof value === "number" ? value : undefined;
}

/** The Row, Rack, and Rack_Slots of the Equipment item, where it is drawable. */
export function equipmentLocation(
  state: DisplayedState,
  entityKey: EntityKey,
): SlotLocation | undefined {
  if (!isEquipmentResolved(state, entityKey)) return undefined;
  const placement = state.placements.get(entityKey);
  if (placement === undefined) return undefined;
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      if (rack.id === placement.rack) {
        return {
          row: row.id,
          rowPosition: row.position,
          rack: rack.id,
          rackPosition: rack.position,
          firstSlot: placement.firstSlot,
          slotSpan: placement.slotSpan,
        };
      }
    }
  }
  return undefined;
}

/** The Host in the VM's Hosting_Association, with the VM at the holder end. */
export function hostOfVm(state: DisplayedState, vmKey: EntityKey): VmHostRef {
  for (const entry of state.pairsByItem.get(vmKey) ?? []) {
    if (entry.kind !== COMPUTE_KINDS.hostingAssociation) continue;
    if (!state.pairs.has(pairKey({ associationKind: entry.kind, keys: [vmKey, entry.other] }))) {
      continue;
    }
    const key = entry.other as EntityKey;
    return { type: "host", key, name: itemName(state, key) };
  }
  return { type: "no-host-reported" };
}

/** The VMs in the Host's Hosting_Associations, each once, with the Host at the other end. */
export function vmsOfHost(state: DisplayedState, hostKey: EntityKey): EntityKey[] {
  const vms = new Set<EntityKey>();
  for (const entry of state.pairsByItem.get(hostKey) ?? []) {
    if (entry.kind !== COMPUTE_KINDS.hostingAssociation) continue;
    if (state.pairs.has(pairKey({ associationKind: entry.kind, keys: [entry.other, hostKey] }))) {
      vms.add(entry.other as EntityKey);
    }
  }
  return [...vms];
}

function maintenanceModeOf(
  state: DisplayedState,
  host: WireEntity,
): MaintenanceModeStatus | undefined {
  if (!state.capabilitySet.includes(COMPUTE_FEATURES.hostMaintenance)) return undefined;
  const value = fieldValue(host.fields, "maintenanceMode");
  if (value === true) return "in-maintenance";
  if (value === false) return "not-in-maintenance";
  return "unknown";
}

type EquipmentType = "vm" | "host" | "extension";

function typeOf(entity: WireEntity): EquipmentType {
  if (entity.kind === COMPUTE_KINDS.vm) return "vm";
  if (entity.kind === COMPUTE_KINDS.host) return "host";
  return "extension";
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The Components of the entity, by name then key, optionally on one Panel_Face only. */
function componentsOf(
  state: DisplayedState,
  entityKey: EntityKey,
  face?: PanelFace,
): WireComponent[] {
  const list: WireComponent[] = [];
  for (const key of state.componentsByEntity.get(entityKey) ?? []) {
    const component = state.components.get(key);
    if (component !== undefined && (face === undefined || component.panelFace === face)) {
      list.push(component);
    }
  }
  return list.sort((a, b) => compareText(a.name, b.name) || compareText(a.key, b.key));
}

// ---------------------------------------------------------------------------------------------
// Front_Panel and Rear_Panel in Interactive_Mode
// ---------------------------------------------------------------------------------------------

/** A Component on a Front_Panel or Rear_Panel (4.13, 4.14). */
export interface PanelComponent {
  key: ComponentKey;
  componentKind: KindName;
  name: string;
  panelFace: PanelFace;
  health: HealthState;
  /** The fields that the declaration marks for display for the Component_Kind. */
  displayFields: PanelField[];
}

interface FrontPanelBase {
  entityKey: EntityKey;
  /** The kind of the entity: Host, VM, or the kind of the Extension entity. */
  entityKind: KindName;
  equipmentKind: KindName | undefined;
  name: string;
  /** The Equipment item's Health_State, the one its Status_LEDs show. */
  health: HealthState;
  /** The Components whose Panel_Face is front (4.13). */
  components: PanelComponent[];
  /** Every Front_Panel offers View_Details (4.2, 4.3, 4.11). */
  offersViewDetails: true;
}

/** A VM_Server's Front_Panel (4.2). */
export interface VmFrontPanel extends FrontPanelBase {
  type: "vm";
  power: PowerIndicator;
}

/** A Host_Server's Front_Panel (4.3, 4.9). */
export interface HostFrontPanel extends FrontPanelBase {
  type: "host";
  vmCount: number;
  /** Undefined where the Capability_Set does not include Host maintenance. */
  maintenanceMode: MaintenanceModeStatus | undefined;
}

/** The Front_Panel of Extension Equipment (4.11). */
export interface ExtensionFrontPanel extends FrontPanelBase {
  type: "extension";
  displayFields: PanelField[];
}

export type FrontPanelContent = VmFrontPanel | HostFrontPanel | ExtensionFrontPanel;

/** The Rear_Panel of an Equipment item (4.14). */
export interface RearPanelContent {
  entityKey: EntityKey;
  entityKind: KindName;
  name: string;
  /** The Health_State that the Status_LED on the Rear_Panel shows. */
  statusLed: HealthState;
  /** For an Extension entity, its fields marked for display; empty for Hosts and VMs. */
  displayFields: PanelField[];
  /** The Components whose Panel_Face is rear. */
  components: PanelComponent[];
}

function panelComponent(
  state: DisplayedState,
  component: WireComponent,
  decls: readonly ExtensionDeclarationPublic[],
): PanelComponent {
  return {
    key: component.key,
    componentKind: component.kind,
    name: component.name,
    panelFace: component.panelFace,
    health: componentHealth(state, component.key).state,
    displayFields: panelFields(
      component.fields,
      declaredFields(decls, "component", component.kind),
      "display",
    ),
  };
}

function entityDisplayFields(
  entity: WireEntity,
  decls: readonly ExtensionDeclarationPublic[],
): PanelField[] {
  if (typeOf(entity) !== "extension") return [];
  return panelFields(entity.fields, declaredFields(decls, "entity", entity.kind), "display");
}

/** The Front_Panel of the entity's Equipment item, or undefined where the entity is not held. */
export function frontPanelContent(
  state: DisplayedState,
  entityKey: EntityKey,
  decls: readonly ExtensionDeclarationPublic[],
): FrontPanelContent | undefined {
  const entity = state.entities.get(entityKey);
  if (entity === undefined) return undefined;
  const base: FrontPanelBase = {
    entityKey,
    entityKind: entity.kind,
    equipmentKind: state.placements.get(entityKey)?.equipmentKind,
    name: entity.name,
    health: equipmentHealthState(state, entityKey),
    components: componentsOf(state, entityKey, "front").map((c) => panelComponent(state, c, decls)),
    offersViewDetails: true,
  };
  switch (typeOf(entity)) {
    case "vm":
      return {
        ...base,
        type: "vm",
        power: vmPowerIndicator(entity),
      };
    case "host":
      return {
        ...base,
        type: "host",
        vmCount: vmsOfHost(state, entityKey).length,
        maintenanceMode: maintenanceModeOf(state, entity),
      };
    case "extension":
      return { ...base, type: "extension", displayFields: entityDisplayFields(entity, decls) };
  }
}

/** The Rear_Panel of the entity's Equipment item, or undefined where the entity is not held. */
export function rearPanelContent(
  state: DisplayedState,
  entityKey: EntityKey,
  decls: readonly ExtensionDeclarationPublic[],
): RearPanelContent | undefined {
  const entity = state.entities.get(entityKey);
  if (entity === undefined) return undefined;
  return {
    entityKey,
    entityKind: entity.kind,
    name: entity.name,
    statusLed: equipmentHealthState(state, entityKey),
    displayFields: entityDisplayFields(entity, decls),
    components: componentsOf(state, entityKey, "rear").map((c) => panelComponent(state, c, decls)),
  };
}

// ---------------------------------------------------------------------------------------------
// View_Details
// ---------------------------------------------------------------------------------------------

/** One Component in the list of an Equipment item's details (4.16). */
export interface ComponentListEntry {
  key: ComponentKey;
  name: string;
  componentKind: KindName;
  panelFace: PanelFace;
  health: HealthState;
}

interface DetailsBase {
  entityKey: EntityKey;
  /** The identifier that the Cloud_Adapter reports or the Topology_Definition gives. */
  identifier: ProviderId;
  name: string;
  entityKind: KindName;
  /** The Row, Rack, and Rack_Slots; undefined while the Equipment item is not drawable. */
  location: SlotLocation | undefined;
  health: HealthState;
  /** The recorded reason of a Degraded, Critical, or Unknown Health_State (4.19). */
  reason: RecordedReason | undefined;
  /** Every Component of the Equipment item (4.16). */
  components: ComponentListEntry[];
  /** Whether the details offer the control that moves to the Rear_Panel (4.16, 4.17). */
  rearPanelControl: boolean;
}

/** A VM_Server's details (4.4). */
export interface VmDetails extends DetailsBase {
  type: "vm";
  host: VmHostRef;
  availabilityZone: string | undefined;
  power: PowerIndicator;
  vcpuCount: number | undefined;
  memoryBytes: number | undefined;
  ipAddresses: string[];
  /** Epoch ms of the last Power_State change. */
  lastPowerChange: number | undefined;
}

/** Host CPU and memory utilization, where the Cloud_Adapter reports it (4.6). */
export interface HostUtilization {
  cpu: number | undefined;
  memory: number | undefined;
}

/** A Host_Server's details (4.5, 4.6, 4.10). */
export interface HostDetails extends DetailsBase {
  type: "host";
  availabilityZone: string | undefined;
  vmCount: number;
  /** The count of the Host's VMs in each Power_State. */
  vmPowerStates: Record<PowerState, number>;
  /** The count of those VMs' VM_Servers in each Health_State, in Severity_Order. */
  vmHealthStates: Record<HealthState, number>;
  /** Undefined where the Cloud_Adapter reports no utilization. */
  utilization: HostUtilization | undefined;
  /** Undefined where the Capability_Set does not include Host maintenance. */
  maintenanceMode: MaintenanceModeStatus | undefined;
}

/** The details of Extension Equipment (4.12). */
export interface ExtensionDetails extends DetailsBase {
  type: "extension";
  zone: ZoneValue;
  /** Every field that the declaration declares for the kind, in declaration order. */
  fields: PanelField[];
}

export type EquipmentDetails = VmDetails | HostDetails | ExtensionDetails;

/** The View_Details content of the entity's Equipment item, or undefined where it is not held. */
export function equipmentDetails(
  state: DisplayedState,
  entityKey: EntityKey,
  decls: readonly ExtensionDeclarationPublic[],
): EquipmentDetails | undefined {
  const entity = state.entities.get(entityKey);
  if (entity === undefined) return undefined;
  const components = componentsOf(state, entityKey);
  const base: DetailsBase = {
    entityKey,
    identifier: entity.providerId,
    name: entity.name,
    entityKind: entity.kind,
    location: equipmentLocation(state, entityKey),
    health: equipmentHealthState(state, entityKey),
    reason: equipmentReason(state, entityKey),
    components: components.map((c) => ({
      key: c.key,
      name: c.name,
      componentKind: c.kind,
      panelFace: c.panelFace,
      health: componentHealth(state, c.key).state,
    })),
    rearPanelControl: components.some((c) => c.panelFace === "rear"),
  };
  const zone = entity.availabilityZone === "none" ? undefined : entity.availabilityZone;
  switch (typeOf(entity)) {
    case "vm": {
      const ips = fieldValue(entity.fields, "ipAddresses");
      return {
        ...base,
        type: "vm",
        host: hostOfVm(state, entityKey),
        availabilityZone: zone,
        power: vmPowerIndicator(entity),
        vcpuCount: numberField(entity.fields, "vcpuCount"),
        memoryBytes: numberField(entity.fields, "memoryBytes"),
        ipAddresses: Array.isArray(ips) ? ips.map(String) : typeof ips === "string" ? [ips] : [],
        lastPowerChange: numberField(entity.fields, "lastPowerChange"),
      };
    }
    case "host":
      return { ...base, type: "host", availabilityZone: zone, ...hostCounts(state, entity) };
    case "extension":
      return {
        ...base,
        type: "extension",
        zone:
          entity.availabilityZone === undefined || entity.availabilityZone === "none"
            ? { type: "no-single-zone" }
            : { type: "zone", name: entity.availabilityZone },
        fields: panelFields(entity.fields, declaredFields(decls, "entity", entity.kind), "all"),
      };
  }
}

function hostCounts(
  state: DisplayedState,
  host: WireEntity,
): Pick<
  HostDetails,
  "vmCount" | "vmPowerStates" | "vmHealthStates" | "utilization" | "maintenanceMode"
> {
  const vmPowerStates = Object.fromEntries(POWER_STATES.map((s) => [s, 0])) as Record<
    PowerState,
    number
  >;
  const vmHealthStates = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0])) as Record<
    HealthState,
    number
  >;
  const vms = vmsOfHost(state, host.key);
  for (const vm of vms) {
    const record = state.entities.get(vm);
    vmPowerStates[powerStateOf(record && fieldValue(record.fields, "powerState"))] += 1;
    vmHealthStates[equipmentHealthState(state, vm)] += 1;
  }
  const cpu = numberField(host.fields, "cpuUtilization");
  const memory = numberField(host.fields, "memoryUtilization");
  return {
    vmCount: vms.length,
    vmPowerStates,
    vmHealthStates,
    utilization: cpu === undefined && memory === undefined ? undefined : { cpu, memory },
    maintenanceMode: maintenanceModeOf(state, host),
  };
}

// ---------------------------------------------------------------------------------------------
// Component details (4.15, 5.30)
// ---------------------------------------------------------------------------------------------

/** A Group_Entity of which a Component is a member (5.30). */
export interface GroupEntityRef {
  key: EntityKey;
  name: string;
  kind: KindName;
}

/** The details of a selected Component (4.15, 5.30). */
export interface ComponentDetails {
  key: ComponentKey;
  identifier: ProviderId;
  name: string;
  componentKind: KindName;
  panelFace: PanelFace;
  entityKey: EntityKey;
  /** The name of the Component's entity, or its key where the state does not hold the entity. */
  entityName: string;
  /** Every field that the declaration declares for the Component_Kind, in declaration order. */
  fields: PanelField[];
  health: HealthState;
  reason: RecordedReason | undefined;
  /** The Group_Entities of the Component, by name then key (5.30). */
  groupEntities: GroupEntityRef[];
}

/** The details of the Component, or undefined where the state does not hold it. */
export function componentDetails(
  state: DisplayedState,
  key: ComponentKey,
  decls: readonly ExtensionDeclarationPublic[],
): ComponentDetails | undefined {
  const component = state.components.get(key);
  if (component === undefined) return undefined;
  const groupEntities: GroupEntityRef[] = [];
  for (const group of state.groupsByMember.get(key) ?? []) {
    const record = state.entities.get(group);
    if (record !== undefined)
      groupEntities.push({ key: group, name: record.name, kind: record.kind });
  }
  groupEntities.sort((a, b) => compareText(a.name, b.name) || compareText(a.key, b.key));
  return {
    key,
    identifier: component.providerId,
    name: component.name,
    componentKind: component.kind,
    panelFace: component.panelFace,
    entityKey: component.entityKey,
    entityName: itemName(state, component.entityKey),
    fields: panelFields(
      component.fields,
      declaredFields(decls, "component", component.kind),
      "all",
    ),
    health: componentHealth(state, key).state,
    reason: itemReason(state, key),
    groupEntities,
  };
}
