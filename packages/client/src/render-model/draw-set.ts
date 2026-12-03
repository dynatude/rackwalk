// The draw set of the Hall_Renderer (hall-view design.md, Overview idea 4 and design choices 5, 6,
// 16, and 28; Requirement 1, criterion 6; Requirement 4, criterion 18; Requirement 10, criteria
// 1, 5, 6, 16, 17, 19 to 21). Pure: no `three`, no DOM (design choice 3). The world frame and the
// heading convention are those of `../geometry/vec.ts`.
//
// "The camera's view can show" a Hall_Item when a part of it lies inside the camera's field of
// view and is not fully hidden behind other parts of the Data_Hall (requirements.md,
// Introduction). The predicates here decide that conservatively and leave the rest to the GPU:
// - Frustum culling tests boxes and segments against the six planes of the view frustum, each
//   pushed outward by `CULL_MARGIN`. A box is culled only when it lies wholly outside one plane, so
//   a box near a frustum corner may pass although it misses the frustum. Such an extra item lies
//   outside the view and does not appear; the GPU clips it (design choice 5).
// - Face orientation: a Component on a face, a Status_LED, and a VM_Marker are drawn only while
//   their face is turned toward the camera, that is while the eye lies in front of the face's
//   plane (within `ORIENTATION_EPSILON`). Behind that plane the face is hidden by the opaque Rack
//   body (design choice 11). Every Equipment face of a Rack lies in one plane, the Rack's face
//   moved back by `RACK_FRAME.equipmentSetBack` into the recess (hall-polish design choice 11),
//   so the per-Rack Component test uses that plane (`equipmentFacePlane`), which holds the
//   Components that stand off each Equipment face, and is the same test as for each Equipment
//   face on it.
// - Occlusion between drawn things is the GPU depth test, not decided here.
// - The Component_Draw_Distance test and the View_Layer test are exact, per Component: a Component
//   is drawn only when its distance from the eye is at most the effective Component_Draw_Distance
//   (`effectiveDrawDistance`, design choice 16). Links and Equipment have no distance test
//   (Requirement 10, criterion 6; Requirement 1, criterion 6).
//
// The View_Layer of a kind (design choice 28): a Component_Kind or Link_Kind that an Extension with
// a View_Layer declares is drawn only while that View_Layer is on, that is while the Extension's
// name is in `RenderSettings.layersOn`. A kind of an Extension without a View_Layer, and a kind
// that no declaration names, has no View_Layer to turn off and is always drawn, as in
// `selection/associations.ts`. Equipment is drawn whatever View_Layers are on (Requirement 10,
// criterion 19), and its Status_LEDs show the Health_State that the backend gives, which includes
// the counted Components at any distance (Requirement 10, criterion 5): nothing here reads health.
//
// The Components of a Front_Panel or Rear_Panel in Interactive_Mode get the same tests as any other
// Components. While their View_Layer is on, Requirement 10, criterion 1 draws them on the face like
// the others; while it is off, the Interactive_Mode panel, which is DOM (design choice 22), still
// lists them (Requirement 10, criterion 16; Requirement 4, criterion 20), not the 3D layer.
// Requirement 10, criterion 20 and Property 18 constrain only the panels that are not in
// Interactive_Mode, so this treatment satisfies both.
//
// Cost: `visibleComponents`, `drawnEquipment`, and `faceIndicators` test every Rack once against
// the frustum and then touch only the Equipment and Components of the Racks that pass, so the work
// is proportional to the Racks of the Data_Hall plus the contents of the Racks in view.
// `visibleLinks` tests every Link of the Data_Hall, since Links are drawn at any distance; it keeps
// each Link's route and the route's bounding box in a cache per displayed state, which it drops
// when the state's `version`, the geometry, or the declarations change. The reducer bumps
// `version` on every part it applies (`apply-hall-part.ts`), so a state that is changed only
// through the reducer never reads a stale route.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
  type LinkKey,
  type LinkKindPublic,
  type PanelFace,
} from "@rackwalk/contract";
import {
  COMPONENT_FACE_OFFSET,
  cellPoint,
  componentArea,
  componentGrid,
  faceComponents,
} from "../geometry/component-position.js";
import { routeLink } from "../geometry/link-route.js";
import {
  type HallGeometry,
  type Pose,
  RACK_FRAME,
  type RackPlacement,
} from "../geometry/place-hall.js";
import {
  add3,
  type Box3,
  distance3,
  dot3,
  normalize3,
  type PlaneRect,
  scale3,
  sub3,
  type Vec3,
  type ViewBasis,
  viewBasis,
} from "../geometry/vec.js";
import type { DrawnItems } from "../navigation/pick.js";
import type { RackwalkSettings } from "../settings/settings.js";
import {
  type DisplayedState,
  isComponentResolved,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import type { ResolvedColorBy } from "./color-by.js";

// ---- Types (design.md, "Appearance registry, geometry, camera, and draw set") ----------------

/**
 * The camera of the draw set: a pose with heading and pitch, and a symmetric perspective lens.
 * Its axes are `viewBasis(heading, pitch)` (`../geometry/vec.ts`): the forward direction of
 * heading `h` and pitch `p` is (sin h cos p, sin p, cos h cos p), its right (-cos h, 0, sin h)
 * stays horizontal, and its up is right × forward. A level camera (p = 0) looks along
 * (sin h, 0, cos h) with up +y, as before the pitch was added.
 */
export interface Camera {
  pose: Pose;
  /** The full vertical field of view, in radians, between 0 and π. */
  fovY: number;
  /** The width of the view over its height. */
  aspect: number;
  /** The distance of the near plane along the forward direction, in metres, above 0. */
  near: number;
  /** The distance of the far plane along the forward direction, in metres, above `near`. */
  far: number;
}

/**
 * The settings of one frame. The design's three fields plus `declarations`, the public
 * Extension_Declarations of the Data_Hall list, through which the draw set learns which Extension
 * declares each Component_Kind and Link_Kind, and so which View_Layer it belongs to, and the route
 * of each Link_Kind.
 */
export interface RenderSettings {
  /** The stored Component_Draw_Distance, shortened while the Reduced_Detail_Mode is on. */
  effectiveDrawDistance: number;
  /** The names of the Extensions whose View_Layer is on (design choice 28). */
  layersOn: ReadonlySet<string>;
  /** Whether the Reduced_Detail_Mode is on (design choice 16). */
  reducedDetail: boolean;
  declarations: readonly ExtensionDeclarationPublic[];
  /**
   * For the benchmark only (tasks.md, task 19.1, the `nocull` variant): when true, nothing is culled
   * against the view frustum. Face orientation and the Component_Draw_Distance still apply.
   */
  cullDisabled?: boolean;
  /**
   * The Color_By_Mode that applies in the open Data_Hall (`resolveColorBy`; hall-polish
   * Requirement 4); absent: None. Hall-polish task 32.3 sets it from the stored mode.
   */
  colorBy?: ResolvedColorBy;
  /**
   * For the benchmark only (hall-polish tasks.md, tasks 34.2 and 66.1): the rows of the
   * Reduced_Detail_Mode tables of Requirements 27 and 46 whose treatment applies while the mode is off, so that each row's cost
   * is measured on its own. Absent: none. While the mode is on, every row applies.
   */
  reducedRows?: ReadonlySet<ReducedDetailRow>;
}

/**
 * The rows of the Reduced_Detail_Mode table of hall-polish Requirement 27 that change what is
 * drawn (design choice 27); every other row is kept, and multisampling is the render target's
 * (`HallRenderer.setReducedDetail`):
 * - `slotNumbers`: the Rack_Slot numbers on the posts are left out (`static-hall.ts`).
 * - `faceFineDetail`: the vent slots, drive bays, port outlines, and drive sleds are left out
 *   (`setFaceReducedDetail`, `face-shapes.ts`).
 * - `perforation`: the Cold_Aisle perforation is left out (`DecorationLayer.setPerforation`).
 * - `lightFixtures`: the Light_Fixtures are drawn as unlit strips that cast no pool of light and
 *   no sheen (`setFixtureLight`, `lighting.ts`, from `decoration-layer.ts`).
 * - `lighting`: the `LIGHTING` block at 0, which leaves out the pools of light, the floor sheen,
 *   the contact shadows, the shadows between units, the glow, and the Relief_Highlight
 *   (`setLightingStrength`).
 * - `rearFittings`: the power strips and cable managers are left out (`static-hall.ts`).
 * - `linkStyle`: the Links are drawn as simple lines (`link-layer.ts`, `link-instances.ts`).
 *
 * And the rows of the table of hall-polish Requirement 46 (task 66.1) that change what is drawn;
 * every other effect of Requirements 29 to 45 is kept and reads no `reducedDetail` flag:
 * - `patternZoneTone`: the lights and details of the server and Switch Pattern_Zones, with the
 *   dashed details of the Switch variants, are drawn as the Pattern_Zone's average tone
 *   (`setFacePatternTone`, `face-material.ts`, from `equipment-layer.ts`).
 * - `reliefHighlight`: the Relief_Highlight is left out (`setReliefHighlight`, `lighting.ts`, from
 *   `equipment-layer.ts`); the `lighting` row also leaves it out, with the other lighting terms.
 */
export const REDUCED_DETAIL_ROWS = [
  "slotNumbers",
  "faceFineDetail",
  "perforation",
  "lightFixtures",
  "lighting",
  "rearFittings",
  "linkStyle",
  "patternZoneTone",
  "reliefHighlight",
] as const;

export type ReducedDetailRow = (typeof REDUCED_DETAIL_ROWS)[number];

/**
 * Whether the Reduced_Detail_Mode treatment of `row` applies to the frame: while the mode is on,
 * or while the bench switch of the row is set. Pure.
 */
export function rowReduced(
  modeOn: boolean,
  settings: Pick<RenderSettings, "reducedRows"> | undefined,
  row: ReducedDetailRow,
): boolean {
  return modeOn || settings?.reducedRows?.has(row) === true;
}

/** The part of `RenderSettings` that the Equipment draw set reads. */
export type CullSettings = Pick<RenderSettings, "cullDisabled">;

/** The longest effective Component_Draw_Distance while the Reduced_Detail_Mode is on, in metres. */
export const REDUCED_DETAIL_DRAW_DISTANCE = 4;

/** How far, in metres, the frustum planes are pushed outward for culling (see the file header). */
export const CULL_MARGIN = 0.01;

/** How far, in metres, the eye may lie behind a face's plane while the face counts as turned toward it. */
export const ORIENTATION_EPSILON = 1e-9;

/** The route that a Link_Kind no declaration names is drawn along: the one the contract declares. */
const DEFAULT_LINK_KIND: Pick<LinkKindPublic, "route"> = { route: "overhead-trays" };

const FACES: readonly PanelFace[] = ["front", "rear"];

// ---- Settings ---------------------------------------------------------------------------------

/**
 * The effective Component_Draw_Distance: the stored one, or, while the Reduced_Detail_Mode is on,
 * the smaller of it and 4 m (design choice 16). The stored setting is never changed.
 */
export function effectiveDrawDistance(
  settings: Pick<RackwalkSettings, "componentDrawDistance" | "reducedDetailMode">,
): number {
  return settings.reducedDetailMode
    ? Math.min(settings.componentDrawDistance, REDUCED_DETAIL_DRAW_DISTANCE)
    : settings.componentDrawDistance;
}

/** The `RenderSettings` of the stored Rackwalk_Settings, the on View_Layers, and the declarations. */
export function renderSettings(
  stored: Pick<RackwalkSettings, "componentDrawDistance" | "reducedDetailMode">,
  layersOn: ReadonlySet<string>,
  declarations: readonly ExtensionDeclarationPublic[],
): RenderSettings {
  return {
    effectiveDrawDistance: effectiveDrawDistance(stored),
    layersOn,
    reducedDetail: stored.reducedDetailMode,
    declarations,
  };
}

// ---- View_Layers ------------------------------------------------------------------------------

/** Which Component_Kinds and Link_Kinds are drawn under the current View_Layers. */
interface KindIndex {
  componentOn(kind: KindName): boolean;
  linkOn(kind: KindName): boolean;
  linkKind(kind: KindName): Pick<LinkKindPublic, "route">;
}

function indexKinds(settings: RenderSettings): KindIndex {
  const componentOn = new Map<KindName, boolean>();
  const linkOn = new Map<KindName, boolean>();
  const linkKinds = new Map<KindName, LinkKindPublic>();
  for (const decl of settings.declarations) {
    const on = decl.viewLayer === undefined || settings.layersOn.has(decl.name);
    for (const kind of decl.componentKinds) {
      if (!componentOn.has(kind.name)) componentOn.set(kind.name, on);
    }
    for (const kind of decl.linkKinds) {
      if (!linkOn.has(kind.name)) linkOn.set(kind.name, on);
      if (!linkKinds.has(kind.name)) linkKinds.set(kind.name, kind);
    }
  }
  return {
    componentOn: (kind) => componentOn.get(kind) ?? true,
    linkOn: (kind) => linkOn.get(kind) ?? true,
    linkKind: (kind) => linkKinds.get(kind) ?? DEFAULT_LINK_KIND,
  };
}

// ---- The view frustum -------------------------------------------------------------------------

/** A plane with a unit normal; the inside is where `dot(normal, p) + offset >= 0`. */
export interface Plane {
  normal: Vec3;
  offset: number;
}

/** The camera's unit forward, right, and up directions (see `Camera`). */
function cameraBasis(camera: Camera): ViewBasis {
  return viewBasis(camera.pose.heading, camera.pose.pitch);
}

/**
 * The six planes of the camera's view frustum, inside facing inward: near, far, left, right,
 * bottom, top. Exact; culling here pushes them out by `CULL_MARGIN`, and the exact
 * field-of-view tests of `field-of-view.ts` use them as they are.
 */
export function frustumPlanes(camera: Camera): Plane[] {
  const eye = camera.pose.position;
  const { forward, right, up } = cameraBasis(camera);
  const tanY = Math.tan(camera.fovY / 2);
  const tanX = tanY * camera.aspect;
  const through = (n: Vec3): Plane => {
    const normal = normalize3(n);
    return { normal, offset: -dot3(normal, eye) };
  };
  return [
    { normal: forward, offset: -dot3(forward, eye) - camera.near },
    { normal: scale3(forward, -1), offset: dot3(forward, eye) + camera.far },
    through(sub3(scale3(forward, tanX), right)),
    through(add3(scale3(forward, tanX), right)),
    through(sub3(scale3(forward, tanY), up)),
    through(add3(scale3(forward, tanY), up)),
  ];
}

/** The frustum planes of the frame, or none while `cullDisabled` is set, so every test passes. */
function cullPlanes(camera: Camera, settings: CullSettings | undefined): Plane[] {
  return settings?.cullDisabled === true ? [] : frustumPlanes(camera);
}

/** Whether the box may meet the frustum: it lies wholly outside no plane pushed out by the margin. */
function boxMayBeInView(planes: readonly Plane[], box: Box3): boolean {
  for (const { normal: n, offset } of planes) {
    const px = n.x >= 0 ? box.max.x : box.min.x;
    const py = n.y >= 0 ? box.max.y : box.min.y;
    const pz = n.z >= 0 ? box.max.z : box.min.z;
    if (n.x * px + n.y * py + n.z * pz + offset < -CULL_MARGIN) return false;
  }
  return true;
}

/** Whether a part of the segment from `a` to `b` lies in the frustum pushed out by the margin. */
function segmentInView(planes: readonly Plane[], a: Vec3, b: Vec3): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const { normal, offset } of planes) {
    const fa = dot3(normal, a) + offset + CULL_MARGIN;
    const fb = dot3(normal, b) + offset + CULL_MARGIN;
    if (fa < 0 && fb < 0) return false;
    if (fa < 0) t0 = Math.max(t0, fa / (fa - fb));
    else if (fb < 0) t1 = Math.min(t1, fa / (fa - fb));
    if (t0 > t1) return false;
  }
  return true;
}

