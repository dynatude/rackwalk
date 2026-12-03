// The Overview_Map (hall-view tasks.md, task 14.5; Requirement 2, criteria 4 and 5; Requirement 3,
// criteria 8, 9, 10, and 19; Requirement 5, criteria 4 and 17): an SVG of the current Data_Hall
// seen from above. `overview-map-model.ts` computes everything drawn here, and its node tests cover
// the coordinate math; this component only turns the model into SVG elements and events.
//
// - Each Rack is a cell filled with its Health_State colour, with the outline and fill pattern of
//   its Rack_Kind's Overview_Map appearance, or the plain dotted cell labelled with the Rack_Kind
//   name. Each cell carries a `<title>` with the Rack, its Rack_Kind, its Health_State, and its
//   marks, which pointer Users see as a tooltip.
// - The Health_Summary highlight draws corner brackets and the association marks draw chevrons in
//   the aisles outside the cell, so neither touches the Rack_Kind outline or the colour. Above 200
//   Health_State or Power_State changes in one update, each Rack holding a changed Equipment item
//   carries a dashed change bar for 3 seconds (hall-polish task 15.5, Req 16.4), timed by the
//   injected `clock`; a Data_Hall's opening or a reconnection marks nothing (Req 16.5).
// - Each block has a dash-dot outline and its name in the cross aisle on an opaque chip, under a
//   `<title>` with the name; the map's accessible description lists the blocks (task 27.2,
//   Requirement 11, criteria 12 and 13).
// - The camera marker is an arrowhead at the camera position pointing along the heading.
// - Selecting a point calls `onMove` with the camera target of `mapMoveTarget`. From the keyboard,
//   the focused map shows a target cursor that the arrow keys move (Shift for larger steps) and
//   that Enter or Space sends; a polite live region states where the cursor is.
import type { RackId } from "@rackwalk/contract";
import type { ComponentChildren, CSSProperties, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import type { BlockId } from "../geometry/blocks.js";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import type { Vec2 } from "../geometry/vec.js";
import { summaryHighlight } from "../health/summary.js";
import type { AppearanceRegistry, OverviewPattern } from "../render-model/appearances.js";
import { type BlockTint, blockTints, REGIONAL_BLOCK_TINT } from "../render-model/block-tint.js";
import type { EquipmentChanges } from "../render-model/change-pulse.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { BROWSER_CHANGE_MARK_CLOCK, type ChangeMarkClock, ExpiringMarks } from "./change-marks.js";
import { kindLabel } from "./overlay-text.js";
import {
  associationChevronPath,
  associationRacks,
  BLOCK_LABEL_CHIP_PADDING,
  BLOCK_OUTLINE_DASH,
  BLOCK_OUTLINE_WIDTH,
  type BlockOutline,
  blockOutlines,
  CHANGE_MARK_DASH,
  CURSOR_FAST_STEP,
  CURSOR_STEP,
  cameraMarkerPoints,
  cellLabelLayout,
  changeMarkPath,
  changeMarkRacks,
  clientToFloor,
  cursorDescription,
  FILTER_MARK_WIDTH,
  filterMarkPath,
  LABEL_CHAR_WIDTH,
  MARK_WIDTH,
  mapMoveTarget,
  mapPixelSize,
  mapView,
  moveMapCursor,
  type OverviewCell,
  outlineStrokes,
  overviewCells,
  pointsAttribute,
  summaryBracketPath,
  viewBoxAttribute,
} from "./overview-map-model.js";
import { HEALTH_COLOURS, SURFACES, TEXT_COLOURS } from "./palette.js";
import {
  HEADING_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  VISUALLY_HIDDEN,
} from "./styles.js";

export interface OverviewMapProps {
  store: AppStore;
  /** The geometry of the current Data_Hall, or null while none is drawn. */
  geometry: HallGeometry | null;
  /** The camera pose, or null while none is drawn. */
  pose: Pose | null;
  registry: AppearanceRegistry;
  /** Moves the camera to the floor point, which lies in the Walkable_Area (Req 2.5). */
  onMove: (target: Vec2) => void;
  /** The clock of the change marks (hall-polish Req 16.4); the browser's when absent. */
  clock?: ChangeMarkClock;
  /**
   * Whether the map shows (default true). While false, the panel keeps only its heading row, so a
   * control in `headerAction` stays mounted, and keeps keyboard focus, across the change.
   */
  open?: boolean;
  /** A control beside the heading, such as the shell's button that shows or hides the map. */
  headerAction?: ComponentChildren;
  /** The largest size of the map on screen; `MAP_MAX_SIZE` when absent. */
  maxSize?: MapMaxSize;
}

/** The largest size of the map on screen, in CSS pixels. */
export interface MapMaxSize {
  width: number;
  height: number;
}

const NO_CHANGED_RACKS: ReadonlySet<RackId> = new Set();

interface RackChangeTracking {
  state: DisplayedState | null;
  sequence: number | undefined;
  marks: ExpiringMarks<RackId>;
}

/**
 * The Racks marked for a change set of more than 200 Health_State or Power_State changes within
 * the last 3 seconds (Req 16.4). Only a change set that arrives while the map is shown marks, and
 * a new displayed state or a load clears the marks (Req 16.5).
 */
function useChangedRacks(
  state: DisplayedState | null,
  geometry: HallGeometry | null,
  changes: EquipmentChanges | null,
  clock: ChangeMarkClock,
): ReadonlySet<RackId> {
  const tracking = useRef<RackChangeTracking | null>(null);
  const [, setTick] = useState(0);
  if (tracking.current === null) {
    tracking.current = { state, sequence: changes?.sequence, marks: new ExpiringMarks<RackId>() };
  }
  const track = tracking.current;
  const now = clock.now();
  if (track.state !== state || changes === null) {
    track.state = state;
    track.marks.clear();
  } else if (
    changes.sequence !== track.sequence &&
    state !== null &&
    geometry !== null &&
    changes.dataHallId === state.dataHallId
  ) {
    track.marks.mark(changeMarkRacks(state, geometry, changes.equipment), now);
  }
  track.sequence = changes?.sequence;
  const live = track.marks.live(now);
  const wait = track.marks.nextExpiry(now);
  useEffect(() => {
    if (wait === undefined) return;
    const handle = clock.setTimeout(() => setTick((tick) => tick + 1), wait);
    return () => clock.clearTimeout(handle);
  }, [wait, clock]);
  return live.size === 0 ? NO_CHANGED_RACKS : live;
}

/** The largest size of the map on screen, in CSS pixels. */
export const MAP_MAX_WIDTH = 320;
export const MAP_MAX_HEIGHT = 260;
export const MAP_MAX_SIZE: MapMaxSize = { width: MAP_MAX_WIDTH, height: MAP_MAX_HEIGHT };

/**
 * The smaller map of a short viewport (hall-polish task 22.11; Requirement 11, criterion 5): at
 * 1366×768 the pinned controls of criterion 1 fit in view, also below a banner, and the
 * Overlay_Panels within 25 percent of the viewport, only with the smaller map.
 */
export const MAP_COMPACT_SIZE: MapMaxSize = { width: 192, height: 140 };

/** The viewport height in CSS pixels below which the map takes `MAP_COMPACT_SIZE`. */
export const MAP_COMPACT_BELOW_HEIGHT = 1000;

/** The largest size of the map for a viewport of the Hall_View. */
export function mapMaxSize(viewport: { height: number }): MapMaxSize {
  return viewport.height < MAP_COMPACT_BELOW_HEIGHT ? MAP_COMPACT_SIZE : MAP_MAX_SIZE;
}

const HEADING_ID = "rw-overview-map-heading";
const HINT_ID = "rw-overview-map-hint";
const BLOCKS_ID = "rw-overview-map-blocks";

/** The part of the map's accessible description that lists the blocks (Req 11.12). */
function blocksDescription(outlines: readonly BlockOutline[]): string {
  if (outlines.length === 0) return "";
  const names = outlines.map((o) => o.label).join(", ");
  return `Outlined blocks, in hall order: ${names}.`;
}
const PATTERN_PREFIX = "rw-overview-pattern-";
const PATTERN_STROKE = TEXT_COLOURS.onHealth;
const PATTERN_OPACITY = 0.55;

function patternId(pattern: OverviewPattern): string {
  return `${PATTERN_PREFIX}${pattern}`;
}

/** The fill patterns of the cells, in metres. */
function PatternDefs(): JSX.Element {
  const line = { stroke: PATTERN_STROKE, "stroke-width": 0.05, "stroke-opacity": PATTERN_OPACITY };
  return (
    <defs>
      <pattern
        id={patternId("diagonal-hatch")}
        patternUnits="userSpaceOnUse"
        width={0.2}
        height={0.2}
        patternTransform="rotate(45)"
      >
        <line x1={0} y1={0} x2={0} y2={0.2} {...line} />
      </pattern>
      <pattern
        id={patternId("cross-hatch")}
        patternUnits="userSpaceOnUse"
        width={0.2}
        height={0.2}
        patternTransform="rotate(45)"
      >
        <line x1={0} y1={0} x2={0} y2={0.2} {...line} />
        <line x1={0} y1={0} x2={0.2} y2={0} {...line} />
      </pattern>
      <pattern id={patternId("dots")} patternUnits="userSpaceOnUse" width={0.2} height={0.2}>
        <circle cx={0.1} cy={0.1} r={0.04} fill={PATTERN_STROKE} fill-opacity={PATTERN_OPACITY} />
      </pattern>
      <pattern
        id={patternId("horizontal-lines")}
        patternUnits="userSpaceOnUse"
        width={0.2}
        height={0.2}
      >
        <line x1={0} y1={0.1} x2={0.2} y2={0.1} {...line} />
      </pattern>
    </defs>
  );
}

function cellTitle(cell: OverviewCell): string {
  const marks = [
    cell.highlighted ? "highlighted by the health summary" : undefined,
    cell.associated ? "holds associated items" : undefined,
    cell.changed ? "changed" : undefined,
  ].filter((mark) => mark !== undefined);
  const suffix = marks.length === 0 ? "" : `, ${marks.join(", ")}`;
  return `Rack ${cell.rack}, ${kindLabel(cell.rackKind)}, ${cell.health}${suffix}`;
}

function Cell({ cell }: { cell: OverviewCell }): JSX.Element {
  const { footprint, look } = cell;
  const x = footprint.minX;
  const y = footprint.minZ;
  const width = footprint.maxX - footprint.minX;
  const height = footprint.maxZ - footprint.minZ;
  const label = cell.label === undefined ? undefined : cellLabelLayout(footprint, cell.label);
  return (
    <g>
      <title>{cellTitle(cell)}</title>
      <rect x={x} y={y} width={width} height={height} fill={HEALTH_COLOURS[cell.health]} />
      {look.pattern !== "none" ? (
        <rect x={x} y={y} width={width} height={height} fill={`url(#${patternId(look.pattern)})`} />
      ) : null}
      {outlineStrokes(look.outline, footprint).map((s) => (
        <rect
          key={`${s.x}:${s.y}:${s.strokeWidth}`}
          x={s.x}
          y={s.y}
          width={s.width}
          height={s.height}
          fill="none"
          stroke={TEXT_COLOURS.onHealth}
          stroke-width={s.strokeWidth}
          stroke-dasharray={s.dash}
          stroke-linecap={s.round ? "round" : "butt"}
        />
      ))}
      {label !== undefined && cell.label !== undefined ? (
        <text
          x={label.x}
          y={label.y}
          font-size={label.fontSize}
          font-family="system-ui, sans-serif"
          text-anchor="middle"
          dominant-baseline="central"
          fill={TEXT_COLOURS.onHealth}
          transform={
            label.rotate === 0 ? undefined : `rotate(${label.rotate} ${label.x} ${label.y})`
          }
        >
          {cell.label}
        </text>
      ) : null}
    </g>
  );
}

/**
 * One block outline (Requirement 11, criteria 12 and 13): an unfilled dash-dot rectangle around
 * the block and its name in the cross aisle on an opaque chip of the hall floor's colour, both
 * under a `<title>` with the name. The outline takes the `name` tone of the block's Block_Tint,
 * and the label chip keeps its overlay text style (hall-polish task 44.1, Req 28.20, design
 * choice 32).
 */
function Block({ outline, stroke }: { outline: BlockOutline; stroke: string }): JSX.Element {
  const { rect, label, labelLayout: l } = outline;
  const textLength = Math.max(label.length, 1) * LABEL_CHAR_WIDTH * l.fontSize;
  const pad = BLOCK_LABEL_CHIP_PADDING;
  const transform = `rotate(${l.rotate} ${l.x} ${l.y})`;
  return (
    <g data-block-outline={outline.block}>
      <title>{label}</title>
      <rect
        x={rect.minX}
        y={rect.minZ}
        width={rect.maxX - rect.minX}
        height={rect.maxZ - rect.minZ}
        fill="none"
        stroke={stroke}
        stroke-width={BLOCK_OUTLINE_WIDTH}
        stroke-dasharray={BLOCK_OUTLINE_DASH}
        stroke-linecap="butt"
      />
      {l.fontSize > 0 ? (
        <g transform={transform}>
          <rect
            x={l.x - textLength / 2 - pad}
            y={l.y - l.fontSize / 2 - pad}
            width={textLength + 2 * pad}
            height={l.fontSize + 2 * pad}
            fill={SURFACES.panelRaised}
          />
          <text
            x={l.x}
            y={l.y}
            font-size={l.fontSize}
            font-family="system-ui, sans-serif"
            text-anchor="middle"
            dominant-baseline="central"
            fill={TEXT_COLOURS.primary}
          >
            {label}
          </text>
        </g>
      ) : null}
    </g>
  );
}

function Marks({ cells }: { cells: readonly OverviewCell[] }): JSX.Element {
  const markStyle = {
    fill: "none",
    stroke: TEXT_COLOURS.primary,
    "stroke-width": MARK_WIDTH,
    "stroke-linecap": "square" as const,
  };
  return (
    <g>
      {cells.map((cell) =>
        cell.highlighted ? (
          <path key={`h:${cell.rack}`} d={summaryBracketPath(cell.footprint)} {...markStyle} />
        ) : null,
      )}
      {cells.map((cell) =>
        cell.associated ? (
          <path key={`a:${cell.rack}`} d={associationChevronPath(cell.footprint)} {...markStyle} />
        ) : null,
      )}
      {cells.map((cell) =>
        cell.matched ? (
          <path
            key={`f:${cell.rack}`}
            d={filterMarkPath(cell.footprint)}
            data-filter-mark="true"
            {...markStyle}
            stroke-width={FILTER_MARK_WIDTH}
            stroke-linejoin="miter"
          />
        ) : null,
      )}
      {cells.map((cell) =>
        cell.changed ? (
          <path
            key={`c:${cell.rack}`}
            d={changeMarkPath(cell.footprint)}
            data-change-mark="true"
            {...markStyle}
            stroke-linecap="butt"
            stroke-dasharray={CHANGE_MARK_DASH}
          />
        ) : null,
      )}
    </g>
  );
}

/** The row of the heading and the `headerAction`. */
const HEADING_ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "8px",
  margin: "0 0 4px",
};

