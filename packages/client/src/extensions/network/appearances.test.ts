import {
  type ComponentKey,
  type KindName,
  NETWORK_STATE,
  type WireComponent,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  buildAppearanceRegistry,
  markerOf,
  PLAIN_OVERVIEW_LOOK,
  PLAIN_RACK_LOOK,
  resolveRackLook,
  shapeFeaturesOf,
} from "../../render-model/appearances.js";
import { cueSymbolOf } from "../../render-model/component-instances.js";
import {
  LINK_HEALTH_PATTERNS,
  type LinkPattern,
  linkBeadLit,
  linkBeadsOf,
  linkDashed,
  linkPatternLit,
} from "../../render-model/link-instances.js";
import {
  COMPUTE_APPEARANCE_IDS,
  COMPUTE_CLIENT_PART,
  COMPUTE_EXTENSION_NAME,
  VM_MARKER,
} from "../compute/appearances.js";
import {
  GENERIC_APPEARANCE_IDS,
  GENERIC_CLIENT_PART,
  GENERIC_EXTENSION_NAME,
  GENERIC_MARKER,
} from "../generic/appearances.js";
import {
  CABLE_LINE_STYLE,
  INTERFACE_MARKER_STYLE,
  NETWORK_APPEARANCE_IDS,
  NETWORK_CLIENT_PART,
  NETWORK_CUE_FIELDS,
  NETWORK_EXTENSION_NAME,
  PORT_MARKER_STYLE,
  SWITCH_FACE_STYLE,
  SWITCH_MARKER,
  VIRTUAL_SWITCH_MARKER_VARIANT,
} from "./appearances.js";

const LINK = NETWORK_STATE.linkState;
const CONNECTION = NETWORK_STATE.connectionState;

/** A Component record with the given fields, as the connected ends of a Network_Cable. */
function port(fields: WireComponent["fields"]): WireComponent {
  const key = "c1:port" as ComponentKey;
  return {
    key,
    providerId: key,
    kind: "Network_Port" as WireComponent["kind"],
    name: key,
    entityKey: "c1:host-1" as WireComponent["entityKey"],
    panelFace: "rear",
    healthSignals: [],
    fields,
    groupEntities: [],
  };
}

