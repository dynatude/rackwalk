// Feature: hall-view, Property 8: Next_Issue ordering, facing, and wrap.
// For all displayed states, geometries, and cursors, `nextIssue` yields the Equipment items whose
// Health_State is Critical or Degraded, each exactly once across a full cycle, in order of
// Severity_Order and then Row, Rack, and Rack_Slot position, returning the first such item after
// the cursor and wrapping to the first after the last, and omitting every Healthy or Unknown
// Equipment item; when the cursor item is no longer Critical or Degraded or has left the
// Data_Hall, `nextIssue` returns the first such item that the order places after the cursor's
// recorded position and Health_State, wrapping to the first when none follows; and the face
// selected for an Equipment item is the Rear_Panel exactly when a Component whose Panel_Face is
// rear determines that Equipment item's Health_State and the Front_Panel otherwise, independently
// of which View_Layers are on.
//
// **Validates: Requirements 2.8, 4.22**
//
// The oracle reads the generated `LayoutAndState` directly, not the displayed state: the order
// filters its placements by `health.equipment` and sorts them by Severity_Order, Row position and
// identifier, Rack position and identifier, first Rack_Slot, and entity key; the face follows the
// Introduction of requirements.md over the wire Components and the `countsTowardEquipment` of the
// declaration structure. `nextIssue` takes no View_Layer input, so the View_Layer independence is
// checked by turning the `viewLayer` of every declaration on or off and comparing the targets.
//
// Three in four declaration sets add Extensions whose first Component_Kind is a counted rear one
// on some Equipment_Kinds, so rear-determined Health_States are frequent; the item statuses are
// drawn uniformly, so half the Equipment items are Critical or Degraded. Counters check that the
// cases often hold several issues, rear targets, and cursors that recovered or left.
//
// The Layouts are the zone Layouts of task 23.2 (`arbZoneLayoutAndState`): up to five zones,
// grouped or interleaved by Row position. The order follows the Row positions, not the
// Zone_Blocks of the geometry (decisions item 44), and a counter checks that the cases often hold
// several issues in a Layout whose block order differs from its Row position order.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  LayoutAndState,
  PanelFace,
  RackId,
  RowId,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbPublicDeclarations,
  buildPublicDeclarations,
  type PublicDeclarationSet,
} from "../../test/support/arb/declarations.js";
import { arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { arbZoneLayoutAndState, blockOrderDiffers } from "../../test/support/arb/zone-order.js";
import { EYE_HEIGHT, type HallGeometry, isWalkable, placeHall } from "../geometry/place-hall.js";
import { distance3, dot3, headingDirection, scale3, toFloor } from "../geometry/vec.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { INTERACTION_DISTANCE } from "./face-panel.js";
import {
  issueCursor,
  type NextIssueCursor,
  type NextIssueTarget,
  nextIssue,
} from "./next-issue.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

// ---- Declaration sets biased toward rear Components that count -------------------------------

type Blueprint = Parameters<typeof buildPublicDeclarations>[0][number];
type ComponentBlueprint = Blueprint["components"][number];

/** A fresh empty list for each value, so no two blueprints share one. */
function none<T>(): fc.Arbitrary<T[]> {
  return fc.constant(null).map((): T[] => []);
}

const arbPicks = fc.array(fc.nat({ max: 1_000 }), { minLength: 1, maxLength: 3 });

const arbRearCounted: fc.Arbitrary<ComponentBlueprint> = fc.record({
  panelFace: fc.constant<PanelFace>("rear"),
  countsTowardEquipment: fc.constant(true),
  equipmentPicks: arbPicks,
  fields: none(),
});

const arbAnyComponent: fc.Arbitrary<ComponentBlueprint> = fc.record({
  panelFace: fc.constantFrom<PanelFace>("front", "rear"),
  countsTowardEquipment: fc.boolean(),
  equipmentPicks: arbPicks,
  fields: none(),
});

const arbBiasedBlueprint: fc.Arbitrary<Blueprint> = fc.record({
  equipment: fc.array(
    fc.record({
      height: fc.integer({ min: 1, max: 3 }),
      zoned: fc.boolean(),
      fields: none(),
    }),
    { maxLength: 2 },
  ),
  plainEntityKinds: none(),
  components: fc
    .tuple(arbRearCounted, fc.array(arbAnyComponent, { maxLength: 2 }))
    .map(([rear, rest]) => [rear, ...rest]),
  links: none(),
  pairs: none(),
  memberships: none(),
  viewLayer: fc.boolean(),
});

const arbDeclarationSet: fc.Arbitrary<PublicDeclarationSet> = fc.oneof(
  { weight: 1, arbitrary: arbPublicDeclarations() },
  {
    weight: 3,
    arbitrary: fc
      .array(arbBiasedBlueprint, { minLength: 1, maxLength: 2 })
      .map(buildPublicDeclarations),
  },
);

type CursorChange = "none" | "recover-healthy" | "recover-unknown" | "leave";

interface Case {
  set: PublicDeclarationSet;
  response: LayoutAndState;
  options: Parameters<typeof placeHall>[1];
  cursorPick: number;
  change: CursorChange;
}

const arbCase: fc.Arbitrary<Case> = arbDeclarationSet.chain((set) =>
  fc.record({
    set: fc.constant(set),
    response: arbZoneLayoutAndState(set, { maxPerKind: 4, maxComponentsPerEntity: 3 }),
    options: arbGeometryOptions(),
    cursorPick: fc.nat(),
    change: fc.constantFrom<CursorChange>("none", "recover-healthy", "recover-unknown", "leave"),
  }),
);

// ---- The oracle --------------------------------------------------------------------------------

type IssueHealth = "Critical" | "Degraded";

/** One Equipment item with its Row, Rack, and Rack_Slot position and a Critical or Degraded state. */
interface OracleEntry {
  key: EntityKey;
  health: IssueHealth;
  rowPosition: number;
  row: RowId;
  rackPosition: number;
  rack: RackId;
  firstSlot: number;
}

const SEVERITY_RANK: Record<IssueHealth, number> = { Critical: 0, Degraded: 1 };

function text(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function oracleCompare(a: OracleEntry, b: OracleEntry): number {
  return (
    SEVERITY_RANK[a.health] - SEVERITY_RANK[b.health] ||
    a.rowPosition - b.rowPosition ||
    text(a.row, b.row) ||
    a.rackPosition - b.rackPosition ||
    text(a.rack, b.rack) ||
    a.firstSlot - b.firstSlot ||
    text(a.key, b.key)
  );
}

/** Every placed Equipment item of the response whose entity it holds, with its recorded health. */
function placedItems(response: LayoutAndState): OracleEntry[] {
  const entities = new Set<EntityKey>(response.entities.map((e) => e.key));
  const items: OracleEntry[] = [];
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        if (!entities.has(placement.entityKey)) continue;
        const state = response.health.equipment[placement.entityKey]?.state;
        items.push({
          key: placement.entityKey,
          // A cursor on an item that is neither Critical nor Degraded counts as Critical.
          health: state === "Degraded" ? "Degraded" : "Critical",
          rowPosition: row.position,
          row: row.id,
          rackPosition: rack.position,
          rack: rack.id,
          firstSlot: placement.firstSlot,
        });
      }
    }
  }
  return items;
}