/** Whether a part of the polyline lies in the frustum pushed out by the margin. */
function polylineInView(planes: readonly Plane[], points: readonly Vec3[]): boolean {
  const [first] = points;
  if (first === undefined) return false;
  if (points.length === 1) return segmentInView(planes, first, first);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a !== undefined && b !== undefined && segmentInView(planes, a, b)) return true;
  }
  return false;
}

// ---- Faces ------------------------------------------------------------------------------------

/** Whether the face is turned toward the eye: the eye lies in front of the face's plane. */
function facesEye(face: PlaneRect, eye: Vec3): boolean {
  return dot3(sub3(eye, face.center), face.normal) > -ORIENTATION_EPSILON;
}

/**
 * The plane of the Equipment faces on a Rack face: the Rack's face rectangle, which holds every
 * Equipment face on it, moved back into the recess by `RACK_FRAME.equipmentSetBack`.
 */
function equipmentFacePlane(rackFace: PlaneRect): PlaneRect {
  return {
    ...rackFace,
    center: add3(rackFace.center, scale3(rackFace.normal, -RACK_FRAME.equipmentSetBack)),
  };
}

/** The bounding box of the face rectangle and of its copy `depth` metres in front of it. */
function faceSlab(face: PlaneRect, depth: number): Box3 {
  const hw = scale3(face.right, face.width / 2);
  const hh = scale3(face.up, face.height / 2);
  const out = scale3(face.normal, depth);
  const corners: Vec3[] = [];
  for (const su of [-1, 1]) {
    for (const sv of [-1, 1]) {
      for (const sn of [0, 1]) {
        corners.push(
          add3(add3(face.center, scale3(hw, su)), add3(scale3(hh, sv), scale3(out, sn))),
        );
      }
    }
  }
  return boundsOf(corners);
}

