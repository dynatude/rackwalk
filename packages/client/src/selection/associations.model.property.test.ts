// Feature: hall-view, Property 14: Association resolution matches the relationship model.
// For all displayed states, settings of the View_Layers, and selections, the set of Hall_Items
// that carry the Association_Highlight of each Association_Kind or Link_Kind equals the set that
// the Hosting_Associations, pair Association_Kind relationships, Links, and group memberships of
// the displayed state relate to the selection through that kind, where a kind declared by an
// Extension that has a View_Layer is included only while that View_Layer is on and a kind of an
// Extension without a View_Layer is always included; and when the selection is a Group_Entity,
// the highlighted set equals the members of the Group_Entity in the current Data_Hall, read from
// the membership index rather than from any enumeration of co-member pairs.
//
// **Validates: Requirements 5.2, 5.3, 5.15, 5.20, 5.21, 5.22, 5.23, 5.27, 5.34, 6.13**
//
// Each case is a set of public declarations (`arbPublicDeclarations`) and a sequence of backend
// states S0 to Sn over it with the `hall` parts between them (`arbStateSequence`); the parts add
// and remove entities, Components, Links, pair relationships, Hosting_Associations, and group
// memberships (Requirement 6, criterion 13). Half the sequences are dangling, so the states hold
// references that do not resolve. The displayed state starts as `fromLayoutAndState(S0)` and is
// advanced with `applyHallPart`; after the part that reaches Sj, every selection is resolved
// against it and compared with the oracle, which reads Sj itself: its `associations` (the
// Hosting_Associations among them), its Links, and the `groupEntities` of its records, with the
// contract's `membersOfGroupEntity` for the members of a group entity. The oracle uses none of the
// indices of the displayed state.
//
// The selections at each step are every entity, Component, and Link of Sj as the Selected_Item
// (Host_Servers, VM_Servers, Extension Equipment, entities without Equipment, Components, Links),
// every entity of Sj as the Selected_Group_Entity, and a key that Sj does not hold both ways; each
// with its own random set of View_Layers that are on.
//
// The oracle follows the choices of `associations.ts` for references that do not resolve, which
// the requirements leave to design: a pair whose other end is not held, a Link with an endpoint
// Component that is absent or whose entity is absent, and a group entity whose record is absent
// relate nothing; the Equipment of a Component counts only where the Equipment is placed and its
// entity is held. The selection itself never carries an Association_Highlight.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type ItemKey,
  type KindName,
  type LayoutAndState,
  type Link,
  type MemberRecord,
  membersOfGroupEntity,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import type { Gen } from "../../test/support/arb/hall-state.js";
import { arbStateSequence } from "../../test/support/arb/state-sequence.js";
import { applyHallPart } from "../state/apply-hall-part.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { type AssociationResult, resolveAssociations, type Selection } from "./associations.js";

type Category = "association" | "link";

/** The highlighted Hall_Items by `${category} ${kind}`, each list in code-unit order. */
type Groups = Record<string, ItemKey[]>;

const slot = (category: Category, kind: KindName): string => `${category} ${kind}`;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sorted(keys: Iterable<ItemKey>): ItemKey[] {
  return [...keys].sort(compareText);
}

// ---------------------------------------------------------------------------------------------
// The oracle, over the backend state Sj
// ---------------------------------------------------------------------------------------------

/** Sj read into lookups; nothing here comes from the displayed state. */
interface Source {
  readonly state: LayoutAndState;
  readonly entities: Map<EntityKey, WireEntity>;
  readonly components: Map<ComponentKey, WireComponent>;
  readonly held: Set<ItemKey>;
  /** The entities whose Equipment the Layout places. */
  readonly placed: Set<EntityKey>;
  /** Every entity, Component, and Link record: the members that `membersOfGroupEntity` reads. */
  readonly records: MemberRecord[];
}

function readSource(state: LayoutAndState): Source {
  const entities = new Map(state.entities.map((e) => [e.key, e]));
  const components = new Map(state.components.map((c) => [c.key, c]));
  const held = new Set<ItemKey>([
    ...state.entities.map((e) => e.key),
    ...state.components.map((c) => c.key),
    ...state.links.map((l) => l.key),
  ]);
  const placed = new Set<EntityKey>();
  for (const row of state.dataHall.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        placed.add(placement.entityKey);
      }
    }
  }
  const records: MemberRecord[] = [...state.entities, ...state.components, ...state.links];
  return { state, entities, components, held, placed, records };
}

/** Whether the kind counts: declared by an Extension without a View_Layer or whose View_Layer is on, or undeclared. */
function kindCounts(
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
  category: Category,
  kind: KindName,
): boolean {
  for (const decl of decls) {
    const kinds = category === "association" ? decl.associationKinds : decl.linkKinds;
    if (kinds.some((k) => k.name === kind)) {
      return decl.viewLayer === undefined || layersOn.has(decl.name);
    }
  }
  return true;
}

