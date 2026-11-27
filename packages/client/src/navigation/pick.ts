// Pointer picking (hall-view design.md, design choice 21; Requirement 4, criterion 1; Requirement
// 5, criteria 1, 18, 19). Pure: no `three`, no DOM.
//
// A pointer pick is a CPU ray test against the pure hall geometry, not GPU colour picking. The
// impure shell casts the ray from the camera through the pointer (for example with three.js
// `Raycaster.setFromCamera`) and passes it here with the current draw set and view-projection.
//
// Surface picking, in the order design choice 21 gives:
// 1. Rack boxes: the Rack whose box the ray enters first. It hides everything behind it.
// 2. Equipment: the ray must cross the facing face of that Rack, the front or rear face whose
//    normal points against the ray. The Equipment item of that Rack whose face (its Rack_Slots on
//    that face) holds the crossing point is hit. A crossing in an empty Rack_Slot, or through the
//    Rack's side or top, hits the Rack only, which picks nothing but still hides what lies behind.
// 3. Components: among the Components that the Equipment item holds on that face and that the draw
//    set draws, the one whose grid cell (component-position.ts) holds the ray's crossing with the
//    plane that the Components stand on. The cell is the Component's rectangle, so picking uses
//    the same positions as drawing. A Component that is not drawn is never picked (criterion 18).
//
// Link picking (criterion 19): every drawn Link's route is projected to the screen, and the Link
// whose projected polyline passes nearest to the pointer, within LINK_PICK_TOLERANCE_PX pixels, is
// the Link candidate. A Link candidate wins over the surface hit when it is not behind it:
// - over an Equipment item or a bare Rack, when its view depth is at most the surface hit's depth
//   plus LINK_DEPTH_SLACK, so a cable running down a server face is picked rather than the server;
// - over a Component, only when it is nearer than the Component by more than LINK_DEPTH_SLACK,
//   because a Link ends at its Components and a pointer on a drawn Component means the Component.
//
// Interaction_Distance (Requirement 4, criterion 1): an Equipment or Component hit reports whether
// the camera lies within INTERACTION_DISTANCE of the hit face, the Front_Panel or Rear_Panel of the
// Equipment item (distance to the nearest point of that face). Only then may the panel enter
// Interactive_Mode. Keyboard picking uses the focused item directly and does not come here.
import type { ComponentKey, EntityKey, LinkKey, PanelFace, Rack, RackId } from "@rackwalk/contract";
import {
  COMPONENT_FACE_OFFSET,
  COMPONENT_GRID_HEIGHT_SHARE,
  COMPONENT_GRID_WIDTH_SHARE,
  componentGrid,
  faceComponents,
} from "../geometry/component-position.js";
import type { HallGeometry, RackPlacement } from "../geometry/place-hall.js";
import {
  add3,
  distance3,
  distanceToPlaneRect,
  type Mat4,
  normalize3,
  type PlaneRect,
  planeRectLocal,
  type Ray,
  rayAt,
  rayBoxInterval,
  rayPlaneRect,
  scale3,
  transformPoint4,
  type Vec3,
  type Vec4,
} from "../geometry/vec.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import { INTERACTION_DISTANCE } from "./face-panel.js";

/** The default screen-space distance within which a pointer picks a Link, in pixels. */
export const LINK_PICK_TOLERANCE_PX = 6;

/** The view depth, in metres, by which a Link may lie behind or must lie before a surface hit. */
export const LINK_DEPTH_SLACK = 0.02;

/** Route points nearer to the eye than this view depth, in metres, are clipped away. */
const MIN_CLIP_W = 1e-3;

/** What the renderer draws this frame (design choice 5): the input of the draw set (task 9.1). */
export interface DrawnItems {
  /** The keys of the drawn Components. */
  components: ReadonlySet<ComponentKey>;
  /** The drawn Links, each with its route polyline (`routeLink`). */
  links: ReadonlyMap<LinkKey, readonly Vec3[]>;
}

/** The screen that the pointer lies on, for the screen-space Link test. */
export interface PickScreen {
  /**
   * The camera's projection times its world-to-view transform, in the `Mat4` layout, such as
   * three.js `projectionMatrix.clone().multiply(matrixWorldInverse).elements`. Clip-space w is
   * then the view depth.
   */
  viewProjection: Mat4;
  /** The viewport size, in the same pixels as the tolerance (CSS pixels in the shell). */
  width: number;
  height: number;
  /** The Link tolerance in pixels; LINK_PICK_TOLERANCE_PX when absent. */
  tolerancePx?: number;
}