/** The Critical and Degraded Equipment items of the response, in Next_Issue order. */
function oracleOrder(response: LayoutAndState): OracleEntry[] {
  return placedItems(response)
    .filter((item) => {
      const state = response.health.equipment[item.key]?.state;
      return state === "Critical" || state === "Degraded";
    })
    .sort(oracleCompare);
}

/** The item after the recorded cursor: by key while it is in the order, else by position; wraps. */
function oracleNext(
  order: readonly OracleEntry[],
  recorded: OracleEntry | null,
): OracleEntry | undefined {
  if (order.length === 0) return undefined;
  if (recorded === null) return order[0];
  const at = order.findIndex((entry) => entry.key === recorded.key);
  if (at >= 0) return order[(at + 1) % order.length];
  return order.find((entry) => oracleCompare(entry, recorded) > 0) ?? order[0];
}

/** The face of the Introduction: rear when a rear Component determines the Health_State. */
function oracleFace(
  set: PublicDeclarationSet,
  response: LayoutAndState,
  key: EntityKey,
): PanelFace {
  const state = response.health.equipment[key]?.state;
  const countedKinds = new Set(
    set.structure.componentKinds.filter((ck) => ck.countsTowardEquipment).map((ck) => ck.name),
  );
  const sameState = response.components.filter(
    (c) =>
      c.entityKey === key &&
      countedKinds.has(c.kind) &&
      response.health.items[c.key]?.state === state,
  );
  const rear = sameState.some((c) => c.panelFace === "rear");
  const front = sameState.some((c) => c.panelFace === "front");
  const entity = response.health.items[key]?.state === state;
  return rear && !front && !entity ? "rear" : "front";
}

