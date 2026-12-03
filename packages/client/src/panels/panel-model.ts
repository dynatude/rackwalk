// What the Interactive_Mode panel shows and in which order (hall-view tasks.md, task 14.3; design
// choices 10 and 22; Requirement 4, criteria 2 to 17 and 20; Requirement 5, criterion 18;
// Requirement 9, criterion 14).
//
// Pure: it reads the displayed state, the panel in Interactive_Mode, the selection, and whether
// View_Details is open, and returns the content of task 14.2 together with the panel's entries in
// display order, which `panelTabOrder` (a11y/focus-order.ts) turns into the tab order. The panel
// renders its sections in exactly that order, so the DOM order and the tab order agree.
//
// Display order:
// 1. The Components on the panel's face (4.13 on the Front_Panel, 4.14 on the Rear_Panel).
// 2. On the Front_Panel, the View_Details control (4.2, 4.3, 4.11).
// 3. With View_Details open: the Components of the details list that the face does not already
//    show (4.16), then the control that moves to the Rear_Panel where a Component is on the rear
//    face (4.16, 4.17). A Component that the face already shows is listed in the details but takes
//    no second place in the tab order.
// 4. With a Component of this Equipment item as the Selected_Item: the Component's details (4.15)
//    and one control per Group_Entity of the Component (5.30).
// 5. The control that takes the panel out of Interactive_Mode.
//
// Operations (vm-operations tasks.md, task 9.9; Requirement 2; Requirement 5, criterion 2;
// Requirement 7, criterion 8). Given an `OperationContext` (the Session's Cloud_Identities, the
// known Operation_Permissions, the Cloud_Connections whose latest Operation failed with
// Authentication, and the pending overlay), the model lists for each target the Operations that
// `offerOperation` returns as `offered` or `not-permitted`, in declaration order:
// - on the Front_Panel, the Operations of the Equipment item's entity, after the face's Components
//   and before View_Details (2.1, 2.2, 2.4);
// - with each Component of the face, after the Component and its Links (2.5; the tab order of
//   `componentOperations`, Req 8.2);
// - in the details of a selected Component that the face does not show, after its Group_Entity
//   controls (2.6).
// `access` holds the Cloud_Identity name while an Operation is offered (2.8) and the Cloud_Sign_In
// control where no Operation is offered for want of a Cloud_Identity (2.7) or after an
// Authentication failure (7.8); the control follows the Operations of the entity in the tab order.
// The active Operations of the entity and of the Components (5.2) need no context.
import {
  type ActiveOperation,
  type CloudIdentityStatus,
  type ComponentKey,
  type ConnectionId,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type FieldValues,
  type KindName,
  type Link,
  type LinkKey,
  type OfferInput,
  type OperationName,
  type OperationPermission,
  offerOperation,
  type PanelFace,
  type SessionOperation,
} from "@rackwalk/contract";
import {
  componentOperationControlId,
  type PanelEntry,
  type PanelEntryFocus,
  type PanelTabSource,
  panelTabOrder,
} from "../a11y/focus-order.js";
import { type PendingOverlay, pendingFieldsOf } from "../operations/operations-api.js";
import { operationLabel } from "../operations/operations-store.js";
import { ACCOUNT_PANEL_TEXTS, connectLabel } from "../overlays/account-panel-model.js";
import type { Selection } from "../selection/types.js";
import {
  activeOperationsOn,
  type DisplayedState,
  type OperationTargetKey,
} from "../state/displayed-state.js";
import { elapsedText } from "./format.js";
import {
  type ComponentDetails,
  componentDetails,
  type EquipmentDetails,
  equipmentDetails,
  type FrontPanelContent,
  frontPanelContent,
  type RearPanelContent,
  rearPanelContent,
} from "./panel-content.js";

/** The control identifiers of the panel. */
export const PANEL_CONTROLS = {
  /** The Power_Button of a VM_Server's Front_Panel, first of its Operation controls (hall-polish Req 36.10). */
  powerButton: "power-button",
  viewDetails: "view-details",
  rearPanel: "rear-panel",
  /** The Cloud_Sign_In control (vm-operations Req 2.7, 7.8). */
  cloudSignIn: "cloud-sign-in",
  /** The Copy identifier control of a selected Component's details (hall-polish Req 19.1). */
  copyIdentifier: "copy-identifier",
  /** The open-at-the-provider control of the Equipment item's details (hall-polish Req 19.4). */
  entityConsoleLink: "entity-console-link",
  /** The open-at-the-provider control of a selected Component's details (hall-polish Req 19.4). */
  componentConsoleLink: "console-link",
  close: "close",
} as const;