/** The axis-aligned bounding box of the points. */
function boundsOf(points: readonly Vec3[]): Box3 {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    minZ = Math.min(minZ, p.z);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
    maxZ = Math.max(maxZ, p.z);
  }
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

/**
 * The one predicate that decides whether a face of an Equipment item, or of a Rack, is shown in
 * the frame: it is turned toward the eye and the face, with the Components that stand off it,
 * may lie in the view. The Status_LED and the VM_Marker of a face are both drawn exactly when it
 * holds (Requirement 1, criterion 6; Requirement 4, criterion 18; Property 22).
 */
function faceShown(planes: readonly Plane[], eye: Vec3, face: PlaneRect): boolean {
  return facesEye(face, eye) && boxMayBeInView(planes, faceSlab(face, COMPONENT_FACE_OFFSET));
}

// ---- Equipment --------------------------------------------------------------------------------

/** The drawn faces of one drawn Equipment item. */
export interface FaceIndicator {
  entityKey: EntityKey;
  face: PanelFace;
  /** Whether the Status_LED on this face is drawn in the frame. */
  statusLed: boolean;
  /**
   * Whether the VM_Marker on this face is drawn in the frame: for a VM_Server exactly when its
   * Status_LED is, and never for other Equipment_Kinds.
   */
  vmMarker: boolean;
}

