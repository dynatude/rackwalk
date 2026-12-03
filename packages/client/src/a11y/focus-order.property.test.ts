// Feature: hall-view, Property 21: Keyboard focus order and the Focus_Switch_Key restore.
// For all displayed states and starting focus, pressing Tab in the Hall_View moves focus to the
// next Equipment item in Row, Rack, and Rack_Slot order keeping the same panel face, and pressing
// Tab on a panel in Interactive_Mode visits that panel's Components, controls, and the Links of
// each drawn Component, with each such Link directly after its Component; and pressing the
// Focus_Switch_Key to the Overlay_Panels and back returns focus to the Hall_View target that last
// had focus when that target is still shown.
//
// **Validates: Requirements 9.2, 9.7, 9.8, 9.14**
//
// Each case is a set of public declarations (`arbPublicDeclarations`) and the Layout and state of
// one Data_Hall over it (`arbLayoutAndState`); half the states are dangling, so some placements
// name an entity that the state does not hold. The Rows, Racks, and placements are listed in a
// random wire order before `fromLayoutAndState`, and the oracles read the wire state. The
// Layouts are the zone Layouts of task 23.2 (`arbZoneLayoutAndState`): up to five zones, grouped
// or interleaved by Row position, so the Zone_Block order and the Row position order can differ;
// the Equipment order follows the Row positions (decisions item 44):
//
// - Equipment order (9.2): the held entities of the placements, sorted by Row position, Rack
//   position, and first Rack_Slot. Tab and Shift+Tab from no focus visit all of them, forwards or
//   backwards, on the Front_Panel, then leave. From a random starting target (a panel, Component,
//   Link, or control of a placed or a removed Equipment item, on either face) they visit the rest
//   of the order on the start's face, then leave; a start that the order does not hold enters at
//   the first (or last) Equipment item.
// - Panel order (9.14): for a panel with its Components and one or two controls in random display
//   order and a random subset of the Links as drawn, the order holds the entries in display order,
//   and directly after each Component exactly the drawn Links that end at it, in key order, and
//   nothing else. Tab and Shift+Tab from the panel walk that order and then leave.
// - Focus_Switch_Key (9.7, 9.8): a random sequence of focus moves, Focus_Switch_Key presses, and
//   the panel leaving and re-entering Interactive_Mode. From the Hall_View the key goes to the
//   Overlay_Panels; from there it returns to the target that last had focus when it is shown, to
//   its panel when only the panel is shown, and to the canvas otherwise.
import type { ComponentKey, EntityKey, LayoutAndState, Link, LinkKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { type Gen, pick } from "../../test/support/arb/hall-state.js";
import { arbZoneLayoutAndState, blockOrderDiffers } from "../../test/support/arb/zone-order.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  FocusModel,
  type HallFocusTarget,
  type InteractivePanel,
  isHallTargetShown,
  nextEquipmentFocus,
  type PanelEntry,
  type PanelEntryFocus,
  type PanelFocus,
  type PanelRef,
  panelTabOrder,
  previousEquipmentFocus,
  tabInHall,
} from "./focus-order.js";

const FACES = ["front", "rear"] as const;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A canonical identifier of a focus target, for comparisons that ignore property order. */
function targetId(target: HallFocusTarget): string {
  const head = `${target.kind}|${target.entityKey}|${target.face}`;
  switch (target.kind) {
    case "panel":
      return head;
    case "component":
      return `${head}|${target.key}`;
    case "link":
      return `${head}|${target.key}|${target.after}`;
    case "control":
      return `${head}|${target.id}`;
  }
}

function panelFocus(ref: PanelRef): PanelFocus {
  return { kind: "panel", entityKey: ref.entityKey, face: ref.face };
}

/** The oracle Equipment order of 9.2, read from the wire state. */
function expectedEquipmentOrder(state: LayoutAndState): EntityKey[] {
  const held = new Set<string>(state.entities.map((e) => e.key));
  const rows = [...state.dataHall.rows].sort(
    (a, b) => a.position - b.position || compareText(a.id, b.id),
  );
  const order: EntityKey[] = [];
  for (const row of rows) {
    const racks = [...row.racks].sort((a, b) => a.position - b.position || compareText(a.id, b.id));
    for (const rack of racks) {
      const placements = [...rack.placements].sort(
        (a, b) => a.firstSlot - b.firstSlot || compareText(a.entityKey, b.entityKey),
      );
      for (const placement of placements) {
        if (held.has(placement.entityKey)) order.push(placement.entityKey);
      }
    }
  }
  return order;
}

