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
//   (Requirement 10, criteria 6 and 7).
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
  type OverviewAppearance,
  type StateCue,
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
} as const;

/** The declared fields that the cues read (`NETWORK_FIELDS` in `@rackwalk/extension-network`). */
export const NETWORK_CUE_FIELDS = {
  /** Network_Port. */
  linkState: "linkState",
  /** Virtual_Interface. */
  connectionState: "connectionState",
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

export const SWITCH_APPEARANCE: EquipmentAppearance = {
  id: NETWORK_APPEARANCE_IDS.switchEquipment,
  faceStyle: SWITCH_FACE_STYLE,
  statusLed: true,
  marker: SWITCH_MARKER,
};

export const NETWORK_PORT_APPEARANCE: ComponentAppearance = {
  id: NETWORK_APPEARANCE_IDS.networkPort,
  markerStyle: PORT_MARKER_STYLE,
  stateCue: LINK_STATE_CUE,
};

export const VIRTUAL_INTERFACE_APPEARANCE: ComponentAppearance = {
  id: NETWORK_APPEARANCE_IDS.virtualInterface,
  markerStyle: INTERFACE_MARKER_STYLE,
  stateCue: CONNECTION_STATE_CUE,
};

export const NETWORK_CABLE_APPEARANCE: LinkAppearance = {
  id: NETWORK_APPEARANCE_IDS.networkCable,
  lineStyle: CABLE_LINE_STYLE,
  downField: { field: NETWORK_CUE_FIELDS.linkState, value: LINK.down },
};

export const NETWORK_RACK_OVERVIEW: OverviewAppearance = {
  id: NETWORK_APPEARANCE_IDS.networkRack,
  outline: "thick",
  pattern: "cross-hatch",
};

/** The Network client part, registered through `registerClientPart`. */
export const NETWORK_CLIENT_PART: ClientExtensionPart = {
  extension: NETWORK_EXTENSION_NAME,
  appearances: {
    equipment: [SWITCH_APPEARANCE],
    component: [NETWORK_PORT_APPEARANCE, VIRTUAL_INTERFACE_APPEARANCE],
    link: [NETWORK_CABLE_APPEARANCE],
    overview: [NETWORK_RACK_OVERVIEW],
  },
};
