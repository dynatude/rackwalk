import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  ItemKey,
  KindName,
  WireComponent,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHall } from "../../test/support/fixed-hall.js";
import { componentPosition } from "../geometry/component-position.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import { buildAppearanceRegistry, EMPTY_APPEARANCE_REGISTRY } from "./appearances.js";
import {
  buildComponentInstances,
  COMPONENT_LABEL_HEIGHT,
  type ComponentInstanceContext,
  componentArrays,
  componentInstance,
  fieldValueText,
  markerShapeKey,
  PLAIN_MARKER_SHAPE,
} from "./component-instances.js";
import { HEALTH_ICON, HEALTH_ICON_INDEX, HEALTH_ICON_SHAPE } from "./health-icons.js";

const host = "c1:host-1" as EntityKey;
const portA = "c1:port-a" as ComponentKey;
const portB = "c1:port-b" as ComponentKey;
const portRear = "c1:port-r" as ComponentKey;

const DECLS: ExtensionDeclarationPublic[] = [
  {
    name: "net",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [
      {
        name: "Port" as KindName,
        panelFace: "front",
        countsTowardEquipment: true,
        appearanceId: "port",
        fields: [
          { name: "speed", label: "Speed", forDisplay: true },
          { name: "serial", label: "Serial" },
          { name: "vlans", label: "VLANs", forDisplay: true },
        ],
        features: [],
      },
    ],
    linkKinds: [],
    associationKinds: [],
    viewLayer: "Network",
    operations: [],
  },
];

const REGISTRY = buildAppearanceRegistry([
  { extension: "net", appearances: { component: [{ id: "port", markerStyle: "rj45" }] } },
]).registry;

const WITH_APPEARANCE: ComponentInstanceContext = { declarations: DECLS, registry: REGISTRY };
const PLAIN: ComponentInstanceContext = {
  declarations: DECLS,
  registry: EMPTY_APPEARANCE_REGISTRY,
};

function port(key: ComponentKey, face: "front" | "rear", fields = {}): WireComponent {
  return { ...fixedComponent(key, host, face), fields };
}

function hall() {
  const built = fixedHall(
    [
      {
        id: "row-1",
        racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [[host, 10, 1]] }],
      },
    ],
    {
      components: [
        port(portA, "front", { speed: 10, serial: "X", vlans: [1, 2] }),
        port(portB, "front"),
        port(portRear, "rear"),
      ],
    },
  );
  return built;
}

function setHealth(
  state: ReturnType<typeof hall>["state"],
  key: ItemKey,
  entry: HealthEntry,
): void {
  state.health.items[key] = entry;
}

const CRITICAL: HealthEntry = { state: "Critical", reason: { inputs: [] } };

describe("componentInstance", () => {
  it("sits on the Component's position on the face its Panel_Face names", () => {
    const { state, geometry } = hall();
    const front = componentInstance(state, geometry, portA, WITH_APPEARANCE);
    const rear = componentInstance(state, geometry, portRear, WITH_APPEARANCE);
    expect(front?.center).toEqual(componentPosition(geometry, state, portA));
    expect(rear?.center).toEqual(componentPosition(geometry, state, portRear));
    expect(front?.normal).toEqual(geometry.equipment.get(host)?.frontFace.normal);
    expect(rear?.normal).toEqual(geometry.equipment.get(host)?.rearFace.normal);
    expect(front?.panelFace).toBe("front");
    expect(front?.size).toBeGreaterThan(0);
  });

  it("shows the Health_State colour and icon, Unknown without an entry", () => {
    const { state, geometry } = hall();
    setHealth(state, portA, CRITICAL);
    const a = componentInstance(state, geometry, portA, WITH_APPEARANCE);
    const b = componentInstance(state, geometry, portB, WITH_APPEARANCE);
    expect(a).toMatchObject({ health: "Critical", colour: HEALTH_COLOURS.Critical, icon: "cross" });
    expect(b).toMatchObject({ health: "Unknown", colour: HEALTH_COLOURS.Unknown, icon: "diamond" });
  });

  it("uses the icon shapes beside the Status_LEDs (Req 3.18)", () => {
    const { state, geometry } = hall();
    setHealth(state, portA, CRITICAL);
    const a = componentInstance(state, geometry, portA, WITH_APPEARANCE);
    expect(a?.icon).toBe(HEALTH_ICON_SHAPE.Critical);
    expect(HEALTH_ICON_INDEX[a?.icon ?? "circle"]).toBe(HEALTH_ICON.Critical);
  });

  it("draws the registered appearance with a label of the display fields", () => {
    const { state, geometry } = hall();
    const a = componentInstance(state, geometry, portA, WITH_APPEARANCE);
    expect(a?.appearance.source).toBe("appearance");
    expect(a?.shapeKey).toBe(markerShapeKey("rj45"));
    expect(a?.label?.text).toBe("Speed: 10 \u00b7 VLANs: 1, 2");
    expect(a?.label?.height).toBe(COMPONENT_LABEL_HEIGHT);
    const b = componentInstance(state, geometry, portB, WITH_APPEARANCE);
    expect(b?.label?.text).toBe("Speed: not reported \u00b7 VLANs: not reported");
  });

  it("draws a plain marker labelled with the Component_Kind name without an appearance", () => {
    const { state, geometry } = hall();
    const a = componentInstance(state, geometry, portA, PLAIN);
    expect(a?.appearance.source).toBe("plain");
    expect(a?.shapeKey).toBe(PLAIN_MARKER_SHAPE);
    expect(a?.label?.text).toBe("Port \u00b7 Speed: 10 \u00b7 VLANs: 1, 2");
  });

  it("has no instance for a Component whose entity has no Equipment", () => {
    const { state, geometry } = hall();
    geometry.equipment.delete(host);
    expect(componentInstance(state, geometry, portA, WITH_APPEARANCE)).toBeUndefined();
  });

  it("writes field values as text", () => {
    expect(fieldValueText(true)).toBe("yes");
    expect(fieldValueText(false)).toBe("no");
    expect(fieldValueText(["a", 2])).toBe("a, 2");
    expect(fieldValueText(undefined)).toBe("not reported");
  });
});

