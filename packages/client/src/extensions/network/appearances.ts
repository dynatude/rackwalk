// The Network client part (network-topology design.md, design choice 12 and "The client
// appearances"; Requirement 10, criteria 1 to 7).
//
// The Network_Extension's backend module is the `@rackwalk/extension-network` package. Its client
// part lives here, in the client package, beside the Compute and Generic client parts, so
// `@rackwalk/client` takes no workspace dependency on an Extension package. It is data that the
// renderer and the Overview_Map read, and it registers through `registerClientPart` in
// `render-model/appearances.ts`. The three.js materials and marker shapes come from
// `three-appearances.ts` beside this file.
//
// The identifiers and field names restate the `appearanceId`, `overviewAppearanceId`, and field
// names of the Network_Extension's declaration, which the client does not import. The state values
// come from the contract's `NETWORK_STATE`, which the declaration, the provider readers, and the
// simulation also use, so the cues match the values that the backend sends.
// - `network-switch`: a switch face (face style `switch`, top and bottom edge lines) in one of
//   three Face_Designs keyed on the `represents` field (hall-polish design choice 43;
//   Requirement 34): the physical Switch, two rows of sixteen ports with link lights and two
//   uplink slots, Kind_Tag SW; the subnet variant, the two rows as dashed outlines without lights
//   and one uplink slot, Kind_Tag VSW with SUBNET; the virtual-network variant, eight wide dashed
//   uplink slots, Kind_Tag VSW with VNET. The Switch marker is the port Pattern_Zone with its
//   Kind_Tag, which differs from the VM_Marker's vent slits and VM without colour
//   (Requirement 10, criterion 2; hall-polish Requirement 32, criterion 2). No Power_Button.
// - `network-port`: a notched-square marker (style `port`) with a state cue over `linkState`
//   (Requirement 10, criterion 4).
// - `virtual-interface`: a chamfered-square marker (style `interface`) with a state cue over
//   `connectionState` (Requirement 10, criterion 5).
// - `network-cable`: a ribbon (style `cable`) in the Health_State colour and dash pattern of
//   `LINK_HEALTH_PATTERNS`, dashed as well where either connected port reports `linkState` Down
//   (Requirement 10, criteria 6 and 7), its width from `speedMbps`, and the tier cue between two
//   `network-switch` items (hall-polish Requirement 8, criteria 7 to 9).
// - `network-rack`: an Overview_Map cell with a thick outline and a cross-hatch, a look that no
//   other Rack_Kind takes: Host_Rack is solid/none, VM_Rack double/none, Generic_Rack dashed/dots,
//   and the plain cell dotted/none (Requirement 10, criterion 3).
//
// The cue symbols (`render-model/state-cues.ts`), each distinct within its field and none a
// Health_State icon shape (circle, triangle, cross, diamond):
//
// | Field             | Value        | Symbol         | Reading                                  |
// |-------------------|--------------|----------------|------------------------------------------|
// | `linkState`       | Up           | `chevron-up`   | the link is up                           |
// |                   | Down         | `chevron-down` | the link is down                         |
// |                   | Unknown      | `slash`        | no Link_State known                      |
// | `connectionState` | Connected    | `chevron-up`   | traffic passes, as on an Up port         |
// |                   | Disconnected | `dash`         | traffic cut off by Disconnect_Interface  |
// |                   | Pending      | `hourglass`    | a change is in progress                  |
// |                   | Unknown      | `slash`        | no Connection_State known                |
//
// `Unknown` reads the same on both kinds. A Component that reports no value of the field, or a
// value without a symbol, shows the `Unknown` symbol (`cueSymbolOf` in
// `render-model/component-instances.ts`).
import { type FieldValue, NETWORK_STATE } from "@rackwalk/contract";
import { HALL_COLOURS } from "../../overlays/palette.js";
import {
  BOTH_FACES,
  type ClientExtensionPart,
  type ComponentAppearance,
  type EquipmentAppearance,
  type FaceMarker,
  type LinkAppearance,
  type LinkTierCue,
  type LinkWidthBy,
  type MarkerVariant,
  type OverviewAppearance,
  type QuantityScale,
  type ShapeFeature,
  type ShapeVariant,
  type StateCue,
  shapeVariantOf,
  type TrafficMark,
} from "../../render-model/appearances.js";
import { FACE_WIDTH, type FaceDesignKey, faceDesignKey } from "../../render-model/face-design.js";
import type { CueSymbol } from "../../render-model/state-cues.js";

/** The name of the Network_Extension (`NETWORK_EXTENSION_NAME` in `@rackwalk/extension-network`). */
export const NETWORK_EXTENSION_NAME = "Network";

