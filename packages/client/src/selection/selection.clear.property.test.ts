// Feature: hall-view, Property 16: Selection clears when its subject leaves or its layer turns off.
// For all displayed states and selections, removing from the displayed state the entity that the
// Selected_Item represents, the Component or Link that is the Selected_Item, or the
// Selected_Group_Entity clears the selection and leaves no Association_Highlight; and turning off
// the View_Layer of the Extension that declares the Link_Kind of a selected Link, or an
// Association_Kind through which Hall_Items belong to the Selected_Group_Entity, clears the
// selection and leaves no Association_Highlight.
//
// **Validates: Requirements 5.13, 5.14, 5.31, 5.32**
//
// Each case is a set of public declarations (`arbPublicDeclarations`) and a sequence of backend
// states S0 to Sn with the `hall` parts between them (`arbStateSequence`); half the sequences are
// dangling. The displayed state starts as `fromLayoutAndState(S0)` and is advanced with
// `applyHallPart`. At each state, every selection that `selectItem` and `selectGroupEntity` accept
// is taken in turn, and:
//
// - `clearSelection` clears it (5.13);
// - `reconcileAfterLayerOff` for each Extension clears it exactly when the selection is a Link of
//   a Link_Kind that the Extension declares (5.31), or a group entity of a kind that a membership
//   Association_Kind of the Extension names (5.32), and the Extension has a View_Layer;
// - `reconcileAfterDataHallList` clears it once the current Data_Hall leaves the list, which
//   removes every subject of the Data_Hall (Requirement 6, criterion 11);
// - after the next part, `reconcileAfterHallPart` clears it exactly when the next backend state
//   Sj+1 no longer holds its subject (5.14). The oracle reads Sj+1, not the displayed state.
//
// A transition that keeps the selection returns the same object. A cleared selection is
// `{ kind: "none" }`, and `resolveAssociations` gives it no group and no highlighted Hall_Item
// with every View_Layer that is still on.
import type {
  DataHallSummary,
  ExtensionDeclarationPublic,
  HallPart,
  ItemKey,
  LayoutAndState,
  LinkKey,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { arbStateSequence } from "../../test/support/arb/state-sequence.js";
import { applyHallPart } from "../state/apply-hall-part.js";
import type { DataHallListState } from "../state/data-hall-list.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { resolveAssociations } from "./associations.js";
import {
  clearSelection,
  NO_SELECTION,
  reconcileAfterDataHallList,
  reconcileAfterHallPart,
  reconcileAfterLayerOff,
  type SelectionTransition,
  selectGroupEntity,
  selectItem,
} from "./selection.js";
import type { Selection } from "./types.js";

/** Every selection that the transitions accept in the displayed state. */
function acceptedSelections(
  displayed: DisplayedState,
  state: LayoutAndState,
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
): Selection[] {
  const itemKeys: ItemKey[] = [
    ...state.entities.map((e) => e.key),
    ...state.components.map((c) => c.key),
    ...state.links.map((l) => l.key),
  ];
  const selections: Selection[] = [];
  for (const key of itemKeys) {
    const { selection } = selectItem(displayed, NO_SELECTION, key);
    if (selection.kind === "item") selections.push(selection);
  }
  for (const entity of state.entities) {
    const { selection } = selectGroupEntity(displayed, NO_SELECTION, entity.key, layersOn, decls);
    if (selection.kind === "group") selections.push(selection);
  }
  return selections;
}

/** The transition cleared the selection and no Association_Highlight is left (5.13, 5.14, 5.31, 5.32). */
function expectCleared(
  displayed: DisplayedState,
  result: SelectionTransition,
  layersOn: ReadonlySet<string>,
  decls: readonly ExtensionDeclarationPublic[],
  context: string,
): void {
  expect(result.selection, context).toEqual(NO_SELECTION);
  expect(result.layersToTurnOn, context).toEqual([]);
  const associations = resolveAssociations(displayed, result.selection, layersOn, decls);
  expect(associations.groups, context).toEqual([]);
  expect([...associations.highlighted], context).toEqual([]);
}

function expectKept(result: SelectionTransition, current: Selection, context: string): void {
  expect(result.selection, context).toBe(current);
  expect(result.layersToTurnOn, context).toEqual([]);
}

/** Whether the backend state holds the subject of the selection. */
function holdsSubject(state: LayoutAndState, selection: Selection): boolean {
  switch (selection.kind) {
    case "none":
      return false;
    case "group":
      return state.entities.some((e) => e.key === selection.key);
    case "item":
      return (
        state.entities.some((e) => e.key === selection.key) ||
        state.components.some((c) => c.key === selection.key) ||
        state.links.some((l) => l.key === selection.key)
      );
  }
}

/** Whether turning off the Extension's View_Layer clears the selection (5.31, 5.32). */
function layerOffClears(
  state: LayoutAndState,
  selection: Selection,
  decl: ExtensionDeclarationPublic,
): "link" | "group" | undefined {
  if (decl.viewLayer === undefined) return undefined;
  if (selection.kind === "item") {
    const link = state.links.find((l) => l.key === (selection.key as LinkKey));
    if (link !== undefined && decl.linkKinds.some((k) => k.name === link.kind)) return "link";
  }
  if (selection.kind === "group") {
    const entity = state.entities.find((e) => e.key === selection.key);
    if (
      entity !== undefined &&
      decl.associationKinds.some((k) => k.membershipGroupEntityKind === entity.kind)
    ) {
      return "group";
    }
  }
  return undefined;
}

function summaryOf(displayed: DisplayedState, state: LayoutAndState): DataHallSummary {
  return {
    id: displayed.dataHallId,
    regionName: "region",
    connectionId: state.dataHall.connectionId,
    connectionName: "connection",
    health: "Healthy",
  };
}

function checkStep(
  displayed: DisplayedState,
  state: LayoutAndState,
  next: LayoutAndState | undefined,
  part: HallPart | undefined,
  decls: readonly ExtensionDeclarationPublic[],
  covered: Set<string>,
): void {
  const allOn = new Set(decls.filter((d) => d.viewLayer !== undefined).map((d) => d.name));
  const selections = acceptedSelections(displayed, state, decls, allOn);
  const listed: DataHallListState = {
    dataHalls: new Map([[displayed.dataHallId, summaryOf(displayed, state)]]),
    declarations: [...decls],
  };
  const closed: DataHallListState = { dataHalls: new Map(), declarations: [...decls] };

  for (const selection of selections) {
    const context = JSON.stringify(selection);
    covered.add(`selected ${selection.kind}`);

    // The Clear_Selection_Control or Escape (5.13).
    expectCleared(displayed, clearSelection(selection), allOn, decls, context);

    // Turning off each View_Layer (5.31, 5.32).
    for (const decl of decls) {
      const result = reconcileAfterLayerOff(displayed, selection, decl.name, decls);
      const clears = layerOffClears(state, selection, decl);
      const layersOn = new Set([...allOn].filter((name) => name !== decl.name));
      if (clears === undefined) {
        expectKept(result, selection, `${context} off ${decl.name}`);
      } else {
        covered.add(`layer-off ${clears}`);
        expectCleared(displayed, result, layersOn, decls, `${context} off ${decl.name}`);
      }
    }

    // The current Data_Hall leaves the Data_Hall list (Req 6.11).
    expectKept(
      reconcileAfterDataHallList(selection, displayed.dataHallId, listed),
      selection,
      context,
    );
    expectCleared(
      displayed,
      reconcileAfterDataHallList(selection, displayed.dataHallId, closed),
      allOn,
      decls,
      context,
    );
  }

  if (next === undefined || part === undefined) return;

  // The subject leaves with the next `hall` part (5.14).
  applyHallPart(displayed, part);
  for (const selection of selections) {
    const context = `${JSON.stringify(selection)} after part`;
    const result = reconcileAfterHallPart(displayed, selection);
    if (holdsSubject(next, selection)) {
      covered.add(`kept ${selection.kind}`);
      expectKept(result, selection, context);
    } else {
      covered.add(`removed ${selection.kind}`);
      expectCleared(displayed, result, allOn, decls, context);
    }
  }
  expectKept(reconcileAfterHallPart(displayed, NO_SELECTION), NO_SELECTION, "no selection");
}

const arbCase = fc.boolean().chain((dangling) =>
  arbPublicDeclarations().chain((set) =>
    fc.record({
      decls: fc.constant(set.declarations),
      sequence: arbStateSequence(set, { dangling, minSteps: 1, maxSteps: 4 }),
    }),
  ),
);

describe("Property 16: Selection clears when its subject leaves or its layer turns off", () => {
  it("clears the selection and every Association_Highlight when the subject leaves or its View_Layer turns off", () => {
    const covered = new Set<string>();
    fc.assert(
      fc.property(arbCase, ({ decls, sequence }) => {
        const { states, parts } = sequence;
        const first = states[0];
        if (first === undefined) throw new Error("missing state");
        const displayed = fromLayoutAndState(first);
        for (const [j, state] of states.entries()) {
          checkStep(displayed, state, states[j + 1], parts[j], decls, covered);
        }
      }),
      { numRuns: 150 },
    );
    // Every clearing rule and both outcomes of a part were exercised, so no case is vacuous.
    expect([...covered].sort()).toEqual(
      [
        "kept group",
        "kept item",
        "layer-off group",
        "layer-off link",
        "removed group",
        "removed item",
        "selected group",
        "selected item",
      ].sort(),
    );
  });
});
