// The Compute client part (hall-view design.md, design choices 9 and 14; Requirement 1, criteria
// 4, 5, 10; Requirement 3, criterion 10).
//
// The Compute_Extension's backend module is `packages/backend/src/extensions/compute.ts`, so its
// client part lives here, in the client package, instead of in an `extension-compute` package of
// its own (design choice 9). It is data that the renderer and the Overview_Map read, and it
// registers through `registerClientPart` in `render-model/appearances.ts`, the same interface that
// later Extension packages use. The three.js materials come from `three-appearances.ts` beside
// this file.
//
// The identifiers restate the `appearanceId` and `overviewAppearanceId` values of the
// Compute_Extension's declaration in the backend module, which the client cannot import:
// - `compute-host-server`: the Host_Server Face_Design (hall-polish design choice 36;
//   Requirement 29, criterion 8): a Pattern_Zone with a row of eight drive bays at its left, each
//   with an outline, a handle bar along its lower edge, and a neutral light at its top, and the
//   rest of the Pattern_Zone free as the front Component_Area; no Kind_Tag, no Power_Button,
//   and no Type_Accent (Requirement 32, criterion 3; Requirement 35, criterion 6).
// - `compute-vm-server`: the VM_Server Face_Design (Requirement 29, criterion 9): the VM_Marker,
//   which is the vent-slit Pattern_Zone right of the Kind_Tag VM on the front and the Kind_Tag
//   plate VM on the rear (Requirement 32, criterion 1; design choice 46), the Power_Button in the
//   Control_Zone (`faceContentOf` gives the VM_Server front the Power_Indicator; task 62 draws the
//   button), and the Type_Accent (Requirement 35, criterion 6). The 80 mm hatch band is gone.
// - `compute-host-rack` and `compute-vm-rack`: Overview_Map cells with a solid and a double
//   outline, so the two Rack_Kinds differ without colour (Requirement 3, criterion 10).
//
// The Quantity_Gauges and Color_By_Modes (hall-polish design choice 6; Requirement 4, criteria 1
// to 5; Requirement 26, criterion 17): the VM_Server shows vCPU pips, a memory size bar, and the
// CPU and memory activity bars, and keeps the CPU activity bar beside the Power_Button's
// Activity_Step (Requirement 37, criterion 13); the Host_Server shows CPU and memory load bars.
// Both draw them on the lower line of the Name_Zone (Requirement 29, criterion 5). The activity
// gauges read Activity_Values, which reach the client under the `vm-activity` feature.
import type { PanelFace } from "@rackwalk/contract";
import { HALL_COLOURS } from "../../overlays/palette.js";
import {
  BOTH_FACES,
  type ClientExtensionPart,
  type ColorByModeRegistration,
  type EquipmentAppearance,
  type FaceMarker,
  type GaugeArea,
  type OverviewAppearance,
  type QuantityGauge,
  type QuantityScale,
  type ShapeFeature,
} from "../../render-model/appearances.js";

/** The name of the Compute_Extension (`COMPUTE_EXTENSION_NAME` in the backend module). */
export const COMPUTE_EXTENSION_NAME = "Compute";

/** The appearance identifiers that the Compute_Extension's declaration names. */
export const COMPUTE_APPEARANCE_IDS = {
  hostServer: "compute-host-server",
  vmServer: "compute-vm-server",
  hostRack: "compute-host-rack",
  vmRack: "compute-vm-rack",
} as const;

/** The face style of both Server appearances, which `three-appearances.ts` turns into materials. */
export const SERVER_FACE_STYLE = "server";

/**
 * The VM_Marker's Kind_Tag: the plain plate with the letters "VM" on the front, at the left end
 * of the vent-slit Pattern_Zone, and on the rear (hall-polish Requirement 32, criterion 1).
 */
export const VM_MARKER: FaceMarker = {
  pattern: "plain-tag",
  weight: "bold",
  text: "VM",
  faces: BOTH_FACES,
};

