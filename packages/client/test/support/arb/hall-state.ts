// fast-check arbitraries for the Layout and state of one Data_Hall and for the displayed state
// built from it (hall-view tasks.md, task 3.3; design.md, Testing Strategy).
//
// Generation goes through a `HallModel`: the Availability_Zones, entities, Components, Links,
// pair relationships, and group memberships of one Data_Hall, by provider identifier, without a
// Layout. `buildLayoutAndState` maps a model to the `LayoutAndState` that the backend would serve
// for it, deterministically, so the state-sequence arbitrary (`state-sequence.ts`) can change a
// model a little and rebuild it:
//
// - Layout: one group of Rows per Availability_Zone, in zone order, then one group of Rows without
//   an Availability_Zone. Within a group, the Rack_Kinds come in declaration order, and the
//   Equipment of each Rack_Kind is packed in model order into Racks of the Rack_Kind's slot count,
//   with a free Rack_Slot before an item whose `gap` is 1 where it fits. The Racks of a group fill
//   Rows of at most `racksPerRow` Racks (at most 20). So each Equipment item lies within its
//   Rack's slots, no two overlap, and a Row of a zone holds Host_Racks and VM_Racks side by side.
// - Health: an item's Health_State follows its `status` Health_Signal (ok, warning, fault, or no
//   signal for Unknown). An Equipment item takes the most severe of its entity and of the
//   Components whose kind counts toward the Equipment, a Rack the most severe of its Equipment, a
//   Row of its Racks, and the Data_Hall of its Rows; each non-Healthy entry records its reason.
//   Every Row, Rack, placement, entity, Component, and Link has exactly one Health_State entry.
// - References resolve: every Component's entity, every Link's endpoints, both ends of each pair
//   relationship, and every group entity are in the state. A Hosting_Association relates a VM to
//   a Host of the same Availability_Zone.
//
// The dangling variant (`dangling: true`) adds at least one reference that does not resolve: a
// Component of a missing entity, a Link to a missing Component, a pair relationship with a
// missing end, a membership in a missing group entity, or the placement of a missing entity in a
// Row of its own. `danglingReferences` lists the references of a state that do not resolve.
import {
  type AssociationRel,
  CHANGE_EVENTS_FEATURE,
  type CloudConnectionStatus,
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type EquipmentPlacement,
  type FeatureId,
  type FieldValue,
  type FieldValues,
  type HallHealth,
  type HealthEntry,
  type HealthRuleId,
  type HealthState,
  type ItemKey,
  type KindName,
  type LayoutAndState,
  type Link,
  type LinkKey,
  type Rack,
  type RackId,
  type Row,
  type RowId,
  SEVERITY_ORDER,
  STATUS_SIGNAL,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { type DisplayedState, fromLayoutAndState } from "../../../src/state/displayed-state.js";
import type {
  EntityKindInfo,
  EquipmentKindInfo,
  FieldTypeInfo,
  PublicDeclarationSet,
} from "./declarations.js";

// ---------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------

/** The size parameters of the hall-state arbitraries; small by default so properties stay fast. */
export interface HallStateOptions {
  /** The most Availability_Zones, at least 1; default 2. */
  readonly maxZones?: number;
  /** The most entities of each entity kind; default 3. */
  readonly maxPerKind?: number;
  /** The most Components of each Component_Kind on one entity; default 2. */
  readonly maxComponentsPerEntity?: number;
  /** The most Links of each Link_Kind; default 3. */
  readonly maxLinksPerKind?: number;
  /** The most Racks in one Row, 1 to 20; default 4. */
  readonly maxRacksPerRow?: number;
  /** The most Rack_Slots of a Rack, up to 48; a Rack_Kind always fits its tallest Equipment; default 6. */
  readonly maxSlotCount?: number;
  /** Whether the state holds at least one reference that does not resolve; default false. */
  readonly dangling?: boolean;
}

interface ResolvedOptions {
  maxZones: number;
  maxPerKind: number;
  maxComponentsPerEntity: number;
  maxLinksPerKind: number;
  maxRacksPerRow: number;
  maxSlotCount: number;
  dangling: boolean;
}

/** The Racks_Per_Row limit that the generated Layouts never exceed. */
export const MAX_RACKS_PER_ROW = 20;

function resolveOptions(options: HallStateOptions): ResolvedOptions {
  return {
    maxZones: Math.max(1, options.maxZones ?? 2),
    maxPerKind: options.maxPerKind ?? 3,
    maxComponentsPerEntity: options.maxComponentsPerEntity ?? 2,
    maxLinksPerKind: options.maxLinksPerKind ?? 3,
    maxRacksPerRow: Math.min(MAX_RACKS_PER_ROW, Math.max(1, options.maxRacksPerRow ?? 4)),
    maxSlotCount: Math.min(48, options.maxSlotCount ?? 6),
    dangling: options.dangling ?? false,
  };
}

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

/** An item's `status` Health_Signal, or `none` for an item that reports none (Unknown). */
export type ItemStatus = "ok" | "warning" | "fault" | "none";

const STATUSES: readonly ItemStatus[] = ["ok", "warning", "fault", "none"];

export interface ModelEntity {
  providerId: string;
  kind: KindName;
  /** For an entity with Equipment: its Availability_Zone, or "none". Absent for one without. */
  zone?: string;
  fields: FieldValues;
  status: ItemStatus;
  /** 1 leaves a free Rack_Slot before the Equipment item where it fits; 0 packs it tight. */
  gap: number;
}

export interface ModelComponent {
  providerId: string;
  kind: KindName;
  /** The provider identifier of the entity that the Component belongs to. */
  entity: string;
  fields: FieldValues;
  status: ItemStatus;
}

export interface ModelLink {
  providerId: string;
  kind: KindName;
  endpoints: [string, string];
  fields: FieldValues;
  status: ItemStatus;
}

/** One pair relationship, holder first, by provider identifier. */
export interface ModelPair {
  kind: KindName;
  holder: string;
  other: string;
}

/** One membership of an item in a group entity, by provider identifier. */
export interface ModelMembership {
  member: string;
  group: string;
}

/** One Data_Hall without its Layout. Provider identifiers are unique across all items. */
export interface HallModel {
  connectionId: ConnectionId;
  regionName: string;
  zones: string[];
  entities: ModelEntity[];
  components: ModelComponent[];
  links: ModelLink[];
  pairs: ModelPair[];
  memberships: ModelMembership[];
  /** The slot count of each Rack_Kind, at least the height of its tallest Equipment_Kind. */
  slotCounts: Record<string, number>;
  racksPerRow: number;
  capabilitySet: FeatureId[];
  connectionStatus: CloudConnectionStatus;
  /** The epoch ms that the Health_Signals carry as their receipt time. */
  now: number;
  /** The number of the next provider identifier. */
  nextId: number;
}

export const CONNECTION_ID = "conn-1" as ConnectionId;
export const REGION_NAME = "region-1";

/** The key of an item of the model: `${connectionId}:${providerId}` (no `%` or `:` to encode). */
export function keyOf<K extends ItemKey>(model: HallModel, providerId: string): K {
  return `${model.connectionId}:${providerId}` as K;
}

/** The identifier of the model's Data_Hall. */
export function dataHallIdOf(model: HallModel): DataHallId {
  return `${model.connectionId}:${model.regionName}` as DataHallId;
}

// ---------------------------------------------------------------------------------------------
// Generating a model
// ---------------------------------------------------------------------------------------------

/** One draw of `fc.gen()`, which the generators below take. */
export type Gen = fc.GeneratorValue;

/** One element of a non-empty list, drawn uniformly. */
export function pick<T>(g: Gen, list: readonly T[]): T {
  const value = list[g(fc.nat, { max: list.length - 1 })];
  if (value === undefined) {
    throw new Error("pick from an empty list");
  }
  return value;
}

function fieldValue(g: Gen, info: FieldTypeInfo): FieldValue {
  switch (info.valueType) {
    case "string":
      return `v${g(fc.nat, { max: 9 })}`;
    case "number":
      return g(fc.integer, { min: -5, max: 100 });
    case "boolean":
      return g(fc.boolean);
    case "string-list":
      return g(fc.array, fc.constantFrom("a", "b", "c"), { maxLength: 2 });
    case "number-list":
      return g(fc.array, fc.nat({ max: 9 }), { maxLength: 2 });
    case "boolean-list":
      return g(fc.array, fc.boolean(), { maxLength: 2 });
  }
}

/** The declared fields of a new item of the kind; the Compute_Extension's kinds as their types give. */
export function genFields(g: Gen, kind: KindName, fields: readonly FieldTypeInfo[]): FieldValues {
  if (kind === COMPUTE_KINDS.vm) {
    const result: FieldValues = {
      powerState: g(fc.constantFrom, "Running", "Stopped", "Suspended", "Pending", "Unknown"),
      vcpuCount: g(fc.integer, { min: 1, max: 8 }),
      memoryBytes: g(fc.integer, { min: 1, max: 16 }) * 1_073_741_824,
      ipAddresses: g(fc.array, fc.constantFrom("10.0.0.1", "10.0.0.2", "10.0.1.7"), {
        maxLength: 2,
      }),
      lastPowerChange: g(fc.integer, { min: 0, max: 1_000_000 }),
    };
    if (g(fc.boolean)) {
      result.canSuspend = g(fc.boolean);
    }
    return result;
  }
  if (kind === COMPUTE_KINDS.host) {
    const result: FieldValues = {};
    if (g(fc.boolean)) {
      result.maintenanceMode = g(fc.boolean);
    }
    if (g(fc.boolean)) {
      result.cpuUtilization = g(fc.integer, { min: 0, max: 100 });
      result.memoryUtilization = g(fc.integer, { min: 0, max: 100 });
    }
    return result;
  }
  const result: FieldValues = {};
  for (const info of fields) {
    // A field may be unreported.
    if (g(fc.nat, { max: 3 }) > 0) {
      result[info.name] = fieldValue(g, info);
    }
  }
  return result;
}

export function genStatus(g: Gen): ItemStatus {
  return g(fc.constantFrom, ...STATUSES);
}

/** A new provider identifier of the model, with a prefix for its category. */
export function newProviderId(model: HallModel, prefix: "e" | "c" | "l"): string {
  const id = `${prefix}${model.nextId}`;
  model.nextId += 1;
  return id;
}

/** Adds a new entity of the kind to the model and returns it. */
export function addEntity(
  g: Gen,
  set: PublicDeclarationSet,
  model: HallModel,
  kind: EntityKindInfo,
): ModelEntity {
  const equipment = equipmentOfEntityKind(set, kind.name);
  const entity: ModelEntity = {
    providerId: newProviderId(model, "e"),
    kind: kind.name,
    fields: genFields(g, kind.name, kind.fields),
    status: genStatus(g),
    gap: g(fc.nat, { max: 1 }),
  };
  if (equipment !== undefined) {
    entity.zone = equipment.zoned ? pick(g, model.zones) : "none";
  }
  model.entities.push(entity);
  return entity;
}

/** Adds a new Component of the kind on the entity to the model and returns it. */
export function addComponent(
  g: Gen,
  set: PublicDeclarationSet,
  model: HallModel,
  kindName: KindName,
  entity: string,
): ModelComponent {
  const info = set.structure.componentKinds.find((ck) => ck.name === kindName);
  const component: ModelComponent = {
    providerId: newProviderId(model, "c"),
    kind: kindName,
    entity,
    fields: genFields(g, kindName, info?.fields ?? []),
    status: genStatus(g),
  };
  model.components.push(component);
  return component;
}

/** Adds a new Link of the kind between two different Components where two exist. */
export function addLink(
  g: Gen,
  set: PublicDeclarationSet,
  model: HallModel,
  kindName: KindName,
): ModelLink | undefined {
  const info = set.structure.linkKinds.find((lk) => lk.name === kindName);
  const pool = model.components.filter((c) => info?.componentKinds.includes(c.kind) === true);
  if (pool.length < 2) {
    return undefined;
  }
  const from = g(fc.nat, { max: pool.length - 1 });
  const offset = g(fc.integer, { min: 1, max: pool.length - 1 });
  const a = pool[from];
  const b = pool[(from + offset) % pool.length];
  if (a === undefined || b === undefined) {
    return undefined;
  }
  const link: ModelLink = {
    providerId: newProviderId(model, "l"),
    kind: kindName,
    endpoints: [a.providerId, b.providerId],
    fields: genFields(g, kindName, info?.fields ?? []),
    status: genStatus(g),
  };
  model.links.push(link);
  return link;
}

/** The Equipment_Kind that represents the entities of an entity kind, if any. */
export function equipmentOfEntityKind(
  set: PublicDeclarationSet,
  entityKind: KindName,
): EquipmentKindInfo | undefined {
  return set.structure.equipmentKinds.find((eq) => eq.entityKind === entityKind);
}

/** The provider identifiers of the model's items of the given kinds, an Equipment_Kind standing for its entities. */
export function itemsOfKinds(
  set: PublicDeclarationSet,
  model: HallModel,
  kinds: readonly KindName[],
): string[] {
  const entityKinds = new Set(
    set.structure.equipmentKinds.filter((eq) => kinds.includes(eq.name)).map((eq) => eq.entityKind),
  );
  return [
    ...model.entities.filter((e) => entityKinds.has(e.kind)).map((e) => e.providerId),
    ...model.components.filter((c) => kinds.includes(c.kind)).map((c) => c.providerId),
    ...model.links.filter((l) => kinds.includes(l.kind)).map((l) => l.providerId),
  ];
}

/** The Hosts of the model in the zone of a VM, by provider identifier. */
export function hostsInZoneOf(model: HallModel, vm: ModelEntity): string[] {
  return model.entities
    .filter((e) => e.kind === COMPUTE_KINDS.host && e.zone === vm.zone)
    .map((e) => e.providerId);
}

/** Draws the Hosting_Association of one VM: one Host of its zone, or none. */
export function genHosting(g: Gen, model: HallModel, vm: ModelEntity): void {
  const hosts = hostsInZoneOf(model, vm);
  const choice = g(fc.nat, { max: hosts.length });
  const host = hosts[choice];
  if (host !== undefined) {
    model.pairs.push({
      kind: COMPUTE_KINDS.hostingAssociation,
      holder: vm.providerId,
      other: host,
    });
  }
}

/** Draws the relationships of one holder under a pair Association_Kind other than the Hosting_Association. */
export function genPairsOf(
  g: Gen,
  set: PublicDeclarationSet,
  model: HallModel,
  kindName: KindName,
  holder: string,
): void {
  const info = set.structure.pairKinds.find((pk) => pk.name === kindName);
  if (info === undefined) {
    return;
  }
  const others = itemsOfKinds(set, model, info.otherEndKinds).filter((pid) => pid !== holder);
  if (others.length === 0) {
    return;
  }
  const count = g(fc.nat, { max: info.atMostOneOtherEnd ? 1 : 2 });
  for (let i = 0; i < count; i += 1) {
    const other = pick(g, others);
    if (!model.pairs.some((p) => p.kind === kindName && p.holder === holder && p.other === other)) {
      model.pairs.push({ kind: kindName, holder, other });
    }
  }
}

export function genConnectionStatus(g: Gen, now: number): CloudConnectionStatus {
  const unavailable = g(fc.nat, { max: 4 }) === 0;
  return {
    lastSuccessfulRefresh: g(fc.boolean) ? now - g(fc.nat, { max: 120_000 }) : null,
    refreshInterval: g(fc.constantFrom, 5_000, 30_000, 300_000),
    readRequestsFailing: g(fc.nat, { max: 3 }) === 0,
    unavailable,
    ...(unavailable ? { unavailableError: "Authentication failed for secret cred-ref" } : {}),
  };
}

/** Every Capability_Set feature that a Data_Hall of the set may hold, `change-events` first. */
export function allFeatures(set: PublicDeclarationSet): FeatureId[] {
  return [CHANGE_EVENTS_FEATURE, ...set.structure.features];
}

/** Draws a new model of one Data_Hall over the declaration set. */
export function genHallModel(
  g: Gen,
  set: PublicDeclarationSet,
  options: HallStateOptions = {},
): HallModel {
  const o = resolveOptions(options);
  const now = 1_700_000_000_000 + g(fc.nat, { max: 1_000_000 });
  const zoneCount = g(fc.integer, { min: 1, max: o.maxZones });
  const model: HallModel = {
    connectionId: CONNECTION_ID,
    regionName: REGION_NAME,
    zones: Array.from({ length: zoneCount }, (_, i) => `az-${i + 1}`),
    entities: [],
    components: [],
    links: [],
    pairs: [],
    memberships: [],
    slotCounts: {},
    racksPerRow: g(fc.integer, { min: 1, max: o.maxRacksPerRow }),
    capabilitySet: [],
    connectionStatus: genConnectionStatus(g, now),
    now,
    nextId: 1,
  };

  for (const rack of set.structure.rackKinds) {
    const tallest = Math.max(
      1,
      ...set.structure.equipmentKinds
        .filter((eq) => eq.rackKind === rack.name)
        .map((eq) => eq.height),
    );
    model.slotCounts[rack.name] = g(fc.integer, {
      min: tallest,
      max: Math.max(tallest, o.maxSlotCount),
    });
  }

  // About one Data_Hall in four holds no Host and no VM.
  const withoutCompute = g(fc.nat, { max: 3 }) === 0;
  for (const kind of set.structure.entityKinds) {
    const isCompute = kind.name === COMPUTE_KINDS.host || kind.name === COMPUTE_KINDS.vm;
    const count = isCompute && withoutCompute ? 0 : g(fc.nat, { max: o.maxPerKind });
    for (let i = 0; i < count; i += 1) {
      addEntity(g, set, model, kind);
    }
  }

  for (const ck of set.structure.componentKinds) {
    const owners = model.entities.filter((e) => {
      const eq = equipmentOfEntityKind(set, e.kind);
      return eq !== undefined && ck.equipmentKinds.includes(eq.name);
    });
    for (const owner of owners) {
      const count = g(fc.nat, { max: o.maxComponentsPerEntity });
      for (let i = 0; i < count; i += 1) {
        addComponent(g, set, model, ck.name, owner.providerId);
      }
    }
  }

  for (const lk of set.structure.linkKinds) {
    const count = g(fc.nat, { max: o.maxLinksPerKind });
    for (let i = 0; i < count; i += 1) {
      addLink(g, set, model, lk.name);
    }
  }

  for (const vm of model.entities.filter((e) => e.kind === COMPUTE_KINDS.vm)) {
    genHosting(g, model, vm);
  }
  for (const pk of set.structure.pairKinds) {
    if (pk.name === COMPUTE_KINDS.hostingAssociation) {
      continue;
    }
    for (const holder of itemsOfKinds(set, model, pk.holderKinds)) {
      genPairsOf(g, set, model, pk.name, holder);
    }
  }

  for (const mk of set.structure.membershipKinds) {
    const groups = model.entities.filter((e) => e.kind === mk.groupEntityKind);
    for (const member of itemsOfKinds(set, model, mk.memberKinds)) {
      for (const group of groups) {
        if (g(fc.boolean)) {
          model.memberships.push({ member, group: group.providerId });
        }
      }
    }
  }

  model.capabilitySet = allFeatures(set).filter(() => g(fc.boolean));
  return model;
}

// ---------------------------------------------------------------------------------------------
// Building the Layout and state of a model
// ---------------------------------------------------------------------------------------------

const RULE_OF_STATUS: Record<Exclude<ItemStatus, "ok">, HealthRuleId> = {
  warning: "status-warning" as HealthRuleId,
  fault: "status-fault" as HealthRuleId,
  none: "no-signal" as HealthRuleId,
};

const STATE_OF_STATUS: Record<Exclude<ItemStatus, "ok">, Exclude<HealthState, "Healthy">> = {
  warning: "Degraded",
  fault: "Critical",
  none: "Unknown",
};

function itemHealth(key: ItemKey, status: ItemStatus): HealthEntry {
  if (status === "ok") {
    return { state: "Healthy" };
  }
  return {
    state: STATE_OF_STATUS[status],
    reason: {
      rule: RULE_OF_STATUS[status],
      inputs: status === "none" ? [] : [{ itemKey: key, signal: STATUS_SIGNAL, value: status }],
    },
  };
}

function severity(state: HealthState): number {
  return SEVERITY_ORDER.indexOf(state);
}

/** The most severe of the entries, with the key that determined it; Healthy for none. */
function aggregate(
  entries: readonly { key: ItemKey | RackId | RowId; health: HealthEntry }[],
): HealthEntry {
  let worst: { key: ItemKey | RackId | RowId; health: HealthEntry } | undefined;
  for (const entry of entries) {
    if (worst === undefined || severity(entry.health.state) < severity(worst.health.state)) {
      worst = entry;
    }
  }
  if (worst === undefined || worst.health.state === "Healthy") {
    return { state: "Healthy" };
  }
  return { state: worst.health.state, reason: { inputs: [], determinedBy: worst.key } };
}

function signalsOf(status: ItemStatus, now: number) {
  return status === "none" ? [] : [{ name: STATUS_SIGNAL, value: status, reportedAt: now }];
}

function groupsOf(model: HallModel, member: string): EntityKey[] {
  const groups: EntityKey[] = [];
  for (const membership of model.memberships) {
    const key = keyOf<EntityKey>(model, membership.group);
    if (membership.member === member && !groups.includes(key)) {
      groups.push(key);
    }
  }
  return groups;
}

/** The Layout and state that the backend would serve for the model. Pure and deterministic. */
export function buildLayoutAndState(set: PublicDeclarationSet, model: HallModel): LayoutAndState {
  const entityKey = (pid: string) => keyOf<EntityKey>(model, pid);
  const componentKey = (pid: string) => keyOf<ComponentKey>(model, pid);
  const linkKey = (pid: string) => keyOf<LinkKey>(model, pid);

  // Records.
  const entities: WireEntity[] = model.entities.map((e) => {
    const groups = groupsOf(model, e.providerId);
    return {
      key: entityKey(e.providerId),
      providerId: e.providerId,
      kind: e.kind,
      name: `${e.kind.toLowerCase()}-${e.providerId}`,
      region: model.regionName,
      ...(e.zone !== undefined ? { availabilityZone: e.zone } : {}),
      healthSignals: signalsOf(e.status, model.now),
      fields: e.fields,
      ...(groups.length > 0 ? { groupEntities: groups } : {}),
    };
  });
  const faceOf = new Map(set.structure.componentKinds.map((ck) => [ck.name, ck.panelFace]));
  const components: WireComponent[] = model.components.map((c) => ({
    key: componentKey(c.providerId),
    providerId: c.providerId,
    kind: c.kind,
    name: `${c.kind.toLowerCase()}-${c.providerId}`,
    entityKey: entityKey(c.entity),
    panelFace: faceOf.get(c.kind) ?? "rear",
    healthSignals: signalsOf(c.status, model.now),
    fields: c.fields,
    groupEntities: groupsOf(model, c.providerId),
  }));
  const links: Link[] = model.links.map((l) => {
    const groups = groupsOf(model, l.providerId);
    return {
      key: linkKey(l.providerId),
      providerId: l.providerId,
      kind: l.kind,
      endpoints: [componentKey(l.endpoints[0]), componentKey(l.endpoints[1])],
      healthSignals: signalsOf(l.status, model.now),
      fields: l.fields,
      ...(groups.length > 0 ? { groupEntities: groups } : {}),
    };
  });

  // Item keys by provider identifier, for the relationships.
  const itemKey = new Map<string, ItemKey>();
  for (const e of entities) itemKey.set(e.providerId, e.key);
  for (const c of components) itemKey.set(c.providerId, c.key);
  for (const l of links) itemKey.set(l.providerId, l.key);
  const associations: AssociationRel[] = [];
  for (const pair of model.pairs) {
    const holder = itemKey.get(pair.holder);
    const other = itemKey.get(pair.other);
    if (holder !== undefined && other !== undefined) {
      associations.push({ associationKind: pair.kind, keys: [holder, other] });
    }
  }

  // Item health.
  const items: Record<ItemKey, HealthEntry> = {};
  for (const e of model.entities)
    items[entityKey(e.providerId)] = itemHealth(entityKey(e.providerId), e.status);
  for (const c of model.components) {
    items[componentKey(c.providerId)] = itemHealth(componentKey(c.providerId), c.status);
  }
  for (const l of model.links)
    items[linkKey(l.providerId)] = itemHealth(linkKey(l.providerId), l.status);

  // Equipment health: the entity and its counted Components.
  const counts = new Map(
    set.structure.componentKinds.map((ck) => [ck.name, ck.countsTowardEquipment]),
  );
  const equipmentHealth = (e: ModelEntity): HealthEntry =>
    aggregate([
      {
        key: entityKey(e.providerId),
        health: items[entityKey(e.providerId)] ?? { state: "Healthy" },
      },
      ...model.components
        .filter((c) => c.entity === e.providerId && counts.get(c.kind) === true)
        .map((c) => ({
          key: componentKey(c.providerId) as ItemKey,
          health: items[componentKey(c.providerId)] ?? { state: "Healthy" },
        })),
    ]);

  // Layout.
  const health: HallHealth = {
    dataHall: { state: "Healthy" },
    rows: {},
    racks: {},
    equipment: {},
    items,
  };
  const rows: Row[] = [];
  const groups: (string | null)[] = [...model.zones, null];
  for (const zone of groups) {
    const label = zone ?? "none";
    const racks: Rack[] = [];
    for (const rackKind of set.structure.rackKinds) {
      const slotCount = model.slotCounts[rackKind.name] ?? 1;
      const members = model.entities.filter((e) => {
        const eq = equipmentOfEntityKind(set, e.kind);
        const entityZone = e.zone === "none" ? null : (e.zone ?? null);
        return eq?.rackKind === rackKind.name && e.zone !== undefined && entityZone === zone;
      });
      let rack: Rack | undefined;
      let cursor = 1;
      for (const e of members) {
        const eq = equipmentOfEntityKind(set, e.kind);
        const height = eq?.height ?? 1;
        if (rack === undefined || cursor + height - 1 > slotCount) {
          rack = {
            id: `rack-${label}-${rackKind.name}-${racks.length + 1}` as RackId,
            position: 0,
            rackKind: rackKind.name,
            slotCount,
            placements: [],
          };
          racks.push(rack);
          cursor = 1;
        }
        const withGap = cursor + e.gap;
        const firstSlot = withGap + height - 1 <= slotCount ? withGap : cursor;
        const placement: EquipmentPlacement = {
          entityKey: entityKey(e.providerId),
          equipmentKind: eq?.name ?? ("?" as KindName),
          firstSlot,
          slotSpan: height,
        };
        rack.placements.push(placement);
        health.equipment[placement.entityKey] = equipmentHealth(e);
        cursor = firstSlot + height;
      }
    }
    for (let start = 0; start < racks.length; start += model.racksPerRow) {
      const rowRacks = racks.slice(start, start + model.racksPerRow);
      const row: Row = {
        id: `row-${label}-${start / model.racksPerRow + 1}` as RowId,
        position: rows.length + 1,
        availabilityZone: zone,
        racks: rowRacks.map((rack, index) => ({ ...rack, position: index + 1 })),
      };
      for (const rack of row.racks) {
        health.racks[rack.id] = aggregate(
          rack.placements.map((p) => ({
            key: p.entityKey,
            health: health.equipment[p.entityKey] ?? { state: "Healthy" },
          })),
        );
      }
      health.rows[row.id] = aggregate(
        row.racks.map((rack) => ({
          key: rack.id,
          health: health.racks[rack.id] ?? { state: "Healthy" },
        })),
      );
      rows.push(row);
    }
  }
  health.dataHall = aggregate(
    rows.map((row) => ({ key: row.id, health: health.rows[row.id] ?? { state: "Healthy" } })),
  );

  return {
    racksPerRow: model.racksPerRow,
    dataHall: {
      id: dataHallIdOf(model),
      connectionId: model.connectionId,
      regionName: model.regionName,
      rows,
    },
    entities,
    components,
    links,
    associations,
    health,
    capabilitySet: [...model.capabilitySet],
    connectionStatus: { ...model.connectionStatus },
    operations: [],
  };
}

// ---------------------------------------------------------------------------------------------
// Dangling references
// ---------------------------------------------------------------------------------------------

/** The kinds of reference that the dangling variant leaves unresolved. */
export type DanglingKind =
  | "component-entity"
  | "link-endpoint"
  | "association-end"
  | "group-entity"
  | "placement-entity";

const DANGLING_KINDS: readonly DanglingKind[] = [
  "component-entity",
  "link-endpoint",
  "association-end",
  "group-entity",
  "placement-entity",
];

/** One reference of a state that does not resolve. */
export interface DanglingReference {
  readonly kind: DanglingKind;
  /** The record that holds the reference: an item key, or the Rack of a placement. */
  readonly from: string;
  /** The key that does not resolve. */
  readonly to: string;
}

/** Every reference of the state that does not resolve within it. */
export function danglingReferences(state: LayoutAndState): DanglingReference[] {
  const entityKeys = new Set<string>(state.entities.map((e) => e.key));
  const componentKeys = new Set<string>(state.components.map((c) => c.key));
  const itemKeys = new Set<string>([
    ...entityKeys,
    ...componentKeys,
    ...state.links.map((l) => l.key),
  ]);
  const found: DanglingReference[] = [];
  for (const c of state.components) {
    if (!entityKeys.has(c.entityKey)) {
      found.push({ kind: "component-entity", from: c.key, to: c.entityKey });
    }
  }
  for (const l of state.links) {
    for (const end of l.endpoints) {
      if (!componentKeys.has(end)) {
        found.push({ kind: "link-endpoint", from: l.key, to: end });
      }
    }
  }
  for (const rel of state.associations) {
    for (const end of rel.keys) {
      if (!itemKeys.has(end)) {
        found.push({ kind: "association-end", from: `${rel.associationKind}`, to: end });
      }
    }
  }
  const members: { key: string; groupEntities?: readonly EntityKey[] | undefined }[] = [
    ...state.entities,
    ...state.components,
    ...state.links,
  ];
  for (const member of members) {
    for (const group of member.groupEntities ?? []) {
      if (!entityKeys.has(group)) {
        found.push({ kind: "group-entity", from: member.key, to: group });
      }
    }
  }
  for (const row of state.dataHall.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        if (!entityKeys.has(placement.entityKey)) {
          found.push({ kind: "placement-entity", from: rack.id, to: placement.entityKey });
        }
      }
    }
  }
  return found;
}

