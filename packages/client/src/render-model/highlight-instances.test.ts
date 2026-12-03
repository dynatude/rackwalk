import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  KindName,
  LinkKey,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { parseHexColour } from "../a11y/contrast.js";
import { componentPosition } from "../geometry/component-position.js";
import { placeHall } from "../geometry/place-hall.js";
import { planeRectLocal, vec3 } from "../geometry/vec.js";
import { type SummaryPick, summaryHighlight } from "../health/summary.js";
import { HEALTH_COLOURS, OUTLINE_RIM } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import { resolveAssociations } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  associationStyle,
  buildHighlights,
  CHANGE_PULSE_STYLE,
  EQUIPMENT_OUTLINE_OFFSET,
  FOCUS_STYLE,
  HIGHLIGHT_COLOURS,
  HIGHLIGHT_MIN_DASH_PIXELS,
  HIGHLIGHT_MIN_LINE_PIXELS,
  HIGHLIGHT_OFFSETS,
  HIGHLIGHT_RIM_GLSL,
  HIGHLIGHT_SEGMENT_STRIDE,
  type HighlightInstance,
  type HighlightStyle,
  HOVER_STYLE,
  highlightCoverage,
  highlightCross,
  highlightHalfPixels,
  highlightInstance,
  highlightPatternCoverage,
  highlightPatternScale,
  highlightSegmentArray,
  highlightShortestUnits,
  LINK_HOLLOW_SHARE,
  OUTLINE_RIM_COLOUR,
  OUTLINE_RIM_PIXELS,
  ownRackEntry,
  patternCode,
  patternLit,
  SELECTED_HEAVY_STYLE,
  SELECTED_STYLE,
  SUMMARY_STYLE,
  seeThroughStyle,
} from "./highlight-instances.js";

const host = "c1:host-1" as EntityKey;
const vm1 = "c1:vm-1" as EntityKey;
const vm2 = "c1:vm-2" as EntityKey;
const portHost = "c1:port-h" as ComponentKey;
const portVm = "c1:port-v" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const HOSTING = "Hosting" as KindName;
const CABLE = "Cable" as KindName;

const DECLS: ExtensionDeclarationPublic[] = [
  {
    name: "compute",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [{ name: HOSTING, features: [] }],
    operations: [],
  },
  {
    name: "net",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [
      {
        name: "Port" as KindName,
        panelFace: "rear",
        countsTowardEquipment: true,
        appearanceId: "port",
        fields: [],
        features: [],
      },
    ],
    linkKinds: [
      { name: CABLE, route: "overhead-trays", appearanceId: "cable", fields: [], features: [] },
    ],
    associationKinds: [],
    viewLayer: "Network",
    operations: [],
  },
];

const NETWORK_ON: ReadonlySet<string> = new Set(["net"]);
const NETWORK_OFF: ReadonlySet<string> = new Set();

function hall() {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 20,
            placements: [
              [host, 1, 1],
              [vm1, 3, 1],
              [vm2, 5, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [fixedComponent(portHost, host, "rear"), fixedComponent(portVm, vm1, "rear")],
      links: [fixedLink(cable, portHost, portVm)],
    },
  );
  response.associations = [
    { associationKind: HOSTING, keys: [vm1, host] },
    { associationKind: HOSTING, keys: [vm2, host] },
  ];
  const state = fromLayoutAndState(response);
  return { state, geometry: placeHall(state.layout) };
}

function highlights(
  selection: Selection,
  layersOn: ReadonlySet<string> = NETWORK_ON,
  pick: SummaryPick | null = null,
) {
  const { state, geometry } = hall();
  const model = buildHighlights({
    state,
    geometry,
    declarations: DECLS,
    layersOn,
    selection,
    associations: resolveAssociations(state, selection, layersOn, DECLS),
    summary: summaryHighlight(state, geometry, pick),
  });
  return { state, geometry, model };
}

const item = (key: ItemKey): Selection => ({ kind: "item", key });
const NONE: Selection = { kind: "none" };

function segments(instance: HighlightInstance | undefined) {
  const s = instance?.segments ?? new Float32Array();
  const out: { start: number[]; pattern: number; hollow: number; cull: number[] }[] = [];
  for (let o = 0; o < s.length; o += HIGHLIGHT_SEGMENT_STRIDE) {
    out.push({
      start: Array.from(s.subarray(o + HIGHLIGHT_OFFSETS.start, o + HIGHLIGHT_OFFSETS.start + 3)),
      pattern: s[o + HIGHLIGHT_OFFSETS.pattern] as number,
      hollow: s[o + HIGHLIGHT_OFFSETS.hollow] as number,
      cull: Array.from(
        s.subarray(o + HIGHLIGHT_OFFSETS.cullPoint, o + HIGHLIGHT_OFFSETS.cullFlag + 1),
      ),
    });
  }
  return out;
}