/** The appearance identifiers that the Network_Extension's declaration names (Req 10.1). */
export const NETWORK_APPEARANCE_IDS = {
  switchEquipment: "network-switch",
  networkPort: "network-port",
  virtualInterface: "virtual-interface",
  networkCable: "network-cable",
  networkRack: "network-rack",
  virtualLink: "virtual-link",
} as const;

/** The declared fields that the cues read (`NETWORK_FIELDS` in `@rackwalk/extension-network`). */
export const NETWORK_CUE_FIELDS = {
  /** Network_Port. */
  linkState: "linkState",
  /** Virtual_Interface. */
  connectionState: "connectionState",
  /** Switch: what a Virtual_Switch stands for, such as `subnet` or `virtual network`. */
  represents: "represents",
} as const;

/** The face style of `network-switch`, which `three-appearances.ts` turns into a material. */
export const SWITCH_FACE_STYLE = "switch";
/** The marker style of `network-port`, which `three-appearances.ts` turns into a shape. */
export const PORT_MARKER_STYLE = "port";
/** The marker style of `virtual-interface`, which `three-appearances.ts` turns into a shape. */
export const INTERFACE_MARKER_STYLE = "interface";
/** The line style of `network-cable`. */
export const CABLE_LINE_STYLE = "cable";

/**
 * The Switch marker (hall-polish Requirement 32, criterion 2; design choice 43): the port
 * Pattern_Zone of the Face_Design with the Kind_Tag SW on the front, and the Kind_Tag plate with
 * SW on the rear. The pattern names the look of the Kind_Tag plate; the 80 mm band is gone.
 */
export const SWITCH_MARKER: FaceMarker = {
  pattern: "port-row-band",
  weight: "bold",
  text: "SW",
  faces: BOTH_FACES,
};

/**
 * The Kind_Tag of a Virtual_Switch, a Switch whose `represents` field names a subnet or a virtual
 * network: the letters VSW of the Virtual_Switch marker on both faces (network-topology design
 * choice 21; hall-polish Requirement 34, criteria 2 and 3).
 */
export const VIRTUAL_SWITCH_MARKER: FaceMarker = {
  pattern: "dashed-port-row-band",
  weight: "bold",
  text: "VSW",
  faces: BOTH_FACES,
};

const LINK = NETWORK_STATE.linkState;
const CONNECTION = NETWORK_STATE.connectionState;

/** The cue symbol of each Link_State (see the file header). */
export const LINK_STATE_SYMBOLS: Readonly<Record<string, CueSymbol>> = {
  [LINK.up]: "chevron-up",
  [LINK.down]: "chevron-down",
  [LINK.unknown]: "slash",
};

/** The cue symbol of each Connection_State (see the file header). */
export const CONNECTION_STATE_SYMBOLS: Readonly<Record<string, CueSymbol>> = {
  [CONNECTION.connected]: "chevron-up",
  [CONNECTION.disconnected]: "dash",
  [CONNECTION.pending]: "hourglass",
  [CONNECTION.unknown]: "slash",
};

/** The link light of a Network_Port (Req 10.4). */
export const LINK_STATE_CUE: StateCue = {
  field: NETWORK_CUE_FIELDS.linkState,
  symbols: LINK_STATE_SYMBOLS,
};

/** The connection cue of a Virtual_Interface (Req 10.5). */
export const CONNECTION_STATE_CUE: StateCue = {
  field: NETWORK_CUE_FIELDS.connectionState,
  symbols: CONNECTION_STATE_SYMBOLS,
};

// ---- The Switch Face_Designs (hall-polish design choice 43; Requirement 29, criterion 10;
// Requirement 34) ------------------------------------------------------------------------------
//
// Every part lies in the Pattern_Zone of `face-design.ts`, from x = -0.080 m to 0.130 m on the
// 0.480 m face, right of the Kind_Tag plate, whose right edge reaches at most -0.026 m (the plate
// at the largest Kind_Tag letters em of 20 mm). The parts start 4 mm right of that, at -0.022 m,
// and end 2 mm inside the Pattern_Zone, at 0.128 m, so no part meets the Kind_Tag at any face
// height. The rows in v follow the stack of the size table on a 41 mm face (one Rack_Slot of a
// Network_Rack of 40): from the top, a 2 mm gap, a 2.5 mm light, a gap, a 7 mm port, a gap, a
// light, a gap, a port, and a gap. Every part is on the front only: the rear face holds no
// Pattern_Zone (Requirement 29, criterion 12). No Switch Face_Design has a Power_Button or a
// Type_Accent (Requirement 34, criterion 5; Requirement 35, criterion 6).

