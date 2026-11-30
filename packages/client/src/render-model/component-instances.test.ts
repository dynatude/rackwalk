import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  FieldValues,
  HealthEntry,
  ItemKey,
  KindName,
  WireComponent,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHall } from "../../test/support/fixed-hall.js";
import { COMPONENT_FACE_OFFSET, componentPosition } from "../geometry/component-position.js";
import { INDICATOR_OFFSET, PLATE_OFFSET, TEXT_OFFSET } from "../geometry/face-layout.js";
import { dot3, sub3 } from "../geometry/vec.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import {
  buildAppearanceRegistry,
  EMPTY_APPEARANCE_REGISTRY,
  type StateCue,
} from "./appearances.js";
import {
  buildComponentInstances,
  COMPONENT_LABEL_HEIGHT,
  type ComponentInstanceContext,
  CUE_UNKNOWN_VALUE,
  CUED_GLYPH_OFFSET_SHARE,
  componentArrays,
  componentInstance,
  cueSymbolOf,
  fieldValueText,
  LABEL_FACE_OFFSET,
  LABEL_SIDE_GAP,
  labelBox,
  MAX_MARKER_SIZE,
  markerShapeKey,
  markerSize,
  PLAIN_MARKER_SHAPE,
} from "./component-instances.js";
import {
  HEALTH_ICON,
  HEALTH_ICON_GLSL,
  HEALTH_ICON_INDEX,
  HEALTH_ICON_SHAPE,
  HEALTH_ICON_SHAPES,
  type HealthIconShape,
} from "./health-icons.js";
import {
  CUE_SYMBOL_INDEX,
  CUE_SYMBOLS,
  type CuePoint,
  type CueSymbol,
  cueGlyphDistance,
} from "./state-cues.js";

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

// ---- State cues (network-topology design choice 12; Requirement 10, criteria 4 and 5) ---------

/** A test cue in the form of the network-port link light: one symbol per value and for Unknown. */
const LINK_CUE: StateCue = {
  field: "linkState",
  symbols: { Up: "chevron-up", Down: "chevron-down", [CUE_UNKNOWN_VALUE]: "dash" },
};

const CUED: ComponentInstanceContext = {
  declarations: DECLS,
  registry: buildAppearanceRegistry([
    {
      extension: "net",
      appearances: { component: [{ id: "port", markerStyle: "rj45", stateCue: LINK_CUE }] },
    },
  ]).registry,
};

/** A hall whose Host holds one front Component per entry, with the entry's field values. */
function cuedHall(components: ReadonlyArray<readonly [ComponentKey, FieldValues]>) {
  return fixedHall(
    [
      {
        id: "row-1",
        racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [[host, 10, 1]] }],
      },
    ],
    { components: components.map(([key, fields]) => port(key, "front", fields)) },
  );
}

