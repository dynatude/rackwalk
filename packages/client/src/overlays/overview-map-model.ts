// The pure model of the Overview_Map (hall-view tasks.md, task 14.5; Requirement 2, criteria 4
// and 5; Requirement 3, criteria 8, 9, 10, and 19; Requirement 5, criteria 4 and 17). No DOM, no
// `three`: `OverviewMap.tsx` renders what this module computes, and node tests cover the math.
//
// Coordinates. The map is an SVG whose user units are metres of the hall floor: SVG x is world x
// and SVG y is world z, so the map is the floor seen from above with the near wall (smallest z) at
// the top, without mirroring (`vec.ts` frame: x right and z down when y points at the viewer).
// `mapView` is the SVG viewBox, the walls plus `MAP_PADDING`. The SVG keeps the default
// `preserveAspectRatio` (xMidYMid meet), so `clientToFloor` undoes exactly that uniform scale and
// centring to turn a pointer position into a floor point, whatever size CSS gives the element.
//
// Moving. A selected map point becomes the camera target through `mapMoveTarget`: the point itself
// when it lies in the Walkable_Area (Req 2.5), and otherwise the nearest Walkable_Area point, so a
// click on a Rack cell or beyond a wall goes to the aisle next to it. The keyboard moves a target
// cursor over the floor with `moveMapCursor` and sends it through the same function.
//
// Cells. Each Rack of the geometry is one cell over its footprint, filled with the colour of the
// Rack's Health_State (Req 3.9). Its Rack_Kind shows as the outline and fill pattern of the
// Rack_Kind's registered Overview_Map appearance, or, where the client provides none, as the plain
// labelled cell with the Rack_Kind name (Req 3.10, 3.19; `resolveAppearance`). The outlines lie
// inside the footprint.
//
// Marks (Req 5.17). The Health_Summary highlight (Req 3.8) and the association marks (Req 5.4)
// lie outside the cell, in the aisles in front of and behind the Rack, so they never touch the
// Rack_Kind outline, the fill pattern, the label, or the Health_State colour:
// - the Health_Summary highlight is four corner brackets, close to the Rack;
// - the association mark is a chevron on each side pointing at the Rack, farther out;
// - the change mark (hall-polish Req 16.4), shown for 3 seconds on each Rack that holds an
//   Equipment item of a change set of more than 200 Health_State or Power_State changes, is a
//   dashed bar across the Rack's width on each side, farthest out (`changeMarkRacks`);
// - the Filter mark (hall-polish Req 14.7), shown while a Filter is active on each Rack that holds
//   a matching Equipment item, is a thin zigzag across the Rack's width on each side, between the
//   chevrons and the change mark.
// Both stay within the Rack's own width along the Row and within half the narrowest aisle (1.2 m),
// so the marks of neighbouring Racks and of the Row across the aisle never meet.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthState,
  KindName,
  LinkKey,
  RackId,
  RackKindPublic,
} from "@rackwalk/contract";
import type { BlockId } from "../geometry/blocks.js";
import {
  CAMERA_BODY,
  clampToWalkable,
  type HallGeometry,
  isWalkable,
  type Pose,
} from "../geometry/place-hall.js";
import { clampToRect, type Rect, type Vec2 } from "../geometry/vec.js";
import { rackHealthState } from "../health/displayed-health.js";
import {
  type AppearanceRegistry,
  type OverviewLook,
  type OverviewOutline,
  plainFallback,
  resolveAppearance,
} from "../render-model/appearances.js";
import { CHANGE_PULSE_MAX } from "../render-model/change-pulse.js";
import { NO_AVAILABILITY_ZONE_TEXT } from "../render-model/static-hall.js";
import type { AssociationResult } from "../selection/associations.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";

// ---- View and coordinates ---------------------------------------------------------------------

/** The margin around the walls, in metres. */
export const MAP_PADDING = 1;

