// A hand-written Data_Hall for example-based tests of picking and panel facing (hall-view
// tasks.md, task 5.4): Rows of Racks with given placements, the entities of those placements,
// and the given Components and Links. Health is empty, so every lookup sees no Health_State.
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  LayoutAndState,
  Link,
  LinkKey,
  PanelFace,
  RackId,
  RowId,
  WireComponent,
} from "@rackwalk/contract";
import {
  type GeometryOptions,
  type HallGeometry,
  placeHall,
} from "../../src/geometry/place-hall.js";
import { cross3, type Mat4, normalize3, sub3, type Vec3, vec3 } from "../../src/geometry/vec.js";
import { type DisplayedState, fromLayoutAndState } from "../../src/state/displayed-state.js";

/** One Equipment item: the entity, its first Rack_Slot, and its height in Rack_Slots. */
export type FixedPlacement = readonly [entityKey: EntityKey, firstSlot: number, slotSpan: number];

export interface FixedRack {
  id: string;
  position: number;
  slotCount: number;
  placements: readonly FixedPlacement[];
}

export interface FixedRow {
  id: string;
  racks: readonly FixedRack[];
}

export interface FixedHallExtras {
  components?: readonly WireComponent[];
  links?: readonly Link[];
  options?: Partial<GeometryOptions>;
}

/** A Component of kind Port on the face of the entity's Equipment. */
export function fixedComponent(
  key: ComponentKey,
  entityKey: EntityKey,
  panelFace: PanelFace,
): WireComponent {
  return {
    key,
    providerId: key,
    kind: "Port" as KindName,
    name: key,
    entityKey,
    panelFace,
    healthSignals: [],
    fields: {},
    groupEntities: [],
  };
}

/** A Link of kind Cable between two Components. */
export function fixedLink(key: LinkKey, from: ComponentKey, to: ComponentKey): Link {
  return {
    key,
    providerId: key,
    kind: "Cable" as KindName,
    endpoints: [from, to],
    healthSignals: [],
    fields: {},
  };
}

/** The Layout and state of the hall: Rows in the given order, positions from 1. */
export function fixedHallResponse(
  rows: readonly FixedRow[],
  extras: FixedHallExtras = {},
): LayoutAndState {
  const entityKeys = rows.flatMap((row) =>
    row.racks.flatMap((rack) => rack.placements.map(([key]) => key)),
  );
  return {
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: rows.map((row, i) => ({
        id: row.id as RowId,
        position: i + 1,
        availabilityZone: "az-1",
        racks: row.racks.map((rack) => ({
          id: rack.id as RackId,
          position: rack.position,
          rackKind: "Rack" as KindName,
          slotCount: rack.slotCount,
          placements: rack.placements.map(([entityKey, firstSlot, slotSpan]) => ({
            entityKey,
            equipmentKind: "Server" as KindName,
            firstSlot,
            slotSpan,
          })),
        })),
      })),
    },
    entities: entityKeys.map((key) => ({
      key,
      providerId: key,
      kind: "Server_Entity" as KindName,
      name: key,
      region: "region-1",
      availabilityZone: "az-1",
      healthSignals: [],
      fields: {},
    })),
    components: [...(extras.components ?? [])],
    links: [...(extras.links ?? [])],
    associations: [],
    health: { dataHall: { state: "Healthy" }, rows: {}, racks: {}, equipment: {}, items: {} },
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

/** The displayed state and the geometry of the hall. */
export function fixedHall(
  rows: readonly FixedRow[],
  extras: FixedHallExtras = {},
): { state: DisplayedState; geometry: HallGeometry } {
  const state = fromLayoutAndState(fixedHallResponse(rows, extras));
  return { state, geometry: placeHall(state.layout, extras.options) };
}

/** The vertical field of view and aspect ratio of `perspectiveViewProjection` by default. */
export const TEST_FOV_Y = Math.PI / 3;
export const TEST_ASPECT = 16 / 9;

/**
 * A three.js-style perspective view-projection (projection times world-to-view) for a camera at
 * `eye` looking along `forward`, which must not be vertical. Clip-space w is the view depth.
 */
export function perspectiveViewProjection(
  eye: Vec3,
  forward: Vec3,
  fovY: number = TEST_FOV_Y,
  aspect: number = TEST_ASPECT,
): Mat4 {
  const back = normalize3(sub3(vec3(0, 0, 0), forward));
  const right = normalize3(cross3(vec3(0, 1, 0), back));
  const up = cross3(back, right);
  const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
  // biome-ignore format: column-major
  const view = [
    right.x, up.x, back.x, 0,
    right.y, up.y, back.y, 0,
    right.z, up.z, back.z, 0,
    -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
  ];
  const near = 0.05;
  const far = 200;
  const f = 1 / Math.tan(fovY / 2);
  // biome-ignore format: column-major
  const projection = [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ];
  const out: number[] = [];
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (projection[k * 4 + r] ?? 0) * (view[c * 4 + k] ?? 0);
      out.push(sum);
    }
  }
  return out as unknown as Mat4;
}
