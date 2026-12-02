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
// - `compute-host-server`: a plain 1-slot server face with a Status_LED.
// - `compute-vm-server`: the same face with the VM_Marker, a bold diagonal hatch band and the
//   letters "VM" on the front and the rear, a shape-and-text cue readable without colour
//   (Requirement 1, criterion 5).
// - `compute-host-rack` and `compute-vm-rack`: Overview_Map cells with a solid and a double
//   outline, so the two Rack_Kinds differ without colour (Requirement 3, criterion 10).
//
// The Quantity_Gauges and Color_By_Modes (hall-polish design choice 6; Requirement 4, criteria 1
// to 5; Requirement 26, criterion 17): the VM_Server shows vCPU pips, a memory size bar, and the
// CPU and memory activity bars; the Host_Server shows CPU and memory load bars. The activity
// gauges read Activity_Values, which reach the client under the `vm-activity` feature.
import type { PanelFace } from "@rackwalk/contract";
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

/** The VM_Marker: a bold diagonal hatch band and the letters "VM" on the front and the rear. */
export const VM_MARKER: FaceMarker = {
  pattern: "diagonal-hatch-band",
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

/** The CPU activity gauge of a VM_Server, from its Activity_Values (Req 26.17, 26.18). */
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

// The shape features (hall-polish design choice 5; Requirement 3, criteria 1, 2). Rectangles are
// face-relative (`FaceRect`); the metres in the comments are on the 0.480 m face, whose Status_LED
// and icon take u up to about -0.18 m and whose VM_Marker text ends at about -0.03 m. The features
// are on the front only: the rear holds the Network_Ports and Virtual_Interfaces, so its
// Component_Area keeps its width. The colours stand at 1.5:1 to 2.4:1 against `unitFace`.
const FRONT: readonly PanelFace[] = ["front"];

/** The bezel: a rail along the top and the bottom margin, outside the Component grid's height. */
export const SERVER_BEZEL: ShapeFeature = {
  name: "bezel",
  rects: [
    { u0: -0.47, u1: 0.47, v0: 0.41, v1: 0.47 },
    { u0: -0.47, u1: 0.47, v0: -0.47, v1: -0.41 },
  ],
  colour: "#363b42",
  fill: "solid",
  faces: FRONT,
};

/** A handle at each side, 4 to 10 mm in from the side edges, inside the edge margins. */
export const SERVER_HANDLES: ShapeFeature = {
  name: "handles",
  rects: [
    { u0: -0.4917, u1: -0.4792, v0: -0.36, v1: 0.36 },
    { u0: 0.4792, u1: 0.4917, v0: -0.36, v1: 0.36 },
  ],
  colour: "#8a939e",
  fill: "solid",
  faces: FRONT,
};

/** The Host_Server's row of eight drive-bay outlines, from -0.144 to 0.048 m (Req 3.1). */
export const HOST_DRIVE_BAYS: ShapeFeature = {
  name: "drive-bays",
  rects: [{ u0: -0.3, u1: 0.1, v0: -0.3, v1: 0.3 }],
  colour: "#22262b",
  fill: "outline",
  cells: { columns: 8, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/** The VM_Server's band of twelve vent slots, from 0 to 0.06 m (Req 3.2). */
export const VM_VENT_SLOTS: ShapeFeature = {
  name: "vent-slots",
  rects: [{ u0: 0, u1: 0.125, v0: -0.3, v1: 0.3 }],
  colour: "#1b1e22",
  fill: "solid",
  cells: { columns: 12, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/** The Host_Server's gauge area, from 0.072 to 0.202 m, right of the drive bays. */
export const HOST_GAUGE_AREA: GaugeArea = {
  rect: { u0: 0.15, u1: 0.42, v0: -0.16, v1: 0.16 },
  faces: FRONT,
};

/** The VM_Server's gauge area, from 0.072 to 0.192 m, between the vents and the Power_Indicator. */
export const VM_GAUGE_AREA: GaugeArea = {
  rect: { u0: 0.15, u1: 0.4, v0: -0.36, v1: 0.36 },
  faces: FRONT,
};

export const HOST_SERVER_APPEARANCE: EquipmentAppearance = {
  id: COMPUTE_APPEARANCE_IDS.hostServer,
  faceStyle: SERVER_FACE_STYLE,
  statusLed: true,
  gauges: [HOST_CPU_GAUGE, HOST_MEMORY_GAUGE],
  gaugeArea: HOST_GAUGE_AREA,
  features: [SERVER_BEZEL, SERVER_HANDLES, HOST_DRIVE_BAYS],
};

export const VM_SERVER_APPEARANCE: EquipmentAppearance = {
  id: COMPUTE_APPEARANCE_IDS.vmServer,
  faceStyle: SERVER_FACE_STYLE,
  statusLed: true,
  marker: VM_MARKER,
  gauges: [VCPU_GAUGE, MEMORY_GAUGE, VM_CPU_ACTIVITY_GAUGE, VM_MEMORY_ACTIVITY_GAUGE],
  gaugeArea: VM_GAUGE_AREA,
  features: [SERVER_BEZEL, SERVER_HANDLES, VM_VENT_SLOTS],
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