const HINT_TEXT =
  "Select a point to move there. With the map focused, the arrow keys move the target and Enter " +
  "moves the camera.";

/**
 * The Overview_Map; see the file header. The panel takes the width of the map, not of its column,
 * and the hint is the map's description for screen readers and its tooltip for the pointer, so
 * the pinned controls fit a 1366×768 viewport (hall-polish Requirement 11, criterion 5).
 */
export function OverviewMap(props: OverviewMapProps): JSX.Element {
  const { open = true, headerAction } = props;
  return (
    <section
      class={OVERLAY_CLASS}
      style={{ ...PANEL_STYLE, alignSelf: "flex-start" }}
      aria-labelledby={HEADING_ID}
    >
      <div style={HEADING_ROW_STYLE}>
        <h2 id={HEADING_ID} style={{ ...HEADING_STYLE, margin: 0 }}>
          Overview map
        </h2>
        {headerAction}
      </div>
      {/* The map's state lives in the body, which mounts while the map shows (Req 16.4). */}
      {open ? <OverviewMapBody {...props} /> : null}
    </section>
  );
}

/** The map below the heading: the hint, the SVG, and the cursor's live region. */
function OverviewMapBody({
  store,
  geometry,
  pose,
  registry,
  onMove,
  clock = BROWSER_CHANGE_MARK_CLOCK,
  maxSize = MAP_MAX_SIZE,
}: OverviewMapProps): JSX.Element {
  const state = store.displayed.value;
  const version = store.hallVersion.value;
  const pick = store.healthSummaryHighlight.value;
  const associations = store.associations.value;
  const decls = store.declarations.value;
  const changedRacks = useChangedRacks(state, geometry, store.equipmentChanges.value, clock);
  const dimming = store.dimming.value;
  const svgRef = useRef<SVGSVGElement>(null);
  const [cursor, setCursor] = useState<Vec2 | null>(null);
  const [focused, setFocused] = useState(false);

  const cells = useMemo((): OverviewCell[] => {
    if (state === null || geometry === null) return [];
    void version;
    const highlight: ReadonlySet<RackId> = summaryHighlight(state, geometry, pick).racks;
    const associated = associationRacks(state, geometry, associations);
    // While a Filter is active, the Racks with a matching item carry the Filter mark (Req 14.7).
    const matching = dimming.active ? dimming.matchingRacks : undefined;
    return overviewCells(
      state,
      geometry,
      decls,
      registry,
      highlight,
      associated,
      changedRacks,
      matching,
    );
  }, [state, version, geometry, pick, associations, decls, registry, changedRacks, dimming]);

  // One outline and name per block, under the cells (Requirement 11, criteria 12 and 13).
  const outlines = useMemo(
    (): BlockOutline[] => (geometry === null ? [] : blockOutlines(geometry)),
    [geometry],
  );
  // The `name` tone of each block's Block_Tint strokes its outline (Req 28.20).
  const tints = useMemo(
    (): ReadonlyMap<BlockId, BlockTint> => (geometry === null ? new Map() : blockTints(geometry)),
    [geometry],
  );

  if (state === null || geometry === null) {
    return <p style={MUTED_STYLE}>No data hall is open.</p>;
  }

  const view = mapView(geometry);
  const size = mapPixelSize(view, maxSize.width, maxSize.height);
  const { bounds } = geometry;
  const shownCursor = cursor ?? (pose === null ? geometry.entrance.position : pose.position);
  const cursorPoint: Vec2 = { x: shownCursor.x, z: shownCursor.z };

  const moveTo = (p: Vec2): void => onMove(mapMoveTarget(geometry, p));

  const onClick = (event: MouseEvent): void => {
    const svg = svgRef.current;
    if (svg === null) return;
    const box = svg.getBoundingClientRect();
    const p = clientToFloor(view, box, event.clientX, event.clientY);
    if (p === undefined) return;
    setCursor(moveMapCursor(geometry, p, 0, 0));
    moveTo(p);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const step = event.shiftKey ? CURSOR_FAST_STEP : CURSOR_STEP;
    const by: Record<string, readonly [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = by[event.key];
    if (delta !== undefined) {
      setCursor(moveMapCursor(geometry, cursorPoint, delta[0], delta[1]));
    } else if (event.key === "Enter" || event.key === " ") {
      moveTo(cursorPoint);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      <p id={HINT_ID} style={VISUALLY_HIDDEN}>
        {HINT_TEXT}
      </p>
      <p id={BLOCKS_ID} style={VISUALLY_HIDDEN}>
        {blocksDescription(outlines)}
      </p>
      <div
        role="application"
        aria-label="Overview map of the data hall"
        aria-describedby={`${HINT_ID} ${BLOCKS_ID}`}
        title={HINT_TEXT}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the application role takes the arrow keys and Enter that move the target and the camera
        tabIndex={0}
        style={{ display: "inline-block", cursor: "crosshair" }}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        <svg
          ref={svgRef}
          width={size.width}
          height={size.height}
          viewBox={viewBoxAttribute(view)}
          style={{ display: "block", background: SURFACES.panel }}
        >
          <title>Racks of the data hall by health, with the camera position</title>
          <PatternDefs />
          <rect
            x={bounds.minX}
            y={bounds.minZ}
            width={bounds.maxX - bounds.minX}
            height={bounds.maxZ - bounds.minZ}
            fill={SURFACES.panelRaised}
            stroke={TEXT_COLOURS.muted}
            stroke-width={0.05}
          />
          {outlines.map((outline) => (
            <Block
              key={outline.block}
              outline={outline}
              stroke={tints.get(outline.block)?.name ?? REGIONAL_BLOCK_TINT.name}
            />
          ))}
          {cells.map((cell) => (
            <Cell key={cell.rack} cell={cell} />
          ))}
          <Marks cells={cells} />
          {pose !== null ? (
            <polygon
              points={pointsAttribute(cameraMarkerPoints(pose))}
              fill={TEXT_COLOURS.link}
              stroke={TEXT_COLOURS.onHealth}
              stroke-width={0.08}
            />
          ) : null}
          {focused ? (
            <circle
              cx={cursorPoint.x}
              cy={cursorPoint.z}
              r={0.5}
              fill="none"
              stroke={TEXT_COLOURS.focus}
              stroke-width={0.12}
            />
          ) : null}
        </svg>
      </div>
      <p role="status" aria-live="polite" style={focused ? MUTED_STYLE : VISUALLY_HIDDEN}>
        {focused ? cursorDescription(geometry, cursorPoint) : ""}
      </p>
    </>
  );
}