/** Adds one unresolved reference of the kind to the state where the declarations allow it. */
function injectDangling(
  g: Gen,
  set: PublicDeclarationSet,
  state: LayoutAndState,
  kind: DanglingKind,
  serial: number,
): boolean {
  const prefix = `${state.dataHall.connectionId}:missing-${serial}`;
  const healthy: HealthEntry = { state: "Healthy" };
  switch (kind) {
    case "component-entity": {
      const ck = set.structure.componentKinds[0];
      if (ck === undefined) return false;
      const key = `${prefix}-c` as ComponentKey;
      state.components.push({
        key,
        providerId: `missing-${serial}-c`,
        kind: ck.name,
        name: `orphan-${serial}`,
        entityKey: `${prefix}-e` as EntityKey,
        panelFace: ck.panelFace,
        healthSignals: [],
        fields: {},
        groupEntities: [],
      });
      state.health.items[key] = healthy;
      return true;
    }
    case "link-endpoint": {
      const lk = set.structure.linkKinds[0];
      if (lk === undefined) return false;
      const key = `${prefix}-l` as LinkKey;
      const existing = state.components[0]?.key ?? (`${prefix}-c1` as ComponentKey);
      state.links.push({
        key,
        providerId: `missing-${serial}-l`,
        kind: lk.name,
        endpoints: [existing, `${prefix}-c2` as ComponentKey],
        healthSignals: [],
        fields: {},
      });
      state.health.items[key] = healthy;
      return true;
    }
    case "association-end": {
      const vm = state.entities.find((e) => e.kind === COMPUTE_KINDS.vm);
      const missingHost = `${prefix}-host` as EntityKey;
      state.associations.push({
        associationKind: COMPUTE_KINDS.hostingAssociation,
        keys: [
          vm !== undefined && g(fc.boolean) ? vm.key : (`${prefix}-vm` as EntityKey),
          missingHost,
        ],
      });
      return true;
    }
    case "group-entity": {
      const mk = set.structure.membershipKinds[0];
      const member = state.components[0];
      if (mk === undefined || member === undefined) return false;
      member.groupEntities = [...member.groupEntities, `${prefix}-group` as EntityKey];
      return true;
    }
    case "placement-entity": {
      const eq = pick(g, set.structure.equipmentKinds);
      const entityKey = `${prefix}-e` as EntityKey;
      const rackId = `rack-missing-${serial}` as RackId;
      const rowId = `row-missing-${serial}` as RowId;
      state.dataHall.rows.push({
        id: rowId,
        position: state.dataHall.rows.length + 1,
        availabilityZone: null,
        racks: [
          {
            id: rackId,
            position: 1,
            rackKind: eq.rackKind,
            slotCount: eq.height,
            placements: [{ entityKey, equipmentKind: eq.name, firstSlot: 1, slotSpan: eq.height }],
          },
        ],
      });
      state.health.rows[rowId] = healthy;
      state.health.racks[rackId] = healthy;
      state.health.equipment[entityKey] = healthy;
      return true;
    }
  }
}

