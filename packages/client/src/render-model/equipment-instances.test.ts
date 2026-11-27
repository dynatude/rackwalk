import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type HealthState,
  type KindName,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART, VM_MARKER } from "../extensions/compute/appearances.js";
import { placeHall } from "../geometry/place-hall.js";
import { vec3 } from "../geometry/vec.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { buildAppearanceRegistry, EMPTY_APPEARANCE_REGISTRY } from "./appearances.js";
import { type FaceIndicator, faceIndicators } from "./draw-set.js";
import {
  buildEquipmentInstances,
  CRITICAL_BLINK_PERIOD_MS,
  criticalLedLit,
  type EquipmentInstanceInput,
  equipmentFrameBatches,
  PLAIN_FACE_STYLE,
  POWER_SYMBOL,
  rebuildEquipmentInstances,
  sameFaceIndicators,
  UNKNOWN_POWER_TEXT,
} from "./equipment-instances.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPE, HEALTH_ICON_SHAPES } from "./health-icons.js";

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

const FRONT_OF_RACK = cameraAt(vec3(1.5, 1.6, 0.2), 0);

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
  });

  it("draws nothing for faces that are not shown", () => {
    const instances = buildEquipmentInstances(hall());
    const hidden = indicators.map((f) => ({ ...f, statusLed: false, vmMarker: false }));
    const batches = equipmentFrameBatches(instances, hidden);
    expect(batches.leds).toEqual([]);
    expect(batches.plates.size).toBe(0);
    expect(batches.labels).toEqual([]);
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
