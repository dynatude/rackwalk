// The input Health_Signals of each entity, Component, and Link (design.md, Health_Aggregator;
// Req 4.6, 4.17 to 4.20). A pure function, no I/O.
//
// The input Health_Signals of an item are its own Health_Signals and, where the declaration of its
// kind names them in `healthInputs`, the own Health_Signals of related Hall_Items:
// - a Link whose Link_Kind takes `connectedComponents`: the two Components that it connects
//   (Req 4.17);
// - a Component whose Component_Kind names Link_Kinds and Association_Kinds: the Component at the
//   other end of each of its Links of those Link_Kinds, the other members of each of its group
//   entities of the named membership Association_Kinds, and the other ends of the named pair
//   Association_Kinds, whichever end the Component holds (Req 4.18);
// - an entity whose entity kind names Component_Kinds: its Components of those kinds, and the
//   Hall_Items that the named Link_Kinds and Association_Kinds relate to those Components, as for a
//   Component (Req 4.19);
// - a group entity whose entity kind takes `members`: the members of the group entity in every
//   Data_Hall of the Cloud_Connection (Req 4.20).
//
// A related Equipment item is given by the key of the entity it represents and contributes that
// entity's own Health_Signals. A related item contributes only its own Health_Signals, never its
// Health_State and never its own related inputs, so no Health_State depends on another Health_State
// and faults do not travel along chains of relationships (design.md, Property 24). An item is never
// among its own related items, and each related item appears once, in ascending order of keys, so
// the result does not depend on the order of the Inventory's lists (Req 4.8).
//
// The inputs of a Host and of a Host's Components leave out the VMs that the Host runs and those
// VMs' Components, so a Host's Health_State and its Host_Server's never depend on its VMs (Req 4.6,
// 4.18). The VMs that a Host runs are those whose Hosting_Association names the Host.
//
// A kind that no enabled declaration declares has no related inputs, only its own Health_Signals.
// A related key that the Inventory does not hold contributes nothing.
import {
  type Component,
  type Entity,
  type EntityKey,
  type FieldValue,
  type FieldValues,
  type HealthSignal,
  type HealthSignalInput,
  hostKeyOf,
  type Inventory,
  type ItemKey,
  isHost,
  isVm,
  type KindName,
  type Link,
  type RelatedHealthSignals,
} from "@rackwalk/contract";
import type {
  HealthRuleItemInput,
  ResolvedDeclaration,
  ResolvedKind,
} from "../extensions/registry.js";
import { buildMembershipIndex, type MembershipIndex } from "../inventory/memberships.js";

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

/** The own Health_Signals of one related Hall_Item; an Equipment item is given by its entity. */
export interface RelatedItemSignals {
  readonly key: ItemKey;
  /** The kind of the entity, Component, or Link. */
  readonly kind: KindName;
  /** The item's own Health_Signals, with their receipt times. */
  readonly signals: readonly HealthSignal[];
}

/** The input Health_Signals of one entity, Component, or Link. */
export interface HealthInputs {
  readonly key: ItemKey;
  readonly kind: KindName;
  /** The item's own Health_Signals. */
  readonly own: readonly HealthSignal[];
  /** The related Hall_Items that the item's kind names, in ascending order of keys, each once. */
  readonly related: readonly RelatedItemSignals[];
}

