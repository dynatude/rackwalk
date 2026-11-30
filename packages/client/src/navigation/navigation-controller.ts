// The Navigation_Controller (hall-view design.md, "Navigation and picking (Navigation_Controller,
// mixed)" and design choice 12; tasks.md, task 16.1). It moves and orients the camera of the
// Hall_View:
// - walking at the Rackwalk_Settings walking speed while movement keys are held, kept inside the
//   Walkable_Area by `clampToWalkable` (Requirement 2, criteria 1 and 3);
// - the hold-to-look Pointer_Look_Mode: between `beginLook` and `endLook` horizontal pointer
//   movement turns the camera and vertical pointer movement tilts it within ±PITCH_LIMIT. It never
//   uses the Pointer Lock API, so Escape stays free (Requirement 2, criterion 2; design choice 12);
// - the held look keys (`pressLook`, `releaseLook`), which tilt the view at
//   LOOK_KEY_RADIANS_PER_SECOND, and `levelView`, a camera move back to pitch 0 (user decision,
//   bugfix `low-equipment-not-visible`, Requirement 2.3). Walking, the Overview_Map move, and the
//   clamp keep the pitch; the Hall_Entrance and the initial pose are level;
// - the held Turn_Keys (`pressTurn`, `releaseTurn`), which turn the heading at
//   TURN_KEY_RADIANS_PER_SECOND, 90° per second, left raising it and right lowering it, with both
//   held together cancelling out. A press ends a running animated move where it stands, and the
//   rate does not change with reduced motion. One frame composes walking, tilting, and turning
//   (user decision, spec `turning-needs-right-button`, Requirement 1);
// - `turnBy(radians)`, the Turn_Entry_Point that the Sideways_Scroll uses: it turns only the
//   heading, at once and whether or not Pointer_Look_Mode is active, and ends a running move at
//   its current pose. `look` still acts only inside Pointer_Look_Mode (spec
//   `turning-needs-right-button`, Requirement 6);
// - camera moves that animate over MOVE_DURATION_MS, at most 1 second, or jump when the operating
//   system or the Rackwalk_Settings ask for reduced motion (Requirement 2, criterion 5;
//   Requirement 9, criterion 5);
// - the Hall_Entrance when a Data_Hall is opened (Requirement 1, criterion 8; Requirement 5,
//   criterion 29), and the moves of Go_To, search results, Next_Issue, the Rear_Panel control of
//   the details, and the face-the-other-panel key (Requirement 2, criteria 7 and 8; Requirement 4,
//   criterion 17; Requirement 5, criterion 9; Requirement 9, criterion 12). A move whose Data_Hall
//   is not open yet opens it first and is applied, without animation, when the geometry of that
//   Data_Hall arrives through `setGeometry`;
// - the clamp into the new Walkable_Area after a Layout change (Requirement 6, criterion 9).
//
// The step functions (`walkStep`, `lookStep`, `pitchStep`, `turnStep`, `clampPose`, `movePose`) are
// pure. The class is the impure shell: the clock and the animation frame are injected (`NavigationClock`), so tests drive
// it with a fake clock. It changes no selection and no Interactive_Mode; callers do that, for a
// search result through `onArrive`.
import type {
  ComponentKey,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  PanelFace,
  SearchRecord,
} from "@rackwalk/contract";
import {
  clampPitch,
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  type Pose,
} from "../geometry/place-hall.js";
import { type Vec2, vec2, vec3 } from "../geometry/vec.js";
import type { Movement } from "../input/key-map.js";
import { routeSearchResult, type SearchRoute } from "../search/route-result.js";
import type { Settings } from "../settings/settings.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { facePanel } from "./face-panel.js";
import type { NextIssueTarget } from "./next-issue.js";

// ---- Constants ----------------------------------------------------------------------------------

/** The length of an animated camera move, in milliseconds; at most 1 second (Req 2.5). */
export const MOVE_DURATION_MS = 600;
/**
 * The camera turn per pixel of pointer movement in Pointer_Look_Mode, in radians, for the heading
 * and for the pitch alike.
 */
