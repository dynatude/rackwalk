// The face-footprint oracle of the bugfix `component-labels-and-marker-overlap` (design.md, Bug
// Condition and Exploratory Bug Condition Checking). It reads only instance data: the Equipment
// instances of `equipment-instances.ts`, the Component instances of `component-instances.ts`, and
// the glyph quads that `labelInstances` draws. It never reads the face layout of the fix, so it
// checks the fix independently.
//
// A footprint is the rectangle, in face-local coordinates (u along `right`, v along `up`, from
// the face centre), that a drawn shape covers when projected onto the face plane along its normal.
//
// The seams `placeWithTable` and `componentCellRect` are the one place that changes between the
// unfixed and the fixed code (tasks.md, task 6.11). They use the fixed API.
import type { ComponentKey, DataHall, ExtensionDeclarationPublic } from "@rackwalk/contract";
import {
  cellRect,
  componentArea,
  componentCell,
  componentFace,
} from "../../src/geometry/component-position.js";
import {
  type GeometryOptions,
  type HallGeometry,
  placeHall,
} from "../../src/geometry/place-hall.js";
import { type Mat4, type PlaneRect, planeRectLocal, type Vec3 } from "../../src/geometry/vec.js";
import type { AppearanceRegistry } from "../../src/render-model/appearances.js";
import type { ComponentInstance } from "../../src/render-model/component-instances.js";
import type { FaceInstances } from "../../src/render-model/equipment-instances.js";
import { faceFurnitureTable } from "../../src/render-model/face-furniture.js";
import {
  atlasTextMeasure,
  type GlyphAtlasLayout,
  labelInstances,
  type TextLabel,
} from "../../src/renderer/glyph-layout.js";
import type { DisplayedState } from "../../src/state/displayed-state.js";

