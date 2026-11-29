import type { ComponentKey, EntityKey, LinkKey, OperationName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  type FixedRow,
  fixedComponent,
  fixedHall,
  fixedHallResponse,
  fixedLink,
} from "../../test/support/fixed-hall.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  componentOperationControlId,
  equipmentFocusOrder,
  FocusModel,
  type HallFocusTarget,
  type InteractivePanel,
  isHallTargetShown,
  nextEquipmentFocus,
  nextPanelFocus,
  otherPanel,
  type PanelFocus,
  panelTabOrder,
  previousEquipmentFocus,
  tabInHall,
} from "./focus-order.js";

const key = (name: string) => `c1:${name}` as EntityKey;
const comp = (name: string) => `c1:${name}` as ComponentKey;
const link = (name: string) => `c1:${name}` as LinkKey;
const e1 = key("e1");
const e2 = key("e2");
const e3 = key("e3");
const e4 = key("e4");

/** Row 1: Rack B (position 2) holds e3, Rack A (position 1) holds e2 in slot 5 and e1 in slot 1; Row 2 holds e4. */
const ROWS: FixedRow[] = [
  {
    id: "row-1",
    racks: [
      { id: "B", position: 2, slotCount: 20, placements: [[e3, 1, 1]] },
      {
        id: "A",
        position: 1,
        slotCount: 20,
        placements: [
          [e2, 5, 1],
          [e1, 1, 1],
        ],
      },
    ],
  },
  { id: "row-2", racks: [{ id: "C", position: 1, slotCount: 20, placements: [[e4, 1, 1]] }] },
];

const panel = (entityKey: EntityKey, face: "front" | "rear" = "front"): PanelFocus => ({
  kind: "panel",
  entityKey,
  face,
});

describe("Equipment focus order (Requirement 9, criterion 2)", () => {
  const { state } = fixedHall(ROWS);

  it("walks Row, Rack, and Rack_Slot order and leaves after the last Equipment item", () => {
    expect(equipmentFocusOrder(state)).toEqual([e1, e2, e3, e4]);
    const visited: EntityKey[] = [];
    let current: HallFocusTarget | null = null;
    for (;;) {
      const next = nextEquipmentFocus(state, current);
      if (next === undefined) break;
      visited.push(next.entityKey);
      expect(next.face).toBe("front");
      current = next;
    }
    expect(visited).toEqual([e1, e2, e3, e4]);
  });

  it("keeps the rear face, also from a Component of a rear panel", () => {
    expect(nextEquipmentFocus(state, panel(e2, "rear"))).toEqual(panel(e3, "rear"));
    const onComponent: HallFocusTarget = {
      kind: "component",
      entityKey: e3,
      face: "rear",
      key: comp("p1"),
    };
    expect(nextEquipmentFocus(state, onComponent)).toEqual(panel(e4, "rear"));
  });

  it("walks backwards with Shift+Tab and leaves before the first Equipment item", () => {
    expect(previousEquipmentFocus(state, null)).toEqual(panel(e4));
    expect(previousEquipmentFocus(state, panel(e3, "rear"))).toEqual(panel(e2, "rear"));
    expect(previousEquipmentFocus(state, panel(e1))).toBeUndefined();
    expect(tabInHall(state, panel(e1), null, true)).toEqual({ kind: "leave" });
    expect(tabInHall(state, panel(e4), null)).toEqual({ kind: "leave" });
  });

  it("skips Equipment whose entity is not held, and enters at the first item from a removed one", () => {
    const response = fixedHallResponse(ROWS);
    response.entities = response.entities.filter((entity) => entity.key !== e2);
    const partial = fromLayoutAndState(response);
    expect(equipmentFocusOrder(partial)).toEqual([e1, e3, e4]);
    expect(nextEquipmentFocus(partial, panel(e1))).toEqual(panel(e3));
    expect(nextEquipmentFocus(partial, panel(key("gone"), "rear"))).toEqual(panel(e1, "rear"));
  });

  it("faces the other panel of the focused Equipment item", () => {
    expect(otherPanel(panel(e1))).toEqual(panel(e1, "rear"));
    expect(otherPanel({ kind: "control", entityKey: e1, face: "rear", id: "x" })).toEqual(
      panel(e1),
    );
  });
});