/** The u share of the face width at `x` metres from the face centre on the 0.480 m face. */
function u(x: number): number {
  return x / FACE_WIDTH;
}

/** Where the Switch parts start and end in x, in metres from the face centre. */
const SWITCH_PARTS_X0 = -0.022;
const SWITCH_PARTS_X1 = 0.128;

/** The v shares of the two rows of the port Pattern_Zone, upper first. */
const SWITCH_ROWS = [
  { light: { v0: 0.245, v1: 0.305 }, port: { v0: 0.025, v1: 0.195 } },
  { light: { v0: -0.085, v1: -0.025 }, port: { v0: -0.305, v1: -0.135 } },
] as const;

/** The colour of the port and uplink outlines: 2.1:1 against `unitFace`. */
export const SWITCH_OUTLINE_COLOUR = "#22262b";

/** The text of the subnet and virtual-network captions beside the Kind_Tag (Req 34.2, 34.3). */
export const SWITCH_CAPTIONS = { subnet: "SUBNET", virtualNetwork: "VNET" } as const;

/**
 * The physical Switch (Requirement 29, criterion 10; Requirement 34, criterion 1): two rows of
 * sixteen solid-edged ports from -0.022 m to 0.096 m, 7.4 mm apart.
 */
export const SWITCH_PORTS: ShapeFeature = {
  name: "switch-ports",
  rects: SWITCH_ROWS.map((row) => ({ u0: u(SWITCH_PARTS_X0), u1: u(0.096), ...row.port })),
  colour: SWITCH_OUTLINE_COLOUR,
  fill: "outline",
  cells: { columns: 16, rows: 1 },
  faces: ["front"],
  fineDetail: true,
};

/** A link light above each port of `SWITCH_PORTS`, one slot per port in the same columns. */
export const SWITCH_LINK_LIGHTS: ShapeFeature = {
  name: "switch-link-lights",
  rects: SWITCH_ROWS.map((row) => ({ u0: u(SWITCH_PARTS_X0), u1: u(0.096), ...row.light })),
  /** The one neutral light colour that the drive bays share (Requirement 29, criterion 11). */
  colour: HALL_COLOURS.patternLight,
  fill: "solid",
  cells: { columns: 16, rows: 1 },
  faces: ["front"],
  fineDetail: true,
};

/** The two uplink slots at the right end of the Pattern_Zone, from 0.100 m to 0.128 m. */
export const SWITCH_UPLINKS: ShapeFeature = {
  name: "switch-uplinks",
  rects: [{ u0: u(0.1), u1: u(SWITCH_PARTS_X1), v0: -0.305, v1: 0.195 }],
  colour: SWITCH_OUTLINE_COLOUR,
  fill: "outline",
  cells: { columns: 2, rows: 1 },
  faces: ["front"],
  fineDetail: true,
};

/**
 * The subnet variant (Requirement 34, criterion 2): SUBNET in a 34 mm Text_Window right of the
 * Kind_Tag, the two rows of sixteen ports as dashed outlines without link lights from 0.014 m to
 * 0.106 m, and one dashed uplink slot from 0.110 m to 0.128 m.
 */
export const SUBNET_SWITCH_VARIANT: ShapeVariant = {
  name: "subnet",
  field: NETWORK_CUE_FIELDS.represents,
  values: ["subnet"],
  features: [
    {
      name: "subnet-ports",
      rects: SWITCH_ROWS.map((row) => ({ u0: u(0.014), u1: u(0.106), ...row.port })),
      colour: SWITCH_OUTLINE_COLOUR,
      fill: "outline",
      dashed: true,
      cells: { columns: 16, rows: 1 },
      faces: ["front"],
      fineDetail: true,
    },
    {
      name: "subnet-uplink",
      rects: [{ u0: u(0.11), u1: u(SWITCH_PARTS_X1), v0: -0.305, v1: 0.195 }],
      colour: SWITCH_OUTLINE_COLOUR,
      fill: "outline",
      dashed: true,
      faces: ["front"],
      fineDetail: true,
    },
  ],
  caption: {
    text: SWITCH_CAPTIONS.subnet,
    rect: { u0: u(SWITCH_PARTS_X0), u1: u(0.012), v0: -0.22, v1: 0.22 },
    faces: ["front"],
  },
};

/**
 * The virtual-network variant (Requirement 34, criterion 3): VNET in a 24 mm Text_Window right of
 * the Kind_Tag and one row of eight wide dashed uplink slots from 0.006 m to 0.128 m, 15 mm apart,
 * with no other ports.
 */
