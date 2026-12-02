// The instance data of the drawn Components (hall-view tasks.md, task 15.4; design choices 5, 15,
// and 16; Requirement 3, criterion 18; Requirement 10, criteria 1 to 4). Pure: no `three`, no DOM
// (design choice 3). `renderer/component-layer.ts` uploads what this module computes.
//
// Each Component of `visibleComponents` becomes one instance:
// - a marker on the face of its Equipment that its Panel_Face names, centred on the Component's
//   position (`componentPosition`, the centre of its cell of `componentCell`), sized to fit its
//   cell, in its Component_Kind's appearance or, where the Rackwalk_Client provides none, as the
//   plain marker (`resolveAppearance`);
// - the Health_State colour of `HEALTH_COLOURS` on the marker and the Health_State icon shape of
//   `HEALTH_ICON_SHAPE` (`health-icons.ts`) on the marker's front (Requirement 3, criterion 18);
// - a label below the marker, in front of the plate at `LABEL_FACE_OFFSET`, fitted to the label
//   box of its cell (`labelBox`; shrunk only where it does not fit), with a 9 mm em (design choice
//   15), of the label and value of each field
//   that the Extension_Declaration marks for display for the Component_Kind (Requirement 10,
//   criterion 4), led by the Component_Kind's name for a plain marker (Requirement 10, criterion 3);
// - where the Component's appearance gives a `stateCue`, the cue glyph of `state-cues.ts` beside
//   the Health_State icon on the marker's front (network-topology design choice 12; Requirement
//   10, criteria 4 and 5): the symbol of the text of the Component's value of the cue's field, or
//   the symbol of the value `Unknown` where the Component reports no value of the field or a value
//   that the cue gives no symbol. The icon and the glyph then share the marker's front side by
//   side, the icon on the left, so both fit on the marker whatever the cell size. A plain marker
//   has no cue;
// - where the appearance gives a `trafficMark` and the Capability_Set reports both of its fields
//   (`trafficMarkShown`, hall-polish task 32.6; Requirement 26, criterion 17), the traffic mark
//   beside the marker (`trafficMarkRect`): an inbound row above an outbound row of pips, drawn as
//   the Quantity_Gauges are, and as empty outlines while the context's `activityStale` holds
//   (criterion 18). Where the cell leaves no room beside the marker, no mark is drawn.
//
// The marker's centre is also the point of the per-instance distance test in the vertex shader,
// the same point that `visibleComponents` measures against the effective Component_Draw_Distance.
//
// Incremental rebuild (task 15.6): `buildComponentInstances` takes the previous set and the keys
// that a change set named. It reuses the previous instance of every key that the change set does
// not name, directly or through its entity's key, while the instance's Component record, Health_State
// entry, and Equipment geometry are the same objects as before, and builds the others anew. The
// reducer replaces records and entries whole (`displayed-state.ts`), so the identity checks catch
// every change that a caller did not name. A new value of a state cue's field arrives in a new
// Component record, so the rebuilt instance reads its cue symbol from the new value.
import type {
  ComponentKey,
  ComponentKindPublic,
  EntityKey,
  ExtensionDeclarationPublic,
  FieldValue,
  FieldValues,
  HealthEntry,
  HealthState,
  ItemKey,
  KindName,
  PanelFace,
  WireComponent,
} from "@rackwalk/contract";
import {
  type ComponentArea,
  type ComponentCell,
  cellPoint,
  cellRect,
  componentArea,
  componentCell,
  componentFace,
} from "../geometry/component-position.js";
import type { EquipmentGeometry, HallGeometry } from "../geometry/place-hall.js";
import {
  add3,
  type Mat4,
  mat4FromBasis,
  type PlaneRect,
  scale3,
  type Vec3,
} from "../geometry/vec.js";
import { componentHealth } from "../health/displayed-health.js";
import { HEALTH_COLOURS, TEXT_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear, type TextBounds, type TextLabel } from "../renderer/glyph-layout.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { trafficMarkShown } from "./activity.js";
import {
  type AppearanceRegistry,
  type ResolvedAppearance,
  resolveAppearance,
  type StateCue,
  type TrafficMark,
} from "./appearances.js";
import { type DimSource, dimColour, dimFactorOf, isDimmed } from "./dim.js";
import { gaugeQuads, type QuadInstance } from "./equipment-instances.js";
import { HEALTH_ICON_INDEX, HEALTH_ICON_SHAPE, type HealthIconShape } from "./health-icons.js";
import { type GaugeRect, layoutTrafficMark } from "./quantity.js";
import { CUE_SYMBOL_INDEX, type CueSymbol, isCueSymbol } from "./state-cues.js";