/** The declared fields that the gauges and Color_By_Modes read (hall-polish design choice 6). */
export const COMPUTE_GAUGE_FIELDS = {
  vcpuCount: "vcpuCount",
  memoryBytes: "memoryBytes",
  cpuUtilization: "cpuUtilization",
  memoryUtilization: "memoryUtilization",
} as const;

/** The Capability_Set feature of the VM Activity_Values (hall-polish Requirement 26). */
export const VM_ACTIVITY_FEATURE = "vm-activity";

const GIB = 2 ** 30;
const TIB = 2 ** 40;

/** One pip at 1 vCPU and one more per doubling, up to 8 pips at 128 vCPUs (Req 4.1). */
export const VCPU_SCALE: QuantityScale = { kind: "pips-log2", maxPips: 8 };

/** 12 equal steps of the base-2 logarithm from 0.5 GiB to 2 TiB, one per doubling (Req 4.1). */
export const MEMORY_SCALE: QuantityScale = {
  kind: "log2-range",
  min: 0.5 * GIB,
  max: 2 * TIB,
  steps: 12,
};

/** A percentage rounded down to a multiple of 10 points (Req 4.2, 26.17). */
export const PERCENT_SCALE: QuantityScale = { kind: "percent", stepPoints: 10 };

/** The vCPU gauge of a VM_Server; 0 vCPUs counts as no value (Req 4.3). */
export const VCPU_GAUGE: QuantityGauge = {
  field: COMPUTE_GAUGE_FIELDS.vcpuCount,
  label: "vCPU",
  form: "pips",
  scale: VCPU_SCALE,
  zeroIsNoValue: true,
};

/** The memory size gauge of a VM_Server; 0 bytes counts as no value (Req 4.3). */
export const MEMORY_GAUGE: QuantityGauge = {
  field: COMPUTE_GAUGE_FIELDS.memoryBytes,
  label: "Memory",
  form: "bar",
  scale: MEMORY_SCALE,
  zeroIsNoValue: true,
};

/**
 * The CPU activity gauge of a VM_Server, from its Activity_Values (Req 26.17, 26.18). It stays
 * beside the Activity_Step of the Power_Button's ring (Req 37.13; decisions item 71).
 */
export const VM_CPU_ACTIVITY_GAUGE: QuantityGauge = {
  field: COMPUTE_GAUGE_FIELDS.cpuUtilization,
  label: "CPU",
  form: "bar",
  scale: PERCENT_SCALE,
  activity: true,
};

/** The memory activity gauge of a VM_Server, from its Activity_Values (Req 26.17, 26.18). */
export const VM_MEMORY_ACTIVITY_GAUGE: QuantityGauge = {
  field: COMPUTE_GAUGE_FIELDS.memoryUtilization,
  label: "Memory use",
  form: "bar",
  scale: PERCENT_SCALE,
  activity: true,
};

/** The CPU load gauge of a Host_Server (Req 4.2). */
export const HOST_CPU_GAUGE: QuantityGauge = {
  field: COMPUTE_GAUGE_FIELDS.cpuUtilization,
  label: "CPU",
  form: "bar",
  scale: PERCENT_SCALE,
};

/** The memory load gauge of a Host_Server (Req 4.2). */
export const HOST_MEMORY_GAUGE: QuantityGauge = {
  field: COMPUTE_GAUGE_FIELDS.memoryUtilization,
  label: "Memory",
  form: "bar",
  scale: PERCENT_SCALE,
};

