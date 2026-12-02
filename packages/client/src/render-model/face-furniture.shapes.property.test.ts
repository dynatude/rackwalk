// Feature: hall-polish, Property 6: Equipment appearances differ by a shape feature without colour
//
// **Validates: Requirements 3.8, 3.9, 3.10**
//
// For all pairs of the five Equipment appearances of Requirement 3, criteria 1 to 5
// (`compute-host-server`, `compute-vm-server`, `network-switch`, `generic-unit`, and its
// disk-shelf variant), the two appearances differ in at least one front shape feature that is at
// least 20 mm wide on the drawn face and that stands at an On_Screen_Contrast of at least 1.2
// against both plate shades around it. Every shape feature of each Equipment item of a generated
// Layout lies within the Equipment box, and neither the Component_Area of either face nor the grid
// cell of any Component on either face overlaps a shape feature of that face.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  KindName,
  LayoutAndState,
  PanelFace,
  WireComponent,
} from "@rackwalk/contract";
import { COMPUTE_KINDS } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbDataHallLayout, standaloneLayoutAndState } from "../../test/support/arb/geometry.js";
import { componentCellRect, rectsOverlap } from "../../test/support/face-footprints.js";
import { fixedComponent } from "../../test/support/fixed-hall.js";
import { COMPUTE_APPEARANCE_IDS, COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import {
  DISK_SHELF_TYPES,
  GENERIC_APPEARANCE_IDS,
  GENERIC_CLIENT_PART,
  PROVIDER_TYPE_FIELD,
} from "../extensions/generic/appearances.js";
import { NETWORK_APPEARANCE_IDS, NETWORK_CLIENT_PART } from "../extensions/network/appearances.js";
import {
  componentArea,
  componentPosition,
  faceComponents,
} from "../geometry/component-position.js";
import { BOUND_TEXT_MEASURE } from "../geometry/face-layout.js";
import { type EquipmentGeometry, placeHall } from "../geometry/place-hall.js";
import type { PlaneRect } from "../geometry/vec.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  buildAppearanceRegistry,
  type EquipmentAppearance,
  type ShapeFeature,
  shapeVariantOf,
} from "./appearances.js";
import { faceContentOf, faceFurnitureTable, PLATE_COLOURS } from "./face-furniture.js";
import { type CubeFace, onScreenContrast } from "./shading.js";

const EPS = 1e-9;
const MIN_FEATURE_WIDTH = 0.02;
const MIN_FEATURE_CONTRAST = 1.2;

const SWITCH = "Switch_Equipment" as KindName;
const GENERIC = "Generic_Equipment" as KindName;

function declaration(
  name: string,
  kinds: { name: KindName; appearanceId: string }[],
): ExtensionDeclarationPublic {
  return {
    name,
    entityKinds: [],
    equipmentKinds: kinds.map((k) => ({ ...k, height: 1 })),
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  };
}

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  declaration("Compute", [
    { name: COMPUTE_KINDS.hostServer, appearanceId: COMPUTE_APPEARANCE_IDS.hostServer },
    { name: COMPUTE_KINDS.vmServer, appearanceId: COMPUTE_APPEARANCE_IDS.vmServer },
  ]),
  declaration("Network", [{ name: SWITCH, appearanceId: NETWORK_APPEARANCE_IDS.switchEquipment }]),
  declaration("Generic", [{ name: GENERIC, appearanceId: GENERIC_APPEARANCE_IDS.equipment }]),
];

const REGISTRY = buildAppearanceRegistry([
  COMPUTE_CLIENT_PART,
  NETWORK_CLIENT_PART,
  GENERIC_CLIENT_PART,
]).registry;
const TABLE = faceFurnitureTable(DECLARATIONS, REGISTRY, BOUND_TEXT_MEASURE);

function registered(id: string): EquipmentAppearance {
  const appearance = REGISTRY.equipment(id);
  if (appearance === undefined) throw new Error(`appearance ${id} is not registered`);
  return appearance;
}

const GENERIC_UNIT = registered(GENERIC_APPEARANCE_IDS.equipment);
const DISK_SHELF = GENERIC_UNIT.shapeVariants?.find((v) => v.name === "disk-shelf");

/** The five appearances of Requirement 3, criteria 1 to 5, each with its shape features. */
const FIVE: readonly { name: string; features: readonly ShapeFeature[] }[] = [
  {
    name: "compute-host-server",
    features: registered(COMPUTE_APPEARANCE_IDS.hostServer).features ?? [],
  },
  {
    name: "compute-vm-server",
    features: registered(COMPUTE_APPEARANCE_IDS.vmServer).features ?? [],
  },
  {
    name: "network-switch",
    features: registered(NETWORK_APPEARANCE_IDS.switchEquipment).features ?? [],
  },
  { name: "generic-unit", features: GENERIC_UNIT.features ?? [] },
  { name: "generic-unit disk-shelf", features: DISK_SHELF?.features ?? [] },
];