/** The counting membership Association_Kinds whose group entities are of the entity kind. */
function membershipKindsOf(
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
  groupEntityKind: KindName,
): KindName[] {
  return decls.flatMap((decl) =>
    decl.associationKinds
      .filter(
        (k) =>
          k.membershipGroupEntityKind === groupEntityKind &&
          kindCounts(decls, layersOn, "association", k.name),
      )
      .map((k) => k.name),
  );
}

function isComponentResolved(src: Source, key: ComponentKey): boolean {
  const component = src.components.get(key);
  return component !== undefined && src.entities.has(component.entityKey);
}

function isLinkResolved(src: Source, link: Link): boolean {
  return isComponentResolved(src, link.endpoints[0]) && isComponentResolved(src, link.endpoints[1]);
}

/** What Requirement 5 relates to the selection in Sj, by kind (see the header). */
function oracle(
  src: Source,
  selection: Selection,
  layersOn: ReadonlySet<string>,
  decls: readonly ExtensionDeclarationPublic[],
): Groups {
  const found = new Map<string, Set<ItemKey>>();
  if (selection.kind === "none") {
    return {};
  }
  const subject: ItemKey = selection.key;
  const add = (category: Category, kind: KindName, key: ItemKey): void => {
    if (key === subject) return;
    const id = slot(category, kind);
    const set = found.get(id) ?? new Set<ItemKey>();
    set.add(key);
    found.set(id, set);
  };
  const counts = (category: Category, kind: KindName) =>
    kindCounts(decls, layersOn, category, kind);

  // The members of one group entity under each counting membership kind of its kind (5.20, 5.27).
  const addGroup = (group: EntityKey): void => {
    const record = src.entities.get(group);
    if (record === undefined) return;
    for (const kind of membershipKindsOf(decls, layersOn, record.kind)) {
      for (const member of membersOfGroupEntity(src.records, group)) {
        add("association", kind, member);
      }
    }
  };

  // The Equipment of a Component, where it is placed and its entity held (5.21, 5.23).
  const addEquipmentOf = (kind: KindName, componentKey: ComponentKey): void => {
    const component = src.components.get(componentKey);
    if (
      component !== undefined &&
      src.placed.has(component.entityKey) &&
      src.entities.has(component.entityKey)
    ) {
      add("link", kind, component.entityKey);
    }
  };

  const otherEnd = (link: Link, from: ComponentKey): ComponentKey =>
    link.endpoints[0] === from ? link.endpoints[1] : link.endpoints[0];

  if (selection.kind === "group") {
    addGroup(selection.key);
    return toGroups(found);
  }

  const key = selection.key;
  if (!src.held.has(key)) {
    return {};
  }

  // Pair Association_Kinds, the Hosting_Association among them, in both directions (5.2, 5.3, 5.20).
  for (const rel of src.state.associations) {
    if (!counts("association", rel.associationKind)) continue;
    const [a, b] = rel.keys;
    if (a === key && src.held.has(b)) add("association", rel.associationKind, b);
    if (b === key && src.held.has(a)) add("association", rel.associationKind, a);
  }

  // Memberships: the other members of each group entity of the item (5.20).
  const record =
    src.entities.get(key as EntityKey) ??
    src.components.get(key as ComponentKey) ??
    src.state.links.find((l) => l.key === key);
  for (const group of record?.groupEntities ?? []) {
    addGroup(group);
  }

  // Links (5.21 to 5.23).
  const countedLinks = src.state.links.filter(
    (l) => counts("link", l.kind) && isLinkResolved(src, l),
  );
  if (src.entities.has(key as EntityKey)) {
    for (const component of src.state.components) {
      if (component.entityKey !== key) continue;
      for (const link of countedLinks) {
        if (!link.endpoints.includes(component.key)) continue;
        const other = otherEnd(link, component.key);
        add("link", link.kind, other);
        addEquipmentOf(link.kind, other);
      }
    }
  } else if (src.components.has(key as ComponentKey)) {
    for (const link of countedLinks) {
      if (link.endpoints.includes(key as ComponentKey)) {
        add("link", link.kind, otherEnd(link, key as ComponentKey));
      }
    }
  } else {
    const link = countedLinks.find((l) => l.key === key);
    if (link !== undefined) {
      for (const endpoint of link.endpoints) {
        add("link", link.kind, endpoint);
        addEquipmentOf(link.kind, endpoint);
      }
    }
  }
  return toGroups(found);
}

