// The association resolution of the Rackwalk_Client (hall-view design.md, Components and
// Interfaces, "Selection and associations"; Requirement 5, criteria 2, 3, 6, 15, 16, 20 to 23,
// 27, 33, 34; Requirement 10, criterion 18). Pure: it reads the displayed state and changes
// nothing. The module imports neither `three` nor the DOM (design choice 3).
//
// `resolveAssociations` relates the selection to the Hall_Items that carry an Association_Highlight:
// - Pair Association_Kind relationships, read from `pairsByItem` in both directions. The
//   Hosting_Association travels as such a pair (`[vmKey, hostKey]`, `wire.ts`), so a selected
//   Host_Server relates to the VM_Servers of its VMs and a selected VM_Server to the Host_Server of
//   its Host (criteria 2, 3, 20).
// - Membership Association_Kinds: the other members of each group entity of the Selected_Item,
//   read from `groupsByMember` and `membersByGroup` (criterion 20), and the members of a
//   Selected_Group_Entity, read from `membersByGroup` (criteria 27, 34). A group entity's kind
//   tells which membership Association_Kinds relate its members (`membershipGroupEntityKind`), and
//   each of them relates only the members whose record kind its `memberRecordKinds` lists, where
//   it lists them (network-topology design choice 20).
// - Links: for a selected Equipment item, the other Component of each Link at one of its
//   Components and that Component's Equipment unless it is the Selected_Item (criterion 21); for a
//   selected Component, the other Component of each Link at it (criterion 22); for a selected
//   Link, its two Components and their Equipment (criterion 23).
//
// A kind of an Extension that declares a View_Layer counts only while that View_Layer is on; a
// kind of an Extension without a View_Layer, the Hosting_Association among them, always counts
// (design choice 28; Requirement 10, criterion 18). A kind that no declaration names has no
// View_Layer either, so it always counts. A relationship with an unresolved end is left out: a pair
// whose other end the state does not hold (`isPairResolved`), a Link with an unresolved endpoint
// (`isLinkResolved`), a group entity whose record the state does not hold (its kind is unknown,
// as in the contract's `membershipPairs`), and the Equipment of a Component where that Equipment
// is not drawable (`isEquipmentResolved`). The Selected_Item itself never carries an
// Association_Highlight.
//
// The cost is proportional to the relationships of the selection, read from the indices, plus the
// members of the group entities involved; it never scans the Data_Hall.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  KindName,
  LinkKey,
} from "@rackwalk/contract";
import {
  type DisplayedState,
  holdsItem,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import type { Selection } from "./types.js";

export type { Selection } from "./types.js";

/** Whether a group relates through an Association_Kind or through a Link_Kind. */
export type AssociationCategory = "association" | "link";

/** The Associated_Items of one Association_Kind or Link_Kind, in code-unit order of their keys. */
export interface AssociationGroup {
  kind: KindName;
  category: AssociationCategory;
  members: ItemKey[];
}

export interface AssociationResult {
  /**
   * One group per Association_Kind or Link_Kind that relates at least one Hall_Item to the
   * selection, in declaration order (Extensions in the order of `decls`, each with its
   * Association_Kinds before its Link_Kinds), then kinds that no declaration names, by name.
   */
  groups: AssociationGroup[];
  /** Every Hall_Item of every group: the Hall_Items that carry an Association_Highlight. */
  highlighted: ReadonlySet<ItemKey>;
}

const EMPTY_RESULT: AssociationResult = { groups: [], highlighted: new Set() };

/**
 * The Associated_Items of the Selected_Item, or the members of the Selected_Group_Entity, grouped
 * by the Association_Kind or Link_Kind that relates them (see the header). `layersOn` holds the
 * names of the Extensions whose View_Layer is on (design choice 28).
 */
export function resolveAssociations(
  state: DisplayedState,
  selection: Selection,
  layersOn: ReadonlySet<string>,
  decls: readonly ExtensionDeclarationPublic[],
): AssociationResult {
  if (selection.kind === "none") {
    return EMPTY_RESULT;
  }
  const kinds = indexKinds(decls, layersOn);
  const found = new Found(selection.key);
  if (selection.kind === "item") {
    resolveItem(state, selection.key, kinds, found);
  } else {
    addGroupMembers(state, selection.key, kinds, found);
  }
  return found.result(kinds);
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

function resolveItem(state: DisplayedState, key: ItemKey, kinds: KindIndex, found: Found): void {
  if (!holdsItem(state, key)) {
    return;
  }

  // Pair Association_Kinds, the Hosting_Association among them (criteria 2, 3, 20).
  for (const entry of state.pairsByItem.get(key) ?? []) {
    if (kinds.counts("association", entry.kind) && holdsItem(state, entry.other)) {
      found.add("association", entry.kind, entry.other);
    }
  }

  // Membership Association_Kinds: the other members of the item's group entities (criterion 20),
  // under the Association_Kinds that list the item's own record kind.
  const ownKind = recordKindOf(state, key);
  for (const group of state.groupsByMember.get(key) ?? []) {
    addGroupMembers(state, group, kinds, found, ownKind ?? null);
  }

  // Links (criteria 21 to 23).
  if (state.entities.has(key as EntityKey)) {
    for (const component of state.componentsByEntity.get(key as EntityKey) ?? []) {
      for (const linkKey of state.linksByComponent.get(component) ?? []) {
        addLinkOtherEnd(state, linkKey, component, true, kinds, found);
      }
    }
  } else if (state.components.has(key as ComponentKey)) {
    for (const linkKey of state.linksByComponent.get(key as ComponentKey) ?? []) {
      addLinkOtherEnd(state, linkKey, key as ComponentKey, false, kinds, found);
    }
  } else {
    const link = state.links.get(key as LinkKey);
    if (link !== undefined && kinds.counts("link", link.kind) && isLinkResolved(state, link.key)) {
      for (const endpoint of link.endpoints) {
        found.add("link", link.kind, endpoint);
        addEquipmentOf(state, endpoint, link.kind, found);
      }
    }
  }
}

/**
 * The members of one group entity under each counting membership Association_Kind of its kind.
 * Where an Association_Kind lists `memberRecordKinds`, it takes only the members whose record kind
 * it lists, and, for a Selected_Item (`subjectKind` not `undefined`), only where it also lists the
 * Selected_Item's record kind; `null` stands for a Selected_Item whose kind is unknown
 * (network-topology design choice 20).
 */
function addGroupMembers(
  state: DisplayedState,
  group: EntityKey,
  kinds: KindIndex,
  found: Found,
  subjectKind?: KindName | null,
): void {
  const record = state.entities.get(group);
  if (record === undefined) {
    return;
  }
  const membershipKinds = kinds.membershipKindsOf(record.kind);
  if (membershipKinds.length === 0) {
    return;
  }
  const members = state.membersByGroup.get(group);
  if (members === undefined) {
    return;
  }
  for (const { name, memberRecordKinds } of membershipKinds) {
    if (
      memberRecordKinds !== undefined &&
      subjectKind !== undefined &&
      (subjectKind === null || !memberRecordKinds.has(subjectKind))
    ) {
      continue;
    }
    for (const member of members) {
      if (memberRecordKinds !== undefined) {
        const memberKind = recordKindOf(state, member);
        if (memberKind === undefined || !memberRecordKinds.has(memberKind)) {
          continue;
        }
      }
      found.add("association", name, member);
    }
  }
}

/** The kind of the entity, Component, or Link record that the state holds under the key. */
function recordKindOf(state: DisplayedState, key: ItemKey): KindName | undefined {
  return (
    state.entities.get(key as EntityKey)?.kind ??
    state.components.get(key as ComponentKey)?.kind ??
    state.links.get(key as LinkKey)?.kind
  );
}

/**
 * The other Component of the Link at `from`, and, when `withEquipment` holds, the Equipment of
 * that other Component, under the Link's Link_Kind.
 */
function addLinkOtherEnd(
  state: DisplayedState,
  linkKey: LinkKey,
  from: ComponentKey,
  withEquipment: boolean,
  kinds: KindIndex,
  found: Found,
): void {
  const link = state.links.get(linkKey);
  if (link === undefined || !kinds.counts("link", link.kind) || !isLinkResolved(state, linkKey)) {
    return;
  }
  const [a, b] = link.endpoints;
  const other = a === from ? b : a;
  found.add("link", link.kind, other);
  if (withEquipment) {
    addEquipmentOf(state, other, link.kind, found);
  }
}

/** The Equipment of the Component, given by its entity's key, where that Equipment is drawable. */
function addEquipmentOf(
  state: DisplayedState,
  componentKey: ComponentKey,
  linkKind: KindName,
  found: Found,
): void {
  const component = state.components.get(componentKey);
  if (component !== undefined && isEquipmentResolved(state, component.entityKey)) {
    found.add("link", linkKind, component.entityKey);
  }
}

// ---------------------------------------------------------------------------------------------
// The kinds of the declarations
// ---------------------------------------------------------------------------------------------

interface KindIndex {
  /** Whether the kind counts under the current View_Layers. */
  counts(category: AssociationCategory, kind: KindName): boolean;
  /** The counting membership Association_Kinds whose group entities are of the entity kind. */
  membershipKindsOf(groupEntityKind: KindName): readonly MembershipKindEntry[];
  /** The position of the kind in declaration order; undefined for a kind no declaration names. */
  rank(category: AssociationCategory, kind: KindName): number | undefined;
}

/** A membership Association_Kind and the record kinds of its members; absent, every record is. */
interface MembershipKindEntry {
  name: KindName;
  memberRecordKinds: ReadonlySet<KindName> | undefined;
}

function indexKinds(
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
): KindIndex {
  const declared = new Map<string, { rank: number; on: boolean }>();
  const membershipByGroupKind = new Map<KindName, MembershipKindEntry[]>();
  let rank = 0;
  for (const decl of decls) {
    const on = decl.viewLayer === undefined || layersOn.has(decl.name);
    for (const kind of decl.associationKinds) {
      declared.set(slot("association", kind.name), { rank: rank++, on });
      if (on && kind.membershipGroupEntityKind !== undefined) {
        const entry: MembershipKindEntry = {
          name: kind.name,
          memberRecordKinds:
            kind.memberRecordKinds === undefined ? undefined : new Set(kind.memberRecordKinds),
        };
        const list = membershipByGroupKind.get(kind.membershipGroupEntityKind);
        if (list === undefined) {
          membershipByGroupKind.set(kind.membershipGroupEntityKind, [entry]);
        } else {
          list.push(entry);
        }
      }
    }
    for (const kind of decl.linkKinds) {
      declared.set(slot("link", kind.name), { rank: rank++, on });
    }
  }
  return {
    counts: (category, kind) => declared.get(slot(category, kind))?.on ?? true,
    membershipKindsOf: (groupEntityKind) => membershipByGroupKind.get(groupEntityKind) ?? [],
    rank: (category, kind) => declared.get(slot(category, kind))?.rank,
  };
}

function slot(category: AssociationCategory, kind: KindName): string {
  return `${category}\u0000${kind}`;
}

// ---------------------------------------------------------------------------------------------
// Collecting the result
// ---------------------------------------------------------------------------------------------

/** The Hall_Items found so far, by kind; the subject of the selection is never added. */
class Found {
  private readonly groups = new Map<
    string,
    { kind: KindName; category: AssociationCategory; members: Set<ItemKey> }
  >();

  private readonly subject: ItemKey;

  constructor(subject: ItemKey) {
    this.subject = subject;
  }

  add(category: AssociationCategory, kind: KindName, key: ItemKey): void {
    if (key === this.subject) {
      return;
    }
    const id = slot(category, kind);
    const group = this.groups.get(id);
    if (group === undefined) {
      this.groups.set(id, { kind, category, members: new Set([key]) });
    } else {
      group.members.add(key);
    }
  }

  result(kinds: KindIndex): AssociationResult {
    if (this.groups.size === 0) {
      return EMPTY_RESULT;
    }
    const highlighted = new Set<ItemKey>();
    const groups: AssociationGroup[] = [];
    for (const group of this.groups.values()) {
      const members = [...group.members].sort(compareText);
      for (const member of members) {
        highlighted.add(member);
      }
      groups.push({ kind: group.kind, category: group.category, members });
    }
    groups.sort((x, y) => {
      const rx = kinds.rank(x.category, x.kind) ?? Number.POSITIVE_INFINITY;
      const ry = kinds.rank(y.category, y.kind) ?? Number.POSITIVE_INFINITY;
      return rx !== ry
        ? rx - ry
        : compareText(x.kind, y.kind) || compareText(x.category, y.category);
    });
    return { groups, highlighted };
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
