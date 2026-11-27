import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  HealthState,
  KindName,
  LinkKey,
  RackId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { placeHall } from "../geometry/place-hall.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  clearSummaryPick,
  healthSummary,
  type SummaryPick,
  summaryHighlight,
  summaryPickAfterLayerOff,
  toggleSummaryPick,
} from "./summary.js";

const ek = (name: string) => `c1:${name}` as EntityKey;
const ck = (name: string) => `c1:${name}` as ComponentKey;
const lk = (name: string) => `c1:${name}` as LinkKey;
const kind = (name: string) => name as KindName;

const h1 = ek("h1");
const h2 = ek("h2");
const h3 = ek("h3"); // placed, but its entity is absent: unresolved
const v1 = ek("v1");
const v2 = ek("v2");
const s1 = ek("s1");
const l1 = lk("l1");
const l2 = lk("l2");
const l3 = lk("l3"); // one endpoint is absent: unresolved

const HOST_SERVER = kind("Host_Server");
const VM_SERVER = kind("VM_Server");
const SWITCH = kind("Switch_Equipment");
const GENERIC = kind("Generic_Equipment");
const CABLE = kind("Cable");

function declaration(
  name: string,
  equipmentKinds: KindName[],
  linkKinds: KindName[],
  viewLayer?: string,
): ExtensionDeclarationPublic {
  return {
    name,
    entityKinds: [],
    equipmentKinds: equipmentKinds.map((k) => ({ name: k, height: 1, appearanceId: k })),
    rackKinds: [],
    componentKinds: [],
    linkKinds: linkKinds.map((k) => ({
      name: k,
      route: "overhead-trays",
      appearanceId: k,
      fields: [],
      features: [],
    })),
    associationKinds: [],
    ...(viewLayer !== undefined ? { viewLayer } : {}),
    operations: [],
  };
}

// The View_Layer display names differ from the Extension names, which key `layersOn` (design
// choice 28), so a test that passes would fail if the code keyed by the display name.
const decls: ExtensionDeclarationPublic[] = [
  declaration("compute", [HOST_SERVER, VM_SERVER], []),
  declaration("network", [SWITCH], [CABLE], "Network Layer"),
  declaration("generic", [GENERIC], [], "Generic Layer"),
];

function entry(state: HealthState): HealthEntry {
  return state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
}

/**
 * Row r1 holds Rack A (h1, h2, and the unresolved h3: Host_Servers) and Rack B (v1, v2:
 * VM_Servers); Row r2 holds Rack C (s1: Switch_Equipment). Cable l1 joins h1 to s1 and l2 joins v2
 * to s1; l3 ends at a Component that the state does not hold. s1 has no Health_State entry.
 */
function hall(): DisplayedState {
  const response = fixedHallResponse(
    [
      {
        id: "r1",
        racks: [
          {
            id: "A",
            position: 1,
            slotCount: 20,
            placements: [
              [h1, 1, 1],
              [h2, 3, 1],
              [h3, 5, 1],
            ],
          },
          {
            id: "B",
            position: 2,
            slotCount: 40,
            placements: [
              [v1, 1, 1],
              [v2, 2, 1],
            ],
          },
        ],
      },
      { id: "r2", racks: [{ id: "C", position: 1, slotCount: 40, placements: [[s1, 1, 1]] }] },
    ],
    {
      components: [
        fixedComponent(ck("h1-p"), h1, "rear"),
        fixedComponent(ck("v2-p"), v2, "rear"),
        fixedComponent(ck("s1-p1"), s1, "rear"),
        fixedComponent(ck("s1-p2"), s1, "rear"),
      ],
      links: [
        fixedLink(l1, ck("h1-p"), ck("s1-p1")),
        fixedLink(l2, ck("v2-p"), ck("s1-p2")),
        fixedLink(l3, ck("s1-p2"), ck("absent")),
      ],
    },
  );
  const kindOf: Record<string, KindName> = { A: HOST_SERVER, B: VM_SERVER, C: SWITCH };
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        placement.equipmentKind = kindOf[rack.id] ?? GENERIC;
      }
    }
  }
  response.entities = response.entities.filter((e) => e.key !== h3);
  response.health.equipment = {
    [h1]: entry("Critical"),
    [h2]: entry("Healthy"),
    [h3]: entry("Critical"),
    [v1]: entry("Critical"),
    [v2]: entry("Degraded"),
  };
  response.health.items = {
    [l1]: entry("Critical"),
    [l2]: entry("Healthy"),
    [l3]: entry("Critical"),
  };
  return fromLayoutAndState(response);
}

const counts = (c: Partial<Record<HealthState, number>>) => ({
  Critical: 0,
  Degraded: 0,
  Unknown: 0,
  Healthy: 0,
  ...c,
});

const EQUIPMENT_COUNTS = [
  { kind: HOST_SERVER, counts: counts({ Critical: 1, Healthy: 1 }) },
  { kind: VM_SERVER, counts: counts({ Critical: 1, Degraded: 1 }) },
  { kind: SWITCH, counts: counts({ Unknown: 1 }) },
  { kind: GENERIC, counts: counts({}) },
];

