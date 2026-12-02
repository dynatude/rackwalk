import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  HealthRuleId,
  LinkKey,
  RackId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  equipmentReason,
  healthRuleSummary,
  itemName,
  itemReason,
  NO_SIGNAL_VALUES_REASON,
  plainReason,
  recordedRule,
} from "./reasons.js";

const vm = "c1:vm-1" as EntityKey;
const host = "c1:host-1" as EntityKey;
const quiet = "c1:vm-2" as EntityKey;
const fine = "c1:vm-3" as EntityKey;
const absent = "c1:vm-4" as EntityKey;
const port = "c1:host-1-eth0" as ComponentKey;
const peer = "c1:switch-1-p7" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const rack = "rack-1" as RackId;

const vmFault: HealthEntry = {
  state: "Critical",
  reason: {
    rule: "vm-status-fault" as HealthRuleId,
    inputs: [{ itemKey: vm, signal: "status", value: "fault" }],
  },
};

const portDown: HealthEntry = {
  state: "Critical",
  reason: {
    rule: "port-down" as HealthRuleId,
    inputs: [
      { itemKey: port, signal: "linkState", value: "Down" },
      { itemKey: peer, signal: "operState", value: "Down" },
    ],
  },
};

const NAMES: Record<string, string> = {
  [vm]: "web-01",
  [host]: "esx-01",
  [quiet]: "web-02",
  [fine]: "web-03",
  [absent]: "web-04",
};

/**
 * One Rack: web-01 is Critical by its own status, esx-01 is Critical by its rear port eth0,
 * web-02 is Unknown without Health_Signals, web-03 is Healthy, and web-04 has no Health_State.
 */
function hall() {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: rack,
            position: 1,
            slotCount: 8,
            placements: [
              [vm, 1, 1],
              [host, 2, 1],
              [quiet, 3, 1],
              [fine, 4, 1],
              [absent, 5, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [
        { ...fixedComponent(port, host, "rear"), name: "eth0" },
        // The peer's entity is not in the displayed state, so its key stands in for the name.
        { ...fixedComponent(peer, "c1:switch-1" as EntityKey, "rear"), name: "port 7" },
      ],
      links: [fixedLink(cable, port, peer)],
    },
  );
  response.entities = response.entities.map((entity) => ({
    ...entity,
    name: NAMES[entity.key] ?? entity.name,
  }));
  response.health = {
    dataHall: { state: "Critical", reason: { inputs: [], determinedBy: rack } },
    rows: {},
    racks: {},
    equipment: {
      [vm]: {
        state: "Critical",
        reason: { inputs: vmFault.reason?.inputs ?? [], determinedBy: vm },
      },
      [host]: {
        state: "Critical",
        reason: { inputs: portDown.reason?.inputs ?? [], determinedBy: port },
      },
      [quiet]: { state: "Unknown", reason: { inputs: [], determinedBy: quiet } },
      [fine]: { state: "Healthy" },
    },
    items: {
      [vm]: vmFault,
      [host]: { state: "Healthy" },
      [quiet]: { state: "Unknown", reason: { inputs: [] } },
      [fine]: { state: "Healthy" },
      [port]: portDown,
      [cable]: {
        state: "Degraded",
        reason: { inputs: [{ itemKey: cable, signal: "errors", value: 3 }] },
      },
    },
  };
  return fromLayoutAndState(response);
}

describe("equipmentReason", () => {
  it("names the entity that determined the state, with its own reason", () => {
    const reason = equipmentReason(hall(), vm);
    expect(reason).toMatchObject({
      state: "Critical",
      determinedBy: vm,
      determinedByName: "web-01",
      rule: "vm-status-fault",
      noHealthState: false,
      signals: [{ itemKey: vm, itemName: "web-01", signal: "status", value: "fault" }],
    });
    expect(reason?.text).toBe("web-01: Health_Rule vm-status-fault; status = fault");
  });

  it("names the rear Component that determined the state, with the Component's own reason", () => {
    const reason = equipmentReason(hall(), host);
    expect(reason?.determinedBy).toBe(port);
    expect(reason?.determinedByName).toBe("eth0");
    // The rule comes from the Component's own Health_State; the aggregated entry has none.
    expect(reason?.rule).toBe("port-down");
    expect(reason?.text).toBe(
      "eth0: Health_Rule port-down; linkState = Down, operState = Down (port 7)",
    );
  });

  it("names the entity of an Unknown Equipment item and says no Health_Signals arrived", () => {
    const reason = equipmentReason(hall(), quiet);
    expect(reason?.state).toBe("Unknown");
    expect(reason?.determinedByName).toBe("web-02");
    expect(reason?.rule).toBeUndefined();
    expect(reason?.text).toBe("web-02: no Health_Signals received");
  });

  it("shows Unknown with no Health_State received for an Equipment item without an entry", () => {
    const reason = equipmentReason(hall(), absent);
    expect(reason).toMatchObject({
      state: "Unknown",
      determinedBy: absent,
      determinedByName: "web-04",
      noHealthState: true,
      signals: [],
      text: "web-04: no Health_State received",
    });
  });

  it("gives no reason for a Healthy Equipment item", () => {
    expect(equipmentReason(hall(), fine)).toBeUndefined();
  });
});

