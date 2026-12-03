// The face furniture of each Equipment_Kind, resolved from the Extension_Declarations and the
// appearance registry (bugfix component-labels-and-marker-overlap, design.md, Fix Implementation,
// Part 2). Pure: no `three`, no DOM.
//
// `faceContentOf` resolves what the faces of an Equipment_Kind show: the appearance, the face
// marker, the face label, the face style, the plate colour, and the faces with the
// Power_Indicator. `equipmentInstance` (`equipment-instances.ts`) draws from it, and
// `faceFurnitureTable` reserves from it, so the Equipment drawing and the Component area cannot
// drift apart. The table also reserves the shape features of each appearance and of its variants,
// and the gauge area, on the faces they are on (hall-polish design choice 5).
import {
  COMPUTE_KINDS,
  type EquipmentKindPublic,
  type ExtensionDeclarationPublic,
  type KindName,
  type PanelFace,
} from "@rackwalk/contract";
import { VM_MARKER } from "../extensions/compute/appearances.js";
import type {
  FaceFurniture,
  FaceFurnitureLabel,
  FaceFurnitureTable,
  FaceRect,
  TextMeasure,
} from "../geometry/face-layout.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import {
  type AppearanceRegistry,
  type FaceLabel,
  type FaceMarker,
  type MarkerVariant,
  type ResolvedAppearance,
  resolveAppearance,
  type ShapeFeature,
} from "./appearances.js";

/** The face style of the plain unit, beside the face styles that appearances name. */
export const PLAIN_FACE_STYLE = "plain-unit";

/**
 * The plate colours of the hall palette (`HALL_COLOURS`): the face of an appearance and the
 * lighter flat face of the plain unit, each with the alternate shade that every second Equipment
 * item of a Rack takes in the order of the first Rack_Slots (hall-polish Requirement 2, criteria
 * 4 to 6).
 */
export const PLATE_COLOURS = {
  appearance: HALL_COLOURS.unitFace,
  appearanceAlternate: HALL_COLOURS.unitFaceAlternate,
  plain: HALL_COLOURS.unitFacePlain,
  plainAlternate: HALL_COLOURS.unitFacePlainAlternate,
} as const;

type EquipmentKindRef = Pick<EquipmentKindPublic, "name" | "appearanceId">;

const kindIndices = new WeakMap<
  readonly ExtensionDeclarationPublic[],
  ReadonlyMap<KindName, EquipmentKindRef>
>();

/** The Equipment_Kinds of the declarations by name; the first declaration of a name wins. */
function equipmentKinds(
  declarations: readonly ExtensionDeclarationPublic[],
): ReadonlyMap<KindName, EquipmentKindRef> {
  const cached = kindIndices.get(declarations);
  if (cached !== undefined) return cached;
  const index = new Map<KindName, EquipmentKindRef>();
  for (const decl of declarations) {
    for (const kind of decl.equipmentKinds) {
      if (!index.has(kind.name)) index.set(kind.name, kind);
    }
  }
  kindIndices.set(declarations, index);
  return index;
}

/** What the faces of an Equipment_Kind show, independent of any one Equipment item. */
export interface KindFaceContent {
  appearance: ResolvedAppearance<"equipment">;
  vmServer: boolean;
  marker: FaceMarker | undefined;
  /**
   * The appearance's marker variants, which `markerOf` picks from by the entity's fields
   * (network-topology design choice 21); empty for the Compute Servers and the plain unit.
   */
  markerVariants: readonly MarkerVariant[];
  /** The appearance's face label, or the plain unit's. */
  faceLabel: FaceLabel | undefined;
  style: string;
  /** The plate colour of the first, third, ... Equipment item of a Rack by first Rack_Slot. */
  plateColour: string;
  /** The plate colour of the second, fourth, ... Equipment item of a Rack (Req 2.6). */
  plateColourAlternate: string;
  /** The faces that show the Power_Indicator: the VM_Server front only. */
  powerFaces: readonly PanelFace[];
  /**
   * Whether the faces carry a Type_Accent: every VM_Server, and each appearance that states one,
   * such as the Sealed_Units (hall-polish Requirement 35).
   */
  typeAccent: boolean;
}