export const LOOK_RADIANS_PER_PIXEL = 0.003;
/**
 * The tilt of the view per second while a look key is held, in radians: 45 degrees per second
 * (user decision, bugfix `low-equipment-not-visible`).
 */
export const LOOK_KEY_RADIANS_PER_SECOND = Math.PI / 4;
/**
 * The longest time that one walking frame advances, in seconds, so a stalled frame does not throw
 * the camera across the hall.
 */
export const MAX_WALK_SECONDS = 0.25;
/**
 * The longest distance that one clamped walking sub-step covers, in metres: less than half of the
 * narrowest Row footprint (one 0.6 m Rack), so a step never comes out on the far side of a Row.
 */
export const MAX_WALK_SUBSTEP = 0.25;

/** The direction of a held look key: up tilts the view up, down tilts it down. */
export type LookDirection = "up" | "down";

/** The turn rate of a held Turn_Key, in radians per second: 90° per second (Req 1.3). */
export const TURN_KEY_RADIANS_PER_SECOND = Math.PI / 2;

/** The direction of a held Turn_Key: left raises the heading, right lowers it. */
export type TurnDirection = "left" | "right";

// ---- Pure steps ---------------------------------------------------------------------------------

/** An angle in the interval from -π to π. */
export function wrapAngle(angle: number): number {
  const turn = 2 * Math.PI;
  const wrapped = (((angle + Math.PI) % turn) + turn) % turn;
  return wrapped - Math.PI;
}

/**
 * The unit floor direction of the held movements at `heading`, or the zero vector when they
 * cancel out or none is held. Forward is (sin h, cos h); right is (-cos h, sin h) (`vec.ts`).
 */
export function walkDirection(heading: number, held: ReadonlySet<Movement>): Vec2 {
  const forward = (held.has("forward") ? 1 : 0) - (held.has("backward") ? 1 : 0);
  const right = (held.has("right") ? 1 : 0) - (held.has("left") ? 1 : 0);
  const x = forward * Math.sin(heading) - right * Math.cos(heading);
  const z = forward * Math.cos(heading) + right * Math.sin(heading);
  const length = Math.hypot(x, z);
  return length === 0 ? vec2(0, 0) : vec2(x / length, z / length);
}

/** The pose with its floor point clamped into the Walkable_Area; `pose` itself when inside. */
export function clampPose(geometry: HallGeometry, pose: Pose): Pose {
  const floor = vec2(pose.position.x, pose.position.z);
  const clamped = clampToWalkable(geometry, floor);
  if (clamped.x === floor.x && clamped.z === floor.z) return pose;
  return {
    position: vec3(clamped.x, pose.position.y, clamped.z),
    heading: pose.heading,
    pitch: pose.pitch,
  };
}

/**
 * The pose after walking `seconds` (capped at MAX_WALK_SECONDS) at `speed` metres per second in
 * the held directions, clamped into the Walkable_Area after every sub-step (Req 2.1, 2.3).
 * Returns `pose` itself when it does not move.
 */
export function walkStep(
  geometry: HallGeometry,
  pose: Pose,
  held: ReadonlySet<Movement>,
  speed: number,
  seconds: number,
): Pose {
  const time = Math.min(Math.max(seconds, 0), MAX_WALK_SECONDS);
  const direction = walkDirection(pose.heading, held);
  const distance = speed * time;
  if (distance <= 0 || (direction.x === 0 && direction.z === 0)) return pose;
  const steps = Math.ceil(distance / MAX_WALK_SUBSTEP);
  const step = distance / steps;
  let floor = vec2(pose.position.x, pose.position.z);
  for (let i = 0; i < steps; i++) {
    floor = clampToWalkable(
      geometry,
      vec2(floor.x + direction.x * step, floor.z + direction.z * step),
    );
  }
  if (floor.x === pose.position.x && floor.z === pose.position.z) return pose;
  return {
    position: vec3(floor.x, pose.position.y, floor.z),
    heading: pose.heading,
    pitch: pose.pitch,
  };
}