const GROUP_CONTROL_PREFIX = "group:";

/** The control identifier of the Group_Entity in a Component's details. */
export function groupControlId(key: EntityKey): string {
  return `${GROUP_CONTROL_PREFIX}${key}`;
}

/** The Group_Entity that a control identifier names, or undefined for another control. */
export function groupOfControl(id: string): EntityKey | undefined {
  return id.startsWith(GROUP_CONTROL_PREFIX)
    ? (id.slice(GROUP_CONTROL_PREFIX.length) as EntityKey)
    : undefined;
}

/** The panel in Interactive_Mode, as the store holds it. */
export interface InteractivePanelRef {
  readonly equipment: EntityKey;
  readonly face: PanelFace;
}

/** The face content of the panel. */
export type FaceContent =
  | { face: "front"; content: FrontPanelContent }
  | { face: "rear"; content: RearPanelContent };

export interface InteractivePanelModel {
  entityKey: EntityKey;
  face: PanelFace;
  faceContent: FaceContent;
  /** The View_Details content, while View_Details is open on a Front_Panel. */
  details: EquipmentDetails | undefined;
  /** The Selected_Item when it is a Component of this Equipment item. */
  selectedComponent: ComponentKey | undefined;
  /** The details of `selectedComponent` (4.15, 5.30). */
  componentDetails: ComponentDetails | undefined;
  /** The Components of the details list that take a place in the tab order. */
  detailsTabComponents: ReadonlySet<ComponentKey>;
  /** The Operations of the panel; undefined without an `OperationContext`. */
  operations: PanelOperations | undefined;
  /**
   * Whether the panel shows the Power_Button control: on a VM_Server's Front_Panel with an
   * `OperationContext`, first of its Operation controls (hall-polish Req 36.10, 36.16).
   */
  powerButton: boolean;
  /** The active Operations on the entity, for the details (vm-operations Req 5.2). */
  entityActive: readonly ActiveOperation[];
  /** The active Operations on each Component of the face and on `selectedComponent` (Req 5.2). */
  componentActive: ReadonlyMap<ComponentKey, readonly ActiveOperation[]>;
  /** The panel's Components and controls in display order (see the file header). */
  tabSource: PanelTabSource;
}

/**
 * The model of the panel in Interactive_Mode, or undefined when no panel is in Interactive_Mode or
 * the displayed state does not hold its entity. `detailsOpen` applies to a Front_Panel only.
 * Without `operations` the panel shows no Operations, as before vm-operations. With
 * `options.copyIdentifier`, a selected Component's details hold the Copy identifier control
 * (hall-polish Req 19.1), first in their tab order. With `options.consoleLink.entity`, the open
 * View_Details hold the open-at-the-provider control first in their tab order, and with
 * `options.consoleLink.component`, a selected Component's details hold it after the Copy
 * identifier control (Req 19.4); the caller sets them where a Console_Link has arrived.
 */
