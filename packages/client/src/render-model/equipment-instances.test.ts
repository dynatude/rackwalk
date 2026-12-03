import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type FieldValues,
  type HealthState,
  type KindName,
  type RackId,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import {
  COMPUTE_CLIENT_PART,
  COMPUTE_COLOR_BY_MODES,
  COMPUTE_GAUGE_FIELDS,
  HOST_SERVER_APPEARANCE,
  VM_ACTIVITY_FEATURE,
  VM_MARKER,
  VM_SERVER_APPEARANCE,
} from "../extensions/compute/appearances.js";
import {
  DISK_SHELF_VARIANT,
  GENERIC_BADGE,
  GENERIC_UNIT_APPEARANCE,
} from "../extensions/generic/appearances.js";
import { placeHall, RACK_FRAME } from "../geometry/place-hall.js";
import { dot3, type PlaneRect, sub3, vec3 } from "../geometry/vec.js";
import { HALL_COLOURS, HEALTH_COLOURS, LABEL_BACKING } from "../overlays/palette.js";
import { setFaceReducedDetail } from "../renderer/face-shapes.js";
import {
  ATLAS_CHARSET,
  assembleAtlas,
  FALLBACK_GLYPH,
  layoutText,
  type SdfGlyph,
  type TextLabel,
} from "../renderer/glyph-layout.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  buildAppearanceRegistry,
  type ClientExtensionPart,
  DEFAULT_LABEL_MAX_LENGTH,
  EMPTY_APPEARANCE_REGISTRY,
  type FaceLabel,
} from "./appearances.js";
import { stepPalette } from "./color-by.js";
import { type DimSource, dimColour, dimFactorOf, NO_DIMMING } from "./dim.js";
import { type FaceIndicator, faceIndicators } from "./draw-set.js";
import {
  buildEquipmentInstances,
  CRITICAL_BLINK_PERIOD_MS,
  colorByFaces,
  criticalLedLit,
  type EquipmentInstanceInput,
  equipmentFrameBatches,
  equipmentHeightOfPlate,
  faceLabelHeight,
  faceLabelText,
  GAUGE_COLOUR,
  GAUGE_OUTLINE_WIDTH,
  GAUGE_PIP_OFF_COLOUR,
  LABEL_BACKING_COLOUR,
  LABEL_BACKING_PAD_EM,
  LABEL_BACKING_PAD_V_EM,
  LABEL_ELLIPSIS,
  LABEL_FULL_SIZE_LENGTH,
  LABEL_MAX_HEIGHT,
  labelBackingSize,
  overColour,
  PLAIN_FACE_STYLE,
  PLATE_SIDE_INSET,
  POWER_SYMBOL,
  type QuadInstance,
  rebuildEquipmentInstances,
  type SizeLawView,
  STATUS_LED_BEZEL_RIM,
  sameFaceIndicators,
  UNKNOWN_POWER_TEXT,
} from "./equipment-instances.js";
import { plexBoldWidthEm } from "./font-metrics.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPE, HEALTH_ICON_SHAPES } from "./health-icons.js";
import { labelOpacityAt, REFERENCE_PROJECTION, screenPixels } from "./text-size.js";