/** The input Health_Signals of the items of one Inventory, assembled per item on request. */
export interface HealthInputIndex {
  /** The inputs of the entity, Component, or Link with that key, or undefined for an unknown key. */
  inputsOf(key: ItemKey): HealthInputs | undefined;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

type InventoryItem =
  | { readonly category: "entity"; readonly item: Entity }
  | { readonly category: "component"; readonly item: Component }
  | { readonly category: "link"; readonly item: Link };

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

/** The value of an own key of a record; a key such as `constructor` from the prototype gives none. */
function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The Link_Kinds and Association_Kinds through which a Component's related Hall_Items are taken. */
interface ComponentRelations {
  readonly linkKinds: readonly KindName[];
  readonly associationKinds: readonly KindName[];
}

// ---------------------------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------------------------

/**
 * The input Health_Signals of the entities, Components, and Links of a normalized Inventory, under
 * the health inputs that the enabled declarations give their kinds (Req 4.17 to 4.20). The index
 * is built once per Inventory in time linear in its items and relationships; `inputsOf` assembles
 * the inputs of one item when asked, so the related inputs of every item are never held at once.
 *
 * `memberships` is the membership index of the same Inventory, built when not given.
 */
export function buildHealthInputIndex(
  inventory: Inventory,
  declarations: readonly ResolvedDeclaration[],
  memberships: MembershipIndex = buildMembershipIndex(inventory),
): HealthInputIndex {
  const kinds = new Map<KindName, ResolvedKind>();
  for (const declaration of declarations) {
    for (const kind of [
      ...declaration.entityKinds,
      ...declaration.componentKinds,
      ...declaration.linkKinds,
      ...declaration.associationKinds,
    ]) {
      kinds.set(kind.name, kind);
    }
  }

  // The Association_Kinds that some health inputs name: only their pair relationships need a
  // reverse index.
  const namedAssociations = new Set<KindName>();
  for (const kind of kinds.values()) {
    if (kind.category === "entity" || kind.category === "component") {
      for (const name of kind.decl.healthInputs?.associationKinds ?? []) {
        namedAssociations.add(name);
      }
    }
  }

  /** The entity kind that each Equipment_Kind represents: an Equipment member is an entity record. */
  const entityKindOfEquipment = new Map<KindName, KindName>();
  for (const declaration of declarations) {
    for (const { decl } of declaration.equipmentKinds) {
      entityKindOfEquipment.set(decl.name, decl.entityKind);
    }
  }

  /**
   * The record kinds of the members that the named membership Association_Kinds of a group entity
   * kind relate, or undefined where no names are given and every member counts (Req 4.20).
   */
  const memberRecordKindsCache = new Map<KindName, ReadonlySet<KindName> | undefined>();
  const memberRecordKindsOf = (
    groupKind: KindName,
    names: readonly KindName[] | undefined,
  ): ReadonlySet<KindName> | undefined => {
    if (names === undefined) {
      return undefined;
    }
    if (memberRecordKindsCache.has(groupKind)) {
      return memberRecordKindsCache.get(groupKind);
    }
    const recordKinds = new Set<KindName>();
    for (const name of names) {
      const association = kinds.get(name);
      if (
        association?.category !== "association" ||
        association.decl.membershipGroupEntityKind !== groupKind
      ) {
        continue;
      }
      for (const memberKind of association.decl.memberKinds ?? []) {
        recordKinds.add(entityKindOfEquipment.get(memberKind) ?? memberKind);
      }
    }
    memberRecordKindsCache.set(groupKind, recordKinds);
    return recordKinds;
  };

  const items = new Map<ItemKey, InventoryItem>();
  /** The Host of each VM that has a Hosting_Association. */
  const hostOfVm = new Map<EntityKey, EntityKey>();
  const componentsOfEntity = new Map<EntityKey, Component[]>();
  const linksOfComponent = new Map<ItemKey, Link[]>();
  /** Per named pair Association_Kind: each other end, with the holders that name it. */
  const holdersOf = new Map<KindName, Map<ItemKey, ItemKey[]>>();

  const indexPairs = (holder: ItemKey, pairs: Entity["pairAssociations"]): void => {
    for (const name of namedAssociations) {
      const otherEnds = ownValue(pairs, name);
      if (otherEnds === undefined) {
        continue;
      }
      let byOtherEnd = holdersOf.get(name);
      if (byOtherEnd === undefined) {
        byOtherEnd = new Map();
        holdersOf.set(name, byOtherEnd);
      }
      for (const otherEnd of otherEnds) {
        pushTo(byOtherEnd, otherEnd, holder);
      }
    }
  };

  for (const entity of inventory.entities) {
    items.set(entity.key, { category: "entity", item: entity });
    if (isVm(entity)) {
      const host = hostKeyOf(entity);
      if (host !== undefined) {
        hostOfVm.set(entity.key, host);
      }
    }
    indexPairs(entity.key, entity.pairAssociations);
  }
  for (const component of inventory.components) {
    items.set(component.key, { category: "component", item: component });
    pushTo(componentsOfEntity, component.entityKey, component);
    indexPairs(component.key, component.pairAssociations);
  }
  for (const link of inventory.links) {
    items.set(link.key, { category: "link", item: link });
    for (const endpoint of new Set(link.endpoints)) {
      pushTo(linksOfComponent, endpoint, link);
    }
  }

  /** Whether the item is a VM that the Host runs or a Component of such a VM (Req 4.6, 4.18). */
  const runsOn = (key: ItemKey, host: EntityKey): boolean => {
    const found = items.get(key);
    if (found === undefined || found.category === "link") {
      return false;
    }
    const vm = found.category === "entity" ? found.item.key : found.item.entityKey;
    return hostOfVm.get(vm) === host;
  };

  /** The key and own Health_Signals of an item; an entity stands for its Equipment item. */
  const relatedOf = (key: ItemKey): RelatedItemSignals | undefined => {
    const found = items.get(key);
    if (found === undefined) {
      return undefined;
    }
    const { item } = found;
    return { key: item.key, kind: item.kind, signals: item.healthSignals };
  };

  /** The keys of the Hall_Items that the named Link_Kinds and Association_Kinds relate to a Component. */
  const relatedToComponent = (
    component: Component,
    relations: ComponentRelations,
    add: (key: ItemKey) => void,
  ): void => {
    if (relations.linkKinds.length > 0) {
      const linkKinds = new Set(relations.linkKinds);
      for (const link of linksOfComponent.get(component.key) ?? []) {
        if (linkKinds.has(link.kind)) {
          const [a, b] = link.endpoints;
          add(a === component.key ? b : a);
        }
      }
    }
    for (const name of relations.associationKinds) {
      const association = kinds.get(name);
      if (association?.category !== "association") {
        continue;
      }
      // A membership Association_Kind is no input of a Component or an entity: the registry
      // rejects a declaration that names one (Req 9.37), because it would give every member the
      // Health_Signals of every other member of its group entities. A group entity takes the
      // Health_Signals of its members instead (Req 4.20, below).
      if (association.decl.membershipGroupEntityKind !== undefined) {
        continue;
      }
      for (const otherEnd of ownValue(component.pairAssociations, name) ?? []) {
        add(otherEnd);
      }
      for (const holder of holdersOf.get(name)?.get(component.key) ?? []) {
        add(holder);
      }
    }
  };

  const inputsOf = (key: ItemKey): HealthInputs | undefined => {
    const found = items.get(key);
    if (found === undefined) {
      return undefined;
    }
    const { item } = found;

    // The Host whose VMs and their Components are left out: the item itself, or the entity of a
    // Component.
    let host: EntityKey | undefined;
    if (found.category === "entity" && isHost(found.item)) {
      host = found.item.key;
    } else if (found.category === "component") {
      const owner = items.get(found.item.entityKey);
      if (owner?.category === "entity" && isHost(owner.item)) {
        host = owner.item.key;
      }
    }

    const related = new Map<ItemKey, RelatedItemSignals>();
    const add = (relatedKey: ItemKey): void => {
      if (relatedKey === key || related.has(relatedKey)) {
        return;
      }
      if (host !== undefined && runsOn(relatedKey, host)) {
        return;
      }
      const signals = relatedOf(relatedKey);
      if (signals !== undefined) {
        related.set(relatedKey, signals);
      }
    };

    const kind = kinds.get(item.kind);
    if (found.category === "link" && kind?.category === "link") {
      if (kind.decl.healthInputs?.connectedComponents === true) {
        for (const endpoint of found.item.endpoints) {
          add(endpoint);
        }
      }
    } else if (found.category === "component" && kind?.category === "component") {
      const inputs = kind.decl.healthInputs;
      if (inputs !== undefined) {
        relatedToComponent(
          found.item,
          { linkKinds: inputs.linkKinds ?? [], associationKinds: inputs.associationKinds ?? [] },
          add,
        );
      }
    } else if (found.category === "entity" && kind?.category === "entity") {
      const inputs = kind.decl.healthInputs;
      if (inputs?.componentKinds !== undefined && inputs.componentKinds.length > 0) {
        const componentKinds = new Set(inputs.componentKinds);
        const relations: ComponentRelations = {
          linkKinds: inputs.linkKinds ?? [],
          associationKinds: inputs.associationKinds ?? [],
        };
        for (const component of componentsOfEntity.get(found.item.key) ?? []) {
          if (componentKinds.has(component.kind)) {
            add(component.key);
            relatedToComponent(component, relations, add);
          }
        }
      }
      if (inputs?.members === true) {
        const recordKinds = memberRecordKindsOf(item.kind, inputs.memberAssociationKinds);
        for (const member of memberships.byGroupEntity.get(found.item.key) ?? []) {
          const memberKind = recordKinds === undefined ? undefined : items.get(member)?.item.kind;
          if (
            recordKinds === undefined ||
            (memberKind !== undefined && recordKinds.has(memberKind))
          ) {
            add(member);
          }
        }
      }
    }

    return {
      key: item.key,
      kind: item.kind,
      own: item.healthSignals,
      related: [...related.values()].sort((a, b) => compareKeys(a.key, b.key)),
    };
  };

  return { inputsOf };
}

// ---------------------------------------------------------------------------------------------
// Views of the inputs
// ---------------------------------------------------------------------------------------------

/**
 * The latest receipt time among all input Health_Signals of an item, own and related, or undefined
 * where it has none. The item turns Unknown when this is older than the Staleness_Threshold
 * (Req 4.9).
 */
export function latestReceipt(inputs: HealthInputs): number | undefined {
  let latest: number | undefined;
  const visit = (signals: readonly HealthSignal[]): void => {
    for (const { reportedAt } of signals) {
      if (latest === undefined || reportedAt > latest) {
        latest = reportedAt;
      }
    }
  };
  visit(inputs.own);
  for (const item of inputs.related) {
    visit(item.signals);
  }
  return latest;
}

/**
 * Every input Health_Signal value of an item, each with the key of the item for which it was
 * reported, own values first: the values that a HealthReason records (Req 4.10, 4.11).
 */
export function inputSignalValues(inputs: HealthInputs): HealthSignalInput[] {
  const values: HealthSignalInput[] = [];
  const add = (itemKey: ItemKey, signals: readonly HealthSignal[]): void => {
    for (const { name, value } of signals) {
      values.push({ itemKey, signal: name, value });
    }
  };
  add(inputs.key, inputs.own);
  for (const item of inputs.related) {
    add(item.key, item.signals);
  }
  return values;
}

/** Health_Signal values by name. */
function valuesByName(signals: readonly HealthSignal[]): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const { name, value } of signals) {
    Object.defineProperty(values, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return values;
}

/**
 * The item as the condition of a default Health_Rule receives it, without the settings that the
 * rule binds: its own input Health_Signals by name, its `fields`, and the own Health_Signals of
 * each related Hall_Item by name (design choice 14).
 */
export function ruleItemInput(inputs: HealthInputs, fields: FieldValues): HealthRuleItemInput {
  const related: RelatedHealthSignals[] = inputs.related.map((item) => ({
    key: item.key,
    kind: item.kind,
    signals: valuesByName(item.signals),
  }));
  return { own: valuesByName(inputs.own), fields, related };
}
