// The Generic client part (generic-resources design.md, design choice 12; Requirement 5,
// criteria 1 to 3; hall-polish design choice 42).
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
// - `generic-unit` and `generic-storage-unit`: Sealed_Units (hall-polish Requirement 33). A closed
//   front without a handle, bay, sled, vent, port, or Power_Button (criterion 1), with the flat
//   pattern of the Resource_Category of the unit's provider type in the Pattern_Zone right of the
//   Kind_Tag (criterion 2), the Resource_Category_Icon and the provider-type Text_Window on the
//   lower Name_Zone line (criterion 3), the Type_Code on the Kind_Tag (Requirement 35,
//   criterion 1), and a Type_Accent (Requirement 35, criterion 6). The Kind_Tag plate has a single
//   border on Generic_Equipment and a double one on Storage_Equipment, on both faces
//   (criterion 5). The disk-shelf variant is gone: every Storage_Type is in the Resource_Category
//   storage, so it takes the storage pattern (Requirement 3, criterion 5, amended).
// - `generic-rack`: an Overview_Map cell with a dashed outline and a dot pattern, a look that no
//   other Rack_Kind takes (Requirement 5, criterion 3).
// - `generic-storage-rack`: an Overview_Map cell with a solid outline and horizontal lines
//   (Requirement 12, criterion 3).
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
import {
  GENERIC_TYPE_CODE_FALLBACK,
  STORAGE_TYPE_CODE_FALLBACK,
} from "../../render-model/type-code.js";
import {
  NAMED_PROVIDER_TYPES,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABELS,
  type ResourceCategory,
} from "./resource-categories.js";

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

/** The face style of the Sealed_Units, which `three-appearances.ts` turns into a material. */
export const GENERIC_FACE_STYLE = "generic";

// ---- The Kind_Tags ------------------------------------------------------------------------------

/**
 * The Kind_Tag of Generic_Equipment: a plate with a single border on the front and the rear,
 * holding the Type_Code of the provider type, or RES where it gives none (Requirement 33,
 * criterion 5; Requirement 35, criterion 1).
 */
export const GENERIC_KIND_TAG: FaceMarker = {
  pattern: "single-border-tag",
  weight: "bold",
  text: GENERIC_TYPE_CODE_FALLBACK,
  faces: BOTH_FACES,
  typeCode: { field: PROVIDER_TYPE_FIELD, fallback: GENERIC_TYPE_CODE_FALLBACK },
};

/** The Kind_Tag of Storage_Equipment: the same with a double border, and STO as the fallback. */
export const STORAGE_KIND_TAG: FaceMarker = {
  pattern: "double-border-tag",
  weight: "bold",
  text: STORAGE_TYPE_CODE_FALLBACK,
  faces: BOTH_FACES,
  typeCode: { field: PROVIDER_TYPE_FIELD, fallback: STORAGE_TYPE_CODE_FALLBACK },
};

// ---- The face labels ----------------------------------------------------------------------------

/**
 * The provider-type label of Generic_Equipment, drawn in its Text_Window right of the
 * Resource_Category_Icon (Requirement 33, criterion 3), keeping its end where it is cut; "Resource"
 * where the resource has no type.
 */
export const GENERIC_LABEL: FaceLabel = {
  text: "Resource",
  field: PROVIDER_TYPE_FIELD,
  keep: "end",
  faces: ["front"],
};

/** The provider-type label of Storage_Equipment, or "Storage" where it has none. */
export const GENERIC_STORAGE_LABEL: FaceLabel = {
  text: "Storage",
  field: PROVIDER_TYPE_FIELD,
  keep: "end",
  faces: ["front"],
};

