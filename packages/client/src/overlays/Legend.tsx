// The Legend (hall-polish tasks.md, task 22.1; design choice 17; Requirement 12, criteria 1 to 6;
// Requirement 4, criterion 14): one Overlay_Panel that explains every colour, shape, pattern, and
// marker that the Hall_Renderer can draw for the current declarations, from `legendModel`.
//
// The entries sit in a native `<details>` disclosure, as the Keyboard_Help's list does. The `l`
// key of the Hall_View opens it through the `open` prop and moves focus to its summary,
// `LEGEND_SUMMARY_ID`; `onToggle` reports each open and close.
//
// Each entry is a small SVG sample beside its text name. The sample draws only from the entry's
// `sample`, which holds the table entry that the Hall_Renderer draws the cue from: the colour, the
// icon shape, and the Link dash lengths of a Health_State, the glyph primitives of a state cue, the
// Power_State symbol on the Power_Button cap with its ring colour or Pending pulse levels, the
// face marker in its Pattern_Zone tone with its Kind_Tag border and letters, the flat pattern's
// cells, the Type_Accent palette, the Free_Rack_Position band and the Landing_Mark ring, the Rack_Look's frame tint and band with its
// Overview_Map cell (`outlineStrokes`, as the Overview_Map draws it), the highlight style's
// colour, shape, pattern, and least width, the Link widths and sleeve spacing, the Quantity_Gauge
// form and outline width, and the palette colour. The SVG is decorative (`aria-hidden`): the text
// name carries the meaning, so no entry relies on colour alone (Requirement 12, criterion 6).
// Under forced colors each sample keeps its own colours (`LEGEND_SAMPLE_CLASS`) beside its name
// (hall-polish Requirement 23, criterion 3).
import type { ComponentChildren, JSX } from "preact";
import { useMemo } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import type {
  AppearanceRegistry,
  FaceMarker,
  MarkerPattern,
  OverviewLook,
  OverviewPattern,
  ShapeFeature,
} from "../render-model/appearances.js";
import type { ResolvedColorBy } from "../render-model/color-by.js";
import { GAUGE_COLOUR, GAUGE_PIP_OFF_COLOUR } from "../render-model/equipment-instances.js";
import type { HealthIconShape } from "../render-model/health-icons.js";
import {
  type HighlightPattern,
  type HighlightStyle,
  OUTLINE_RIM_COLOUR,
  OUTLINE_RIM_PIXELS,
  PATTERN_DASH,
  PATTERN_DOT,
  PATTERN_DOT_PERIOD,
  PATTERN_GAP,
  PATTERN_GROUP_GAP,
  PATTERN_LONG_DASH,
  PATTERN_LONG_DASH_PERIOD,
} from "../render-model/highlight-instances.js";
import type { LinkPattern } from "../render-model/link-instances.js";
import type { CueGlyph } from "../render-model/state-cues.js";
import {
  type LegendEntry,
  type LegendGroup,
  type LegendSample,
  legendModel,
} from "./legend-model.js";
import { outlineStrokes } from "./overview-map-model.js";
import { HALL_COLOURS, HEALTH_COLOURS, TEXT_COLOURS } from "./palette.js";
import {
  LEGEND_SAMPLE_CLASS,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface LegendProps {
  store: AppStore;
  registry: AppearanceRegistry;
  /**
   * The geometry of the open Data_Hall: its Rows name the Availability_Zone tints, and its blocks,
   * in hall order, give the `block` entries.
   */
  geometry?: (Pick<HallGeometry, "rows"> & Partial<Pick<HallGeometry, "blocks">>) | null;
  /** The active Color_By_Mode; absent: None. */
  colorBy?: ResolvedColorBy;
  /** Whether the entries are open. */
  open?: boolean;
  /** Called with the disclosure's open state after each open and close. */
  onToggle?: (open: boolean) => void;
}

/** The id of the Legend's summary, which receives keyboard focus on `l`. */
export const LEGEND_SUMMARY_ID = "rw-legend-summary";

const NONE: ResolvedColorBy = { kind: "none" };

/** The heading of each group; the palette's names the active Color_By_Mode. */
function groupHeading(group: LegendGroup, colorBy: ResolvedColorBy): string {
  switch (group) {
    case "health":
      return "Health";
    case "equipment":
      return "Equipment";
    case "pattern":
      return "Patterns";
    case "power":
      return "Power button";
    case "component":
      return "Components";
    case "link":
      return "Links";
    case "rack":
      return "Racks";
    case "aisle":
      return "Aisles";
    case "block":
      return "Zone blocks";
    case "floor":
      return "Floor marks";
    case "highlight":
      return "Highlights";
    case "gauge":
      return "Gauges";
    case "palette":
      return colorBy.kind === "quantity"
        ? `Colour by ${colorBy.mode.label}`
        : "Colour by availability zone";
  }
}

// ---- Samples -----------------------------------------------------------------------------------

const W = 56;
const H = 20;
/** Pixels per metre of the Link dash and width samples. */
const LINK_PX_PER_M = 40;
const WIDTH_PX_PER_M = 800;
/** Pixels per pattern unit of the highlight samples. */
const PATTERN_PX = 2;

function iconPath(shape: HealthIconShape, cx: number, cy: number, r: number): string {
  switch (shape) {
    case "circle":
      return `M${cx - r},${cy} a${r},${r} 0 1,0 ${2 * r},0 a${r},${r} 0 1,0 ${-2 * r},0 Z`;
    case "triangle":
      return `M${cx},${cy - r} L${cx + r},${cy + r} L${cx - r},${cy + r} Z`;
    case "diamond":
      return `M${cx},${cy - r} L${cx + r},${cy} L${cx},${cy + r} L${cx - r},${cy} Z`;
    case "cross": {
      const t = r * 0.35;
      return [
        `M${cx - r},${cy - r + t} L${cx - r + t},${cy - r} L${cx + r},${cy + r - t} L${cx + r - t},${cy + r} Z`,
        `M${cx + r - t},${cy - r} L${cx + r},${cy - r + t} L${cx - r + t},${cy + r} L${cx - r},${cy + r - t} Z`,
      ].join(" ");
    }
  }
}

/** The dash array of a Link Health_State pattern, or undefined for solid. */
function linkDash(pattern: LinkPattern): string | undefined {
  const [on1, off1, on2, off2] = pattern.dashes;
  if (!(off1 > 0)) return undefined;
  const parts = [on1, off1];
  if (on2 > 0) parts.push(on2, off2);
  return parts.map((n) => n * LINK_PX_PER_M).join(" ");
}

/** The dash array of a highlight pattern, or undefined for solid. */
function highlightDash(pattern: HighlightPattern): string | undefined {
  let units: number[];
  switch (pattern.kind) {
    case "solid":
      return undefined;
    case "dots":
      units = [PATTERN_DOT, PATTERN_DOT_PERIOD - PATTERN_DOT];
      break;
    case "dashes":
      units = [PATTERN_LONG_DASH, PATTERN_LONG_DASH_PERIOD - PATTERN_LONG_DASH];
      break;
    case "dash-groups":
      units = [];
      for (let i = 0; i < pattern.dashes; i += 1) {
        units.push(PATTERN_DASH, i === pattern.dashes - 1 ? PATTERN_GROUP_GAP : PATTERN_GAP);
      }
      break;
  }
  return units.map((n) => n * PATTERN_PX).join(" ");
}

function Svg({ children, viewBox }: { children: ComponentChildren; viewBox?: string }) {
  return (
    <svg
      width={W}
      height={H}
      viewBox={viewBox ?? `0 0 ${W} ${H}`}
      aria-hidden="true"
      focusable="false"
      class={LEGEND_SAMPLE_CLASS}
      style={{ flex: "none", background: HALL_COLOURS.rackFrame }}
    >
      {children}
    </svg>
  );
}

/** The fill patterns of the Rack_Look band and the Overview_Map cell, in metres, as the map draws them. */
function patternFill(id: string, pattern: OverviewPattern, stroke: string): JSX.Element | null {
  const line = { stroke, "stroke-width": 0.05, "stroke-opacity": 0.55 };
  switch (pattern) {
    case "none":
      return null;
    case "diagonal-hatch":
    case "cross-hatch":
      return (
        <pattern
          id={id}
          patternUnits="userSpaceOnUse"
          width={0.2}
          height={0.2}
          patternTransform="rotate(45)"
        >
          <line x1={0} y1={0} x2={0} y2={0.2} {...line} />
          {pattern === "cross-hatch" ? <line x1={0} y1={0} x2={0.2} y2={0} {...line} /> : <g />}
        </pattern>
      );
    case "dots":
      return (
        <pattern id={id} patternUnits="userSpaceOnUse" width={0.2} height={0.2}>
          <circle cx={0.1} cy={0.1} r={0.04} fill={stroke} fill-opacity={0.55} />
        </pattern>
      );
    case "horizontal-lines":
      return (
        <pattern id={id} patternUnits="userSpaceOnUse" width={0.2} height={0.2}>
          <line x1={0} y1={0.1} x2={0.2} y2={0.1} {...line} />
        </pattern>
      );
  }
}

/** The Kind_Tag border of each face marker pattern: none, single, or double (Req 32, 33.5). */
const MARKER_BORDERS: Readonly<Record<MarkerPattern, 0 | 1 | 2>> = {
  "plain-tag": 0,
  "single-border-tag": 1,
  "double-border-tag": 2,
  "port-row-band": 0,
  "dashed-port-row-band": 0,
};

/** Whether the Pattern_Zone right of the Kind_Tag holds a row of port outlines, and dashed. */
const MARKER_PORTS: Readonly<Record<MarkerPattern, "none" | "solid" | "dashed">> = {
  "plain-tag": "none",
  "single-border-tag": "none",
  "double-border-tag": "none",
  "port-row-band": "solid",
  "dashed-port-row-band": "dashed",
};

/**
 * A face marker: the Pattern_Zone in its tone with the Kind_Tag plate at its left end, the plate's
 * border, its letters, and the row of port outlines of a Switch pattern (hall-polish Req 32, 34).
 */
function MarkerSample({
  marker,
  plate,
  tone,
}: {
  marker: FaceMarker;
  plate: string;
  tone: string;
}): JSX.Element {
  const border = MARKER_BORDERS[marker.pattern];
  const ports = MARKER_PORTS[marker.pattern];
  const stroke = TEXT_COLOURS.primary;
  const tag = { x: 0.2, y: 0.18, w: 1.2, h: 0.64 };
  return (
    <Svg viewBox="0 0 2.8 1">
      <rect x={0} y={0} width={2.8} height={1} fill={plate} />
      <rect x={0.1} y={0.06} width={2.6} height={0.88} fill={tone} />
      <rect x={tag.x} y={tag.y} width={tag.w} height={tag.h} fill={tone} />
      {border >= 1 ? (
        <rect
          x={tag.x + 0.02}
          y={tag.y + 0.02}
          width={tag.w - 0.04}
          height={tag.h - 0.04}
          fill="none"
          stroke={stroke}
          stroke-width={0.04}
        />
      ) : (
        <g />
      )}
      {border === 2 ? (
        <rect
          x={tag.x + 0.1}
          y={tag.y + 0.1}
          width={tag.w - 0.2}
          height={tag.h - 0.2}
          fill="none"
          stroke={stroke}
          stroke-width={0.04}
        />
      ) : (
        <g />
      )}
      <text
        x={tag.x + tag.w / 2}
        y={0.66}
        font-size={0.42}
        text-anchor="middle"
        fill={stroke}
        font-weight={marker.weight === "bold" ? 700 : 400}
      >
        {marker.text}
      </text>
      {ports === "none" ? (
        <g />
      ) : (
        <g>
          {[0, 1, 2, 3, 4].map((i) => (
            <rect
              key={i}
              x={1.55 + i * 0.22}
              y={0.38}
              width={0.16}
              height={0.24}
              fill="none"
              stroke={stroke}
              stroke-width={0.03}
              stroke-dasharray={ports === "dashed" ? "0.05 0.04" : undefined}
            />
          ))}
        </g>
      )}
    </Svg>
  );
}

/** One cell mark of a flat pattern, filled or outlined, in the box (x, y, w, h). */
function cellMark(
  shape: NonNullable<ShapeFeature["cellShape"]>,
  x: number,
  y: number,
  w: number,
  h: number,
): string {
  switch (shape) {
    case "rect":
      return `M${x},${y} h${w} v${h} h${-w} Z`;
    case "disc": {
      const r = Math.min(w, h) / 2;
      const cx = x + w / 2;
      const cy = y + h / 2;
      return `M${cx - r},${cy} a${r},${r} 0 1,0 ${2 * r},0 a${r},${r} 0 1,0 ${-2 * r},0 Z`;
    }
    case "chevron":
      return `M${x},${y} L${x + w},${y + h / 2} L${x},${y + h} L${x + w / 3},${y + h / 2} Z`;
    case "diamond":
      return `M${x + w / 2},${y} L${x + w},${y + h / 2} L${x + w / 2},${y + h} L${x},${y + h / 2} Z`;
  }
}

/**
 * A flat pattern, drawn from its feature: each rectangle, split into its cells, with each cell's
 * mark (hall-polish Requirement 33, criterion 2), on the Pattern_Zone tone.
 */
function FlatPatternSample({
  feature,
  plate,
  tone,
}: {
  feature: ShapeFeature;
  plate: string;
  tone: string;
}): JSX.Element {
  const u0 = Math.min(...feature.rects.map((r) => r.u0));
  const u1 = Math.max(...feature.rects.map((r) => r.u1));
  const v0 = Math.min(...feature.rects.map((r) => r.v0));
  const v1 = Math.max(...feature.rects.map((r) => r.v1));
  const box = { x: 4, y: 3, w: W - 8, h: H - 6 };
  const sx = (u: number) => box.x + ((u - u0) / (u1 - u0 || 1)) * box.w;
  const sy = (v: number) => box.y + ((v1 - v) / (v1 - v0 || 1)) * box.h;
  const columns = Math.max(1, feature.cells?.columns ?? 1);
  const rows = Math.max(1, feature.cells?.rows ?? 1);
  const shape = feature.cellShape ?? "rect";
  const marks: string[] = [];
  for (const r of feature.rects) {
    const x0 = sx(r.u0);
    const y0 = sy(r.v1);
    const cw = (sx(r.u1) - x0) / columns;
    const ch = (sy(r.v0) - y0) / rows;
    for (let c = 0; c < columns; c += 1) {
      for (let row = 0; row < rows; row += 1) {
        // A repeated solid rectangle is a slot of its cell; every other mark fills most of it.
        const narrow = feature.cells !== undefined && shape === "rect" && feature.fill === "solid";
        const w = narrow ? cw * 0.5 : cw * 0.8;
        const h = feature.cells === undefined ? ch : ch * 0.8;
        marks.push(cellMark(shape, x0 + c * cw + (cw - w) / 2, y0 + row * ch + (ch - h) / 2, w, h));
      }
    }
  }
  const outline = feature.fill === "outline";
  return (
    <Svg>
      <rect x={0} y={0} width={W} height={H} fill={plate} />
      <rect x={2} y={1} width={W - 4} height={H - 2} fill={tone} />
      <path
        d={marks.join(" ")}
        fill={outline ? "none" : feature.colour}
        stroke={outline ? feature.colour : "none"}
        stroke-width={outline ? 1 : 0}
      />
    </Svg>
  );
}

/** A Rack_Kind look over a footprint: fill, pattern, and outline strokes. */
function LookCell({
  id,
  look,
  fill,
  minX,
  maxX,
}: {
  id: string;
  look: OverviewLook;
  fill: string;
  minX: number;
  maxX: number;
}): JSX.Element {
  const footprint = { minX, maxX, minZ: 0, maxZ: 1 };
  const stroke = TEXT_COLOURS.onHealth;
  const defs = patternFill(id, look.pattern, stroke);
  return (
    <g>
      {defs === null ? <g /> : <defs>{defs}</defs>}
      <rect x={minX} y={0} width={maxX - minX} height={1} fill={fill} />
      {defs === null ? (
        <g />
      ) : (
        <rect x={minX} y={0} width={maxX - minX} height={1} fill={`url(#${id})`} />
      )}
      {outlineStrokes(look.outline, footprint).map((s) => (
        <rect
          key={`${s.x}:${s.y}:${s.strokeWidth}`}
          x={s.x}
          y={s.y}
          width={s.width}
          height={s.height}
          fill="none"
          stroke={stroke}
          stroke-width={s.strokeWidth}
          stroke-dasharray={s.dash}
          stroke-linecap={s.round ? "round" : "butt"}
        />
      ))}
    </g>
  );
}

function GlyphShape({ glyph, colour }: { glyph: CueGlyph; colour: string }): JSX.Element {
  return (
    <g transform="scale(1,-1)">
      {glyph.primitives.map((p, i) =>
        p.kind === "stroke" ? (
          <line
            key={i}
            x1={p.from[0]}
            y1={p.from[1]}
            x2={p.to[0]}
            y2={p.to[1]}
            stroke={colour}
            stroke-width={2 * p.radius}
            stroke-linecap="round"
          />
        ) : (
          <polygon key={i} points={p.points.map(([x, y]) => `${x},${y}`).join(" ")} fill={colour} />
        ),
      )}
    </g>
  );
}

function HighlightSample({ style }: { style: HighlightStyle }): JSX.Element {
  const x = 10;
  const y = 4;
  const w = W - 20;
  const h = H - 8;
  const width = style.lineMinPixels;
  const dash = highlightDash(style.pattern);
  const face = <rect x={x} y={y} width={w} height={h} fill={HALL_COLOURS.unitFace} />;
  if (style.shape === "brackets") {
    const a = Math.min(8, w / 4, h / 2);
    const corners = [
      `M${x},${y + a} L${x},${y} L${x + a},${y}`,
      `M${x + w - a},${y} L${x + w},${y} L${x + w},${y + a}`,
      `M${x + w},${y + h - a} L${x + w},${y + h} L${x + w - a},${y + h}`,
      `M${x + a},${y + h} L${x},${y + h} L${x},${y + h - a}`,
    ].join(" ");
    return (
      <Svg>
        {face}
        <path
          d={corners}
          fill="none"
          stroke={OUTLINE_RIM_COLOUR}
          stroke-width={width + 2 * OUTLINE_RIM_PIXELS}
        />
        <path d={corners} fill="none" stroke={style.colour} stroke-width={width} />
      </Svg>
    );
  }
  return (
    <Svg>
      {face}
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke={OUTLINE_RIM_COLOUR}
        stroke-width={width + 2 * OUTLINE_RIM_PIXELS}
        stroke-dasharray={dash}
      />
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke={style.colour}
        stroke-width={width}
        stroke-dasharray={dash}
      />
    </Svg>
  );
}

/** The sample of one entry, drawn from its table entry; see the file header. */
function Sample({ sample, id }: { sample: LegendSample; id: string }): JSX.Element {
  const mid = H / 2;
  switch (sample.kind) {
    case "health":
      return (
        <Svg>
          <circle cx={7} cy={mid} r={5} fill={sample.colour} />
          <path d={iconPath(sample.icon, 21, mid, 5)} fill={sample.colour} />
          {sample.linkPattern === undefined ? (
            <g />
          ) : (
            <line
              x1={30}
              y1={mid}
              x2={W - 2}
              y2={mid}
              stroke={sample.colour}
              stroke-width={3}
              stroke-dasharray={linkDash(sample.linkPattern)}
            />
          )}
        </Svg>
      );
    case "down-dash":
      return (
        <Svg>
          <line
            x1={2}
            y1={mid}
            x2={W - 2}
            y2={mid}
            stroke={HEALTH_COLOURS.Unknown}
            stroke-width={3}
            stroke-dasharray={`${sample.dash.on * LINK_PX_PER_M} ${sample.dash.off * LINK_PX_PER_M}`}
          />
        </Svg>
      );
    case "face-marker":
      return <MarkerSample marker={sample.marker} plate={sample.plate} tone={sample.tone} />;
    case "flat-pattern":
      return <FlatPatternSample feature={sample.feature} plate={sample.plate} tone={sample.tone} />;
    case "type-accent": {
      const n = Math.max(1, sample.palette.length);
      const w = (W - 4) / n;
      return (
        <Svg>
          {sample.palette.map((colour, i) => (
            <rect
              key={`${i}:${colour}`}
              x={2 + i * w}
              y={3}
              width={Math.max(1, w - 1)}
              height={H - 6}
              fill={colour}
            />
          ))}
        </Svg>
      );
    }
    case "plain-unit":
      return (
        <Svg>
          <rect x={2} y={3} width={W - 4} height={H - 6} fill={sample.plate} />
          <circle cx={7} cy={mid} r={2} fill={HEALTH_COLOURS.Healthy} />
          <text x={12} y={mid + 3} font-size={8} fill={TEXT_COLOURS.onHealth}>
            {sample.plain.label.text.slice(0, 8)}
          </text>
        </Svg>
      );
    case "power": {
      // The ring around the cap in its Ring_Form's colour; the Pending pulse as its four levels,
      // one quarter of the ring each. The symbol in the face text colour on the cap.
      const cx = W / 2;
      const r = 8;
      const levels = sample.pulse ?? [];
      const quarter = (i: number): string => {
        const a0 = (i * Math.PI) / 2 - Math.PI / 2;
        const a1 = a0 + Math.PI / 2;
        return `M${cx + r * Math.cos(a0)},${mid + r * Math.sin(a0)} A${r},${r} 0 0,1 ${cx + r * Math.cos(a1)},${mid + r * Math.sin(a1)}`;
      };
      return (
        <Svg>
          {levels.length > 0 ? (
            <g>
              {levels.map((colour, i) => (
                <path
                  key={`${i}:${colour}`}
                  d={quarter(i)}
                  fill="none"
                  stroke={colour}
                  stroke-width={2.5}
                />
              ))}
            </g>
          ) : (
            <circle
              cx={cx}
              cy={mid}
              r={r}
              fill="none"
              stroke={sample.ringColour}
              stroke-width={2.5}
            />
          )}
          <circle cx={cx} cy={mid} r={r - 1.5} fill={sample.cap} />
          <text x={cx} y={mid + 3} font-size={8} text-anchor="middle" fill={TEXT_COLOURS.primary}>
            {sample.indicator.symbol}
          </text>
        </Svg>
      );
    }
    case "state-cue":
      return (
        <Svg viewBox="-2.8 -1 5.6 2">
          <GlyphShape glyph={sample.glyph} colour={TEXT_COLOURS.primary} />
        </Svg>
      );
    case "plain-marker":
      return (
        <Svg>
          <rect x={4} y={5} width={10} height={10} fill={HALL_COLOURS.unitFacePlain} />
          <text x={18} y={mid + 3} font-size={8} fill={TEXT_COLOURS.primary}>
            {sample.plain.label.slice(0, 6)}
          </text>
        </Svg>
      );
    case "plain-line":
      return (
        <Svg>
          <line
            x1={2}
            y1={mid}
            x2={W - 2}
            y2={mid}
            stroke={HEALTH_COLOURS.Healthy}
            stroke-width={sample.pixelWidth}
          />
        </Svg>
      );
    case "link-width":
      return (
        <Svg>
          <line
            x1={2}
            y1={mid}
            x2={W - 2}
            y2={mid}
            stroke={HEALTH_COLOURS.Healthy}
            stroke-width={Math.max(sample.minPixels, sample.width * WIDTH_PX_PER_M)}
          />
        </Svg>
      );
    case "tier-cue": {
      const spacing = sample.sleeve.spacing * LINK_PX_PER_M;
      const band = Math.max(2, sample.sleeve.band * LINK_PX_PER_M);
      const bands: number[] = [];
      for (let x = spacing / 2; x < W - 2; x += spacing) bands.push(x);
      return (
        <Svg>
          <line
            x1={2}
            y1={mid}
            x2={W - 2}
            y2={mid}
            stroke={HEALTH_COLOURS.Healthy}
            stroke-width={4}
          />
          {bands.map((x) => (
            <rect key={x} x={x} y={mid - 4} width={band} height={8} fill={TEXT_COLOURS.primary} />
          ))}
        </Svg>
      );
    }
    case "link-beads": {
      const spacing = sample.beads.spacing * LINK_PX_PER_M;
      // A 2 px line (half width 1 px), so a bead's radius is `radius` px, kept apart from the next.
      const r = Math.min(Math.max(1.5, sample.beads.radius), 0.4 * spacing);
      const beads: number[] = [];
      for (let x = spacing / 2; x < W - 2; x += spacing) beads.push(x);
      return (
        <Svg>
          <line
            x1={2}
            y1={mid}
            x2={W - 2}
            y2={mid}
            stroke={HEALTH_COLOURS.Healthy}
            stroke-width={2}
          />
          {beads.map((x) => (
            <circle key={x} cx={x} cy={mid} r={r} fill={HEALTH_COLOURS.Healthy} />
          ))}
        </Svg>
      );
    }
    case "rack-look":
      return (
        <Svg viewBox="0 0 2.8 1">
          <LookCell
            id={`${id}-frame`}
            look={sample.look.band}
            fill={sample.look.frameTint}
            minX={0}
            maxX={1.3}
          />
          <LookCell
            id={`${id}-cell`}
            look={sample.look.band}
            fill={HEALTH_COLOURS.Healthy}
            minX={1.5}
            maxX={2.8}
          />
        </Svg>
      );
    case "aisle":
      return (
        <Svg viewBox="0 0 2.8 1">
          <LookCell
            id={id}
            look={{ outline: "solid", pattern: sample.perforated ? "dots" : "none" }}
            fill={sample.colour}
            minX={0}
            maxX={2.8}
          />
        </Svg>
      );
    case "block-mark": {
      // A floor-coloured square with a border in the `outline` tone and "Aa" in the `name` tone
      // (design choice 34). The border width is the outline strip width at 20 px per metre.
      const side = H - 2;
      const border = Math.max(1.5, sample.outlineWidth * 20);
      const x = (W - side) / 2;
      return (
        <Svg>
          <rect
            x={x + border / 2}
            y={1 + border / 2}
            width={side - border}
            height={side - border}
            fill={sample.floor}
            stroke={sample.tint.outline}
            stroke-width={border}
          />
          <text
            x={W / 2}
            y={mid + 4}
            font-size={11}
            font-weight={700}
            text-anchor="middle"
            fill={sample.tint.name}
          >
            Aa
          </text>
        </Svg>
      );
    }
    case "free-rack": {
      // A floor square with the outline band inset from its edge, at 200 px per metre.
      const px = 200;
      const inset = sample.inset * px;
      const band = Math.max(1, sample.width * px);
      return (
        <Svg>
          <rect x={0} y={0} width={W} height={H} fill={sample.floor} />
          <rect
            x={inset + band / 2}
            y={inset / 2 + band / 2}
            width={W - 2 * inset - band}
            height={H - inset - band}
            fill="none"
            stroke={sample.outline}
            stroke-width={band}
          />
        </Svg>
      );
    }
    case "landing-mark": {
      // The ring at 25 px per metre: its mid radius and its width from the two radii.
      const px = 25;
      const r = ((sample.innerRadius + sample.outerRadius) / 2) * px;
      const width = Math.max(1, (sample.outerRadius - sample.innerRadius) * px);
      return (
        <Svg>
          <rect x={0} y={0} width={W} height={H} fill={sample.floor} />
          <circle
            cx={W / 2}
            cy={mid}
            r={r}
            fill="none"
            stroke={sample.colour}
            stroke-width={width}
          />
        </Svg>
      );
    }
    case "highlight":
      return <HighlightSample style={sample.style} />;
    case "gauge": {
      const x = 6;
      const w = W - 12;
      const y = 6;
      const h = H - 12;
      const pips = sample.gauge.form === "pips" ? Math.max(1, Math.min(sample.steps, 8)) : 0;
      return (
        <Svg>
          <rect x={2} y={2} width={W - 4} height={H - 4} fill={HALL_COLOURS.unitFace} />
          {pips > 0 ? (
            <g>
              {Array.from({ length: pips }, (_, i) => (
                <rect
                  key={i}
                  x={x + (i * w) / pips + 1}
                  y={y}
                  width={w / pips - 2}
                  height={h}
                  fill={i < pips / 2 ? GAUGE_COLOUR : GAUGE_PIP_OFF_COLOUR}
                  stroke={GAUGE_COLOUR}
                  stroke-width={sample.outlinePixels / 2}
                />
              ))}
            </g>
          ) : (
            <g>
              <rect x={x} y={y} width={w / 2} height={h} fill={GAUGE_COLOUR} />
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                fill="none"
                stroke={GAUGE_COLOUR}
                stroke-width={sample.outlinePixels}
              />
            </g>
          )}
        </Svg>
      );
    }
    case "palette-step":
      return (
        <Svg>
          <rect x={2} y={2} width={W - 4} height={H - 4} fill={sample.colour} />
        </Svg>
      );
  }
}

const ITEM_STYLE = {
  ...textStyle("panel-text"),
  display: "flex",
  alignItems: "center",
  gap: "8px",
  margin: "2px 0",
};

/** The Legend; see the file header. */
export function Legend({
  store,
  registry,
  geometry = null,
  colorBy = NONE,
  open = false,
  onToggle,
}: LegendProps): JSX.Element {
  const decls = store.declarations.value;
  const entries = useMemo(
    () => legendModel(decls, registry, colorBy, geometry?.rows.values(), geometry?.blocks),
    [decls, registry, colorBy, geometry],
  );
  const groups: { group: LegendGroup; entries: LegendEntry[] }[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last !== undefined && last.group === entry.group) last.entries.push(entry);
    else groups.push({ group: entry.group, entries: [entry] });
  }
  return (
    <details
      class={OVERLAY_CLASS}
      style={PANEL_STYLE}
      open={open}
      onToggle={
        onToggle === undefined
          ? undefined
          : (event) => onToggle((event.currentTarget as HTMLDetailsElement).open)
      }
    >
      <summary
        id={LEGEND_SUMMARY_ID}
        style={{ ...textStyle("panel-text"), fontWeight: 600, cursor: "pointer" }}
      >
        Legend
      </summary>
      {decls.length === 0 ? <p style={MUTED_STYLE}>No extension is enabled.</p> : null}
      {groups.map(({ group, entries: items }) => (
        <section key={group} aria-label={groupHeading(group, colorBy)}>
          <h3 style={SUBHEADING_STYLE}>{groupHeading(group, colorBy)}</h3>
          <ul style={LIST_STYLE}>
            {items.map((entry, i) => (
              <li key={entry.sampleId} style={ITEM_STYLE} data-legend-sample={entry.sampleId}>
                <Sample sample={entry.sample} id={`rw-legend-${group}-${i}`} />
                <span>{entry.name}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}