function shuffled<T>(g: Gen, list: readonly T[]): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = g(fc.nat, { max: i });
    const a = copy[i];
    const b = copy[j];
    if (a === undefined || b === undefined) continue;
    copy[i] = b;
    copy[j] = a;
  }
  return copy;
}

/** The state with its Rows, Racks, and placements listed in a random wire order. */
function withShuffledLayout(g: Gen, state: LayoutAndState): LayoutAndState {
  return {
    ...state,
    dataHall: {
      ...state.dataHall,
      rows: shuffled(g, state.dataHall.rows).map((row) => ({
        ...row,
        racks: shuffled(g, row.racks).map((rack) => ({
          ...rack,
          placements: shuffled(g, rack.placements),
        })),
      })),
    },
  };
}

function goneKey(state: LayoutAndState): EntityKey {
  return `${state.dataHall.connectionId}:gone` as EntityKey;
}

/** A starting target: a panel, Component, Link, or control of a placed or a removed Equipment item. */
function genStartTarget(g: Gen, state: LayoutAndState): HallFocusTarget {
  const placed = state.dataHall.rows.flatMap((row) =>
    row.racks.flatMap((rack) => rack.placements.map((p) => p.entityKey)),
  );
  const entityKey =
    placed.length === 0 || g(fc.nat, { max: 3 }) === 0 ? goneKey(state) : pick(g, placed);
  const ref: PanelRef = { entityKey, face: pick(g, FACES) };
  const component = `${entityKey}-port` as ComponentKey;
  switch (g(fc.nat, { max: 3 })) {
    case 0:
      return panelFocus(ref);
    case 1:
      return { ...ref, kind: "component", key: component };
    case 2:
      return { ...ref, kind: "link", key: `${entityKey}-cable` as LinkKey, after: component };
    default:
      return { ...ref, kind: "control", id: "details" };
  }
}

/** Presses Tab (or Shift+Tab) from `start` until focus leaves; the visited targets. */
function walk(
  displayed: DisplayedState,
  start: HallFocusTarget | null,
  interactive: InteractivePanel | null,
  backwards: boolean,
  limit: number,
): { visited: HallFocusTarget[]; left: boolean } {
  const visited: HallFocusTarget[] = [];
  let current = start;
  for (let step = 0; step <= limit; step += 1) {
    const result = tabInHall(displayed, current, interactive, backwards);
    if (result.kind === "leave") return { visited, left: true };
    visited.push(result.target);
    current = result.target;
  }
  return { visited, left: false };
}

// ---- Equipment order (9.2) ---------------------------------------------------------------------

function checkEquipmentWalk(
  g: Gen,
  displayed: DisplayedState,
  wire: LayoutAndState,
  covered: Set<string>,
): void {
  const order = expectedEquipmentOrder(wire);
  const panels = (keys: readonly EntityKey[], face: "front" | "rear") =>
    keys.map((entityKey) => panelFocus({ entityKey, face }));

  // From no focus, focus enters at the first (or last) Equipment item on its Front_Panel.
  for (const backwards of [false, true]) {
    const expected = backwards ? [...order].reverse() : order;
    const result = walk(displayed, null, null, backwards, order.length);
    expect(result).toEqual({ visited: panels(expected, "front"), left: true });
  }

  // From a random start, keeping the start's face. A panel in Interactive_Mode on the other face
  // (or none) leaves the Equipment walk unchanged.
  const start = genStartTarget(g, wire);
  const interactive: InteractivePanel | null =
    order.length > 0 && g(fc.boolean)
      ? {
          panel: { entityKey: pick(g, order), face: start.face === "front" ? "rear" : "front" },
          order: [],
        }
      : null;
  const at = order.indexOf(start.entityKey);
  const forward = at < 0 ? order : order.slice(at + 1);
  const backward = at < 0 ? [...order].reverse() : order.slice(0, at).reverse();
  const context = targetId(start);

  expect(nextEquipmentFocus(displayed, start), context).toEqual(
    forward[0] === undefined ? undefined : panelFocus({ entityKey: forward[0], face: start.face }),
  );
  expect(previousEquipmentFocus(displayed, start), context).toEqual(
    backward[0] === undefined
      ? undefined
      : panelFocus({ entityKey: backward[0], face: start.face }),
  );
  expect(walk(displayed, start, interactive, false, order.length), context).toEqual({
    visited: panels(forward, start.face),
    left: true,
  });
  expect(walk(displayed, start, interactive, true, order.length), context).toEqual({
    visited: panels(backward, start.face),
    left: true,
  });

  covered.add(`walk ${start.face}`);
  covered.add(at < 0 ? "start not held" : `start ${start.kind}`);
}

