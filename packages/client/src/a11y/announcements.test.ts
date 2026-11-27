// Unit tests of the Screen_Reader_Live_Region texts (hall-view tasks.md, tasks 14.6 and 14.9;
// Requirement 9, criteria 3, 4, 15, and 16). That the live region keeps focus where it is, is
// tested in LiveRegion.test.ts.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type FieldValue,
  type ItemKey,
  type KindName,
  type LinkKey,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  componentFocusText,
  focusText,
  linkFocusText,
  panelFocusText,
  selectionText,
  spokenKind,
} from "./announcements.js";

const vm = "c1:vm-1" as EntityKey;
const sw = "c1:sw-1" as EntityKey;
const nic = "c1:vm-1-nic0" as ComponentKey;
const port = "c1:sw-1-p1" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;

function hall(): DisplayedState {
  const state = fromLayoutAndState(
    fixedHallResponse(
      [
        {
          id: "row-1",
          racks: [
            {
              id: "rack-1",
              position: 1,
              slotCount: 40,
              placements: [
                [vm, 1, 1],
                [sw, 2, 1],
              ],
            },
          ],
        },
      ],
      {
        components: [
          { ...fixedComponent(nic, vm, "rear"), name: "nic0" },
          { ...fixedComponent(port, sw, "rear"), name: "p1" },
        ],
        links: [fixedLink(cable, nic, port)],
      },
    ),
  );
  const vmRecord = state.entities.get(vm);
  const swRecord = state.entities.get(sw);
  if (vmRecord === undefined || swRecord === undefined) throw new Error("fixture");
  state.entities.set(vm, {
    ...vmRecord,
    kind: COMPUTE_KINDS.vm,
    name: "web-1",
    fields: { powerState: "Running" },
  });
  state.entities.set(sw, { ...swRecord, kind: "Switch" as KindName, name: "switch-1" });
  state.health.equipment[vm] = { state: "Degraded", reason: { inputs: [] } };
  state.health.items[cable] = { state: "Critical", reason: { inputs: [] } };
  return state;
}

describe("announcement texts", () => {
  it("names kind, name, Health_State, face, and Power_State for a VM_Server panel", () => {
    const state = hall();
    expect(focusText(state, { kind: "panel", entityKey: vm, face: "front" })).toBe(
      "VM web-1, Degraded, front panel, power Running",
    );
    expect(focusText(state, { kind: "panel", entityKey: sw, face: "rear" })).toBe(
      "Switch switch-1, Unknown, rear panel",
    );
  });

  it("names a Component and a Link with their kinds, names, and Health_States", () => {
    const state = hall();
    const ref = { entityKey: vm, face: "rear" } as const;
    expect(focusText(state, { ...ref, kind: "component", key: nic })).toBe("Port nic0, Unknown");
    expect(focusText(state, { ...ref, kind: "link", key: cable, after: nic })).toBe(
      "Cable from nic0 on web-1 to p1 on switch-1, Critical",
    );
  });

  it("lists each Association_Kind and Link_Kind with its count", () => {
    expect(
      selectionText({
        groups: [
          {
            kind: COMPUTE_KINDS.hostingAssociation,
            category: "association",
            members: ["a", "b", "c"] as ItemKey[],
          },
          { kind: "Network_Cable" as KindName, category: "link", members: ["d"] as ItemKey[] },
        ],
      }),
    ).toBe("Hosting Association, 3 items; Network Cable, 1 item");
    expect(selectionText({ groups: [] })).toBe("No associated items");
  });
});

const host = "c1:host-1" as EntityKey;
const disk = "c1:disk-1" as EntityKey;
const hostPort = "c1:host-1-p1" as ComponentKey;
const orphanPort = "c1:orphan-p1" as ComponentKey;

/** A hall with a Host_Server, a Generic_Resource, and Components and Links of underscored kinds. */
function richHall(): DisplayedState {
  const state = fromLayoutAndState(
    fixedHallResponse(
      [
        {
          id: "row-1",
          racks: [
            {
              id: "rack-1",
              position: 1,
              slotCount: 40,
              placements: [
                [vm, 1, 1],
                [host, 2, 2],
                [disk, 4, 1],
              ],
            },
          ],
        },
      ],
      {
        components: [
          {
            ...fixedComponent(nic, vm, "rear"),
            kind: "Virtual_Interface" as KindName,
            name: "nic0",
          },
          {
            ...fixedComponent(hostPort, host, "rear"),
            kind: "Network_Port" as KindName,
            name: "eth0",
          },
          // A Component whose entity the state does not hold.
          { ...fixedComponent(orphanPort, "c1:gone" as EntityKey, "rear"), name: "p9" },
        ],
        links: [
          { ...fixedLink(cable, hostPort, nic), kind: "Network_Cable" as KindName },
          fixedLink("c1:cable-2" as LinkKey, hostPort, orphanPort),
          fixedLink("c1:cable-3" as LinkKey, hostPort, "c1:missing" as ComponentKey),
        ],
      },
    ),
  );
  const set = (
    key: EntityKey,
    kind: KindName,
    name: string,
    fields: Record<string, FieldValue> = {},
  ) => {
    const record = state.entities.get(key);
    if (record === undefined) throw new Error("fixture");
    state.entities.set(key, { ...record, kind, name, fields });
  };
  set(vm, COMPUTE_KINDS.vm, "web-1", { powerState: "Stopped" });
  set(host, COMPUTE_KINDS.host, "host-1");
  set(disk, "Generic_Resource" as KindName, "data-disk");
  state.health.equipment[vm] = { state: "Critical", reason: { inputs: [] } };
  state.health.equipment[host] = { state: "Degraded", reason: { inputs: [] } };
  state.health.equipment[disk] = { state: "Healthy" };
  // The entity's own Health_State differs from its Equipment item's, which the panel text names.
  state.health.items[host] = { state: "Healthy" };
  state.health.items[hostPort] = { state: "Critical", reason: { inputs: [] } };
  state.health.items[nic] = { state: "Healthy" };
  state.health.items[cable] = { state: "Degraded", reason: { inputs: [] } };
  return state;
}