describe("healthSummary", () => {
  it("counts the resolved Equipment of each declared Equipment_Kind in each Health_State", () => {
    const summary = healthSummary(hall(), decls, new Set());
    expect(summary.equipment).toEqual(EQUIPMENT_COUNTS);
    expect(summary.links).toEqual([]);
  });

  it("counts the resolved Links of each Link_Kind of an on View_Layer", () => {
    const summary = healthSummary(hall(), decls, new Set(["network"]));
    expect(summary.links).toEqual([
      { kind: CABLE, extension: "network", counts: counts({ Critical: 1, Healthy: 1 }) },
    ]);
  });

  it("keys the View_Layers by Extension name, not by View_Layer display name", () => {
    expect(healthSummary(hall(), decls, new Set(["Network Layer"])).links).toEqual([]);
  });

  it("always counts the Link_Kinds of an Extension without a View_Layer (design choice 28)", () => {
    const noLayer = [
      declaration("compute", [HOST_SERVER, VM_SERVER], []),
      declaration("network", [SWITCH], [CABLE]),
    ];
    expect(healthSummary(hall(), noLayer, new Set()).links).toEqual([
      { kind: CABLE, extension: "network", counts: counts({ Critical: 1, Healthy: 1 }) },
    ]);
  });

  it("counts the same Equipment whichever View_Layers are on (Req 4.21)", () => {
    const state = hall();
    for (const layers of [[], ["network"], ["generic"], ["network", "generic"]]) {
      expect(healthSummary(state, decls, new Set(layers)).equipment).toEqual(EQUIPMENT_COUNTS);
    }
  });

  it("lists an Equipment_Kind that no declaration declares after the declared ones", () => {
    const summary = healthSummary(hall(), [declaration("compute", [VM_SERVER], [])], new Set());
    expect(summary.equipment.map((c) => c.kind)).toEqual([VM_SERVER, HOST_SERVER, SWITCH]);
  });
});

describe("summaryHighlight", () => {
  const state = hall();
  const geometry = placeHall(state.layout);
  const pick = (category: SummaryPick["category"], k: KindName, s: HealthState): SummaryPick => ({
    kind: k,
    category,
    state: s,
  });

  it("highlights nothing without a pick", () => {
    expect(summaryHighlight(state, geometry, null)).toEqual({
      equipment: new Set(),
      links: new Set(),
      racks: new Set(),
    });
  });

  it("highlights the resolved Equipment of the count and the Racks that hold it", () => {
    expect(summaryHighlight(state, geometry, pick("equipment", HOST_SERVER, "Critical"))).toEqual({
      equipment: new Set([h1]),
      links: new Set(),
      racks: new Set(["A" as RackId]),
    });
    expect(summaryHighlight(state, geometry, pick("equipment", SWITCH, "Unknown"))).toEqual({
      equipment: new Set([s1]),
      links: new Set(),
      racks: new Set(["C" as RackId]),
    });
  });

  it("highlights the resolved Links of the count and the Racks of the Equipment they connect", () => {
    expect(summaryHighlight(state, geometry, pick("link", CABLE, "Critical"))).toEqual({
      equipment: new Set(),
      links: new Set([l1]),
      racks: new Set(["A" as RackId, "C" as RackId]),
    });
    expect(summaryHighlight(state, geometry, pick("link", CABLE, "Healthy"))).toEqual({
      equipment: new Set(),
      links: new Set([l2]),
      racks: new Set(["B" as RackId, "C" as RackId]),
    });
  });
});

describe("Health_Summary pick", () => {
  const hostCritical: SummaryPick = { kind: HOST_SERVER, category: "equipment", state: "Critical" };
  const cableCritical: SummaryPick = { kind: CABLE, category: "link", state: "Critical" };

  it("toggles off when the same count is picked again (Req 3.14)", () => {
    expect(toggleSummaryPick(null, hostCritical)).toEqual(hostCritical);
    expect(toggleSummaryPick(hostCritical, { ...hostCritical })).toBeNull();
    expect(toggleSummaryPick(hostCritical, cableCritical)).toEqual(cableCritical);
    expect(toggleSummaryPick(hostCritical, { ...hostCritical, state: "Degraded" })).toEqual({
      ...hostCritical,
      state: "Degraded",
    });
  });

  it("clears on the Clear_Selection_Control (Req 3.15)", () => {
    expect(clearSummaryPick(hostCritical)).toBeNull();
    expect(clearSummaryPick(null)).toBeNull();
  });

  it("clears a Link_Kind count when its View_Layer is turned off (Req 3.22)", () => {
    expect(summaryPickAfterLayerOff(cableCritical, decls, "network")).toBeNull();
    expect(summaryPickAfterLayerOff(cableCritical, decls, "Network Layer")).toEqual(cableCritical);
    expect(summaryPickAfterLayerOff(cableCritical, decls, "generic")).toEqual(cableCritical);
    expect(summaryPickAfterLayerOff(hostCritical, decls, "network")).toEqual(hostCritical);
    expect(summaryPickAfterLayerOff(null, decls, "network")).toBeNull();
  });
});
