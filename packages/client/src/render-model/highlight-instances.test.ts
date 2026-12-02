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
  HIGHLIGHT_OFFSETS,
  HIGHLIGHT_RIM_GLSL,
  HIGHLIGHT_SEGMENT_STRIDE,
  type HighlightInstance,
  type HighlightStyle,
  HOVER_STYLE,
  highlightCross,
  highlightInstance,
  highlightSegmentArray,
  LINK_HOLLOW_SHARE,
  OUTLINE_RIM_COLOUR,
  OUTLINE_RIM_PIXELS,
  patternCode,
  patternLit,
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