// ---- Panel order (9.14) ------------------------------------------------------------------------

function entryOf(target: PanelEntryFocus): PanelEntry | undefined {
  switch (target.kind) {
    case "component":
      return { kind: "component", key: target.key };
    case "control":
      return { kind: "control", id: target.id };
    case "link":
      return undefined;
  }
}

/** Draws a panel of a drawable Equipment item and checks its tab order; the panel in Interactive_Mode. */
function checkPanel(
  g: Gen,
  displayed: DisplayedState,
  wire: LayoutAndState,
  covered: Set<string>,
): InteractivePanel | null {
  const order = expectedEquipmentOrder(wire);
  if (order.length === 0) return null;
  const held = new Set<string>(order);
  // Prefer a panel that shows Components, so the Links after them are exercised.
  const owned = wire.components.filter((c) => held.has(c.entityKey));
  const owner = owned.length > 0 && g(fc.nat, { max: 3 }) > 0 ? pick(g, owned) : undefined;
  const ref: PanelRef =
    owner === undefined
      ? { entityKey: pick(g, order), face: pick(g, FACES) }
      : { entityKey: owner.entityKey, face: owner.panelFace };

  const componentKeys = [
    ...new Set(
      wire.components
        .filter((c) => c.entityKey === ref.entityKey && c.panelFace === ref.face)
        .map((c) => c.key),
    ),
  ];
  const controls = Array.from({ length: g(fc.integer, { min: 1, max: 2 }) }, (_, i) => `ctl-${i}`);
  const entries: PanelEntry[] = shuffled(g, [
    ...componentKeys.map((key): PanelEntry => ({ kind: "component", key })),
    ...controls.map((id): PanelEntry => ({ kind: "control", id })),
  ]);
  const drawn: Link[] = wire.links.filter(() => g(fc.boolean));
  const tabOrder = panelTabOrder({ ...ref, entries }, drawn);
  const context = JSON.stringify({ ref, entries, drawn: drawn.map((l) => l.key) });

  // Every target belongs to the panel, and the Components and controls keep display order.
  for (const target of tabOrder) {
    expect(target.entityKey, context).toBe(ref.entityKey);
    expect(target.face, context).toBe(ref.face);
  }
  expect(
    tabOrder.map(entryOf).filter((entry) => entry !== undefined),
    context,
  ).toEqual(entries);

  // Directly after each entry come exactly the drawn Links that end at it, in key order.
  let i = 0;
  while (i < tabOrder.length) {
    const entry = tabOrder[i];
    i += 1;
    if (entry === undefined) break;
    expect(entry.kind, context).not.toBe("link");
    const following: LinkKey[] = [];
    for (let next = tabOrder[i]; next?.kind === "link"; next = tabOrder[i]) {
      expect(next.after, context).toBe(entry.kind === "component" ? entry.key : undefined);
      following.push(next.key);
      i += 1;
    }
    const expected =
      entry.kind === "component"
        ? [
            ...new Set(
              drawn.filter((link) => link.endpoints.includes(entry.key)).map((link) => link.key),
            ),
          ].sort(compareText)
        : [];
    expect(following, context).toEqual(expected);
    if (following.length > 0) covered.add("link after component");
  }

  // Tab and Shift+Tab from the panel walk the tab order and then leave the canvas.
  const interactive: InteractivePanel = { panel: ref, order: tabOrder };
  expect(walk(displayed, panelFocus(ref), interactive, false, tabOrder.length), context).toEqual({
    visited: tabOrder,
    left: true,
  });
  expect(walk(displayed, panelFocus(ref), interactive, true, tabOrder.length), context).toEqual({
    visited: [...tabOrder].reverse(),
    left: true,
  });
  return interactive;
}

// ---- Focus_Switch_Key (9.7, 9.8) ---------------------------------------------------------------