describe("Panel tab order (Requirement 9, criterion 14)", () => {
  const p1 = comp("p1");
  const p2 = comp("p2");
  const far = comp("far");
  const ref = { entityKey: e1, face: "rear" as const };
  const source = {
    ...ref,
    entries: [
      { kind: "component" as const, key: p1 },
      { kind: "component" as const, key: p2 },
      { kind: "control" as const, id: "front-panel" },
    ],
  };
  const drawn = [
    fixedLink(link("L2"), p1, far),
    fixedLink(link("L1"), far, p1),
    fixedLink(link("L3"), p2, p1),
    fixedLink(link("L4"), far, comp("other")),
  ];
  const order = panelTabOrder(source, drawn);

  it("puts each drawn Link directly after each of its Components on the panel", () => {
    expect(order).toEqual([
      { ...ref, kind: "component", key: p1 },
      { ...ref, kind: "link", key: link("L1"), after: p1 },
      { ...ref, kind: "link", key: link("L2"), after: p1 },
      { ...ref, kind: "link", key: link("L3"), after: p1 },
      { ...ref, kind: "component", key: p2 },
      { ...ref, kind: "link", key: link("L3"), after: p2 },
      { ...ref, kind: "control", id: "front-panel" },
    ]);
  });

  it("leaves out a Link that is not drawn", () => {
    const withoutLinks = panelTabOrder(source, []);
    expect(withoutLinks.map((t) => t.kind)).toEqual(["component", "component", "control"]);
  });

  it("puts a Component's Operation controls after its Links, before the next Component (vm-operations Req 8.2)", () => {
    const connect = "Connect_Interface" as OperationName;
    const disconnect = "Disconnect_Interface" as OperationName;
    const withOperations = panelTabOrder(
      {
        ...source,
        componentOperations: new Map([
          [p1, [disconnect, connect]],
          [comp("not-on-panel"), [connect]],
        ]),
      },
      drawn,
    );
    const control = (id: string) => ({ ...ref, kind: "control" as const, id });
    expect(withOperations).toEqual([
      { ...ref, kind: "component", key: p1 },
      { ...ref, kind: "link", key: link("L1"), after: p1 },
      { ...ref, kind: "link", key: link("L2"), after: p1 },
      { ...ref, kind: "link", key: link("L3"), after: p1 },
      control(componentOperationControlId(p1, disconnect)),
      control(componentOperationControlId(p1, connect)),
      { ...ref, kind: "component", key: p2 },
      { ...ref, kind: "link", key: link("L3"), after: p2 },
      control("front-panel"),
    ]);
  });

  it("walks the order from the panel and leaves past either end", () => {
    const { state } = fixedHall(ROWS);
    const interactive: InteractivePanel = { panel: ref, order };
    const start = panel(e1, "rear");
    expect(nextPanelFocus(order, start)).toEqual(order[0]);
    expect(nextPanelFocus(order, start, true)).toEqual(order[order.length - 1]);

    const visited: HallFocusTarget[] = [];
    let current: HallFocusTarget = start;
    for (;;) {
      const result = tabInHall(state, current, interactive);
      if (result.kind === "leave") break;
      visited.push(result.target);
      current = result.target;
    }
    expect(visited).toEqual(order);
    expect(tabInHall(state, order[0] ?? start, interactive, true)).toEqual({ kind: "leave" });
  });

  it("walks the Equipment order from a panel that is not in Interactive_Mode", () => {
    const { state } = fixedHall(ROWS);
    const interactive: InteractivePanel = { panel: { entityKey: e3, face: "rear" }, order: [] };
    expect(tabInHall(state, panel(e1, "rear"), interactive)).toEqual({
      kind: "focus",
      target: panel(e2, "rear"),
    });
  });
});

describe("FocusModel and the Focus_Switch_Key (Requirement 9, criteria 7, 8)", () => {
  const p1 = comp("p1");
  const { state } = fixedHall(ROWS, { components: [fixedComponent(p1, e1, "rear")] });
  const ref = { entityKey: e1, face: "rear" as const };
  const order = panelTabOrder({ ...ref, entries: [{ kind: "component", key: p1 }] }, []);
  const onComponent: HallFocusTarget = { ...ref, kind: "component", key: p1 };

  it("moves to the Overlay_Panels and back onto the target that last had focus", () => {
    const model = new FocusModel();
    model.focusHall(onComponent);
    const interactive: InteractivePanel = { panel: ref, order };
    expect(model.switchFocus(() => true)).toEqual({ region: "overlays" });
    expect(model.region).toBe("overlays");
    expect(model.switchFocus((t) => isHallTargetShown(state, t, interactive))).toEqual({
      region: "hall",
      target: onComponent,
    });
    expect(model.region).toBe("hall");
  });

  it("falls back to the panel when the target is gone but its panel is shown", () => {
    const model = new FocusModel();
    model.focusHall(onComponent);
    model.switchFocus(() => true);
    expect(model.switchFocus((t) => isHallTargetShown(state, t, null))).toEqual({
      region: "hall",
      target: panel(e1, "rear"),
    });
  });

  it("returns to the canvas when nothing that last had focus is shown", () => {
    const model = new FocusModel();
    model.focusHall(panel(key("gone")));
    model.focusOverlays();
    expect(model.switchFocus((t) => isHallTargetShown(state, t, null))).toEqual({
      region: "hall",
      target: null,
    });
  });

  it("keeps the last target when focus returns to the canvas without one", () => {
    const model = new FocusModel();
    model.focusHall(panel(e2));
    model.focusHall(null);
    expect(model.lastHallTarget).toEqual(panel(e2));
  });
});
