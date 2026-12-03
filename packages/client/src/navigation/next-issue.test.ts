import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  HealthState,
  KindName,
  LayoutAndState,
  Rack,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { placeHall } from "../geometry/place-hall.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { facePanel } from "./face-panel.js";
import { issueCursor, issueOrder, type NextIssueCursor, nextIssue } from "./next-issue.js";

const key = (name: string) => `c1:${name}` as EntityKey;
const e1 = key("e1");
const e2 = key("e2");
const e3 = key("e3");
const e4 = key("e4");
const e5 = key("e5");
const e6 = key("e6");
const e5Port = "c1:e5-p1" as ComponentKey;

const decls: ExtensionDeclarationPublic[] = [
  {
    name: "sample",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [
      {
        name: "Port" as KindName,
        panelFace: "rear",
        countsTowardEquipment: true,
        appearanceId: "sample-port",
        fields: [],
        features: [],
      },
    ],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

/** The Health_States of the Equipment items; e5's rear Port determines its Health_State. */
const HEALTH: Record<EntityKey, HealthState> = {
  [e1]: "Degraded",
  [e2]: "Critical",
  [e3]: "Healthy",
  [e4]: "Critical",
  [e5]: "Degraded",
  [e6]: "Unknown",
};

function entry(state: HealthState): HealthEntry {
  return state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
}

/**
 * Row 1 holds Rack A (e1 in slot 1, e2 in slot 5) and Rack B (e3, e6); Row 2 holds Rack C (e4 in
 * slot 1, e5 in slot 2). The Rows and Racks are listed out of position order. `omit` leaves
 * Equipment items out of the Data_Hall.
 */
function stateOf(health: Record<EntityKey, HealthState>, omit: EntityKey[] = []): DisplayedState {
  const rack = (id: string, position: number, items: [EntityKey, number][]): Rack => ({
    id: id as RackId,
    position,
    rackKind: "Rack" as KindName,
    slotCount: 20,
    placements: items
      .filter(([k]) => !omit.includes(k))
      .map(([entityKey, firstSlot]) => ({
        entityKey,
        equipmentKind: "Server" as KindName,
        firstSlot,
        slotSpan: 1,
      })),
  });
  const present = [e1, e2, e3, e4, e5, e6].filter((k) => !omit.includes(k));
  const response: LayoutAndState = {
    racksPerRow: 20,
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: [
        {
          id: "row-2" as RowId,
          position: 2,
          availabilityZone: "az-2",
          racks: [
            rack("C", 1, [
              [e5, 2],
              [e4, 1],
            ]),
          ],
        },
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: "az-1",
          racks: [
            rack("B", 2, [
              [e3, 1],
              [e6, 2],
            ]),
            rack("A", 1, [
              [e2, 5],
              [e1, 1],
            ]),
          ],
        },
      ],
    },
    entities: present.map((k) => ({
      key: k,
      providerId: k,
      kind: "Server_Entity" as KindName,
      name: k,
      region: "region-1",
      healthSignals: [],
      fields: {},
    })),
    components: omit.includes(e5)
      ? []
      : [
          {
            key: e5Port,
            providerId: e5Port,
            kind: "Port" as KindName,
            name: "p1",
            entityKey: e5,
            panelFace: "rear",
            healthSignals: [],
            fields: {},
            groupEntities: [],
          },
        ],
    links: [],
    associations: [],
    health: {
      dataHall: entry("Critical"),
      rows: {},
      racks: {},
      equipment: Object.fromEntries(present.map((k) => [k, entry(health[k] ?? "Healthy")])),
      items: {
        ...Object.fromEntries(
          present.map((k) => [k, entry(k === e5 ? "Healthy" : (health[k] ?? "Healthy"))]),
        ),
        [e5Port]: entry(health[e5] ?? "Healthy"),
      },
    },
    capabilitySet: [],
    operations: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
  return fromLayoutAndState(response);
}

/** Activates the Next_Issue_Control `count` times from the cursor and lists the targets. */
function walk(state: DisplayedState, cursor: NextIssueCursor | null, count: number): EntityKey[] {
  const geometry = placeHall(state.layout);
  const keys: EntityKey[] = [];
  let at = cursor;
  for (let i = 0; i < count; i++) {
    const target = nextIssue(state, geometry, at, decls);
    if (target === undefined) break;
    keys.push(target.entityKey);
    at = target.cursor;
  }
  return keys;
}

describe("issueOrder", () => {
  it("orders the Critical and Degraded Equipment by Severity_Order, Row, Rack, and Rack_Slot", () => {
    const state = stateOf(HEALTH);
    const order = issueOrder(state, placeHall(state.layout));
    expect(order.map((item) => item.entityKey)).toEqual([e2, e4, e1, e5]);
    expect(order.map((item) => item.health)).toEqual([
      "Critical",
      "Critical",
      "Degraded",
      "Degraded",
    ]);
  });
});

describe("nextIssue", () => {
  it("starts at the first item, visits each once, and wraps to the first after the last", () => {
    expect(walk(stateOf(HEALTH), null, 5)).toEqual([e2, e4, e1, e5, e2]);
  });

  it("returns undefined when no Equipment item is Critical or Degraded", () => {
    const state = stateOf({});
    expect(nextIssue(state, placeHall(state.layout), null, decls)).toBeUndefined();
  });

  it("faces the Rear_Panel when a rear Component determines the Health_State", () => {
    const state = stateOf(HEALTH);
    const geometry = placeHall(state.layout);
    const e1Cursor = issueCursor(state, e1) ?? null;
    const target = nextIssue(state, geometry, e1Cursor, decls);
    expect(target?.entityKey).toBe(e5);
    expect(target?.face).toBe("rear");
    expect(target?.pose).toEqual(facePanel(geometry, e5, "rear"));

    const first = nextIssue(state, geometry, null, decls);
    expect(first?.entityKey).toBe(e2);
    expect(first?.face).toBe("front");
    expect(first?.pose).toEqual(facePanel(geometry, e2, "front"));
  });

  it("continues from the recorded position when the cursor item is no longer an issue", () => {
    const before = stateOf(HEALTH);
    const e4Cursor = issueCursor(before, e4) ?? null;
    // e4 recovers: no Critical item follows Row 2, so the first Degraded item comes next.
    expect(walk(stateOf({ ...HEALTH, [e4]: "Healthy" }), e4Cursor, 1)).toEqual([e1]);

    const e1Cursor = issueCursor(before, e1) ?? null;
    expect(walk(stateOf({ ...HEALTH, [e1]: "Unknown" }), e1Cursor, 1)).toEqual([e5]);
  });

  it("continues from the recorded position when the cursor item has left the Data_Hall", () => {
    const before = stateOf(HEALTH);
    expect(walk(stateOf(HEALTH, [e2]), issueCursor(before, e2) ?? null, 1)).toEqual([e4]);
    // Nothing follows the last position, so the order wraps to the first item.
    expect(walk(stateOf(HEALTH, [e5]), issueCursor(before, e5) ?? null, 1)).toEqual([e2]);
  });

  it("counts a focused Equipment item that is neither Critical nor Degraded as Critical", () => {
    const state = stateOf(HEALTH);
    const focused = issueCursor(state, e3);
    expect(focused?.health).toBe("Critical");
    // e3 sits in Row 1, Rack B: the next Critical item after it is e4 in Row 2.
    expect(walk(state, focused ?? null, 1)).toEqual([e4]);
    expect(issueCursor(state, key("absent"))).toBeUndefined();
  });
});