/** The look of a feature, without its name or faces: what a viewer sees. */
const lookOf = (f: ShapeFeature) =>
  JSON.stringify({ rects: f.rects, colour: f.colour, fill: f.fill, cells: f.cells ?? null });

/** The front features of `own` that `other` has not got in the same look. */
function unmatchedFront(
  own: readonly ShapeFeature[],
  other: readonly ShapeFeature[],
): ShapeFeature[] {
  const looks = new Set(other.filter((f) => f.faces.includes("front")).map(lookOf));
  return own.filter((f) => f.faces.includes("front") && !looks.has(lookOf(f)));
}

/** The cube face of a Plane_Rect by its outward normal. */
function cubeFaceOf(face: PlaneRect): CubeFace {
  const { x, y, z } = face.normal;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (az >= ax && az >= ay) return z > 0 ? "pz" : "nz";
  if (ax >= ay) return x > 0 ? "px" : "nx";
  return y > 0 ? "py" : "ny";
}

/** The least On_Screen_Contrast of the feature against the two plate shades on `face`. */
function featureContrast(feature: ShapeFeature, face: PlaneRect): number {
  const shade = cubeFaceOf(face);
  return Math.min(
    ...[PLATE_COLOURS.appearance, PLATE_COLOURS.appearanceAlternate].map((plate) =>
      onScreenContrast({ colour: feature.colour, face: shade }, { colour: plate, face: shade }),
    ),
  );
}

/** The widest rectangle of the feature on a face of `width`, in metres. */
const featureWidth = (feature: ShapeFeature, width: number) =>
  Math.max(...feature.rects.map((r) => (r.u1 - r.u0) * width));

/** Whether the pair differs, seen on `face`, by a qualifying feature; the description of it. */
function distinguishing(
  a: readonly ShapeFeature[],
  b: readonly ShapeFeature[],
  face: PlaneRect,
): string | undefined {
  for (const f of [...unmatchedFront(a, b), ...unmatchedFront(b, a)]) {
    if (
      featureWidth(f, face.width) >= MIN_FEATURE_WIDTH - EPS &&
      featureContrast(f, face) >= MIN_FEATURE_CONTRAST
    ) {
      return f.name;
    }
  }
  return undefined;
}

function insideBox(equipment: EquipmentGeometry, face: PlaneRect, u: number, v: number): boolean {
  const p = {
    x: face.center.x + face.right.x * u + face.up.x * v,
    y: face.center.y + face.right.y * u + face.up.y * v,
    z: face.center.z + face.right.z * u + face.up.z * v,
  };
  const { min, max } = equipment.box;
  return (
    p.x >= min.x - EPS &&
    p.x <= max.x + EPS &&
    p.y >= min.y - EPS &&
    p.y <= max.y + EPS &&
    p.z >= min.z - EPS &&
    p.z <= max.z + EPS
  );
}

/** A face-relative rectangle in face-local metres. */
const inMetres = (r: ShapeFeature["rects"][number], face: PlaneRect) => ({
  u0: r.u0 * face.width,
  u1: r.u1 * face.width,
  v0: r.v0 * face.height,
  v1: r.v1 * face.height,
});

/** Interior overlap beyond EPS. */
const overlaps = (
  a: { u0: number; u1: number; v0: number; v1: number },
  b: { u0: number; u1: number; v0: number; v1: number },
) =>
  rectsOverlap(
    { u0: a.u0 + EPS, u1: a.u1 - EPS, v0: a.v0 + EPS, v1: a.v1 - EPS },
    { u0: b.u0, u1: b.u1, v0: b.v0, v1: b.v1 },
  );

/** A provider type: a disk-shelf type in any letter case, or another type. */
const arbProviderType: fc.Arbitrary<string | undefined> = fc.oneof(
  fc
    .tuple(
      fc.constantFrom(...DISK_SHELF_TYPES),
      fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
    )
    .map(([t, up]) =>
      Array.from(t)
        .map((c, i) => (up[i] === true ? c.toUpperCase() : c.toLowerCase()))
        .join(""),
    ),
  fc.constantFrom(
    "ec2:instance",
    "rds:db",
    "Microsoft.Sql/servers",
    "s3:buckets",
    "ec2:volume ",
    "",
  ),
  fc.constant(undefined),
);

const SLOTS = 64;

const arbCase = fc.record({
  hall: arbDataHallLayout({ declared: false, minRows: 1, maxRows: 3 }).filter((h) =>
    h.rows.some((row) => row.racks.some((rack) => rack.placements.length > 0)),
  ),
  counts: fc.array(fc.tuple(fc.nat({ max: 6 }), fc.nat({ max: 6 })), {
    minLength: SLOTS,
    maxLength: SLOTS,
  }),
  types: fc.array(arbProviderType, { minLength: SLOTS, maxLength: SLOTS }),
});

