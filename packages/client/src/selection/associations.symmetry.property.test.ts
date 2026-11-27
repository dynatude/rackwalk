// Feature: hall-view, Property 15: Association and Link highlight symmetry.
// For all displayed states, settings of the View_Layers, Association_Kinds or Link_Kinds, and two
// Hall_Items, the first Hall_Item carries the highlight of the kind while the second is the
// Selected_Item exactly when the second carries the highlight of the kind while the first is the
// Selected_Item.
//
// **Validates: Requirements 5.16, 5.33**
//
// Each case is a set of public declarations (`arbPublicDeclarations`) and a sequence of backend
// states S0 to Sn over it with the `hall` parts between them (`arbStateSequence`), half of them
// dangling, as in Property 14. The displayed state starts as `fromLayoutAndState(S0)` and is
// advanced with `applyHallPart`. At each step one random set of View_Layers is on, and every
// Hall_Item of Sj is made the Selected_Item in turn: each Equipment item (an entity whose Equipment
// the Layout places), each Component, and each Link. Every highlight that a selection gives is
// recorded as a directed pair (selected, highlighted) under its kind, and each recorded pair must
// have its reverse recorded under the same kind.
//
// The pairs in scope follow the two criteria. For an Association_Kind (criterion 16), both ends are
// Hall_Items. For a Link_Kind (criterion 33), both ends are Equipment items or both are Components:
// a selected Equipment item highlights the other Component of a Link and that Component's
// Equipment (criterion 21), while a selected Component highlights only the other Component
// (criterion 22), so a pair of one Equipment item and one Component is one-way by design.
import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type ItemKey,
  type LayoutAndState,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import type { Gen } from "../../test/support/arb/hall-state.js";
import { arbStateSequence } from "../../test/support/arb/state-sequence.js";
import { applyHallPart } from "../state/apply-hall-part.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { resolveAssociations } from "./associations.js";

/** What a Hall_Item of Sj is, read from Sj itself. */
type ItemClass = "equipment" | "component" | "link";

function classify(state: LayoutAndState): Map<ItemKey, ItemClass> {
  const held = new Set<EntityKey>(state.entities.map((e) => e.key));
  const classes = new Map<ItemKey, ItemClass>();
  for (const row of state.dataHall.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        if (held.has(placement.entityKey)) classes.set(placement.entityKey, "equipment");
      }
    }
  }
  for (const component of state.components) classes.set(component.key, "component");
  for (const link of state.links) classes.set(link.key, "link");
  return classes;
}

/** Whether the pair of Hall_Items is in scope of the symmetry criterion of its category. */
function inScope(
  category: "association" | "link",
  a: ItemClass | undefined,
  b: ItemClass | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  if (category === "association") return true;
  return a === b && (a === "equipment" || a === "component");
}

/** The relationship that a recorded pair comes from, so the runs can be shown to be non-vacuous. */
function relationOf(
  decls: readonly ExtensionDeclarationPublic[],
  category: "association" | "link",
  kind: string,
  ends: ItemClass,
): string {
  if (category === "link") return `link-${ends}`;
  if (kind === COMPUTE_KINDS.hostingAssociation) return "hosting";
  const membership = decls.some((d) =>
    d.associationKinds.some((k) => k.name === kind && k.membershipGroupEntityKind !== undefined),
  );
  return membership ? "membership" : "pair";
}

const SEP = "\u0000";

function checkStep(
  displayed: DisplayedState,
  state: LayoutAndState,
  decls: readonly ExtensionDeclarationPublic[],
  g: Gen,
  related: Set<string>,
): void {
  const classes = classify(state);
  const layered = decls.filter((d) => d.viewLayer !== undefined).map((d) => d.name);
  const layersOn = new Set<string>(g(fc.subarray, layered));

  // Every in-scope highlight as `${category} ${kind}${SEP}${selected}${SEP}${highlighted}`.
  const pairs = new Set<string>();
  for (const [selected, selectedClass] of classes) {
    const result = resolveAssociations(displayed, { kind: "item", key: selected }, layersOn, decls);
    for (const group of result.groups) {
      for (const member of group.members) {
        if (!inScope(group.category, selectedClass, classes.get(member))) continue;
        pairs.add(`${group.category} ${group.kind}${SEP}${selected}${SEP}${member}`);
        related.add(relationOf(decls, group.category, group.kind, selectedClass));
      }
    }
  }

  for (const pair of pairs) {
    const [kind, a, b] = pair.split(SEP) as [string, ItemKey, ItemKey];
    expect(
      pairs.has(`${kind}${SEP}${b}${SEP}${a}`),
      JSON.stringify({ kind, selected: a, highlighted: b, layersOn: [...layersOn] }),
    ).toBe(true);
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

describe("Property 15: Association and Link highlight symmetry", () => {
  it("highlights the first Hall_Item from the second exactly when it highlights the second from the first", () => {
    const related = new Set<string>();
    fc.assert(
      fc.property(arbCase, ({ decls, sequence, g }) => {
        const { states, parts } = sequence;
        const first = states[0];
        if (first === undefined) throw new Error("missing state");
        const displayed = fromLayoutAndState(first);
        checkStep(displayed, first, decls, g, related);
        for (const [j, part] of parts.entries()) {
          const next = states[j + 1];
          if (next === undefined) throw new Error("missing state");
          applyHallPart(displayed, part);
          checkStep(displayed, next, decls, g, related);
        }
      }),
      { numRuns: 150 },
    );
    // Every kind of relationship gave an in-scope pair in some run, so no case is vacuous.
    expect([...related].sort()).toEqual([
      "hosting",
      "link-component",
      "link-equipment",
      "membership",
      "pair",
    ]);
  });
});
