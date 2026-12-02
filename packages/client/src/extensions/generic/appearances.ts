// The Generic client part (generic-resources design.md, design choice 12; Requirement 5,
// criteria 1 to 3).
//
// The Generic_Extension's backend module is the `@rackwalk/extension-generic` package. Its client
// part lives here, in the client package, beside the Compute client part, so `@rackwalk/client`
// takes no workspace dependency on an Extension package. It is data that the renderer and the
// Overview_Map read, and it registers through `registerClientPart` in
// `render-model/appearances.ts`. The three.js materials come from `three-appearances.ts` beside
// this file.
//
// The identifiers restate the `appearanceId`, `overviewAppearanceId`, and field name of the
// Generic_Extension's declaration, which the client does not import:
// - `generic-unit`: a flat plate with a thin inner border (face style `generic`), the marker of a
//   regular dot-grid band and the letters "RES" on the front and the rear, and on the front the
//   resource's provider type, cut at the start where it is long (Requirement 5, criteria 1, 2),
//   on a badge with the Resource_Category_Icon, and a disk-shelf variant (hall-polish
//   Requirement 3, criteria 4, 5).
// - `generic-rack`: an Overview_Map cell with a dashed outline and a dot pattern, a look that no
//   other Rack_Kind takes (Requirement 5, criterion 3).
// - `generic-storage-unit`: the `generic` plate with the marker of a bold stacked-bar band and the
//   letters "STO", and the provider type on the front (Requirement 12, criteria 1, 2).
// - `generic-storage-rack`: an Overview_Map cell with a solid outline and horizontal lines
//   (Requirement 12, criterion 3).
import type { PanelFace } from "@rackwalk/contract";
import {
  BOTH_FACES,
  type ClientExtensionPart,
  type EquipmentAppearance,
  type FaceLabel,
  type FaceMarker,
  type FaceRect,
  type OverviewAppearance,
  type ShapeFeature,
  type ShapeVariant,
} from "../../render-model/appearances.js";

/** The name of the Generic_Extension (`GENERIC_EXTENSION_NAME` in `@rackwalk/extension-generic`). */
export const GENERIC_EXTENSION_NAME = "Generic";

/** The appearance identifiers that the Generic_Extension's declaration names. */
export const GENERIC_APPEARANCE_IDS = {
  equipment: "generic-unit",
  rack: "generic-rack",
  storageEquipment: "generic-storage-unit",
  storageRack: "generic-storage-rack",
} as const;

/** The field of a Generic_Resource that holds the provider's name for its type. */
export const PROVIDER_TYPE_FIELD = "providerType";

/** The face style of `generic-unit`, which `three-appearances.ts` turns into a material. */
export const GENERIC_FACE_STYLE = "generic";

/** The Generic marker: a regular dot-grid band and the letters "RES" on the front and the rear. */
export const GENERIC_MARKER: FaceMarker = {
  pattern: "dot-grid-band",
  weight: "regular",
  text: "RES",
  faces: BOTH_FACES,
};

/** The front label: the provider type, or "Resource" where the resource has none. */
export const GENERIC_LABEL: FaceLabel = {
  text: "Resource",
  field: PROVIDER_TYPE_FIELD,
  keep: "end",
  faces: ["front"],
};

// The shape features (hall-polish design choice 5; Requirement 3, criteria 4, 5): a flat tray
// without a bezel, handles, vents, or drive bays, with a badge right of the Generic marker. The
// rectangles are face-relative (`FaceRect`); the metres in the comments are on the 0.480 m face.
// The front only, where the label is; the rear keeps the marker alone.
const FRONT: readonly PanelFace[] = ["front"];

/**
 * The badge, from -0.010 to 0.202 m, centred on the face label's centre (`LABEL_CENTRE_SHARE`);
 * it holds the Resource_Category_Icon (`GENERIC_BADGE_ICON`) and the provider type label. 1.9:1
 * against `unitFace`.
 */
export const GENERIC_BADGE: ShapeFeature = {
  name: "badge",
  rects: [{ u0: -0.02, u1: 0.42, v0: -0.38, v1: 0.38 }],
  colour: "#2a2e34",
  fill: "solid",
  faces: FRONT,
};

/** The disk-shelf badge, from -0.010 to 0.134 m, narrowed to leave room for the drive sleds. */
export const DISK_SHELF_BADGE: ShapeFeature = {
  ...GENERIC_BADGE,
  rects: [{ u0: -0.02, u1: 0.28, v0: -0.38, v1: 0.38 }],
};

