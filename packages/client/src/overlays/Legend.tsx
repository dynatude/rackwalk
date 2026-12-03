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
// Power_Indicator symbol, the face marker, the Rack_Look's frame tint and band with its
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
  MarkerPattern,
  OverviewLook,
  OverviewPattern,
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
    case "power":
      return "Power";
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

/** The swatch look of each face marker pattern; the Virtual_Switch band has dashed edges. */
const MARKER_SWATCH_LOOKS: Readonly<Record<MarkerPattern, OverviewLook>> = {
  "diagonal-hatch-band": { outline: "solid", pattern: "diagonal-hatch" },
  "dot-grid-band": { outline: "solid", pattern: "dots" },
  "port-row-band": { outline: "solid", pattern: "horizontal-lines" },
  "dashed-port-row-band": { outline: "dashed", pattern: "horizontal-lines" },
  "stacked-bar-band": { outline: "double", pattern: "horizontal-lines" },
};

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
    case "face-marker": {
      const look = MARKER_SWATCH_LOOKS[sample.marker.pattern];
      return (
        <Svg viewBox="0 0 2.8 1">
          <rect x={0} y={0} width={2.8} height={1} fill={sample.plate} />
          <LookCell id={id} look={look} fill={sample.plate} minX={0.1} maxX={1} />
          <text
            x={1.9}
            y={0.72}
            font-size={0.6}
            text-anchor="middle"
            fill={TEXT_COLOURS.primary}
            font-weight={sample.marker.weight === "bold" ? 700 : 400}
          >
            {sample.marker.text}
          </text>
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
    case "power":
      return (
        <Svg>
          <text
            x={W / 2}
            y={mid + 5}
            font-size={14}
            text-anchor="middle"
            fill={TEXT_COLOURS.primary}
          >
            {sample.indicator.symbol}
          </text>
        </Svg>
      );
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