// ---- Dimensions -------------------------------------------------------------------------------

/** The em height of a Component label, in metres (design choice 15). */
export const COMPONENT_LABEL_HEIGHT = 0.009;
/** The largest marker edge, in metres: about the size of a network port. */
export const MAX_MARKER_SIZE = 0.016;
/** The share of its cell's width that a marker may take. */
export const MARKER_CELL_WIDTH_SHARE = 0.8;
/** The share of its cell's height that a marker may take; the rest holds the label. */
export const MARKER_CELL_HEIGHT_SHARE = 0.5;
/** The depth of a marker along the face normal, in metres; it is centred on the Component position. */
export const MARKER_DEPTH = 0.006;
/** The Health_State icon's edge as a share of the marker edge. */
export const ICON_MARKER_SHARE = 0.7;
/** How far the icon stands in front of the marker's front surface, in metres. */
export const ICON_STANDOFF = 0.0005;
/** On a marker with a state cue: the edge of the icon and of the cue glyph, as a share of the marker edge. */
export const CUED_GLYPH_MARKER_SHARE = 0.46;
/** On a marker with a state cue: how far the icon (left) and the glyph (right) sit off the marker centre, as a share of the marker edge. */
export const CUED_GLYPH_OFFSET_SHARE = 0.25;
/** The value of a cue's field whose symbol the cue shows where the Component reports no value. */
export const CUE_UNKNOWN_VALUE = "Unknown";
/** The gap between a marker and its label, in metres. */
export const LABEL_GAP = 0.001;
/**
 * How far a label stands off its Equipment face, in metres. The order of the offsets off the
 * face is `PLATE_OFFSET` (1.5 mm) < `INDICATOR_OFFSET` (3 mm) < `TEXT_OFFSET` (3.5 mm) <
 * `LABEL_FACE_OFFSET` (4 mm) ≤ `COMPONENT_FACE_OFFSET` (5 mm): the label stands in front of the
 * plate and of every piece of face furniture, and behind the Component position.
 */
export const LABEL_FACE_OFFSET = 0.004;
/** The gap between a label box and the left and right edges of its cell, in metres. */
export const LABEL_SIDE_GAP = 0.001;
/** The separator between the parts of a label; U+00B7 is in the glyph atlas. */
export const LABEL_SEPARATOR = " \u00b7 ";
/** The text of a field marked for display whose value the item does not report. */
export const FIELD_NOT_REPORTED = "not reported";
/** The widest a traffic mark gets, as a share of the marker edge (hall-polish Req 26.17). */
export const TRAFFIC_MARK_WIDTH_SHARE = 0.8;
/** The narrowest traffic mark that is drawn, in metres; a narrower free width draws none. */
export const TRAFFIC_MARK_MIN_WIDTH = 0.001;
/** The width of the outline bars of a traffic mark row, as a share of the row height. */
export const TRAFFIC_OUTLINE_SHARE = 0.12;

// ---- Health_State icons -----------------------------------------------------------------------
// The icon on a drawn Component takes its shape from the shared table of `health-icons.ts`, the
// shapes beside the Status_LEDs and the Rack_Beacons (Requirement 3, criteria 4 and 18).

/** The colour of the icon drawn on a marker in its Health_State colour. */
export const ICON_COLOUR = TEXT_COLOURS.onHealth;
/** The colour of the Component labels on the dark Equipment faces. */
export const LABEL_COLOUR = TEXT_COLOURS.primary;

// ---- Instances --------------------------------------------------------------------------------

/** What the builders read besides the state and the geometry. */
export interface ComponentInstanceContext {
  /** The public Extension_Declarations of the Data_Hall list. */
  declarations: readonly ExtensionDeclarationPublic[];
  registry: AppearanceRegistry;
  /**
   * Whether the Activity_Values of the Cloud_Connection are stale, so the traffic marks draw as
   * empty outlines (hall-polish Req 26.18); absent: not stale.
   */
  activityStale?: boolean;
}

/** The shape group of the plain marker. */
export const PLAIN_MARKER_SHAPE = "plain";

