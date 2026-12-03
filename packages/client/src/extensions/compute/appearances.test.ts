import { COMPUTE_KINDS } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../../test/support/arb/declarations.js";
import { ciede2000, labOf } from "../../a11y/colour.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../../overlays/palette.js";
import {
  buildAppearanceRegistry,
  resolveAppearance,
  type ShapeFeature,
  shapeFeaturesOf,
} from "../../render-model/appearances.js";
import {
  COMPUTE_APPEARANCE_IDS,
  COMPUTE_CLIENT_PART,
  COMPUTE_COLOR_BY_MODES,
  COMPUTE_EXTENSION_NAME,
  HOST_DRIVE_BAY_COUNT,
  NAME_ZONE_GAUGE_AREA,
  PERCENT_SCALE,
  VM_ACTIVITY_FEATURE,
  VM_MARKER,
  VM_VENT_SLIT_COUNT,
  VM_VENT_SLITS,
} from "./appearances.js";

describe("the Compute client part", () => {
  const { registry, conflicts } = buildAppearanceRegistry([COMPUTE_CLIENT_PART]);

  it("registers through the shared interface without conflicts", () => {
    expect(conflicts).toEqual([]);
    expect(registry.extensions).toEqual([COMPUTE_EXTENSION_NAME]);
    expect(COMPUTE_EXTENSION_NAME).toBe(COMPUTE_PUBLIC_DECLARATION.name);
  });

  it("provides the appearance of every kind that the Compute_Extension declares (Req 1.10, 3.10)", () => {
    for (const kind of COMPUTE_PUBLIC_DECLARATION.equipmentKinds) {
      expect(resolveAppearance({ category: "equipment", kind }, registry).source).toBe(
        "appearance",
      );
    }
    for (const kind of COMPUTE_PUBLIC_DECLARATION.rackKinds) {
      expect(resolveAppearance({ category: "overview", kind }, registry).source).toBe("appearance");
    }
  });

  it("draws the VM_Marker on both faces of VM_Servers only (Req 1.4, 1.5)", () => {
    const appearanceOf = (name: string) => {
      const kind = COMPUTE_PUBLIC_DECLARATION.equipmentKinds.find((k) => k.name === name);
      if (kind === undefined) {
        throw new Error(`no Equipment_Kind ${name}`);
      }
      const resolved = resolveAppearance({ category: "equipment", kind }, registry);
      if (resolved.source !== "appearance") {
        throw new Error(`${name} resolved plain`);
      }
      return resolved.appearance;
    };
    const vm = appearanceOf(COMPUTE_KINDS.vmServer);
    const host = appearanceOf(COMPUTE_KINDS.hostServer);

    expect(vm.id).toBe(COMPUTE_APPEARANCE_IDS.vmServer);
    // The VM_Marker is the Kind_Tag VM, without a band (hall-polish Req 32.1, 32.3).
    expect(vm.marker).toEqual({
      pattern: "plain-tag",
      weight: "bold",
      text: "VM",
      faces: ["front", "rear"],
    });
    expect(vm.statusLed).toBe(true);
    expect(vm.typeAccent).toBe(true);
    expect(host.id).toBe(COMPUTE_APPEARANCE_IDS.hostServer);
    expect(host.marker).toBeUndefined();
    expect(host.typeAccent).toBeUndefined();
    expect(host.statusLed).toBe(true);
    expect(host.faceStyle).toBe(vm.faceStyle);
  });

  it("draws the gauges of both Servers on the lower line of the Name_Zone (hall-polish Req 29.5)", () => {
    for (const id of [COMPUTE_APPEARANCE_IDS.hostServer, COMPUTE_APPEARANCE_IDS.vmServer]) {
      const area = registry.equipment(id)?.gaugeArea;
      expect(area).toBe(NAME_ZONE_GAUGE_AREA);
    }
    const { rect } = NAME_ZONE_GAUGE_AREA;
    // Inside the Name_Zone, -0.220 m to -0.080 m on the 0.480 m face, and below its middle.
    expect(rect.u0 * 0.48).toBeGreaterThanOrEqual(-0.22);
    expect(rect.u1 * 0.48).toBeLessThanOrEqual(-0.08);
    expect(rect.v1).toBeLessThan(0);
    // The CPU activity gauge stays on the VM_Server (hall-polish Req 37.13).
    expect(registry.equipment(COMPUTE_APPEARANCE_IDS.vmServer)?.gauges).toContainEqual(
      expect.objectContaining({ field: "cpuUtilization", activity: true }),
    );
  });

  it("registers the Quantity_Gauges and their scales on both Server appearances (hall-polish Req 4.1, 4.2, 26.17)", () => {
    const gaugesOf = (id: string) => registry.equipment(id)?.gauges;
    expect(gaugesOf(COMPUTE_APPEARANCE_IDS.vmServer)).toEqual([
      {
        field: "vcpuCount",
        label: "vCPU",
        form: "pips",
        scale: { kind: "pips-log2", maxPips: 8 },
        zeroIsNoValue: true,
      },
      {
        field: "memoryBytes",
        label: "Memory",
        form: "bar",
        scale: { kind: "log2-range", min: 0.5 * 2 ** 30, max: 2 * 2 ** 40, steps: 12 },
        zeroIsNoValue: true,
      },
      {
        field: "cpuUtilization",
        label: "CPU",
        form: "bar",
        scale: { kind: "percent", stepPoints: 10 },
        activity: true,
      },
      {
        field: "memoryUtilization",
        label: "Memory use",
        form: "bar",
        scale: { kind: "percent", stepPoints: 10 },
        activity: true,
      },
    ]);
    expect(gaugesOf(COMPUTE_APPEARANCE_IDS.hostServer)).toEqual([
      { field: "cpuUtilization", label: "CPU", form: "bar", scale: PERCENT_SCALE },
      { field: "memoryUtilization", label: "Memory", form: "bar", scale: PERCENT_SCALE },
    ]);
    // Every gauge reads a field that the Compute_Extension declares on the gauge's entity kind.
    const declaredFields = new Set(
      COMPUTE_PUBLIC_DECLARATION.entityKinds.flatMap((k) => k.fields.map((f) => f.name)),
    );
    for (const id of [COMPUTE_APPEARANCE_IDS.vmServer, COMPUTE_APPEARANCE_IDS.hostServer]) {
      for (const gauge of gaugesOf(id) ?? []) {
        expect(declaredFields).toContain(gauge.field);
      }
    }
  });

  it("registers the Compute Color_By_Modes in menu order without a conflict (hall-polish Req 4.4, 4.5)", () => {
    const modes = registry.colorByModes();
    expect(modes.map((m) => m.extension)).toEqual(Array(4).fill(COMPUTE_EXTENSION_NAME));
    expect(modes.map((m) => m.mode)).toEqual(COMPUTE_COLOR_BY_MODES);
    expect(
      modes.map(({ mode }) => [mode.id, mode.appearances, mode.field, mode.requiresFeature]),
    ).toEqual([
      ["vm-size", [COMPUTE_APPEARANCE_IDS.vmServer], "vcpuCount", undefined],
      ["host-cpu", [COMPUTE_APPEARANCE_IDS.hostServer], "cpuUtilization", undefined],
      ["host-memory", [COMPUTE_APPEARANCE_IDS.hostServer], "memoryUtilization", undefined],
      ["vm-cpu-activity", [COMPUTE_APPEARANCE_IDS.vmServer], "cpuUtilization", VM_ACTIVITY_FEATURE],
    ]);
    expect(VM_ACTIVITY_FEATURE).toBe("vm-activity");
    expect(modes[0]?.mode.scale).toEqual({ kind: "pips-log2", maxPips: 8 });
    for (const { mode } of modes.slice(1)) {
      expect(mode.scale).toEqual({ kind: "percent", stepPoints: 10 });
    }
  });

  it("outlines Host_Racks solid and VM_Racks double on the Overview_Map (Req 3.10)", () => {
    expect(registry.overview(COMPUTE_APPEARANCE_IDS.hostRack)).toMatchObject({ outline: "solid" });
    expect(registry.overview(COMPUTE_APPEARANCE_IDS.vmRack)).toMatchObject({ outline: "double" });
  });
});

