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
import {
  BOTH_FACES,
  type ClientExtensionPart,
  type EquipmentAppearance,
  type FaceMarker,
  type OverviewAppearance,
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

export const HOST_SERVER_APPEARANCE: EquipmentAppearance = {
  id: COMPUTE_APPEARANCE_IDS.hostServer,
  faceStyle: SERVER_FACE_STYLE,
  statusLed: true,
};

export const VM_SERVER_APPEARANCE: EquipmentAppearance = {
  id: COMPUTE_APPEARANCE_IDS.vmServer,
  faceStyle: SERVER_FACE_STYLE,
  statusLed: true,
  marker: VM_MARKER,
};

export const HOST_RACK_OVERVIEW: OverviewAppearance = {
  id: COMPUTE_APPEARANCE_IDS.hostRack,
  outline: "solid",
  pattern: "none",
};

export const VM_RACK_OVERVIEW: OverviewAppearance = {
  id: COMPUTE_APPEARANCE_IDS.vmRack,
  outline: "double",
  pattern: "none",
};

/** The Compute client part, registered through `registerClientPart`. */
export const COMPUTE_CLIENT_PART: ClientExtensionPart = {
  extension: COMPUTE_EXTENSION_NAME,
  appearances: {
    equipment: [HOST_SERVER_APPEARANCE, VM_SERVER_APPEARANCE],
    overview: [HOST_RACK_OVERVIEW, VM_RACK_OVERVIEW],
  },
};
