// Inventory normalization (design.md, "Inventory_Service", design choices 14 to 17; Req 2.3, 2.7,
// 2.9, 2.10, 9.10, 9.11, 9.13 to 9.16, 9.24, 9.32, 9.34). A pure function, no I/O.
//
// `normalize` turns one full read of a Cloud_Connection (`RawInventory`) and the items of the
// Topology_Definitions in effect for it into the normalized `Inventory`, with the problems that it
// records for Administrators. Every entity goes through one code path, whatever its kind: Hosts and
// VMs are entities of the kinds that the Compute_Extension declares, and their Health_Signal
// `status` is one of their Health_Signals like any other (design choice 14). Each step works on its
// items in ascending order of their keys, so the result depends on the items and not on the order
// in which the Cloud_Adapter reports them.
//
// 1. Kinds (Req 9.10, 9.11, 9.34). An item is kept only where an enabled declaration declares its
//    kind in the item's category (entity kind, Component_Kind, Link_Kind, or Association_Kind). A
//    reported item is kept only where the Capability_Set includes a feature to which a declaration
//    assigns its kind; a Topology_Definition item needs no feature. Items that fail this are left
//    out without a record: no declaration covers them, so the Inventory never holds them, as no Host
//    and no VM while the Compute_Extension is disabled. Each fallback-kind resource of the report
//    becomes an entity of the registry's fallback kind; the provider's name for its type travels in
//    the fields that the fallback kind declares (generic-resources Req 2.6).
// 2. Keys and supersession (Req 2.7; administration Req 5.13). Every item is keyed with the key
//    functions of `core/keys.ts`. Entities, Components, and Links share one key space. A reported
//    item supersedes every Topology_Definition item with its key, which `superseded` returns. Of
//    the other items that share a key, one is kept and each other one is skipped and recorded as
//    `duplicate-provider-id-skipped`: reported items before Topology_Definition items, then an
//    entity before a fallback-kind resource, a Component, and a Link, then the item whose canonical
//    JSON comes first, so the choice does not depend on the report order. The skipped item is
//    skipped whole, with the memberships and pair relationships it carries, and only its duplicate
//    record is made, because the Inventory holds an item under its key.
// 3. Components (Req 9.13, 9.15). A Component is kept when its entity is in the Inventory and its
//    Component_Kind lists the Equipment_Kind of that entity. A raw Component names one entity, so
//    the reason `more-than-one-entity` does not arise here.
// 4. Links (Req 9.14, 9.16). A Link is kept when both Components are kept Components (a Link whose
//    Component was skipped names an absent Component), its Link_Kind lists both Component_Kinds,
//    the two differ, and both lie in one Data_Hall: the Data_Hall of a Component is that of its
//    entity's Region.
// 5. Memberships (Req 9.21, 9.24). A member's `groupEntities` name group entities, and the kind of
//    each group entity tells the membership Association_Kind: the one whose group entity kind it is.
//    A membership is kept when the group entity is in the Inventory, is of the group entity kind of
//    a membership Association_Kind, and the member's kind (the Equipment_Kind for an entity) is a
//    member kind of that Association_Kind. Topology_Definition memberships name their
//    Association_Kind and are checked against it; one whose member has reported memberships of
//    that Association_Kind is superseded (administration Req 5.13).
// 6. Pair relationships (Req 9.32; design choice 14). Each related provider identifier in the
//    `pairAssociations` of a holder is keyed. A relationship is kept when the holder's kind (the
//    Equipment_Kind for an entity) is a holder kind of the Association_Kind and the other end is in
//    the Inventory, in any Data_Hall of the Cloud_Connection, with a kind that the Association_Kind
//    allows at the other end. Where a holder names more than one other end of an
//    `atMostOneOtherEnd` Association_Kind, such as a VM that names two Hosts, every one of them is
//    skipped with `more-than-one-other-end`. A holder that names one other end twice names it once.
//    The Hosting_Association goes through the same checks.
// 7. Regions and Availability_Zones (Req 2.10; design choice 15). The reported Regions and
//    Availability_Zones, the Region of every kept entity, and the Availability_Zone of every kept
//    entity that belongs to one, each once. An Inventory without Hosts and VMs is ordinary.
// 8. Incomplete data (design choice 17). Each `incompleteReads` entry becomes one `incomplete-data`
//    problem. These come apart from the other problems, in `incompleteData`, because the
//    Inventory_Service (task 13.6) replaces the `incomplete-data` problems of the full read before
//    with them, while a Change_Event or a read on request carries none and leaves them standing.
//    The retrieval does not fail.
//
// A Component or Link skipped in steps 3 and 4 is not in the Inventory, so each membership it
// carries is recorded with `member-absent` and each pair relationship it holds with `holder-absent`,
// for the Association_Kinds that step 1 keeps.
//
// The problems of one run come in the order of the steps. The caller keeps them: this function
// returns those of one run and holds no state.
//
// `normalizeItem` and `checkItem` (the last section) apply steps 1 and 3 to 6 to one item, which a
// Change_Event or a read on request gives, against the Inventory that the item enters.
import type {
  AssociationKindDecl,
  AvailabilityZone,
  CapabilitySet,
  Component,
  ComponentKey,
  ComponentSkipped,
  ComponentSkipReason,
  ConnectionId,
  DataHallId,
  DuplicateProviderIdSkipped,
  Entity,
  EntityKey,
  FeatureId,
  FieldValue,
  FieldValues,
  HealthSignal,
  IncompleteData,
  IncompleteRead,
  Inventory,
  ItemKey,
  KindName,
  Link,
  LinkKey,
  LinkSkipped,
  LinkSkipReason,
  MembershipAssociationKindDecl,
  MembershipSkipped,
  MembershipSkipReason,
  PairAssociationKindDecl,
  PairAssociationSkipped,
  PairAssociationSkipReason,
  PairAssociations,
  ProviderId,
  RawComponent,
  RawEntity,
  RawFallbackResource,
  RawHealthSignal,
  RawInventory,
  RawItem,
  RawLink,
  Region,
  TopologyItem,
  TopologyMembership,
} from "@rackwalk/contract";
import { componentKey, dataHallId, entityKey, linkKey } from "../core/keys.js";
import type {
  ExtensionRegistry,
  ResolvedAssociationKind,
  ResolvedComponentKind,
  ResolvedEntityKind,
  ResolvedKind,
  ResolvedLinkKind,
} from "../extensions/registry.js";

// ---------------------------------------------------------------------------------------------
// Inputs and results
// ---------------------------------------------------------------------------------------------

export interface NormalizeInput {
  /** One full read of the Cloud_Connection. */
  readonly raw: RawInventory;
  /**
   * The items of the Topology_Definitions in effect for the Cloud_Connection (administration
   * Req 5.12). Empty until administration supplies them.
   */
  readonly topology: readonly TopologyItem[];
  readonly registry: ExtensionRegistry;
  /** The Capability_Set of the Cloud_Connection's Cloud_Adapter (Req 9.9, 9.10). */
  readonly capabilitySet: CapabilitySet;
  readonly connectionId: ConnectionId;
  /** Epoch ms at which the Inventory_Service received the read; every Health_Signal gets it. */
  readonly receivedAt: number;
}

/** A problem that normalization records about one item, membership, or pair relationship. */
export type StructureProblem =
  | DuplicateProviderIdSkipped
  | ComponentSkipped
  | LinkSkipped
  | MembershipSkipped
  | PairAssociationSkipped;