describe("the Server shape features (hall-polish Req 3.1, 3.2)", () => {
  const { registry } = buildAppearanceRegistry([COMPUTE_CLIENT_PART]);
  const featuresOf = (id: string) => {
    const appearance = registry.equipment(id);
    if (appearance === undefined) throw new Error(`${id} is not registered`);
    return new Map(shapeFeaturesOf(appearance, {}).map((f) => [f.name, f]));
  };
  const feature = (features: ReadonlyMap<string, ShapeFeature>, name: string) => {
    const found = features.get(name);
    if (found === undefined) throw new Error(`no ${name} feature`);
    return found;
  };

  /** A bezel and a handle at each side of the face, on the front (Req 3.1, 3.2). */
  const expectBezelAndHandles = (features: ReadonlyMap<string, ShapeFeature>) => {
    const bezel = feature(features, "bezel");
    expect(bezel.fill).toBe("solid");
    expect(bezel.faces).toContain("front");
    const handles = feature(features, "handles");
    expect(handles.faces).toContain("front");
    expect(handles.rects).toHaveLength(2);
    const [left, right] = [...handles.rects].sort((a, b) => a.u0 - b.u0);
    // One handle in the outer tenth of each side.
    expect(left?.u1).toBeLessThan(-0.4);
    expect(right?.u0).toBeGreaterThan(0.4);
  };

  /** The Pattern_Zone on the 0.480 m face, -0.080 m to 0.130 m, as shares of the face width. */
  const PATTERN_ZONE = { u0: -0.08 / 0.48, u1: 0.13 / 0.48 } as const;
  const expectInPatternZone = (f: ShapeFeature) => {
    for (const r of f.rects) {
      expect(r.u0).toBeGreaterThanOrEqual(PATTERN_ZONE.u0);
      expect(r.u1).toBeLessThanOrEqual(PATTERN_ZONE.u1);
    }
  };

  it("gives the Host_Server drive bays, each with an outline, a handle bar, and a neutral light (Req 29.8, 29.11)", () => {
    const features = featuresOf(COMPUTE_APPEARANCE_IDS.hostServer);
    expect([...features.keys()]).toEqual([
      "bezel",
      "handles",
      "drive-bays",
      "drive-bay-handles",
      "drive-bay-lights",
    ]);
    expectBezelAndHandles(features);
    const bays = feature(features, "drive-bays");
    const bars = feature(features, "drive-bay-handles");
    const lights = feature(features, "drive-bay-lights");
    expect(bays.fill).toBe("outline");
    for (const f of [bays, bars, lights]) {
      expect(f.faces).toEqual(["front"]);
      expect(f.cells).toEqual({ columns: HOST_DRIVE_BAY_COUNT, rows: 1 });
      expectInPatternZone(f);
    }
    const [bay] = bays.rects;
    const [bar] = bars.rects;
    const [light] = lights.rects;
    if (bay === undefined || bar === undefined || light === undefined) throw new Error("no rect");
    // The handle bar along the lower edge of each bay, the light in its upper part.
    expect(bar.v0).toBeGreaterThanOrEqual(bay.v0);
    expect(bar.v1).toBeLessThan(0);
    expect(light.v0).toBeGreaterThan(0);
    expect(light.v1).toBeLessThanOrEqual(bay.v1);
    // One neutral light colour, at least 20 from each Health_State colour (Req 29.11).
    expect(lights.colour).toBe(HALL_COLOURS.patternLight);
    for (const health of Object.values(HEALTH_COLOURS)) {
      expect(ciede2000(labOf(lights.colour), labOf(health))).toBeGreaterThanOrEqual(20);
    }
    expect(registry.equipment(COMPUTE_APPEARANCE_IDS.hostServer)?.marker).toBeUndefined();
    // Eight bays of 17 mm from -0.077 m leave the Pattern_Zone right of 0.059 m free, so the
    // front keeps a Component_Area of 0.065 to 0.126 m after the 6 mm clearances (Req 3.10, 29.13).
    expect(HOST_DRIVE_BAY_COUNT).toBe(8);
    expect(bay.u0 * 0.48).toBeCloseTo(-0.077, 6);
    expect(bay.u1 * 0.48).toBeCloseTo(0.059, 6);
    expect(PATTERN_ZONE.u1 * 0.48 - bay.u1 * 0.48).toBeGreaterThanOrEqual(0.07);
  });

  it("gives the VM_Server a one-slot face with vent slits right of the Kind_Tag VM (Req 29.9, 32.1)", () => {
    const vmKind = COMPUTE_PUBLIC_DECLARATION.equipmentKinds.find(
      (k) => k.name === COMPUTE_KINDS.vmServer,
    );
    expect(vmKind?.appearanceId).toBe(COMPUTE_APPEARANCE_IDS.vmServer);
    expect(vmKind?.height).toBe(1);
    const features = featuresOf(COMPUTE_APPEARANCE_IDS.vmServer);
    expect([...features.keys()]).toEqual(["bezel", "handles", "vent-slits"]);
    expectBezelAndHandles(features);
    const vents = feature(features, "vent-slits");
    expect(vents).toBe(VM_VENT_SLITS);
    expect(vents.faces).toEqual(["front"]);
    expect(vents.cells).toEqual({ columns: VM_VENT_SLIT_COUNT, rows: 1 });
    expectInPatternZone(vents);
    // Right of the Kind_Tag plate, which ends at -0.026 m at its widest.
    for (const r of vents.rects) expect(r.u0 * 0.48).toBeGreaterThan(-0.026);
    expect(registry.equipment(COMPUTE_APPEARANCE_IDS.vmServer)?.marker).toBe(VM_MARKER);
    // The VM_Server has no drive bays and the Host_Server no vent slits (Req 32.3).
    expect(features.has("drive-bays")).toBe(false);
    expect(featuresOf(COMPUTE_APPEARANCE_IDS.hostServer).has("vent-slits")).toBe(false);
  });

  it("keeps every Server feature within the face (Req 3.9)", () => {
    for (const id of [COMPUTE_APPEARANCE_IDS.hostServer, COMPUTE_APPEARANCE_IDS.vmServer]) {
      for (const f of featuresOf(id).values()) {
        for (const r of f.rects) {
          expect(r.u0).toBeGreaterThanOrEqual(-0.5);
          expect(r.u1).toBeLessThanOrEqual(0.5);
          expect(r.v0).toBeGreaterThanOrEqual(-0.5);
          expect(r.v1).toBeLessThanOrEqual(0.5);
          expect(r.u0).toBeLessThan(r.u1);
          expect(r.v0).toBeLessThan(r.v1);
        }
      }
    }
  });
});
