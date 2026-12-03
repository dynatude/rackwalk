// A hand-written Data_Hall for example-based tests of picking and panel facing (hall-view
// tasks.md, task 5.4): Rows of Racks with given placements, the entities of those placements,
// and the given Components and Links. Health is empty, so every lookup sees no Health_State.
//
// A Rack can name its Rack_Kind, the Equipment_Kind of its placements, the kind of their
// entities, and the fields of each entity; without them it is a "Rack" of "Server" Equipment of
// "Server_Entity" entities without fields. A Row can name its Availability_Zone (default "az-1",
// null for the Regional_Block), and the extras can set Racks_Per_Row (default 20), so a fixture
// can build several zone blocks (hall-view Requirement 11; task 28.4). `REPORTED_LOW_VM_ROWS` and `reportedLowVmHallResponse`
// are the reported case of the bugfix `low-equipment-not-visible` (bugfix.md, Introduction).
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldValues,
  type KindName,
  type LayoutAndState,
  type Link,
  type LinkKey,
  type PanelFace,
  type RackId,
  type RowId,
  type WireComponent,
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
  /** The Rack_Kind; default "Rack". */
  rackKind?: KindName;
  /** The Equipment_Kind of every placement; default "Server". */
  equipmentKind?: KindName;
  /** The kind of the entity of every placement; default "Server_Entity". */
  entityKind?: KindName;
  /** The fields of each entity by entity key; an entity without an entry has no fields. */
  fields?: Readonly<Partial<Record<EntityKey, FieldValues>>>;
}

export interface FixedRow {
  id: string;
  racks: readonly FixedRack[];
  /**
   * The Availability_Zone that the Row holds, which decides its zone block (Requirement 11), or
   * null for a Row of the Regional_Block; default "az-1". The entities of its Racks get the same
   * zone, or "none" for null.
   */
  availabilityZone?: string | null;
}

export interface FixedHallExtras {
  components?: readonly WireComponent[];
  links?: readonly Link[];
  /**
   * The Racks_Per_Row of the response and of the geometry; default `options.racksPerRow`, else
   * 20. A `racksPerRow` in `options` still wins for the geometry.
   */
  racksPerRow?: number;
  options?: Partial<GeometryOptions>;
}

/** The Racks_Per_Row of the extras: `racksPerRow`, else `options.racksPerRow`, else 20. */
function racksPerRowOf(extras: FixedHallExtras): number {
  return extras.racksPerRow ?? extras.options?.racksPerRow ?? 20;
}

