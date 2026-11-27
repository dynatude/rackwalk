import type {
  ComponentKey,
  EntityKey,
  HealthEntry,
  HealthRuleId,
  LinkKey,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  componentHealth,
  equipmentHealth,
  equipmentHealthState,
  itemHealth,
  linkHealth,
  MISSING_HEALTH,
  rackHealth,
  rackHealthState,
} from "./displayed-health.js";

const host = "c1:host-1" as EntityKey;
const other = "c1:host-2" as EntityKey;
const port = "c1:host-1-eth0" as ComponentKey;
const peer = "c1:host-2-eth0" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const rack = "rack-1" as RackId;

const portDown: HealthEntry = {
  state: "Critical",
  reason: {
    rule: "port-down" as HealthRuleId,
    inputs: [{ itemKey: port, signal: "linkState", value: "Down" }],
  },
};

/** A Rack of two Hosts; host-1 is Healthy itself, but its counted rear port is Critical. */
function hall() {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: rack,
            position: 1,
            slotCount: 4,
            placements: [
              [host, 1, 1],
              [other, 2, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [fixedComponent(port, host, "rear"), fixedComponent(peer, other, "rear")],
      links: [fixedLink(cable, port, peer)],
    },
  );
  response.health = {
    dataHall: { state: "Critical", reason: { inputs: [], determinedBy: "row-1" as RowId } },
    rows: {},
    racks: {
      [rack]: {
        state: "Critical",
        reason: { inputs: portDown.reason?.inputs ?? [], determinedBy: host },
      },
    },
    equipment: {
      [host]: {
        state: "Critical",
        reason: { inputs: portDown.reason?.inputs ?? [], determinedBy: port },
      },
      [other]: { state: "Healthy" },
    },
    items: {
      [host]: { state: "Healthy" },
      [other]: { state: "Healthy" },
      [port]: portDown,
      [peer]: { state: "Healthy" },
      [cable]: {
        state: "Degraded",
        reason: { inputs: [{ itemKey: cable, signal: "errors", value: 3 }] },
      },
    },
  };
  return fromLayoutAndState(response);
}

describe("displayed health", () => {
  it("shows the backend's Equipment Health_State, which includes counted Components", () => {
    const state = hall();
    expect(equipmentHealthState(state, host)).toBe("Critical");
    expect(equipmentHealth(state, host)).toEqual(state.health.equipment[host]);
    expect(itemHealth(state, host).state).toBe("Healthy");
    expect(equipmentHealthState(state, other)).toBe("Healthy");
  });

  it("shows the backend's Rack, Component, and Link Health_States", () => {
    const state = hall();
    expect(rackHealthState(state, rack)).toBe("Critical");
    expect(rackHealth(state, rack)).toBe(state.health.racks[rack]);
    expect(componentHealth(state, port)).toBe(portDown);
    expect(componentHealth(state, peer).state).toBe("Healthy");
    expect(linkHealth(state, cable).state).toBe("Degraded");
  });

  it("shows Unknown for an item without a Health_State entry", () => {
    const state = hall();
    expect(equipmentHealth(state, "c1:host-9" as EntityKey)).toBe(MISSING_HEALTH);
    expect(rackHealth(state, "rack-9" as RackId)).toBe(MISSING_HEALTH);
    expect(componentHealth(state, "c1:none" as ComponentKey)).toBe(MISSING_HEALTH);
    expect(MISSING_HEALTH.state).toBe("Unknown");
    // A key that names an Object.prototype member is no entry.
    expect(equipmentHealth(state, "constructor" as EntityKey)).toBe(MISSING_HEALTH);
    expect(itemHealth(state, "__proto__" as EntityKey)).toBe(MISSING_HEALTH);
  });
});