/** Calls `visit` for each Rack of the layout that may lie in the view, with its placements. */
function forEachRackInView(
  state: DisplayedState,
  geometry: HallGeometry,
  planes: readonly Plane[],
  visit: (rack: RackPlacement, entityKeys: EntityKey[]) => void,
): void {
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      const placement = geometry.racks.get(rack.id);
      if (placement === undefined || !boxMayBeInView(planes, placement.box)) continue;
      visit(
        placement,
        rack.placements.map((p) => p.entityKey),
      );
    }
  }
}

/**
 * Every Equipment item of the current Data_Hall that the camera's view can show, whatever
 * View_Layers are on (Requirement 10, criterion 19), in Row, Rack, and Rack_Slot order. Culled per
 * Rack and then per Equipment box against the frustum, conservatively; never by distance.
 */
export function drawnEquipment(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings?: CullSettings,
): EntityKey[] {
  const planes = cullPlanes(camera, settings);
  const out: EntityKey[] = [];
  forEachRackInView(state, geometry, planes, (_rack, entityKeys) => {
    for (const key of entityKeys) {
      const equipment = geometry.equipment.get(key);
      if (equipment === undefined || !isEquipmentResolved(state, key)) continue;
      if (boxMayBeInView(planes, equipment.box)) out.push(key);
    }
  });
  return out;
}

