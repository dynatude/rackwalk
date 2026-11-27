// fast-check arbitrary for Change_Event sequences (tasks.md, task 9.5), used by the State_Sync
// properties (tasks 9.6 to 9.9: Properties 25 to 28).
//
// `arbChangeEventSequence` draws one Cloud_Connection's normalized Inventory from `arbInventory`
// (one connection, the fixture registry by default, so every kind exists), then derives a sequence
// of Inventory mutations from it. Each mutation changes the model: a values change of an entity, an
// added entity, a removed entity or Component (with the cascade of Requirement 5, criterion 7), or a
// change of a pair Association_Kind relationship (an added, removed, or retargeted relationship on a
// holder's `pairAssociations`, the Hosting_Association of a VM among them, and relationships whose
// two ends lie in different Data_Halls of the one Cloud_Connection). Each mutation emits the
// canonical Change_Event or read result that reproduces it, with a provider order newer than the
// baseline order of the initial state, and advances the model.
//
// The delivered `steps` are the canonical events in logical order plus: duplicates (the same event
// again, which Property 25 re-applies), stale events (an older value with an order below the
// baseline, which Property 27 discards), and not-found read results (which Property 26 and
// Property 28 treat as removals). The whole list is then shuffled, so delivery order differs from
// logical order (Property 26 converges regardless of order). `final` is the model after every
// mutation: the full-refresh oracle of Property 26.
//
// The mutations keep the model referentially consistent, mirroring the cascade: removing an entity
// removes its Components and the Links and relationships of every removed Hall_Item, and deletes the
// removed key from every holder's `pairAssociations`, so that a removed Host leaves the VMs that
// named it without a Hosting_Association. `final` therefore holds no dangling reference, so applying
// the sequence and a full refresh of `final` agree.
//
// Each step carries labels, so the sanity test (`arb-change-events.test.ts`) can check that the
// generated sequences cover each listed case. Nothing here is imported from `src/`.
import {
  type CapabilitySet,
  type ChangeEvent,
  COMPUTE_KINDS,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type FeatureId,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  type LinkKey,
  type PairAssociationKindDecl,
  type PairAssociations,
  type ProviderId,
  type ProviderOrder,
  type RawEntity,
  type RawItem,
  type ReadResult,
} from "@rackwalk/contract";
import fc from "fast-check";
import { entityKey } from "../../../src/core/keys.js";
import type {
  ExtensionRegistry,
  ResolvedAssociationKind,
  ResolvedEntityKind,
} from "../../../src/extensions/registry.js";
import { arbInventory, type InventoryOptions } from "./inventory.js";

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** The cases that a generated sequence can cover, for the sanity test. */
export const STEP_LABELS = [
  "entity-values",
  "entity-added",
  "entity-removal",
  "component-removal",
  "holder-removal",
  "other-end-removal",
  "host-removal-drops-hosting",
  "pair-added",
  "pair-removed",
  "pair-retargeted",
  "hosting-association-change",
  "cross-hall-pair",
  "not-found-read",
  "not-found-read-absent",
  "duplicate",
  "stale",
] as const;

export type StepLabel = (typeof STEP_LABELS)[number];

/** One event that the State_Sync applies, with the labels of the cases it exercises. */
export interface SyncStep {
  /** `applyChangeEvent` applies a change event; `applyReadResult` applies a read result (Req 8.18). */
  readonly via: "change-event" | "read-result";
  readonly event: ChangeEvent | ReadResult;
  readonly labels: readonly StepLabel[];
}

/** A Change_Event sequence with the state before it and the full-refresh oracle after it. */
export interface ChangeEventSequenceCase {
  readonly registry: ExtensionRegistry;
  readonly connectionId: ConnectionId;
  readonly capabilitySet: CapabilitySet;
  readonly orderBasis: ProviderOrder["basis"];
  /**
   * The provider order of the initial full refresh: every mutation event is newer than this, and
   * every stale event is older, so the State_Sync keeps the mutations and discards the stale events
   * (Req 5.3). A property test applies `initial` as a full refresh taken at this order.
   */
  readonly baselineOrder: number;
  /** The displayed state before any event. */
  readonly initial: Inventory;
  /** The displayed state after every mutation: the oracle for a full refresh after the last event (Req 5.5). */
  readonly final: Inventory;
  /** The canonical events, one per mutation, in logical order. */
  readonly canonical: readonly SyncStep[];
  /** The delivered events: the canonical events with duplicates and stale events, shuffled. */
  readonly steps: readonly SyncStep[];
}