describe("buildComponentInstances", () => {
  it("holds one instance per drawn Component, in the given order", () => {
    const { state, geometry } = hall();
    const set = buildComponentInstances(state, geometry, [portB, portA, portB], WITH_APPEARANCE);
    expect(set.instances.map((i) => i.key)).toEqual([portB, portA]);
  });

  it("rebuilds only the named instances and those whose records changed", () => {
    const { state, geometry } = hall();
    const keys = [portA, portB, portRear];
    const first = buildComponentInstances(state, geometry, keys, WITH_APPEARANCE);
    const same = buildComponentInstances(state, geometry, keys, WITH_APPEARANCE, first);
    expect(same.instances).toEqual(first.instances);
    same.instances.forEach((instance, i) => {
      expect(instance).toBe(first.instances[i]);
    });

    const named = buildComponentInstances(
      state,
      geometry,
      keys,
      WITH_APPEARANCE,
      first,
      new Set<ItemKey>([portA]),
    );
    expect(named.byKey.get(portA)).not.toBe(first.byKey.get(portA));
    expect(named.byKey.get(portB)).toBe(first.byKey.get(portB));
    expect(named.byKey.get(portRear)).toBe(first.byKey.get(portRear));

    setHealth(state, portB, CRITICAL);
    const healthChanged = buildComponentInstances(state, geometry, keys, WITH_APPEARANCE, named);
    expect(healthChanged.byKey.get(portB)?.health).toBe("Critical");
    expect(healthChanged.byKey.get(portA)).toBe(named.byKey.get(portA));

    const byEntity = buildComponentInstances(
      state,
      geometry,
      keys,
      WITH_APPEARANCE,
      healthChanged,
      new Set<ItemKey>([host]),
    );
    for (const key of keys) {
      expect(byEntity.byKey.get(key)).not.toBe(healthChanged.byKey.get(key));
    }
  });

  it("drops a named Component that the state no longer holds and keeps the others", () => {
    const { state, geometry } = hall();
    const keys = [portA, portB];
    const first = buildComponentInstances(state, geometry, keys, WITH_APPEARANCE);
    state.components.delete(portB);
    const next = buildComponentInstances(
      state,
      geometry,
      keys,
      WITH_APPEARANCE,
      first,
      new Set<ItemKey>([portB]),
    );
    expect(next.instances.map((i) => i.key)).toEqual([portA]);
    expect(next.byKey.get(portA)).toBe(first.byKey.get(portA));
  });

  it("builds every instance anew in another context", () => {
    const { state, geometry } = hall();
    const first = buildComponentInstances(state, geometry, [portA], WITH_APPEARANCE);
    const plain = buildComponentInstances(state, geometry, [portA], PLAIN, first);
    expect(plain.byKey.get(portA)?.shapeKey).toBe(PLAIN_MARKER_SHAPE);
  });
});

describe("componentArrays", () => {
  it("writes each instance's Health_State colour in linear RGB", () => {
    const { state, geometry } = hall();
    setHealth(state, portA, CRITICAL);
    const set = buildComponentInstances(state, geometry, [portA, portB], WITH_APPEARANCE);
    const colors = Array.from(componentArrays(set.instances).groups[0]?.colors ?? []);
    const expected = [
      ...srgbHexToLinear(HEALTH_COLOURS.Critical),
      ...srgbHexToLinear(HEALTH_COLOURS.Unknown),
    ].map((c) => Math.fround(c));
    expect(colors).toEqual(expected);
  });

  it("groups the instances by shape with one entry per instance", () => {
    const { state, geometry } = hall();
    setHealth(state, portA, CRITICAL);
    const set = buildComponentInstances(state, geometry, [portA, portB], WITH_APPEARANCE);
    const { groups, labels } = componentArrays(set.instances);
    expect(groups).toHaveLength(1);
    const [group] = groups;
    expect(group?.count).toBe(2);
    expect(group?.keys).toEqual([portA, portB]);
    expect(group?.markerMatrices).toHaveLength(32);
    expect(group?.iconMatrices).toHaveLength(32);
    expect(Array.from(group?.icons ?? [])).toEqual([HEALTH_ICON.Critical, HEALTH_ICON.Unknown]);
    const center = set.instances[0]?.center;
    expect(Array.from(group?.centers.subarray(0, 3) ?? [])).toEqual([
      Math.fround(center?.x ?? Number.NaN),
      Math.fround(center?.y ?? Number.NaN),
      Math.fround(center?.z ?? Number.NaN),
    ]);
    // The translation column of the marker matrix is the Component position.
    expect(group?.markerMatrices[12]).toBeCloseTo(center?.x ?? Number.NaN, 6);
    expect(labels).toHaveLength(2);

    const mixed = buildComponentInstances(state, geometry, [portA], PLAIN);
    const both = componentArrays([...set.instances, ...mixed.instances]);
    expect(both.groups.map((g) => g.shapeKey)).toEqual([
      markerShapeKey("rj45"),
      PLAIN_MARKER_SHAPE,
    ]);
  });
});