describe("itemReason", () => {
  it("gives a Component's and a Link's own reason, determined by the item itself", () => {
    const state = hall();
    expect(itemReason(state, port)?.text).toBe(
      "eth0: Health_Rule port-down; linkState = Down, operState = Down (port 7)",
    );
    const link = itemReason(state, cable);
    expect(link?.determinedBy).toBe(cable);
    expect(link?.text).toBe(
      "eth0 (esx-01) to port 7 (c1:switch-1): no current Health_Signal matched a Health_Rule; errors = 3",
    );
  });

  it("gives no reason for a Healthy item and no Health_State received for a missing one", () => {
    const state = hall();
    expect(itemReason(state, host)).toBeUndefined();
    expect(itemReason(state, peer)).toMatchObject({
      state: "Unknown",
      noHealthState: true,
      text: "port 7: no Health_State received",
    });
  });
});

describe("itemName", () => {
  it("names entities, Components, and Links, and falls back to the key", () => {
    const state = hall();
    expect(itemName(state, vm)).toBe("web-01");
    expect(itemName(state, port)).toBe("eth0");
    expect(itemName(state, cable)).toBe("eth0 (esx-01) to port 7 (c1:switch-1)");
    expect(itemName(state, "c1:gone" as EntityKey)).toBe("c1:gone");
  });
});

describe("plainReason (hall-polish Req 11.10)", () => {
  const declarations = [
    { ...declarationWithout(), name: "A" },
    {
      ...declarationWithout(),
      name: "B",
      healthRuleSummaries: { "vm-status-fault": "Status check reports a fault" },
    },
  ];

  it("gives the summary that a declaration publishes for the Health_Rule", () => {
    expect(healthRuleSummary(declarations, "vm-status-fault" as HealthRuleId)).toBe(
      "Status check reports a fault",
    );
    expect(plainReason(vmFault.reason ?? { inputs: [] }, declarations)).toBe(
      "Status check reports a fault",
    );
  });

  it("writes each input as '<signal> is <value>' for a Health_Rule without a summary", () => {
    expect(healthRuleSummary(declarations, "port-down" as HealthRuleId)).toBeUndefined();
    expect(plainReason(portDown.reason ?? { inputs: [] }, declarations)).toBe(
      "linkState is Down, operState is Down",
    );
    expect(
      plainReason({ inputs: [{ itemKey: vm, signal: "tags", value: ["a", "b"] }] }, declarations),
    ).toBe("tags is [a, b]");
    expect(plainReason({ inputs: [] }, declarations)).toBe(NO_SIGNAL_VALUES_REASON);
  });

  it("takes the Health_Rule that the caller resolves for an aggregated reason", () => {
    const aggregated = { inputs: vmFault.reason?.inputs ?? [], determinedBy: vm };
    expect(plainReason(aggregated, declarations)).toBe("status is fault");
    expect(plainReason(aggregated, declarations, "vm-status-fault" as HealthRuleId)).toBe(
      "Status check reports a fault",
    );
  });
});

describe("recordedRule", () => {
  it("reads the rule of the reason, else of the determining item's own reason", () => {
    const state = hall();
    expect(recordedRule(null, vmFault.reason ?? { inputs: [] })).toBe("vm-status-fault");
    expect(recordedRule(state, { inputs: [], determinedBy: port })).toBe("port-down");
    expect(recordedRule(null, { inputs: [], determinedBy: port })).toBeUndefined();
    // web-02's own Unknown reason has no rule; esx-01's own state is Healthy.
    expect(recordedRule(state, { inputs: [], determinedBy: quiet })).toBeUndefined();
    expect(recordedRule(state, { inputs: [], determinedBy: host })).toBeUndefined();
  });
});

function declarationWithout(): ExtensionDeclarationPublic {
  return {
    name: "",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  };
}
