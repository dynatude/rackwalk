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
//   resource's provider type, cut at the start where it is long (Requirement 5, criteria 1, 2).
// - `generic-rack`: an Overview_Map cell with a dashed outline and a dot pattern, a look that no
//   other Rack_Kind takes (Requirement 5, criterion 3).
import {
  BOTH_FACES,
  type ClientExtensionPart,
  type EquipmentAppearance,
  type FaceLabel,
  type FaceMarker,
  type OverviewAppearance,
} from "../../render-model/appearances.js";

/** The name of the Generic_Extension (`GENERIC_EXTENSION_NAME` in `@rackwalk/extension-generic`). */
export const GENERIC_EXTENSION_NAME = "Generic";

/** The appearance identifiers that the Generic_Extension's declaration names. */
export const GENERIC_APPEARANCE_IDS = {
  equipment: "generic-unit",
  rack: "generic-rack",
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

export const GENERIC_UNIT_APPEARANCE: EquipmentAppearance = {
  id: GENERIC_APPEARANCE_IDS.equipment,
  faceStyle: GENERIC_FACE_STYLE,
  statusLed: true,
  label: GENERIC_LABEL,
  marker: GENERIC_MARKER,
};

export const GENERIC_RACK_OVERVIEW: OverviewAppearance = {
  id: GENERIC_APPEARANCE_IDS.rack,
  outline: "dashed",
  pattern: "dots",
};

/** The Generic client part, registered through `registerClientPart`. */
export const GENERIC_CLIENT_PART: ClientExtensionPart = {
  extension: GENERIC_EXTENSION_NAME,
  appearances: {
    equipment: [GENERIC_UNIT_APPEARANCE],
    overview: [GENERIC_RACK_OVERVIEW],
  },
};
