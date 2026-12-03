// Feature: component-labels-and-marker-overlap, Property 1: Bug Condition - Component labels show
// in front of the plate.
//
// **Validates: Requirements 2.1, 2.2, 2.3**
//
// For every drawn Component whose label text (`componentLabelText`) is non-empty, the label shows
// that text, stands `LABEL_FACE_OFFSET` off the face, in front of the plate, the indicators, and
// the face text and no farther out than the Component position, at a 9 mm em; its glyph quads are
// drawn at a scale k <= 1, and k = 1 wherever the unscaled quads fit the label box (the part of
// the Component's grid cell below its marker, inset by 1 mm on each side) [label-shrink decision].
// The Component layer's text material has a polygon offset above the plate's and the
// indicators'. A plain marker's label begins with the Component_Kind's name, and each field marked
// for display shows "Label: value" or "Label: not reported".
//
// Feature: component-labels-and-marker-overlap, Property 2: Bug Condition - Component markers and
// labels stay clear of the face furniture.
//
// **Validates: Requirements 2.4, 2.5**
//
// For every face of every Equipment item, every marker footprint and every label footprint lies
// inside the face rectangle and at least COMPONENT_CLEARANCE (less 1e-9 m) from every furniture
// footprint that `equipmentInstance` draws on that face, the VM_Marker's Kind_Tag plate and its
// "VM" letters included (in place of the former marker band and its text, hall-polish
// Requirement 32, criterion 8); the marker and label of each Component lie inside that
// Component's grid cell.
//
// These are bug condition exploration tests: on the unfixed code they fail, which confirms Bug 1
// and Bug 2 (design.md, Hypothesized Root Causes). The cases are the measured fixed examples of
// `labelCases` and generated halls over `arbPublicDeclarations`, `arbClientParts` (Property 2:
// `arbBoundedClientParts`, within the face-label bound of design.md, Part 1, item 6), and
// `arbAtlasLayout`.
import type { ComponentKey, WireComponent } from "@rackwalk/contract";
import fc from "fast-check";
import { DataTexture, Group, InstancedMesh, RedFormat, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { COMPUTE_CLIENT_PART } from "../src/extensions/compute/appearances.js";
import { NETWORK_CLIENT_PART } from "../src/extensions/network/appearances.js";
import { COMPONENT_FACE_OFFSET, componentFace } from "../src/geometry/component-position.js";
import { DEFAULT_FACE_FURNITURE, faceLayout } from "../src/geometry/face-layout.js";
import type { HallGeometry } from "../src/geometry/place-hall.js";
import { buildAppearanceRegistry } from "../src/render-model/appearances.js";
import {
  COMPONENT_LABEL_HEIGHT,
  type ComponentInstanceContext,
  componentInstance,
  componentKindOf,
  componentLabelText,
  fieldValueText,
  LABEL_FACE_OFFSET,
} from "../src/render-model/component-instances.js";
import {
  equipmentInstance,
  INDICATOR_OFFSET,
  PLATE_OFFSET,
  TEXT_OFFSET,
} from "../src/render-model/equipment-instances.js";
import { ComponentLayer } from "../src/renderer/component-layer.js";
import type { GlyphAtlas } from "../src/renderer/glyph-atlas.js";
import type { GlyphAtlasLayout, TextLabel } from "../src/renderer/glyph-layout.js";
import {
  type DisplayedState,
  fromLayoutAndState,
  isEquipmentResolved,
} from "../src/state/displayed-state.js";
import {
  arbBoundedClientParts,
  arbClientParts,
  arbPublicDeclarations,
  COMPUTE_PUBLIC_DECLARATION,
} from "./support/arb/declarations.js";
import { arbAtlasLayout } from "./support/arb/glyphs.js";
import { arbDisplayedState } from "./support/arb/hall-state.js";
import {
  componentCellRect,
  type FaceRect,
  furnitureFootprints,
  glyphFootprints,
  markerFootprint,
  offsetAlongNormal,
  placeWithTable,
  textFootprint,
  unionRects,
} from "./support/face-footprints.js";
import {
  fixedHallResponse,
  LABEL_CASE_DECLARATION,
  LABEL_CASE_KINDS,
  type LabelCase,
  labelCases,
} from "./support/fixed-hall.js";
import { fixedAtlasLayout } from "./support/glyph-atlas.js";

/** The polygon offsets of the plate and the indicators (`renderer/equipment-layer.ts`). */
const PLATE_POLYGON_OFFSET = 1;
const INDICATOR_POLYGON_OFFSET = 2;
/** The inset of the label box from the sides of its cell (design.md, Fix Implementation, 6.2). */
const LABEL_SIDE_GAP = 0.001;
const EPS = 1e-9;

const fmt = (n: number) => n.toFixed(4);

/** The label without the bounds of the fix, so its quads are laid out unscaled. */
function unbounded(label: TextLabel): TextLabel {
  const { bounds: _bounds, ...rest } = label as TextLabel & { bounds?: unknown };
  return rest;
}

const inside = (inner: FaceRect, outer: FaceRect) =>
  inner.u0 >= outer.u0 - EPS &&
  inner.u1 <= outer.u1 + EPS &&
  inner.v0 >= outer.v0 - EPS &&
  inner.v1 <= outer.v1 + EPS;

/** The failed assertions of Property 1 over every drawn Component with a label text. */
function labelFailures(
  state: DisplayedState,
  geometry: HallGeometry,
  context: ComponentInstanceContext,
  atlas: GlyphAtlasLayout,
): string[] {
  const failures: string[] = [];
  for (const [key, component] of state.components) {
    if (!isEquipmentResolved(state, component.entityKey)) continue;
    const instance = componentInstance(state, geometry, key, context);
    const placed = componentFace(geometry, state, key);
    if (instance === undefined || placed === undefined) continue;
    const kindDecl = componentKindOf(context.declarations, component.kind);
    const plain = instance.appearance.source === "plain";
    const text = componentLabelText(component, kindDecl, plain);
    if (text === "") continue;
    const label = instance.label;
    if (label === undefined) {
      failures.push(`label of ${key} is missing`);
      continue;
    }
    failures.push(...textFailures(key, component, kindDecl?.fields ?? [], plain, label, text));
    const face = placed.face;
    const off = offsetAlongNormal(label.frame.center, face);
    if (!(off > PLATE_OFFSET)) {
      failures.push(
        `label of ${key} stands ${fmt(off)} m off the face, behind the plate at ${fmt(PLATE_OFFSET)} m`,
      );
    } else if (!(off > INDICATOR_OFFSET && off > TEXT_OFFSET)) {
      failures.push(`label of ${key} stands ${fmt(off)} m off the face, behind the face text`);
    }
    if (off > COMPONENT_FACE_OFFSET + EPS) {
      failures.push(`label of ${key} stands ${fmt(off)} m off the face, beyond the Component`);
    }
    if (Math.abs(off - LABEL_FACE_OFFSET) > EPS) {
      failures.push(`label of ${key} stands ${fmt(off)} m off the face, not ${LABEL_FACE_OFFSET}`);
    }
    if (label.height !== COMPONENT_LABEL_HEIGHT) {
      failures.push(
        `label of ${key} has an em of ${label.height} m, not ${COMPONENT_LABEL_HEIGHT}`,
      );
    }
    // [label-shrink decision] The drawn quads are the unscaled ones scaled by k <= 1.
    const drawn = glyphFootprints(label, atlas, face);
    const unscaled = glyphFootprints(unbounded(label), atlas, face);
    const first = drawn[0];
    const firstUnscaled = unscaled[0];
    const cell = componentCellRect(geometry, state, key);
    if (first === undefined || firstUnscaled === undefined || cell === undefined) continue;
    const k = (first.u1 - first.u0) / (firstUnscaled.u1 - firstUnscaled.u0);
    if (k > 1 + EPS) failures.push(`label of ${key} is drawn at scale ${k} > 1`);
    const marker = markerFootprint(instance, face);
    const box: FaceRect = {
      u0: cell.u0 + LABEL_SIDE_GAP,
      u1: cell.u1 - LABEL_SIDE_GAP,
      v0: cell.v0,
      v1: marker.v0,
    };
    const all = unionRects(unscaled);
    if (all !== undefined && inside(all, box) && Math.abs(k - 1) > EPS) {
      failures.push(`label of ${key} fits its box unscaled but is drawn at scale ${k}`);
    }
  }
  return failures;
}

function textFailures(
  key: string,
  component: WireComponent,
  fields: readonly { name: string; label: string; forDisplay?: boolean }[],
  plain: boolean,
  label: TextLabel,
  text: string,
): string[] {
  const out: string[] = [];
  if (label.text !== text) out.push(`label of ${key} shows "${label.text}", not "${text}"`);
  if (plain && !label.text.startsWith(component.kind)) {
    out.push(`plain-marker label of ${key} does not begin with ${component.kind}`);
  }
  for (const field of fields) {
    if (field.forDisplay !== true) continue;
    const value = Object.hasOwn(component.fields, field.name)
      ? component.fields[field.name]
      : undefined;
    const part = `${field.label}: ${fieldValueText(value)}`;
    if (!label.text.includes(part)) out.push(`label of ${key} lacks "${part}"`);
  }
  return out;
}

describe("Property 1: Bug Condition - Component labels show in front of the plate", () => {
  const atlas = fixedAtlasLayout();
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, NETWORK_CLIENT_PART]).registry;
  const declarations = [COMPUTE_PUBLIC_DECLARATION, LABEL_CASE_DECLARATION];

  it.each(labelCases().map((c) => [c.name, c] as const))("%s", (_name, labelCase) => {
    const state = fromLayoutAndState(
      fixedHallResponse(labelCase.rows, { components: labelCase.components }),
    );
    const geometry = placeWithTable(state.layout, declarations, registry, atlas);
    expect(state.components.size).toBe(labelCase.components.length);
    expect(labelFailures(state, geometry, { declarations, registry }, atlas)).toEqual([]);
  });

  it("draws the Component labels with a polygon offset above the plate and the indicators", () => {
    const layout = fixedAtlasLayout();
    const texture = new DataTexture(
      new Uint8Array(layout.width * layout.height),
      layout.width,
      layout.height,
      RedFormat,
    );
    const glyphs: GlyphAtlas = { layout, texture, edge: 0.75, dispose: () => texture.dispose() };
    const layer = new ComponentLayer({ parent: new Group(), glyphs, source: () => null });
    const textMaterials: ShaderMaterial[] = [];
    layer.object.traverse((object) => {
      if (object instanceof InstancedMesh && object.material instanceof ShaderMaterial) {
        if ("atlas" in object.material.uniforms) textMaterials.push(object.material);
      }
    });
    expect(textMaterials.length).toBe(1);
    const material = textMaterials[0] as ShaderMaterial;
    const offsets = {
      polygonOffset: material.polygonOffset,
      factor: -material.polygonOffsetFactor,
      units: -material.polygonOffsetUnits,
    };
    layer.dispose();
    expect(offsets.polygonOffset).toBe(true);
    expect(offsets.factor).toBeGreaterThan(
      Math.max(PLATE_POLYGON_OFFSET, INDICATOR_POLYGON_OFFSET),
    );
    expect(offsets.units).toBeGreaterThan(Math.max(PLATE_POLYGON_OFFSET, INDICATOR_POLYGON_OFFSET));
  });

  it("holds over generated halls, declarations, client parts, and atlases", () => {
    fc.assert(
      fc.property(
        arbPublicDeclarations().chain((set) =>
          fc.tuple(fc.constant(set), arbDisplayedState(set), arbClientParts(set), arbAtlasLayout()),
        ),
        ([set, state, parts, generatedAtlas]) => {
          const generatedRegistry = buildAppearanceRegistry(parts).registry;
          const geometry = placeWithTable(
            state.layout,
            set.declarations,
            generatedRegistry,
            generatedAtlas,
          );
          const failures = labelFailures(
            state,
            geometry,
            { declarations: set.declarations, registry: generatedRegistry },
            generatedAtlas,
          );
          if (failures.length > 0) throw new Error(failures.slice(0, 3).join("\n"));
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---- Property 2 ---------------------------------------------------------------------------------

/** The clearance of the fix: `COMPONENT_CLEARANCE = INDICATOR_GAP` (design.md, Fix Implementation). */
const COMPONENT_CLEARANCE = 0.006;
const CLEARANCE_TOLERANCE = 1e-9;

const fmtRect = (r: FaceRect) => `u ${fmt(r.u0)} to ${fmt(r.u1)}, v ${fmt(r.v0)} to ${fmt(r.v1)}`;

/** The distance between two rectangles along the axis that separates them most; < 0 on overlap. */
function rectGap(a: FaceRect, b: FaceRect): number {
  const du = Math.max(a.u0 - b.u1, b.u0 - a.u1);
  const dv = Math.max(a.v0 - b.v1, b.v0 - a.v1);
  return Math.max(du, dv);
}

/**
 * Whether the face of the Component shows a marker and a face label that leave no free interval
 * on the face, so that its Component area ignores the face label (bugfix
 * component-labels-and-marker-overlap, design.md, Fix Implementation, Part 1, item 6). On the
 * 0.480 m Equipment face of hall-polish this can happen within the bounds of the generators, and
 * only then may a Component come near the face label (user decision during hall-polish task 6.3).
 */
function faceLabelIgnored(
  geometry: HallGeometry,
  state: DisplayedState,
  key: ComponentKey,
): boolean {
  const placed = componentFace(geometry, state, key);
  if (placed === undefined) return false;
  const table = geometry.options.faceFurniture ?? DEFAULT_FACE_FURNITURE;
  const furniture = table.of(placed.equipment.equipmentKind, placed.panelFace);
  if (furniture.marker === undefined || furniture.label === undefined) return false;
  const { width, height } = placed.face;
  return faceLayout({ width, height }, furniture, table.measure).labelOverlap;
}

/** The failed assertions of Property 2 over every drawn Component of the hall. */
function furnitureFailures(
  state: DisplayedState,
  geometry: HallGeometry,
  context: ComponentInstanceContext,
  atlas: GlyphAtlasLayout,
): string[] {
  const failures: string[] = [];
  const input = { state, geometry, registry: context.registry, declarations: context.declarations };
  for (const [key, component] of state.components) {
    if (!isEquipmentResolved(state, component.entityKey)) continue;
    const instance = componentInstance(state, geometry, key, context);
    const placed = componentFace(geometry, state, key);
    const equipment = equipmentInstance(input, component.entityKey);
    if (instance === undefined || placed === undefined || equipment === undefined) continue;
    const face = placed.face;
    const eqFace = instance.panelFace === "front" ? equipment.front : equipment.rear;
    const faceRect: FaceRect = {
      u0: -face.width / 2,
      u1: face.width / 2,
      v0: -face.height / 2,
      v1: face.height / 2,
    };
    const cell = componentCellRect(geometry, state, key);
    const shapes: { name: string; rect: FaceRect }[] = [
      { name: "marker", rect: markerFootprint(instance, face) },
    ];
    const labelRect =
      instance.label === undefined ? undefined : textFootprint(instance.label, atlas, face);
    if (labelRect !== undefined) shapes.push({ name: "label", rect: labelRect });
    const ignoreLabel = faceLabelIgnored(geometry, state, key);
    const furniture = furnitureFootprints(eqFace, atlas, face).filter(
      (f) => !(ignoreLabel && f.name === "face label"),
    );
    for (const shape of shapes) {
      const where = `${shape.name} of ${key} (${fmtRect(shape.rect)})`;
      if (!inside(shape.rect, faceRect))
        failures.push(`${where} leaves the face (${fmtRect(faceRect)})`);
      if (cell !== undefined && !inside(shape.rect, cell)) {
        failures.push(`${where} leaves its cell (${fmtRect(cell)})`);
      }
      for (const f of furniture) {
        const gap = rectGap(shape.rect, f.rect);
        if (gap < COMPONENT_CLEARANCE - CLEARANCE_TOLERANCE) {
          failures.push(
            `${where} ${gap < 0 ? "overlaps" : `is ${fmt(gap)} m from`} the ${f.name} of ${component.entityKey} (${fmtRect(f.rect)})`,
          );
        }
      }
    }
  }
  return failures;
}

/** The furniture cases: the measured label cases, and a VM_Server front with 12 Sensors. */
function furnitureCases(): LabelCase[] {
  const cases = labelCases().filter((c) => !c.name.includes("1 Virtual_Interface"));
  const vmCase = labelCases()[0] as LabelCase;
  const vm = vmCase.components[0]?.entityKey;
  const sensor = cases.find((c) => c.name.includes("Sensor"))?.components[0];
  if (vm !== undefined && sensor !== undefined) {
    cases.push({
      name: "VM_Server front with 12 Sensors",
      rows: vmCase.rows,
      components: Array.from({ length: 12 }, (_, i) => ({
        ...sensor,
        key: `c1:vmsensor-${String(i).padStart(2, "0")}` as typeof sensor.key,
        providerId: `c1:vmsensor-${i}`,
        name: `c1:vmsensor-${i}`,
        entityKey: vm,
        kind: LABEL_CASE_KINDS.sensor,
      })),
    });
  }
  return cases;
}

describe("Property 2: Bug Condition - Component markers and labels stay clear of the face furniture", () => {
  const atlas = fixedAtlasLayout();
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, NETWORK_CLIENT_PART]).registry;
  const declarations = [COMPUTE_PUBLIC_DECLARATION, LABEL_CASE_DECLARATION];

  it.each(furnitureCases().map((c) => [c.name, c] as const))("%s", (_name, furnitureCase) => {
    const state = fromLayoutAndState(
      fixedHallResponse(furnitureCase.rows, { components: furnitureCase.components }),
    );
    const geometry = placeWithTable(state.layout, declarations, registry, atlas);
    expect(state.components.size).toBe(furnitureCase.components.length);
    expect(furnitureFailures(state, geometry, { declarations, registry }, atlas)).toEqual([]);
  });

  it("holds over generated halls, declarations, client parts, and atlases", () => {
    fc.assert(
      fc.property(
        arbPublicDeclarations().chain((set) =>
          fc.tuple(
            fc.constant(set),
            arbDisplayedState(set, { maxComponentsPerEntity: 4 }),
            arbBoundedClientParts(set),
            arbAtlasLayout(),
          ),
        ),
        ([set, state, parts, generatedAtlas]) => {
          const generatedRegistry = buildAppearanceRegistry(parts).registry;
          const geometry = placeWithTable(
            state.layout,
            set.declarations,
            generatedRegistry,
            generatedAtlas,
          );
          const failures = furnitureFailures(
            state,
            geometry,
            { declarations: set.declarations, registry: generatedRegistry },
            generatedAtlas,
          );
          if (failures.length > 0) throw new Error(failures.slice(0, 3).join("\n"));
        },
      ),
      { numRuns: 100 },
    );
  });
});