const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;
const sw = "c1:switch-1" as EntityKey;
const SWITCH = "Switch_Equipment" as KindName;

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  {
    name: "Compute",
    entityKinds: [],
    equipmentKinds: [
      { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
      { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
    ],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
  {
    name: "Network",
    entityKinds: [],
    equipmentKinds: [{ name: SWITCH, height: 1, appearanceId: "network-switch" }],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

const COMPUTE_REGISTRY = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;

/**
 * One Rack (x 1.2 to 1.8, front face at z = 1.2 facing -z) holding a Host_Server in slot 16, a
 * VM_Server in slot 17, and a Switch in slot 18, with the given Health_States and VM Power_State.
 */
function hall(
  health: Partial<Record<EntityKey, HealthState>> = {},
  powerState: string | null = "Stopped",
  registry = COMPUTE_REGISTRY,
): EquipmentInstanceInput {
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [
        {
          id: "rack-1",
          position: 1,
          slotCount: 20,
          placements: [
            [host, 16, 1],
            [vm, 17, 1],
            [sw, 18, 1],
          ],
        },
      ],
    },
  ]);
  const kinds = [COMPUTE_KINDS.hostServer, COMPUTE_KINDS.vmServer, SWITCH];
  response.dataHall.rows[0]?.racks[0]?.placements.forEach((placement, i) => {
    placement.equipmentKind = kinds[i] as KindName;
  });
  response.entities = response.entities.map((entity) =>
    entity.key === vm
      ? {
          ...entity,
          kind: COMPUTE_KINDS.vm,
          fields: powerState === null ? {} : { powerState },
        }
      : entity,
  );
  response.health.equipment = Object.fromEntries(
    Object.entries(health).map(([key, state]) => [key, { state, reason: { inputs: [] } }]),
  ) as typeof response.health.equipment;
  const state = fromLayoutAndState(response);
  return { state, geometry: placeHall(state.layout), registry, declarations: DECLARATIONS };
}

/** In the front aisle, 1.8 m to the -x side of the Rack, facing its front faces. */
const FRONT_OF_RACK = (() => {
  const rack = hall().geometry.racks.get("rack-1" as RackId);
  if (rack === undefined) throw new Error("rack-1 is not placed");
  return cameraAt(vec3(rack.frontFace.center.x - 1.8, 1.6, 0.2), 0);
})();

describe("buildEquipmentInstances", () => {
  it("builds one instance per Equipment item, with its Health_State colour and icon on both faces", () => {
    const instances = buildEquipmentInstances(
      hall({ [host]: "Healthy", [vm]: "Critical", [sw]: "Degraded" }),
    );
    expect([...instances.keys()]).toEqual([host, vm, sw]);
    const expected: [EntityKey, HealthState][] = [
      [host, "Healthy"],
      [vm, "Critical"],
      [sw, "Degraded"],
    ];
    for (const [key, health] of expected) {
      const instance = instances.get(key);
      for (const face of [instance?.front, instance?.rear]) {
        expect(face?.led).toMatchObject({
          health,
          color: HEALTH_COLOURS[health],
          blinks: health === "Critical",
        });
        expect(face?.icon).toMatchObject({ health, icon: HEALTH_ICON[health] });
      }
    }
  });

  it("gives each Health_State its own icon and an Equipment item without an entry Unknown", () => {
    expect(new Set(SEVERITY_ORDER.map((s) => HEALTH_ICON[s])).size).toBe(SEVERITY_ORDER.length);
    const instances = buildEquipmentInstances(hall());
    expect(instances.get(host)?.front.led.health).toBe("Unknown");
    expect(instances.get(host)?.front.led.color).toBe(HEALTH_COLOURS.Unknown);
    const icon = instances.get(host)?.front.icon.icon ?? -1;
    expect(HEALTH_ICON_SHAPES[icon]).toBe(HEALTH_ICON_SHAPE.Unknown);
  });

  it("puts the VM_Marker on both faces of a VM_Server only, and its Power_Indicator on the front", () => {
    const instances = buildEquipmentInstances(hall());
    const vmInstance = instances.get(vm);
    expect(vmInstance?.vmServer).toBe(true);
    for (const face of [vmInstance?.front, vmInstance?.rear]) {
      expect(face?.marker).toMatchObject({ pattern: VM_MARKER.pattern, text: { text: "VM" } });
    }
    expect(vmInstance?.front.power).toMatchObject({
      power: "Stopped",
      symbol: POWER_SYMBOL.Stopped,
    });
    expect(vmInstance?.rear.power).toBeUndefined();

    const hostInstance = instances.get(host);
    expect(hostInstance?.vmServer).toBe(false);
    expect(hostInstance?.front.marker).toBeUndefined();
    expect(hostInstance?.rear.marker).toBeUndefined();
    expect(hostInstance?.front.power).toBeUndefined();
  });

  it("shows an unreported Power_State as the Unknown text", () => {
    const power = buildEquipmentInstances(hall({}, null)).get(vm)?.front.power;
    expect(power?.power).toBe("Unknown");
    expect(power?.symbol).toBeUndefined();
    expect(power?.label?.text).toBe(UNKNOWN_POWER_TEXT);
  });

  it("draws a kind in its appearance, or as the plain unit labelled with its name on both faces", () => {
    const instances = buildEquipmentInstances(hall());
    expect(instances.get(host)?.appearance.source).toBe("appearance");
    expect(instances.get(host)?.front.plate.style).toBe("server");
    expect(instances.get(host)?.front.labels).toEqual([]);

    const plain = instances.get(sw);
    expect(plain?.appearance.source).toBe("plain");
    expect(plain?.front.plate.style).toBe(PLAIN_FACE_STYLE);
    expect(plain?.front.labels.map((l) => l.text)).toEqual([SWITCH]);
    expect(plain?.rear.labels.map((l) => l.text)).toEqual([SWITCH]);
  });

  it("keeps the VM_Marker on a VM_Server drawn as the plain unit", () => {
    const instances = buildEquipmentInstances(hall({}, "Running", EMPTY_APPEARANCE_REGISTRY));
    const vmInstance = instances.get(vm);
    expect(vmInstance?.appearance.source).toBe("plain");
    expect(vmInstance?.front.marker?.text.text).toBe("VM");
    expect(vmInstance?.rear.marker?.text.text).toBe("VM");
    expect(instances.get(host)?.front.marker).toBeUndefined();
  });

  it("places every shape on its face, in front of the plate", () => {
    const input = hall();
    const instance = buildEquipmentInstances(input).get(vm);
    const face = input.geometry.equipment.get(vm)?.frontFace;
    const along = (m: readonly number[]) => (m[14] ?? 0) - (face?.center.z ?? 0);
    // The front face looks toward -z, so standing off it lowers z.
    const plate = along(instance?.front.plate.matrix ?? []);
    const led = along(instance?.front.led.matrix ?? []);
    expect(plate).toBeLessThan(0);
    expect(led).toBeLessThan(plate);
  });

  it("draws each Status_LED in its dark bezel window, between the plate and the LED (hall-polish Req 7.3)", () => {
    const input = hall({ [host]: "Healthy", [vm]: "Critical" });
    const instances = buildEquipmentInstances(input);
    const face = input.geometry.equipment.get(vm)?.frontFace;
    const along = (m: readonly number[]) => (m[14] ?? 0) - (face?.center.z ?? 0);
    const width = (m: readonly number[]) => Math.hypot(m[0] ?? 0, m[1] ?? 0, m[2] ?? 0);
    const height = (m: readonly number[]) => Math.hypot(m[4] ?? 0, m[5] ?? 0, m[6] ?? 0);
    for (const instance of instances.values()) {
      for (const f of [instance.front, instance.rear]) {
        expect(f.bezel.color).toBe(HALL_COLOURS.statusLedBezel);
        // Centred on the LED, larger than it by the rim on each side.
        for (const i of [12, 13, 14]) {
          if (i !== 14) expect(f.bezel.matrix[i]).toBeCloseTo(f.led.matrix[i] ?? Number.NaN, 9);
        }
        const rim = (width(f.bezel.matrix) - width(f.led.matrix)) / 2;
        expect(rim).toBeGreaterThan(0);
        expect(rim).toBeLessThanOrEqual(STATUS_LED_BEZEL_RIM + 1e-12);
        expect(height(f.bezel.matrix) - height(f.led.matrix)).toBeCloseTo(2 * rim, 12);
      }
    }
    const vmFront = instances.get(vm)?.front;
    const plate = along(vmFront?.plate.matrix ?? []);
    const bezel = along(vmFront?.bezel.matrix ?? []);
    const led = along(vmFront?.led.matrix ?? []);
    expect(bezel).toBeLessThan(plate);
    expect(led).toBeLessThan(bezel);
  });

  it("puts the dark backing behind each face label only while the plate takes a Color_By colour (task 10.7)", () => {
    const plain = buildEquipmentInstances(hall());
    for (const instance of plain.values()) {
      expect(instance.front.labelBacking).toBeUndefined();
      expect(instance.rear.labelBacking).toBeUndefined();
      expect("labelBacking" in instance.front).toBe(false);
    }

    const tint = "#7c94ea";
    const input: EquipmentInstanceInput = {
      ...hall(),
      faceColour: (key) => (key === host ? undefined : tint),
    };
    const coloured = buildEquipmentInstances(input);
    // An item without a Color_By colour keeps its unit shade and has no backing.
    expect(coloured.get(host)?.front.plate.color).toBe(plain.get(host)?.front.plate.color);
    expect(coloured.get(host)?.front.labelBacking).toBeUndefined();
    // A coloured face without a label gets the colour and no backing.
    expect(coloured.get(vm)?.front.plate.color).toBe(tint);
    expect(coloured.get(vm)?.front.labelBacking).toBeUndefined();

    const face = input.geometry.equipment.get(sw)?.frontFace;
    const along = (m: readonly number[]) => (m[14] ?? 0) - (face?.center.z ?? 0);
    const width = (m: readonly number[]) => Math.hypot(m[0] ?? 0, m[1] ?? 0, m[2] ?? 0);
    const height = (m: readonly number[]) => Math.hypot(m[4] ?? 0, m[5] ?? 0, m[6] ?? 0);
    const sw1 = coloured.get(sw);
    for (const f of [sw1?.front, sw1?.rear]) {
      if (f === undefined) throw new Error("no Switch instance");
      expect(f.plate.color).toBe(tint);
      const label = f.labels[0];
      const backing = f.labelBacking;
      if (label === undefined || backing === undefined) throw new Error("no label or backing");
      expect(backing.color).toBe(LABEL_BACKING_COLOUR);
      expect(backing.color).toBe(LABEL_BACKING);
      // Centred on the label, and covering its Bold width and em box.
      for (const [i, axis] of [
        [12, "x"],
        [13, "y"],
      ] as const) {
        expect(backing.matrix[i]).toBeCloseTo(label.frame.center[axis], 9);
      }
      expect(width(backing.matrix)).toBeGreaterThan(plexBoldWidthEm(label.text) * label.height);
      expect(height(backing.matrix)).toBeGreaterThan(label.height);
      expect(width(backing.matrix)).toBeLessThanOrEqual(width(f.plate.matrix));
      expect(height(backing.matrix)).toBeLessThanOrEqual(height(f.plate.matrix));
    }
    // In front of the plate and behind the label text.
    const plate = along(sw1?.front.plate.matrix ?? []);
    const backing = along(sw1?.front.labelBacking?.matrix ?? []);
    const text = (sw1?.front.labels[0]?.frame.center.z ?? 0) - (face?.center.z ?? 0);
    expect(backing).toBeLessThan(plate);
    expect(text).toBeLessThan(backing);

    // The frame batches draw the backings of the drawn faces.
    const batches = equipmentFrameBatches(coloured, [
      { entityKey: sw, face: "front", statusLed: true, vmMarker: false },
      { entityKey: vm, face: "front", statusLed: true, vmMarker: true },
    ]);
    expect(batches.labelBackings).toEqual([sw1?.front.labelBacking]);
    expect(
      equipmentFrameBatches(plain, faceIndicators(input.state, input.geometry, FRONT_OF_RACK))
        .labelBackings,
    ).toEqual([]);
  });

  it("sizes the label backing from the Bold width and em box, within the plate", () => {
    const em = 0.02;
    const size = labelBackingSize("Switch", em, 1, 1);
    expect(size.width).toBeCloseTo((plexBoldWidthEm("Switch") + 2 * LABEL_BACKING_PAD_EM) * em, 12);
    expect(size.height).toBeCloseTo((1 + 2 * LABEL_BACKING_PAD_V_EM) * em, 12);
    expect(labelBackingSize("Switch", em, 0.01, 0.015)).toEqual({ width: 0.01, height: 0.015 });
  });
});

describe("equipmentFrameBatches", () => {
  const indicators: FaceIndicator[] = [
    { entityKey: host, face: "front", statusLed: true, vmMarker: false },
    { entityKey: host, face: "rear", statusLed: false, vmMarker: false },
    { entityKey: vm, face: "front", statusLed: true, vmMarker: true },
    { entityKey: vm, face: "rear", statusLed: false, vmMarker: false },
    { entityKey: sw, face: "front", statusLed: true, vmMarker: false },
    { entityKey: sw, face: "rear", statusLed: false, vmMarker: false },
  ];

  it("draws the faces whose Status_LED is drawn, with Critical Status_LEDs in the blinking batch", () => {
    const instances = buildEquipmentInstances(hall({ [host]: "Healthy", [vm]: "Critical" }));
    const batches = equipmentFrameBatches(instances, indicators);
    expect(batches.leds.map((l) => l.health)).toEqual(["Healthy", "Unknown"]);
    expect(batches.blinkingLeds.map((l) => l.health)).toEqual(["Critical"]);
    expect(batches.icons[HEALTH_ICON.Critical]).toHaveLength(1);
    expect(batches.plates.get("server")).toHaveLength(2);
    expect(batches.plates.get(PLAIN_FACE_STYLE)).toHaveLength(1);
    expect(batches.markerBands.get(VM_MARKER.pattern)).toHaveLength(1);
    expect(batches.powerSymbols[POWER_SYMBOL.Stopped]).toHaveLength(1);
    expect(batches.labels.map((l) => l.text).sort()).toEqual([SWITCH, "VM"].sort());
  });

  it("draws a VM_Server's VM_Marker exactly where faceIndicators shows it", () => {
    const input = hall();
    const instances = buildEquipmentInstances(input);
    const shown = faceIndicators(input.state, input.geometry, FRONT_OF_RACK);
    const batches = equipmentFrameBatches(instances, shown);
    const vmMarkers = shown.filter((f) => f.vmMarker).length;
    expect(vmMarkers).toBe(1);
    expect(batches.markerBands.get(VM_MARKER.pattern)).toHaveLength(vmMarkers);
    expect(batches.leds.length + batches.blinkingLeds.length).toBe(
      shown.filter((f) => f.statusLed).length,
    );
    expect(batches.bezels).toHaveLength(shown.filter((f) => f.statusLed).length);
  });

  it("draws nothing for faces that are not shown", () => {
    const instances = buildEquipmentInstances(hall());
    const hidden = indicators.map((f) => ({ ...f, statusLed: false, vmMarker: false }));
    const batches = equipmentFrameBatches(instances, hidden);
    expect(batches.leds).toEqual([]);
    expect(batches.bezels).toEqual([]);
    expect(batches.plates.size).toBe(0);
    expect(batches.labels).toEqual([]);
  });

  // hall-polish task 20.6 (Requirement 14, criterion 2).
  it("gives every part of a Dimmed_Item its dim factor and draws the others unchanged", () => {
    const instances = buildEquipmentInstances(hall({ [host]: "Healthy", [vm]: "Critical" }));
    const tint = "#283643";
    const dim: DimSource = {
      ...NO_DIMMING,
      active: true,
      dimmed: new Set([vm]),
      frameTintOf: () => tint,
    };
    const plain = equipmentFrameBatches(instances, indicators);
    const dimmed = equipmentFrameBatches(instances, indicators, undefined, dim);
    const vmLed = dimmed.blinkingLeds[0];
    expect(vmLed?.dim).toBe(dimFactorOf(vmLed?.color ?? "", tint));
    expect(dimmed.leds).toEqual(plain.leds);
    for (const band of dimmed.markerBands.get(VM_MARKER.pattern) ?? []) {
      expect(band.dim).toBe(dimFactorOf(band.color, tint));
    }
    const vmLabel = dimmed.labels.find((l) => l.text === "VM");
    expect(vmLabel?.color).toBe(
      dimColour(plain.labels.find((l) => l.text === "VM")?.color ?? "", tint),
    );
    expect(dimmed.labels.find((l) => l.text === SWITCH)).toEqual(
      plain.labels.find((l) => l.text === SWITCH),
    );
  });
});

describe("rebuildEquipmentInstances", () => {
  it("replaces only the named instances and removes those no longer resolved", () => {
    const input = hall({ [host]: "Healthy", [vm]: "Healthy" });
    const instances = buildEquipmentInstances(input);
    const before = new Map(instances);
    input.state.health.equipment = { [host]: { state: "Critical", reason: { inputs: [] } } };
    input.state.placements.delete(sw);

    const touched = rebuildEquipmentInstances(instances, input, [host, sw, host]);
    expect(touched).toEqual([host, sw]);
    expect(instances.get(host)?.front.led.health).toBe("Critical");
    expect(instances.get(host)).not.toBe(before.get(host));
    expect(instances.get(vm)).toBe(before.get(vm));
    expect(instances.has(sw)).toBe(false);
  });

  it("adds a named Equipment item that is resolved again and reports no unnamed key", () => {
    const input = hall();
    const instances = buildEquipmentInstances(input);
    const placement = input.state.placements.get(sw);
    if (placement === undefined) throw new Error("no placement");
    input.state.placements.delete(sw);
    rebuildEquipmentInstances(instances, input, [sw]);
    input.state.placements.set(sw, placement);
    const before = new Map(instances);

    const absent = "c1:absent" as EntityKey;
    expect(rebuildEquipmentInstances(instances, input, [sw, absent])).toEqual([sw]);
    expect(instances.get(sw)?.equipmentKind).toBe(SWITCH);
    expect(instances.has(absent)).toBe(false);
    expect(instances.get(host)).toBe(before.get(host));
    expect(instances.get(vm)).toBe(before.get(vm));
  });

  it("keeps the VM_Marker instances matched to the VM_Servers", () => {
    const input = hall();
    const instances = buildEquipmentInstances(input);
    rebuildEquipmentInstances(instances, input, [vm, host]);
    const marked = [...instances.values()]
      .filter((i) => i.front.marker !== undefined && i.rear.marker !== undefined)
      .map((i) => i.entityKey);
    const vmServers = [...instances.values()]
      .filter((i) => i.equipmentKind === COMPUTE_KINDS.vmServer)
      .map((i) => i.entityKey);
    expect(marked).toEqual(vmServers);
    expect([...instances.values()].filter((i) => i.vmServer).map((i) => i.entityKey)).toEqual(
      vmServers,
    );
  });
});

describe("criticalLedLit", () => {
  it("blinks once per second, and stays lit while reduced motion is requested", () => {
    expect(criticalLedLit(0, false)).toBe(true);
    expect(criticalLedLit(CRITICAL_BLINK_PERIOD_MS / 2 - 1, false)).toBe(true);
    expect(criticalLedLit(CRITICAL_BLINK_PERIOD_MS / 2, false)).toBe(false);
    expect(criticalLedLit(CRITICAL_BLINK_PERIOD_MS + 10, false)).toBe(true);
    expect(criticalLedLit(CRITICAL_BLINK_PERIOD_MS / 2, true)).toBe(true);
  });
});

describe("sameFaceIndicators", () => {
  it("compares the drawn faces element by element", () => {
    const a: FaceIndicator[] = [{ entityKey: vm, face: "front", statusLed: true, vmMarker: true }];
    expect(sameFaceIndicators(a, [{ ...a[0] } as FaceIndicator])).toBe(true);
    expect(sameFaceIndicators(a, [{ ...a[0], statusLed: false } as FaceIndicator])).toBe(false);
    expect(sameFaceIndicators(a, [])).toBe(false);
  });
});

// ---- Field labels (generic-resources design choice 12; Requirement 5, criterion 2) ----------

const TYPE_LABEL: FaceLabel = {
  text: "Resource",
  field: "providerType",
  keep: "end",
  faces: ["front"],
};

/** A client part that draws the Switch kind with a field label and a dot-grid marker. */
const FIELD_LABEL_PART: ClientExtensionPart = {
  extension: "Network",
  appearances: {
    equipment: [
      {
        id: "network-switch",
        faceStyle: "generic",
        statusLed: true,
        label: TYPE_LABEL,
        marker: {
          pattern: "dot-grid-band",
          weight: "regular",
          text: "RES",
          faces: ["front", "rear"],
        },
      },
    ],
  },
};
const FIELD_LABEL_REGISTRY = buildAppearanceRegistry([
  COMPUTE_CLIENT_PART,
  FIELD_LABEL_PART,
]).registry;

/** Sets the fields of the Switch entity of `input`. */
function setSwitchFields(input: EquipmentInstanceInput, fields: FieldValues): void {
  const entity = input.state.entities.get(sw);
  if (entity === undefined) throw new Error("no switch entity");
  input.state.entities.set(sw, { ...entity, fields });
}

function switchHall(fields: FieldValues): EquipmentInstanceInput {
  const input = hall({}, "Stopped", FIELD_LABEL_REGISTRY);
  setSwitchFields(input, fields);
  return input;
}

const LONG_TYPE = "Microsoft.Network/networkSecurityGroups"; // 39 code points

describe("faceLabelText", () => {
  it("draws static text for a label without a field", () => {
    expect(faceLabelText({ text: "Static", faces: ["front"] }, { providerType: "x" })).toBe(
      "Static",
    );
  });

  it("draws a string as it is, a number or boolean through String, and a list joined with ', '", () => {
    expect(faceLabelText(TYPE_LABEL, { providerType: "ec2:volume" })).toBe("ec2:volume");
    expect(faceLabelText(TYPE_LABEL, { providerType: 42 })).toBe("42");
    expect(faceLabelText(TYPE_LABEL, { providerType: true })).toBe("true");
    expect(faceLabelText(TYPE_LABEL, { providerType: ["a", "b", 3] })).toBe("a, b, 3");
  });

  it("falls back to the static text where the value is absent or empty", () => {
    expect(faceLabelText(TYPE_LABEL, undefined)).toBe("Resource");
    expect(faceLabelText(TYPE_LABEL, {})).toBe("Resource");
    expect(faceLabelText(TYPE_LABEL, { providerType: "" })).toBe("Resource");
    expect(faceLabelText(TYPE_LABEL, { providerType: [] })).toBe("Resource");
  });

  it("cuts a value longer than maxLength, with the ellipsis on the side that keep drops", () => {
    const max = DEFAULT_LABEL_MAX_LENGTH;
    const kept = max - LABEL_ELLIPSIS.length;
    const start = faceLabelText({ ...TYPE_LABEL, keep: "start" }, { providerType: LONG_TYPE });
    expect(start).toBe(LONG_TYPE.slice(0, kept) + LABEL_ELLIPSIS);
    const end = faceLabelText(TYPE_LABEL, { providerType: LONG_TYPE });
    expect(end).toBe("...networkSecurityGroups");
    expect(end).toBe(LABEL_ELLIPSIS + LONG_TYPE.slice(LONG_TYPE.length - kept));
    expect(Array.from(start)).toHaveLength(max);
    expect(Array.from(end)).toHaveLength(max);
    // keep defaults to start; a value of exactly maxLength is not cut.
    const { keep: _keep, ...noKeep } = TYPE_LABEL;
    expect(faceLabelText(noKeep, { providerType: LONG_TYPE })).toBe(start);
    const exact = "x".repeat(max);
    expect(faceLabelText(TYPE_LABEL, { providerType: exact })).toBe(exact);
    expect(faceLabelText({ ...TYPE_LABEL, maxLength: 8 }, { providerType: "abcdefghij" })).toBe(
      "...fghij",
    );
  });

  it("counts code points, not UTF-16 units, when it cuts", () => {
    const astral = "😀".repeat(30);
    const cut = faceLabelText({ ...TYPE_LABEL, keep: "start" }, { providerType: astral });
    expect(cut).toBe("😀".repeat(DEFAULT_LABEL_MAX_LENGTH - 3) + LABEL_ELLIPSIS);
  });
});

describe("faceLabelHeight", () => {
  it("keeps the em height up to 16 code points and scales it by 16 / length above", () => {
    expect(faceLabelHeight("x".repeat(LABEL_FULL_SIZE_LENGTH), 0.02)).toBe(0.02);
    expect(faceLabelHeight("short", 0.02)).toBe(0.02);
    expect(faceLabelHeight("x".repeat(24), 0.024)).toBeCloseTo((0.024 * 16) / 24, 12);
    expect(faceLabelHeight("😀".repeat(32), 0.02)).toBeCloseTo(0.01, 12);
  });
});

/** An atlas of every ATLAS_CHARSET character, each advancing about 0.55 em (design choice 12). */
const FONT_SIZE = 32;
const ADVANCE = Math.round(0.55 * FONT_SIZE);
function charsetAtlas() {
  const glyph = (fill: number): SdfGlyph => ({
    data: new Uint8ClampedArray(18 * 18).fill(fill),
    width: 18,
    height: 18,
    glyphWidth: 12,
    glyphHeight: 12,
    glyphTop: 12,
    glyphLeft: 1,
    glyphAdvance: ADVANCE,
  });
  return assembleAtlas(
    Array.from(ATLAS_CHARSET, (char, i) => ({ char, glyph: glyph(i % 255) })),
    FONT_SIZE,
    3,
  ).layout;
}

/** The label's offset right of the face centre along the face's `right`. */
function labelU(face: PlaneRect, label: TextLabel): number {
  return dot3(sub3(label.frame.center, face.center), face.right);
}

describe("field labels on Equipment instances", () => {
  it("draws the entity's field value on the faces that the label names", () => {
    const instance = buildEquipmentInstances(switchHall({ providerType: "ec2:volume" })).get(sw);
    expect(instance?.front.plate.style).toBe("generic");
    expect(instance?.front.labels.map((l) => l.text)).toEqual(["ec2:volume"]);
    expect(instance?.rear.labels).toEqual([]);
    expect(instance?.front.marker).toMatchObject({
      pattern: "dot-grid-band",
      text: { text: "RES" },
    });
  });

  it("draws the static text where the entity has no usable value", () => {
    const instance = buildEquipmentInstances(switchHall({ providerType: "" })).get(sw);
    expect(instance?.front.labels.map((l) => l.text)).toEqual(["Resource"]);
  });

  it("draws a label above 16 code points at 16 / length of the normal em height", () => {
    const short = buildEquipmentInstances(switchHall({ providerType: "ec2:volume" })).get(sw);
    const long = buildEquipmentInstances(switchHall({ providerType: LONG_TYPE })).get(sw);
    const normal = short?.front.labels[0]?.height ?? 0;
    expect(normal).toBeGreaterThan(0);
    expect(normal).toBeLessThanOrEqual(LABEL_MAX_HEIGHT);
    expect(long?.front.labels[0]?.text).toHaveLength(24);
    expect(long?.front.labels[0]?.height).toBeCloseTo((normal * 16) / 24, 12);
  });

  it("draws a character outside ATLAS_CHARSET as FALLBACK_GLYPH", () => {
    const atlas = charsetAtlas();
    const label = buildEquipmentInstances(switchHall({ providerType: "db→日" })).get(sw)?.front
      .labels[0];
    expect(label?.text).toBe("db→日");
    expect(ATLAS_CHARSET.includes("→")).toBe(false);
    const drawn = layoutText(atlas, label?.text ?? "", label?.height ?? 0);
    const asFallback = layoutText(
      atlas,
      `db${FALLBACK_GLYPH}${FALLBACK_GLYPH}`,
      label?.height ?? 0,
    );
    expect(drawn).toEqual(asFallback);
  });

  it("reads the new value when the item is rebuilt after a change of its entity", () => {
    const input = switchHall({ providerType: "ec2:volume" });
    const instances = buildEquipmentInstances(input);
    const before = instances.get(host);
    setSwitchFields(input, { providerType: "rds:db" });
    expect(rebuildEquipmentInstances(instances, input, [sw])).toEqual([sw]);
    expect(instances.get(sw)?.front.labels.map((l) => l.text)).toEqual(["rds:db"]);
    expect(instances.get(host)).toBe(before);
  });

  it("fits a 24-code-point label between the marker text and the right edge of the face", () => {
    const atlas = charsetAtlas();
    const input = switchHall({ providerType: LONG_TYPE });
    const face = input.geometry.equipment.get(sw)?.frontFace;
    const front = buildEquipmentInstances(input).get(sw)?.front;
    const label = front?.labels[0];
    const marker = front?.marker?.text;
    if (face === undefined || label === undefined || marker === undefined) {
      throw new Error("missing face, label, or marker text");
    }
    // The 0.480 m face between the posts (hall-polish, decisions item 16).
    expect(face.width).toBeCloseTo(RACK_FRAME.equipmentWidth, 9);
    expect(Array.from(label.text)).toHaveLength(DEFAULT_LABEL_MAX_LENGTH);

    const labelWidth = layoutText(atlas, label.text, label.height).width;
    const markerWidth = layoutText(atlas, marker.text, marker.height, "start").width;
    const markerRight = labelU(face, marker) + markerWidth; // marker text is start-aligned
    const labelLeft = labelU(face, label) - labelWidth / 2; // the label is centred
    const labelRight = labelU(face, label) + labelWidth / 2;
    expect(labelLeft).toBeGreaterThan(markerRight);
    expect(labelRight).toBeLessThan(face.width / 2 - PLATE_SIDE_INSET);
  });
});

/** A client part that draws the Switch kind as `generic-unit` does, with its disk-shelf variant. */
const SHELF_PART: ClientExtensionPart = {
  extension: "Network",
  appearances: { equipment: [{ ...GENERIC_UNIT_APPEARANCE, id: "network-switch" }] },
};
const SHELF_REGISTRY = buildAppearanceRegistry([COMPUTE_CLIENT_PART, SHELF_PART]).registry;

describe("the plate's shape features (hall-polish task 14.1)", () => {
  it("gives each front plate its appearance's features, one list object per appearance (Req 3.1, 3.2)", () => {
    const first = buildEquipmentInstances(hall());
    const second = buildEquipmentInstances(hall());
    const hostShape = first.get(host)?.front.plate.shape;
    const vmShape = first.get(vm)?.front.plate.shape;
    expect(hostShape?.features).toEqual(HOST_SERVER_APPEARANCE.features);
    expect(vmShape?.features).toEqual(VM_SERVER_APPEARANCE.features);
    // The same list object for every item of an appearance, so the layer shares one material.
    expect(second.get(host)?.front.plate.shape?.features).toBe(hostShape?.features);
    // The features are on the front only, and the plain unit has none.
    expect(first.get(host)?.rear.plate.shape).toBeUndefined();
    expect(first.get(vm)?.rear.plate.shape).toBeUndefined();
    expect(first.get(sw)?.front.plate.shape).toBeUndefined();
  });

  it("takes the variant's features and the entity's fields for the face shader (Req 3.4, 3.5)", () => {
    const input = hall({}, "Stopped", SHELF_REGISTRY);
    setSwitchFields(input, { providerType: "EC2:Volume" });
    const shelf = buildEquipmentInstances(input).get(sw)?.front.plate.shape;
    expect(shelf?.features).toEqual(DISK_SHELF_VARIANT.features);
    expect(shelf?.fields).toEqual({ providerType: "EC2:Volume" });
    setSwitchFields(input, { providerType: "rds:db" });
    const badge = buildEquipmentInstances(input).get(sw)?.front.plate.shape;
    expect(badge?.features).toEqual([GENERIC_BADGE]);
  });
});

// ---- Network-topology task 18.5: marker variants (Requirement 10, criterion 12) ---------------

const BASE_SWITCH_MARKER = {
  pattern: "port-row-band",
  weight: "bold",
  text: "SW",
  faces: ["front", "rear"],
} as const;
const VIRTUAL_MARKER = {
  pattern: "dashed-port-row-band",
  weight: "bold",
  text: "VSW",
  faces: ["front", "rear"],
} as const;
const VARIANT_PART: ClientExtensionPart = {
  extension: "Network",
  appearances: {
    equipment: [
      {
        id: "network-switch",
        faceStyle: "generic",
        statusLed: true,
        marker: BASE_SWITCH_MARKER,
        markerVariants: [
          { name: "virtual", field: "represents", values: ["subnet"], marker: VIRTUAL_MARKER },
        ],
      },
    ],
  },
};
const VARIANT_REGISTRY = buildAppearanceRegistry([COMPUTE_CLIENT_PART, VARIANT_PART]).registry;

describe("marker variants (network-topology task 18.5)", () => {
  it("draws the variant marker for an entity whose field matches, and the base marker otherwise", () => {
    const input = hall({}, "Stopped", VARIANT_REGISTRY);
    setSwitchFields(input, { represents: "SubNet" });
    const virtual = buildEquipmentInstances(input).get(sw);
    for (const face of [virtual?.front, virtual?.rear]) {
      expect(face?.marker).toMatchObject({
        pattern: "dashed-port-row-band",
        text: { text: "VSW" },
      });
    }
    setSwitchFields(input, { represents: "vlan" });
    expect(buildEquipmentInstances(input).get(sw)?.front.marker).toMatchObject({
      pattern: "port-row-band",
      text: { text: "SW" },
    });
    setSwitchFields(input, {});
    expect(buildEquipmentInstances(input).get(sw)?.rear.marker?.text.text).toBe("SW");
  });

  it("keeps the variant marker band in the Reduced_Detail_Mode", () => {
    const input = hall({}, "Stopped", VARIANT_REGISTRY);
    setSwitchFields(input, { represents: "subnet" });
    const shown: FaceIndicator[] = [
      { entityKey: sw, face: "front", statusLed: true, vmMarker: false },
    ];
    setFaceReducedDetail(true);
    try {
      const batches = equipmentFrameBatches(buildEquipmentInstances(input), shown);
      expect(batches.markerBands.get("dashed-port-row-band")).toHaveLength(1);
      expect(batches.labels.map((l) => l.text)).toContain("VSW");
    } finally {
      setFaceReducedDetail(false);
    }
  });
});

// ---- Hall-polish task 14.2: gauges, Color_By faces, and the size laws -------------------------

/** `input` with the fields of `key`'s entity extended by `fields`. */
function withFields(
  input: EquipmentInstanceInput,
  key: EntityKey,
  fields: FieldValues,
): EquipmentInstanceInput {
  const entity = input.state.entities.get(key);
  if (entity !== undefined) {
    input.state.entities.set(key, { ...entity, fields: { ...entity.fields, ...fields } });
  }
  return input;
}

const axisOf = (q: QuadInstance, axis: 0 | 1): number =>
  Math.hypot(
    q.matrix[axis * 4] as number,
    q.matrix[axis * 4 + 1] as number,
    q.matrix[axis * 4 + 2] as number,
  );

const FRONTS: FaceIndicator[] = [host, vm, sw].map((entityKey) => ({
  entityKey,
  face: "front",
  statusLed: true,
  vmMarker: true,
}));

/** A view `distance` metres straight out from the centre of the VM_Server's front plate. */
function viewAt(distance: number): SizeLawView {
  const m = buildEquipmentInstances(hall()).get(vm)?.front.plate.matrix;
  if (m === undefined) throw new Error("no VM_Server plate");
  // Column 2 of a face quad is the face normal, pointing out of the face.
  const eye = vec3(m[12] + m[8] * distance, m[13] + m[9] * distance, m[14] + m[10] * distance);
  return { eye, projection: REFERENCE_PROJECTION };
}

const distanceTo = (view: SizeLawView, p: { x: number; y: number; z: number }): number =>
  Math.hypot(p.x - view.eye.x, p.y - view.eye.y, p.z - view.eye.z);

describe("Quantity_Gauges (task 14.2)", () => {
  it("lays out the gauges of the gauge area on the front, with pips, fills, and question marks", () => {
    const input = withFields(hall(), vm, { vcpuCount: 4 });
    const instance = buildEquipmentInstances(input).get(vm);
    const gauges = instance?.front.gauges ?? [];
    expect(gauges.map((g) => g.field)).toEqual(
      (VM_SERVER_APPEARANCE.gauges ?? []).map((g) => g.field),
    );
    // The gauge area is on the front only.
    expect(instance?.rear.gauges).toBeUndefined();
    // 4 vCPUs light 3 of 8 pips, inside an outline of four bars.
    const vcpu = gauges[0];
    expect(vcpu?.questionMark).toBeUndefined();
    expect(vcpu?.quads.slice(0, 4).every((q) => q.color === GAUGE_COLOUR)).toBe(true);
    const pips = vcpu?.quads.slice(4) ?? [];
    expect(pips.map((q) => q.color)).toEqual([
      ...Array(3).fill(GAUGE_COLOUR),
      ...Array(5).fill(GAUGE_PIP_OFF_COLOUR),
    ]);
    // The memory gauge has no value: an empty outline with a question mark.
    const memory = gauges[1];
    expect(memory?.quads).toHaveLength(4);
    expect(memory?.questionMark?.text).toBe("?");
    // The frame batches draw them with the face, and no gauge for a face not drawn.
    const instances = buildEquipmentInstances(input);
    const batches = equipmentFrameBatches(instances, FRONTS);
    const fronts = [host, vm].flatMap((key) => instances.get(key)?.front.gauges ?? []);
    expect(batches.gauges).toEqual(fronts.flatMap((g) => g.quads));
    expect(batches.gaugeLabels).toEqual(
      fronts.flatMap((g) => (g.questionMark === undefined ? [] : [g.questionMark])),
    );
    const hidden = FRONTS.map((f) => ({ ...f, statusLed: false }));
    expect(equipmentFrameBatches(instances, hidden).gauges).toEqual([]);
  });
});

// hall-polish task 32.9: the activity gauges with their feature and staleness (Req 26.17, 26.18).
describe("activity gauges (hall-polish task 32.6)", () => {
  const ACTIVITY = VM_ACTIVITY_FEATURE as FeatureId;
  const ACTIVITY_DECLARATIONS: ExtensionDeclarationPublic[] = DECLARATIONS.map((decl) =>
    decl.name === "Compute"
      ? {
          ...decl,
          entityKinds: [
            {
              name: COMPUTE_KINDS.vm,
              fields: [
                { name: COMPUTE_GAUGE_FIELDS.cpuUtilization, label: "CPU", feature: ACTIVITY },
                {
                  name: COMPUTE_GAUGE_FIELDS.memoryUtilization,
                  label: "Memory",
                  feature: ACTIVITY,
                },
              ],
              features: [ACTIVITY],
            },
          ],
        }
      : decl,
  );
  const activityHall = (capabilitySet: FeatureId[], activityStale: boolean) => {
    const input = withFields(hall(), vm, {
      vcpuCount: 4,
      memoryBytes: 8 * 2 ** 30,
      cpuUtilization: 55,
      memoryUtilization: 40,
    });
    input.state.capabilitySet = capabilitySet;
    return { ...input, declarations: ACTIVITY_DECLARATIONS, activityStale };
  };
  const activityFields: string[] = [
    COMPUTE_GAUGE_FIELDS.cpuUtilization,
    COMPUTE_GAUGE_FIELDS.memoryUtilization,
  ];

  it("leaves out the activity gauges where the Capability_Set lacks their feature", () => {
    const fields = (caps: FeatureId[]) =>
      (buildEquipmentInstances(activityHall(caps, false)).get(vm)?.front.gauges ?? []).map(
        (g) => g.field,
      );
    const all = (VM_SERVER_APPEARANCE.gauges ?? []).map((g) => g.field);
    expect(fields([])).toEqual(all.filter((field) => !activityFields.includes(field)));
    expect(fields([ACTIVITY])).toEqual(all);
  });

  it("draws only the activity gauges as empty outlines with a question mark while stale", () => {
    const gaugesOf = (stale: boolean) =>
      buildEquipmentInstances(activityHall([ACTIVITY], stale)).get(vm)?.front.gauges ?? [];
    for (const gauge of gaugesOf(false)) expect(gauge.questionMark, gauge.field).toBeUndefined();
    for (const gauge of gaugesOf(true)) {
      if (activityFields.includes(gauge.field)) {
        expect(gauge.questionMark?.text, gauge.field).toBe("?");
        expect(gauge.quads, gauge.field).toHaveLength(4);
      } else {
        expect(gauge.questionMark, gauge.field).toBeUndefined();
      }
    }
  });
});

describe("colorByFaces (task 14.2)", () => {
  const hostCpu = COMPUTE_COLOR_BY_MODES.find((m) => m.id === "host-cpu");
  if (hostCpu === undefined) throw new Error("host-cpu mode missing");

  it("leaves the input unchanged for None", () => {
    expect(colorByFaces({ kind: "none" }, hall())).toEqual({});
  });

  it("colours the plates of the mode's items and keeps the Status_LEDs in their Health_State colour", () => {
    const base = withFields(hall({ [host]: "Degraded" }), host, { cpuUtilization: 55 });
    const plain = buildEquipmentInstances(base);
    const coloured = buildEquipmentInstances({
      ...base,
      ...colorByFaces(
        { kind: "quantity", id: hostCpu.id, mode: hostCpu, extension: "Compute" },
        base,
      ),
    });
    const hostFace = coloured.get(host)?.front;
    expect(hostFace?.plate.color).toBe(stepPalette(11)[5]);
    expect(hostFace?.led.color).toBe(HEALTH_COLOURS.Degraded);
    expect(hostFace?.icon.color).toBe(HEALTH_COLOURS.Degraded);
    // The VM_Server is not in the mode: it keeps its unit shade and gets no backing.
    expect(coloured.get(vm)?.front.plate.color).toBe(plain.get(vm)?.front.plate.color);
    expect(coloured.get(vm)?.front.labelBacking).toBeUndefined();
    // Only the gauge of the mode's field is marked for the 2-pixel outline.
    expect(hostFace?.gauges?.map((g) => [g.field, g.colorBy])).toEqual([
      ["cpuUtilization", true],
      ["memoryUtilization", false],
    ]);
  });
});

describe("size laws in equipmentFrameBatches (task 14.2, decisions item 3)", () => {
  it("draws a near face exactly as built", () => {
    const instances = buildEquipmentInstances(hall({ [vm]: "Critical" }, null));
    const plain = equipmentFrameBatches(instances, FRONTS);
    const near = equipmentFrameBatches(instances, FRONTS, viewAt(0.4));
    for (const key of ["leds", "blinkingLeds", "bezels", "labels", "gauges"] as const) {
      expect(near[key].length).toBe(plain[key].length);
      near[key].forEach((x, i) => {
        expect(x).toBe(plain[key][i]);
      });
    }
    expect(near.icons).toEqual(plain.icons);
  });

  it("keeps the Status_LEDs and VM_Marker at 2 px and leaves out labels and icons far away", () => {
    const instances = buildEquipmentInstances(hall({ [vm]: "Critical" }));
    const far = viewAt(40);
    const batches = equipmentFrameBatches(instances, FRONTS, far);
    const leds = [...batches.leds, ...batches.blinkingLeds];
    expect(leds).toHaveLength(3);
    const bands = [...batches.markerBands.values()].flat();
    expect(bands).toHaveLength(1);
    for (const q of [...leds, ...bands]) {
      const d = distanceTo(far, { x: q.matrix[12], y: q.matrix[13], z: q.matrix[14] });
      for (const axis of [0, 1] as const) {
        expect(screenPixels(axisOf(q, axis), d, REFERENCE_PROJECTION)).toBeGreaterThanOrEqual(
          2 - 1e-9,
        );
      }
    }
    // Under 4 px of Equipment height the icon is left out, and every face text too.
    const plate = instances.get(host)?.front.plate as QuadInstance;
    expect(screenPixels(equipmentHeightOfPlate(plate), 40, REFERENCE_PROJECTION)).toBeLessThan(4);
    expect(batches.icons.flat()).toEqual([]);
    expect(batches.labels).toEqual([]);
    expect(batches.gaugeLabels).toEqual([]);
  });

  it("draws the icon as tall as the Equipment item from 4 to 6 px, clear of the Status_LED", () => {
    const instances = buildEquipmentInstances(hall());
    const plate = instances.get(host)?.front.plate as QuadInstance;
    const height = equipmentHeightOfPlate(plate);
    // The distance at which the Equipment item is 5 px tall.
    const distance = (height * screenPixels(1, 1, REFERENCE_PROJECTION)) / 5;
    const batches = equipmentFrameBatches(instances, FRONTS.slice(0, 1), viewAt(distance));
    const icon = batches.icons.flat()[0] as QuadInstance;
    const led = batches.leds[0] as QuadInstance;
    expect(axisOf(icon, 1)).toBeCloseTo(height, 9);
    const apart = Math.hypot(
      icon.matrix[12] - led.matrix[12],
      icon.matrix[13] - led.matrix[13],
      icon.matrix[14] - led.matrix[14],
    );
    expect(apart).toBeGreaterThanOrEqual(axisOf(led, 0) / 2 + axisOf(icon, 0) / 2);
  });

  it("fades a label from 7 to 4 px by blending it into the surface behind it", () => {
    const instances = buildEquipmentInstances(hall());
    const label = instances.get(sw)?.front.labels[0] as TextLabel;
    // The distance at which the label's em is 5.5 px tall.
    const distance = (label.height * screenPixels(1, 1, REFERENCE_PROJECTION)) / 5.5;
    const view = viewAt(distance);
    const batches = equipmentFrameBatches(instances, FRONTS.slice(2), view);
    const drawn = batches.labels.find((l) => l.text === label.text);
    const opacity = labelOpacityAt(
      label.height,
      Math.hypot(
        label.frame.center.x - view.eye.x,
        label.frame.center.y - view.eye.y,
        label.frame.center.z - view.eye.z,
      ),
      REFERENCE_PROJECTION,
    );
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
    const under = instances.get(sw)?.front.plate.color as string;
    expect(drawn?.color).toBe(overColour(label.color, under, opacity as number));
  });

  it("widens the outline of the active quantity mode's gauge to 2 px", () => {
    const hostCpu = COMPUTE_COLOR_BY_MODES.find((m) => m.id === "host-cpu");
    if (hostCpu === undefined) throw new Error("host-cpu mode missing");
    const base = hall();
    const instances = buildEquipmentInstances({
      ...base,
      ...colorByFaces({ kind: "quantity", id: hostCpu.id, mode: hostCpu, extension: "C" }, base),
    });
    // Near enough that 2 px is less than half the gauge row, so the outline keeps an inside.
    const view = viewAt(1.2);
    const [cpu, memory] = instances.get(host)?.front.gauges ?? [];
    if (cpu === undefined) throw new Error("no CPU gauge");
    const distance = distanceTo(view, cpu.face.center);
    expect(screenPixels(GAUGE_OUTLINE_WIDTH, distance, REFERENCE_PROJECTION)).toBeLessThan(2);
    const batches = equipmentFrameBatches(instances, FRONTS.slice(0, 1), view);
    // The top bar of each outline: the CPU gauge's is widened, the memory gauge's is not.
    const cpuTop = batches.gauges[0] as QuadInstance;
    const memoryTop = batches.gauges[cpu.quads.length] as QuadInstance;
    expect(screenPixels(axisOf(cpuTop, 1), distance, REFERENCE_PROJECTION)).toBeGreaterThanOrEqual(
      2 - 1e-9,
    );
    expect(memoryTop).toBe(memory?.quads[0]);
  });
});