/** The shape group of a registered marker style. */
export function markerShapeKey(markerStyle: string): string {
  return `style:${markerStyle}`;
}

/** One drawn Component. */
export interface ComponentInstance {
  key: ComponentKey;
  entityKey: EntityKey;
  kind: KindName;
  panelFace: PanelFace;
  /** The Component's position (`componentPosition`): the marker centre and the distance-test point. */
  center: Vec3;
  /** The face frame: `right` and `up` span the face, `normal` points away from the Rack. */
  right: Vec3;
  up: Vec3;
  normal: Vec3;
  /** The marker edge, in metres. */
  size: number;
  health: HealthState;
  /** The Health_State colour, `#rrggbb`. */
  colour: string;
  icon: HealthIconShape;
  /** The state-cue symbol drawn beside the icon; absent when the appearance gives no cue. */
  cue: CueSymbol | undefined;
  appearance: ResolvedAppearance<"component">;
  /** Instances of one shape group share one mesh: `PLAIN_MARKER_SHAPE` or `markerShapeKey(style)`. */
  shapeKey: string;
  /** The label below the marker; absent when it would hold no text. */
  label: TextLabel | undefined;
  /**
   * The quads of the traffic mark beside the marker (`trafficMarkQuads`): the outline bars and
   * pips of its inbound and outbound rows; empty where none is laid out (hall-polish Req 26.17).
   */
  traffic: readonly QuadInstance[];
  /** The records the instance was built from, for the reuse check. */
  sources: {
    component: WireComponent;
    health: HealthEntry;
    equipment: EquipmentGeometry;
    /** The displayed Capability_Set, which decides whether the traffic mark is laid out. */
    capabilitySet: DisplayedState["capabilitySet"];
  };
}

/** The instances of one frame, in the order of their keys, and the context they were built in. */
export interface ComponentInstanceSet {
  context: ComponentInstanceContext;
  instances: ComponentInstance[];
  byKey: ReadonlyMap<ComponentKey, ComponentInstance>;
}