/** The SVG viewBox, in metres: x is world x, y is world z. */
export interface MapView {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/** A point in SVG user units. */
export interface SvgPoint {
  x: number;
  y: number;
}

/** The rendered box of the SVG element, as `getBoundingClientRect` gives it. */
export interface ElementBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The viewBox of the map: the walls of the hall plus `padding` metres on every side. */
export function mapView(geometry: Pick<HallGeometry, "bounds">, padding = MAP_PADDING): MapView {
  const { bounds } = geometry;
  return {
    minX: bounds.minX - padding,
    minY: bounds.minZ - padding,
    width: bounds.maxX - bounds.minX + 2 * padding,
    height: bounds.maxZ - bounds.minZ + 2 * padding,
  };
}

/** The `viewBox` attribute of the view. */
export function viewBoxAttribute(view: MapView): string {
  return `${view.minX} ${view.minY} ${view.width} ${view.height}`;
}

/** The SVG point of a floor point. */
export function toSvg(p: Vec2): SvgPoint {
  return { x: p.x, y: p.z };
}

/** The pixel size of the map that fits in `maxWidth` by `maxHeight` and keeps the view's aspect. */
export function mapPixelSize(
  view: MapView,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  if (view.width <= 0 || view.height <= 0) return { width: maxWidth, height: maxHeight };
  const scale = Math.min(maxWidth / view.width, maxHeight / view.height);
  return { width: view.width * scale, height: view.height * scale };
}

/**
 * The floor point under the client position (`clientX`, `clientY`) on an SVG element rendered in
 * `box` with the view as its viewBox and the default xMidYMid meet scaling. Undefined for an
 * element of no size.
 */
export function clientToFloor(
  view: MapView,
  box: ElementBox,
  clientX: number,
  clientY: number,
): Vec2 | undefined {
  if (box.width <= 0 || box.height <= 0 || view.width <= 0 || view.height <= 0) return undefined;
  const scale = Math.min(box.width / view.width, box.height / view.height);
  const offsetX = (box.width - view.width * scale) / 2;
  const offsetY = (box.height - view.height * scale) / 2;
  return {
    x: view.minX + (clientX - box.left - offsetX) / scale,
    z: view.minY + (clientY - box.top - offsetY) / scale,
  };
}

/**
 * The camera target of a selected map point: the point when it lies in the Walkable_Area and keeps
 * the Camera_Body (Req 2.5; hall-polish Requirement 45, criterion 1), and otherwise the nearest
 * point that does.
 */
export function mapMoveTarget(geometry: HallGeometry, p: Vec2): Vec2 {
  return isWalkable(geometry, p, CAMERA_BODY) ? p : clampToWalkable(geometry, p, CAMERA_BODY);
}

/**
 * The text of the keyboard target cursor: its distance from the left and near walls and where
 * Enter moves the camera, so the cursor reads without the map.
 */
export function cursorDescription(geometry: HallGeometry, cursor: Vec2): string {
  const across = (cursor.x - geometry.bounds.minX).toFixed(1);
  const deep = (cursor.z - geometry.bounds.minZ).toFixed(1);
  const where = isWalkable(geometry, cursor)
    ? "Enter moves the camera here."
    : "Inside a row of racks; Enter moves the camera to the nearest aisle.";
  return `Target ${across} m from the left wall and ${deep} m from the near wall. ${where}`;
}

/** The keyboard step of the target cursor, in metres, and the step with Shift. */
export const CURSOR_STEP = 1;
export const CURSOR_FAST_STEP = 5;

/** The target cursor moved by (`dx`, `dz`) metres, kept inside the walls. */
export function moveMapCursor(
  geometry: Pick<HallGeometry, "bounds">,
  cursor: Vec2,
  dx: number,
  dz: number,
): Vec2 {
  return clampToRect(geometry.bounds, { x: cursor.x + dx, z: cursor.z + dz });
}

// ---- The camera marker ------------------------------------------------------------------------

/** The length of the camera marker along the heading, in metres. */
export const CAMERA_MARKER_LENGTH = 1.4;
/** The width of the camera marker across the heading, in metres. */
export const CAMERA_MARKER_WIDTH = 1;

/**
 * The camera marker (Req 2.4): an arrowhead over the camera's floor position whose tip points
 * along the heading (forward is (sin h, cos h) in x and z, `vec.ts`), as SVG points: the tip, one
 * back corner, the notch behind the position, and the other back corner.
 */
export function cameraMarkerPoints(
  pose: Pose,
  length = CAMERA_MARKER_LENGTH,
  width = CAMERA_MARKER_WIDTH,
): SvgPoint[] {
  const fx = Math.sin(pose.heading);
  const fz = Math.cos(pose.heading);
  // A floor direction perpendicular to forward.
  const rx = fz;
  const rz = -fx;
  const { x, z } = pose.position;
  const at = (along: number, across: number): SvgPoint => ({
    x: x + fx * along + rx * across,
    y: z + fz * along + rz * across,
  });
  return [
    at(length * 0.6, 0),
    at(-length * 0.4, width / 2),
    at(-length * 0.15, 0),
    at(-length * 0.4, -width / 2),
  ];
}

/** SVG `points` text of a list of points. */
export function pointsAttribute(points: readonly SvgPoint[]): string {
  return points.map((p) => `${round(p.x)},${round(p.y)}`).join(" ");
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ---- Rack cells -------------------------------------------------------------------------------

/** One Rack on the map. */
export interface OverviewCell {
  rack: RackId;
  rackKind: KindName;
  footprint: Rect;
  /** The Rack's Health_State, the colour of its cell (Req 3.9). */
  health: HealthState;
  /** The outline and fill pattern of the Rack_Kind's appearance, or of the plain cell. */
  look: OverviewLook;
  /** The Rack_Kind name on a plain labelled cell (Req 3.19); undefined for an appearance. */
  label: string | undefined;
  /** Whether the Rack carries the Health_Summary highlight (Req 3.8). */
  highlighted: boolean;
  /** Whether the Rack carries the association mark (Req 5.4). */
  associated: boolean;
  /** Whether the Rack carries the change mark (hall-polish Req 16.4). */
  changed: boolean;
  /** Whether the Rack carries the Filter mark: a Filter is active and it holds a match (Req 14.7). */
  matched: boolean;
}

/** The Rack_Kinds of the declarations by name; the first declaration of a name wins. */
export function rackKindIndex(
  decls: readonly ExtensionDeclarationPublic[],
): ReadonlyMap<KindName, RackKindPublic> {
  const index = new Map<KindName, RackKindPublic>();
  for (const decl of decls) {
    for (const kind of decl.rackKinds) {
      if (!index.has(kind.name)) index.set(kind.name, kind);
    }
  }
  return index;
}

/**
 * The look and label of a Rack_Kind: its registered appearance, or the plain labelled cell where
 * the registry provides none or no declaration names the Rack_Kind (`index` from `rackKindIndex`).
 */
export function rackKindLook(
  rackKind: KindName,
  index: ReadonlyMap<KindName, RackKindPublic>,
  registry: AppearanceRegistry,
): { look: OverviewLook; label: string | undefined } {
  const declared = index.get(rackKind);
  const resolved =
    declared === undefined
      ? undefined
      : resolveAppearance({ category: "overview", kind: declared }, registry);
  if (resolved?.source === "appearance") {
    const { outline, pattern } = resolved.appearance;
    return { look: { outline, pattern }, label: undefined };
  }
  const plain = resolved?.source === "plain" ? resolved.plain : plainFallback("overview", rackKind);
  return { look: { outline: plain.outline, pattern: plain.pattern }, label: plain.label };
}

/**
 * The cells of every Rack of the geometry, in the geometry's order, with the Health_Summary
 * highlight on the Racks of `highlightRacks` and the association mark on those of
 * `associationRacks`.
 */
export function overviewCells(
  state: Pick<DisplayedState, "health">,
  geometry: Pick<HallGeometry, "racks">,
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
  highlightRacks: ReadonlySet<RackId>,
  associationRacks: ReadonlySet<RackId>,
  changedRacks: ReadonlySet<RackId> = NO_RACKS,
  matchingRacks: ReadonlySet<RackId> = NO_RACKS,
): OverviewCell[] {
  const index = rackKindIndex(decls);
  const looks = new Map<KindName, { look: OverviewLook; label: string | undefined }>();
  const cells: OverviewCell[] = [];
  for (const rack of geometry.racks.values()) {
    let look = looks.get(rack.rackKind);
    if (look === undefined) {
      look = rackKindLook(rack.rackKind, index, registry);
      looks.set(rack.rackKind, look);
    }
    cells.push({
      rack: rack.id,
      rackKind: rack.rackKind,
      footprint: rack.footprint,
      health: rackHealthState(state, rack.id),
      look: look.look,
      label: look.label,
      highlighted: highlightRacks.has(rack.id),
      associated: associationRacks.has(rack.id),
      changed: changedRacks.has(rack.id),
      matched: matchingRacks.has(rack.id),
    });
  }
  return cells;
}

const NO_RACKS: ReadonlySet<RackId> = new Set();

/**
 * The Racks that carry the change mark for one change set (hall-polish Req 16.4): none while it
 * changed the Health_State or Power_State of at most `max` Equipment items, which all get the
 * Change_Pulse; above that, every Rack of the geometry that holds one of them.
 */
export function changeMarkRacks(
  state: DisplayedState,
  geometry: Pick<HallGeometry, "racks">,
  changed: readonly EntityKey[],
  max: number = CHANGE_PULSE_MAX,
): Set<RackId> {
  const racks = new Set<RackId>();
  if (changed.length <= max) return racks;
  for (const key of changed) {
    if (!isEquipmentResolved(state, key)) continue;
    const rack = state.placements.get(key)?.rack;
    if (rack !== undefined && geometry.racks.has(rack)) racks.add(rack);
  }
  return racks;
}

/**
 * The Racks that carry the association mark (Req 5.4): those that hold an Equipment item with the
 * Association_Highlight, the Equipment of a Component with it, or the Equipment of a Component
 * that a Link with it connects. Only drawable Equipment in a Rack of the geometry counts.
 */
export function associationRacks(
  state: DisplayedState,
  geometry: Pick<HallGeometry, "racks">,
  result: Pick<AssociationResult, "highlighted">,
): Set<RackId> {
  const racks = new Set<RackId>();
  const addRackOf = (entityKey: EntityKey): void => {
    if (!isEquipmentResolved(state, entityKey)) return;
    const rack = state.placements.get(entityKey)?.rack;
    if (rack !== undefined && geometry.racks.has(rack)) racks.add(rack);
  };
  const addComponent = (key: ComponentKey): void => {
    const component = state.components.get(key);
    if (component !== undefined) addRackOf(component.entityKey);
  };
  for (const key of result.highlighted) {
    if (state.entities.has(key as EntityKey)) {
      addRackOf(key as EntityKey);
    } else if (state.components.has(key as ComponentKey)) {
      addComponent(key as ComponentKey);
    } else {
      const link = state.links.get(key as LinkKey);
      if (link !== undefined) {
        addComponent(link.endpoints[0]);
        addComponent(link.endpoints[1]);
      }
    }
  }
  return racks;
}

// ---- Outlines and marks -----------------------------------------------------------------------

/** One stroked rectangle of a Rack_Kind outline, inside the footprint. */
export interface OutlineStroke {
  x: number;
  y: number;
  width: number;
  height: number;
  strokeWidth: number;
  /** SVG `stroke-dasharray`; undefined for a continuous line. */
  dash: string | undefined;
  /** Round caps make the zero-length dashes of a dotted outline into dots. */
  round: boolean;
}

/** The stroke width of a regular outline, in metres. */
export const OUTLINE_WIDTH = 0.06;

/** The rectangle inset by `inset` on every side, never inverted. */
function insetRect(
  r: Rect,
  inset: number,
): { x: number; y: number; width: number; height: number } {
  const width = Math.max(r.maxX - r.minX - 2 * inset, 0);
  const height = Math.max(r.maxZ - r.minZ - 2 * inset, 0);
  return { x: r.minX + inset, y: r.minZ + inset, width, height };
}

function stroke(
  footprint: Rect,
  strokeWidth: number,
  inset: number,
  dash: string | undefined = undefined,
  roundCaps = false,
): OutlineStroke {
  return { ...insetRect(footprint, inset), strokeWidth, dash, round: roundCaps };
}

/**
 * The strokes of a Rack_Kind outline over the footprint (Req 3.10): every stroke lies inside the
 * footprint, so the marks outside it stay apart from it.
 */
export function outlineStrokes(outline: OverviewOutline, footprint: Rect): OutlineStroke[] {
  const w = OUTLINE_WIDTH;
  switch (outline) {
    case "solid":
      return [stroke(footprint, w, w / 2)];
    case "double":
      return [stroke(footprint, 0.04, 0.02), stroke(footprint, 0.04, 0.12)];
    case "dashed":
      return [stroke(footprint, w, w / 2, "0.16 0.08")];
    case "dotted":
      return [stroke(footprint, w, w, "0 0.12", true)];
    case "thick":
      return [stroke(footprint, 0.14, 0.07)];
  }
}

// ---- Labels -----------------------------------------------------------------------------------

/** The share of the font size that one character takes along the line, a sans-serif average. */
export const LABEL_CHAR_WIDTH = 0.6;
/** The largest label font size, in metres. */
export const LABEL_MAX_SIZE = 0.3;
/** The margin between a label and the footprint's edges, in metres. */
export const LABEL_MARGIN = 0.08;

/** Where and how large the Rack_Kind label of a plain cell is drawn (Req 3.19). */
export interface LabelLayout {
  /** The centre of the text, in SVG user units. */
  x: number;
  y: number;
  fontSize: number;
  /** The rotation about the centre, in degrees: 90 runs the text along the longer z side. */
  rotate: 0 | 90;
}

/**
 * The label of `text` centred in the footprint, along its longer side, at the largest font size
 * at which the text fits inside the margins (one line, `LABEL_CHAR_WIDTH` per character).
 */
export function cellLabelLayout(footprint: Rect, text: string): LabelLayout {
  const width = footprint.maxX - footprint.minX;
  const depth = footprint.maxZ - footprint.minZ;
  const rotate = depth > width ? 90 : 0;
  const along = Math.max((rotate === 90 ? depth : width) - 2 * LABEL_MARGIN, 0);
  const across = Math.max((rotate === 90 ? width : depth) - 2 * LABEL_MARGIN, 0);
  const chars = Math.max(text.length, 1);
  const fontSize = Math.min(LABEL_MAX_SIZE, across, along / (chars * LABEL_CHAR_WIDTH));
  return {
    x: (footprint.minX + footprint.maxX) / 2,
    y: (footprint.minZ + footprint.maxZ) / 2,
    fontSize: Math.floor(fontSize * 1000) / 1000,
    rotate,
  };
}

// ---- Block outlines ---------------------------------------------------------------------------

/** The largest font size of a block's label, in metres. */
export const BLOCK_LABEL_MAX_SIZE = 1.0;
/** The stroke width of a block outline, in metres. */
export const BLOCK_OUTLINE_WIDTH = 0.1;
/**
 * The dash-dot pattern of a block outline, in metres: no Rack_Kind outline and no mark uses it
 * (Requirement 11, criterion 13).
 */
export const BLOCK_OUTLINE_DASH = "0.9 0.25 0.1 0.25";
/**
 * The padding of the opaque chip behind a block label, in metres, on each side of the text. It
 * equals `LABEL_MARGIN`, so the chip stays within the cross aisle and the outline.
 */
export const BLOCK_LABEL_CHIP_PADDING: number = LABEL_MARGIN;

/** The outline and name of one block on the Overview_Map (Requirement 11, criteria 12 and 13). */
export interface BlockOutline {
  block: BlockId;
  /** `BlockPlacement.outline`: a / 2 inside the side walls, a / 2 beyond the block's Row span. */
  rect: Rect;
  /** The Availability_Zone name, or `NO_AVAILABILITY_ZONE_TEXT` for the Regional_Block. */
  label: string;
  /** In the cross aisle, rotated 90 degrees to run along the hall from `rect.minZ + a`. */
  labelLayout: LabelLayout;
}

/**
 * One outline per block of the geometry, in hall order. The label is centred across the cross
 * aisle and starts `a` (the aisle width) after the outline's near edge, at the largest size up to
 * `BLOCK_LABEL_MAX_SIZE` that fits within the cross aisle less `LABEL_MARGIN` on each side and
 * within the rest of the outline's length. A block whose Rows hold no Rack still gets one.
 */
export function blockOutlines(
  geometry: Pick<HallGeometry, "blocks" | "crossAisle" | "options">,
): BlockOutline[] {
  const a = geometry.options.aisleWidth;
  const { crossAisle } = geometry;
  const across = Math.max(crossAisle.maxX - crossAisle.minX - 2 * LABEL_MARGIN, 0);
  const centreX = (crossAisle.minX + crossAisle.maxX) / 2;
  return geometry.blocks.map((block) => {
    const rect = block.outline;
    const label = block.availabilityZone ?? NO_AVAILABILITY_ZONE_TEXT;
    const start = rect.minZ + a;
    const along = Math.max(rect.maxZ - start - LABEL_MARGIN, 0);
    const chars = Math.max(label.length, 1);
    const size = Math.min(BLOCK_LABEL_MAX_SIZE, across, along / (chars * LABEL_CHAR_WIDTH));
    const fontSize = Math.floor(size * 1000) / 1000;
    return {
      block: block.id,
      rect,
      label,
      labelLayout: {
        x: centreX,
        y: start + (chars * LABEL_CHAR_WIDTH * fontSize) / 2,
        fontSize,
        rotate: 90,
      },
    };
  });
}

/** The distances of the marks from the Rack's front and rear edges, in metres. */
export const BRACKET_NEAR = 0.04;
export const BRACKET_FAR = 0.25;
export const BRACKET_ARM = 0.2;
export const CHEVRON_NEAR = 0.33;
export const CHEVRON_FAR = 0.55;
export const CHEVRON_HALF_WIDTH = 0.2;
/** The stroke width of both marks, in metres. */
export const MARK_WIDTH = 0.07;
/** The distance of the change mark from the Rack's front and rear edges, in metres. */
export const CHANGE_MARK_DISTANCE = 0.75;
/** The SVG `stroke-dasharray` of the change mark: a dashed bar, unlike the other marks. */
export const CHANGE_MARK_DASH = "0.12 0.08";
/** The distance of the Filter mark's centre line from the Rack's front and rear edges, in metres. */
export const FILTER_MARK_DISTANCE = 0.65;
/** The half height of the Filter mark's zigzag, in metres. */
export const FILTER_MARK_AMPLITUDE = 0.03;
/** The length along x of each stroke of the Filter mark's zigzag, about, in metres. */
export const FILTER_MARK_STEP = 0.08;
/** The stroke width of the Filter mark, thinner than the other marks, in metres. */
export const FILTER_MARK_WIDTH = 0.03;

/**
 * The Filter mark of a Rack that holds a matching Equipment item (hall-polish Req 14.7): a zigzag
 * across the Rack's width in the aisle in front of and behind the footprint, clear of the
 * chevrons and the change mark, as one SVG path. Its pattern differs from the brackets, the
 * chevrons, and the dashed bar.
 */
export function filterMarkPath(footprint: Rect): string {
  const width = footprint.maxX - footprint.minX;
  const steps = Math.max(2, Math.round(width / FILTER_MARK_STEP));
  const parts: string[] = [];
  for (const [edge, out] of [
    [footprint.minZ, -1],
    [footprint.maxZ, 1],
  ] as const) {
    const z = edge + out * FILTER_MARK_DISTANCE;
    let d = `M${round(footprint.minX)} ${round(z + FILTER_MARK_AMPLITUDE)}`;
    for (let i = 1; i <= steps; i++) {
      const x = footprint.minX + (width * i) / steps;
      const y = z + (i % 2 === 0 ? FILTER_MARK_AMPLITUDE : -FILTER_MARK_AMPLITUDE);
      d += `L${round(x)} ${round(y)}`;
    }
    parts.push(d);
  }
  return parts.join("");
}

/**
 * The change mark of a Rack (hall-polish Req 16.4): a dashed bar across the Rack's width in the
 * aisle in front of and behind the footprint, beyond the chevrons, as one SVG path.
 */
export function changeMarkPath(footprint: Rect): string {
  const parts: string[] = [];
  for (const [edge, out] of [
    [footprint.minZ, -1],
    [footprint.maxZ, 1],
  ] as const) {
    const z = round(edge + out * CHANGE_MARK_DISTANCE);
    parts.push(`M${round(footprint.minX)} ${z}H${round(footprint.maxX)}`);
  }
  return parts.join("");
}

/**
 * The Health_Summary highlight of a Rack (Req 3.8): four corner brackets in the aisles in front of
 * and behind the footprint, as one SVG path.
 */
export function summaryBracketPath(footprint: Rect): string {
  const arm = Math.min(BRACKET_ARM, (footprint.maxX - footprint.minX) / 2);
  const parts: string[] = [];
  for (const [edge, out] of [
    [footprint.minZ, -1],
    [footprint.maxZ, 1],
  ] as const) {
    const corner = edge + out * BRACKET_FAR;
    const tipZ = edge + out * BRACKET_NEAR;
    parts.push(
      `M${round(footprint.minX + arm)} ${round(corner)}H${round(footprint.minX)}V${round(tipZ)}`,
      `M${round(footprint.maxX - arm)} ${round(corner)}H${round(footprint.maxX)}V${round(tipZ)}`,
    );
  }
  return parts.join("");
}

/**
 * The association mark of a Rack (Req 5.4): a chevron on each side of the footprint, in the aisle
 * beyond the brackets, pointing at the Rack, as one SVG path.
 */
export function associationChevronPath(footprint: Rect): string {
  const cx = (footprint.minX + footprint.maxX) / 2;
  const half = Math.min(CHEVRON_HALF_WIDTH, (footprint.maxX - footprint.minX) / 2);
  const parts: string[] = [];
  for (const [edge, out] of [
    [footprint.minZ, -1],
    [footprint.maxZ, 1],
  ] as const) {
    const back = edge + out * CHEVRON_FAR;
    const tip = edge + out * CHEVRON_NEAR;
    parts.push(
      `M${round(cx - half)} ${round(back)}L${round(cx)} ${round(tip)}L${round(cx + half)} ${round(back)}`,
    );
  }
  return parts.join("");
}