export interface ChangeEventSequenceOptions extends InventoryOptions {
  /** 2 by default. */
  readonly minMutations?: number;
  /** 14 by default. */
  readonly maxMutations?: number;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new RangeError(`index ${index} is outside a list of ${items.length}`);
  }
  return item;
}

/** The element at `n` modulo the length, or undefined for an empty list. */
function pick<T>(items: readonly T[], n: number): T | undefined {
  return items.length === 0 ? undefined : at(items, n % items.length);
}

function byKey<T extends { readonly key: ItemKey }>(items: Iterable<T>): T[] {
  return [...items].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function shuffleInPlace<T>(items: T[], tape: readonly number[]): void {
  if (items.length < 2 || tape.length === 0) {
    return;
  }
  let position = 0;
  for (let i = items.length - 1; i > 0; i -= 1) {
    const r = (tape[position % tape.length] ?? 0) % (i + 1);
    position += 1;
    const a = at(items, i);
    items[i] = at(items, r);
    items[r] = a;
  }
}

function clonePairs(pairs: PairAssociations): PairAssociations {
  const out: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    out[kind as KindName] = [...keys];
  }
  return out;
}

function cloneEntity(entity: Entity): Entity {
  return {
    key: entity.key,
    providerId: entity.providerId,
    kind: entity.kind,
    name: entity.name,
    region: entity.region,
    healthSignals: entity.healthSignals.map((signal) => ({ ...signal })),
    fields: { ...entity.fields },
    ...(entity.availabilityZone !== undefined ? { availabilityZone: entity.availabilityZone } : {}),
    ...(entity.groupEntities !== undefined ? { groupEntities: [...entity.groupEntities] } : {}),
    ...(entity.pairAssociations !== undefined
      ? { pairAssociations: clonePairs(entity.pairAssociations) }
      : {}),
  };
}

function cloneComponent(component: Component): Component {
  return {
    key: component.key,
    providerId: component.providerId,
    kind: component.kind,
    name: component.name,
    entityKey: component.entityKey,
    panelFace: component.panelFace,
    healthSignals: component.healthSignals.map((signal) => ({ ...signal })),
    fields: { ...component.fields },
    groupEntities: [...component.groupEntities],
    ...(component.pairAssociations !== undefined
      ? { pairAssociations: clonePairs(component.pairAssociations) }
      : {}),
  };
}

function cloneLink(link: Link): Link {
  return {
    key: link.key,
    providerId: link.providerId,
    kind: link.kind,
    endpoints: [link.endpoints[0], link.endpoints[1]],
    healthSignals: link.healthSignals.map((signal) => ({ ...signal })),
    fields: { ...link.fields },
    ...(link.groupEntities !== undefined ? { groupEntities: [...link.groupEntities] } : {}),
  };
}

/** A pair Association_Kind of the Cloud_Connection's registry whose feature is in the Capability_Set. */
interface PairModel {
  readonly name: KindName;
  readonly holderEndKinds: ReadonlySet<KindName>;
  readonly otherEndKinds: ReadonlySet<KindName>;
  readonly atMostOne: boolean;
}

function pairModelsOf(registry: ExtensionRegistry, capabilitySet: CapabilitySet): PairModel[] {
  const features = new Set<FeatureId>(capabilitySet);
  const admitted = (kind: ResolvedAssociationKind): boolean =>
    kind.features.some((feature) => features.has(feature));
  const models: PairModel[] = [];
  for (const declaration of registry.declarations) {
    for (const association of declaration.associationKinds) {
      if (association.membership || !admitted(association)) {
        continue;
      }
      const decl = association.decl as PairAssociationKindDecl;
      models.push({
        name: association.name,
        holderEndKinds: new Set(decl.holderKinds),
        otherEndKinds: new Set(decl.otherEndKinds),
        atMostOne: decl.atMostOneOtherEnd === true,
      });
    }
  }
  return models;
}