// ---- Changing the cursor item ------------------------------------------------------------------

/** The response with the cursor item recovered or removed from the Data_Hall. */
function withChange(
  response: LayoutAndState,
  key: EntityKey,
  change: CursorChange,
): LayoutAndState {
  const next = structuredClone(response);
  if (change === "recover-healthy") {
    next.health.equipment[key] = { state: "Healthy" };
  } else if (change === "recover-unknown") {
    next.health.equipment[key] = { state: "Unknown", reason: { inputs: [] } };
  } else if (change === "leave") {
    const removed = new Set<ComponentKey>(
      next.components.filter((c) => c.entityKey === key).map((c) => c.key),
    );
    for (const row of next.dataHall.rows) {
      for (const rack of row.racks) {
        rack.placements = rack.placements.filter((p) => p.entityKey !== key);
      }
    }
    next.entities = next.entities.filter((e) => e.key !== key);
    next.components = next.components.filter((c) => !removed.has(c.key));
    next.links = next.links.filter((l) => !l.endpoints.some((end) => removed.has(end)));
    next.associations = next.associations.filter(
      (rel) => !rel.keys.some((end) => end === key || removed.has(end as ComponentKey)),
    );
    delete next.health.equipment[key];
    delete next.health.items[key];
    for (const component of removed) delete next.health.items[component];
  }
  return next;
}

// ---- Helpers -----------------------------------------------------------------------------------

/** Activates the Next_Issue_Control `count` times from the cursor. */
function walk(
  state: DisplayedState,
  geometry: HallGeometry,
  decls: readonly ExtensionDeclarationPublic[],
  cursor: NextIssueCursor | null,
  count: number,
): NextIssueTarget[] {
  const targets: NextIssueTarget[] = [];
  let at = cursor;
  for (let i = 0; i < count; i++) {
    const target = nextIssue(state, geometry, at, decls);
    if (target === undefined) break;
    targets.push(target);
    at = target.cursor;
  }
  return targets;
}

/** The declarations with every View_Layer turned the other way: declared ones off, others on. */
function toggledLayers(decls: readonly ExtensionDeclarationPublic[]): ExtensionDeclarationPublic[] {
  return decls.map((decl) => {
    const { viewLayer, ...rest } = decl;
    return viewLayer === undefined ? { ...rest, viewLayer: `Toggled ${decl.name}` } : rest;
  });
}

/** The pose stands in the Walkable_Area within Interaction_Distance and looks at the panel. */
function expectFacesPanel(geometry: HallGeometry, target: NextIssueTarget): void {
  const placed = geometry.equipment.get(target.entityKey);
  expect(placed).toBeDefined();
  if (placed === undefined) return;
  const panel = target.face === "front" ? placed.frontFace : placed.rearFace;
  const p = target.pose.position;
  expect(p.y).toBe(EYE_HEIGHT);
  expect(isWalkable(geometry, toFloor(p))).toBe(true);
  expect(distance3(p, panel.center)).toBeLessThanOrEqual(INTERACTION_DISTANCE);
  const toPose = { x: p.x - panel.center.x, y: 0, z: p.z - panel.center.z };
  expect(dot3(toPose, panel.normal)).toBeGreaterThan(0);
  expect(Math.abs(dot3(toPose, panel.right))).toBeLessThanOrEqual(panel.width / 2 + 1e-9);
  expect(dot3(headingDirection(target.pose.heading), scale3(panel.normal, -1))).toBeCloseTo(1, 9);
}