/** The common fields of a hit on the Front_Panel or Rear_Panel of an Equipment item. */
interface PanelHitFields {
  /** The entity whose Equipment item was hit. */
  entityKey: EntityKey;
  /** The face that was hit: the Front_Panel or the Rear_Panel. */
  face: PanelFace;
  /** The point where the ray meets the face, or the plane that the Components stand on. */
  point: Vec3;
  /** The distance from the camera to `point`. */
  distance: number;
  /** Whether the camera is within Interaction_Distance of the hit face (Requirement 4, criterion 1). */
  withinInteractionDistance: boolean;
}

/** The result of a pointer pick. */
export type PickHit =
  | ({ kind: "equipment" } & PanelHitFields)
  | ({ kind: "component"; componentKey: ComponentKey } & PanelHitFields)
  | {
      kind: "link";
      linkKey: LinkKey;
      /** The point of the Link's route nearest to the pointer on the screen. */
      point: Vec3;
      /** The distance from the camera to `point`. */
      distance: number;
      /** The screen distance from the pointer to the Link's projected route, in pixels. */
      pixelDistance: number;
    };

/**
 * The Hall_Item that a pointer ray picks, or undefined when it picks none: Equipment, Component, or
 * Link as the file header describes. `cameraPos` is the camera's eye position, from which the
 * Interaction_Distance is measured. Deterministic: ties go to the key or identifier that comes
 * first in code-unit order.
 */
export function pickRay(
  geometry: HallGeometry,
  state: DisplayedState,
  ray: Ray,
  cameraPos: Vec3,
  drawn: DrawnItems,
  screen: PickScreen,
): PickHit | undefined {
  const surface = pickSurface(geometry, state, ray, cameraPos, drawn.components);
  const link = pickLink(state, ray, drawn.links, screen);
  const surfaceHit = surface?.hit;
  if (link === undefined) return surfaceHit;

  const linkHit: PickHit = {
    kind: "link",
    linkKey: link.linkKey,
    point: link.point,
    distance: distance3(cameraPos, link.point),
    pixelDistance: link.pixelDistance,
  };
  if (surface === undefined) return linkHit;
  const surfaceDepth = transformPoint4(screen.viewProjection, surface.point).w;
  const linkWins =
    surfaceHit?.kind === "component"
      ? link.depth < surfaceDepth - LINK_DEPTH_SLACK
      : link.depth <= surfaceDepth + LINK_DEPTH_SLACK;
  return linkWins ? linkHit : surfaceHit;
}

// ---- Surfaces: Racks, Equipment, Components ---------------------------------------------------

/** The nearest surface that the ray meets, with the Hall_Item hit there, if any. */
interface SurfaceHit {
  point: Vec3;
  hit: PickHit | undefined;
}

function pickSurface(
  geometry: HallGeometry,
  state: DisplayedState,
  ray: Ray,
  cameraPos: Vec3,
  drawnComponents: ReadonlySet<ComponentKey>,
): SurfaceHit | undefined {
  const nearest = nearestRack(geometry, ray);
  if (nearest === undefined) return undefined;
  const { rack, tNear } = nearest;
  const rackPoint = rayAt(ray, tNear);

  const facing = facingFace(rack, ray);
  if (facing === undefined) return { point: rackPoint, hit: undefined };
  const facePoint = rayAt(ray, facing.t);

  // The Equipment item whose face holds the crossing point. On the edge between two Equipment
  // items both hold it, and the entity key first in code-unit order wins.
  let entityKey: EntityKey | undefined;
  let panel: PlaneRect | undefined;
  for (const placement of layoutRack(state, rack.id)?.placements ?? []) {
    const key = placement.entityKey;
    if (entityKey !== undefined && key >= entityKey) continue;
    if (!isEquipmentResolved(state, key)) continue;
    const equipment = geometry.equipment.get(key);
    if (equipment === undefined || equipment.rack !== rack.id) continue;
    const face = facing.face === "front" ? equipment.frontFace : equipment.rearFace;
    if (Math.abs(planeRectLocal(face, facePoint).v) > face.height / 2) continue;
    entityKey = key;
    panel = face;
  }
  // An empty Rack_Slot: the Rack face is hit, which hides what lies behind it.
  if (entityKey === undefined || panel === undefined) return { point: facePoint, hit: undefined };

  const withinInteractionDistance = distanceToPlaneRect(cameraPos, panel) <= INTERACTION_DISTANCE;
  const component = pickComponent(state, ray, entityKey, facing.face, panel, drawnComponents);
  if (component !== undefined) {
    return {
      point: component.point,
      hit: {
        kind: "component",
        componentKey: component.key,
        entityKey,
        face: facing.face,
        point: component.point,
        distance: distance3(cameraPos, component.point),
        withinInteractionDistance,
      },
    };
  }
  return {
    point: facePoint,
    hit: {
      kind: "equipment",
      entityKey,
      face: facing.face,
      point: facePoint,
      distance: distance3(cameraPos, facePoint),
      withinInteractionDistance,
    },
  };
}