const FRONT_ONLY: readonly PanelFace[] = ["front"];
const NO_FACES: readonly PanelFace[] = [];
const NO_VARIANTS: readonly MarkerVariant[] = [];

/** Resolves what the faces of Equipment of `kindName` show. */
export function faceContentOf(
  kindName: KindName,
  declarations: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
): KindFaceContent {
  // A kind that no declaration names has no appearance identifier, so it is drawn as the plain unit.
  const kind = equipmentKinds(declarations).get(kindName) ?? { name: kindName, appearanceId: "" };
  const appearance = resolveAppearance({ category: "equipment", kind }, registry);
  const vmServer = kindName === COMPUTE_KINDS.vmServer;
  const hostServer = kindName === COMPUTE_KINDS.hostServer;
  const fromAppearance = appearance.source === "appearance" ? appearance.appearance : undefined;
  // Every VM_Server carries the VM_Marker, even where its appearance is missing, and no
  // Host_Server does (Requirement 1, criterion 4).
  const marker = vmServer ? VM_MARKER : hostServer ? undefined : fromAppearance?.marker;
  const markerVariants =
    vmServer || hostServer ? NO_VARIANTS : (fromAppearance?.markerVariants ?? NO_VARIANTS);
  const faceLabel =
    appearance.source === "appearance" ? appearance.appearance.label : appearance.plain.label;
  return {
    appearance,
    vmServer,
    marker,
    markerVariants,
    faceLabel,
    style: fromAppearance?.faceStyle ?? PLAIN_FACE_STYLE,
    plateColour: fromAppearance === undefined ? PLATE_COLOURS.plain : PLATE_COLOURS.appearance,
    plateColourAlternate:
      fromAppearance === undefined
        ? PLATE_COLOURS.plainAlternate
        : PLATE_COLOURS.appearanceAlternate,
    powerFaces: vmServer ? FRONT_ONLY : NO_FACES,
    typeAccent: vmServer || fromAppearance?.typeAccent === true,
  };
}

function furnitureLabel(label: FaceLabel): FaceFurnitureLabel {
  // A field label draws a value that changes with the entity, so it is reserved at its bound.
  return label.field === undefined ? { kind: "text", text: label.text } : { kind: "field" };
}

/**
 * The rectangles that the Component_Area of `face` leaves free for the appearance: every shape
 * feature of the appearance and of each of its variants on the face, because the table is per
 * Equipment_Kind and a variant depends on the entity, and the gauge area where the appearance has
 * gauges on the face (hall-polish design choice 5; Requirement 3, criterion 10).
 */
function shapeRects(content: KindFaceContent, face: PanelFace): FaceRect[] {
  if (content.appearance.source !== "appearance") return [];
  const appearance = content.appearance.appearance;
  const features: ShapeFeature[] = [...(appearance.features ?? [])];
  for (const variant of appearance.shapeVariants ?? []) features.push(...variant.features);
  const rects: FaceRect[] = [];
  for (const feature of features) {
    if (feature.faces.includes(face)) rects.push(...feature.rects);
  }
  // A variant's caption is a Text_Window, which lies outside the Component_Area (Req 29.13).
  for (const variant of appearance.shapeVariants ?? []) {
    if (variant.caption?.faces.includes(face) === true) rects.push(variant.caption.rect);
  }
  const area = appearance.gaugeArea;
  if ((appearance.gauges?.length ?? 0) > 0 && area !== undefined && area.faces.includes(face)) {
    rects.push(area.rect);
  }
  return rects;
}

/**
 * The marker text that the face reserves: the widest, by `measure`, of the texts of the base
 * marker and of every marker variant on the face, because the table is per Equipment_Kind and a
 * variant depends on the entity (network-topology design choice 21). Undefined where none is on
 * the face. An extent grows in proportion to the em height, so one em height compares them.
 */