export const VIRTUAL_NETWORK_SWITCH_VARIANT: ShapeVariant = {
  name: "virtual-network",
  field: NETWORK_CUE_FIELDS.represents,
  values: ["virtual network"],
  features: [
    {
      name: "virtual-network-uplinks",
      rects: [{ u0: u(0.006), u1: u(SWITCH_PARTS_X1), v0: -0.25, v1: 0.25 }],
      colour: SWITCH_OUTLINE_COLOUR,
      fill: "outline",
      dashed: true,
      cells: { columns: 8, rows: 1 },
      faces: ["front"],
      fineDetail: true,
    },
  ],
  caption: {
    text: SWITCH_CAPTIONS.virtualNetwork,
    rect: { u0: u(SWITCH_PARTS_X0), u1: u(0.002), v0: -0.22, v1: 0.22 },
    faces: ["front"],
  },
};

/** The Kind_Tag VSW of the subnet variant (network-topology design choice 21). */
export const SUBNET_SWITCH_MARKER_VARIANT: MarkerVariant = {
  name: SUBNET_SWITCH_VARIANT.name,
  field: NETWORK_CUE_FIELDS.represents,
  values: SUBNET_SWITCH_VARIANT.values,
  marker: VIRTUAL_SWITCH_MARKER,
};

/** The Kind_Tag VSW of the virtual-network variant (network-topology design choice 21). */
export const VIRTUAL_NETWORK_SWITCH_MARKER_VARIANT: MarkerVariant = {
  name: VIRTUAL_NETWORK_SWITCH_VARIANT.name,
  field: NETWORK_CUE_FIELDS.represents,
  values: VIRTUAL_NETWORK_SWITCH_VARIANT.values,
  marker: VIRTUAL_SWITCH_MARKER,
};

/**
 * The Pattern_Zone tone of the three Switch Face_Designs, relative luminance 0.090 in the hue of
 * `unitFace`, so the port outlines keep about 2:1 against the background that the painter derives
 * (hall-polish Requirement 32, criterion 4; decisions item 98; task 60.1).
 */
export const SWITCH_PATTERN_TONE = "#4e555f";

export const SWITCH_APPEARANCE: EquipmentAppearance = {
  id: NETWORK_APPEARANCE_IDS.switchEquipment,
  faceStyle: SWITCH_FACE_STYLE,
  statusLed: true,
  patternTone: SWITCH_PATTERN_TONE,
  marker: SWITCH_MARKER,
  markerVariants: [SUBNET_SWITCH_MARKER_VARIANT, VIRTUAL_NETWORK_SWITCH_MARKER_VARIANT],
  features: [SWITCH_PORTS, SWITCH_LINK_LIGHTS, SWITCH_UPLINKS],
  shapeVariants: [SUBNET_SWITCH_VARIANT, VIRTUAL_NETWORK_SWITCH_VARIANT],
};

/**
 * The Face_Design variant of the Switch_Equipment of a Switch with `fields`: `subnet`,
 * `virtual-network`, or undefined for the physical Switch, by the `represents` field without
 * regard to letter case (Requirement 34, criteria 1 to 3). The three part's `faceVariant` reads it.
 */
export function switchFaceVariant(
  fields: Readonly<Record<string, FieldValue>> | undefined,
): string | undefined {
  return shapeVariantOf(SWITCH_APPEARANCE, fields)?.name;
}

/** The Face_Design key of each of the three Switch Face_Designs (design choice 43). */
export const SWITCH_FACE_DESIGN_KEYS = {
  physical: faceDesignKey(NETWORK_APPEARANCE_IDS.switchEquipment),
  subnet: faceDesignKey(NETWORK_APPEARANCE_IDS.switchEquipment, SUBNET_SWITCH_VARIANT.name),
  virtualNetwork: faceDesignKey(
    NETWORK_APPEARANCE_IDS.switchEquipment,
    VIRTUAL_NETWORK_SWITCH_VARIANT.name,
  ),
} as const;

/** The Face_Design key of the Switch_Equipment of a Switch with `fields`. */
export function switchFaceDesignKey(
  fields: Readonly<Record<string, FieldValue>> | undefined,
): FaceDesignKey {
  return faceDesignKey(NETWORK_APPEARANCE_IDS.switchEquipment, switchFaceVariant(fields));
}

/** The traffic Activity_Value fields of Network_Ports and Virtual_Interfaces (Req 26.17). */
export const NETWORK_TRAFFIC_FIELDS = {
  trafficIn: "trafficInBitsPerSecond",
  trafficOut: "trafficOutBitsPerSecond",
} as const;