/** The Rack whose box the ray enters first; ties go to the Rack identifier first in code-unit order. */
function nearestRack(
  geometry: HallGeometry,
  ray: Ray,
): { rack: RackPlacement; tNear: number } | undefined {
  let best: { rack: RackPlacement; tNear: number } | undefined;
  for (const rack of geometry.racks.values()) {
    const interval = rayBoxInterval(ray, rack.box);
    if (interval === null) continue;
    if (
      best === undefined ||
      interval.tNear < best.tNear ||
      (interval.tNear === best.tNear && rack.id < best.rack.id)
    ) {
      best = { rack, tNear: interval.tNear };
    }
  }
  return best;
}

/** The face of the Rack that the ray crosses from the outside, with the ray parameter there. */
function facingFace(rack: RackPlacement, ray: Ray): { face: PanelFace; t: number } | undefined {
  const front = rayPlaneRect(ray, rack.frontFace);
  if (front !== null) return { face: "front", t: front };
  const rear = rayPlaneRect(ray, rack.rearFace);
  if (rear !== null) return { face: "rear", t: rear };
  return undefined;
}

/** The Rack of the displayed Layout with the identifier. */
function layoutRack(state: DisplayedState, rackId: RackId): Rack | undefined {
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      if (rack.id === rackId) return rack;
    }
  }
  return undefined;
}

/**
 * The drawn Component of the Equipment item on the face whose grid cell holds the ray's crossing
 * with the plane that the Components stand on (COMPONENT_FACE_OFFSET off the face). The inverse of
 * `cellPoint`: the cell centres lie at ((column + 0.5) / columns - 0.5) of the grid width along
 * `right` and (0.5 - (row + 0.5) / rows) of the grid height along `up`.
 */
function pickComponent(
  state: DisplayedState,
  ray: Ray,
  entityKey: EntityKey,
  face: PanelFace,
  panel: PlaneRect,
  drawnComponents: ReadonlySet<ComponentKey>,
): { key: ComponentKey; point: Vec3 } | undefined {
  const keys = faceComponents(state, entityKey, face);
  if (keys.length === 0) return undefined;
  const plane: PlaneRect = {
    ...panel,
    center: add3(panel.center, scale3(panel.normal, COMPONENT_FACE_OFFSET)),
  };
  const t = rayPlaneRect(ray, plane);
  if (t === null) return undefined;
  const point = rayAt(ray, t);
  const { u, v } = planeRectLocal(plane, point);
  const { columns, rows } = componentGrid(keys.length, panel.width, panel.height);
  const gridWidth = panel.width * COMPONENT_GRID_WIDTH_SHARE;
  const gridHeight = panel.height * COMPONENT_GRID_HEIGHT_SHARE;
  if (gridWidth <= 0 || gridHeight <= 0) return undefined;
  const column = cellIndex((u / gridWidth + 0.5) * columns, columns);
  const row = cellIndex((0.5 - v / gridHeight) * rows, rows);
  if (column === undefined || row === undefined) return undefined;
  const key = keys[row * columns + column];
  return key !== undefined && drawnComponents.has(key) ? { key, point } : undefined;
}

/**
 * The cell index of a grid coordinate in [0, count]. A coordinate on the edge between two cells
 * belongs to the earlier cell, whose Component key comes first in code-unit order (the cells
 * follow the key order in reading order); the outer edges belong to the first and last cells.
 */
function cellIndex(coordinate: number, count: number): number | undefined {
  if (!(coordinate >= 0 && coordinate <= count)) return undefined;
  return Math.max(0, Math.ceil(coordinate) - 1);
}