function checkFocusSwitch(
  g: Gen,
  displayed: DisplayedState,
  wire: LayoutAndState,
  opened: InteractivePanel | null,
  covered: Set<string>,
): void {
  const resolved = new Set<string>(expectedEquipmentOrder(wire));
  let interactive = opened;
  const ids = () => new Set((interactive?.order ?? []).map(targetId));
  /** The oracle of a shown target: a drawable panel, or an entry of the open panel's tab order. */
  const shown = (target: HallFocusTarget): boolean =>
    resolved.has(target.entityKey) && (target.kind === "panel" || ids().has(targetId(target)));

  const placed = wire.dataHall.rows.flatMap((row) =>
    row.racks.flatMap((rack) => rack.placements.map((p) => p.entityKey)),
  );
  const pool: HallFocusTarget[] = [
    ...[...placed, goneKey(wire)].flatMap((entityKey) =>
      FACES.map((face) => panelFocus({ entityKey, face })),
    ),
    ...(opened?.order ?? []),
  ];
  if (opened !== null) {
    pool.push({ ...opened.panel, kind: "control", id: "not-on-panel" });
  }

  const model = new FocusModel();
  let region: "hall" | "overlays" = "hall";
  let last: HallFocusTarget | null = null;
  const steps = g(fc.integer, { min: 1, max: 14 });
  for (let step = 0; step < steps; step += 1) {
    const action = g(fc.nat, { max: 6 });
    if (action <= 1) {
      const target = pick(g, pool);
      model.focusHall(target);
      region = "hall";
      last = target;
    } else if (action === 2) {
      model.focusHall(null);
      region = "hall";
    } else if (action === 3) {
      model.focusOverlays();
      region = "overlays";
    } else if (action === 6) {
      // The panel leaves or re-enters Interactive_Mode.
      interactive = interactive === null ? opened : null;
    } else {
      const result = model.switchFocus((t) => isHallTargetShown(displayed, t, interactive));
      if (region === "hall") {
        expect(result).toEqual({ region: "overlays" });
        region = "overlays";
      } else {
        region = "hall";
        let expected: HallFocusTarget | null = null;
        if (last === null) {
          covered.add("restore without target");
        } else if (shown(last)) {
          expected = last;
          covered.add(last.kind === "panel" ? "restore panel target" : "restore entry target");
        } else if (last.kind !== "panel" && shown(panelFocus(last))) {
          expected = panelFocus(last);
          covered.add("restore panel of entry");
        } else {
          covered.add("restore canvas");
        }
        expect(result, JSON.stringify({ last, interactive: interactive?.panel })).toEqual({
          region: "hall",
          target: expected,
        });
      }
    }
    expect(model.region).toBe(region);
    expect(model.lastHallTarget).toEqual(last);
  }
}

// ---- The property ------------------------------------------------------------------------------

const arbCase = fc
  .boolean()
  .chain((dangling) =>
    arbPublicDeclarations().chain((set) => arbZoneLayoutAndState(set, { dangling })),
  );

describe("Property 21: Keyboard focus order and the Focus_Switch_Key restore", () => {
  it("walks Equipment and panel tab orders and restores the last Hall_View target", () => {
    const covered = new Set<string>();
    fc.assert(
      fc.property(arbCase, fc.gen(), (generated, g) => {
        if (expectedEquipmentOrder(generated).length >= 2 && blockOrderDiffers(generated)) {
          covered.add("blocks out of position order");
        }
        const wire = withShuffledLayout(g, generated);
        const displayed = fromLayoutAndState(wire);
        checkEquipmentWalk(g, displayed, wire, covered);
        const opened = checkPanel(g, displayed, wire, covered);
        checkFocusSwitch(g, displayed, wire, opened, covered);
      }),
      { numRuns: 150 },
    );
    // Both faces, every start kind, Links after Components, and every restore outcome were
    // exercised, so no part of the property is vacuous.
    for (const outcome of [
      "walk front",
      "walk rear",
      "start not held",
      "start panel",
      "start component",
      "start link",
      "start control",
      "link after component",
      "restore without target",
      "restore panel target",
      "restore entry target",
      "restore panel of entry",
      "restore canvas",
      "blocks out of position order",
    ]) {
      expect([...covered], outcome).toContain(outcome);
    }
  });
});
