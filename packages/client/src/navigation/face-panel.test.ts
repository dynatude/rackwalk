import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  HealthState,
  ItemKey,
  KindName,
  LayoutAndState,
  PanelFace,
  RackId,
  RowId,
  WireComponent,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  type FixedPlacement,
  type FixedRow,
  fixedHall,
  perspectiveViewProjection,
} from "../../test/support/fixed-hall.js";
import { EYE_HEIGHT, isWalkable, placeHall } from "../geometry/place-hall.js";
import {
  distance3,
  distanceToPlaneRect,
  dot3,
  headingDirection,
  rayThrough,
  scale3,
  toFloor,
} from "../geometry/vec.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { facePanel, INTERACTION_DISTANCE, whichFace } from "./face-panel.js";
import { pickRay } from "./pick.js";

const host = "c1:host-1" as EntityKey;
const other = "c1:host-2" as EntityKey;
const rearPort = "c1:host-1-eth0" as ComponentKey;
const rearUncounted = "c1:host-1-ipmi" as ComponentKey;
const frontDisk = "c1:host-1-disk0" as ComponentKey;

const decls: ExtensionDeclarationPublic[] = [
  {
    name: "sample",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [
      componentKind("Port", "rear", true),
      componentKind("Mgmt_Port", "rear", false),
      componentKind("Disk", "front", true),
    ],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

function componentKind(name: string, panelFace: PanelFace, countsTowardEquipment: boolean) {
  return {
    name: name as KindName,
    panelFace,
    countsTowardEquipment,
    appearanceId: `sample-${name}`,
    fields: [],
    features: [],
  };
}

function component(key: ComponentKey, kind: string, panelFace: PanelFace): WireComponent {
  return {
    key,
    providerId: key,
    kind: kind as KindName,
    name: key,
    entityKey: host,
    panelFace,
    healthSignals: [],
    fields: {},
    groupEntities: [],
  };
}

/** Two Rows of one Rack each, so the hall has a front-to-front aisle between them. */
function response(): LayoutAndState {
  const rack = (id: string, entityKey: EntityKey, firstSlot: number) => ({
    id: id as RackId,
    position: 1,
    rackKind: "Host_Rack" as KindName,
    slotCount: 20,
    placements: [{ entityKey, equipmentKind: "Host_Server" as KindName, firstSlot, slotSpan: 1 }],
  });
  return {
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: [
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: "az-1",
          racks: [rack("r1", host, 1)],
        },
        {
          id: "row-2" as RowId,
          position: 2,
          availabilityZone: "az-1",
          racks: [rack("r2", other, 20)],
        },
      ],
    },
    entities: [host, other].map((key) => ({
      key,
      providerId: key,
      kind: "Host" as KindName,
      name: key,
      region: "region-1",
      availabilityZone: "az-1",
      healthSignals: [],
      fields: {},
    })),
    components: [
      component(rearPort, "Port", "rear"),
      component(rearUncounted, "Mgmt_Port", "rear"),
      component(frontDisk, "Disk", "front"),
    ],
    links: [],
    associations: [],
    health: {
      dataHall: { state: "Healthy" },
      rows: {},
      racks: {},
      equipment: {},
      items: {},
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
}

function entry(state: HealthState): HealthEntry {
  return state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
}

/** A state whose Health_States are the given ones; every other item is Healthy. */
function stateWith(
  equipment: HealthState,
  items: Partial<Record<ItemKey, HealthState>>,
): DisplayedState {
  const state = fromLayoutAndState(response());
  state.health.equipment[host] = entry(equipment);
  for (const key of [host, rearPort, rearUncounted, frontDisk] as ItemKey[]) {
    state.health.items[key] = entry(items[key] ?? "Healthy");
  }
  return state;
}

describe("facePanel", () => {
  const geometry = placeHall(fromLayoutAndState(response()).layout);

  for (const face of ["front", "rear"] as const) {
    it(`faces the ${face} panel from the aisle within Interaction_Distance`, () => {
      for (const key of [host, other]) {
        const pose = facePanel(geometry, key, face);
        const placed = geometry.equipment.get(key);
        expect(pose).toBeDefined();
        expect(placed).toBeDefined();
        if (pose === undefined || placed === undefined) return;
        const panel = face === "front" ? placed.frontFace : placed.rearFace;

        expect(pose.position.y).toBe(EYE_HEIGHT);
        expect(isWalkable(geometry, toFloor(pose.position))).toBe(true);
        expect(distance3(pose.position, panel.center)).toBeLessThanOrEqual(INTERACTION_DISTANCE);
        // Centred on the Equipment item, in front of the face, looking straight at it.
        expect(pose.position.x).toBeCloseTo(panel.center.x, 9);
        const toPose = {
          x: pose.position.x - panel.center.x,
          y: 0,
          z: pose.position.z - panel.center.z,
        };
        expect(dot3(toPose, panel.normal)).toBeGreaterThan(0);
        expect(dot3(headingDirection(pose.heading), scale3(panel.normal, -1))).toBeCloseTo(1, 9);
      }
    });
  }

  it("stands within Interaction_Distance in a wide aisle", () => {
    const wide = placeHall(fromLayoutAndState(response()).layout, { aisleWidth: 10 });
    const pose = facePanel(wide, other, "front");
    const placed = wide.equipment.get(other);
    expect(pose).toBeDefined();
    if (pose === undefined || placed === undefined) return;
    expect(isWalkable(wide, toFloor(pose.position))).toBe(true);
    expect(distance3(pose.position, placed.frontFace.center)).toBeLessThanOrEqual(
      INTERACTION_DISTANCE,
    );
  });

  it("returns undefined for an entity that the geometry does not place", () => {
    expect(facePanel(geometry, "c1:absent" as EntityKey, "front")).toBeUndefined();
  });
});

describe("facePanel in a multi-Row hall (Requirement 4, criterion 17)", () => {
  // Five Rows: three in the near column and two in the far one. Rows alternate their facing, so
  // the poses stand in outer, front-to-front, and back-to-back aisles. Rows hold 1 to 3 Racks,
  // and the Equipment is 1, 3, and 16 Rack_Slots tall.
  const rows: FixedRow[] = [0, 1, 2, 3, 4].map((r) => ({
    id: `row-${r + 1}`,
    racks: [0, 1, 2].slice(0, 1 + (r % 3)).map((k) => {
      const key = (slot: number) => `c1:r${r}-k${k}-s${slot}` as EntityKey;
      const placements: FixedPlacement[] =
        k === 2
          ? [[key(1), 1, 16]]
          : [
              [key(1), 1, 1],
              [key(5), 5, 3],
              [key(16), 16, 1],
            ];
      return { id: `rack-${r}-${k}`, position: k + 1, slotCount: 16, placements };
    }),
  }));

  for (const options of [{}, { aisleWidth: 10, crossAisleWidth: 5 }]) {
    it(`faces every Equipment item from a walkable pose within 3 m (${JSON.stringify(options)})`, () => {
      const { state, geometry } = fixedHall(rows, { options });
      // 9 Racks: 8 with three items and the one third Rack (Row 3) with one.
      expect(geometry.equipment.size).toBe(25);
      for (const placed of geometry.equipment.values()) {
        for (const face of ["front", "rear"] as const) {
          const pose = facePanel(geometry, placed.entityKey, face);
          expect(pose).toBeDefined();
          if (pose === undefined) return;
          const panel = face === "front" ? placed.frontFace : placed.rearFace;
          expect(pose.position.y).toBe(EYE_HEIGHT);
          expect(isWalkable(geometry, toFloor(pose.position))).toBe(true);
          expect(distance3(pose.position, panel.center)).toBeLessThanOrEqual(INTERACTION_DISTANCE);

          // A pointer at the centre of the face, from the pose, picks the Equipment item on that
          // face and allows Interactive_Mode.
          const ray = rayThrough(pose.position, panel.center);
          const hit = pickRay(
            geometry,
            state,
            ray,
            pose.position,
            { components: new Set(), links: new Map() },
            {
              viewProjection: perspectiveViewProjection(
                pose.position,
                headingDirection(pose.heading),
              ),
              width: 1920,
              height: 1080,
            },
          );
          expect(hit).toMatchObject({
            kind: "equipment",
            entityKey: placed.entityKey,
            face,
            withinInteractionDistance: true,
          });
          expect(distanceToPlaneRect(pose.position, panel)).toBeLessThanOrEqual(
            INTERACTION_DISTANCE,
          );
        }
      }
    });
  }
});

describe("whichFace", () => {
  it("faces the Rear_Panel when a counted rear Component alone has the Health_State", () => {
    expect(whichFace(stateWith("Critical", { [rearPort]: "Critical" }), decls, host)).toBe("rear");
    expect(
      whichFace(
        stateWith("Degraded", { [rearPort]: "Degraded", [frontDisk]: "Unknown" }),
        decls,
        host,
      ),
    ).toBe("rear");
  });

  it("faces the Front_Panel when the entity also has the Health_State", () => {
    expect(
      whichFace(stateWith("Critical", { [host]: "Critical", [rearPort]: "Critical" }), decls, host),
    ).toBe("front");
  });

  it("faces the Front_Panel when a counted front Component also has the Health_State", () => {
    expect(
      whichFace(
        stateWith("Critical", { [frontDisk]: "Critical", [rearPort]: "Critical" }),
        decls,
        host,
      ),
    ).toBe("front");
  });

  it("ignores rear Components whose Component_Kind does not count toward the Equipment", () => {
    expect(
      whichFace(
        stateWith("Critical", { [host]: "Critical", [rearUncounted]: "Critical" }),
        decls,
        host,
      ),
    ).toBe("front");
    expect(whichFace(stateWith("Critical", { [rearUncounted]: "Critical" }), decls, host)).toBe(
      "front",
    );
  });

  it("faces the Front_Panel when the rear Component has another Health_State", () => {
    expect(whichFace(stateWith("Critical", { [rearPort]: "Degraded" }), decls, host)).toBe("front");
  });

  it("faces the Front_Panel for Equipment without a Health_State or without Components", () => {
    const state = stateWith("Healthy", {});
    expect(whichFace(state, decls, host)).toBe("front");
    expect(whichFace(state, decls, other)).toBe("front");
  });
});