// ---------------------------------------------------------------------------------------------
// The mutation engine
// ---------------------------------------------------------------------------------------------

type MutationType =
  | "entity-values"
  | "entity-add"
  | "entity-remove"
  | "component-remove"
  | "pair-add"
  | "pair-remove"
  | "pair-retarget"
  | "cross-hall-pair"
  | "not-found-absent";

const MUTATION_TYPES: readonly MutationType[] = [
  "entity-values",
  "entity-add",
  "entity-remove",
  "component-remove",
  "pair-add",
  "pair-remove",
  "pair-retarget",
  "cross-hall-pair",
  "not-found-absent",
];

interface MutationSpec {
  readonly type: MutationType;
  readonly picks: readonly number[];
  /** Deliver the mutation's event as a read result rather than a Change_Event (Req 8.18). */
  readonly asRead: boolean;
}

class Mutator {
  readonly #entities = new Map<EntityKey, Entity>();
  readonly #components = new Map<ComponentKey, Component>();
  readonly #links = new Map<LinkKey, Link>();
  readonly #providerIds = new Map<ItemKey, ProviderId>();
  readonly #endKindCache = new Map<KindName, KindName | undefined>();
  readonly #registry: ExtensionRegistry;
  readonly #connectionId: ConnectionId;
  readonly #pairModels: readonly PairModel[];
  readonly #basis: ProviderOrder["basis"];
  #order: number;
  #added = 0;
  readonly canonical: SyncStep[] = [];

  constructor(
    registry: ExtensionRegistry,
    connectionId: ConnectionId,
    capabilitySet: CapabilitySet,
    inventory: Inventory,
    basis: ProviderOrder["basis"],
    baseline: number,
  ) {
    this.#registry = registry;
    this.#connectionId = connectionId;
    this.#basis = basis;
    this.#order = baseline;
    this.#pairModels = pairModelsOf(registry, capabilitySet);
    for (const entity of inventory.entities) {
      const copy = cloneEntity(entity);
      this.#entities.set(copy.key, copy);
      this.#providerIds.set(copy.key, copy.providerId);
    }
    for (const component of inventory.components) {
      const copy = cloneComponent(component);
      this.#components.set(copy.key, copy);
      this.#providerIds.set(copy.key, copy.providerId);
    }
    for (const link of inventory.links) {
      const copy = cloneLink(link);
      this.#links.set(copy.key, copy);
      this.#providerIds.set(copy.key, copy.providerId);
    }
  }

  // --- reads of the current model ---------------------------------------------------------

  #entityList(): Entity[] {
    return byKey(this.#entities.values());
  }

  #componentList(): Component[] {
    return byKey(this.#components.values());
  }