export function interactivePanelModel(
  hallState: DisplayedState,
  panel: InteractivePanelRef | null,
  selection: Selection,
  detailsOpen: boolean,
  decls: readonly ExtensionDeclarationPublic[],
  operations?: OperationContext,
  options: {
    copyIdentifier?: boolean;
    consoleLink?: { entity?: boolean; component?: boolean };
  } = {},
): InteractivePanelModel | undefined {
  if (panel === null) return undefined;
  // The panel shows the optimistic Pending state of accepted Operations (vm-operations Req 5.1).
  const state = withPendingOverlay(hallState, operations?.pending);
  const { equipment, face } = panel;
  let faceContent: FaceContent;
  if (face === "front") {
    const content = frontPanelContent(state, equipment, decls);
    if (content === undefined) return undefined;
    faceContent = { face, content };
  } else {
    const content = rearPanelContent(state, equipment, decls);
    if (content === undefined) return undefined;
    faceContent = { face, content };
  }

  const entries: PanelEntry[] = [];
  const onFace = new Set<ComponentKey>();
  for (const component of faceContent.content.components) {
    onFace.add(component.key);
    entries.push({ kind: "component", key: component.key });
  }

  const selectedComponent = selectedComponentOf(state, selection, equipment);
  const componentActive = new Map<ComponentKey, readonly ActiveOperation[]>();
  for (const key of onFace) componentActive.set(key, activeOperationsOn(state, key));
  if (selectedComponent !== undefined) {
    componentActive.set(selectedComponent, activeOperationsOn(state, selectedComponent));
  }

  let ops: PanelOperations | undefined;
  const powerButton =
    operations !== undefined && faceContent.face === "front" && faceContent.content.type === "vm";
  if (operations !== undefined) {
    const faceTargets: OperationTargetKey[] = [...onFace];
    const entityTargets: OperationTargetKey[] = face === "front" ? [equipment] : [];
    const selectedTargets: OperationTargetKey[] =
      selectedComponent !== undefined && !onFace.has(selectedComponent) ? [selectedComponent] : [];
    const lists = new Map<OperationTargetKey, TargetOperations>();
    for (const target of [...entityTargets, ...faceTargets, ...selectedTargets]) {
      lists.set(target, targetOperations(state, target, decls, operations));
    }
    const components = new Map<ComponentKey, readonly OperationEntry[]>();
    for (const key of onFace) components.set(key, lists.get(key)?.entries ?? []);
    const selectedEntries =
      selectedTargets[0] === undefined ? [] : (lists.get(selectedTargets[0])?.entries ?? []);
    ops = {
      entity: entityTargets[0] === undefined ? [] : (lists.get(entityTargets[0])?.entries ?? []),
      components,
      selectedComponent: selectedEntries,
      access: operationAccess(state, operations, [...lists.values()]),
      targets: [...lists.keys()],
    };
    if (powerButton) entries.push({ kind: "control", id: PANEL_CONTROLS.powerButton });
    for (const entry of ops.entity) entries.push({ kind: "control", id: entry.controlId });
    if (ops.access.signIn !== undefined) {
      entries.push({ kind: "control", id: PANEL_CONTROLS.cloudSignIn });
    }
  }

  let details: EquipmentDetails | undefined;
  const detailsTabComponents = new Set<ComponentKey>();
  if (face === "front") {
    entries.push({ kind: "control", id: PANEL_CONTROLS.viewDetails });
    if (detailsOpen) details = equipmentDetails(state, equipment, decls);
  }
  if (details !== undefined) {
    if (options.consoleLink?.entity === true) {
      entries.push({ kind: "control", id: PANEL_CONTROLS.entityConsoleLink });
    }
    for (const component of details.components) {
      if (onFace.has(component.key)) continue;
      detailsTabComponents.add(component.key);
      entries.push({ kind: "component", key: component.key });
    }
    if (details.rearPanelControl) entries.push({ kind: "control", id: PANEL_CONTROLS.rearPanel });
  }

  const selectedDetails =
    selectedComponent === undefined ? undefined : componentDetails(state, selectedComponent, decls);
  if (selectedDetails !== undefined && options.copyIdentifier === true) {
    entries.push({ kind: "control", id: PANEL_CONTROLS.copyIdentifier });
  }
  if (selectedDetails !== undefined && options.consoleLink?.component === true) {
    entries.push({ kind: "control", id: PANEL_CONTROLS.componentConsoleLink });
  }
  for (const group of selectedDetails?.groupEntities ?? []) {
    entries.push({ kind: "control", id: groupControlId(group.key) });
  }
  if (selectedDetails !== undefined) {
    for (const entry of ops?.selectedComponent ?? []) {
      entries.push({ kind: "control", id: entry.controlId });
    }
  }
  entries.push({ kind: "control", id: PANEL_CONTROLS.close });

  const tabSource: PanelTabSource =
    ops === undefined
      ? { entityKey: equipment, face, entries }
      : {
          entityKey: equipment,
          face,
          entries,
          componentOperations: new Map(
            [...ops.components].map(([key, list]) => [key, list.map((e) => e.operation)]),
          ),
        };

  return {
    entityKey: equipment,
    face,
    faceContent,
    details,
    selectedComponent,
    componentDetails: selectedDetails,
    detailsTabComponents,
    operations: ops,
    powerButton,
    entityActive: activeOperationsOn(state, equipment),
    componentActive,
    tabSource,
  };
}