// The Face_Design features (hall-polish design choices 5, 36, and 46; Requirement 3, criteria 1,
// 2; Requirement 29, criteria 2, 8, 9). Rectangles are face-relative (`FaceRect`, shares of the
// face width and height from the face centre); the metres in the comments are on the 0.480 m face,
// whose zones (`render-model/face-design.ts`) are, from the viewer's left: the margin to -0.234 m,
// the left rack ear to -0.220 m, the Name_Zone to -0.080 m, the Pattern_Zone to 0.130 m, the
// Control_Zone to 0.220 m, the right rack ear to 0.234 m, and the margin. The heights are the
// shares of the size table of Requirement 30 (`FACE_SIZE_TABLE`), which `face-design.ts` holds
// between their smallest and largest sizes. The features are on the front only: the rear has no
// Pattern_Zone (Requirement 29, criterion 12), and it holds the Network_Ports and
// Virtual_Interfaces, so its Component_Area keeps its width.
const FRONT: readonly PanelFace[] = ["front"];

/** Metres on the 0.480 m face as a share of the face width. */
const u = (metres: number): number => metres / 0.48;

/**
 * The bezel: a rail along the top and the bottom of the Pattern_Zone, from -0.078 to 0.128 m,
 * above and below the bays, the vents, and the Kind_Tag plate, and outside the Component grid's
 * height, so it reserves nothing (Requirement 3, criteria 1, 2).
 */
export const SERVER_BEZEL: ShapeFeature = {
  name: "bezel",
  rects: [
    { u0: u(-0.078), u1: u(0.128), v0: 0.41, v1: 0.47 },
    { u0: u(-0.078), u1: u(0.128), v0: -0.47, v1: -0.41 },
  ],
  colour: "#363b42",
  fill: "solid",
  faces: FRONT,
};

/**
 * A handle at each side, from 2 to 5 mm in from the side edges, in the 6 mm margins outside the
 * rack ears, so the left one stays clear of the Type_Accent on the left rack ear (Requirement 3,
 * criteria 1, 2; Requirement 35, criterion 12).
 */
export const SERVER_HANDLES: ShapeFeature = {
  name: "handles",
  rects: [
    { u0: u(-0.238), u1: u(-0.235), v0: -0.36, v1: 0.36 },
    { u0: u(0.235), u1: u(0.238), v0: -0.36, v1: 0.36 },
  ],
  colour: "#8a939e",
  fill: "solid",
  faces: FRONT,
};

/**
 * The number of drive bays in the Host_Server's Pattern_Zone: eight, so that the bays leave the
 * right part of the Pattern_Zone free as the front Component_Area (user decision during hall-polish
 * task 60.1; Requirement 3, criterion 10; Requirement 29, criterion 13).
 */
export const HOST_DRIVE_BAY_COUNT = 8;

/** The pitch of the drive bays, in metres. */
export const HOST_DRIVE_BAY_PITCH = 0.017;

/** The left end of the row of drive bays: 3 mm in from the Pattern_Zone's left edge, in metres. */
const BAY_ROW_X0 = -0.077;

/**
 * The u-extent of the row of drive bays: eight bays of 17 mm from 3 mm inside the Pattern_Zone's
 * left edge (-0.077 to 0.059 m). Right of it, from 0.065 m (the bays' clearance) to 0.126 m (the
 * Status_LED's clearance), 61 mm of the Pattern_Zone stay free as the front Component_Area.
 */
const BAY_ROW = {
  u0: u(BAY_ROW_X0),
  u1: u(BAY_ROW_X0 + HOST_DRIVE_BAY_COUNT * HOST_DRIVE_BAY_PITCH),
} as const;

/**
 * The Host_Server's row of drive-bay outlines, 17 mm apart, each 0.70 of the face height tall
 * (the size table's drive-bay share; 60 mm on the 86 mm face of a Host_Rack of 20) and centred
 * in v (Requirement 29, criterion 8; Requirement 3, criterion 1).
 */