/** Where the Resource_Category_Icon sits within either badge, at its left end: 24 mm wide. */
export const GENERIC_BADGE_ICON: FaceRect = { u0: -0.01, u1: 0.04, v0: -0.3, v1: 0.3 };

/** The disk-shelf's six vertical drive-sled outlines, from 0.144 to 0.226 m. 2.9:1 against `unitFace`. */
export const DISK_SHELF_SLEDS: ShapeFeature = {
  name: "drive-sleds",
  rects: [{ u0: 0.3, u1: 0.47, v0: -0.38, v1: 0.38 }],
  colour: "#9aa3ad",
  fill: "outline",
  cells: { columns: 6, rows: 1 },
  faces: FRONT,
  fineDetail: true,
};

/** The provider types drawn as a disk shelf, compared without regard to letter case (Req 3.5). */
export const DISK_SHELF_TYPES: readonly string[] = [
  "s3:bucket",
  "ec2:volume",
  "elasticfilesystem:file-system",
  "Microsoft.Storage/storageAccounts",
  "Microsoft.Compute/disks",
];

/** The disk-shelf variant of `generic-unit` (Requirement 3, criterion 5). */
export const DISK_SHELF_VARIANT: ShapeVariant = {
  name: "disk-shelf",
  field: PROVIDER_TYPE_FIELD,
  values: DISK_SHELF_TYPES,
  features: [DISK_SHELF_BADGE, DISK_SHELF_SLEDS],
};

export const GENERIC_UNIT_APPEARANCE: EquipmentAppearance = {
  id: GENERIC_APPEARANCE_IDS.equipment,
  faceStyle: GENERIC_FACE_STYLE,
  statusLed: true,
  label: GENERIC_LABEL,
  marker: GENERIC_MARKER,
  features: [GENERIC_BADGE],
  shapeVariants: [DISK_SHELF_VARIANT],
};

export const GENERIC_RACK_OVERVIEW: OverviewAppearance = {
  id: GENERIC_APPEARANCE_IDS.rack,
  outline: "dashed",
  pattern: "dots",
  // The Generic_Rack frame tint of the hall palette (hall-polish design choice 4; Req 2.9, 2.11).
  rackLook: { frameTint: "#3e3226" },
};

// The storage appearances (design choice 27; Requirement 12, criteria 1 to 3): Storage_Equipment
// keeps the `generic` face style and the Status_LED, and sets itself apart from Generic_Equipment
// by its marker, a bold band of stacked bars with the letters "STO", and its Overview_Map cell.

/** The storage marker: a bold band of stacked bars and the letters "STO" on the front and the rear. */
export const GENERIC_STORAGE_MARKER: FaceMarker = {
  pattern: "stacked-bar-band",
  weight: "bold",
  text: "STO",
  faces: BOTH_FACES,
};

/** The front label of Storage_Equipment: the provider type, or "Storage" where it has none. */
export const GENERIC_STORAGE_LABEL: FaceLabel = {
  text: "Storage",
  field: PROVIDER_TYPE_FIELD,
  keep: "end",
  faces: ["front"],
};

export const GENERIC_STORAGE_UNIT_APPEARANCE: EquipmentAppearance = {
  id: GENERIC_APPEARANCE_IDS.storageEquipment,
  faceStyle: GENERIC_FACE_STYLE,
  statusLed: true,
  label: GENERIC_STORAGE_LABEL,
  marker: GENERIC_STORAGE_MARKER,
};

/** The Storage_Rack cell: a solid outline and horizontal lines, with the plain frame tint. */
export const GENERIC_STORAGE_RACK_OVERVIEW: OverviewAppearance = {
  id: GENERIC_APPEARANCE_IDS.storageRack,
  outline: "solid",
  pattern: "horizontal-lines",
};

/** The Generic client part, registered through `registerClientPart`. */
export const GENERIC_CLIENT_PART: ClientExtensionPart = {
  extension: GENERIC_EXTENSION_NAME,
  appearances: {
    equipment: [GENERIC_UNIT_APPEARANCE, GENERIC_STORAGE_UNIT_APPEARANCE],
    overview: [GENERIC_RACK_OVERVIEW, GENERIC_STORAGE_RACK_OVERVIEW],
  },
};