describe("the Network client part", () => {
  const { registry, conflicts } = buildAppearanceRegistry([
    COMPUTE_CLIENT_PART,
    GENERIC_CLIENT_PART,
    NETWORK_CLIENT_PART,
  ]);

  const required = <A>(appearance: A | undefined, id: string): A => {
    if (appearance === undefined) throw new Error(`${id} is not registered`);
    return appearance;
  };

  it("registers the Rack_Look frame tints of the Compute, Network, and Generic Rack_Kinds (hall-polish Req 2.9, 2.11)", () => {
    const tintOf = (name: string, overviewAppearanceId: string) =>
      resolveRackLook(registry, { name: name as KindName, overviewAppearanceId });
    expect(tintOf("Host_Rack", COMPUTE_APPEARANCE_IDS.hostRack)).toMatchObject({
      source: "appearance",
      frameTint: "#283643",
      band: { outline: "solid", pattern: "none" },
    });
    expect(tintOf("VM_Rack", COMPUTE_APPEARANCE_IDS.vmRack)).toMatchObject({
      source: "appearance",
      frameTint: "#3b313f",
      band: { outline: "double", pattern: "none" },
    });
    expect(tintOf("Network_Rack", NETWORK_APPEARANCE_IDS.networkRack)).toMatchObject({
      source: "appearance",
      frameTint: "#1f3938",
      band: { outline: "thick", pattern: "cross-hatch" },
    });
    expect(tintOf("Generic_Rack", GENERIC_APPEARANCE_IDS.rack)).toMatchObject({
      source: "appearance",
      frameTint: "#3e3226",
      band: { outline: "dashed", pattern: "dots" },
    });
    // The Storage_Rack takes the plain frame tint and its own band (generic-resources Req 12.3).
    expect(tintOf("Storage_Rack", GENERIC_APPEARANCE_IDS.storageRack)).toMatchObject({
      source: "plain",
      frameTint: PLAIN_RACK_LOOK.frameTint,
      band: { outline: "solid", pattern: "horizontal-lines" },
    });
  });
  const switchEquipment = () =>
    required(
      registry.equipment(NETWORK_APPEARANCE_IDS.switchEquipment),
      NETWORK_APPEARANCE_IDS.switchEquipment,
    );
  const networkPort = () =>
    required(
      registry.component(NETWORK_APPEARANCE_IDS.networkPort),
      NETWORK_APPEARANCE_IDS.networkPort,
    );
  const virtualInterface = () =>
    required(
      registry.component(NETWORK_APPEARANCE_IDS.virtualInterface),
      NETWORK_APPEARANCE_IDS.virtualInterface,
    );
  const networkCable = () =>
    required(
      registry.link(NETWORK_APPEARANCE_IDS.networkCable),
      NETWORK_APPEARANCE_IDS.networkCable,
    );

  it("registers beside the Compute and Generic client parts without conflicts (Req 10.1)", () => {
    expect(conflicts).toEqual([]);
    expect(registry.extensions).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
    for (const [category, id] of [
      ["equipment", NETWORK_APPEARANCE_IDS.switchEquipment],
      ["component", NETWORK_APPEARANCE_IDS.networkPort],
      ["component", NETWORK_APPEARANCE_IDS.virtualInterface],
      ["link", NETWORK_APPEARANCE_IDS.networkCable],
      ["link", NETWORK_APPEARANCE_IDS.virtualLink],
      ["overview", NETWORK_APPEARANCE_IDS.networkRack],
    ] as const) {
      expect(registry.registeredBy(category, id)).toBe(NETWORK_EXTENSION_NAME);
    }
    expect(switchEquipment().faceStyle).toBe(SWITCH_FACE_STYLE);
    expect(switchEquipment().statusLed).toBe(true);
    expect(networkPort().markerStyle).toBe(PORT_MARKER_STYLE);
    expect(virtualInterface().markerStyle).toBe(INTERFACE_MARKER_STYLE);
    expect(networkCable().lineStyle).toBe(CABLE_LINE_STYLE);
  });

  it("registers the traffic mark on Network_Ports and Virtual_Interfaces only, beside the Compute gauges and modes, without a conflict (hall-polish Req 4.1, 26.17)", () => {
    expect(conflicts).toEqual([]);
    const expected = {
      inField: "trafficInBitsPerSecond",
      outField: "trafficOutBitsPerSecond",
      scale: { kind: "decade", min: 1e3, max: 1e11, marks: 3 },
    };
    expect(networkPort().trafficMark).toEqual(expected);
    expect(virtualInterface().trafficMark).toEqual(expected);
    expect(switchEquipment().gauges).toBeUndefined();
    // The Network part registers no Color_By_Mode, so the registry keeps the Compute modes alone.
    expect(NETWORK_CLIENT_PART.colorByModes).toBeUndefined();
    expect(registry.colorByModes().map((m) => [m.extension, m.mode.id])).toEqual([
      [COMPUTE_EXTENSION_NAME, "vm-size"],
      [COMPUTE_EXTENSION_NAME, "host-cpu"],
      [COMPUTE_EXTENSION_NAME, "host-memory"],
      [COMPUTE_EXTENSION_NAME, "vm-cpu-activity"],
    ]);
    const vmServer = registry.equipment(COMPUTE_APPEARANCE_IDS.vmServer);
    expect(vmServer?.gauges?.map((g) => g.field)).toEqual([
      "vcpuCount",
      "memoryBytes",
      "cpuUtilization",
      "memoryUtilization",
    ]);
  });

  it("gives Network_Racks an Overview_Map look unlike every other Rack_Kind and the plain cell (Req 10.3)", () => {
    const lookOf = (id: string) => {
      const appearance = required(registry.overview(id), id);
      return { outline: appearance.outline, pattern: appearance.pattern };
    };
    const network = lookOf(NETWORK_APPEARANCE_IDS.networkRack);
    expect(network).toEqual({ outline: "thick", pattern: "cross-hatch" });
    for (const other of [
      lookOf(COMPUTE_APPEARANCE_IDS.hostRack),
      lookOf(COMPUTE_APPEARANCE_IDS.vmRack),
      lookOf(GENERIC_APPEARANCE_IDS.rack),
      { outline: PLAIN_OVERVIEW_LOOK.outline, pattern: PLAIN_OVERVIEW_LOOK.pattern },
    ]) {
      expect(network).not.toEqual(other);
    }
  });

  it("draws a Switch marker whose shape and text differ from the VM_Marker and the Generic marker on both faces (Req 10.2)", () => {
    const marker = switchEquipment().marker;
    expect(marker).toEqual({
      pattern: "port-row-band",
      weight: "bold",
      text: "SW",
      faces: ["front", "rear"],
    });
    for (const other of [VM_MARKER, GENERIC_MARKER]) {
      expect(marker?.pattern).not.toBe(other.pattern);
      expect(marker?.text).not.toBe(other.text);
      expect(other.faces).toEqual(marker?.faces);
    }
  });

  it("resolves the Network_Port cue from linkState, with the Unknown symbol where none is reported (Req 10.4)", () => {
    const cue = networkPort().stateCue;
    expect(cue?.field).toBe(NETWORK_CUE_FIELDS.linkState);
    const symbolOf = (fields: WireComponent["fields"]) => cueSymbolOf(cue, fields);
    expect(symbolOf({ linkState: LINK.up })).toBe("chevron-up");
    expect(symbolOf({ linkState: LINK.down })).toBe("chevron-down");
    expect(symbolOf({ linkState: LINK.unknown })).toBe("slash");
    expect(symbolOf({})).toBe("slash");
    const symbols = [LINK.up, LINK.down, LINK.unknown].map((v) => symbolOf({ linkState: v }));
    expect(new Set(symbols).size).toBe(3);
  });

  it("resolves the Virtual_Interface cue from connectionState (Req 10.5)", () => {
    const cue = virtualInterface().stateCue;
    expect(cue?.field).toBe(NETWORK_CUE_FIELDS.connectionState);
    const symbolOf = (fields: WireComponent["fields"]) => cueSymbolOf(cue, fields);
    expect(symbolOf({ connectionState: CONNECTION.connected })).toBe("chevron-up");
    expect(symbolOf({ connectionState: CONNECTION.disconnected })).toBe("dash");
    expect(symbolOf({ connectionState: CONNECTION.pending })).toBe("hourglass");
    expect(symbolOf({ connectionState: CONNECTION.unknown })).toBe("slash");
    expect(symbolOf({})).toBe("slash");
    const symbols = [
      CONNECTION.connected,
      CONNECTION.disconnected,
      CONNECTION.pending,
      CONNECTION.unknown,
    ].map((v) => symbolOf({ connectionState: v }));
    expect(new Set(symbols).size).toBe(4);
  });

  it("dashes a Network_Cable from the linkState of its connected ports (Req 10.7)", () => {
    const downField = networkCable().downField;
    expect(downField).toEqual({ field: NETWORK_CUE_FIELDS.linkState, value: LINK.down });
    const up = port({ linkState: LINK.up });
    const down = port({ linkState: LINK.down });
    const unreported = port({});
    expect(linkDashed(downField, [up, down], false)).toBe(true);
    expect(linkDashed(downField, [down, unreported], false)).toBe(true);
    expect(linkDashed(downField, [up, up], false)).toBe(false);
    expect(linkDashed(downField, [up, unreported], false)).toBe(false);
    expect(linkDashed(downField, [undefined, up], false)).toBe(false);
  });

  const virtualLink = () =>
    required(registry.link(NETWORK_APPEARANCE_IDS.virtualLink), NETWORK_APPEARANCE_IDS.virtualLink);

  it("draws a Virtual_Switch marker that differs from the Switch marker, the VM_Marker, and the Generic marker on both faces (Req 10.12)", () => {
    const marker = VIRTUAL_SWITCH_MARKER_VARIANT.marker;
    expect(marker).toEqual({
      pattern: "dashed-port-row-band",
      weight: "bold",
      text: "VSW",
      faces: ["front", "rear"],
    });
    for (const other of [SWITCH_MARKER, VM_MARKER, GENERIC_MARKER]) {
      expect(marker.pattern).not.toBe(other.pattern);
      expect(marker.text).not.toBe(other.text);
      expect(other.faces).toEqual(marker.faces);
    }
  });

  it("resolves a Switch reporting represents to the VSW marker and one without to SW (Req 10.12)", () => {
    const appearance = switchEquipment();
    expect(appearance.markerVariants).toEqual([VIRTUAL_SWITCH_MARKER_VARIANT]);
    expect(markerOf(appearance, { represents: "subnet" })?.text).toBe("VSW");
    expect(markerOf(appearance, { represents: "virtual network" })?.text).toBe("VSW");
    expect(markerOf(appearance, {})?.text).toBe("SW");
    expect(markerOf(appearance, undefined)?.text).toBe("SW");
  });

  it("dashes a Virtual_Link exactly while its Virtual_Interface reports Disconnected (Req 10.13)", () => {
    const downField = virtualLink().downField;
    expect(downField).toEqual({
      field: NETWORK_CUE_FIELDS.connectionState,
      value: CONNECTION.disconnected,
    });
    expect(virtualLink().widthBy).toBeUndefined();
    expect(virtualLink().tierCue).toBeUndefined();
    const vif = (state?: string) => port(state === undefined ? {} : { connectionState: state });
    expect(linkDashed(downField, [port({}), vif(CONNECTION.disconnected)], false)).toBe(true);
    for (const state of [CONNECTION.connected, CONNECTION.pending, CONNECTION.unknown, undefined]) {
      expect(linkDashed(downField, [port({}), vif(state)], false)).toBe(false);
    }
  });

  it("draws each Health_State, dashed or solid, of a Network_Cable and a Virtual_Link distinctly (Req 10.14)", () => {
    // A drawing, sampled along 3 m of route: where the line is lit, and where a bead is lit just
    // outside the ribbon's half width (only a bead reaches there).
    const halfWidth = 0.003;
    const side = 0.005;
    const drawing = (id: string, pattern: LinkPattern, dashed: boolean): string => {
      const appearance = required(registry.link(id), id);
      const beads = linkBeadsOf(
        { category: "link", kindName: id as KindName, source: "appearance", appearance },
        false,
      );
      let out = "";
      for (let i = 0; i < 1200; i += 1) {
        const along = i * 0.0025;
        const line = linkPatternLit(pattern, dashed, along);
        const bead =
          beads !== undefined &&
          linkBeadLit(pattern, dashed, beads.spacing, beads.radius, along, side, halfWidth);
        out += `${line ? 1 : 0}${bead ? 1 : 0}`;
      }
      return out;
    };
    const drawings = new Set<string>();
    let count = 0;
    for (const id of [NETWORK_APPEARANCE_IDS.networkCable, NETWORK_APPEARANCE_IDS.virtualLink]) {
      for (const pattern of Object.values(LINK_HEALTH_PATTERNS)) {
        for (const dashed of [false, true]) {
          drawings.add(drawing(id, pattern, dashed));
          count += 1;
        }
      }
    }
    expect(count).toBe(16);
    expect(drawings.size).toBe(count);
  });
});