/**
 * The pose after a pointer movement of `dx` by `dy` pixels in Pointer_Look_Mode: moving the
 * pointer right turns the camera right (Req 2.2), and moving it up (negative `dy`, as screen y
 * grows downward) tilts the view up, held within ±PITCH_LIMIT. A non-finite movement counts as 0.
 * Returns `pose` itself when it does not change.
 */
export function lookStep(
  pose: Pose,
  dx: number,
  dy = 0,
  radiansPerPixel = LOOK_RADIANS_PER_PIXEL,
): Pose {
  const x = Number.isFinite(dx) ? dx : 0;
  const y = Number.isFinite(dy) ? dy : 0;
  if (x === 0 && y === 0) return pose;
  const heading = x === 0 ? pose.heading : wrapAngle(pose.heading - x * radiansPerPixel);
  const pitch = y === 0 ? pose.pitch : clampPitch(pose.pitch - y * radiansPerPixel);
  if (heading === pose.heading && pitch === pose.pitch) return pose;
  return { position: pose.position, heading, pitch };
}

/**
 * The pose after holding the look keys `held` for `seconds` (capped at MAX_WALK_SECONDS): the
 * pitch changes by LOOK_KEY_RADIANS_PER_SECOND per second, up for "up" and down for "down", held
 * within ±PITCH_LIMIT. Both keys together cancel out. Returns `pose` itself when it does not change.
 */
export function pitchStep(pose: Pose, held: ReadonlySet<LookDirection>, seconds: number): Pose {
  const direction = (held.has("up") ? 1 : 0) - (held.has("down") ? 1 : 0);
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  if (direction === 0 || time === 0) return pose;
  const pitch = clampPitch(pose.pitch + direction * LOOK_KEY_RADIANS_PER_SECOND * time);
  if (pitch === pose.pitch) return pose;
  return { position: pose.position, heading: pose.heading, pitch };
}

/**
 * The pose after holding the Turn_Keys `held` for `seconds` (capped at MAX_WALK_SECONDS, a
 * negative or non-finite time counted as 0): the heading changes by TURN_KEY_RADIANS_PER_SECOND
 * per second, raised for "left" and lowered for "right", wrapped through `wrapAngle` into
 * [−π, π). Both directions together cancel out. The position and the pitch are unchanged.
 * Returns `pose` itself when no turn applies.
 */
export function turnStep(pose: Pose, held: ReadonlySet<TurnDirection>, seconds: number): Pose {
  const direction = (held.has("left") ? 1 : 0) - (held.has("right") ? 1 : 0);
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  if (direction === 0 || time === 0) return pose;
  const heading = wrapAngle(pose.heading + direction * TURN_KEY_RADIANS_PER_SECOND * time);
  if (heading === pose.heading) return pose;
  return { position: pose.position, heading, pitch: pose.pitch };
}

/** An animated camera move from `from` to `to`, starting at `start` (clock milliseconds). */
export interface CameraMove {
  from: Pose;
  to: Pose;
  start: number;
  duration: number;
}

/**
 * The pose of the move at `now`, eased, along the shorter turn, with the pitch on the same easing
 * as the position (both ends lie within ±PITCH_LIMIT, so every pitch between them does too), and
 * clamped into the Walkable_Area;
 * `done` once the move has lasted its duration, when the pose is exactly `to`.
 */
export function movePose(
  geometry: HallGeometry | null,
  move: CameraMove,
  now: number,
): { pose: Pose; done: boolean } {
  const t = move.duration <= 0 ? 1 : (now - move.start) / move.duration;
  if (t >= 1) return { pose: move.to, done: true };
  const u = Math.max(0, t);
  const e = u * u * (3 - 2 * u);
  const { from, to } = move;
  const pose: Pose = {
    position: vec3(
      from.position.x + (to.position.x - from.position.x) * e,
      from.position.y + (to.position.y - from.position.y) * e,
      from.position.z + (to.position.z - from.position.z) * e,
    ),
    heading: wrapAngle(from.heading + wrapAngle(to.heading - from.heading) * e),
    pitch: from.pitch + (to.pitch - from.pitch) * e,
  };
  return { pose: geometry === null ? pose : clampPose(geometry, pose), done: false };
}