function byRole(model: { instances: HighlightInstance[] }, role: HighlightInstance["role"]) {
  return model.instances.filter((i) => i.role === role);
}

describe("buildHighlights", () => {
  it("draws the Selected_Item highlight as a solid outline around both faces (Req 5.1)", () => {
    const { model, geometry } = highlights(item(host));
    const [selected, ...others] = byRole(model, "selected");
    expect(others).toHaveLength(0);
    expect(selected).toMatchObject({ key: host, target: "equipment", style: SELECTED_STYLE });
    const segs = segments(selected);
    expect(segs).toHaveLength(8);
    expect(segs.every((s) => s.pattern === 0 && s.hollow === 0 && s.cull[3] === 0)).toBe(true);
    const front = geometry.equipment.get(host)?.frontFace;
    if (front === undefined) throw new Error("no face");
    const [x = 0, y = 0, z = 0] = segs[0]?.start ?? [];
    const local = planeRectLocal(front, vec3(x, y, z));
    expect(Math.abs(local.u)).toBeCloseTo(front.width / 2 + SELECTED_STYLE.equipmentMargin, 5);
    expect(local.n).toBeCloseTo(EQUIPMENT_OUTLINE_OFFSET, 5);
  });

  it("highlights the Associated_Items by kind, each kind with its own pattern (Req 5.2, 5.5, 5.21)", () => {
    const { model } = highlights(item(host));
    const associated = byRole(model, "association");
    const hosting = associated.filter((i) => i.kind?.name === HOSTING);
    const cabled = associated.filter((i) => i.kind?.name === CABLE);
    expect(hosting.map((i) => i.key).sort()).toEqual([vm1, vm2]);
    expect(cabled.map((i) => i.key).sort()).toEqual([portVm, vm1].sort());
    // Declaration order: Hosting is kind 0, Cable kind 1.
    expect(segments(hosting[0])[0]?.pattern).toBe(1);
    expect(segments(cabled[0])[0]?.pattern).toBe(2);
    expect(model.instances.some((i) => i.key === host && i.role === "association")).toBe(false);
  });

  it("highlights the Host_Server of a selected VM_Server (Req 5.3)", () => {
    const { model } = highlights(item(vm2));
    expect(byRole(model, "association").map((i) => [i.key, i.kind?.name])).toEqual([
      [host, HOSTING],
    ]);
  });

  it("omits the highlights of an off View_Layer's kinds (Req 10.18)", () => {
    const off = highlights(item(host), NETWORK_OFF).model;
    expect(off.instances.every((i) => i.kind?.name !== CABLE)).toBe(true);
    expect(byRole(off, "association")).toHaveLength(2);
    expect(highlights(item(portHost), NETWORK_OFF).model.instances).toEqual([]);
    expect(highlights(item(cable), NETWORK_OFF).model.instances).toEqual([]);
  });

  it("draws a selected Link as hollow rails and highlights its ends (Req 5.19, 5.23)", () => {
    const { model, state, geometry } = highlights(item(cable));
    const [selected] = byRole(model, "selected");
    expect(selected?.target).toBe("link");
    const segs = segments(selected);
    expect(segs.length).toBeGreaterThan(1);
    expect(segs.every((s) => s.hollow === Math.fround(LINK_HOLLOW_SHARE))).toBe(true);
    const associated = byRole(model, "association");
    expect(associated.map((i) => i.key).sort()).toEqual([host, vm1, portHost, portVm].sort());
    const port = associated.find((i) => i.key === portHost);
    expect(port?.target).toBe("component");
    // A Component's highlight is tested against the Component_Draw_Distance at its position.
    const position = componentPosition(geometry, state, portHost);
    expect(segments(port)[0]?.cull).toEqual(
      [position?.x, position?.y, position?.z, 1].map((n) => Math.fround(n ?? Number.NaN)),
    );
  });

  it("draws the Health_Summary highlight as corner brackets on Equipment and dotted rails on Links (Req 3.8)", () => {
    const equipment = highlights(NONE, NETWORK_ON, {
      kind: "Server" as KindName,
      category: "equipment",
      state: "Unknown",
    }).model;
    const summary = byRole(equipment, "summary");
    expect(summary.map((i) => i.key)).toEqual([host, vm1, vm2]);
    expect(summary.every((i) => i.style === SUMMARY_STYLE)).toBe(true);
    // Four corners on each of two faces, two arms at each corner.
    expect(segments(summary[0])).toHaveLength(16);

    const links = highlights(NONE, NETWORK_ON, {
      kind: CABLE,
      category: "link",
      state: "Unknown",
    }).model;
    const [link] = byRole(links, "summary");
    expect(link?.key).toBe(cable);
    expect(segments(link)[0]?.pattern).toBe(-1);
  });

  it("writes every instance into one segment array", () => {
    const { model } = highlights(item(host));
    const array = highlightSegmentArray(model);
    expect(array).toHaveLength(model.segmentCount * HIGHLIGHT_SEGMENT_STRIDE);
    const last = model.instances.at(-1);
    expect(Array.from(array.subarray(array.length - (last?.segments.length ?? 0)))).toEqual(
      Array.from(last?.segments ?? []),
    );
  });
});