/**
 * The per-box test of `drawnEquipment` for the camera: whether the camera's view can show an
 * Equipment item with the given box, by the same conservative frustum test. An Equipment box lies
 * inside its Rack's box, so passing it implies passing the per-Rack test too.
 */
export function equipmentBoxInView(
  camera: Camera,
  settings?: CullSettings,
): (box: Box3) => boolean {
  const planes = cullPlanes(camera, settings);
  return (box) => boxMayBeInView(planes, box);
}

/**
 * The polyline test of `visibleLinkRoutes` for the camera: whether a part of the polyline (a
 * single point included) lies in the view, by the same frustum and margin.
 */
export function polylineInViewOf(
  camera: Camera,
  settings?: CullSettings,
): (points: readonly Vec3[]) => boolean {
  const planes = cullPlanes(camera, settings);
  return (points) => polylineInView(planes, points);
}

/**
 * For both faces of each Equipment item of `drawnEquipment`, whether its Status_LED and its
 * VM_Marker are drawn. Both come from `faceShown`, so on a VM_Server the VM_Marker is drawn exactly
 * when the Status_LED of the same face is, at every distance (Requirement 1, criterion 6;
 * Requirement 4, criterion 18).
 */
export function faceIndicators(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings?: CullSettings,
): FaceIndicator[] {
  const planes = cullPlanes(camera, settings);
  const eye = camera.pose.position;
  const out: FaceIndicator[] = [];
  for (const key of drawnEquipment(state, geometry, camera, settings)) {
    const equipment = geometry.equipment.get(key);
    if (equipment === undefined) continue;
    const isVm = equipment.equipmentKind === COMPUTE_KINDS.vmServer;
    for (const face of FACES) {
      const shown = faceShown(
        planes,
        eye,
        face === "front" ? equipment.frontFace : equipment.rearFace,
      );
      out.push({ entityKey: key, face, statusLed: shown, vmMarker: isVm && shown });
    }
  }
  return out;
}