describe("state cue", () => {
  it("shows the cue symbol of each value of the cue's field (Req 10.4, 10.5)", () => {
    const cases = Object.entries(LINK_CUE.symbols).map(
      ([value, symbol]) => [`c1:cue-${value}` as ComponentKey, value, symbol] as const,
    );
    const { state, geometry } = cuedHall(cases.map(([key, value]) => [key, { linkState: value }]));
    for (const [key, , symbol] of cases) {
      expect(componentInstance(state, geometry, key, CUED)?.cue).toBe(symbol);
    }
    expect(cueSymbolOf(LINK_CUE, { linkState: "Down" })).toBe("chevron-down");
  });

  it("shows the Unknown symbol where the Component reports no value of the field", () => {
    const { state, geometry } = cuedHall([
      [portA, {}],
      [portB, { linkState: "Testing" }],
    ]);
    expect(componentInstance(state, geometry, portA, CUED)?.cue).toBe("dash");
    expect(componentInstance(state, geometry, portB, CUED)?.cue).toBe("dash");
    expect(cueSymbolOf(LINK_CUE, { speed: 10 })).toBe("dash");
  });

  it("has no cue without a stateCue, on a plain marker, or without a symbol to show", () => {
    const { state, geometry } = cuedHall([[portA, { linkState: "Up" }]]);
    expect(componentInstance(state, geometry, portA, WITH_APPEARANCE)?.cue).toBeUndefined();
    expect(componentInstance(state, geometry, portA, PLAIN)?.cue).toBeUndefined();
    expect(cueSymbolOf(undefined, { linkState: "Up" })).toBeUndefined();
    const noUnknown: StateCue = { field: "linkState", symbols: { Up: "chevron-up" } };
    expect(cueSymbolOf(noUnknown, {})).toBeUndefined();
    expect(cueSymbolOf(noUnknown, { linkState: "Up" })).toBe("chevron-up");
  });

  it("rebuilds the instance with the new symbol after the value changes", () => {
    const { state, geometry } = cuedHall([
      [portA, { linkState: "Up" }],
      [portB, { linkState: "Up" }],
    ]);
    const keys = [portA, portB];
    const first = buildComponentInstances(state, geometry, keys, CUED);
    expect(first.byKey.get(portA)?.cue).toBe("chevron-up");

    // The reducer replaces the record whole, so the rebuild needs no change set.
    const old = state.components.get(portA);
    if (old === undefined) throw new Error("portA is missing");
    state.components.set(portA, { ...old, fields: { linkState: "Down" } });
    const down = buildComponentInstances(state, geometry, keys, CUED, first);
    expect(down.byKey.get(portA)?.cue).toBe("chevron-down");
    expect(down.byKey.get(portB)).toBe(first.byKey.get(portB));

    // A value that is no longer reported shows the Unknown symbol.
    state.components.set(portA, { ...old, fields: {} });
    const absent = buildComponentInstances(
      state,
      geometry,
      keys,
      CUED,
      down,
      new Set<ItemKey>([portA]),
    );
    expect(absent.byKey.get(portA)?.cue).toBe("dash");
  });

  it("writes the glyph of each cued instance beside its Health_State icon", () => {
    const { state, geometry } = cuedHall([
      [portA, { linkState: "Up" }],
      [portB, { linkState: "Down" }],
    ]);
    const cued = buildComponentInstances(state, geometry, [portA, portB], CUED).instances;
    const plain = buildComponentInstances(state, geometry, [portA], PLAIN).instances;
    const { groups, cues } = componentArrays([...cued, ...plain]);
    expect(cues.count).toBe(2);
    expect(cues.keys).toEqual([portA, portB]);
    expect(Array.from(cues.glyphs)).toEqual([
      CUE_SYMBOL_INDEX["chevron-up"],
      CUE_SYMBOL_INDEX["chevron-down"],
    ]);

    // Along the face's `right`, the glyph sits right of the marker centre and the icon left of it.
    const [a] = cued;
    const group = groups.find((g) => g.shapeKey === markerShapeKey("rj45"));
    if (a === undefined || group === undefined) throw new Error("no cued instance");
    const along = (m: Float32Array) =>
      (m[12] as number) * a.right.x + (m[13] as number) * a.right.y + (m[14] as number) * a.right.z;
    const centre = a.center.x * a.right.x + a.center.y * a.right.y + a.center.z * a.right.z;
    const offset = a.size * CUED_GLYPH_OFFSET_SHARE;
    expect(along(cues.matrices.subarray(0, 16)) - centre).toBeCloseTo(offset, 5);
    expect(along(group.iconMatrices.subarray(0, 16)) - centre).toBeCloseTo(-offset, 5);
  });
});

// ---- Cue glyphs against the Health_State icon shapes -------------------------------------------

/**
 * `healthIconDistance` of `HEALTH_ICON_GLSL` on the CPU: the signed distance from `p`, in the
 * square from -1 to 1, to the icon shape, negative inside. The test below ties its constants to
 * the shader source.
 */
function healthIconDistance([x, y]: CuePoint, shape: HealthIconShape): number {
  const c = Math.SQRT1_2;
  const box = (px: number, py: number, bx: number, by: number) => {
    const qx = Math.abs(px) - bx;
    const qy = Math.abs(py) - by;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
  };
  switch (shape) {
    case "circle":
      return Math.hypot(x, y) - 0.8;
    case "triangle": {
      const k = Math.sqrt(3);
      const r = 0.85;
      let px = Math.abs(x) - r;
      let py = y + 0.245 + r / k;
      if (px + k * py > 0) [px, py] = [(px - k * py) / 2, (-k * px - py) / 2];
      px -= Math.min(0, Math.max(-2 * r, px));
      return -Math.hypot(px, py) * Math.sign(py);
    }
    case "cross": {
      const rx = (x + y) * c;
      const ry = (y - x) * c;
      return Math.min(box(rx, ry, 0.9, 0.22), box(rx, ry, 0.22, 0.9));
    }
    case "diamond":
      return (Math.abs(x) + Math.abs(y) - 0.85) * c;
  }
}

/** The samples of the glyph square on which the shapes are compared. */
const GRID = 161;
const SAMPLES: CuePoint[] = Array.from({ length: GRID * GRID }, (_, i) => [
  -1 + (2 * ((i % GRID) + 0.5)) / GRID,
  -1 + (2 * (Math.floor(i / GRID) + 0.5)) / GRID,
]);

function mask(inside: (p: CuePoint) => boolean): boolean[] {
  return SAMPLES.map(inside);
}

/** The share of the union of two shapes that only one of them covers: 0 for equal shapes. */
function shapeDifference(a: readonly boolean[], b: readonly boolean[]): number {
  let either = 0;
  let one = 0;
  a.forEach((inA, i) => {
    const inB = b[i] === true;
    if (inA || inB) either += 1;
    if (inA !== inB) one += 1;
  });
  return either === 0 ? 0 : one / either;
}