describe("highlight styles (Req 5.5)", () => {
  const styles: HighlightStyle[] = [
    SELECTED_STYLE,
    SUMMARY_STYLE,
    ...[0, 1, 2, 3, 4, 5].map(associationStyle),
  ];

  it("differ from each other in shape or pattern, on Equipment and on Links", () => {
    const onEquipment = styles.map((s) => `${s.shape}/${patternCode(s.pattern)}`);
    const onLinks = styles.map((s) => patternCode(s.linkPattern));
    expect(new Set(onEquipment).size).toBe(styles.length);
    expect(new Set(onLinks).size).toBe(styles.length);
  });

  it("cut patterns that differ along a line", () => {
    const codes = [0, -1, 1, 2, 3, 4, 5];
    const samples = codes.map((code) =>
      Array.from({ length: 400 }, (_, i) => (patternLit(code, i * 0.125) ? "1" : "0")).join(""),
    );
    expect(new Set(samples).size).toBe(codes.length);
    // Over 20 pattern units: groups of one dash repeat every 5 units, of two every 7.5, of three
    // every 10, so they show 4, 6 (the third group whole), and 6 separate dashes.
    const dashesIn20Units = (code: number) =>
      ((samples[codes.indexOf(code)] ?? "").slice(0, 160).match(/1+/g) ?? []).length;
    expect([1, 2, 3].map(dashesIn20Units)).toEqual([4, 6, 6]);
  });

  it("use none of the Health_State colours", () => {
    const health = new Set<string>(Object.values(HEALTH_COLOURS));
    for (const colour of Object.values(HIGHLIGHT_COLOURS)) {
      expect(health.has(colour)).toBe(false);
    }
  });
});