// ---- The shell ----------------------------------------------------------------------------------

/** The injected clock and animation frame; the browser's is `browserNavigationClock`. */
export interface NavigationClock {
  /** Milliseconds, in the time base of `performance.now()`. */
  now(): number;
  requestFrame(callback: () => void): unknown;
  cancelFrame(handle: unknown): void;
}

/** A value read without subscribing, as `ReadonlySignal.peek` gives it. */
interface Peekable<T> {
  peek(): T;
}

/** The part of the `AppStore` that the Navigation_Controller uses. */
export interface NavigationStore {
  readonly currentDataHall: Peekable<DataHallId | null>;
  readonly displayed: Peekable<DisplayedState | null>;
  readonly declarations: Peekable<readonly ExtensionDeclarationPublic[]>;
  openDataHall(id: DataHallId): boolean;
  nextIssue(geometry: HallGeometry): NextIssueTarget | undefined;
}

export interface NavigationControllerDeps {
  store: NavigationStore;
  settings: Pick<Settings, "get">;
  clock: NavigationClock;
  /** Whether the operating system asks for reduced motion (Req 9.5); false when absent. */
  prefersReducedMotion?: () => boolean;
  /** The length of an animated move in milliseconds; MOVE_DURATION_MS by default. */
  moveDuration?: number;
}

/** A move that waits for the geometry of its Data_Hall. */
interface PendingMove {
  dataHall: DataHallId;
  apply(geometry: HallGeometry, animate: boolean): void;
}

export type PoseListener = (pose: Pose) => void;

export class NavigationController {
  readonly #deps: NavigationControllerDeps;
  readonly #listeners = new Set<PoseListener>();
  readonly #held = new Set<Movement>();
  readonly #lookHeld = new Set<LookDirection>();
  readonly #turnHeld = new Set<TurnDirection>();
  #geometry: HallGeometry | null = null;
  /** The Data_Hall that the camera stands in; kept while its geometry is briefly absent. */
  #hallId: DataHallId | null = null;
  #pose: Pose = { position: vec3(0, EYE_HEIGHT, 0), heading: 0, pitch: 0 };
  #move: CameraMove | null = null;
  #pending: PendingMove | null = null;
  #lastStep = 0;
  #looking = false;
  #frame: unknown = null;
  #disposed = false;

  constructor(deps: NavigationControllerDeps) {
    this.#deps = deps;
  }

  /** The camera pose of the current frame. */
  get pose(): Pose {
    return this.#pose;
  }

  /** The geometry of the open Data_Hall, or null while none is drawn. */
  get geometry(): HallGeometry | null {
    return this.#geometry;
  }

  /** Whether Pointer_Look_Mode is active. */
  get looking(): boolean {
    return this.#looking;
  }

  /** Whether an animated camera move is running. */
  get moving(): boolean {
    return this.#move !== null;
  }