// ---- The property ------------------------------------------------------------------------------

describe("Feature: hall-view, Property 8: Next_Issue ordering, facing, and wrap", () => {
  it(
    "visits each Critical or Degraded Equipment item once in order, faces the right panel, wraps, and continues from a recorded cursor",
    () => {
      let runsWithSeveral = 0;
      let runsWithRear = 0;
      let runsWithFront = 0;
      let continuedAfterChange = 0;
      let blocksOutOfPositionOrder = 0;

      fc.assert(
        fc.property(arbCase, ({ set, response, options, cursorPick, change }) => {
          const state = fromLayoutAndState(response);
          const geometry = placeHall(state.layout, options);
          const order = oracleOrder(response);

          // A full cycle from no cursor, then the wrap to the first item.
          const targets = walk(state, geometry, set.declarations, null, order.length + 1);
          const first = order[0];
          if (first === undefined) {
            expect(targets).toEqual([]);
          } else {
            expect(targets.map((t) => t.entityKey)).toEqual([
              ...order.map((entry) => entry.key),
              first.key,
            ]);
            for (const target of targets) {
              expect(target.face).toBe(oracleFace(set, response, target.entityKey));
              expectFacesPanel(geometry, target);
              expect(target.cursor).toEqual(issueCursor(state, target.entityKey));
            }
          }
          if (order.length >= 2) runsWithSeveral += 1;
          if (order.length >= 2 && blockOrderDiffers(response)) blocksOutOfPositionOrder += 1;
          if (targets.some((t) => t.face === "rear")) runsWithRear += 1;
          if (targets.some((t) => t.face === "front")) runsWithFront += 1;

          // The same targets whichever View_Layers are on.
          expect(
            walk(state, geometry, toggledLayers(set.declarations), null, order.length + 1),
          ).toEqual(targets);

          // A cursor on any Equipment item (a Next_Issue target or a focused item), after the
          // item stays, recovers, or leaves the Data_Hall.
          const placed = placedItems(response);
          const recorded = placed[cursorPick % Math.max(1, placed.length)];
          if (recorded === undefined) return;
          const cursor = issueCursor(state, recorded.key);
          expect(cursor).toBeDefined();
          if (cursor === undefined) return;
          expect(cursor.health).toBe(recorded.health);

          const changed = change === "none" ? response : withChange(response, recorded.key, change);
          const changedState = fromLayoutAndState(changed);
          const changedGeometry = placeHall(changedState.layout, options);
          const changedOrder = oracleOrder(changed);
          const expected = oracleNext(changedOrder, recorded);
          const actual = nextIssue(changedState, changedGeometry, cursor, set.declarations);
          expect(actual?.entityKey).toBe(expected?.key);
          if (actual !== undefined) {
            expect(actual.face).toBe(oracleFace(set, changed, actual.entityKey));
            expectFacesPanel(changedGeometry, actual);
          }
          if (change !== "none" && changedOrder.length > 0) continuedAfterChange += 1;
        }),
        { numRuns: NUM_RUNS },
      );

      // The cases often hold several issues, rear and front targets, and changed cursor items.
      expect(runsWithSeveral).toBeGreaterThanOrEqual(NUM_RUNS / 3);
      expect(runsWithRear).toBeGreaterThanOrEqual(NUM_RUNS / 4);
      expect(runsWithFront).toBeGreaterThanOrEqual(NUM_RUNS / 3);
      expect(continuedAfterChange).toBeGreaterThanOrEqual(NUM_RUNS / 4);
      expect(blocksOutOfPositionOrder).toBeGreaterThanOrEqual(NUM_RUNS / 10);
    },
    TEST_TIMEOUT_MS,
  );
});