describe("hover, focus, see-through, and Change_Pulse styles (hall-polish Req 10.4, 13.10, 16.2)", () => {
  const inView: HighlightStyle[] = [
    SELECTED_STYLE,
    SUMMARY_STYLE,
    HOVER_STYLE,
    FOCUS_STYLE,
    CHANGE_PULSE_STYLE,
    ...[0, 1, 2, 3, 4, 5].map(associationStyle),
  ];
  const look = (s: HighlightStyle, link: boolean) =>
    link
      ? `${patternCode(s.linkPattern)}/${s.linkMinPixels}`
      : `${s.shape}/${patternCode(s.pattern)}/${s.lineMinPixels}`;

  it("differ from each other in shape, pattern, or width, and see-through from every style in view", () => {
    expect(new Set(inView.map((s) => look(s, false))).size).toBe(inView.length);
    // The Change_Pulse is drawn on Equipment only.
    const onLinks = inView.filter((s) => s.role !== "change-pulse");
    expect(new Set(onLinks.map((s) => look(s, true))).size).toBe(onLinks.length);
    for (const s of inView) {
      const through = seeThroughStyle(s);
      expect(inView.map((v) => look(v, false))).not.toContain(look(through, false));
      expect(onLinks.map((v) => look(v, true))).not.toContain(look(through, true));
      expect(through.pattern).toEqual({ kind: "dashes" });
      expect(through.lineWidth).toBeCloseTo(s.lineWidth / 2, 9);
      expect(through.colour).toBe(s.colour);
      expect(inView.some((v) => patternCode(v.pattern) === patternCode(through.pattern))).toBe(
        false,
      );
    }
  });

  it("cut the long dashes of the See_Through_Outline unlike dots or dash groups", () => {
    const sample = (code: number) =>
      Array.from({ length: 360 }, (_, i) => (patternLit(code, i * 0.125) ? "1" : "0")).join("");
    const dashes = sample(-2);
    expect([0, -1, 1, 2, 3].map(sample)).not.toContain(dashes);
    expect((dashes.match(/1/g) ?? []).length / dashes.length).toBeCloseTo(2 / 3, 2);
  });

  it("draw the Change_Pulse in white or grey", () => {
    const { r, g, b } = parseHexColour(CHANGE_PULSE_STYLE.colour);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(10);
  });

  // The style tests above compare the style objects; this one compares what is drawn, with the
  // colour floats left out, and with the world widths that decide the look at close range as well
  // as the least pixel widths that decide it far away (hall-polish Req 10.4, task 10.8).
  it("draw segments that differ without colour: by segment count, pattern, world width, or pixel width", () => {
    const { state, geometry } = hall();
    const input = {
      state,
      geometry,
      declarations: DECLS,
      layersOn: NETWORK_ON,
      selection: NONE,
      associations: resolveAssociations(state, NONE, NETWORK_ON, DECLS),
      summary: summaryHighlight(state, geometry, null),
    };
    const drawn = (key: ItemKey, style: HighlightStyle) => {
      const s = highlightInstance(input, key, style)?.segments;
      if (s === undefined || s.length === 0) throw new Error(`nothing drawn for ${style.role}`);
      const looks = new Set<string>();
      for (let o = 0; o < s.length; o += HIGHLIGHT_SEGMENT_STRIDE) {
        const at = (k: number) => (s[o + k] as number).toFixed(5);
        looks.add(
          [
            HIGHLIGHT_OFFSETS.pattern,
            HIGHLIGHT_OFFSETS.width,
            HIGHLIGHT_OFFSETS.minPixels,
            HIGHLIGHT_OFFSETS.hollow,
          ]
            .map(at)
            .join("/"),
        );
      }
      return `${s.length / HIGHLIGHT_SEGMENT_STRIDE}:${[...looks].sort().join(",")}`;
    };
    const named: [string, HighlightStyle][] = [
      ["selected", SELECTED_STYLE],
      ["hover", HOVER_STYLE],
      ["focus", FOCUS_STYLE],
      ["change-pulse", CHANGE_PULSE_STYLE],
      ["summary", SUMMARY_STYLE],
      ...[0, 1, 2, 3, 4, 5].map((k): [string, HighlightStyle] => [
        `association(${k})`,
        associationStyle(k),
      ]),
    ];
    for (const [target, key, styles] of [
      ["equipment", host, named],
      ["link", cable, named.filter(([n]) => n !== "change-pulse")],
    ] as const) {
      const inView = styles.map(([n, s]) => [n, drawn(key, s)] as const);
      const looks = new Map<string, string>();
      for (const [n, look] of inView) {
        expect(looks.get(look), `${target}: ${n} looks like ${looks.get(look)}`).toBeUndefined();
        looks.set(look, n);
      }
      for (const [n, s] of styles) {
        const through = drawn(key, seeThroughStyle(s));
        expect(looks.get(through), `${target}: see-through(${n})`).toBeUndefined();
      }
    }
  });
});

describe("the dark rim of every highlight line (hall-polish task 10.7)", () => {
  it("draws the rim in OUTLINE_RIM, no Health_State colour, OUTLINE_RIM_PIXELS beyond each edge", () => {
    expect(OUTLINE_RIM_COLOUR).toBe(OUTLINE_RIM);
    expect(new Set<string>(Object.values(HEALTH_COLOURS)).has(OUTLINE_RIM_COLOUR)).toBe(false);
    expect(OUTLINE_RIM_PIXELS).toBeGreaterThanOrEqual(1);
    // A full line of half width 2: lit to 2, rim to 3, nothing beyond, on both sides.
    expect([0, 1.5, 2, 2.5, 3, 3.5].map((d) => highlightCross(d, 2, 0))).toEqual([
      "lit",
      "lit",
      "lit",
      "rim",
      "rim",
      "none",
    ]);
    expect(highlightCross(-2.5, 2, 0)).toBe("rim");
    // A Link rail of half width 10, hollow 0.6: empty to 5, rim to 6, lit to 10, rim to 11.
    expect([4, 5.5, 6, 8, 10, 10.5, 11.5].map((d) => highlightCross(d, 10, 0.6))).toEqual([
      "none",
      "rim",
      "lit",
      "lit",
      "lit",
      "rim",
      "none",
    ]);
  });

  it("states the same rim in the shader", () => {
    const [r, g, b] = srgbHexToLinear(OUTLINE_RIM_COLOUR);
    expect(HIGHLIGHT_RIM_GLSL).toContain(`vec3(${[r, g, b].map((c) => c.toFixed(6)).join(", ")})`);
    expect(HIGHLIGHT_RIM_GLSL).toContain(`HIGHLIGHT_RIM_PIXELS = ${OUTLINE_RIM_PIXELS}.0`);
  });
});