// ---- Operations (vm-operations Req 2, 5.2, 7.8) ----------------------------------------------

/** The fixed texts of the Operation entries. */
export const OPERATION_TEXTS = Object.freeze({
  heading: "Operations",
  notPermitted: "Not permitted by the provider",
  signInAgain: ACCOUNT_PANEL_TEXTS.reconnect,
  activeHeading: "Operations in progress",
});

/** The text that names the Cloud_Identity with which the Operations are submitted (Req 2.8). */
export function runsAsText(identityName: string): string {
  return `Operations run as ${identityName}`;
}

/** What the panel and the details read to offer Operations; built by the caller, read purely. */
export interface OperationContext {
  /** The Session's Cloud_Identity status of each Cloud_Connection. */
  readonly identities: readonly CloudIdentityStatus[];
  /**
   * The known Operation_Permission, or undefined while it is not determined; `offerOperation`
   * offers no Operation whose permission is undetermined.
   */
  permission(target: OperationTargetKey, operation: OperationName): OperationPermission | undefined;
  /** The Cloud_Connections whose latest ended Operation failed with Authentication (Req 7.8). */
  readonly authenticationFailed: ReadonlySet<ConnectionId>;
  /** The optimistic Pending states of accepted Operations; default none. */
  readonly pending?: PendingOverlay;
}

/** One Operation entry: a control when offered, a disabled entry when not permitted (Req 2.9). */
export interface OperationEntry {
  readonly target: OperationTargetKey;
  readonly operation: OperationName;
  /** The Operation name as shown. */
  readonly label: string;
  readonly status: "offered" | "not-permitted";
  readonly disruptive: boolean;
  /** The control id in the panel's tab order (`operationControlId`). */
  readonly controlId: string;
}

/** The Operation entries of one target, and whether a Cloud_Identity would offer any. */
export interface TargetOperations {
  readonly entries: readonly OperationEntry[];
  /** True where the Session holds no usable Cloud_Identity and one would offer an Operation. */
  readonly needsCloudIdentity: boolean;
}

/** The control that starts the Cloud_Sign_In of the Data_Hall's Cloud_Connection. */
export interface CloudSignInControl {
  readonly connectionId: ConnectionId;
  readonly label: string;
  readonly reason: "no-identity" | "authentication-failed";
}

/** The Cloud_Identity parts that a panel or details show with their Operations. */
export interface OperationAccess {
  /** The Cloud_Identity name, while an Operation is offered (Req 2.8). */
  readonly identityName: string | undefined;
  /** The Cloud_Sign_In control (Req 2.7, 7.8). */
  readonly signIn: CloudSignInControl | undefined;
}

/** The Operations of a panel in Interactive_Mode. */
export interface PanelOperations {
  /** The entity's Operations, on a Front_Panel; empty on a Rear_Panel. */
  readonly entity: readonly OperationEntry[];
  /** The Operations of each Component of the face. */
  readonly components: ReadonlyMap<ComponentKey, readonly OperationEntry[]>;
  /** The Operations of the selected Component where the face does not show it. */
  readonly selectedComponent: readonly OperationEntry[];
  readonly access: OperationAccess;
  /** The targets whose Operation_Permissions the panel shows, for the permission requests. */
  readonly targets: readonly OperationTargetKey[];
}

/** The control id of an Operation entry; for a Component, `componentOperationControlId`. */
export function operationControlId(target: OperationTargetKey, operation: OperationName): string {
  return componentOperationControlId(target as ComponentKey, operation);
}

/**
 * The offered and not-permitted Operations of one target, in declaration order (Req 2.3, 2.9),
 * read from the hall data with the pending overlay applied. Empty where the state lacks the target.
 */