/** A face-local rectangle, in metres. */
export interface FaceRect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/** The label box of the fix: label-local metres from the label origin. */
export interface LabelBounds {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/** How far `point` stands off the face, along its normal. */
export function offsetAlongNormal(point: Vec3, face: PlaneRect): number {
  return planeRectLocal(face, point).n;
}

/** The union of the rectangles, or undefined for none. */
export function unionRects(rects: readonly FaceRect[]): FaceRect | undefined {
  if (rects.length === 0) return undefined;
  return {
    u0: Math.min(...rects.map((r) => r.u0)),
    u1: Math.max(...rects.map((r) => r.u1)),
    v0: Math.min(...rects.map((r) => r.v0)),
    v1: Math.max(...rects.map((r) => r.v1)),
  };
}

/** Whether the interiors of the rectangles overlap. */
export function rectsOverlap(a: FaceRect, b: FaceRect): boolean {
  return a.u0 < b.u1 && b.u0 < a.u1 && a.v0 < b.v1 && b.v0 < a.v1;
}

/** The face-local footprint of the parallelogram `origin + s * x + t * y`, s and t from `lo` to `lo + 1`. */
function spanFootprint(face: PlaneRect, origin: Vec3, x: Vec3, y: Vec3, lo: number): FaceRect {
  const corners: Vec3[] = [];
  for (const s of [lo, lo + 1]) {
    for (const t of [lo, lo + 1]) {
      corners.push({
        x: origin.x + s * x.x + t * y.x,
        y: origin.y + s * x.y + t * y.y,
        z: origin.z + s * x.z + t * y.z,
      });
    }
  }
  const local = corners.map((c) => planeRectLocal(face, c));
  return {
    u0: Math.min(...local.map((p) => p.u)),
    u1: Math.max(...local.map((p) => p.u)),
    v0: Math.min(...local.map((p) => p.v)),
    v1: Math.max(...local.map((p) => p.v)),
  };
}

const columnOf = (m: Mat4 | Float32Array, c: number): Vec3 => ({
  x: m[c * 4] as number,
  y: m[c * 4 + 1] as number,
  z: m[c * 4 + 2] as number,
});

/** The footprint of a unit shape centred on the origin (`QuadInstance.matrix`). */
export function quadFootprint(matrix: Mat4, face: PlaneRect): FaceRect {
  return spanFootprint(face, columnOf(matrix, 3), columnOf(matrix, 0), columnOf(matrix, 1), -0.5);
}

/** The label box of a Component label, where the label has one (the fix adds it). */
export function labelBoundsOf(label: TextLabel): LabelBounds | undefined {
  const bounds: unknown = Reflect.get(label, "bounds");
  return bounds === undefined ? undefined : (bounds as LabelBounds);
}

/** The footprints of the glyph quads that `labelInstances` draws for the label, in drawing order. */
export function glyphFootprints(
  label: TextLabel,
  atlas: GlyphAtlasLayout,
  face: PlaneRect,
): FaceRect[] {
  const drawn = labelInstances(atlas, [label]);
  const out: FaceRect[] = [];
  for (let i = 0; i < drawn.count; i++) {
    const m = drawn.matrices.subarray(i * 16, i * 16 + 16);
    out.push(spanFootprint(face, columnOf(m, 3), columnOf(m, 0), columnOf(m, 1), 0));
  }
  return out;
}

/** The union of the glyph quads that the label draws (with its bounds, where present). */
export function textFootprint(
  label: TextLabel,
  atlas: GlyphAtlasLayout,
  face: PlaneRect,
): FaceRect | undefined {
  return unionRects(glyphFootprints(label, atlas, face));
}

/** The footprint of a Component marker: its centre ± size/2 along `right` and `up`. */
export function markerFootprint(instance: ComponentInstance, face: PlaneRect): FaceRect {
  const { u, v } = planeRectLocal(face, instance.center);
  const half = instance.size / 2;
  return { u0: u - half, u1: u + half, v0: v - half, v1: v + half };
}

/** One piece of face furniture and its footprint. */
export interface FurnitureFootprint {
  name: string;
  rect: FaceRect;
}

/** The footprints of the face furniture that `faceInstances` drew on one face. */
export function furnitureFootprints(
  eqFace: FaceInstances,
  atlas: GlyphAtlasLayout,
  face: PlaneRect,
): FurnitureFootprint[] {
  const out: FurnitureFootprint[] = [
    { name: "Status_LED", rect: quadFootprint(eqFace.led.matrix, face) },
    { name: "health icon", rect: quadFootprint(eqFace.icon.matrix, face) },
  ];
  const text = (name: string, label: TextLabel) => {
    const rect = textFootprint(label, atlas, face);
    if (rect !== undefined) out.push({ name, rect });
  };
  // The Kind_Tag plate and its letters take the place of the former 80 mm marker band and its
  // text (hall-polish Requirement 32, criterion 8); the letters are absent where they give way.
  if (eqFace.marker !== undefined) {
    out.push({ name: "Kind_Tag plate", rect: quadFootprint(eqFace.marker.plate.matrix, face) });
    if (eqFace.marker.text !== undefined) text("Kind_Tag letters", eqFace.marker.text);
  }
  if (eqFace.power !== undefined) {
    out.push({ name: "Power_Indicator", rect: quadFootprint(eqFace.power.quad.matrix, face) });
    if (eqFace.power.label !== undefined) text("Power_Indicator text", eqFace.power.label);
  }
  for (const label of eqFace.labels) text("face label", label);
  // Each Quantity_Gauge, as the union of its outline bars (hall-polish Requirement 29,
  // criterion 13).
  for (const gauge of eqFace.gauges ?? []) {
    const rect = unionRects(gauge.quads.map((q) => quadFootprint(q.matrix, face)));
    if (rect !== undefined) out.push({ name: "Quantity_Gauge", rect });
  }
  return out;
}

// ---- Seams (tasks.md, task 6.11) --------------------------------------------------------------

/**
 * The geometry of the Layout, placed with the face furniture table of the declarations, the
 * registry, and the atlas.
 */
export function placeWithTable(
  layout: DataHall,
  declarations: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
  atlas: GlyphAtlasLayout,
  options?: Partial<GeometryOptions>,
): HallGeometry {
  return placeHall(layout, {
    ...options,
    faceFurniture: faceFurnitureTable(declarations, registry, atlasTextMeasure(atlas)),
  });
}

/** The face-local rectangle of the grid cell of a resolved Component, or undefined. */
export function componentCellRect(
  geometry: HallGeometry,
  state: DisplayedState,
  key: ComponentKey,
): FaceRect | undefined {
  const placed = componentFace(geometry, state, key);
  const cell = componentCell(geometry, state, key);
  if (placed === undefined || cell === undefined) return undefined;
  const area = componentArea(geometry, placed.equipment, placed.panelFace);
  return area === undefined ? undefined : cellRect(area, cell);
}