describe("the Switch shape features (hall-polish Req 3.3)", () => {
  const { registry } = buildAppearanceRegistry([NETWORK_CLIENT_PART]);
  const switchAppearance = () => {
    const appearance = registry.equipment(NETWORK_APPEARANCE_IDS.switchEquipment);
    if (appearance === undefined) throw new Error("network-switch is not registered");
    return appearance;
  };

  it("draws rows of square port outlines across the front, with the Switch marker", () => {
    const appearance = switchAppearance();
    expect(appearance.marker).toBe(SWITCH_MARKER);
    const features = shapeFeaturesOf(appearance, {});
    expect(features.map((f) => f.name)).toEqual(["port-outlines"]);
    const ports = features[0];
    expect(ports?.fill).toBe("outline");
    expect(ports?.faces).toContain("front");
    expect(ports?.cells?.rows).toBeGreaterThan(1);
    // Across the front: the outlines span at least a third of the face width.
    for (const r of ports?.rects ?? []) {
      expect(r.u1 - r.u0).toBeGreaterThanOrEqual(1 / 3);
      expect(r.u0).toBeGreaterThanOrEqual(-0.5);
      expect(r.u1).toBeLessThanOrEqual(0.5);
      expect(r.v0).toBeGreaterThanOrEqual(-0.5);
      expect(r.v1).toBeLessThanOrEqual(0.5);
    }
    // No bezel, handles, vents, or drive bays of a Server.
    for (const name of ["bezel", "handles", "vent-slots", "drive-bays"]) {
      expect(features.some((f) => f.name === name)).toBe(false);
    }
  });
});