function reservedMarkerText(
  content: KindFaceContent,
  face: PanelFace,
  measure: TextMeasure,
): string | undefined {
  const markers = [content.marker, ...content.markerVariants.map((v) => v.marker)];
  let widest: { text: string; width: number } | undefined;
  for (const marker of markers) {
    if (marker === undefined || !marker.faces.includes(face)) continue;
    const { left, right } = measure.extent(marker.text, 1, "start");
    const width = right - left;
    if (widest === undefined || width > widest.width) widest = { text: marker.text, width };
  }
  return widest?.text;
}

function furnitureOf(
  content: KindFaceContent,
  face: PanelFace,
  measure: TextMeasure,
): FaceFurniture {
  const { faceLabel } = content;
  const shapes = shapeRects(content, face);
  const appearance =
    content.appearance.source === "appearance" ? content.appearance.appearance : undefined;
  const gaugeCount =
    appearance?.gaugeArea?.faces.includes(face) === true ? (appearance.gauges?.length ?? 0) : 0;
  // The Kind_Tag plate is sized for its widest letters, the Type_Accent and the Status_LED with its
  // icon lie where `face-layout.ts` places them, and on the front every zone outside the
  // Pattern_Zone, with its Text_Windows, the Power_Button, and the Quantity_Gauges, lies outside
  // the Component_Area; `faceLayout` reserves each of them (hall-polish Requirement 29,
  // criterion 13; design choice 46).
  return {
    face,
    marker: reservedMarkerText(content, face, measure),
    power: content.powerFaces.includes(face),
    label: faceLabel?.faces.includes(face) ? furnitureLabel(faceLabel) : undefined,
    typeAccent: content.typeAccent,
    lowerLine:
      face === "front" && appearance?.categoryLine === true
        ? { kind: "categoryLabel" }
        : gaugeCount > 0
          ? { kind: "gauges", count: gaugeCount }
          : { kind: "none" },
    ...(shapes.length > 0 ? { shapes } : {}),
  };
}

type Faces = { front: FaceFurniture; rear: FaceFurniture };

const tables = new WeakMap<
  readonly ExtensionDeclarationPublic[],
  WeakMap<AppearanceRegistry, WeakMap<TextMeasure, FaceFurnitureTable>>
>();

function buildTable(
  declarations: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
  measure: TextMeasure,
): FaceFurnitureTable {
  const byKind = new Map<KindName, Faces>();
  const facesOf = (kind: KindName): Faces => {
    let faces = byKind.get(kind);
    if (faces === undefined) {
      const content = faceContentOf(kind, declarations, registry);
      faces = {
        front: furnitureOf(content, "front", measure),
        rear: furnitureOf(content, "rear", measure),
      };
      byKind.set(kind, faces);
    }
    return faces;
  };
  for (const kind of equipmentKinds(declarations).keys()) facesOf(kind);
  return { measure, of: (kind, face) => facesOf(kind)[face] };
}

/**
 * The face furniture of every declared Equipment_Kind, and lazily of any kind that no declaration
 * names (drawn as the plain unit), with `measure` to size the texts. One table object per
 * (declarations, registry, measure) identity.
 */
export function faceFurnitureTable(
  declarations: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
  measure: TextMeasure,
): FaceFurnitureTable {
  let byRegistry = tables.get(declarations);
  if (byRegistry === undefined) {
    byRegistry = new WeakMap();
    tables.set(declarations, byRegistry);
  }
  let byMeasure = byRegistry.get(registry);
  if (byMeasure === undefined) {
    byMeasure = new WeakMap();
    byRegistry.set(registry, byMeasure);
  }
  let table = byMeasure.get(measure);
  if (table === undefined) {
    table = buildTable(declarations, registry, measure);
    byMeasure.set(measure, table);
  }
  return table;
}