export function targetOperations(
  state: DisplayedState,
  target: OperationTargetKey,
  decls: readonly ExtensionDeclarationPublic[],
  context: OperationContext,
): TargetOperations {
  const component = state.components.get(target as ComponentKey);
  const item = component ?? state.entities.get(target as EntityKey);
  if (item === undefined) return { entries: [], needsCloudIdentity: false };
  const targetKindFeatures = kindFeatures(decls, item.kind, component !== undefined);
  const targetFields = overlaid(item.fields, context.pending, target);
  const entity = component === undefined ? undefined : state.entities.get(component.entityKey);
  const hasCloudIdentity = identityOf(state, context)?.state === "connected";

  const entries: OperationEntry[] = [];
  let needsCloudIdentity = false;
  for (const decl of decls.flatMap((d) => d.operations)) {
    if (decl.targetKind !== item.kind) continue;
    const permission = hasCloudIdentity ? context.permission(target, decl.name) : undefined;
    const input: OfferInput = {
      decl,
      targetFields,
      capabilitySet: state.capabilitySet,
      targetKindFeatures,
      hasCloudIdentity,
      ...(entity === undefined
        ? {}
        : { entityFields: overlaid(entity.fields, context.pending, entity.key) }),
      ...(permission === undefined ? {} : { permission }),
    };
    const status = offerOperation(input);
    if (status !== "hidden") {
      entries.push({
        target,
        operation: decl.name,
        label: operationLabel(decl.name),
        status,
        disruptive: decl.disruptive,
        controlId: operationControlId(target, decl.name),
      });
    } else if (!hasCloudIdentity) {
      // `offerOperation` offers nothing before the Operation_Permission is determined.
      const withIdentity = offerOperation({
        ...input,
        hasCloudIdentity: true,
        permission: "Unknown",
      });
      if (withIdentity === "offered") needsCloudIdentity = true;
    }
  }
  return { entries, needsCloudIdentity };
}

/**
 * The Cloud_Identity name and the Cloud_Sign_In control of a panel or details that show the
 * Operations of `lists`: the name while an Operation is offered (Req 2.8); the control while none is
 * offered for want of a Cloud_Identity (Req 2.7), or after an Authentication failure on the
 * Cloud_Connection where the panel has Operations (Req 7.8). No control where the Cloud_Adapter
 * offers no Cloud_Sign_In.
 */
export function operationAccess(
  state: DisplayedState,
  context: OperationContext,
  lists: readonly TargetOperations[],
): OperationAccess {
  const status = identityOf(state, context);
  const connected = status?.state === "connected";
  const offered = lists.some((list) => list.entries.some((e) => e.status === "offered"));
  const identityName = connected && offered ? status?.identityName : undefined;
  let signIn: CloudSignInControl | undefined;
  if (status?.signIn != null) {
    const needs = !connected && lists.some((list) => list.needsCloudIdentity);
    const hasOperations = lists.some((list) => list.entries.length > 0 || list.needsCloudIdentity);
    if (needs) {
      signIn = {
        connectionId: status.connectionId,
        label:
          status.state === "expired"
            ? OPERATION_TEXTS.signInAgain
            : connectLabel(status.signIn.displayName),
        reason: "no-identity",
      };
    } else if (hasOperations && context.authenticationFailed.has(status.connectionId)) {
      signIn = {
        connectionId: status.connectionId,
        label: OPERATION_TEXTS.signInAgain,
        reason: "authentication-failed",
      };
    }
  }
  return { identityName, signIn };
}

/**
 * The Cloud_Connections whose latest ended Operation in the Session's list failed with the
 * Authentication Error_Category (Req 7.8). `operations` is in submission order, as the
 * OperationsStore keeps it; a later ended Operation on the Cloud_Connection clears the mark.
 */
export function authenticationFailedConnections(
  operations: readonly SessionOperation[],
): Set<ConnectionId> {
  const latest = new Map<ConnectionId, boolean>();
  for (const op of operations) {
    if (op.status === "Submitted" || op.status === "In_Progress") continue;
    latest.set(op.target.connectionId, op.errorCategory === "Authentication");
  }
  return new Set([...latest].filter(([, failed]) => failed).map(([id]) => id));
}

/** One active Operation as shown: its name and elapsed time (Req 5.2). */
export interface ActiveOperationText {
  readonly id: ActiveOperation["id"];
  readonly label: string;
  readonly elapsed: string;
}

