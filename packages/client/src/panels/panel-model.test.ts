// Smoke test of the Interactive_Mode panel model and the value formatting (hall-view tasks.md,
// task 14.3). The unit tests of the content are task 14.7 and the DOM tests task 14.8.
import type {
  CloudIdentityStatus,
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  FeatureId,
  KindName,
  LayoutAndState,
  LinkKey,
  OperationId,
  OperationName,
  OperationPermission,
  OperationPublic,
  RackId,
  RowId,
  SessionOperation,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { componentOperationControlId } from "../a11y/focus-order.js";
import { connectLabel } from "../overlays/account-panel-model.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { bytesText, elapsedText, fieldValueText, locationText, timeText } from "./format.js";
import {
  activeOperationTexts,
  authenticationFailedConnections,
  focusEntryId,
  groupControlId,
  groupOfControl,
  interactivePanelModel,
  OPERATION_TEXTS,
  type OperationContext,
  operationControlId,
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

const RESPONSE = {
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
  operations: [],
} as unknown as LayoutAndState;
const STATE = fromLayoutAndState(RESPONSE);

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

// ---- Operations (vm-operations task 9.9; Req 2.1 to 2.9, 5.2, 7.8) --------------------------

const RESET = {
  name: "Reset_Switch" as OperationName,
  targetKind: kind("Switch"),
  validity: { stateField: "status", validFrom: ["up"], expectedResult: "up" },
  feature,
  disruptive: false,
} as unknown as OperationPublic;
const DISCONNECT = {
  name: "Disconnect_Port" as OperationName,
  targetKind: kind("Port"),
  validity: { stateField: "link", validFrom: ["Connected"], expectedResult: "Disconnected" },
  feature,
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "{target} stops passing traffic.",
} as unknown as OperationPublic;
const OPS_DECLS = [COMPUTE_PUBLIC_DECLARATION, { ...NETWORK, operations: [RESET, DISCONNECT] }];

const opId = "11111111-1111-4111-8111-111111111111" as OperationId;
const OPS_STATE = fromLayoutAndState({
  ...RESPONSE,
  capabilitySet: [feature],
  entities: [{ ...entity(sw, "Switch"), fields: { status: "up" } }, entity(net, "Network")],
  components: [
    { ...component(front, "front"), fields: { link: "Connected" } },
    { ...component(p1, "rear", [net]), fields: { link: "Connected" } },
    { ...component(p2, "rear"), fields: { link: "Down" } },
  ],
  operations: [
    { id: opId, operation: RESET.name, target: sw, submittedBy: "Bob", startedAt: 10_000 },
  ],
} as unknown as LayoutAndState);

const SIGN_IN = { method: "simulated", displayName: "Simulated sign-in" } as const;
const connected: CloudIdentityStatus = {
  connectionId: "c1" as ConnectionId,
  connectionName: "Lab",
  signIn: SIGN_IN,
  state: "connected",
  identityName: "alice@lab",
};
const none: CloudIdentityStatus = {
  connectionId: "c1" as ConnectionId,
  connectionName: "Lab",
  signIn: SIGN_IN,
  state: "none",
};

function context(
  identity: CloudIdentityStatus,
  permissions: Record<string, OperationPermission> = {},
  authenticationFailed: ConnectionId[] = [],
): OperationContext {
  return {
    identities: [identity],
    permission: (target, operation) => permissions[`${target}/${operation}`] ?? "Permitted",
    authenticationFailed: new Set(authenticationFailed),
  };
}

const FRONT = { equipment: sw, face: "front" } as const;

describe("interactivePanelModel Operations", () => {
  it("offers the entity's and the face Components' Operations with the Cloud_Identity name", () => {
    const model = interactivePanelModel(
      OPS_STATE,
      FRONT,
      NONE,
      false,
      OPS_DECLS,
      context(connected),
    );
    expect(model?.operations?.entity.map((e) => [e.operation, e.status])).toEqual([
      [RESET.name, "offered"],
    ]);
    expect(model?.operations?.components.get(front)?.map((e) => e.status)).toEqual(["offered"]);
    expect(model?.operations?.access).toEqual({ identityName: "alice@lab", signIn: undefined });
    expect(model?.operations?.targets).toEqual([sw, front]);
    expect(model?.tabSource.entries).toEqual([
      { kind: "component", key: front },
      { kind: "control", id: operationControlId(sw, RESET.name) },
      { kind: "control", id: PANEL_CONTROLS.viewDetails },
      { kind: "control", id: PANEL_CONTROLS.close },
    ]);
    expect(model?.tabSource.componentOperations?.get(front)).toEqual([DISCONNECT.name]);
  });

  it("shows a Refused Operation as not permitted and names no Cloud_Identity then", () => {
    const refused = context(connected, {
      [`${sw}/${RESET.name}`]: "Refused",
      [`${front}/${DISCONNECT.name}`]: "Refused",
    });
    const model = interactivePanelModel(OPS_STATE, FRONT, NONE, false, OPS_DECLS, refused);
    expect(model?.operations?.entity.map((e) => e.status)).toEqual(["not-permitted"]);
    expect(model?.operations?.access.identityName).toBeUndefined();
  });

  it("lists no entity Operations on a Rear_Panel and hides invalid ones, pending included", () => {
    const rear = { equipment: sw, face: "rear" } as const;
    const model = interactivePanelModel(
      OPS_STATE,
      rear,
      NONE,
      false,
      OPS_DECLS,
      context(connected),
    );
    expect(model?.operations?.entity).toEqual([]);
    expect(model?.operations?.components.get(p1)?.length).toBe(1);
    expect(model?.operations?.components.get(p2)).toEqual([]);
    const pending: OperationContext = {
      ...context(connected),
      pending: new Map([[opId, { operationId: opId, target: p1, stateField: "link", value: "x" }]]),
    };
    const overlaid = interactivePanelModel(OPS_STATE, rear, NONE, false, OPS_DECLS, pending);
    expect(overlaid?.operations?.components.get(p1)).toEqual([]);
  });

  it("puts a Component's Operations after the Component and its Links in the tab order", () => {
    const rear = { equipment: sw, face: "rear" } as const;
    const model = interactivePanelModel(
      OPS_STATE,
      rear,
      NONE,
      false,
      OPS_DECLS,
      context(connected),
    );
    if (model === undefined) throw new Error("no model");
    expect(panelOrder(OPS_STATE, model, () => true).map(focusEntryId)).toEqual([
      `c:${p1}`,
      `l:${p1}:${cable}`,
      `k:${operationControlId(p1, DISCONNECT.name)}`,
      `c:${p2}`,
      `l:${p2}:${cable}`,
      `k:${PANEL_CONTROLS.close}`,
    ]);
  });

  it("shows the Cloud_Sign_In control where no Cloud_Identity is held", () => {
    const model = interactivePanelModel(OPS_STATE, FRONT, NONE, false, OPS_DECLS, context(none));
    expect(model?.operations?.entity).toEqual([]);
    expect(model?.operations?.access).toEqual({
      identityName: undefined,
      signIn: {
        connectionId: "c1",
        label: connectLabel(SIGN_IN.displayName),
        reason: "no-identity",
      },
    });
    expect(model?.tabSource.entries).toContainEqual({
      kind: "control",
      id: PANEL_CONTROLS.cloudSignIn,
    });
    // No control where no Operation would be offered with a Cloud_Identity.
    const bare = interactivePanelModel(STATE, FRONT, NONE, false, OPS_DECLS, context(none));
    expect(bare?.operations?.access.signIn).toBeUndefined();
  });

  it("shows the Cloud_Sign_In control after an Authentication failure (Req 7.8)", () => {
    const failed = context(connected, {}, ["c1" as ConnectionId]);
    const model = interactivePanelModel(OPS_STATE, FRONT, NONE, false, OPS_DECLS, failed);
    expect(model?.operations?.access.signIn).toEqual({
      connectionId: "c1",
      label: OPERATION_TEXTS.signInAgain,
      reason: "authentication-failed",
    });
  });

  it("has no Operations without a context and keeps the active Operations", () => {
    const model = interactivePanelModel(OPS_STATE, FRONT, NONE, false, OPS_DECLS);
    expect(model?.operations).toBeUndefined();
    expect(model?.tabSource.componentOperations).toBeUndefined();
    expect(model?.entityActive.map((op) => op.id)).toEqual([opId]);
    expect(activeOperationTexts(model?.entityActive ?? [], 75_000)).toEqual([
      { id: opId, label: "Reset Switch", elapsed: "1 min 5 s" },
    ]);
  });
});

describe("authenticationFailedConnections", () => {
  const op = (status: SessionOperation["status"], errorCategory?: "Authentication" | "Conflict") =>
    ({
      id: opId,
      operation: RESET.name,
      target: { connectionId: "c1" },
      status,
      submittedAt: 0,
      ...(errorCategory === undefined ? {} : { errorCategory }),
    }) as unknown as SessionOperation;

  it("marks a Cloud_Connection whose latest ended Operation failed with Authentication", () => {
    expect([...authenticationFailedConnections([op("Failed", "Authentication")])]).toEqual(["c1"]);
    expect(
      authenticationFailedConnections([op("Failed", "Authentication"), op("In_Progress")]).size,
    ).toBe(1);
    expect(
      authenticationFailedConnections([op("Failed", "Authentication"), op("Succeeded")]).size,
    ).toBe(0);
    expect(authenticationFailedConnections([op("Failed", "Conflict")]).size).toBe(0);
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
    expect(elapsedText(-5)).toBe("0 s");
    expect(elapsedText(45_900)).toBe("45 s");
    expect(elapsedText(3_780_000)).toBe("1 h 3 min");
    expect(operationControlId(p1, "X" as OperationName)).toBe(
      componentOperationControlId(p1, "X" as OperationName),
    );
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