describe("panel focus texts (Requirement 9, criterion 3)", () => {
  it("names a Host_Server's kind, name, Equipment Health_State, and face, without power", () => {
    const state = richHall();
    expect(panelFocusText(state, { entityKey: host, face: "front" })).toBe(
      "Host host-1, Degraded, front panel",
    );
    expect(panelFocusText(state, { entityKey: host, face: "rear" })).toBe(
      "Host host-1, Degraded, rear panel",
    );
  });

  it("adds the VM's Power_State on either face of a VM_Server", () => {
    const state = richHall();
    expect(panelFocusText(state, { entityKey: vm, face: "rear" })).toBe(
      "VM web-1, Critical, rear panel, power Stopped",
    );
  });

  it("reads a missing or unrecognized Power_State as Unknown", () => {
    const state = richHall();
    const record = state.entities.get(vm);
    if (record === undefined) throw new Error("fixture");
    const cases: Record<string, FieldValue>[] = [
      {},
      { powerState: "Hibernating" },
      { powerState: 3 },
    ];
    for (const fields of cases) {
      state.entities.set(vm, { ...record, fields });
      expect(panelFocusText(state, { entityKey: vm, face: "front" })).toBe(
        "VM web-1, Critical, front panel, power Unknown",
      );
    }
  });

  it("speaks an Extension entity's kind with spaces for underscores", () => {
    expect(panelFocusText(richHall(), { entityKey: disk, face: "front" })).toBe(
      "Generic Resource data-disk, Healthy, front panel",
    );
  });

  it("yields no text for an entity that the state does not hold", () => {
    expect(
      panelFocusText(richHall(), { entityKey: "c1:gone" as EntityKey, face: "front" }),
    ).toBeUndefined();
  });
});

describe("Component focus texts (Requirement 9, criterion 15)", () => {
  it("names the Component_Kind, the name, and the Component's own Health_State", () => {
    const state = richHall();
    expect(componentFocusText(state, hostPort)).toBe("Network Port eth0, Critical");
    // The Component's own Healthy, not its VM_Server's Critical.
    expect(componentFocusText(state, nic)).toBe("Virtual Interface nic0, Healthy");
  });

  it("reads a Component without a Health_State entry as Unknown", () => {
    expect(componentFocusText(richHall(), orphanPort)).toBe("Port p9, Unknown");
  });

  it("yields no text for a Component that the state does not hold", () => {
    expect(componentFocusText(richHall(), "c1:missing" as ComponentKey)).toBeUndefined();
  });
});

describe("Link focus texts (Requirement 9, criterion 16)", () => {
  it("names the Link_Kind, both Components with their entities, and the Link's Health_State", () => {
    expect(linkFocusText(richHall(), cable)).toBe(
      "Network Cable from eth0 on host-1 to nic0 on web-1, Degraded",
    );
  });

  it("falls back to the entity key and the Component key where the state lacks the record", () => {
    const state = richHall();
    expect(linkFocusText(state, "c1:cable-2" as LinkKey)).toBe(
      "Cable from eth0 on host-1 to p9 on c1:gone, Unknown",
    );
    expect(linkFocusText(state, "c1:cable-3" as LinkKey)).toBe(
      "Cable from eth0 on host-1 to c1:missing, Unknown",
    );
  });

  it("yields no text for a Link that the state does not hold", () => {
    expect(linkFocusText(richHall(), "c1:none" as LinkKey)).toBeUndefined();
  });
});

describe("focusText dispatch", () => {
  it("routes each focus target kind and yields no text for a control", () => {
    const state = richHall();
    const ref = { entityKey: host, face: "rear" } as const;
    expect(focusText(state, { ...ref, kind: "panel" })).toBe(panelFocusText(state, ref));
    expect(focusText(state, { ...ref, kind: "component", key: hostPort })).toBe(
      componentFocusText(state, hostPort),
    );
    expect(focusText(state, { ...ref, kind: "link", key: cable, after: hostPort })).toBe(
      linkFocusText(state, cable),
    );
    expect(focusText(state, { ...ref, kind: "control", id: "view-details" })).toBeUndefined();
  });
});

describe("selection texts (Requirement 9, criterion 4)", () => {
  it("keeps the result's group order and counts each group's members", () => {
    expect(
      selectionText({
        groups: [
          { kind: "Network_Cable" as KindName, category: "link", members: ["a", "b"] as ItemKey[] },
          {
            kind: "Network_Membership" as KindName,
            category: "association",
            members: ["c"] as ItemKey[],
          },
          { kind: COMPUTE_KINDS.hostingAssociation, category: "association", members: [] },
        ],
      }),
    ).toBe("Network Cable, 2 items; Network Membership, 1 item; Hosting Association, 0 items");
  });
});

describe("spokenKind", () => {
  it("replaces every underscore with a space", () => {
    expect(spokenKind("A_B_C" as KindName)).toBe("A B C");
    expect(spokenKind("Host" as KindName)).toBe("Host");
  });
});