export interface NormalizeResult {
  inventory: Inventory;
  /** The skipped items, memberships, and pair relationships of this run, in step order. */
  problems: StructureProblem[];
  /**
   * One `incomplete-data` problem for each `incompleteReads` entry of the read (design choice 17).
   * They replace the `incomplete-data` problems of the full read before; the caller does that.
   */
  incompleteData: IncompleteData[];
  /**
   * The Topology_Definition items that reported items or reported memberships superseded, which
   * administration shows to Administrators (administration Req 5.13).
   */
  superseded: TopologyItem[];
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The value of `availabilityZone` for an entity that belongs to no single Availability_Zone. */
const NO_ZONE = "none";

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The JSON text of a value with the keys of every object in ascending order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .sort(compareKeys)
      .filter((name) => record[name] !== undefined)
      .map((name) => `${JSON.stringify(name)}:${canonicalJson(record[name])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The keys of the provider identifiers, each once, in ascending order. */
function uniqueKeys<K extends string>(
  ids: readonly ProviderId[] | undefined,
  toKey: (id: ProviderId) => K,
): K[] {
  if (ids === undefined || ids.length === 0) {
    return [];
  }
  return [...new Set(ids.map(toKey))].sort(compareKeys);
}

function copyValue(value: FieldValue): FieldValue {
  return Array.isArray(value) ? [...value] : value;
}

function copyFields<F extends FieldValues>(fields: F): F {
  return Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [name, copyValue(value)]),
  ) as F;
}

/** The Health_Signals with the receipt time (Req 2.9). */
function stamp(signals: readonly RawHealthSignal[], receivedAt: number): HealthSignal[] {
  return signals.map(({ name, value }) => ({
    name,
    value: copyValue(value),
    reportedAt: receivedAt,
  }));
}

function isPairDecl(decl: AssociationKindDecl): decl is PairAssociationKindDecl {
  return decl.membershipGroupEntityKind === undefined;
}

function isMembershipDecl(decl: AssociationKindDecl): decl is MembershipAssociationKindDecl {
  return decl.membershipGroupEntityKind !== undefined;
}

/** A fallback-kind resource as an entity of the fallback kind. */
function fallbackEntity(resource: RawFallbackResource, kind: KindName): RawEntity {
  const { providerId, name, region, availabilityZone, healthSignals, fields } = resource;
  return {
    providerId,
    kind,
    name,
    region,
    ...(availabilityZone !== undefined ? { availabilityZone } : {}),
    healthSignals,
    fields,
  };
}

// ---------------------------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------------------------

type Source = "reported" | "topology";

interface CandidateBase {
  readonly source: Source;
  /**
   * The preference among items with one key, lower first: an entity 0, a fallback-kind resource 1,
   * a Component 2, and a Link 3.
   */
  readonly rank: number;
  /** The Topology_Definition item that the candidate comes from. */
  readonly topologyItem: TopologyItem | undefined;
}

interface EntityCandidate extends CandidateBase {
  readonly category: "entity";
  readonly key: EntityKey;
  readonly raw: RawEntity;
  readonly kind: ResolvedEntityKind;
}

interface ComponentCandidate extends CandidateBase {
  readonly category: "component";
  readonly key: ComponentKey;
  readonly raw: RawComponent;
  readonly kind: ResolvedComponentKind;
}

interface LinkCandidate extends CandidateBase {
  readonly category: "link";
  readonly key: LinkKey;
  readonly raw: RawLink;
  readonly kind: ResolvedLinkKind;
}

type Candidate = EntityCandidate | ComponentCandidate | LinkCandidate;

/** A kept Component with its entity and Data_Hall. */
interface KeptComponent {
  readonly candidate: ComponentCandidate;
  readonly entity: EntityCandidate;
  readonly hall: DataHallId;
}

/** A kept Link with its two Component keys. */
interface KeptLink {
  readonly candidate: LinkCandidate;
  readonly endpoints: [ComponentKey, ComponentKey];
}

/** A kept item as memberships and pair relationships see it. */
interface IndexedItem {
  readonly key: ItemKey;
  readonly source: Source;
  /**
   * The kind under which Association_Kinds name the item: the Equipment_Kind for an entity, whose
   * Equipment item it stands for (undefined for an entity without Equipment), and the
   * Component_Kind or Link_Kind otherwise.
   */
  readonly endKind: KindName | undefined;
  /** The entity kind of an entity, for the problem texts. */
  readonly entityKind: KindName | undefined;
}

/** A Component or Link that steps 3 and 4 skipped, with the relationships it carries. */
interface SkippedItem {
  readonly key: ItemKey;
  readonly source: Source;
  readonly groupEntities: readonly ProviderId[] | undefined;
  readonly pairAssociations: Readonly<Record<KindName, ProviderId[]>> | undefined;
}

/** What every step reads. */
interface Context {
  readonly connectionId: ConnectionId;
  readonly registry: ExtensionRegistry;
  readonly features: ReadonlySet<FeatureId>;
  readonly problems: StructureProblem[];
}

/** The kind of that name in the category, among the kinds of the enabled declarations. */
function kindIn<C extends ResolvedKind["category"]>(
  registry: ExtensionRegistry,
  name: KindName,
  category: C,
): Extract<ResolvedKind, { category: C }> | undefined {
  const kind = registry.kind(name);
  return kind?.category === category ? (kind as Extract<ResolvedKind, { category: C }>) : undefined;
}

/**
 * Whether items of the kind from the source enter the Inventory: always from a Topology_Definition,
 * and from the report where the Capability_Set includes a feature of the kind (Req 9.10).
 */
function admits(context: Context, kind: ResolvedKind, source: Source): boolean {
  return source === "topology" || kind.features.some((feature) => context.features.has(feature));
}

/** Step 1: the items whose kinds the enabled declarations declare and the Capability_Set admits. */
function collectCandidates(
  context: Context,
  raw: RawInventory,
  topology: readonly TopologyItem[],
): Candidate[] {
  const { connectionId, registry } = context;
  const candidates: Candidate[] = [];
  const addEntity = (
    item: RawEntity,
    source: Source,
    rank: number,
    topologyItem?: TopologyItem,
  ): void => {
    const kind = kindIn(registry, item.kind, "entity");
    if (kind !== undefined && admits(context, kind, source)) {
      const key = entityKey(connectionId, item.providerId);
      candidates.push({ category: "entity", source, rank, topologyItem, key, raw: item, kind });
    }
  };
  const addComponent = (item: RawComponent, source: Source, topologyItem?: TopologyItem): void => {
    const kind = kindIn(registry, item.kind, "component");
    if (kind !== undefined && admits(context, kind, source)) {
      const key = componentKey(connectionId, item.providerId);
      candidates.push({
        category: "component",
        source,
        rank: 2,
        topologyItem,
        key,
        raw: item,
        kind,
      });
    }
  };
  const addLink = (item: RawLink, source: Source, topologyItem?: TopologyItem): void => {
    const kind = kindIn(registry, item.kind, "link");
    if (kind !== undefined && admits(context, kind, source)) {
      const key = linkKey(connectionId, item.providerId);
      candidates.push({ category: "link", source, rank: 3, topologyItem, key, raw: item, kind });
    }
  };

  for (const entity of raw.entities) {
    addEntity(entity, "reported", 0);
  }
  const fallbackKind = registry.fallbackKind();
  if (fallbackKind !== undefined) {
    for (const resource of raw.fallbackResources) {
      addEntity(fallbackEntity(resource, fallbackKind), "reported", 1);
    }
  }
  for (const component of raw.components) {
    addComponent(component, "reported");
  }
  for (const link of raw.links) {
    addLink(link, "reported");
  }
  for (const item of topology) {
    switch (item.category) {
      case "entity":
        addEntity(item, "topology", 0, item);
        break;
      case "component":
        addComponent(item, "topology", item);
        break;
      case "link":
        addLink(item, "topology", item);
        break;
      case "membership":
        // Step 5 merges the memberships.
        break;
    }
  }
  return candidates;
}

/** Step 2: one item per key, the superseded Topology_Definition items, and the duplicates. */
function selectByKey(candidates: readonly Candidate[]): {
  kept: Candidate[];
  duplicates: { skipped: Candidate; kept: Candidate }[];
  superseded: TopologyItem[];
} {
  const byKey = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const group = byKey.get(candidate.key);
    if (group === undefined) {
      byKey.set(candidate.key, [candidate]);
    } else {
      group.push(candidate);
    }
  }

  const kept: Candidate[] = [];
  const duplicates: { skipped: Candidate; kept: Candidate }[] = [];
  const superseded: TopologyItem[] = [];
  for (const key of [...byKey.keys()].sort(compareKeys)) {
    const group = byKey.get(key) ?? [];
    const [only] = group;
    if (group.length === 1 && only !== undefined) {
      kept.push(only);
      continue;
    }
    const ranked = group
      .map((candidate) => ({ candidate, json: canonicalJson(candidate.raw) }))
      .sort(
        (a, b) =>
          Number(a.candidate.source === "topology") - Number(b.candidate.source === "topology") ||
          a.candidate.rank - b.candidate.rank ||
          compareKeys(a.json, b.json),
      )
      .map(({ candidate }) => candidate);
    const [first, ...rest] = ranked;
    if (first === undefined) {
      continue;
    }
    kept.push(first);
    for (const candidate of rest) {
      if (first.source === "reported" && candidate.source === "topology") {
        if (candidate.topologyItem !== undefined) {
          superseded.push(candidate.topologyItem);
        }
      } else {
        duplicates.push({ skipped: candidate, kept: first });
      }
    }
  }
  return { kept, duplicates, superseded };
}

// ---------------------------------------------------------------------------------------------
// Problem records
// ---------------------------------------------------------------------------------------------

/** How the kind of an item reads in a problem text. */
function kindText(item: IndexedItem): string {
  if (item.endKind !== undefined) {
    return item.endKind;
  }
  return `${item.entityKind ?? "an unknown kind"}, which has no Equipment`;
}

function recordDuplicate(context: Context, skipped: Candidate, kept: Candidate): void {
  context.problems.push({
    kind: "duplicate-provider-id-skipped",
    connectionId: context.connectionId,
    key: skipped.key,
    providerId: skipped.raw.providerId,
    itemKind: skipped.raw.kind,
    problem:
      `The ${skipped.raw.kind} ${skipped.key} was skipped: its provider identifier repeats that of ` +
      `the ${kept.raw.kind} that the Inventory holds under the same key.`,
  });
}

/** What a problem record names of a Component or Link: its key and kind. */
interface RecordedItem<K extends ItemKey> {
  readonly key: K;
  readonly raw: { readonly kind: KindName };
}

function recordComponent(
  context: Context,
  candidate: RecordedItem<ComponentKey>,
  entityKeyNamed: EntityKey,
  reason: ComponentSkipReason,
  detail: string,
): void {
  context.problems.push({
    kind: "component-skipped",
    connectionId: context.connectionId,
    componentKey: candidate.key,
    componentKind: candidate.raw.kind,
    entityKeys: [entityKeyNamed],
    reason,
    problem: `The ${candidate.raw.kind} Component ${candidate.key} was skipped: ${detail}.`,
  });
}

function recordLink(
  context: Context,
  candidate: RecordedItem<LinkKey>,
  endpoints: [ComponentKey, ComponentKey],
  reason: LinkSkipReason,
  detail: string,
): void {
  context.problems.push({
    kind: "link-skipped",
    connectionId: context.connectionId,
    linkKey: candidate.key,
    linkKind: candidate.raw.kind,
    endpoints,
    reason,
    problem: `The ${candidate.raw.kind} Link ${candidate.key} was skipped: ${detail}.`,
  });
}

function recordMembership(
  context: Context,
  memberKey: ItemKey,
  groupEntityKey: EntityKey,
  reason: MembershipSkipReason,
  detail: string,
): void {
  context.problems.push({
    kind: "membership-skipped",
    connectionId: context.connectionId,
    memberKey,
    groupEntityKey,
    reason,
    problem: `The membership of ${memberKey} in the group entity ${groupEntityKey} was skipped: ${detail}.`,
  });
}

function recordPair(
  context: Context,
  associationKind: KindName,
  keys: [ItemKey, ItemKey],
  reason: PairAssociationSkipReason,
  detail: string,
): void {
  context.problems.push({
    kind: "pair-association-skipped",
    connectionId: context.connectionId,
    associationKind,
    keys,
    reason,
    problem: `The ${associationKind} relationship of ${keys[0]} to ${keys[1]} was skipped: ${detail}.`,
  });
}

// ---------------------------------------------------------------------------------------------
// Steps 3 and 4: Components and Links
// ---------------------------------------------------------------------------------------------

function validateComponents(
  context: Context,
  candidates: readonly ComponentCandidate[],
  entities: ReadonlyMap<EntityKey, EntityCandidate>,
  skipped: SkippedItem[],
): Map<ComponentKey, KeptComponent> {
  const kept = new Map<ComponentKey, KeptComponent>();
  for (const candidate of candidates) {
    const named = entityKey(context.connectionId, candidate.raw.entityProviderId);
    const entity = entities.get(named);
    const equipmentKind = entity?.kind.equipmentKind;
    if (entity === undefined) {
      recordComponent(
        context,
        candidate,
        named,
        "no-entity",
        `the Inventory holds no entity ${named}`,
      );
    } else if (
      equipmentKind === undefined ||
      !candidate.kind.decl.equipmentKinds.includes(equipmentKind)
    ) {
      const equipment =
        equipmentKind === undefined ? "has no Equipment" : `has Equipment of kind ${equipmentKind}`;
      recordComponent(
        context,
        candidate,
        named,
        "equipment-kind-not-listed",
        `its ${entity.raw.kind} entity ${named} ${equipment}, which the Component_Kind does not list`,
      );
    } else {
      kept.set(candidate.key, {
        candidate,
        entity,
        hall: dataHallId(context.connectionId, entity.raw.region),
      });
      continue;
    }
    skipped.push({
      key: candidate.key,
      source: candidate.source,
      groupEntities: candidate.raw.groupEntities,
      pairAssociations: candidate.raw.pairAssociations,
    });
  }
  return kept;
}

function validateLinks(
  context: Context,
  candidates: readonly LinkCandidate[],
  components: ReadonlyMap<ComponentKey, KeptComponent>,
  skipped: SkippedItem[],
): KeptLink[] {
  const kept: KeptLink[] = [];
  for (const candidate of candidates) {
    const endpoints: [ComponentKey, ComponentKey] = [
      componentKey(context.connectionId, candidate.raw.endpoints[0]),
      componentKey(context.connectionId, candidate.raw.endpoints[1]),
    ];
    const [firstKey, secondKey] = endpoints;
    const first = components.get(firstKey);
    const second = components.get(secondKey);
    const listed = (component: KeptComponent) =>
      candidate.kind.decl.componentKinds.includes(component.candidate.raw.kind);
    let skip: { reason: LinkSkipReason; detail: string } | undefined;
    if (first === undefined || second === undefined) {
      const absent = first === undefined ? firstKey : secondKey;
      skip = { reason: "component-absent", detail: `the Inventory holds no Component ${absent}` };
    } else if (!listed(first) || !listed(second)) {
      const unlisted = listed(first) ? second : first;
      skip = {
        reason: "component-kind-not-listed",
        detail:
          `its Component ${unlisted.candidate.key} is of kind ${unlisted.candidate.raw.kind}, ` +
          "which the Link_Kind does not list",
      };
    } else if (firstKey === secondKey) {
      skip = {
        reason: "self-connection",
        detail: `it connects the Component ${firstKey} to itself`,
      };
    } else if (first.hall !== second.hall) {
      skip = {
        reason: "different-data-halls",
        detail: `its Components lie in the Data_Halls ${first.hall} and ${second.hall}`,
      };
    }
    if (skip === undefined) {
      kept.push({ candidate, endpoints });
      continue;
    }
    recordLink(context, candidate, endpoints, skip.reason, skip.detail);
    skipped.push({
      key: candidate.key,
      source: candidate.source,
      groupEntities: candidate.raw.groupEntities,
      pairAssociations: undefined,
    });
  }
  return kept;
}

// ---------------------------------------------------------------------------------------------
// Step 5: memberships
// ---------------------------------------------------------------------------------------------

interface MembershipKind {
  readonly kind: ResolvedAssociationKind;
  readonly decl: MembershipAssociationKindDecl;
}

/** The kept memberships of each member, by member key. */
type GroupsOf = Map<ItemKey, Set<EntityKey>>;

/** The membership Association_Kinds of the enabled declarations, by their group entity kind. */
function membershipKindsByGroupKind(registry: ExtensionRegistry): Map<KindName, MembershipKind[]> {
  const byGroupKind = new Map<KindName, MembershipKind[]>();
  for (const declaration of registry.declarations) {
    for (const kind of declaration.associationKinds) {
      if (isMembershipDecl(kind.decl)) {
        const list = byGroupKind.get(kind.decl.membershipGroupEntityKind) ?? [];
        list.push({ kind, decl: kind.decl });
        byGroupKind.set(kind.decl.membershipGroupEntityKind, list);
      }
    }
  }
  return byGroupKind;
}

function mergeMemberships(
  context: Context,
  members: readonly { item: IndexedItem; groupEntities: readonly ProviderId[] | undefined }[],
  topology: readonly TopologyMembership[],
  index: ReadonlyMap<ItemKey, IndexedItem>,
  entities: ReadonlyMap<EntityKey, EntityCandidate>,
  skipped: readonly SkippedItem[],
  superseded: TopologyItem[],
): GroupsOf {
  const { connectionId, registry } = context;
  const byGroupKind = membershipKindsByGroupKind(registry);

  const groupsOf: GroupsOf = new Map();
  const addGroup = (member: ItemKey, group: EntityKey): void => {
    const groups = groupsOf.get(member) ?? new Set<EntityKey>();
    groups.add(group);
    groupsOf.set(member, groups);
  };
  /** The Association_Kinds of each member's kept reported memberships. */
  const reportedKinds = new Map<ItemKey, Set<KindName>>();

  for (const { item, groupEntities } of members) {
    for (const groupKey of uniqueKeys(groupEntities, (id) => entityKey(connectionId, id))) {
      const group = entities.get(groupKey);
      if (group === undefined) {
        recordMembership(
          context,
          item.key,
          groupKey,
          "group-entity-absent",
          "the Inventory holds no such entity",
        );
        continue;
      }
      const kinds = byGroupKind.get(group.raw.kind) ?? [];
      if (kinds.length === 0) {
        recordMembership(
          context,
          item.key,
          groupKey,
          "group-entity-kind-mismatch",
          `the group entity is of kind ${group.raw.kind}, the group entity kind of no membership Association_Kind`,
        );
        continue;
      }
      const matching = kinds.filter(
        ({ decl }) => item.endKind !== undefined && decl.memberKinds.includes(item.endKind),
      );
      if (matching.length === 0) {
        recordMembership(
          context,
          item.key,
          groupKey,
          "member-kind-not-allowed",
          `the member is of kind ${kindText(item)}, which no membership Association_Kind of ` +
            `group entities of kind ${group.raw.kind} lists as a member kind`,
        );
        continue;
      }
      const admitted = matching.filter(({ kind }) => admits(context, kind, item.source));
      if (admitted.length === 0) {
        // Step 1: the Capability_Set holds no feature of the Association_Kind (Req 9.10).
        continue;
      }
      addGroup(item.key, groupKey);
      if (item.source === "reported") {
        const memberKinds = reportedKinds.get(item.key) ?? new Set<KindName>();
        for (const { kind } of admitted) {
          memberKinds.add(kind.name);
        }
        reportedKinds.set(item.key, memberKinds);
      }
    }
  }

  const entries = topology
    .map((entry) => {
      // Entities, Components, and Links share one key space, so any key function keys a member.
      const memberKey: ItemKey = entityKey(connectionId, entry.memberProviderId);
      return { entry, memberKey, groupKey: entityKey(connectionId, entry.groupEntityProviderId) };
    })
    .sort(
      (a, b) =>
        compareKeys(a.memberKey, b.memberKey) ||
        compareKeys(a.groupKey, b.groupKey) ||
        compareKeys(a.entry.associationKind, b.entry.associationKind),
    );
  for (const { entry, memberKey, groupKey } of entries) {
    const kind = kindIn(registry, entry.associationKind, "association");
    if (kind === undefined || !isMembershipDecl(kind.decl)) {
      continue;
    }
    const { decl } = kind;
    const member = index.get(memberKey);
    const group = entities.get(groupKey);
    if (member === undefined) {
      recordMembership(
        context,
        memberKey,
        groupKey,
        "member-absent",
        "the Inventory holds no such member",
      );
    } else if (reportedKinds.get(memberKey)?.has(kind.name) === true) {
      superseded.push(entry);
    } else if (group === undefined) {
      recordMembership(
        context,
        memberKey,
        groupKey,
        "group-entity-absent",
        "the Inventory holds no such entity",
      );
    } else if (group.raw.kind !== decl.membershipGroupEntityKind) {
      recordMembership(
        context,
        memberKey,
        groupKey,
        "group-entity-kind-mismatch",
        `the group entity is of kind ${group.raw.kind}, not ${decl.membershipGroupEntityKind}, ` +
          `the group entity kind of ${kind.name}`,
      );
    } else if (member.endKind === undefined || !decl.memberKinds.includes(member.endKind)) {
      recordMembership(
        context,
        memberKey,
        groupKey,
        "member-kind-not-allowed",
        `the member is of kind ${kindText(member)}, which ${kind.name} does not list as a member kind`,
      );
    } else {
      addGroup(memberKey, groupKey);
    }
  }

  for (const item of skipped) {
    for (const groupKey of uniqueKeys(item.groupEntities, (id) => entityKey(connectionId, id))) {
      recordMembership(context, item.key, groupKey, "member-absent", "the member was skipped");
    }
  }
  return groupsOf;
}

// ---------------------------------------------------------------------------------------------
// Step 6: pair relationships
// ---------------------------------------------------------------------------------------------

/**
 * The relationships of the declared pair Association_Kinds that step 1 keeps, by Association_Kind
 * name, each with the keys of its other ends once each. Entities, Components, and Links share one
 * key space, so the entity key function keys an other end of any category.
 */
function pairKindsOf(
  context: Context,
  relationships: Readonly<Record<KindName, ProviderId[]>> | undefined,
  source: Source,
): { kind: ResolvedAssociationKind; decl: PairAssociationKindDecl; others: ItemKey[] }[] {
  if (relationships === undefined) {
    return [];
  }
  const result: {
    kind: ResolvedAssociationKind;
    decl: PairAssociationKindDecl;
    others: ItemKey[];
  }[] = [];
  for (const name of Object.keys(relationships).sort(compareKeys) as KindName[]) {
    const kind = kindIn(context.registry, name, "association");
    if (kind === undefined || !isPairDecl(kind.decl) || !admits(context, kind, source)) {
      continue;
    }
    const others = uniqueKeys(
      relationships[name],
      (id): ItemKey => entityKey(context.connectionId, id),
    );
    if (others.length > 0) {
      result.push({ kind, decl: kind.decl, others });
    }
  }
  return result;
}

function mergePairs(
  context: Context,
  holders: readonly {
    item: IndexedItem;
    pairAssociations: Readonly<Record<KindName, ProviderId[]>> | undefined;
  }[],
  index: ReadonlyMap<ItemKey, IndexedItem>,
  skipped: readonly SkippedItem[],
): Map<ItemKey, PairAssociations> {
  const pairsOf = new Map<ItemKey, PairAssociations>();
  for (const { item: holder, pairAssociations } of holders) {
    for (const { kind, decl, others } of pairKindsOf(context, pairAssociations, holder.source)) {
      const skipAll = (reason: PairAssociationSkipReason, detail: string): void => {
        for (const other of others) {
          recordPair(context, kind.name, [holder.key, other], reason, detail);
        }
      };
      if (holder.endKind === undefined || !decl.holderKinds.includes(holder.endKind)) {
        skipAll(
          "holder-kind-not-allowed",
          `the holder is of kind ${kindText(holder)}, which ${kind.name} does not allow at the holder end`,
        );
        continue;
      }
      if (decl.atMostOneOtherEnd === true && others.length > 1) {
        skipAll(
          "more-than-one-other-end",
          `the holder names ${others.length} other ends of ${kind.name}, which allows at most one`,
        );
        continue;
      }
      const kept: ItemKey[] = [];
      for (const otherKey of others) {
        const other = index.get(otherKey);
        if (other === undefined) {
          recordPair(
            context,
            kind.name,
            [holder.key, otherKey],
            "other-end-absent",
            "the Inventory of the Cloud_Connection holds no such other end",
          );
        } else if (other.endKind === undefined || !decl.otherEndKinds.includes(other.endKind)) {
          recordPair(
            context,
            kind.name,
            [holder.key, otherKey],
            "other-end-kind-not-allowed",
            `the other end is of kind ${kindText(other)}, which ${kind.name} does not allow at the other end`,
          );
        } else {
          kept.push(otherKey);
        }
      }
      if (kept.length > 0) {
        const pairs = pairsOf.get(holder.key) ?? {};
        pairs[kind.name] = kept;
        pairsOf.set(holder.key, pairs);
      }
    }
  }

  for (const item of skipped) {
    for (const { kind, others } of pairKindsOf(context, item.pairAssociations, item.source)) {
      for (const other of others) {
        recordPair(
          context,
          kind.name,
          [item.key, other],
          "holder-absent",
          "the holder was skipped",
        );
      }
    }
  }
  return pairsOf;
}

// ---------------------------------------------------------------------------------------------
// Steps 7 and 8: Regions, Availability_Zones, and incomplete data
// ---------------------------------------------------------------------------------------------

function regionsOf(raw: RawInventory, entities: readonly Entity[]): Region[] {
  const names = new Set<string>();
  for (const region of raw.regions) {
    names.add(region.name);
  }
  for (const entity of entities) {
    names.add(entity.region);
  }
  return [...names].sort(compareKeys).map((name) => ({ name }));
}

function availabilityZonesOf(raw: RawInventory, entities: readonly Entity[]): AvailabilityZone[] {
  const zones = new Map<string, AvailabilityZone>();
  const add = (name: string, region: string): void => {
    const id = JSON.stringify([region, name]);
    if (!zones.has(id)) {
      zones.set(id, { name, region });
    }
  };
  for (const zone of raw.availabilityZones) {
    add(zone.name, zone.region);
  }
  for (const entity of entities) {
    if (entity.availabilityZone !== undefined && entity.availabilityZone !== NO_ZONE) {
      add(entity.availabilityZone, entity.region);
    }
  }
  return [...zones.values()].sort(
    (a, b) => compareKeys(a.region, b.region) || compareKeys(a.name, b.name),
  );
}

function incompleteDataOf(
  connectionId: ConnectionId,
  reads: readonly IncompleteRead[],
): IncompleteData[] {
  return reads
    .map(
      (read): IncompleteData => ({
        kind: "incomplete-data",
        connectionId,
        problem: read.problem,
        ...(read.kind !== undefined ? { itemKind: read.kind } : {}),
        ...(read.region !== undefined ? { region: read.region } : {}),
      }),
    )
    .sort(
      (a, b) =>
        compareKeys(a.itemKind ?? "", b.itemKind ?? "") ||
        compareKeys(a.region ?? "", b.region ?? "") ||
        compareKeys(a.problem, b.problem),
    );
}

// ---------------------------------------------------------------------------------------------
// normalize
// ---------------------------------------------------------------------------------------------

/**
 * Normalizes one full read of a Cloud_Connection with the Topology_Definition items in effect for
 * it: keys every item, keeps the declared kinds that the Capability_Set admits, validates the
 * structure, and completes the Regions and Availability_Zones. The file header gives the steps.
 */
export function normalize(input: NormalizeInput): NormalizeResult {
  const { raw, topology, registry, connectionId, receivedAt } = input;
  const context: Context = {
    connectionId,
    registry,
    features: new Set(input.capabilitySet),
    problems: [],
  };

  // Steps 1 and 2.
  const selection = selectByKey(collectCandidates(context, raw, topology));
  for (const { skipped, kept } of selection.duplicates) {
    recordDuplicate(context, skipped, kept);
  }
  const superseded = selection.superseded;
  const entities = new Map<EntityKey, EntityCandidate>();
  const componentCandidates: ComponentCandidate[] = [];
  const linkCandidates: LinkCandidate[] = [];
  for (const candidate of selection.kept) {
    switch (candidate.category) {
      case "entity":
        entities.set(candidate.key, candidate);
        break;
      case "component":
        componentCandidates.push(candidate);
        break;
      case "link":
        linkCandidates.push(candidate);
        break;
    }
  }

  // Steps 3 and 4.
  const skipped: SkippedItem[] = [];
  const components = validateComponents(context, componentCandidates, entities, skipped);
  const links = validateLinks(context, linkCandidates, components, skipped);

  // The kept items as Association_Kinds see them.
  const index = new Map<ItemKey, IndexedItem>();
  const entityItems = [...entities.values()].map((candidate) => {
    const item: IndexedItem = {
      key: candidate.key,
      source: candidate.source,
      endKind: candidate.kind.equipmentKind,
      entityKind: candidate.raw.kind,
    };
    index.set(item.key, item);
    return { candidate, item };
  });
  const componentItems = [...components.values()].map((kept) => {
    const item: IndexedItem = {
      key: kept.candidate.key,
      source: kept.candidate.source,
      endKind: kept.candidate.raw.kind,
      entityKind: undefined,
    };
    index.set(item.key, item);
    return { kept, item };
  });
  const linkItems = links.map((kept) => {
    const item: IndexedItem = {
      key: kept.candidate.key,
      source: kept.candidate.source,
      endKind: kept.candidate.raw.kind,
      entityKind: undefined,
    };
    index.set(item.key, item);
    return { kept, item };
  });

  // Step 5.
  const topologyMemberships = topology.filter(
    (item): item is TopologyMembership => item.category === "membership",
  );
  const groupsOf = mergeMemberships(
    context,
    [
      ...entityItems.map(({ candidate, item }) => ({
        item,
        groupEntities: candidate.raw.groupEntities,
      })),
      ...componentItems.map(({ kept, item }) => ({
        item,
        groupEntities: kept.candidate.raw.groupEntities,
      })),
      ...linkItems.map(({ kept, item }) => ({
        item,
        groupEntities: kept.candidate.raw.groupEntities,
      })),
    ],
    topologyMemberships,
    index,
    entities,
    skipped,
    superseded,
  );
  const groupsFor = (key: ItemKey): EntityKey[] => [...(groupsOf.get(key) ?? [])].sort(compareKeys);

  // Step 6.
  const pairsOf = mergePairs(
    context,
    [
      ...entityItems.map(({ candidate, item }) => ({
        item,
        pairAssociations: candidate.raw.pairAssociations,
      })),
      ...componentItems.map(({ kept, item }) => ({
        item,
        pairAssociations: kept.candidate.raw.pairAssociations,
      })),
    ],
    index,
    skipped,
  );

  // The normalized items, in ascending order of their keys.
  const inventoryEntities = entityItems.map(({ candidate }): Entity => {
    const { raw: item, key } = candidate;
    const groups = groupsFor(key);
    const pairs = pairsOf.get(key);
    return {
      key,
      providerId: item.providerId,
      kind: item.kind,
      name: item.name,
      region: item.region,
      ...(item.availabilityZone !== undefined ? { availabilityZone: item.availabilityZone } : {}),
      healthSignals: stamp(item.healthSignals, receivedAt),
      fields: copyFields(item.fields),
      ...(groups.length > 0 ? { groupEntities: groups } : {}),
      ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
    };
  });
  const inventoryComponents = componentItems.map(({ kept }): Component => {
    const { raw: item, key, kind } = kept.candidate;
    const pairs = pairsOf.get(key);
    return {
      key,
      providerId: item.providerId,
      kind: item.kind,
      name: item.name,
      entityKey: kept.entity.key,
      panelFace: kind.decl.panelFace,
      healthSignals: stamp(item.healthSignals, receivedAt),
      fields: copyFields(item.fields),
      groupEntities: groupsFor(key),
      ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
    };
  });
  const inventoryLinks = linkItems.map(({ kept }): Link => {
    const { raw: item, key } = kept.candidate;
    const groups = groupsFor(key);
    return {
      key,
      providerId: item.providerId,
      kind: item.kind,
      endpoints: kept.endpoints,
      healthSignals: stamp(item.healthSignals, receivedAt),
      fields: copyFields(item.fields),
      ...(groups.length > 0 ? { groupEntities: groups } : {}),
    };
  });

  // Steps 7 and 8.
  return {
    inventory: {
      connectionId,
      regions: regionsOf(raw, inventoryEntities),
      availabilityZones: availabilityZonesOf(raw, inventoryEntities),
      entities: inventoryEntities,
      components: inventoryComponents,
      links: inventoryLinks,
    },
    problems: context.problems,
    incompleteData: incompleteDataOf(connectionId, raw.incompleteReads),
    superseded,
  };
}

// ---------------------------------------------------------------------------------------------
// One item: Change_Events and reads on request
// ---------------------------------------------------------------------------------------------
// A Change_Event or a read on request gives one item (Req 5.2, 8.16, 8.18). `normalizeItem` keys it
// and checks it with the rules of steps 1 and 3 to 6 against the Inventory that it enters, so the
// State_Sync never holds an item that `normalize` would skip, and records each skipped item,
// membership, and pair relationship as `normalize` does. `checkItem` runs steps 3 to 6 alone on an
// item that the Inventory already holds, so the State_Sync can check again the items that depend on
// an item that changed: the Components of an entity, the Links of those Components, and the
// holders and members that name the item. Two rules differ from a full read, because the
// Inventory is the displayed state and not a report of everything:
// - The item replaces whatever the Inventory holds under its key, so step 2 does not apply.
// - A membership or pair relationship that names a key the Inventory does not hold is kept,
//   unchecked, where `keepAbsent` says so, because the Change_Event that adds that item may not
//   have arrived yet (design.md, "State_Sync"). The caller checks it again when the item arrives.
//   Otherwise it is skipped with `group-entity-absent` or `other-end-absent`.
// Step 1 decides through the Capability_Set whether a reported kind enters. `checkItem` admits every
// kind, because an item of the Inventory passed step 1 when it entered, from a report or from a
// Topology_Definition, whose items need no feature.

/** One normalized item with its category. */
export type InventoryItem =
  | { readonly category: "entity"; readonly item: Entity }
  | { readonly category: "component"; readonly item: Component }
  | { readonly category: "link"; readonly item: Link };

/** What the checks of one item read of the Inventory that the item enters. */
export interface ItemContext {
  readonly registry: ExtensionRegistry;
  /** The Capability_Set of the Cloud_Connection's Cloud_Adapter (Req 9.9, 9.10). */
  readonly capabilitySet: CapabilitySet;
  readonly connectionId: ConnectionId;
  /** The item that the Inventory holds under the key. Never asked for the key of the checked item. */
  readonly lookup: (key: ItemKey) => InventoryItem | undefined;
  /**
   * Whether a membership or pair relationship that names a key the Inventory does not hold is
   * kept, unchecked. Where it returns false, the membership or relationship is skipped and recorded.
   */
  readonly keepAbsent: (key: ItemKey) => boolean;
}

export interface NormalizeItemInput extends ItemContext {
  /** The item that a Change_Event or a read on request gives. */
  readonly raw: RawItem;
  /** Epoch ms at which the item was received; every Health_Signal gets it. */
  readonly receivedAt: number;
}

/** One checked item, or undefined where normalization skips it, with the problems recorded. */
export interface ItemResult {
  readonly item: InventoryItem | undefined;
  readonly problems: StructureProblem[];
}

/** The key of a reported item of any category: entities, Components, and Links share one key space. */
export function keyOfRawItem(connectionId: ConnectionId, raw: RawItem): ItemKey {
  return entityKey(connectionId, raw.providerId);
}

/**
 * The Inventory with the Region of the entity and the Availability_Zone of the entity, where it
 * belongs to one, added where it does not hold them yet (step 7, Req 2.10).
 */
export function withEntityRegion(inventory: Inventory, entity: Entity): Inventory {
  const { region, availabilityZone: zone } = entity;
  const hasRegion = inventory.regions.some(({ name }) => name === region);
  const addsZone =
    zone !== undefined &&
    zone !== NO_ZONE &&
    !inventory.availabilityZones.some((known) => known.name === zone && known.region === region);
  if (hasRegion && !addsZone) {
    return inventory;
  }
  return {
    ...inventory,
    regions: hasRegion
      ? inventory.regions
      : [...inventory.regions, { name: region }].sort((a, b) => compareKeys(a.name, b.name)),
    availabilityZones: addsZone
      ? [...inventory.availabilityZones, { name: zone, region }].sort(
          (a, b) => compareKeys(a.region, b.region) || compareKeys(a.name, b.name),
        )
      : inventory.availabilityZones,
  };
}

function contextOf(input: ItemContext): Context {
  return {
    connectionId: input.connectionId,
    registry: input.registry,
    features: new Set(input.capabilitySet),
    problems: [],
  };
}

/** The pair relationships of a raw report, keyed, each other end once, in ascending order. */
function keyedPairs(
  connectionId: ConnectionId,
  pairs: Readonly<Record<KindName, ProviderId[]>> | undefined,
): PairAssociations | undefined {
  if (pairs === undefined) {
    return undefined;
  }
  const result: PairAssociations = {};
  let any = false;
  for (const name of Object.keys(pairs).sort(compareKeys) as KindName[]) {
    const keys = uniqueKeys(pairs[name], (id): ItemKey => entityKey(connectionId, id));
    if (keys.length > 0) {
      result[name] = keys;
      any = true;
    }
  }
  return any ? result : undefined;
}

function keyedEntity(connectionId: ConnectionId, raw: RawEntity, receivedAt: number): Entity {
  const groups = uniqueKeys(raw.groupEntities, (id) => entityKey(connectionId, id));
  const pairs = keyedPairs(connectionId, raw.pairAssociations);
  return {
    key: entityKey(connectionId, raw.providerId),
    providerId: raw.providerId,
    kind: raw.kind,
    name: raw.name,
    region: raw.region,
    ...(raw.availabilityZone !== undefined ? { availabilityZone: raw.availabilityZone } : {}),
    healthSignals: stamp(raw.healthSignals, receivedAt),
    fields: copyFields(raw.fields),
    ...(groups.length > 0 ? { groupEntities: groups } : {}),
    ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
  };
}

/**
 * Step 1 and the keys of one reported item: the item, not yet checked, or undefined where no
 * enabled declaration declares its kind or the Capability_Set admits it (Req 9.10, 9.11).
 */
function keyedItem(input: NormalizeItemInput, context: Context): InventoryItem | undefined {
  const { raw, registry, connectionId, receivedAt } = input;
  switch (raw.category) {
    case "entity":
    case "fallback-resource": {
      const fallbackKind = registry.fallbackKind();
      const entity: RawEntity | undefined =
        raw.category === "entity"
          ? raw
          : fallbackKind === undefined
            ? undefined
            : fallbackEntity(raw, fallbackKind);
      if (entity === undefined) {
        return undefined;
      }
      const kind = kindIn(registry, entity.kind, "entity");
      if (kind === undefined || !admits(context, kind, "reported")) {
        return undefined;
      }
      return { category: "entity", item: keyedEntity(connectionId, entity, receivedAt) };
    }
    case "component": {
      const kind = kindIn(registry, raw.kind, "component");
      if (kind === undefined || !admits(context, kind, "reported")) {
        return undefined;
      }
      const pairs = keyedPairs(connectionId, raw.pairAssociations);
      return {
        category: "component",
        item: {
          key: componentKey(connectionId, raw.providerId),
          providerId: raw.providerId,
          kind: raw.kind,
          name: raw.name,
          entityKey: entityKey(connectionId, raw.entityProviderId),
          panelFace: kind.decl.panelFace,
          healthSignals: stamp(raw.healthSignals, receivedAt),
          fields: copyFields(raw.fields),
          groupEntities: uniqueKeys(raw.groupEntities, (id) => entityKey(connectionId, id)),
          ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
        },
      };
    }
    case "link": {
      const kind = kindIn(registry, raw.kind, "link");
      if (kind === undefined || !admits(context, kind, "reported")) {
        return undefined;
      }
      const groups = uniqueKeys(raw.groupEntities, (id) => entityKey(connectionId, id));
      return {
        category: "link",
        item: {
          key: linkKey(connectionId, raw.providerId),
          providerId: raw.providerId,
          kind: raw.kind,
          endpoints: [
            componentKey(connectionId, raw.endpoints[0]),
            componentKey(connectionId, raw.endpoints[1]),
          ],
          healthSignals: stamp(raw.healthSignals, receivedAt),
          fields: copyFields(raw.fields),
          ...(groups.length > 0 ? { groupEntities: groups } : {}),
        },
      };
    }
  }
}

type Find = (key: ItemKey) => InventoryItem | undefined;

/** Whether the item stays, is skipped and recorded, or is of a kind that no declaration declares. */
type Standing = "kept" | "skipped" | "undeclared";

/** The kind under which Association_Kinds name the item, as `IndexedItem.endKind` gives it. */
function endKindOf(registry: ExtensionRegistry, entry: InventoryItem): KindName | undefined {
  return entry.category === "entity"
    ? kindIn(registry, entry.item.kind, "entity")?.equipmentKind
    : entry.item.kind;
}

/** Step 3 for one Component. */
function componentStanding(context: Context, component: Component, find: Find): Standing {
  const kind = kindIn(context.registry, component.kind, "component");
  if (kind === undefined) {
    return "undeclared";
  }
  const named = component.entityKey;
  const owner = find(named);
  const recorded = { key: component.key, raw: { kind: component.kind } };
  if (owner === undefined || owner.category !== "entity") {
    recordComponent(
      context,
      recorded,
      named,
      "no-entity",
      `the Inventory holds no entity ${named}`,
    );
    return "skipped";
  }
  const equipmentKind = kindIn(context.registry, owner.item.kind, "entity")?.equipmentKind;
  if (equipmentKind === undefined || !kind.decl.equipmentKinds.includes(equipmentKind)) {
    const equipment =
      equipmentKind === undefined ? "has no Equipment" : `has Equipment of kind ${equipmentKind}`;
    recordComponent(
      context,
      recorded,
      named,
      "equipment-kind-not-listed",
      `its ${owner.item.kind} entity ${named} ${equipment}, which the Component_Kind does not list`,
    );
    return "skipped";
  }
  return "kept";
}

/** Step 4 for one Link. */
function linkStanding(context: Context, link: Link, find: Find): Standing {
  const kind = kindIn(context.registry, link.kind, "link");
  if (kind === undefined) {
    return "undeclared";
  }
  /** A Component of the Inventory with the Data_Hall of its entity's Region. */
  const endpoint = (key: ComponentKey): { component: Component; hall: DataHallId } | undefined => {
    const found = find(key);
    if (found === undefined || found.category !== "component") {
      return undefined;
    }
    const owner = find(found.item.entityKey);
    if (owner === undefined || owner.category !== "entity") {
      return undefined;
    }
    return { component: found.item, hall: dataHallId(context.connectionId, owner.item.region) };
  };
  const endpoints: [ComponentKey, ComponentKey] = [link.endpoints[0], link.endpoints[1]];
  const [firstKey, secondKey] = endpoints;
  const first = endpoint(firstKey);
  const second = endpoint(secondKey);
  const listed = (component: Component) => kind.decl.componentKinds.includes(component.kind);
  let skip: { reason: LinkSkipReason; detail: string } | undefined;
  if (first === undefined || second === undefined) {
    const absent = first === undefined ? firstKey : secondKey;
    skip = { reason: "component-absent", detail: `the Inventory holds no Component ${absent}` };
  } else if (!listed(first.component) || !listed(second.component)) {
    const unlisted = listed(first.component) ? second.component : first.component;
    skip = {
      reason: "component-kind-not-listed",
      detail:
        `its Component ${unlisted.key} is of kind ${unlisted.kind}, ` +
        "which the Link_Kind does not list",
    };
  } else if (firstKey === secondKey) {
    skip = { reason: "self-connection", detail: `it connects the Component ${firstKey} to itself` };
  } else if (first.hall !== second.hall) {
    skip = {
      reason: "different-data-halls",
      detail: `its Components lie in the Data_Halls ${first.hall} and ${second.hall}`,
    };
  }
  if (skip === undefined) {
    return "kept";
  }
  recordLink(
    context,
    { key: link.key, raw: { kind: link.kind } },
    endpoints,
    skip.reason,
    skip.detail,
  );
  return "skipped";
}

/** Step 5 for the memberships of one member: the kept ones, the same list where all are kept. */
function checkGroups(
  context: Context,
  member: IndexedItem,
  groups: readonly EntityKey[] | undefined,
  find: Find,
  keepAbsent: (key: ItemKey) => boolean,
): readonly EntityKey[] | undefined {
  if (groups === undefined || groups.length === 0) {
    return groups;
  }
  const byGroupKind = membershipKindsByGroupKind(context.registry);
  const kept: EntityKey[] = [];
  for (const groupKey of groups) {
    const group = find(groupKey);
    if (group === undefined && keepAbsent(groupKey)) {
      kept.push(groupKey);
      continue;
    }
    if (group === undefined || group.category !== "entity") {
      recordMembership(
        context,
        member.key,
        groupKey,
        "group-entity-absent",
        "the Inventory holds no such entity",
      );
      continue;
    }
    const groupKind = group.item.kind;
    const kinds = byGroupKind.get(groupKind) ?? [];
    if (kinds.length === 0) {
      recordMembership(
        context,
        member.key,
        groupKey,
        "group-entity-kind-mismatch",
        `the group entity is of kind ${groupKind}, the group entity kind of no membership Association_Kind`,
      );
      continue;
    }
    const matching = kinds.filter(
      ({ decl }) => member.endKind !== undefined && decl.memberKinds.includes(member.endKind),
    );
    if (matching.length === 0) {
      recordMembership(
        context,
        member.key,
        groupKey,
        "member-kind-not-allowed",
        `the member is of kind ${kindText(member)}, which no membership Association_Kind of ` +
          `group entities of kind ${groupKind} lists as a member kind`,
      );
      continue;
    }
    if (matching.some(({ kind }) => admits(context, kind, member.source))) {
      kept.push(groupKey);
    }
  }
  return kept.length === groups.length ? groups : kept;
}

/** Step 6 for the relationships of one holder: the kept ones, the same object where all are kept. */
function checkPairs(
  context: Context,
  holder: IndexedItem,
  pairs: PairAssociations | undefined,
  find: Find,
  keepAbsent: (key: ItemKey) => boolean,
): PairAssociations | undefined {
  if (pairs === undefined) {
    return undefined;
  }
  const result: PairAssociations = {};
  let any = false;
  let changed = false;
  for (const name of Object.keys(pairs) as KindName[]) {
    const others = pairs[name] ?? [];
    const kind = kindIn(context.registry, name, "association");
    if (
      others.length === 0 ||
      kind === undefined ||
      !isPairDecl(kind.decl) ||
      !admits(context, kind, holder.source)
    ) {
      changed = true;
      continue;
    }
    const { decl } = kind;
    const skipAll = (reason: PairAssociationSkipReason, detail: string): void => {
      changed = true;
      for (const other of others) {
        recordPair(context, name, [holder.key, other], reason, detail);
      }
    };
    if (holder.endKind === undefined || !decl.holderKinds.includes(holder.endKind)) {
      skipAll(
        "holder-kind-not-allowed",
        `the holder is of kind ${kindText(holder)}, which ${name} does not allow at the holder end`,
      );
      continue;
    }
    if (decl.atMostOneOtherEnd === true && others.length > 1) {
      skipAll(
        "more-than-one-other-end",
        `the holder names ${others.length} other ends of ${name}, which allows at most one`,
      );
      continue;
    }
    const kept: ItemKey[] = [];
    for (const otherKey of others) {
      const other = find(otherKey);
      if (other === undefined) {
        if (keepAbsent(otherKey)) {
          kept.push(otherKey);
        } else {
          recordPair(
            context,
            name,
            [holder.key, otherKey],
            "other-end-absent",
            "the Inventory of the Cloud_Connection holds no such other end",
          );
        }
        continue;
      }
      const endKind = endKindOf(context.registry, other);
      if (endKind === undefined || !decl.otherEndKinds.includes(endKind)) {
        const otherText = kindText({
          key: otherKey,
          source: holder.source,
          endKind,
          entityKind: other.category === "entity" ? other.item.kind : undefined,
        });
        recordPair(
          context,
          name,
          [holder.key, otherKey],
          "other-end-kind-not-allowed",
          `the other end is of kind ${otherText}, which ${name} does not allow at the other end`,
        );
      } else {
        kept.push(otherKey);
      }
    }
    if (kept.length !== others.length) {
      changed = true;
    }
    if (kept.length > 0) {
      result[name] = kept;
      any = true;
    }
  }
  if (!changed) {
    return pairs;
  }
  return any ? result : undefined;
}

/** The records of a skipped Component or Link: its memberships and the relationships it holds. */
function recordSkippedRelationships(
  context: Context,
  key: ItemKey,
  groups: readonly EntityKey[] | undefined,
  pairs: PairAssociations | undefined,
  source: Source,
): void {
  for (const groupKey of groups ?? []) {
    recordMembership(context, key, groupKey, "member-absent", "the member was skipped");
  }
  for (const name of Object.keys(pairs ?? {}).sort(compareKeys) as KindName[]) {
    const kind = kindIn(context.registry, name, "association");
    if (kind === undefined || !isPairDecl(kind.decl) || !admits(context, kind, source)) {
      continue;
    }
    for (const other of pairs?.[name] ?? []) {
      recordPair(context, name, [key, other], "holder-absent", "the holder was skipped");
    }
  }
}

/** The item with its memberships and relationships replaced, in the shape that `normalize` gives. */
function withRelationships(
  entry: InventoryItem,
  groups: readonly EntityKey[] | undefined,
  pairs: PairAssociations | undefined,
): InventoryItem {
  const groupPart = groups !== undefined && groups.length > 0 ? { groupEntities: [...groups] } : {};
  const pairPart = pairs !== undefined ? { pairAssociations: pairs } : {};
  switch (entry.category) {
    case "entity": {
      const { groupEntities: _groups, pairAssociations: _pairs, ...rest } = entry.item;
      return { category: "entity", item: { ...rest, ...groupPart, ...pairPart } };
    }
    case "component": {
      const { pairAssociations: _pairs, ...rest } = entry.item;
      return {
        category: "component",
        item: { ...rest, groupEntities: [...(groups ?? [])], ...pairPart },
      };
    }
    case "link": {
      const { groupEntities: _groups, ...rest } = entry.item;
      return { category: "link", item: { ...rest, ...groupPart } };
    }
  }
}

/** Steps 3 to 6 for one item, with memberships and relationships of the source's kinds admitted. */
function check(
  entry: InventoryItem,
  input: ItemContext,
  context: Context,
  source: Source,
): ItemResult {
  const own = entry.item.key;
  const find: Find = (key) => (key === own ? entry : input.lookup(key));
  const pairs = entry.category === "link" ? undefined : entry.item.pairAssociations;
  let standing: Standing;
  switch (entry.category) {
    case "entity":
      standing =
        kindIn(context.registry, entry.item.kind, "entity") === undefined ? "undeclared" : "kept";
      break;
    case "component":
      standing = componentStanding(context, entry.item, find);
      break;
    case "link":
      standing = linkStanding(context, entry.item, find);
      break;
  }
  if (standing === "undeclared") {
    return { item: undefined, problems: [] };
  }
  if (standing === "skipped") {
    recordSkippedRelationships(context, own, entry.item.groupEntities, pairs, source);
    return { item: undefined, problems: context.problems };
  }
  const self: IndexedItem = {
    key: own,
    source,
    endKind: endKindOf(context.registry, entry),
    entityKind: entry.category === "entity" ? entry.item.kind : undefined,
  };
  const groups = checkGroups(context, self, entry.item.groupEntities, find, input.keepAbsent);
  const keptPairs =
    entry.category === "link"
      ? undefined
      : checkPairs(context, self, pairs, find, input.keepAbsent);
  const unchanged = groups === entry.item.groupEntities && keptPairs === pairs;
  return {
    item: unchanged ? entry : withRelationships(entry, groups, keptPairs),
    problems: context.problems,
  };
}

/**
 * Normalizes one item that a Change_Event or a read on request gives, against the Inventory that
 * it enters: keys it, keeps it only where its kind is declared and admitted, stamps its
 * Health_Signals with the receipt time, and checks its structure, memberships, and pair
 * relationships as `normalize` does (section header). Returns undefined where normalization skips
 * the item, with the problems recorded.
 */
export function normalizeItem(input: NormalizeItemInput): ItemResult {
  const context = contextOf(input);
  const entry = keyedItem(input, context);
  if (entry === undefined) {
    return { item: undefined, problems: [] };
  }
  return check(entry, input, context, "reported");
}

/**
 * Checks again one item that the Inventory holds, against the Inventory as it is now (section
 * header): returns the item itself where it still passes in full, the item with fewer memberships
 * or relationships where some no longer pass, or undefined where normalization would skip it.
 */
export function checkItem(entry: InventoryItem, input: ItemContext): ItemResult {
  return check(entry, input, contextOf(input), "topology");
}