/** Adds one to three unresolved references to a freshly built state (which it changes). */
export function genDangling(g: Gen, set: PublicDeclarationSet, state: LayoutAndState): void {
  const chosen = DANGLING_KINDS.filter(() => g(fc.boolean));
  let injected = 0;
  for (const [serial, kind] of chosen.entries()) {
    if (injectDangling(g, set, state, kind, serial)) {
      injected += 1;
    }
  }
  if (injected === 0) {
    // The Hosting_Association is always declared, so this one always applies.
    injectDangling(g, set, state, "association-end", chosen.length);
  }
}

// ---------------------------------------------------------------------------------------------
// The arbitraries
// ---------------------------------------------------------------------------------------------

/** Draws the Layout and state of one Data_Hall over the set, dangling where the options ask. */
export function genLayoutAndState(
  g: Gen,
  set: PublicDeclarationSet,
  options: HallStateOptions = {},
): LayoutAndState {
  const state = buildLayoutAndState(set, genHallModel(g, set, options));
  if (options.dangling === true) {
    genDangling(g, set, state);
  }
  return state;
}

/**
 * The Layout and state of one Data_Hall over the declaration set: every reference resolves, or,
 * with `dangling: true`, at least one does not.
 */
export function arbLayoutAndState(
  set: PublicDeclarationSet,
  options: HallStateOptions = {},
): fc.Arbitrary<LayoutAndState> {
  return fc.gen().map((g) => genLayoutAndState(g, set, options));
}

/** The displayed state built by `fromLayoutAndState` from `arbLayoutAndState`. */
export function arbDisplayedState(
  set: PublicDeclarationSet,
  options: HallStateOptions = {},
): fc.Arbitrary<DisplayedState> {
  return arbLayoutAndState(set, options).map(fromLayoutAndState);
}