// ---- The ten flat patterns ----------------------------------------------------------------------
//
// Each pattern lies in the part of the Pattern_Zone that the Kind_Tag leaves free at every face
// height: from x = −0.0192 to 0.1248 m on the 0.480 m face (the widest Kind_Tag plate ends at
// −0.026 m, and the Pattern_Zone at 0.130 m; `face-design.ts`), and from v = −0.35 to 0.35 of the
// face height. The rectangles are face-relative (`FaceRect`): u as a share of the face width from
// its centre, v of its height. Each pattern's marks are at least 20 mm wide or set in cells of at
// least 20 mm (Requirement 3, criterion 8). None has a handle, bay, vent, or port (criterion 1).
// The patterns are flat print, kept in the Reduced_Detail_Mode (design choice 50), so none is
// `fineDetail`.

/** The front face only: the flat pattern is on the Pattern_Zone of the front. */
const FRONT = ["front"] as const;

/** The left and right edges of every flat pattern, face-relative. */
export const SEALED_PATTERN_U0 = -0.04;
export const SEALED_PATTERN_U1 = 0.26;
/** The bottom and top edges of every flat pattern, face-relative. */
export const SEALED_PATTERN_V0 = -0.35;
export const SEALED_PATTERN_V1 = 0.35;

/** The colour of the flat patterns, sRGB: 2.9:1 against `unitFace`, as the former sled outlines. */
export const SEALED_PATTERN_COLOUR = "#9aa3ad";

const FULL: FaceRect = {
  u0: SEALED_PATTERN_U0,
  u1: SEALED_PATTERN_U1,
  v0: SEALED_PATTERN_V0,
  v1: SEALED_PATTERN_V1,
};

/** A horizontal band across the whole pattern width, from v0 to v1. */
function band(v0: number, v1: number): FaceRect {
  return { u0: SEALED_PATTERN_U0, u1: SEALED_PATTERN_U1, v0, v1 };
}

function pattern(
  category: ResourceCategory,
  rects: readonly FaceRect[],
  rest: Partial<Pick<ShapeFeature, "fill" | "cells" | "cellShape">> = {},
): ShapeFeature {
  return {
    name: `pattern-${category}`,
    legendName: RESOURCE_CATEGORY_LABELS[category],
    rects,
    colour: SEALED_PATTERN_COLOUR,
    fill: rest.fill ?? "solid",
    ...(rest.cells === undefined ? {} : { cells: rest.cells }),
    ...(rest.cellShape === undefined ? {} : { cellShape: rest.cellShape }),
    faces: FRONT,
  };
}

/** Six bars rising from left to right, each in a 24 mm cell, from 1/6 to the full height. */
function risingBars(): FaceRect[] {
  const cell = (SEALED_PATTERN_U1 - SEALED_PATTERN_U0) / 6;
  const height = SEALED_PATTERN_V1 - SEALED_PATTERN_V0;
  return Array.from({ length: 6 }, (_, i) => {
    const u0 = SEALED_PATTERN_U0 + i * cell + cell * 0.2;
    return {
      u0,
      u1: u0 + cell * 0.6,
      v0: SEALED_PATTERN_V0,
      v1: SEALED_PATTERN_V0 + (height * (i + 1)) / 6,
    };
  });
}