function toGroups(found: Map<string, Set<ItemKey>>): Groups {
  const groups: Groups = {};
  for (const [id, members] of found) {
    if (members.size > 0) {
      groups[id] = sorted(members);
    }
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// The code under test, in the same shape
// ---------------------------------------------------------------------------------------------

/** The result as `Groups`, checking that no group is empty or repeated and that `highlighted` is their union. */
function groupsOf(result: AssociationResult): Groups {
  const groups: Groups = {};
  const union = new Set<ItemKey>();
  for (const group of result.groups) {
    const id = slot(group.category, group.kind);
    expect(groups[id], `group ${id} listed twice`).toBeUndefined();
    expect(group.members.length, `group ${id} is empty`).toBeGreaterThan(0);
    expect(new Set(group.members).size, `group ${id} repeats a member`).toBe(group.members.length);
    groups[id] = sorted(group.members);
    for (const member of group.members) union.add(member);
  }
  expect(sorted(result.highlighted)).toEqual(sorted(union));
  return groups;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/** The selections of one step (see the header). */
function selectionsOf(state: LayoutAndState): Selection[] {
  const missing = `${state.dataHall.connectionId}:not-held` as EntityKey;
  return [
    ...state.entities.map((e): Selection => ({ kind: "item", key: e.key })),
    ...state.components.map((c): Selection => ({ kind: "item", key: c.key })),
    ...state.links.map((l): Selection => ({ kind: "item", key: l.key })),
    ...state.entities.map((e): Selection => ({ kind: "group", key: e.key })),
    { kind: "item", key: missing },
    { kind: "group", key: missing },
    { kind: "none" },
  ];
}

/** The subject kinds that a step covered, so a failure report shows what was exercised. */
function subjectKind(src: Source, selection: Selection): string {
  if (selection.kind !== "item") return selection.kind;
  const entity = src.entities.get(selection.key as EntityKey);
  if (entity !== undefined) {
    if (entity.kind === COMPUTE_KINDS.host) return "host-server";
    if (entity.kind === COMPUTE_KINDS.vm) return "vm-server";
    return src.placed.has(entity.key) ? "extension-equipment" : "entity-without-equipment";
  }
  if (src.components.has(selection.key as ComponentKey)) return "component";
  return src.held.has(selection.key) ? "link" : "not-held";
}

/** The relationship that an expected group comes from: hosting, pair, membership, or link. */
function relationOf(decls: readonly ExtensionDeclarationPublic[], id: string): string {
  if (id.startsWith("link ")) return "link";
  const kind = id.slice("association ".length);
  if (kind === COMPUTE_KINDS.hostingAssociation) return "hosting";
  const membership = decls.some((d) =>
    d.associationKinds.some((k) => k.name === kind && k.membershipGroupEntityKind !== undefined),
  );
  return membership ? "membership" : "pair";
}

function checkStep(
  displayed: DisplayedState,
  state: LayoutAndState,
  decls: readonly ExtensionDeclarationPublic[],
  g: Gen,
  covered: Set<string>,
  related: Set<string>,
): void {
  const src = readSource(state);
  const layered = decls.filter((d) => d.viewLayer !== undefined).map((d) => d.name);
  const allOn = new Set(decls.map((d) => d.name));
  for (const selection of selectionsOf(state)) {
    covered.add(subjectKind(src, selection));
    const layersOn = new Set<string>(g(fc.subarray, layered));
    const actual = groupsOf(resolveAssociations(displayed, selection, layersOn, decls));
    const expected = oracle(src, selection, layersOn, decls);
    expect(actual, JSON.stringify({ selection, layersOn: [...layersOn] })).toEqual(expected);
    for (const id of Object.keys(expected)) {
      related.add(relationOf(decls, id));
    }

    // Requirement 5, criterion 34 in its own words: with the View_Layers of the group entity's
    // membership kinds on (criterion 26), the highlighted set is the members of the group entity.
    if (selection.kind === "group") {
      const record = src.entities.get(selection.key);
      const result = resolveAssociations(displayed, selection, allOn, decls);
      const expected =
        record === undefined || membershipKindsOf(decls, allOn, record.kind).length === 0
          ? []
          : membersOfGroupEntity(src.records, selection.key).filter((k) => k !== selection.key);
      expect(sorted(result.highlighted)).toEqual(sorted(expected));
    }
  }
}

const arbCase = fc.boolean().chain((dangling) =>
  arbPublicDeclarations().chain((set) =>
    fc.record({
      decls: fc.constant(set.declarations),
      sequence: arbStateSequence(set, { dangling, minSteps: 1, maxSteps: 4 }),
      g: fc.gen(),
    }),
  ),
);

describe("Property 14: Association resolution matches the relationship model", () => {
  it("highlights what the relationships of each displayed state relate to every selection", () => {
    const covered = new Set<string>();
    const related = new Set<string>();
    fc.assert(
      fc.property(arbCase, ({ decls, sequence, g }) => {
        const { states, parts } = sequence;
        const first = states[0];
        if (first === undefined) throw new Error("missing state");
        const displayed = fromLayoutAndState(first);
        checkStep(displayed, first, decls, g, covered, related);
        for (const [j, part] of parts.entries()) {
          const next = states[j + 1];
          if (next === undefined) throw new Error("missing state");
          applyHallPart(displayed, part);
          checkStep(displayed, next, decls, g, covered, related);
        }
      }),
      { numRuns: 150 },
    );
    // Every kind of relationship related something in some run, so no case is vacuous.
    expect([...related].sort(compareText)).toEqual(["hosting", "link", "membership", "pair"]);
    // Every kind of subject was exercised across the runs.
    expect([...covered].sort(compareText)).toEqual([
      "component",
      "entity-without-equipment",
      "extension-equipment",
      "group",
      "host-server",
      "link",
      "none",
      "not-held",
      "vm-server",
    ]);
  });
});