/** The public declaration of the Component_Kind, where an enabled Extension declares it. */
export function componentKindOf(
  declarations: readonly ExtensionDeclarationPublic[],
  kind: KindName,
): ComponentKindPublic | undefined {
  for (const decl of declarations) {
    const found = decl.componentKinds.find((k) => k.name === kind);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The text of one field value: a list joined by commas, a flag as yes or no. */
export function fieldValueText(value: FieldValue | undefined): string {
  if (value === undefined) return FIELD_NOT_REPORTED;
  if (Array.isArray(value)) return value.map((v) => fieldValueText(v)).join(", ");
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

/** "Label: value" for each field that the kind marks for display, in declaration order. */
export function displayFieldTexts(
  kind: Pick<ComponentKindPublic, "fields"> | undefined,
  values: FieldValues,
): string[] {
  if (kind === undefined) return [];
  return kind.fields
    .filter((field) => field.forDisplay === true)
    .map((field) => {
      const value = Object.hasOwn(values, field.name) ? values[field.name] : undefined;
      return `${field.label}: ${fieldValueText(value)}`;
    });
}

/** The label text of a Component: the kind name for a plain marker, then the display fields. */
export function componentLabelText(
  component: Pick<WireComponent, "kind" | "fields">,
  kind: Pick<ComponentKindPublic, "fields"> | undefined,
  plain: boolean,
): string {
  const parts = displayFieldTexts(kind, component.fields);
  if (plain) parts.unshift(component.kind);
  return parts.join(LABEL_SEPARATOR);
}

/**
 * The cue symbol that a state cue shows for the Component's field values: the symbol of the text
 * (`fieldValueText`) of the value of the cue's field, or else the symbol of `CUE_UNKNOWN_VALUE`,
 * where the Component reports no value of the field or a value without a symbol. Undefined
 * without a cue, or when neither symbol is a cue symbol.
 */
export function cueSymbolOf(cue: StateCue | undefined, values: FieldValues): CueSymbol | undefined {
  if (cue === undefined) return undefined;
  const value = Object.hasOwn(values, cue.field) ? values[cue.field] : undefined;
  const text = value === undefined ? CUE_UNKNOWN_VALUE : fieldValueText(value);
  const symbol = Object.hasOwn(cue.symbols, text) ? cue.symbols[text] : undefined;
  if (symbol !== undefined && isCueSymbol(symbol)) return symbol;
  const unknown = Object.hasOwn(cue.symbols, CUE_UNKNOWN_VALUE)
    ? cue.symbols[CUE_UNKNOWN_VALUE]
    : undefined;
  return unknown !== undefined && isCueSymbol(unknown) ? unknown : undefined;
}

/** The marker edge that fits the given cell of the Component area's grid. */
export function markerSize(
  area: Pick<ComponentArea, "u0" | "u1" | "v0" | "v1">,
  cell: Pick<ComponentCell, "columns" | "rows" | "column" | "row">,
): number {
  const rect = cellRect(area, cell);
  const cellWidth = rect.u1 - rect.u0;
  const cellHeight = rect.v1 - rect.v0;
  return Math.min(
    MAX_MARKER_SIZE,
    cellWidth * MARKER_CELL_WIDTH_SHARE,
    cellHeight * MARKER_CELL_HEIGHT_SHARE,
  );
}

/**
 * The label box of a Component's cell: from the marker's bottom edge down to the cell's bottom,
 * and the cell's width inset by `LABEL_SIDE_GAP` on each side. `drop` is how far the label anchor
 * sits below the cell centre: `size/2 + LABEL_GAP + COMPONENT_LABEL_HEIGHT/2` when the box is at
 * least `LABEL_GAP + COMPONENT_LABEL_HEIGHT` tall, else the box's vertical centre. `bounds` holds
 * the box relative to the anchor.
 */
export function labelBox(
  area: Pick<ComponentArea, "u0" | "u1" | "v0" | "v1">,
  cell: Pick<ComponentCell, "columns" | "rows" | "column" | "row">,
  size: number,
): { drop: number; bounds: TextBounds } {
  const rect = cellRect(area, cell);
  const uc = area.u0 + ((cell.column + 0.5) / cell.columns) * (area.u1 - area.u0);
  const vc = area.v1 - ((cell.row + 0.5) / cell.rows) * (area.v1 - area.v0);
  const top = vc - size / 2;
  const bottom = rect.v0;
  const drop =
    top - bottom >= LABEL_GAP + COMPONENT_LABEL_HEIGHT
      ? size / 2 + LABEL_GAP + COMPONENT_LABEL_HEIGHT / 2
      : vc - (top + bottom) / 2;
  const anchor = vc - drop;
  return {
    drop,
    bounds: {
      left: rect.u0 + LABEL_SIDE_GAP - uc,
      right: rect.u1 - LABEL_SIDE_GAP - uc,
      bottom: bottom - anchor,
      top: top - anchor,
    },
  };
}

/**
 * Where a traffic mark lies beside the marker of a Component's cell, in metres from the cell centre
 * along the face's `right` and `up` (hall-polish Req 26.17): from `LABEL_GAP` right of the marker,
 * as wide as the cell leaves free up to `LABEL_SIDE_GAP` from its right edge but at most
 * `TRAFFIC_MARK_WIDTH_SHARE` of the marker edge, and as tall as the marker. Undefined where that
 * width is under `TRAFFIC_MARK_MIN_WIDTH`, so no mark is drawn.
 */
export function trafficMarkRect(
  area: Pick<ComponentArea, "u0" | "u1" | "v0" | "v1">,
  cell: Pick<ComponentCell, "columns" | "rows" | "column" | "row">,
  size: number,
): GaugeRect | undefined {
  const rect = cellRect(area, cell);
  const uc = area.u0 + ((cell.column + 0.5) / cell.columns) * (area.u1 - area.u0);
  const u0 = size / 2 + LABEL_GAP;
  const width = Math.min(rect.u1 - LABEL_SIDE_GAP - uc - u0, size * TRAFFIC_MARK_WIDTH_SHARE);
  if (!(width >= TRAFFIC_MARK_MIN_WIDTH)) return undefined;
  return { u0, u1: u0 + width, v0: -size / 2, v1: size / 2 };
}

/**
 * The quads of a traffic mark laid out in `rect` of `frame` (`layoutTrafficMark`), drawn as the
 * Quantity_Gauges are (`gaugeQuads`): each row an outline with its lit and unlit pips, and an empty
 * outline for a row without a value and for both rows while `activityStale` holds (Req 26.18).
 */
export function trafficMarkQuads(
  frame: PlaneRect,
  mark: TrafficMark,
  fields: FieldValues,
  rect: GaugeRect,
  activityStale: boolean,
): QuadInstance[] {
  return layoutTrafficMark(mark, fields, rect, activityStale).flatMap((layout) =>
    gaugeQuads(frame, layout, (layout.outline.v1 - layout.outline.v0) * TRAFFIC_OUTLINE_SHARE),
  );
}

/**
 * The instance of one Component, or undefined when the Component is unresolved or its entity has
 * no Equipment in the geometry.
 */
export function componentInstance(
  state: DisplayedState,
  geometry: HallGeometry,
  key: ComponentKey,
  context: ComponentInstanceContext,
): ComponentInstance | undefined {
  const component = state.components.get(key);
  const placed = componentFace(geometry, state, key);
  const cell = componentCell(geometry, state, key);
  if (component === undefined || placed === undefined || cell === undefined) return undefined;
  const { face } = placed;
  const area = componentArea(geometry, placed.equipment, placed.panelFace);
  if (area === undefined) return undefined;
  const center = cellPoint(area, cell);
  const size = markerSize(area, cell);
  const health = componentHealth(state, key);
  const kindDecl = componentKindOf(context.declarations, component.kind);
  const appearance = resolveAppearance(
    {
      category: "component",
      kind: { name: component.kind, appearanceId: kindDecl?.appearanceId ?? "" },
    },
    context.registry,
  );
  const plain = appearance.source === "plain";
  const text = componentLabelText(component, kindDecl, plain);
  const box = text === "" ? undefined : labelBox(area, cell, size);
  const label: TextLabel | undefined =
    box === undefined
      ? undefined
      : {
          text,
          frame: {
            center: add3(cellPoint(area, cell, LABEL_FACE_OFFSET), scale3(face.up, -box.drop)),
            right: face.right,
            up: face.up,
            normal: face.normal,
          },
          height: COMPONENT_LABEL_HEIGHT,
          color: LABEL_COLOUR,
          bounds: box.bounds,
        };
  // The traffic mark, laid out only where the Capability_Set reports both of its fields
  // (hall-polish Req 26.17), in the face plane at the cell centre.
  const mark = appearance.source === "plain" ? undefined : appearance.appearance.trafficMark;
  const markRect =
    mark !== undefined && trafficMarkShown(mark, kindDecl?.fields ?? [], state.capabilitySet)
      ? trafficMarkRect(area, cell, size)
      : undefined;
  const traffic =
    mark === undefined || markRect === undefined
      ? []
      : trafficMarkQuads(
          {
            center: cellPoint(area, cell, 0),
            right: face.right,
            up: face.up,
            normal: face.normal,
            width: markRect.u1 - markRect.u0,
            height: markRect.v1 - markRect.v0,
          },
          mark,
          component.fields,
          markRect,
          context.activityStale === true,
        );
  return {
    key,
    entityKey: component.entityKey,
    kind: component.kind,
    panelFace: placed.panelFace,
    center,
    right: face.right,
    up: face.up,
    normal: face.normal,
    size,
    health: health.state,
    colour: HEALTH_COLOURS[health.state],
    icon: HEALTH_ICON_SHAPE[health.state],
    cue:
      appearance.source === "plain"
        ? undefined
        : cueSymbolOf(appearance.appearance.stateCue, component.fields),
    appearance,
    shapeKey: plain ? PLAIN_MARKER_SHAPE : markerShapeKey(appearance.appearance.markerStyle),
    label,
    traffic,
    sources: {
      component,
      health,
      equipment: placed.equipment,
      capabilitySet: state.capabilitySet,
    },
  };
}

/** Whether the previous instance of the key still describes the Component. */
function reusable(
  state: DisplayedState,
  geometry: HallGeometry,
  previous: ComponentInstance,
  changed: ReadonlySet<ItemKey>,
): boolean {
  if (changed.has(previous.key) || changed.has(previous.entityKey)) return false;
  const component = state.components.get(previous.key);
  return (
    component === previous.sources.component &&
    componentHealth(state, previous.key) === previous.sources.health &&
    geometry.equipment.get(previous.entityKey) === previous.sources.equipment &&
    state.capabilitySet === previous.sources.capabilitySet
  );
}

/**
 * The instances of the given Components, in their order; a key without an instance is left out.
 * With `previous`, each key's previous instance is reused where the change set `changed` does not
 * name the key or its entity and the instance's sources are unchanged (see the file header).
 */
export function buildComponentInstances(
  state: DisplayedState,
  geometry: HallGeometry,
  keys: Iterable<ComponentKey>,
  context: ComponentInstanceContext,
  previous?: ComponentInstanceSet,
  changed: ReadonlySet<ItemKey> = new Set(),
): ComponentInstanceSet {
  const sameContext =
    previous !== undefined &&
    previous.context.declarations === context.declarations &&
    previous.context.registry === context.registry &&
    (previous.context.activityStale === true) === (context.activityStale === true);
  const instances: ComponentInstance[] = [];
  const byKey = new Map<ComponentKey, ComponentInstance>();
  for (const key of keys) {
    if (byKey.has(key)) continue;
    const old = sameContext ? previous.byKey.get(key) : undefined;
    const instance =
      old !== undefined && reusable(state, geometry, old, changed)
        ? old
        : componentInstance(state, geometry, key, context);
    if (instance === undefined) continue;
    instances.push(instance);
    byKey.set(key, instance);
  }
  return { context, instances, byKey };
}

// ---- Arrays for the GPU -----------------------------------------------------------------------

/** The per-instance arrays of the markers of one shape group, and of their icons. */
export interface MarkerArrays {
  shapeKey: string;
  count: number;
  keys: ComponentKey[];
  /** 16 floats per instance, column-major: the unit box onto the marker. */
  markerMatrices: Float32Array;
  /** 16 floats per instance: the unit quad onto the icon on the marker's front. */
  iconMatrices: Float32Array;
  /** 3 floats per instance: the linear RGB of the Health_State colour. */
  colors: Float32Array;
  /** 3 floats per instance: the Component position, for the vertex-shader distance test. */
  centers: Float32Array;
  /** 1 float per instance: `HEALTH_ICON_INDEX` of the icon shape. */
  icons: Float32Array;
  /** 1 float per instance: the dim factor of the marker colour, 1 unless dimmed (Req 14.2). */
  dims: Float32Array;
  /** 1 float per instance: the dim factor of the icon colour, 1 unless dimmed. */
  iconDims: Float32Array;
}

/** The per-instance arrays of the state-cue glyphs of the instances that have a cue. */
export interface CueArrays {
  count: number;
  keys: ComponentKey[];
  /** 16 floats per instance: the unit quad onto the glyph on the marker's front. */
  matrices: Float32Array;
  /** 3 floats per instance: the Component position, for the vertex-shader distance test. */
  centers: Float32Array;
  /** 1 float per instance: `CUE_SYMBOL_INDEX` of the cue symbol. */
  glyphs: Float32Array;
  /** 1 float per instance: the dim factor of the glyph colour, 1 unless dimmed (Req 14.2). */
  dims: Float32Array;
}

/** The per-instance arrays of the quads of the traffic marks, in instance order. */
export interface TrafficArrays {
  count: number;
  /** 16 floats per quad: the unit quad onto the outline bar or pip. */
  matrices: Float32Array;
  /** 3 floats per quad: the linear RGB of its colour. */
  colors: Float32Array;
  /** 3 floats per quad: its Component's position, for the vertex-shader distance test. */
  centers: Float32Array;
  /** 1 float per quad: the dim factor of its colour, 1 unless dimmed (Req 14.2). */
  dims: Float32Array;
}

/** The quad of a glyph of edge `share * size` on the marker's front, `offset * size` along `right`. */
function frontGlyphMatrix(m: ComponentInstance, share: number, offset: number): Mat4 {
  const edge = m.size * share;
  const front = add3(m.center, scale3(m.normal, MARKER_DEPTH / 2 + ICON_STANDOFF));
  return mat4FromBasis(
    scale3(m.right, edge),
    scale3(m.up, edge),
    m.normal,
    add3(front, scale3(m.right, m.size * offset)),
  );
}

/**
 * The GPU arrays of the instances, one entry per shape group in the order the groups first
 * appear, the state-cue glyphs of the instances that have a cue, in instance order, and the
 * labels of all instances. A unit box centred on the origin maps onto a marker, and a unit quad
 * centred on the origin and facing +z onto an icon or a cue glyph. The Components of the Dimmed_Items
 * of `dim` take the dim factors of their colours against the frame of their Equipment's Rack, and
 * their labels the dimmed colour (hall-polish Req 14.2); every other Component the factor 1.
 */
export function componentArrays(
  instances: readonly ComponentInstance[],
  dim?: DimSource,
): {
  groups: MarkerArrays[];
  cues: CueArrays;
  traffic: TrafficArrays;
  labels: TextLabel[];
} {
  const byShape = new Map<string, ComponentInstance[]>();
  const labels: TextLabel[] = [];
  const tintOf = (m: ComponentInstance): string | undefined =>
    isDimmed(dim, m.entityKey) ? dim?.frameTintOf(m.entityKey) : undefined;
  const factor = (colour: string, tint: string | undefined): number =>
    tint === undefined ? 1 : dimFactorOf(colour, tint);
  const cued = instances.filter((m) => m.cue !== undefined);
  const cues: CueArrays = {
    count: cued.length,
    keys: cued.map((m) => m.key),
    matrices: new Float32Array(cued.length * 16),
    centers: new Float32Array(cued.length * 3),
    glyphs: new Float32Array(cued.length),
    dims: new Float32Array(cued.length),
  };
  cued.forEach((m, i) => {
    cues.matrices.set(
      frontGlyphMatrix(m, CUED_GLYPH_MARKER_SHARE, CUED_GLYPH_OFFSET_SHARE),
      i * 16,
    );
    cues.centers.set([m.center.x, m.center.y, m.center.z], i * 3);
    cues.glyphs[i] = m.cue === undefined ? -1 : CUE_SYMBOL_INDEX[m.cue];
    cues.dims[i] = factor(ICON_COLOUR, tintOf(m));
  });
  const quadCount = instances.reduce((n, m) => n + m.traffic.length, 0);
  const traffic: TrafficArrays = {
    count: quadCount,
    matrices: new Float32Array(quadCount * 16),
    colors: new Float32Array(quadCount * 3),
    centers: new Float32Array(quadCount * 3),
    dims: new Float32Array(quadCount),
  };
  let q = 0;
  for (const m of instances) {
    if (m.traffic.length === 0) continue;
    const tint = tintOf(m);
    for (const quad of m.traffic) {
      traffic.matrices.set(quad.matrix, q * 16);
      traffic.colors.set(srgbHexToLinear(quad.color), q * 3);
      traffic.centers.set([m.center.x, m.center.y, m.center.z], q * 3);
      traffic.dims[q] = factor(quad.color, tint);
      q += 1;
    }
  }
  for (const instance of instances) {
    let group = byShape.get(instance.shapeKey);
    if (group === undefined) {
      group = [];
      byShape.set(instance.shapeKey, group);
    }
    group.push(instance);
    if (instance.label !== undefined) {
      const tint = tintOf(instance);
      labels.push(
        tint === undefined
          ? instance.label
          : { ...instance.label, color: dimColour(instance.label.color, tint) },
      );
    }
  }
  const groups: MarkerArrays[] = [];
  for (const [shapeKey, members] of byShape) {
    const count = members.length;
    const arrays: MarkerArrays = {
      shapeKey,
      count,
      keys: members.map((m) => m.key),
      markerMatrices: new Float32Array(count * 16),
      iconMatrices: new Float32Array(count * 16),
      colors: new Float32Array(count * 3),
      centers: new Float32Array(count * 3),
      icons: new Float32Array(count),
      dims: new Float32Array(count),
      iconDims: new Float32Array(count),
    };
    members.forEach((m, i) => {
      const tint = tintOf(m);
      arrays.dims[i] = factor(m.colour, tint);
      arrays.iconDims[i] = factor(ICON_COLOUR, tint);
      arrays.markerMatrices.set(
        mat4FromBasis(
          scale3(m.right, m.size),
          scale3(m.up, m.size),
          scale3(m.normal, MARKER_DEPTH),
          m.center,
        ),
        i * 16,
      );
      arrays.iconMatrices.set(
        m.cue === undefined
          ? frontGlyphMatrix(m, ICON_MARKER_SHARE, 0)
          : frontGlyphMatrix(m, CUED_GLYPH_MARKER_SHARE, -CUED_GLYPH_OFFSET_SHARE),
        i * 16,
      );
      arrays.colors.set(srgbHexToLinear(m.colour), i * 3);
      arrays.centers.set([m.center.x, m.center.y, m.center.z], i * 3);
      arrays.icons[i] = HEALTH_ICON_INDEX[m.icon];
    });
    groups.push(arrays);
  }
  return { groups, cues, traffic, labels };
}