// ---- Components -------------------------------------------------------------------------------

/**
 * The Components that the Hall_Renderer draws in the frame (Requirement 10, criteria 1, 16, 20):
 * each resolved Component on a face of a resolved Equipment item whose Component_Kind is on under
 * the View_Layers, whose face is shown (turned toward the camera and in view, tested per Rack and
 * conservative), and whose position lies within the effective Component_Draw_Distance of the eye
 * (exact). In Row, Rack, Rack_Slot, face (front first), and key order.
 */
export function visibleComponents(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings: RenderSettings,
): ComponentKey[] {
  const planes = cullPlanes(camera, settings);
  const eye = camera.pose.position;
  const kinds = indexKinds(settings);
  const maxDistance = settings.effectiveDrawDistance;
  const out: ComponentKey[] = [];
  forEachRackInView(state, geometry, planes, (rack, entityKeys) => {
    // The Components stand off the Equipment faces in the recess, behind the Rack's outer plane.
    const shown = {
      front: faceShown(planes, eye, equipmentFacePlane(rack.frontFace)),
      rear: faceShown(planes, eye, equipmentFacePlane(rack.rearFace)),
    };
    if (!shown.front && !shown.rear) return;
    for (const entityKey of entityKeys) {
      const equipment = geometry.equipment.get(entityKey);
      if (equipment === undefined || !state.componentsByEntity.has(entityKey)) continue;
      if (!isEquipmentResolved(state, entityKey)) continue;
      for (const face of FACES) {
        if (!shown[face]) continue;
        // The same area, keys, grid, and cell points as `componentPosition`, computed once per face.
        const area = componentArea(geometry, equipment, face);
        // An empty Component area places no Component of this face (hall-polish task 7.2).
        if (area === undefined) continue;
        const keys = faceComponents(state, entityKey, face);
        const { columns, rows } = componentGrid(keys.length, area.u1 - area.u0, area.v1 - area.v0);
        keys.forEach((key, index) => {
          const component = state.components.get(key);
          if (component === undefined || !isComponentResolved(state, key)) return;
          if (!kinds.componentOn(component.kind)) return;
          const position = cellPoint(area, {
            columns,
            rows,
            column: index % columns,
            row: Math.floor(index / columns),
          });
          if (distance3(eye, position) <= maxDistance) out.push(key);
        });
      }
    }
  });
  return out;
}