/** The Availability_Zone of a Row: its own, else "az-1". */
function zoneOf(row: FixedRow): string | null {
  return row.availabilityZone === undefined ? "az-1" : row.availabilityZone;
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
  const entities = rows.flatMap((row) =>
    row.racks.flatMap((rack) =>
      rack.placements.map(([key]) => ({
        key,
        kind: rack.entityKind ?? ("Server_Entity" as KindName),
        availabilityZone: zoneOf(row) ?? "none",
        fields: { ...(rack.fields?.[key] ?? {}) },
      })),
    ),
  );
  return {
    racksPerRow: racksPerRowOf(extras),
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: rows.map((row, i) => ({
        id: row.id as RowId,
        position: i + 1,
        availabilityZone: zoneOf(row),
        racks: row.racks.map((rack) => ({
          id: rack.id as RackId,
          position: rack.position,
          rackKind: rack.rackKind ?? ("Rack" as KindName),
          slotCount: rack.slotCount,
          placements: rack.placements.map(([entityKey, firstSlot, slotSpan]) => ({
            entityKey,
            equipmentKind: rack.equipmentKind ?? ("Server" as KindName),
            firstSlot,
            slotSpan,
          })),
        })),
      })),
    },
    entities: entities.map(({ key, kind, availabilityZone, fields }) => ({
      key,
      providerId: key,
      kind,
      name: key,
      region: "region-1",
      availabilityZone,
      healthSignals: [],
      fields,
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
  const options: Partial<GeometryOptions> = {
    racksPerRow: racksPerRowOf(extras),
    ...extras.options,
  };
  return { state, geometry: placeHall(state.layout, options) };
}

/**
 * The response with every Row, Rack, Equipment item, and entity Healthy, so that every lookup
 * sees a Health_State. Returns a new response; the given one is not changed.
 */
export function withHealthyHealth(response: LayoutAndState): LayoutAndState {
  const healthy = { state: "Healthy" } as const;
  const rows: LayoutAndState["health"]["rows"] = {};
  const racks: LayoutAndState["health"]["racks"] = {};
  const equipment: LayoutAndState["health"]["equipment"] = {};
  const items: LayoutAndState["health"]["items"] = {};
  for (const row of response.dataHall.rows) {
    rows[row.id] = healthy;
    for (const rack of row.racks) {
      racks[rack.id] = healthy;
      for (const p of rack.placements) {
        equipment[p.entityKey] = healthy;
        items[p.entityKey] = healthy;
      }
    }
  }
  return { ...response, health: { dataHall: healthy, rows, racks, equipment, items } };
}

// ---- The reported case of the bugfix low-equipment-not-visible ------------------------------

/** VM_Slots_Per_Rack of `packages/backend/config/demo.json`. */
export const REPORTED_VM_SLOTS_PER_RACK = 40;
/** The Rack of the reported case. */
export const REPORTED_RACK_ID = "rack-1" as RackId;
/** The two VMs of the reported case, in Rack_Slot order. */
export const REPORTED_VM_KEYS: readonly EntityKey[] = [
  "c1:vm-web-1" as EntityKey,
  "c1:vm-web-2" as EntityKey,
];

/**
 * The Rows of the reported case: one Row, one VM_Rack of 40 Rack_Slots, and the 2 running VMs in
 * consecutive Rack_Slots from `firstSlot` (1, as the Layout_Mapper fills a new VM_Rack).
 */
export function reportedLowVmRows(firstSlot = 1): FixedRow[] {
  const fields: Partial<Record<EntityKey, FieldValues>> = {};
  for (const key of REPORTED_VM_KEYS) fields[key] = { powerState: "Running" };
  return [
    {
      id: "row-1",
      racks: [
        {
          id: REPORTED_RACK_ID,
          position: 1,
          slotCount: REPORTED_VM_SLOTS_PER_RACK,
          placements: REPORTED_VM_KEYS.map((key, i): FixedPlacement => [key, firstSlot + i, 1]),
          rackKind: COMPUTE_KINDS.vmRack,
          equipmentKind: COMPUTE_KINDS.vmServer,
          entityKind: COMPUTE_KINDS.vm,
          fields,
        },
      ],
    },
  ];
}

/** The reported case: its 2 VM_Servers in Rack_Slots 1 and 2, all Healthy. */
export const REPORTED_LOW_VM_ROWS: readonly FixedRow[] = reportedLowVmRows();

/** The Layout and state of the reported case, or of it with the VMs from `firstSlot`. */
export function reportedLowVmHallResponse(firstSlot = 1): LayoutAndState {
  return withHealthyHealth(fixedHallResponse(reportedLowVmRows(firstSlot)));
}

// ---- The measured cases of the bugfix component-labels-and-marker-overlap -------------------

/** The Component_Kinds and the Equipment_Kind of the label cases. */
export const LABEL_CASE_KINDS = {
  virtualInterface: "Virtual_Interface" as KindName,
  networkPort: "Network_Port" as KindName,
  switchEquipment: "Switch_Equipment" as KindName,
  switchEntity: "Switch" as KindName,
  networkRack: "Network_Rack" as KindName,
  /** A Component_Kind without an appearance: drawn as the plain marker. */
  sensor: "Sensor" as KindName,
} as const;

/**
 * The public declaration of the label cases: the Network_Extension's Component_Kinds with their
 * display fields, a Switch_Equipment whose appearance identifier no client part registers (so it
 * is drawn as the plain unit with the face label "Switch_Equipment"), and a Sensor Component_Kind
 * without an appearance (the plain marker).
 */
export const LABEL_CASE_DECLARATION: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [{ name: LABEL_CASE_KINDS.switchEntity, fields: [], features: [] }],
  equipmentKinds: [
    { name: LABEL_CASE_KINDS.switchEquipment, height: 1, appearanceId: "unregistered-switch" },
  ],
  rackKinds: [{ name: LABEL_CASE_KINDS.networkRack, overviewAppearanceId: "network-rack" }],
  componentKinds: [
    {
      name: LABEL_CASE_KINDS.virtualInterface,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "virtual-interface",
      fields: [
        { name: "ipAddresses", label: "IP addresses", forDisplay: true },
        { name: "connectionState", label: "Connection state", forDisplay: true },
      ],
      features: [],
    },
    {
      name: LABEL_CASE_KINDS.networkPort,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "network-port",
      fields: [
        { name: "speed", label: "Speed (Mbit/s)", forDisplay: true },
        { name: "linkState", label: "Link state", forDisplay: true },
      ],
      features: [],
    },
    {
      name: LABEL_CASE_KINDS.sensor,
      panelFace: "front",
      countsTowardEquipment: false,
      appearanceId: "",
      fields: [{ name: "reading", label: "Reading", forDisplay: true }],
      features: [],
    },
  ],
  linkKinds: [],
  associationKinds: [],
  viewLayer: "Network",
  operations: [],
};

/** One measured case: its name, its Rows, and its Components. */
export interface LabelCase {
  name: string;
  rows: FixedRow[];
  components: WireComponent[];
}

function labelComponent(
  key: string,
  entityKey: EntityKey,
  kind: KindName,
  panelFace: PanelFace,
  fields: FieldValues,
): WireComponent {
  return { ...fixedComponent(key as ComponentKey, entityKey, panelFace), kind, fields };
}

/**
 * The measured cases (design.md, Examples): one 40-slot VM_Rack whose VM_Server holds 1 to 4
 * Virtual_Interfaces on the rear; one 20-slot Host_Rack whose Host_Server holds 8 Network_Ports on
 * the rear; a Switch_Equipment drawn as the plain unit with 3 Network_Ports; and a Host_Server
 * with one plain-marker Sensor on the front.
 */
export function labelCases(): LabelCase[] {
  const vm = "c1:vm-1" as EntityKey;
  const host = "c1:host-1" as EntityKey;
  const sw = "c1:switch-1" as EntityKey;
  const cases: LabelCase[] = [];
  for (let n = 1; n <= 4; n++) {
    cases.push({
      name: `VM_Server rear with ${n} Virtual_Interface${n === 1 ? "" : "s"}`,
      rows: [
        {
          id: "row-1",
          racks: [
            {
              id: "rack-vm",
              position: 1,
              slotCount: 40,
              placements: [[vm, 1, 1]],
              rackKind: COMPUTE_KINDS.vmRack,
              equipmentKind: COMPUTE_KINDS.vmServer,
              entityKind: COMPUTE_KINDS.vm,
              fields: { [vm]: { powerState: "Running" } },
            },
          ],
        },
      ],
      components: Array.from({ length: n }, (_, i) =>
        labelComponent(`c1:vif-${i}`, vm, LABEL_CASE_KINDS.virtualInterface, "rear", {
          ipAddresses: [`10.0.0.${i + 10}`],
          connectionState: "Connected",
        }),
      ),
    });
  }
  const hostRow = (): FixedRow => ({
    id: "row-1",
    racks: [
      {
        id: "rack-host",
        position: 1,
        slotCount: 20,
        placements: [[host, 1, 1]],
        rackKind: COMPUTE_KINDS.hostRack,
        equipmentKind: COMPUTE_KINDS.hostServer,
        entityKind: COMPUTE_KINDS.host,
      },
    ],
  });
  cases.push({
    name: "Host_Server rear with 8 Network_Ports",
    rows: [hostRow()],
    components: Array.from({ length: 8 }, (_, i) =>
      labelComponent(`c1:port-${i}`, host, LABEL_CASE_KINDS.networkPort, "rear", {
        speed: 25000,
        linkState: "Up",
      }),
    ),
  });
  cases.push({
    name: "plain Switch_Equipment rear with 3 Network_Ports",
    rows: [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-net",
            position: 1,
            slotCount: 40,
            placements: [[sw, 1, 1]],
            rackKind: LABEL_CASE_KINDS.networkRack,
            equipmentKind: LABEL_CASE_KINDS.switchEquipment,
            entityKind: LABEL_CASE_KINDS.switchEntity,
          },
        ],
      },
    ],
    components: Array.from({ length: 3 }, (_, i) =>
      labelComponent(`c1:swport-${i}`, sw, LABEL_CASE_KINDS.networkPort, "rear", {
        speed: 10000,
        linkState: i === 0 ? "Down" : "Up",
      }),
    ),
  });
  cases.push({
    name: "Host_Server front with a plain-marker Sensor",
    rows: [hostRow()],
    components: [labelComponent("c1:sensor-1", host, LABEL_CASE_KINDS.sensor, "front", {})],
  });
  return cases;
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