/** The name and elapsed time of each active Operation at `now` (epoch milliseconds). */
export function activeOperationTexts(
  active: readonly ActiveOperation[],
  now: number,
): ActiveOperationText[] {
  return active.map((op) => ({
    id: op.id,
    label: operationLabel(op.operation),
    elapsed: elapsedText(now - op.startedAt),
  }));
}

function identityOf(
  state: DisplayedState,
  context: OperationContext,
): CloudIdentityStatus | undefined {
  const id = state.layout.connectionId;
  return context.identities.find((status) => status.connectionId === id);
}

function kindFeatures(
  decls: readonly ExtensionDeclarationPublic[],
  kind: KindName,
  isComponent: boolean,
): FeatureId[] {
  for (const decl of decls) {
    const found = isComponent
      ? decl.componentKinds.find((k) => k.name === kind)
      : decl.entityKinds.find((k) => k.name === kind);
    if (found !== undefined) return found.features;
  }
  return [];
}

/**
 * The state with the pending overlay applied to the fields of the entities and Components that it
 * names, so the Power_Indicator and the Component fields show the pending value (Req 5.1). The
 * same state where the overlay names no target in it. Pure: the hall data is not changed. The
 * Power_Button reads its displayed Power_State through this too (hall-polish Req 36.12).
 */
export function withPendingOverlay(
  state: DisplayedState,
  pending: PendingOverlay | undefined,
): DisplayedState {
  if (pending === undefined || pending.size === 0) return state;
  let entities = state.entities;
  let components = state.components;
  for (const { target } of pending.values()) {
    const component = state.components.get(target as ComponentKey);
    const entity = component === undefined ? state.entities.get(target as EntityKey) : undefined;
    if (component !== undefined) {
      if (components === state.components) components = new Map(components);
      components.set(component.key, {
        ...component,
        fields: overlaid(component.fields, pending, target),
      });
    } else if (entity !== undefined) {
      if (entities === state.entities) entities = new Map(entities);
      entities.set(entity.key, { ...entity, fields: overlaid(entity.fields, pending, target) });
    }
  }
  if (entities === state.entities && components === state.components) return state;
  return { ...state, entities, components };
}

function overlaid(
  fields: FieldValues,
  pending: PendingOverlay | undefined,
  target: OperationTargetKey,
): FieldValues {
  const extra = pending === undefined ? undefined : pendingFieldsOf(pending, target);
  return extra === undefined ? fields : { ...fields, ...extra };
}

/**
 * The drawn Links that end at a Component of the panel, for `panelTabOrder`. `isDrawn` tells which
 * Links the Hall_Renderer draws; the others take no place in the tab order (Req 9.14).
 */
export function panelLinks(
  state: DisplayedState,
  source: PanelTabSource,
  isDrawn: (key: LinkKey) => boolean,
): Link[] {
  const links = new Map<LinkKey, Link>();
  for (const entry of source.entries) {
    if (entry.kind !== "component") continue;
    for (const key of state.linksByComponent.get(entry.key) ?? []) {
      if (links.has(key) || !isDrawn(key)) continue;
      const link = state.links.get(key);
      if (link !== undefined) links.set(key, link);
    }
  }
  return [...links.values()];
}

/** The tab order of the panel: its entries with the drawn Links after their Components. */
export function panelOrder(
  state: DisplayedState,
  model: InteractivePanelModel,
  isDrawn: (key: LinkKey) => boolean,
): PanelEntryFocus[] {
  return panelTabOrder(model.tabSource, panelLinks(state, model.tabSource, isDrawn));
}

/** A DOM-safe identifier of one entry of the panel's tab order, unique within the panel. */
export function focusEntryId(target: PanelEntryFocus): string {
  switch (target.kind) {
    case "component":
      return `c:${target.key}`;
    case "link":
      return `l:${target.after}:${target.key}`;
    case "control":
      return `k:${target.id}`;
  }
}

/** The Selected_Item when it is a Component of the Equipment item's entity. */
function selectedComponentOf(
  state: DisplayedState,
  selection: Selection,
  equipment: EntityKey,
): ComponentKey | undefined {
  if (selection.kind !== "item") return undefined;
  const component = state.components.get(selection.key as ComponentKey);
  return component?.entityKey === equipment ? component.key : undefined;
}