// ---- Links ------------------------------------------------------------------------------------

interface CachedRoute {
  points: readonly Vec3[];
  box: Box3;
}

interface RouteCache {
  version: number;
  geometry: HallGeometry;
  declarations: readonly ExtensionDeclarationPublic[];
  routes: Map<LinkKey, CachedRoute | null>;
}

const routeCaches = new WeakMap<DisplayedState, RouteCache>();

function routeCacheFor(
  state: DisplayedState,
  geometry: HallGeometry,
  declarations: readonly ExtensionDeclarationPublic[],
): RouteCache {
  const cached = routeCaches.get(state);
  if (
    cached !== undefined &&
    cached.version === state.version &&
    cached.geometry === geometry &&
    cached.declarations === declarations
  ) {
    return cached;
  }
  const fresh: RouteCache = { version: state.version, geometry, declarations, routes: new Map() };
  routeCaches.set(state, fresh);
  return fresh;
}

/**
 * The Links that the Hall_Renderer draws in the frame, each with its route through the
 * Cable_Trays (`routeLink`): every resolved Link of the current Data_Hall whose Link_Kind is on
 * under the View_Layers and a part of whose route lies in the view, at any distance (Requirement
 * 10, criteria 6, 17, 21). A Link whose endpoint has no Equipment in the geometry has no route and
 * is left out. In the order of `state.links`.
 */
export function visibleLinkRoutes(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings: RenderSettings,
): Map<LinkKey, readonly Vec3[]> {
  const planes = cullPlanes(camera, settings);
  const kinds = indexKinds(settings);
  const cache = routeCacheFor(state, geometry, settings.declarations);
  const out = new Map<LinkKey, readonly Vec3[]>();
  for (const [key, link] of state.links) {
    if (!kinds.linkOn(link.kind) || !isLinkResolved(state, key)) continue;
    let route = cache.routes.get(key);
    if (route === undefined) {
      const points = routeLink(geometry, state, link, kinds.linkKind(link.kind));
      route = points === undefined ? null : { points, box: boundsOf(points) };
      cache.routes.set(key, route);
    }
    if (route === null || !boxMayBeInView(planes, route.box)) continue;
    if (polylineInView(planes, route.points)) out.set(key, route.points);
  }
  return out;
}

/** The keys of `visibleLinkRoutes` (design.md, "visibleLinks"). */
export function visibleLinks(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings: RenderSettings,
): LinkKey[] {
  return [...visibleLinkRoutes(state, geometry, camera, settings).keys()];
}

/** The drawn Components and Links of the frame, in the form that picking reads (`pick.ts`). */
export function drawnItems(
  state: DisplayedState,
  geometry: HallGeometry,
  camera: Camera,
  settings: RenderSettings,
): DrawnItems {
  return {
    components: new Set(visibleComponents(state, geometry, camera, settings)),
    links: visibleLinkRoutes(state, geometry, camera, settings),
  };
}