export const HOST_DRIVE_BAYS: ShapeFeature = {
  name: "drive-bays",
  rects: [{ ...BAY_ROW, v0: -0.35, v1: 0.35 }],
  // Lighter than the dark Host_Server Pattern_Zone tone (`HOST_PATTERN_TONE`), so that each
  // outline keeps about 2.3:1 against the background that the painter derives (task 60.1).
  colour: "#4a525c",
  fill: "outline",
  cells: { columns: HOST_DRIVE_BAY_COUNT, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/**
 * The handle bar of each drive bay, along its lower edge, 0.08 of the face height tall (the size
 * table's handle-bar share), one per bay (Requirement 29, criterion 8).
 */
export const HOST_DRIVE_BAY_HANDLES: ShapeFeature = {
  name: "drive-bay-handles",
  rects: [{ ...BAY_ROW, v0: -0.33, v1: -0.25 }],
  colour: "#8a939e",
  fill: "solid",
  cells: { columns: HOST_DRIVE_BAY_COUNT, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/**
 * The light of each drive bay, at the top of the bay, 0.06 of the face height tall (the size
 * table's light share), one per bay, in the one neutral `HALL_COLOURS.patternLight` (Requirement 29,
 * criteria 8 and 11). The face shaders of today draw each as the slot of its bay's cell; the
 * Face_Design painter (`renderer/face-paint.ts`, task 60.1) paints it as the square of the size
 * table in the bay's upper corner (`slot: "corner"`).
 */
export const HOST_DRIVE_BAY_LIGHTS: ShapeFeature = {
  name: "drive-bay-lights",
  rects: [{ ...BAY_ROW, v0: 0.25, v1: 0.31 }],
  colour: HALL_COLOURS.patternLight,
  fill: "solid",
  slot: "corner",
  cells: { columns: HOST_DRIVE_BAY_COUNT, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/** The number of vent slits in the VM_Server's Pattern_Zone. */
export const VM_VENT_SLIT_COUNT = 24;

/**
 * The VM_Server's vertical vent slits right of the Kind_Tag, from -0.022 to 0.124 m: the widest
 * Kind_Tag plate (Kind_Tag letters at their largest em of 20 mm) ends at -0.026 m, so the slits
 * never reach it. 24 slits at a pitch of 6.1 mm and a width of half the pitch, 3.0 mm, which is
 * the size table's vent-slit width on the 56 mm face of a VM_Rack of 30 (Requirement 29,
 * criterion 9; Requirement 30; Requirement 32, criterion 1), each 0.70 of the face height tall.
 */
export const VM_VENT_SLITS: ShapeFeature = {
  name: "vent-slits",
  rects: [{ u0: u(-0.022), u1: u(0.124), v0: -0.35, v1: 0.35 }],
  colour: "#1b1e22",
  fill: "solid",
  cells: { columns: VM_VENT_SLIT_COUNT, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/**
 * The gauge area of both Servers: the lower line of the Name_Zone, inside its 3 mm side pads
 * (-0.217 to -0.083 m), from 2 mm above the bottom edge to the height of the size table's gauge
 * share on the default faces (Requirement 29, criterion 5). `face-design.ts` gives each gauge's
 * rectangle on that line at every face height (`FaceDesignLayout.quantityGauges`).
 */
export const NAME_ZONE_GAUGE_AREA: GaugeArea = {
  rect: { u0: u(-0.217), u1: u(-0.083), v0: -0.47, v1: -0.35 },
  faces: FRONT,
};

/**
 * The Pattern_Zone tones of the two Servers (hall-polish Requirement 32, criterion 4; decisions
 * item 98), relative luminance 0.025 and 0.050 in the hue of `unitFace`: the Host_Server is the
 * darkest of the four groups, so its light handle bars, lights, and bay outlines read on it, and
 * the VM_Server the second, so its dark vent slits keep about 1.9:1 against its background. The
 * Switch takes 0.090 and the Sealed_Units 0.150 (task 60.1).
 */
export const HOST_PATTERN_TONE = "#282c32";
export const VM_PATTERN_TONE = "#3a4048";

export const HOST_SERVER_APPEARANCE: EquipmentAppearance = {
  id: COMPUTE_APPEARANCE_IDS.hostServer,
  faceStyle: SERVER_FACE_STYLE,
  statusLed: true,
  patternTone: HOST_PATTERN_TONE,
  gauges: [HOST_CPU_GAUGE, HOST_MEMORY_GAUGE],
  gaugeArea: NAME_ZONE_GAUGE_AREA,
  features: [
    SERVER_BEZEL,
    SERVER_HANDLES,
    HOST_DRIVE_BAYS,
    HOST_DRIVE_BAY_HANDLES,
    HOST_DRIVE_BAY_LIGHTS,
  ],
};

export const VM_SERVER_APPEARANCE: EquipmentAppearance = {
  id: COMPUTE_APPEARANCE_IDS.vmServer,
  faceStyle: SERVER_FACE_STYLE,
  statusLed: true,
  patternTone: VM_PATTERN_TONE,
  marker: VM_MARKER,
  gauges: [VCPU_GAUGE, MEMORY_GAUGE, VM_CPU_ACTIVITY_GAUGE, VM_MEMORY_ACTIVITY_GAUGE],
  gaugeArea: NAME_ZONE_GAUGE_AREA,
  features: [SERVER_BEZEL, SERVER_HANDLES, VM_VENT_SLITS],
  typeAccent: true,
};

/** The Compute Color_By_Modes, in menu order (Req 4.4, 4.5; hall-polish design choice 6). */
export const COMPUTE_COLOR_BY_MODES: readonly ColorByModeRegistration[] = [
  {
    id: "vm-size",
    label: "VM size",
    appearances: [COMPUTE_APPEARANCE_IDS.vmServer],
    field: COMPUTE_GAUGE_FIELDS.vcpuCount,
    scale: VCPU_SCALE,
  },
  {
    id: "host-cpu",
    label: "Host CPU load",
    appearances: [COMPUTE_APPEARANCE_IDS.hostServer],
    field: COMPUTE_GAUGE_FIELDS.cpuUtilization,
    scale: PERCENT_SCALE,
  },
  {
    id: "host-memory",
    label: "Host memory load",
    appearances: [COMPUTE_APPEARANCE_IDS.hostServer],
    field: COMPUTE_GAUGE_FIELDS.memoryUtilization,
    scale: PERCENT_SCALE,
  },
  {
    id: "vm-cpu-activity",
    label: "VM CPU activity",
    appearances: [COMPUTE_APPEARANCE_IDS.vmServer],
    field: COMPUTE_GAUGE_FIELDS.cpuUtilization,
    scale: PERCENT_SCALE,
    requiresFeature: VM_ACTIVITY_FEATURE,
  },
];

export const HOST_RACK_OVERVIEW: OverviewAppearance = {
  id: COMPUTE_APPEARANCE_IDS.hostRack,
  outline: "solid",
  pattern: "none",
  // The Host_Rack frame tint of the hall palette (hall-polish design choice 4; Req 2.9, 2.11).
  rackLook: { frameTint: "#283643" },
};

export const VM_RACK_OVERVIEW: OverviewAppearance = {
  id: COMPUTE_APPEARANCE_IDS.vmRack,
  outline: "double",
  pattern: "none",
  // The VM_Rack frame tint of the hall palette (hall-polish design choice 4; Req 2.9, 2.11).
  rackLook: { frameTint: "#3b313f" },
};

/** The Compute client part, registered through `registerClientPart`. */
export const COMPUTE_CLIENT_PART: ClientExtensionPart = {
  extension: COMPUTE_EXTENSION_NAME,
  appearances: {
    equipment: [HOST_SERVER_APPEARANCE, VM_SERVER_APPEARANCE],
    overview: [HOST_RACK_OVERVIEW, VM_RACK_OVERVIEW],
  },
  colorByModes: COMPUTE_COLOR_BY_MODES,
};