describe("camera side, own Rack, and pixel patterns (hall-polish task 63.3, Req 42, 43.3)", () => {
  const vecAt = (s: Float32Array, o: number) => [s[o], s[o + 1], s[o + 2]] as number[];
  function withEye(selection: Selection, eye: ReturnType<typeof vec3>, heavy = false) {
    const { state, geometry } = hall();
    const model = buildHighlights({
      state,
      geometry,
      declarations: DECLS,
      layersOn: NETWORK_ON,
      selection,
      associations: resolveAssociations(state, selection, NETWORK_ON, DECLS),
      summary: summaryHighlight(state, geometry, null),
      eye,
      heavySelection: heavy,
    });
    return { geometry, model };
  }

  it("outlines only the Camera_Side_Face of a highlighted Equipment item (Req 42.1, 42.2)", () => {
    const { geometry } = hall();
    const equipment = geometry.equipment.get(host);
    if (equipment === undefined) throw new Error("no equipment");
    for (const [faceName, face] of [
      ["front", equipment.frontFace],
      ["rear", equipment.rearFace],
    ] as const) {
      const eye = vec3(
        face.center.x + face.normal.x,
        face.center.y + face.normal.y,
        face.center.z + face.normal.z,
      );
      const [selected] = byRole(withEye(item(host), eye).model, "selected");
      const segs = segments(selected);
      expect(segs, faceName).toHaveLength(4);
      for (const s of segs) {
        const [x = 0, y = 0, z = 0] = s.start;
        expect(planeRectLocal(face, vec3(x, y, z)).n, faceName).toBeCloseTo(
          EQUIPMENT_OUTLINE_OFFSET,
          5,
        );
      }
    }
  });

  it("carries the own Rack's box on Equipment segments and none on Links (Req 42.3, 42.5)", () => {
    const { geometry, model } = withEye(item(cable), vec3(0, 1.6, 0));
    const box = geometry.racks.get(geometry.equipment.get(host)?.rack ?? ("" as never))?.box;
    if (box === undefined) throw new Error("no rack");
    const hostHighlight = model.instances.find((i) => i.key === host);
    const s = hostHighlight?.segments ?? new Float32Array();
    expect(vecAt(s, HIGHLIGHT_OFFSETS.boxMin)).toEqual(
      [box.min.x, box.min.y, box.min.z].map(Math.fround),
    );
    expect(vecAt(s, HIGHLIGHT_OFFSETS.boxMax)).toEqual(
      [box.max.x, box.max.y, box.max.z].map(Math.fround),
    );
    const link = byRole(model, "selected")[0]?.segments ?? new Float32Array();
    expect(link[HIGHLIGHT_OFFSETS.boxMin] as number).toBeGreaterThan(
      link[HIGHLIGHT_OFFSETS.boxMax] as number,
    );
  });

  it("joins each side of an outline to its neighbours at the corners (Req 42.8)", () => {
    const [selected] = byRole(withEye(item(host), vec3(0, 1.6, -50)).model, "selected");
    const s = selected?.segments ?? new Float32Array();
    const n = s.length / HIGHLIGHT_SEGMENT_STRIDE;
    for (let i = 0; i < n; i++) {
      const at = (k: number) => ((k + n) % n) * HIGHLIGHT_SEGMENT_STRIDE;
      expect(vecAt(s, at(i) + HIGHLIGHT_OFFSETS.prev)).toEqual(vecAt(s, at(i - 1)));
      expect(vecAt(s, at(i) + HIGHLIGHT_OFFSETS.next)).toEqual(
        vecAt(s, at(i + 1) + HIGHLIGHT_OFFSETS.end),
      );
    }
  });

  it("draws the heavier Selected_Item highlight with lines of at least 5 pixels (Req 43.3)", () => {
    const [selected] = byRole(withEye(item(host), vec3(0, 1.6, 0), true).model, "selected");
    expect(selected?.style).toBe(SELECTED_HEAVY_STYLE);
    expect(SELECTED_HEAVY_STYLE.lineMinPixels).toBeGreaterThanOrEqual(5);
    expect(SELECTED_HEAVY_STYLE.lineMinPixels).not.toBe(FOCUS_STYLE.lineMinPixels);
    const railPixels = (SELECTED_HEAVY_STYLE.linkMinPixels / 2) * (1 - LINK_HOLLOW_SHARE);
    expect(railPixels).toBeGreaterThanOrEqual(5);
  });

  it("lengthens every pattern so each dash and gap is at least 3 pixels (Req 42.6)", () => {
    for (const code of [-2, -1, 1, 2, 3]) {
      for (const pixelsPerUnit of [0.05, 0.3, 1, 2.5, 40]) {
        const scale = highlightPatternScale(code, pixelsPerUnit);
        const pixels = highlightShortestUnits(code) * scale * pixelsPerUnit;
        expect(pixels).toBeGreaterThanOrEqual(HIGHLIGHT_MIN_DASH_PIXELS - 1e-9);
        if (highlightShortestUnits(code) * pixelsPerUnit >= HIGHLIGHT_MIN_DASH_PIXELS) {
          expect(scale).toBe(1);
        }
      }
    }
    expect(highlightPatternScale(0, 0.01)).toBe(1);
  });

  it("draws dash ends and line edges from their coverage (Req 42.7, 42.8)", () => {
    // Away from a dash end, a pixel footprint gives the pattern's own lit or unlit.
    for (const code of [-2, -1, 1, 2]) {
      for (let along = 0.05; along < 12; along += 0.1) {
        const near = [along - 0.02, along + 0.02].map((a) => patternLit(code, a));
        if (near[0] !== near[1]) continue;
        expect(highlightPatternCoverage(code, along, 0.01)).toBeCloseTo(near[0] ? 1 : 0, 6);
      }
      // Across the end of the first dash, the coverage is partial.
      const firstEnd = code === -2 ? 3 : code === -1 ? 0.5 : 1.5;
      const cover = highlightPatternCoverage(code, firstEnd, 0.2);
      expect(cover).toBeGreaterThan(0);
      expect(cover).toBeLessThan(1);
    }
    const half = 2;
    expect(highlightCoverage(0, half, 0)).toEqual({ all: 1, lit: 1 });
    expect(highlightCoverage(half, half, 0)).toEqual({ all: 1, lit: 0.5 });
    expect(highlightCoverage(half + OUTLINE_RIM_PIXELS, half, 0).all).toBe(0.5);
    expect(highlightCoverage(half + OUTLINE_RIM_PIXELS + 0.5, half, 0).all).toBe(0);
    // The hollow middle of a Link band is empty, its rim inside drawn from coverage too.
    expect(highlightCoverage(0, 10, LINK_HOLLOW_SHARE).all).toBe(0);
    expect(highlightCoverage(8, 10, LINK_HOLLOW_SHARE)).toEqual({ all: 1, lit: 1 });
    // Every line, and each rail of a band, at least 1.5 pixels wide, however far.
    expect(2 * highlightHalfPixels(0.002, 0.01, 0.75, 0)).toBeGreaterThanOrEqual(
      HIGHLIGHT_MIN_LINE_PIXELS,
    );
    const halfBand = highlightHalfPixels(0.014, 0.01, 3, LINK_HOLLOW_SHARE);
    expect(halfBand * (1 - LINK_HOLLOW_SHARE)).toBeGreaterThanOrEqual(
      HIGHLIGHT_MIN_LINE_PIXELS - 1e-9,
    );
    for (const s of [SELECTED_STYLE, HOVER_STYLE, SUMMARY_STYLE, associationStyle(0)]) {
      expect(seeThroughStyle(s).lineMinPixels).toBeGreaterThanOrEqual(HIGHLIGHT_MIN_LINE_PIXELS);
    }
  });

  it("finds where the line from the eye enters the own Rack (design choice 47)", () => {
    const box = { min: vec3(0, 0, 0), max: vec3(1, 2, 1) };
    expect(ownRackEntry(box, vec3(0.5, 1, -1), vec3(0.5, 1, 0.5))).toBeCloseTo(2 / 3, 9);
    expect(ownRackEntry(box, vec3(0.5, 1, 0.5), vec3(0.5, 1, 0.9))).toBe(0);
    expect(ownRackEntry(box, vec3(5, 1, -1), vec3(5, 1, 0.5))).toBe(1);
  });
});
