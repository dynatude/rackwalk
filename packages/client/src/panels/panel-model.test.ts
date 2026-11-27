// Smoke test of the Interactive_Mode panel model and the value formatting (hall-view tasks.md,
// task 14.3). The unit tests of the content are task 14.7 and the DOM tests task 14.8.
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  FeatureId,
  KindName,
  LayoutAndState,
  LinkKey,
  RackId,
  RowId,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { bytesText, fieldValueText, locationText, timeText } from "./format.js";
import {
  focusEntryId,
  groupControlId,
  groupOfControl,
  interactivePanelModel,
  PANEL_CONTROLS,
  panelOrder,
} from "./panel-model.js";

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;
const sw = "c1:switch-1" as EntityKey;
const net = "c1:net-1" as EntityKey;
const front = "c1:led" as ComponentKey;
const p1 = "c1:p1" as ComponentKey;
const p2 = "c1:p2" as ComponentKey;
const cable = "c1:cable" as LinkKey;

const NETWORK: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    { name: kind("Switch"), fields: [], features: [feature] },
    { name: kind("Network"), fields: [], features: [feature] },
  ],
  equipmentKinds: [{ name: kind("Switch_Equipment"), height: 1, appearanceId: "switch" }],
  rackKinds: [{ name: kind("Network_Rack"), overviewAppearanceId: "net-rack" }],
  componentKinds: [
    {
      name: kind("Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [],
      features: [feature],
    },
  ],
  linkKinds: [
    {
      name: kind("Cable"),
      route: "overhead-trays",
      appearanceId: "cable",
      fields: [],
      features: [feature],
    },
  ],
  associationKinds: [],
  viewLayer: "Network",
  operations: [],
} as unknown as ExtensionDeclarationPublic;
const DECLS = [COMPUTE_PUBLIC_DECLARATION, NETWORK];

function entity(key: EntityKey, entityKind: string): WireEntity {
  return {
    key,
    providerId: key.slice(3) as WireEntity["providerId"],
    kind: kind(entityKind),
    name: key.slice(3),
    region: "region-1",
    healthSignals: [],
    fields: {},
  };
}

function component(
  key: ComponentKey,
  face: "front" | "rear",
  groupEntities: EntityKey[] = [],
): WireComponent {
  return {
    key,
    providerId: key.slice(3) as WireComponent["providerId"],
    kind: kind("Port"),
    name: key.slice(3),
    entityKey: sw,
    panelFace: face,
    healthSignals: [],
    fields: {},
    groupEntities,
  };
}

const STATE = fromLayoutAndState({
  dataHall: {
    id: "c1:region-1" as DataHallId,
    connectionId: "c1" as ConnectionId,
    regionName: "region-1",
    rows: [
      {
        id: "row-1" as RowId,
        position: 1,
        availabilityZone: null,
        racks: [
          {
            id: "rack-n1" as RackId,
            position: 1,
            rackKind: kind("Network_Rack"),
            slotCount: 40,
            placements: [
              { entityKey: sw, equipmentKind: kind("Switch_Equipment"), firstSlot: 5, slotSpan: 1 },
            ],
          },
        ],
      },
    ],
  },
  entities: [entity(sw, "Switch"), entity(net, "Network")],
  components: [component(front, "front"), component(p1, "rear", [net]), component(p2, "rear")],
  links: [
    {
      key: cable,
      providerId: "cable" as WireEntity["providerId"],
      kind: kind("Cable"),
      endpoints: [p1, p2],
      healthSignals: [],
      fields: {},
    },
  ],
  associations: [],
  health: { dataHall: { state: "Healthy" }, rows: {}, racks: {}, equipment: {}, items: {} },
  capabilitySet: [],
  connectionStatus: {
    lastSuccessfulRefresh: 1_000,
    refreshInterval: 30_000,
    readRequestsFailing: false,
    unavailable: false,
  },
} as unknown as LayoutAndState);

const NONE = { kind: "none" } as const;

describe("interactivePanelModel (smoke)", () => {
  it("is undefined without a panel in Interactive_Mode", () => {
    expect(interactivePanelModel(STATE, null, NONE, false, DECLS)).toBeUndefined();
  });

  it("orders a Front_Panel's Components, View_Details, the details, and close", () => {
    const closed = interactivePanelModel(
      STATE,
      { equipment: sw, face: "front" },
      NONE,
      false,
      DECLS,
    );
    expect(closed?.tabSource.entries).toEqual([
      { kind: "component", key: front },
      { kind: "control", id: PANEL_CONTROLS.viewDetails },
      { kind: "control", id: PANEL_CONTROLS.close },
    ]);
    const open = interactivePanelModel(STATE, { equipment: sw, face: "front" }, NONE, true, DECLS);
    expect(open?.details?.type).toBe("extension");
    expect(open?.tabSource.entries).toEqual([
      { kind: "component", key: front },
      { kind: "control", id: PANEL_CONTROLS.viewDetails },
      { kind: "component", key: p1 },
      { kind: "component", key: p2 },
      { kind: "control", id: PANEL_CONTROLS.rearPanel },
      { kind: "control", id: PANEL_CONTROLS.close },
    ]);
  });

  it("shows a selected Component's details with its Group_Entities on the Rear_Panel", () => {
    const model = interactivePanelModel(
      STATE,
      { equipment: sw, face: "rear" },
      { kind: "item", key: p1 },
      false,
      DECLS,
    );
    expect(model?.componentDetails?.groupEntities).toEqual([
      { key: net, name: "net-1", kind: "Network" },
    ]);
    if (model === undefined) throw new Error("no model");
    const order = panelOrder(STATE, model, (key) => key === cable).map(focusEntryId);
    expect(order).toEqual([
      `c:${p1}`,
      `l:${p1}:${cable}`,
      `c:${p2}`,
      `l:${p2}:${cable}`,
      `k:${groupControlId(net)}`,
      `k:${PANEL_CONTROLS.close}`,
    ]);
    expect(groupOfControl(groupControlId(net))).toBe(net);
    expect(panelOrder(STATE, model, () => false)).toHaveLength(4);
  });
});

describe("format (smoke)", () => {
  it("formats values without a locale", () => {
    expect(fieldValueText(undefined)).toBe("Not reported");
    expect(fieldValueText(["a", "b"])).toBe("a, b");
    expect(fieldValueText(true)).toBe("Yes");
    expect(bytesText(8_589_934_592)).toBe("8 GiB");
    expect(bytesText(1536)).toBe("1.5 KiB");
    expect(timeText(0)).toBe("1970-01-01 00:00:00 UTC");
    expect(
      locationText({
        row: "r" as RowId,
        rowPosition: 2,
        rack: "k" as RackId,
        rackPosition: 3,
        firstSlot: 5,
        slotSpan: 2,
      }),
    ).toBe("Row 2, Rack 3, Rack_Slots 5 to 6");
  });
});