// ---- Links ------------------------------------------------------------------------------------

interface LinkCandidate {
  linkKey: LinkKey;
  point: Vec3;
  /** The view depth (clip-space w) of `point`. */
  depth: number;
  pixelDistance: number;
}

/** A pixel position on the screen, from the top left. */
interface Pixel {
  x: number;
  y: number;
}

/**
 * The drawn Link whose projected route passes nearest to the pointer, within the tolerance. Ties
 * go to the smaller view depth, then to the key first in code-unit order.
 */
function pickLink(
  state: DisplayedState,
  ray: Ray,
  links: ReadonlyMap<LinkKey, readonly Vec3[]>,
  screen: PickScreen,
): LinkCandidate | undefined {
  if (links.size === 0 || screen.width <= 0 || screen.height <= 0) return undefined;
  const tolerance = screen.tolerancePx ?? LINK_PICK_TOLERANCE_PX;
  const m = screen.viewProjection;
  const pointerClip = transformPoint4(m, add3(ray.origin, normalize3(ray.direction)));
  if (pointerClip.w < MIN_CLIP_W) return undefined;
  const pointer = toPixel(pointerClip, screen);

  let best: LinkCandidate | undefined;
  for (const [linkKey, route] of links) {
    if (!state.links.has(linkKey)) continue;
    for (let i = 0; i + 1 < route.length; i++) {
      const a = route[i];
      const b = route[i + 1];
      if (a === undefined || b === undefined) continue;
      const candidate = nearestOnSegment(m, screen, pointer, a, b);
      if (candidate === undefined || candidate.pixelDistance > tolerance) continue;
      if (
        best === undefined ||
        candidate.pixelDistance < best.pixelDistance ||
        (candidate.pixelDistance === best.pixelDistance &&
          (candidate.depth < best.depth ||
            (candidate.depth === best.depth && linkKey < best.linkKey)))
      ) {
        best = { linkKey, ...candidate };
      }
    }
  }
  return best;
}

/**
 * The point of the world segment from `a` to `b` whose projection lies nearest to the pointer,
 * with its view depth and pixel distance, after clipping away the part nearer to the eye than
 * MIN_CLIP_W. Undefined when the whole segment lies behind that depth.
 */
function nearestOnSegment(
  m: Mat4,
  screen: PickScreen,
  pointer: Pixel,
  a: Vec3,
  b: Vec3,
): Omit<LinkCandidate, "linkKey"> | undefined {
  const ca = transformPoint4(m, a);
  const cb = transformPoint4(m, b);
  if (ca.w < MIN_CLIP_W && cb.w < MIN_CLIP_W) return undefined;
  // The world parameters of the clipped segment's ends along a to b.
  let u0 = 0;
  let u1 = 1;
  if (ca.w < MIN_CLIP_W) u0 = (MIN_CLIP_W - ca.w) / (cb.w - ca.w);
  if (cb.w < MIN_CLIP_W) u1 = (MIN_CLIP_W - ca.w) / (cb.w - ca.w);
  const c0 = lerp4(ca, cb, u0);
  const c1 = lerp4(ca, cb, u1);
  const p0 = toPixel(c0, screen);
  const p1 = toPixel(c1, screen);

  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const lengthSquared = dx * dx + dy * dy;
  const s =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(0, ((pointer.x - p0.x) * dx + (pointer.y - p0.y) * dy) / lengthSquared),
        );
  const pixelDistance = Math.hypot(p0.x + s * dx - pointer.x, p0.y + s * dy - pointer.y);
  // Screen-linear s to world-linear k on the clipped segment (perspective-correct).
  const denominator = (1 - s) * c1.w + s * c0.w;
  const k = denominator === 0 ? s : (s * c0.w) / denominator;
  const u = u0 + (u1 - u0) * k;
  return {
    point: add3(a, scale3({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, u)),
    depth: c0.w + (c1.w - c0.w) * k,
    pixelDistance,
  };
}

function lerp4(a: Vec4, b: Vec4, t: number): Vec4 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    w: a.w + (b.w - a.w) * t,
  };
}

/** The pixel of a clip-space point with w > 0: x to the right, y down from the top left. */
function toPixel(clip: Vec4, screen: PickScreen): Pixel {
  return {
    x: ((clip.x / clip.w + 1) / 2) * screen.width,
    y: ((1 - clip.y / clip.w) / 2) * screen.height,
  };
}