/** The Layout and state with provider types on the Generic entities and Components on both faces. */
function buildState(c: CaseValue): LayoutAndState {
  const response = standaloneLayoutAndState(c.hall);
  const components: WireComponent[] = [];
  response.entities.forEach((entity, i) => {
    const providerType = c.types[i % SLOTS];
    if (entity.kind === GENERIC && providerType !== undefined) {
      entity.fields = { ...entity.fields, [PROVIDER_TYPE_FIELD]: providerType };
    }
    const [front, rear] = c.counts[i % SLOTS] ?? [0, 0];
    const add = (face: PanelFace, n: number) => {
      for (let k = 0; k < n; k++) {
        const key = `${entity.key}:${face}-${k}` as ComponentKey;
        components.push(fixedComponent(key, entity.key, face));
      }
    };
    add("front", front);
    add("rear", rear);
  });
  response.components = components;
  return response;
}

type CaseValue = typeof arbCase extends fc.Arbitrary<infer T> ? T : never;

describe("Property 6: Equipment appearances differ by a shape feature without colour", () => {
  it("has the five appearances registered, the disk-shelf variant among them", () => {
    expect(DISK_SHELF).toBeDefined();
    for (const a of FIVE) expect(a.features.length, a.name).toBeGreaterThan(0);
  });

  it("every pair of the five differs by a wide, contrasting front feature; every feature lies in the box and outside the Component_Area", () => {
    fc.assert(
      fc.property(arbCase, (c) => {
        const state = fromLayoutAndState(buildState(c));
        const geometry = placeHall(state.layout, { faceFurniture: TABLE });
        const failures: string[] = [];
        for (const [entityKey, equipment] of geometry.equipment) {
          const content = faceContentOf(equipment.equipmentKind, DECLARATIONS, REGISTRY);
          if (content.appearance.source !== "appearance") continue;
          const appearance = content.appearance.appearance;
          const fields = state.entities.get(entityKey as EntityKey)?.fields;
          const variant = shapeVariantOf(appearance, fields);
          const features = variant?.features ?? appearance.features ?? [];
          const name = variant !== undefined ? `${appearance.id} ${variant.name}` : appearance.id;
          const own = FIVE.find((a) => a.name === name);
          if (own === undefined) {
            failures.push(`${entityKey}: appearance ${name} is none of the five`);
            continue;
          }

          // Req 3.8: against each other of the five, seen on this item's front face.
          for (const other of FIVE) {
            if (other.name === own.name) continue;
            if (distinguishing(own.features, other.features, equipment.frontFace) === undefined) {
              failures.push(`${name} and ${other.name} differ by no qualifying shape feature`);
            }
          }

          for (const panelFace of ["front", "rear"] as const) {
            const face = panelFace === "front" ? equipment.frontFace : equipment.rearFace;
            const onFace = features.filter((f) => f.faces.includes(panelFace));
            const area = componentArea(geometry, equipment, panelFace);
            const cells = faceComponents(state, entityKey as EntityKey, panelFace).map((key) => ({
              key,
              rect: componentCellRect(geometry, state, key),
            }));
            for (const f of onFace) {
              for (const r of f.rects) {
                // Req 3.9: within the Equipment box.
                const corners: [number, number][] = [
                  [r.u0, r.v0],
                  [r.u0, r.v1],
                  [r.u1, r.v0],
                  [r.u1, r.v1],
                ];
                for (const [u, v] of corners) {
                  if (!insideBox(equipment, face, u * face.width, v * face.height)) {
                    failures.push(`${entityKey} ${panelFace} ${f.name} leaves the Equipment box`);
                  }
                }
                // Req 3.10: reserved from the Component_Area and every Component cell.
                // An empty Component_Area (undefined) overlaps nothing, and its Components get no
                // cell and no position (user decision during task 7.2).
                const m = inMetres(r, face);
                if (area !== undefined && overlaps(area, m)) {
                  failures.push(
                    `${entityKey} ${panelFace} Component_Area ${JSON.stringify(area)} overlaps ${f.name}`,
                  );
                }
                for (const cell of cells) {
                  if (area === undefined) {
                    if (
                      cell.rect !== undefined ||
                      componentPosition(geometry, state, cell.key) !== undefined
                    ) {
                      failures.push(`${cell.key} is placed on a face with an empty Component_Area`);
                    }
                  } else if (cell.rect === undefined) {
                    failures.push(`${cell.key} has no cell`);
                  } else if (overlaps(cell.rect, m)) {
                    failures.push(`${cell.key} cell overlaps ${f.name} on ${panelFace}`);
                  }
                }
              }
            }
          }
        }
        expect(failures.slice(0, 10)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
