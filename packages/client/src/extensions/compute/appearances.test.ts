import { COMPUTE_KINDS } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../../test/support/arb/declarations.js";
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
  PERCENT_SCALE,
  VM_ACTIVITY_FEATURE,
  VM_MARKER,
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
    expect(vm.marker).toEqual({
      pattern: "diagonal-hatch-band",
      weight: "bold",
      text: "VM",
      faces: ["front", "rear"],
    });
    expect(vm.statusLed).toBe(true);
    expect(host.id).toBe(COMPUTE_APPEARANCE_IDS.hostServer);
    expect(host.marker).toBeUndefined();
    expect(host.statusLed).toBe(true);
    expect(host.faceStyle).toBe(vm.faceStyle);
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

  it("gives the Host_Server a bezel, handles, and a row of drive-bay outlines (Req 3.1)", () => {
    const features = featuresOf(COMPUTE_APPEARANCE_IDS.hostServer);
    expect([...features.keys()]).toEqual(["bezel", "handles", "drive-bays"]);
    expectBezelAndHandles(features);
    const bays = feature(features, "drive-bays");
    expect(bays.fill).toBe("outline");
    expect(bays.faces).toContain("front");
    expect(bays.cells?.rows).toBe(1);
    expect(bays.cells?.columns).toBeGreaterThan(1);
    expect(registry.equipment(COMPUTE_APPEARANCE_IDS.hostServer)?.marker).toBeUndefined();
  });

  it("gives the VM_Server a one-slot face with a bezel, handles, vent slots, and the VM_Marker (Req 3.2)", () => {
    const vmKind = COMPUTE_PUBLIC_DECLARATION.equipmentKinds.find(
      (k) => k.name === COMPUTE_KINDS.vmServer,
    );
    expect(vmKind?.appearanceId).toBe(COMPUTE_APPEARANCE_IDS.vmServer);
    expect(vmKind?.height).toBe(1);
    const features = featuresOf(COMPUTE_APPEARANCE_IDS.vmServer);
    expect([...features.keys()]).toEqual(["bezel", "handles", "vent-slots"]);
    expectBezelAndHandles(features);
    const vents = feature(features, "vent-slots");
    expect(vents.faces).toContain("front");
    expect(vents.cells?.rows).toBe(1);
    expect(vents.cells?.columns).toBeGreaterThan(1);
    expect(registry.equipment(COMPUTE_APPEARANCE_IDS.vmServer)?.marker).toBe(VM_MARKER);
    // The VM_Server has no drive bays and the Host_Server no vents.
    expect(features.has("drive-bays")).toBe(false);
    expect(featuresOf(COMPUTE_APPEARANCE_IDS.hostServer).has("vent-slots")).toBe(false);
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