  /** Calls `listener` with each new pose; returns the unsubscribe function. */
  onPoseChange(listener: PoseListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * The geometry of the open Data_Hall, from `HallSync.onGeometry`, or null once it closed. A
   * pending move of that Data_Hall is applied; another Data_Hall puts the camera at its
   * Hall_Entrance (Req 1.8); a new geometry of the same Data_Hall clamps the camera into the new
   * Walkable_Area (Req 6.9).
   */
  setGeometry(geometry: HallGeometry | null): void {
    this.#geometry = geometry;
    if (geometry === null) {
      this.#move = null;
      return;
    }
    const pending = this.#pending;
    this.#pending = null;
    if (pending !== null && pending.dataHall === geometry.dataHallId) {
      this.#hallId = geometry.dataHallId;
      pending.apply(geometry, false);
      return;
    }
    if (geometry.dataHallId !== this.#hallId) {
      this.#hallId = geometry.dataHallId;
      this.#place(geometry.entrance);
      return;
    }
    if (this.#move !== null) this.#move = { ...this.#move, to: clampPose(geometry, this.#move.to) };
    this.#setPose(clampPose(geometry, this.#pose));
  }

  /**
   * Opens the Data_Hall from the Hall_Selector with the camera at its Hall_Entrance (Req 1.8).
   * False when the store does not list the Data_Hall.
   */
  openDataHall(id: DataHallId): boolean {
    if (!this.#deps.store.openDataHall(id)) return false;
    this.#when(id, (geometry) => this.#place(geometry.entrance));
    return true;
  }

  // ---- Walking and looking ----------------------------------------------------------------------

  /** A movement key went down (Req 2.1). Walking takes over from an animated move. */
  press(movement: Movement): void {
    if (this.#held.has(movement)) return;
    if (this.#idle()) this.#lastStep = this.#deps.clock.now();
    this.#held.add(movement);
    this.#move = null;
    this.#schedule();
  }

  /** A movement key went up. */
  release(movement: Movement): void {
    this.#held.delete(movement);
  }

  /**
   * A look key went down: while it is held, each frame tilts the view by
   * LOOK_KEY_RADIANS_PER_SECOND times the frame time, up to ±PITCH_LIMIT. Like walking, it takes
   * over from an animated move.
   */
  pressLook(direction: LookDirection): void {
    if (this.#lookHeld.has(direction)) return;
    if (this.#idle()) this.#lastStep = this.#deps.clock.now();
    this.#lookHeld.add(direction);
    this.#move = null;
    this.#schedule();
  }

  /** A look key went up. */
  releaseLook(direction: LookDirection): void {
    this.#lookHeld.delete(direction);
  }

  /**
   * A Turn_Key went down: while it is held, each frame turns the heading by
   * TURN_KEY_RADIANS_PER_SECOND times the frame time, whether or not Pointer_Look_Mode is active
   * and whatever the reduced-motion preference (Req 1.1, 1.2, 1.11). It ends an animated move at
   * its current pose (Req 1.10).
   */
  pressTurn(direction: TurnDirection): void {
    if (this.#turnHeld.has(direction)) return;
    if (this.#idle()) this.#lastStep = this.#deps.clock.now();
    this.#turnHeld.add(direction);
    this.#move = null;
    this.#schedule();
  }

  /** A Turn_Key went up (Req 4.3). */
  releaseTurn(direction: TurnDirection): void {
    this.#turnHeld.delete(direction);
  }

  /**
   * Every movement key, look key, and Turn_Key counts as released, as when the Hall_View loses
   * keyboard focus (Req 4.6).
   */
  releaseAll(): void {
    this.#held.clear();
    this.#lookHeld.clear();
    this.#turnHeld.clear();
  }

  /** Enters Pointer_Look_Mode, while the right pointer button or the look key is held. */
  beginLook(): void {
    this.#looking = true;
  }

  /** Leaves Pointer_Look_Mode, when that button or key is released. */
  endLook(): void {
    this.#looking = false;
  }

  /**
   * A pointer movement of `dx` by `dy` pixels; turns and tilts the camera only in
   * Pointer_Look_Mode (Req 2.2; bugfix `low-equipment-not-visible`, Requirement 2.3).
   */
  look(dx: number, dy = 0): void {
    if (!this.#looking) return;
    this.#move = null;
    this.#setPose(lookStep(this.#pose, dx, dy));
  }

  /**
   * Turns the heading by `radians`, whether or not Pointer_Look_Mode is active, ending any animated
   * move at its current pose (as `look` does). The heading is wrapped through `wrapAngle`; the
   * position and the pitch are unchanged. A 0 or non-finite angle changes nothing and notifies no
   * pose listener (Req 6.1, 6.3, 6.4, 6.5).
   */
  turnBy(radians: number): void {
    if (!Number.isFinite(radians) || radians === 0) return;
    const heading = wrapAngle(this.#pose.heading + radians);
    if (heading === this.#pose.heading) return;
    this.#move = null;
    this.#setPose({ position: this.#pose.position, heading, pitch: this.#pose.pitch });
  }

  /**
   * Levels the view: a camera move to pitch 0 that keeps the position and the heading, animated
   * over the move duration or at once under reduced motion (Req 9.5). An animated move that is
   * running ends where it stands. Does nothing when the view is already level and still.
   */
  levelView(): void {
    const pose = this.#pose;
    if (pose.pitch === 0 && this.#move === null) return;
    this.#moveTo({ position: pose.position, heading: pose.heading, pitch: 0 });
  }

  // ---- Camera moves -----------------------------------------------------------------------------

  /**
   * Moves the camera to the floor point picked on the Overview_Map, keeping the heading, within
   * 1 second (Req 2.5). False while no geometry is drawn.
   */
  moveToPoint(point: Vec2): boolean {
    const geometry = this.#geometry;
    if (geometry === null) return false;
    const floor = clampToWalkable(geometry, point);
    this.#moveTo({
      position: vec3(floor.x, EYE_HEIGHT, floor.z),
      heading: this.#pose.heading,
      pitch: this.#pose.pitch,
    });
    return true;
  }

  /**
   * The Go_To_Control of an Equipment item or a Component (Req 5.9): faces the Front_Panel of the
   * Equipment item, or of the Component's Equipment, or the Rear_Panel for a rear Component. The
   * selection is not touched. False when the item has no drawn Equipment.
   */
  goTo(key: ItemKey): boolean {
    const state = this.#deps.store.displayed.peek();
    if (state === null) return false;
    if (state.placements.has(key as EntityKey)) return this.#face(key as EntityKey, "front");
    const component = state.components.get(key as ComponentKey);
    if (component === undefined) return false;
    return this.#face(component.entityKey, component.panelFace);
  }

  /**
   * Selecting a search result (Req 2.7, 2.9, 5.29): routes it with `routeSearchResult`, opens the
   * result's Data_Hall first when it is not the current one, and moves the camera as the route
   * says. `onArrive` is called once the camera move is applied, which for another Data_Hall is
   * when its geometry arrives; the caller then selects the result or shows its details.
   */
  goToSearchResult(record: SearchRecord, onArrive?: (route: SearchRoute) => void): SearchRoute {
    const { store } = this.#deps;
    const route = routeSearchResult(
      record,
      store.declarations.peek(),
      store.currentDataHall.peek() ?? undefined,
    );
    if (route.openDataHall !== undefined && !store.openDataHall(route.openDataHall)) return route;
    const arrive = (): void => onArrive?.(route);
    if (route.kind === "panel") {
      this.#when(route.dataHall, (geometry, animate) => {
        const pose = facePanel(geometry, route.equipment, route.face);
        if (pose !== undefined) this.#go(pose, animate);
        else if (route.openDataHall !== undefined) this.#place(geometry.entrance);
        arrive();
      });
    } else if (route.camera === "hall-entrance") {
      this.#when(route.dataHall, (geometry) => {
        this.#place(geometry.entrance);
        arrive();
      });
    } else {
      arrive();
    }
    return route;
  }

  /**
   * The Next_Issue_Control (Req 2.8): the store gives the next Critical or Degraded Equipment item
   * and its face (`nextIssue`, `whichFace`), and the camera moves to face it.
   */
  nextIssue(): NextIssueTarget | undefined {
    const geometry = this.#geometry;
    if (geometry === null) return undefined;
    const target = this.#deps.store.nextIssue(geometry);
    if (target !== undefined) this.#moveTo(target.pose);
    return target;
  }

  /** The Rear_Panel control of the details (Req 4.17): faces the Rear_Panel of the Equipment. */
  faceRearPanel(equipment: EntityKey): boolean {
    return this.#face(equipment, "rear");
  }

  /**
   * The face-the-other-panel key (Req 9.12): faces the Rear_Panel when `current` is the
   * Front_Panel and the other way round. Returns the face that the camera turns to, or undefined
   * when the Equipment is not drawn.
   */
  faceOtherPanel(equipment: EntityKey, current: PanelFace): PanelFace | undefined {
    const other: PanelFace = current === "front" ? "rear" : "front";
    return this.#face(equipment, other) ? other : undefined;
  }

  /** Stops the frame requests and drops the listeners. */
  dispose(): void {
    this.#disposed = true;
    this.#held.clear();
    this.#lookHeld.clear();
    this.#turnHeld.clear();
    this.#move = null;
    this.#pending = null;
    this.#listeners.clear();
    if (this.#frame !== null) this.#deps.clock.cancelFrame(this.#frame);
    this.#frame = null;
  }

  // ---- Internals --------------------------------------------------------------------------------

  #reducedMotion(): boolean {
    return this.#deps.settings.get().reducedMotion || this.#deps.prefersReducedMotion?.() === true;
  }

  /** Applies `apply` now when the geometry of the Data_Hall is drawn, or when it arrives. */
  #when(dataHall: DataHallId, apply: (geometry: HallGeometry, animate: boolean) => void): void {
    const geometry = this.#geometry;
    if (geometry !== null && geometry.dataHallId === dataHall) {
      this.#pending = null;
      apply(geometry, true);
    } else {
      this.#pending = { dataHall, apply };
    }
  }

  #face(equipment: EntityKey, face: PanelFace): boolean {
    const geometry = this.#geometry;
    if (geometry === null) return false;
    const pose = facePanel(geometry, equipment, face);
    if (pose === undefined) return false;
    this.#moveTo(pose);
    return true;
  }

  #go(pose: Pose, animate: boolean): void {
    if (animate) this.#moveTo(pose);
    else this.#place(pose);
  }

  /** Puts the camera at `pose` at once, ending any animated move. */
  #place(pose: Pose): void {
    this.#move = null;
    this.#setPose(this.#geometry === null ? pose : clampPose(this.#geometry, pose));
  }

  /** Moves the camera to `pose`: animated, or at once under reduced motion (Req 9.5). */
  #moveTo(pose: Pose): void {
    const duration = this.#deps.moveDuration ?? MOVE_DURATION_MS;
    if (this.#reducedMotion() || duration <= 0) {
      this.#place(pose);
      return;
    }
    this.#move = { from: this.#pose, to: pose, start: this.#deps.clock.now(), duration };
    this.#schedule();
  }

  #setPose(pose: Pose): void {
    if (pose === this.#pose) return;
    this.#pose = pose;
    for (const listener of [...this.#listeners]) listener(pose);
  }

  /** Whether no movement key, no look key, and no Turn_Key is held. */
  #idle(): boolean {
    return this.#held.size === 0 && this.#lookHeld.size === 0 && this.#turnHeld.size === 0;
  }

  #schedule(): void {
    if (this.#disposed || this.#frame !== null) return;
    if (this.#move === null && this.#idle()) return;
    this.#frame = this.#deps.clock.requestFrame(this.#tick);
  }

  readonly #tick = (): void => {
    this.#frame = null;
    if (this.#disposed) return;
    const now = this.#deps.clock.now();
    const move = this.#move;
    if (move !== null) {
      const step = movePose(this.#geometry, move, now);
      if (step.done) this.#move = null;
      this.#lastStep = now;
      this.#setPose(step.pose);
    } else if (!this.#idle()) {
      const seconds = (now - this.#lastStep) / 1000;
      this.#lastStep = now;
      let pose = this.#pose;
      const geometry = this.#geometry;
      if (geometry !== null && this.#held.size > 0) {
        const speed = this.#deps.settings.get().walkingSpeed;
        pose = walkStep(geometry, pose, this.#held, speed, seconds);
      }
      pose = pitchStep(pose, this.#lookHeld, seconds);
      pose = turnStep(pose, this.#turnHeld, seconds);
      this.#setPose(pose);
    }
    this.#schedule();
  };
}

// ---- Browser defaults ---------------------------------------------------------------------------

/** The browser's clock and animation frame. */
export function browserNavigationClock(): NavigationClock {
  return {
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(() => callback()),
    cancelFrame: (handle) => cancelAnimationFrame(handle as number),
  };
}

/** Whether the operating system asks for reduced motion; false where `matchMedia` is absent. */
export function systemPrefersReducedMotion(host: object = globalThis): boolean {
  const matchMedia = (host as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia;
  if (typeof matchMedia !== "function") return false;
  try {
    return matchMedia.call(host, "(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