/** The flat pattern of each Resource_Category (the table of Requirement 33). */
export const SEALED_UNIT_PATTERNS: Readonly<Record<ResourceCategory, ShapeFeature>> = {
  // Four wide vertical bars: 18 mm slots in 36 mm cells.
  compute: pattern("compute", [FULL], { cells: { columns: 4, rows: 1 } }),
  // Three stacked horizontal bands, continuing the former stacked-bar storage marker.
  storage: pattern("storage", [band(0.2, 0.35), band(-0.075, 0.075), band(-0.35, -0.2)]),
  // Two rows of discs, six to a row in 24 mm cells.
  database: pattern("database", [FULL], { cells: { columns: 6, rows: 2 }, cellShape: "disc" }),
  // A row of five chevrons pointing right, in 28.8 mm cells.
  network: pattern("network", [FULL], { cells: { columns: 5, rows: 1 }, cellShape: "chevron" }),
  // A diamond lattice: two rows of six diamond outlines.
  "security-identity": pattern("security-identity", [FULL], {
    fill: "outline",
    cells: { columns: 6, rows: 2 },
    cellShape: "diamond",
  }),
  // A row of five square box outlines.
  containers: pattern("containers", [FULL], { fill: "outline", cells: { columns: 5, rows: 1 } }),
  // Three rows of dashes, six to a row.
  "messaging-integration": pattern(
    "messaging-integration",
    [band(0.22, 0.32), band(-0.05, 0.05), band(-0.32, -0.22)],
    { cells: { columns: 6, rows: 1 } },
  ),
  // Six bars rising from left to right.
  analytics: pattern("analytics", risingBars()),
  // A fine grid of dots, continuing the former dot-grid Generic marker: twelve by three in 12 mm
  // cells, set in the 144 mm pattern region.
  management: pattern("management", [FULL], { cells: { columns: 12, rows: 3 }, cellShape: "disc" }),
  // One wide band at mid-height.
  other: pattern("other", [band(-0.12, 0.12)]),
};

/**
 * The Face_Design variant of each Resource_Category but `other`: the provider types that the
 * Resource_Category mapping names for it (`resource-categories.ts`), compared without regard to
 * letter case, and its flat pattern. The variant's name is the Resource_Category, which is also
 * the face variant of `three-appearances.ts`, so two Sealed_Units of one appearance and one
 * Resource_Category share one Face_Design (Requirement 33, criterion 6). A type that the mapping
 * does not name, and a unit without a type, is in `other`, the appearance's own pattern.
 */
export const SEALED_UNIT_VARIANTS: readonly ShapeVariant[] = RESOURCE_CATEGORIES.filter(
  (category) => category !== "other",
).map((category) => ({
  name: category,
  field: PROVIDER_TYPE_FIELD,
  values: NAMED_PROVIDER_TYPES.filter(([, c]) => c === category).map(([type]) => type),
  features: [SEALED_UNIT_PATTERNS[category]],
}));

// ---- The appearances ----------------------------------------------------------------------------

/**
 * The Pattern_Zone tone of every Sealed_Unit, relative luminance 0.150 in the hue of `unitFace`,
 * the lightest of the four groups: the ten patterns share it, and the painter derives each
 * pattern's background so that each averages to it (hall-polish Requirement 32, criterion 4;
 * decisions item 98; task 60.1). White Kind_Tag letters keep about 5.2:1 on the plate in it.
 */
export const SEALED_PATTERN_TONE = "#636d79";

/** The parts that both Sealed_Unit appearances share. */
const SEALED_UNIT: Omit<EquipmentAppearance, "id" | "label" | "marker"> = {
  faceStyle: GENERIC_FACE_STYLE,
  statusLed: true,
  patternTone: SEALED_PATTERN_TONE,
  features: [SEALED_UNIT_PATTERNS.other],
  shapeVariants: SEALED_UNIT_VARIANTS,
  typeAccent: true,
  categoryLine: true,
};

export const GENERIC_UNIT_APPEARANCE: EquipmentAppearance = {
  ...SEALED_UNIT,
  id: GENERIC_APPEARANCE_IDS.equipment,
  label: GENERIC_LABEL,
  marker: GENERIC_KIND_TAG,
};

export const GENERIC_RACK_OVERVIEW: OverviewAppearance = {
  id: GENERIC_APPEARANCE_IDS.rack,
  outline: "dashed",
  pattern: "dots",
  // The Generic_Rack frame tint of the hall palette (hall-polish design choice 4; Req 2.9, 2.11).
  rackLook: { frameTint: "#3e3226" },
};

export const GENERIC_STORAGE_UNIT_APPEARANCE: EquipmentAppearance = {
  ...SEALED_UNIT,
  id: GENERIC_APPEARANCE_IDS.storageEquipment,
  label: GENERIC_STORAGE_LABEL,
  marker: STORAGE_KIND_TAG,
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
