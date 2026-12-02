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
// - `network-switch`: a switch face (face style `switch`, top and bottom edge lines) with the
//   Switch marker, a bold band of square port outlines and the letters "SW" on the front and the
//   rear, a shape-and-text cue that differs from the VM_Marker (diagonal hatch, "VM") and the
//   Generic marker (dot grid, "RES") without colour (Requirement 10, criterion 2).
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
import { NETWORK_STATE } from "@rackwalk/contract";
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
  type StateCue,
  type TrafficMark,
} from "../../render-model/appearances.js";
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

/** The Switch marker: a bold band of square port outlines and the letters "SW" on both faces. */
export const SWITCH_MARKER: FaceMarker = {
  pattern: "port-row-band",
  weight: "bold",
  text: "SW",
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

/**
 * Two rows of sixteen square port outlines across the front, from 0 to 0.221 m on the 0.480 m
 * face, right of the Switch marker (hall-polish design choice 5; Requirement 3, criterion 3). The
 * front only: the rear holds the Network_Ports. 2.1:1 against `unitFace`.
 */
export const SWITCH_PORT_OUTLINES: ShapeFeature = {
  name: "port-outlines",
  rects: [{ u0: 0, u1: 0.46, v0: -0.34, v1: 0.34 }],
  colour: "#22262b",
  fill: "outline",
  cells: { columns: 16, rows: 2 },
  faces: ["front"],
  fineDetail: true,
};

/**
 * The Virtual_Switch marker: a Switch whose `represents` field names a subnet or a virtual network
 * draws a bold dashed band of port outlines and the letters "VSW" on both faces in place of the
 * Switch marker (network-topology design choice 21; Requirement 10, criterion 12).
 */
export const VIRTUAL_SWITCH_MARKER_VARIANT: MarkerVariant = {
  name: "virtual-switch",
  field: NETWORK_CUE_FIELDS.represents,
  values: ["subnet", "virtual network"],
  marker: { pattern: "dashed-port-row-band", weight: "bold", text: "VSW", faces: BOTH_FACES },
};

export const SWITCH_APPEARANCE: EquipmentAppearance = {
  id: NETWORK_APPEARANCE_IDS.switchEquipment,
  faceStyle: SWITCH_FACE_STYLE,
  statusLed: true,
  marker: SWITCH_MARKER,
  markerVariants: [VIRTUAL_SWITCH_MARKER_VARIANT],
  features: [SWITCH_PORT_OUTLINES],
};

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