/** The least shape difference that counts as a different shape. */
const MIN_SHAPE_DIFFERENCE = 0.3;

const CUE_MASKS = new Map<CueSymbol, boolean[]>(
  CUE_SYMBOLS.map((symbol) => [symbol, mask((p) => cueGlyphDistance(p, symbol) < 0)]),
);
const ICON_MASKS = new Map<HealthIconShape, boolean[]>(
  HEALTH_ICON_SHAPES.map((shape) => [shape, mask((p) => healthIconDistance(p, shape) < 0)]),
);

describe("cue glyphs", () => {
  it("mirror the Health_State icon constants of the shader", () => {
    expect(HEALTH_ICON_GLSL).toContain("return length(p) - 0.8;");
    expect(HEALTH_ICON_GLSL).toContain("healthIconTriangle(p + vec2(0.0, 0.245), 0.85)");
    expect(HEALTH_ICON_GLSL).toContain("healthIconBox(r, vec2(0.9, 0.22))");
    expect(HEALTH_ICON_GLSL).toContain("healthIconBox(r, vec2(0.22, 0.9))");
    expect(HEALTH_ICON_GLSL).toContain("(abs(p.x) + abs(p.y) - 0.85) * 0.70710678");
  });

  it("each cover part of the glyph square", () => {
    for (const [symbol, cue] of CUE_MASKS) {
      const share = cue.filter(Boolean).length / SAMPLES.length;
      expect(share, symbol).toBeGreaterThan(0.05);
      expect(share, symbol).toBeLessThan(0.9);
    }
  });

  it("differ in shape from every Health_State icon shape (Req 10.4, 10.5)", () => {
    for (const [symbol, cue] of CUE_MASKS) {
      for (const [shape, icon] of ICON_MASKS) {
        expect(shapeDifference(cue, icon), `${symbol} against ${shape}`).toBeGreaterThan(
          MIN_SHAPE_DIFFERENCE,
        );
      }
    }
  });

  it("differ in shape from each other, so each value of a cue has a distinct symbol", () => {
    for (const [a, maskA] of CUE_MASKS) {
      for (const [b, maskB] of CUE_MASKS) {
        if (a === b) continue;
        expect(shapeDifference(maskA, maskB), `${a} against ${b}`).toBeGreaterThan(
          MIN_SHAPE_DIFFERENCE,
        );
      }
    }
  });
});

describe("Component labels in front of the plate, in their label box", () => {
  const CELL = { columns: 1, rows: 1, column: 0, row: 0 };

  it("stands between the face text and the Component position", () => {
    expect(PLATE_OFFSET).toBeLessThan(INDICATOR_OFFSET);
    expect(INDICATOR_OFFSET).toBeLessThan(TEXT_OFFSET);
    expect(TEXT_OFFSET).toBeLessThan(LABEL_FACE_OFFSET);
    expect(LABEL_FACE_OFFSET).toBeLessThanOrEqual(COMPONENT_FACE_OFFSET);
    const { state, geometry } = hall();
    const instance = componentInstance(state, geometry, portA, WITH_APPEARANCE);
    const label = instance?.label;
    expect(label).toBeDefined();
    if (instance === undefined || label === undefined) return;
    const face = geometry.equipment.get(host)?.frontFace;
    if (face === undefined) throw new Error("no front face");
    const d = sub3(label.frame.center, face.center);
    expect(dot3(d, face.normal)).toBeCloseTo(LABEL_FACE_OFFSET, 12);
  });

  it("anchors a 1U label at -13.5 mm, in a box from -8 to -20 mm", () => {
    const area = { u0: -0.1, u1: 0.1, v0: -0.02, v1: 0.02 };
    const size = markerSize(area, CELL);
    expect(size).toBe(MAX_MARKER_SIZE);
    const box = labelBox(area, CELL, size);
    expect(box.drop).toBeCloseTo(0.0135, 12);
    expect(box.bounds.top).toBeCloseTo(0.0055, 12);
    expect(box.bounds.bottom).toBeCloseTo(-0.0065, 12);
    expect(box.bounds.left).toBeCloseTo(-0.1 + LABEL_SIDE_GAP, 12);
    expect(box.bounds.right).toBeCloseTo(0.1 - LABEL_SIDE_GAP, 12);
  });

  it("moves the anchor to the box's centre in a short cell", () => {
    const area = { u0: -0.05, u1: 0.05, v0: -0.01, v1: 0.01 };
    const size = markerSize(area, CELL);
    const box = labelBox(area, CELL, size);
    // The box runs from -5 mm (marker bottom) to -10 mm (cell bottom).
    expect(box.drop).toBeCloseTo(0.0075, 12);
    expect(box.bounds.top).toBeCloseTo(0.0025, 12);
    expect(box.bounds.bottom).toBeCloseTo(-0.0025, 12);
  });
});