/**
 * Three marks over the powers of ten of bits per second that the Cloud_Adapter reports, 1,000 to
 * 100,000,000,000; 0 (no traffic) shows no mark (Req 26.10, 26.17).
 */
export const TRAFFIC_SCALE: QuantityScale = { kind: "decade", min: 1e3, max: 1e11, marks: 3 };

/** The traffic mark of a Network_Port and a Virtual_Interface (Req 26.17). */
export const TRAFFIC_MARK: TrafficMark = {
  inField: NETWORK_TRAFFIC_FIELDS.trafficIn,
  outField: NETWORK_TRAFFIC_FIELDS.trafficOut,
  scale: TRAFFIC_SCALE,
};

export const NETWORK_PORT_APPEARANCE: ComponentAppearance = {
  id: NETWORK_APPEARANCE_IDS.networkPort,
  markerStyle: PORT_MARKER_STYLE,
  stateCue: LINK_STATE_CUE,
  trafficMark: TRAFFIC_MARK,
};

export const VIRTUAL_INTERFACE_APPEARANCE: ComponentAppearance = {
  id: NETWORK_APPEARANCE_IDS.virtualInterface,
  markerStyle: INTERFACE_MARKER_STYLE,
  stateCue: CONNECTION_STATE_CUE,
  trafficMark: TRAFFIC_MARK,
};

/** The Network_Cable field that the cable width reads (`NETWORK_FIELDS.speedMbps`). */
export const CABLE_SPEED_FIELD = "speedMbps";

/**
 * The Network_Cable width from `speedMbps` (hall-polish Requirement 8, criterion 7): 4 mm up to
 * 1,000, 6 mm up to 10,000, 8 mm up to 25,000, 10 mm above, and 6 mm without a speed; the Link
 * layer keeps it at least `LINK_MIN_PIXEL_WIDTH` pixels wide.
 */
export const CABLE_WIDTH_BY_SPEED: LinkWidthBy = {
  field: CABLE_SPEED_FIELD,
  steps: [
    { upTo: 1_000, width: 0.004 },
    { upTo: 10_000, width: 0.006 },
    { upTo: 25_000, width: 0.008 },
  ],
  above: 0.01,
  missing: 0.006,
};

/**
 * The tier cue of a Network_Cable between two Switch_Equipment items (hall-polish Requirement 8,
 * criteria 8 and 9), drawn as the sleeve bands of the Link layer.
 */
export const CABLE_TIER_CUE: LinkTierCue = {
  betweenEquipment: [NETWORK_APPEARANCE_IDS.switchEquipment],
};

export const NETWORK_CABLE_APPEARANCE: LinkAppearance = {
  id: NETWORK_APPEARANCE_IDS.networkCable,
  lineStyle: CABLE_LINE_STYLE,
  downField: { field: NETWORK_CUE_FIELDS.linkState, value: LINK.down },
  widthBy: CABLE_WIDTH_BY_SPEED,
  tierCue: CABLE_TIER_CUE,
};

/** The line style of `virtual-link`. */
export const VIRTUAL_LINK_LINE_STYLE = "virtual-link";

/**
 * A Virtual_Link: a beaded line in the Health_State colour and dash pattern, dashed as well while
 * its Virtual_Interface reports `connectionState` Disconnected, with no width by speed and no
 * tier cue (network-topology design choice 22; Requirement 10, criteria 13 and 14).
 */
export const VIRTUAL_LINK_APPEARANCE: LinkAppearance = {
  id: NETWORK_APPEARANCE_IDS.virtualLink,
  lineStyle: VIRTUAL_LINK_LINE_STYLE,
  downField: { field: NETWORK_CUE_FIELDS.connectionState, value: CONNECTION.disconnected },
  beads: { spacing: 0.15, radius: 2 },
};

export const NETWORK_RACK_OVERVIEW: OverviewAppearance = {
  id: NETWORK_APPEARANCE_IDS.networkRack,
  outline: "thick",
  pattern: "cross-hatch",
  // The Network_Rack frame tint of the hall palette (hall-polish design choice 4; Req 2.9, 2.11).
  rackLook: { frameTint: "#1f3938" },
};

/** The Network client part, registered through `registerClientPart`. */
export const NETWORK_CLIENT_PART: ClientExtensionPart = {
  extension: NETWORK_EXTENSION_NAME,
  appearances: {
    equipment: [SWITCH_APPEARANCE],
    component: [NETWORK_PORT_APPEARANCE, VIRTUAL_INTERFACE_APPEARANCE],
    link: [NETWORK_CABLE_APPEARANCE, VIRTUAL_LINK_APPEARANCE],
    overview: [NETWORK_RACK_OVERVIEW],
  },
};
