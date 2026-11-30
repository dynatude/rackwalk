// The face furniture of each Equipment_Kind, resolved from the Extension_Declarations and the
// appearance registry (bugfix component-labels-and-marker-overlap, design.md, Fix Implementation,
// Part 2). Pure: no `three`, no DOM.
//
// `faceContentOf` resolves what the faces of an Equipment_Kind show: the appearance, the face
// marker, the face label, the face style, the plate colour, and the faces with the
// Power_Indicator. `equipmentInstance` (`equipment-instances.ts`) draws from it, and
// `faceFurnitureTable` reserves from it, so the Equipment drawing and the Component area cannot
// drift apart.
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
  TextMeasure,
} from "../geometry/face-layout.js";
import {
  type AppearanceRegistry,
  type FaceLabel,
  type FaceMarker,
  type ResolvedAppearance,
  resolveAppearance,
} from "./appearances.js";

/** The face style of the plain unit, beside the face styles that appearances name. */
export const PLAIN_FACE_STYLE = "plain-unit";

/** The plate colours: a dark face for an appearance, a lighter flat one for the plain unit. */
export const PLATE_COLOURS = { appearance: "#2f353d", plain: "#5a626c" } as const;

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
  /** The appearance's face label, or the plain unit's. */
  faceLabel: FaceLabel | undefined;
  style: string;
  plateColour: string;
  /** The faces that show the Power_Indicator: the VM_Server front only. */
  powerFaces: readonly PanelFace[];
}

const FRONT_ONLY: readonly PanelFace[] = ["front"];
const NO_FACES: readonly PanelFace[] = [];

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
  const faceLabel =
    appearance.source === "appearance" ? appearance.appearance.label : appearance.plain.label;
  return {
    appearance,
    vmServer,
    marker,
    faceLabel,
    style: fromAppearance?.faceStyle ?? PLAIN_FACE_STYLE,
    plateColour: fromAppearance === undefined ? PLATE_COLOURS.plain : PLATE_COLOURS.appearance,
    powerFaces: vmServer ? FRONT_ONLY : NO_FACES,
  };
}

function furnitureLabel(label: FaceLabel): FaceFurnitureLabel {
  // A field label draws a value that changes with the entity, so it is reserved at its bound.
  return label.field === undefined ? { kind: "text", text: label.text } : { kind: "field" };
}

function furnitureOf(content: KindFaceContent, face: PanelFace): FaceFurniture {
  const { marker, faceLabel } = content;
  return {
    marker: marker?.faces.includes(face) ? marker.text : undefined,
    power: content.powerFaces.includes(face),
    label: faceLabel?.faces.includes(face) ? furnitureLabel(faceLabel) : undefined,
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
      faces = { front: furnitureOf(content, "front"), rear: furnitureOf(content, "rear") };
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
