// Example-based tests of the selection transitions (hall-view tasks.md, task 7.2; Requirement 5,
// criteria 1, 13, 14, 18, 19, 25, 26, 31, and 32; Requirement 6, criterion 11). Property 16 is
// tested in selection.clear.property.test.ts (task 7.6).
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  DataHallSummary,
  EntityKey,
  ExtensionDeclarationPublic,
  HallChange,
  ItemKey,
  KindName,
  LayoutAndState,
  LinkKey,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { applyHallPart } from "../state/apply-hall-part.js";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  clearSelection,
  membershipLayerExtensions,
  NO_SELECTION,
  reconcileAfterDataHallList,
  reconcileAfterHallPart,
  reconcileAfterLayerOff,
  selectGroupEntity,
  selectItem,
} from "./selection.js";
import type { Selection } from "./types.js";

const k = (name: string) => name as KindName;
const hostA = "c1:host-a" as EntityKey;
const hostB = "c1:host-b" as EntityKey;
const portA = "c1:port-a" as ComponentKey;
const portB = "c1:port-b" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const net = "c1:net-1" as EntityKey;
const zone = "c1:zone-1" as EntityKey;
const loose = "c1:loose" as EntityKey;
const hallId = "c1:region-1" as DataHallId;

/** An Extension with a View_Layer that declares the Cable Link_Kind and a membership in Nets. */
const NETWORK: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [{ name: k("Net"), fields: [], features: [] }],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [
    {
      name: k("Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [],
      features: [],
    },
  ],
  linkKinds: [
    { name: k("Cable"), route: "overhead-trays", appearanceId: "cable", fields: [], features: [] },
  ],
  associationKinds: [
    { name: k("Net_Membership"), membershipGroupEntityKind: k("Net"), features: [] },
  ],
  viewLayer: "Network",
  operations: [],
};

/** A second Extension with a View_Layer whose membership kind also has Nets as group entities. */
const TAGGING: ExtensionDeclarationPublic = {
  name: "Tagging",
  entityKinds: [{ name: k("Zone"), fields: [], features: [] }],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [
    { name: k("Net_Tag"), membershipGroupEntityKind: k("Net"), features: [] },
    { name: k("Zone_Membership"), membershipGroupEntityKind: k("Zone"), features: [] },
  ],
  viewLayer: "Tagging",
  operations: [],
};

/** An Extension without a View_Layer that names Nets as group entities. */
const NO_LAYER: ExtensionDeclarationPublic = {
  name: "Plain",
  entityKinds: [],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [{ name: k("Plain_Net"), membershipGroupEntityKind: k("Net"), features: [] }],
  operations: [],
};

const DECLS = [NETWORK, TAGGING, NO_LAYER];

function response(): LayoutAndState {
  const base = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 4,
            placements: [
              [hostA, 1, 1],
              [hostB, 2, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [
        { ...fixedComponent(portA, hostA, "rear"), groupEntities: [net] },
        { ...fixedComponent(portB, hostB, "rear"), groupEntities: [net, zone] },
      ],
      links: [fixedLink(cable, portA, portB)],
    },
  );
  const entity = (key: EntityKey, kind: string) => ({
    key,
    providerId: key,
    kind: k(kind),
    name: key,
    region: "region-1",
    healthSignals: [],
    fields: {},
  });
  base.entities.push(entity(net, "Net"), entity(zone, "Zone"), entity(loose, "Loose"));
  return base;
}

function hall(): DisplayedState {
  return fromLayoutAndState(response());
}

function apply(state: DisplayedState, changes: HallChange[]): void {
  applyHallPart(state, {
    kind: "hall",
    dataHall: hallId,
    changes,
    associations: { added: [], removed: [] },
  });
}

const item = (key: string): Selection => ({ kind: "item", key: key as ItemKey });
const group = (key: EntityKey): Selection => ({ kind: "group", key });

describe("selectItem (Req 5.1, 5.18, 5.19)", () => {
  it("selects an Equipment item, a Component, or a Link in place of any previous selection", () => {
    const state = hall();
    const equipment = selectItem(state, NO_SELECTION, hostA);
    expect(equipment).toEqual({ selection: item(hostA), layersToTurnOn: [] });
    expect(selectItem(state, equipment.selection, portB).selection).toEqual(item(portB));
    expect(selectItem(state, group(net), cable).selection).toEqual(item(cable));
  });

  it("leaves the selection unchanged for a key that is no Hall_Item of the state", () => {
    const state = hall();
    const current = item(hostA);
    expect(selectItem(state, current, loose).selection).toBe(current);
    expect(selectItem(state, current, "c1:absent" as ItemKey).selection).toBe(current);
  });

  it("returns the same selection when the item is already selected", () => {
    const current = item(hostA);
    expect(selectItem(hall(), current, hostA).selection).toBe(current);
  });
});