  /** The Equipment_Kind under which Association_Kinds name an entity of the kind, or undefined. */
  #endKindOf(entity: Entity): KindName | undefined {
    const cached = this.#endKindCache.get(entity.kind);
    if (cached !== undefined || this.#endKindCache.has(entity.kind)) {
      return cached;
    }
    const kind = this.#registry.kind(entity.kind);
    const endKind =
      kind?.category === "entity" ? (kind as ResolvedEntityKind).equipmentKind : undefined;
    this.#endKindCache.set(entity.kind, endKind);
    return endKind;
  }

  #providerIdOf(key: ItemKey): ProviderId {
    const providerId = this.#providerIds.get(key);
    if (providerId === undefined) {
      throw new Error(`no provider identifier for ${key}`);
    }
    return providerId;
  }

  // --- provider order ---------------------------------------------------------------------

  #next(): ProviderOrder {
    this.#order += 1;
    return { basis: this.#basis, value: this.#order };
  }

  // --- raw conversion ---------------------------------------------------------------------

  #mapPairs(pairs: PairAssociations): Record<KindName, ProviderId[]> {
    const out: Record<KindName, ProviderId[]> = {};
    for (const [kind, keys] of Object.entries(pairs)) {
      out[kind as KindName] = keys.map((key) => this.#providerIdOf(key));
    }
    return out;
  }

  #rawEntity(entity: Entity): RawEntity {
    return {
      providerId: entity.providerId,
      kind: entity.kind,
      name: entity.name,
      region: entity.region,
      healthSignals: entity.healthSignals.map(({ name, value }) => ({ name, value })),
      fields: entity.fields,
      ...(entity.availabilityZone !== undefined
        ? { availabilityZone: entity.availabilityZone }
        : {}),
      ...(entity.groupEntities !== undefined
        ? { groupEntities: entity.groupEntities.map((key) => this.#providerIdOf(key)) }
        : {}),
      ...(entity.pairAssociations !== undefined
        ? { pairAssociations: this.#mapPairs(entity.pairAssociations) }
        : {}),
    };
  }

  // --- steps ------------------------------------------------------------------------------

  #valuesStep(entity: Entity, asRead: boolean, labels: StepLabel[]): void {
    const item: RawItem = { ...this.#rawEntity(entity), category: "entity" };
    const order = this.#next();
    if (asRead) {
      this.canonical.push({
        via: "read-result",
        event: { result: "found", key: entity.key, order, item },
        labels,
      });
    } else {
      this.canonical.push({
        via: "change-event",
        event: { change: "values", key: entity.key, order, item },
        labels,
      });
    }
  }

  #removalStep(key: ItemKey, asRead: boolean, labels: StepLabel[]): void {
    const order = this.#next();
    if (asRead) {
      this.canonical.push({
        via: "read-result",
        event: { result: "not-found", key, order },
        labels: [...labels, "not-found-read"],
      });
    } else {
      this.canonical.push({
        via: "change-event",
        event: { change: "removal", key, order },
        labels,
      });
    }
  }

  // --- the cascade (Req 5.7) --------------------------------------------------------------

  #forgetReferences(removed: ItemKey): void {
    for (const holder of [...this.#entities.values(), ...this.#components.values()]) {
      if (holder.pairAssociations !== undefined) {
        for (const kind of Object.keys(holder.pairAssociations) as KindName[]) {
          const kept = (holder.pairAssociations[kind] ?? []).filter((key) => key !== removed);
          if (kept.length === 0) {
            delete holder.pairAssociations[kind];
          } else {
            holder.pairAssociations[kind] = kept;
          }
        }
        if (Object.keys(holder.pairAssociations).length === 0) {
          delete holder.pairAssociations;
        }
      }
    }
    for (const member of [
      ...this.#entities.values(),
      ...this.#components.values(),
      ...this.#links.values(),
    ]) {
      if (member.groupEntities !== undefined) {
        member.groupEntities = member.groupEntities.filter((key) => key !== removed);
      }
    }
  }

  #removeLink(key: LinkKey): void {
    this.#links.delete(key);
    this.#forgetReferences(key);
  }

  #removeComponentKey(key: ComponentKey): void {
    this.#components.delete(key);
    for (const link of [...this.#links.values()]) {
      if (link.endpoints[0] === key || link.endpoints[1] === key) {
        this.#removeLink(link.key);
      }
    }
    this.#forgetReferences(key);
  }

  #removeEntityKey(key: EntityKey): void {
    this.#entities.delete(key);
    for (const component of [...this.#components.values()]) {
      if (component.entityKey === key) {
        this.#removeComponentKey(component.key);
      }
    }
    this.#forgetReferences(key);
  }

  // --- mutations --------------------------------------------------------------------------

  apply(spec: MutationSpec): void {
    switch (spec.type) {
      case "entity-values":
        this.#mutateValues(spec);
        break;
      case "entity-add":
        this.#mutateAdd(spec);
        break;
      case "entity-remove":
        this.#mutateRemoveEntity(spec);
        break;
      case "component-remove":
        this.#mutateRemoveComponent(spec);
        break;
      case "pair-add":
      case "pair-retarget":
      case "cross-hall-pair":
        this.#mutatePair(spec);
        break;
      case "pair-remove":
        this.#mutateRemovePair(spec);
        break;
      case "not-found-absent":
        this.#mutateNotFoundAbsent(spec);
        break;
    }
  }

  #mutateValues(spec: MutationSpec): void {
    const entity = pick(this.#entityList(), spec.picks[0] ?? 0);
    if (entity === undefined) {
      return;
    }
    entity.name = `${entity.name}~v${this.#order}`;
    this.#valuesStep(entity, spec.asRead, ["entity-values"]);
  }

  #mutateAdd(spec: MutationSpec): void {
    const template = pick(this.#entityList(), spec.picks[0] ?? 0);
    if (template === undefined) {
      return;
    }
    this.#added += 1;
    const providerId = `${template.providerId}#add${this.#added}` as ProviderId;
    const key = entityKey(this.#connectionId, providerId);
    const added: Entity = {
      key,
      providerId,
      kind: template.kind,
      name: `${template.name}#add${this.#added}`,
      region: template.region,
      healthSignals: template.healthSignals.map((signal) => ({ ...signal })),
      fields: { ...template.fields },
      ...(template.availabilityZone !== undefined
        ? { availabilityZone: template.availabilityZone }
        : {}),
    };
    this.#entities.set(key, added);
    this.#providerIds.set(key, providerId);
    this.#valuesStep(added, spec.asRead, ["entity-added"]);
  }

  #mutateRemoveEntity(spec: MutationSpec): void {
    const entities = this.#entityList();
    if (entities.length === 0) {
      return;
    }
    const namedHosts = this.#hostsNamedByVms();
    const otherEnds = this.#namedOtherEnds();
    const choice = (spec.picks[0] ?? 0) % 3;
    let target: Entity;
    const labels: StepLabel[] = ["entity-removal"];
    if (choice === 0 && namedHosts.length > 0) {
      target = at(namedHosts, (spec.picks[1] ?? 0) % namedHosts.length);
      labels.push("host-removal-drops-hosting", "other-end-removal");
    } else if (choice <= 1 && otherEnds.length > 0) {
      target = at(otherEnds, (spec.picks[1] ?? 0) % otherEnds.length);
      labels.push("other-end-removal");
    } else {
      target = at(entities, (spec.picks[1] ?? 0) % entities.length);
    }
    if (target.pairAssociations !== undefined && Object.keys(target.pairAssociations).length > 0) {
      labels.push("holder-removal");
    }
    this.#removeEntityKey(target.key);
    this.#removalStep(target.key, spec.asRead, labels);
  }

  #mutateRemoveComponent(spec: MutationSpec): void {
    const component = pick(this.#componentList(), spec.picks[0] ?? 0);
    if (component === undefined) {
      return;
    }
    this.#removeComponentKey(component.key);
    this.#removalStep(component.key, spec.asRead, ["component-removal"]);
  }

  #mutatePair(spec: MutationSpec): void {
    const model = pick(this.#pairModels, spec.picks[0] ?? 0);
    if (model === undefined) {
      return;
    }
    const entities = this.#entityList();
    const holders = entities.filter((entity) => this.#isHolder(model, entity));
    const holder = pick(holders, spec.picks[1] ?? 0);
    if (holder === undefined) {
      return;
    }
    const wantCross = spec.type === "cross-hall-pair";
    const otherEnds = entities.filter(
      (entity) =>
        entity.key !== holder.key &&
        this.#isOtherEnd(model, entity) &&
        (!wantCross || entity.region !== holder.region),
    );
    const other = pick(otherEnds, spec.picks[2] ?? 0);
    if (other === undefined) {
      return;
    }
    const existing = holder.pairAssociations?.[model.name] ?? [];
    const retarget = existing.length > 0;
    const next = model.atMostOne || wantCross ? [other.key] : unique([...existing, other.key]);
    const pairs = holder.pairAssociations ?? {};
    pairs[model.name] = next;
    holder.pairAssociations = pairs;
    const labels: StepLabel[] = [retarget && !wantCross ? "pair-retargeted" : "pair-added"];
    if (model.name === COMPUTE_KINDS.hostingAssociation) {
      labels.push("hosting-association-change");
    }
    if (other.region !== holder.region) {
      labels.push("cross-hall-pair");
    }
    this.#valuesStep(holder, spec.asRead, labels);
  }

  #mutateRemovePair(spec: MutationSpec): void {
    const holders = this.#entityList().filter(
      (entity) =>
        entity.pairAssociations !== undefined &&
        Object.values(entity.pairAssociations).some((keys) => keys.length > 0),
    );
    const holder = pick(holders, spec.picks[0] ?? 0);
    if (holder === undefined || holder.pairAssociations === undefined) {
      return;
    }
    const kinds = Object.keys(holder.pairAssociations) as KindName[];
    const kind = at(kinds, (spec.picks[1] ?? 0) % kinds.length);
    const keys = holder.pairAssociations[kind] ?? [];
    const removed = at(keys, (spec.picks[2] ?? 0) % keys.length);
    const labels: StepLabel[] = ["pair-removed"];
    if (kind === COMPUTE_KINDS.hostingAssociation) {
      labels.push("hosting-association-change");
    }
    const other = this.#entities.get(removed as EntityKey);
    if (other !== undefined && other.region !== holder.region) {
      labels.push("cross-hall-pair");
    }
    const kept = keys.filter((key) => key !== removed);
    if (kept.length === 0) {
      delete holder.pairAssociations[kind];
    } else {
      holder.pairAssociations[kind] = kept;
    }
    if (Object.keys(holder.pairAssociations).length === 0) {
      delete holder.pairAssociations;
    }
    this.#valuesStep(holder, spec.asRead, labels);
  }

  #mutateNotFoundAbsent(spec: MutationSpec): void {
    const providerId = `missing-${spec.picks[0] ?? 0}-${this.#order}` as ProviderId;
    const key = entityKey(this.#connectionId, providerId);
    const order = this.#next();
    this.canonical.push({
      via: "read-result",
      event: { result: "not-found", key, order },
      labels: ["not-found-read-absent"],
    });
  }

  // --- relationship queries ---------------------------------------------------------------

  #isHolder(model: PairModel, entity: Entity): boolean {
    const endKind = this.#endKindOf(entity);
    return endKind !== undefined && model.holderEndKinds.has(endKind);
  }

  #isOtherEnd(model: PairModel, entity: Entity): boolean {
    const endKind = this.#endKindOf(entity);
    return endKind !== undefined && model.otherEndKinds.has(endKind);
  }

  /** The Host entities that a VM names through the Hosting_Association. */
  #hostsNamedByVms(): Entity[] {
    const named = new Set<ItemKey>();
    for (const entity of this.#entities.values()) {
      for (const key of entity.pairAssociations?.[COMPUTE_KINDS.hostingAssociation] ?? []) {
        named.add(key);
      }
    }
    return this.#entityList().filter(
      (entity) => entity.kind === COMPUTE_KINDS.host && named.has(entity.key),
    );
  }

  /** The entities that some holder names as the other end of a pair relationship. */
  #namedOtherEnds(): Entity[] {
    const named = new Set<ItemKey>();
    for (const entity of this.#entities.values()) {
      for (const keys of Object.values(entity.pairAssociations ?? {})) {
        for (const key of keys) {
          named.add(key);
        }
      }
    }
    return this.#entityList().filter((entity) => named.has(entity.key));
  }

  // --- the oracle -------------------------------------------------------------------------

  /** A stale values event of an existing entity, with an order below the baseline (Req 5.3). */
  staleSteps(indices: readonly number[], baseline: number): SyncStep[] {
    const entities = this.#entityList();
    const steps: SyncStep[] = [];
    indices.forEach((index, offset) => {
      const entity = pick(entities, index);
      if (entity === undefined) {
        return;
      }
      const stale = cloneEntity(entity);
      stale.name = `${entity.name}~stale`;
      const item: RawItem = { ...this.#rawEntity(stale), category: "entity" };
      const order: ProviderOrder = { basis: this.#basis, value: baseline - 1 - offset };
      steps.push({
        via: "change-event",
        event: { change: "values", key: entity.key, order, item },
        labels: ["stale"],
      });
    });
    return steps;
  }

  final(initial: Inventory): Inventory {
    return {
      connectionId: initial.connectionId,
      regions: initial.regions.map((region) => ({ ...region })),
      availabilityZones: initial.availabilityZones.map((zone) => ({ ...zone })),
      entities: this.#entityList(),
      components: this.#componentList(),
      links: byKey(this.#links.values()),
    };
  }
}

function unique(keys: readonly ItemKey[]): ItemKey[] {
  return [...new Set(keys)];
}

// ---------------------------------------------------------------------------------------------
// The arbitrary
// ---------------------------------------------------------------------------------------------

const BASELINE = { timestamp: 1_900_000_000_000, sequence: 1_000_000 } as const;

interface SequencePlan {
  readonly basis: ProviderOrder["basis"];
  readonly mutations: readonly MutationSpec[];
  readonly duplicates: readonly number[];
  readonly staleIndices: readonly number[];
  readonly shuffleTape: readonly number[];
}

const arbMutationSpec: fc.Arbitrary<MutationSpec> = fc.record({
  type: fc.constantFrom(...MUTATION_TYPES),
  picks: fc.array(fc.nat({ max: 1_000_000 }), { minLength: 3, maxLength: 3 }),
  asRead: fc.boolean(),
});

function arbPlan(min: number, max: number): fc.Arbitrary<SequencePlan> {
  return fc.record({
    basis: fc.constantFrom<ProviderOrder["basis"]>("timestamp", "sequence"),
    mutations: fc.array(arbMutationSpec, { minLength: min, maxLength: max }),
    duplicates: fc.array(fc.nat({ max: 1_000_000 }), { maxLength: 4 }),
    staleIndices: fc.array(fc.nat({ max: 1_000_000 }), { maxLength: 3 }),
    shuffleTape: fc.array(fc.nat({ max: 0xffff }), { maxLength: 64 }),
  });
}

/**
 * A Change_Event sequence derived from the mutations of one Cloud_Connection's Inventory, with the
 * state before it and the full-refresh oracle after it. The file header describes what it covers.
 */
export function arbChangeEventSequence(
  options: ChangeEventSequenceOptions = {},
): fc.Arbitrary<ChangeEventSequenceCase> {
  const { minMutations = 2, maxMutations = 14, ...inventoryOptions } = options;
  return arbInventory({ ...inventoryOptions, minConnections: 1, maxConnections: 1 })
    .chain((inventoryCase) =>
      arbPlan(minMutations, maxMutations).map((plan) => ({ inventoryCase, plan })),
    )
    .map(({ inventoryCase, plan }): ChangeEventSequenceCase => {
      const connection = at(inventoryCase.connections, 0);
      const { registry } = inventoryCase;
      const { connectionId, capabilitySet } = connection.raw;
      const { inventory: initial } = connection;
      const baseline = BASELINE[plan.basis];
      const mutator = new Mutator(
        registry,
        connectionId,
        capabilitySet,
        initial,
        plan.basis,
        baseline,
      );
      for (const spec of plan.mutations) {
        mutator.apply(spec);
      }
      const canonical = [...mutator.canonical];
      const final = mutator.final(initial);
      const staleSteps = mutator.staleSteps(plan.staleIndices, baseline);

      const steps: SyncStep[] = [...canonical];
      for (const index of plan.duplicates) {
        const original = pick(canonical, index);
        if (original !== undefined) {
          steps.push({
            via: original.via,
            event: original.event,
            labels: [...original.labels, "duplicate"],
          });
        }
      }
      steps.push(...staleSteps);
      shuffleInPlace(steps, plan.shuffleTape);

      return {
        registry,
        connectionId,
        capabilitySet,
        orderBasis: plan.basis,
        baselineOrder: baseline,
        initial,
        final,
        canonical,
        steps,
      };
    });
}
