import type { ComponentKey, EntityKey, ItemKey, LinkKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHall, fixedLink } from "../../test/support/fixed-hall.js";
import type { Selection } from "../selection/types.js";
import { overheadKeptLinks } from "./overhead-dim.js";

const e1 = "c1:host-1" as EntityKey;
const e2 = "c1:host-2" as EntityKey;
const e3 = "c1:host-3" as EntityKey;
const p1 = "c1:port-1" as ComponentKey;
const p2 = "c1:port-2" as ComponentKey;
const p3 = "c1:port-3" as ComponentKey;
const p4 = "c1:port-4" as ComponentKey;
const cableA = "c1:cable-a" as LinkKey; // p1 (e1) to p2 (e2)
const cableB = "c1:cable-b" as LinkKey; // p3 (e1) to p4 (e3)
const cableC = "c1:cable-c" as LinkKey; // p2 (e2) to p4 (e3)

function hall() {
  return fixedHall(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 20,
            placements: [
              [e1, 10, 1],
              [e2, 12, 1],
              [e3, 14, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [
        fixedComponent(p1, e1, "rear"),
        fixedComponent(p2, e2, "rear"),
        fixedComponent(p3, e1, "rear"),
        fixedComponent(p4, e3, "rear"),
      ],
      links: [fixedLink(cableA, p1, p2), fixedLink(cableB, p3, p4), fixedLink(cableC, p2, p4)],
    },
  ).state;
}

const item = (key: string): Selection => ({ kind: "item", key: key as ItemKey });
const none: Selection = { kind: "none" };

describe("overheadKeptLinks", () => {
  it("keeps nothing without a selection, highlight, or Degraded or Critical Link", () => {
    expect([...overheadKeptLinks(hall(), { selection: none, highlighted: new Set() })]).toEqual([]);
  });

  it("keeps the Link that is the Selected_Item", () => {
    const kept = overheadKeptLinks(hall(), { selection: item(cableB), highlighted: new Set() });
    expect([...kept]).toEqual([cableB]);
  });

  it("keeps the Links that end at the selected Component", () => {
    const kept = overheadKeptLinks(hall(), { selection: item(p2), highlighted: new Set() });
    expect(new Set(kept)).toEqual(new Set([cableA, cableC]));
  });

  it("keeps the Links that end at a Component of the selected entity", () => {
    const kept = overheadKeptLinks(hall(), { selection: item(e1), highlighted: new Set() });
    expect(new Set(kept)).toEqual(new Set([cableA, cableB]));
  });

  it("keeps the highlighted Links, not those of a Selected_Group_Entity itself", () => {
    const kept = overheadKeptLinks(hall(), {
      selection: { kind: "group", key: e1 },
      highlighted: new Set([cableC]),
    });
    expect([...kept]).toEqual([cableC]);
  });

  it("keeps the Degraded and Critical Links, not the Unknown or Healthy ones", () => {
    const state = hall();
    state.health.items[cableA] = { state: "Critical", reason: { inputs: [] } };
    state.health.items[cableB] = { state: "Degraded", reason: { inputs: [] } };
    state.health.items[cableC] = { state: "Unknown", reason: { inputs: [] } };
    const kept = overheadKeptLinks(state, { selection: none, highlighted: new Set() });
    expect(new Set(kept)).toEqual(new Set([cableA, cableB]));
  });
});