describe("selectGroupEntity (Req 5.25, 5.26)", () => {
  it("selects the group entity in place of a Selected_Item and turns on the layers that are off", () => {
    const result = selectGroupEntity(hall(), item(portA), net, new Set(["Network"]), DECLS);
    expect(result.selection).toEqual(group(net));
    // Network is on already; Plain has no View_Layer.
    expect(result.layersToTurnOn).toEqual(["Tagging"]);
  });

  it("turns on every layer whose Extension declares a membership kind of the group's kind", () => {
    const result = selectGroupEntity(hall(), NO_SELECTION, net, new Set(), DECLS);
    expect(result.layersToTurnOn).toEqual(["Network", "Tagging"]);
    const zoneResult = selectGroupEntity(hall(), group(net), zone, new Set(), DECLS);
    expect(zoneResult).toEqual({ selection: group(zone), layersToTurnOn: ["Tagging"] });
  });

  it("leaves the selection unchanged for an entity that is no Group_Entity or is absent", () => {
    const current = item(hostA);
    const state = hall();
    expect(selectGroupEntity(state, current, loose, new Set(), DECLS)).toEqual({
      selection: current,
      layersToTurnOn: [],
    });
    expect(selectGroupEntity(state, current, hostB, new Set(), DECLS).selection).toBe(current);
    expect(
      selectGroupEntity(state, current, "c1:absent" as EntityKey, new Set(), DECLS).selection,
    ).toBe(current);
  });

  it("names the Extensions with a View_Layer for a group entity kind", () => {
    expect(membershipLayerExtensions(k("Net"), DECLS)).toEqual(["Network", "Tagging"]);
    expect(membershipLayerExtensions(k("Other"), DECLS)).toEqual([]);
  });
});

describe("clearSelection (Req 5.13)", () => {
  it("clears a Selected_Item or a Selected_Group_Entity", () => {
    expect(clearSelection(item(cable))).toEqual({ selection: NO_SELECTION, layersToTurnOn: [] });
    expect(clearSelection(group(net)).selection).toEqual({ kind: "none" });
    expect(clearSelection(NO_SELECTION).selection).toBe(NO_SELECTION);
  });
});

describe("reconcileAfterHallPart (Req 5.14)", () => {
  it("clears the selection when the entity that the Selected_Item represents is removed", () => {
    const state = hall();
    apply(state, [
      { change: "link-removed", key: cable },
      { change: "component-removed", key: portA },
      { change: "placement-removed", entityKey: hostA },
      { change: "entity-removed", key: hostA },
    ]);
    expect(reconcileAfterHallPart(state, item(hostA)).selection).toEqual(NO_SELECTION);
    const kept = item(hostB);
    expect(reconcileAfterHallPart(state, kept).selection).toBe(kept);
  });

  it("clears a selected Component or Link that is removed", () => {
    const state = hall();
    apply(state, [{ change: "link-removed", key: cable }]);
    expect(reconcileAfterHallPart(state, item(cable)).selection).toEqual(NO_SELECTION);
    const port = item(portA);
    expect(reconcileAfterHallPart(state, port).selection).toBe(port);
    apply(state, [{ change: "component-removed", key: portA }]);
    expect(reconcileAfterHallPart(state, port).selection).toEqual(NO_SELECTION);
  });

  it("clears the Selected_Group_Entity when it is removed", () => {
    const state = hall();
    const selected = group(net);
    expect(reconcileAfterHallPart(state, selected).selection).toBe(selected);
    apply(state, [{ change: "entity-removed", key: net }]);
    expect(reconcileAfterHallPart(state, selected).selection).toEqual(NO_SELECTION);
  });
});

describe("reconcileAfterDataHallList (Req 6.11)", () => {
  const summary: DataHallSummary = {
    id: hallId,
    regionName: "region-1",
    connectionId: "c1" as ConnectionId,
    connectionName: "Connection 1",
    health: "Healthy",
  };

  it("clears the selection when the current Data_Hall leaves the list", () => {
    const listed = fromDataHallListResponse({ dataHalls: [summary], extensions: DECLS });
    const empty = fromDataHallListResponse({ dataHalls: [], extensions: DECLS });
    const current = item(hostA);
    expect(reconcileAfterDataHallList(current, hallId, listed).selection).toBe(current);
    expect(reconcileAfterDataHallList(current, hallId, empty).selection).toEqual(NO_SELECTION);
    expect(reconcileAfterDataHallList(group(net), hallId, empty).selection).toEqual(NO_SELECTION);
    expect(reconcileAfterDataHallList(current, undefined, empty).selection).toBe(current);
  });
});

describe("reconcileAfterLayerOff (Req 5.31, 5.32)", () => {
  it("clears a selected Link when its Link_Kind's Extension's View_Layer turns off", () => {
    const state = hall();
    expect(reconcileAfterLayerOff(state, item(cable), "Network", DECLS).selection).toEqual(
      NO_SELECTION,
    );
    const link = item(cable);
    expect(reconcileAfterLayerOff(state, link, "Tagging", DECLS).selection).toBe(link);
  });

  it("keeps a selected Equipment item or Component", () => {
    const state = hall();
    const port = item(portA);
    const host = item(hostA);
    expect(reconcileAfterLayerOff(state, port, "Network", DECLS).selection).toBe(port);
    expect(reconcileAfterLayerOff(state, host, "Network", DECLS).selection).toBe(host);
  });

  it("clears the Selected_Group_Entity when an Extension of one of its membership kinds turns off", () => {
    const state = hall();
    expect(reconcileAfterLayerOff(state, group(net), "Network", DECLS).selection).toEqual(
      NO_SELECTION,
    );
    expect(reconcileAfterLayerOff(state, group(net), "Tagging", DECLS).selection).toEqual(
      NO_SELECTION,
    );
    const selectedZone = group(zone);
    expect(reconcileAfterLayerOff(state, selectedZone, "Network", DECLS).selection).toBe(
      selectedZone,
    );
  });

  it("ignores an Extension that declares no View_Layer or is not enabled", () => {
    const state = hall();
    const selected = group(net);
    expect(reconcileAfterLayerOff(state, selected, "Plain", DECLS).selection).toBe(selected);
    expect(reconcileAfterLayerOff(state, selected, "Unknown", DECLS).selection).toBe(selected);
  });
});
