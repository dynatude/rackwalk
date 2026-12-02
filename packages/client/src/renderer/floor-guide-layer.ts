// The Floor_Guide layer (hall-polish tasks.md, task 20.3; design choice 14; Requirement 13,
// criteria 7 and 11): instanced chevrons on the floor along `floorGuide`, from the camera's floor
// position to the pose that faces the panel of the Selected_Item, while the camera is more than
// 3 metres (on the floor) from that pose.
//
// The layer recomputes the path in the frame that a camera move, a selection change, or a hall
// change draws: each of those already marks the frame dirty (`bootstrap.ts`; hall-polish task
// 16.4), so the guide is updated in the same frame, well within 250 milliseconds of each camera
// move. The path is computed again only when its inputs changed: the geometry, the Selected_Item,
// or the camera's floor position. The marks are still, so the guide has no animation whether or
// not reduced motion is requested (criterion 11). The marks take no pick.
import type { ItemKey } from "@rackwalk/contract";
import {
  DoubleSide,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  type Object3D,
  Shape,
  ShapeGeometry,
} from "three";
import type { HallGeometry, Pose } from "../geometry/place-hall.js";
import { distance2, headingOf, toFloor, type Vec2 } from "../geometry/vec.js";
import { facePanel, panelTargetOf } from "../navigation/face-panel.js";
import { floorGuide } from "../navigation/floor-guide.js";
import { HIGHLIGHT_COLOURS } from "../render-model/highlight-instances.js";
import type { Selection } from "../selection/types.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";

/** The floor distance from the panel pose beyond which the Floor_Guide is drawn (criterion 7). */
export const FLOOR_GUIDE_MIN_DISTANCE = 3;
/** The distance between two floor marks along the path, in metres. */
export const FLOOR_MARK_SPACING = 0.75;
/** The distance from the camera's floor position to the first mark, in metres. */
export const FLOOR_MARK_START = 0.6;
/** The height of the marks above the floor, in metres. */
const FLOOR_MARK_HEIGHT = 0.012;

/** One floor mark: its floor point and the heading of the path there. */
export interface FloorMark {
  x: number;
  z: number;
  heading: number;
}

/**
 * The marks along `path`: one every `spacing` metres from `start` metres after its first point,
 * each headed along its segment, and one at the end. Empty for a path of one point.
 */
export function floorGuideMarks(
  path: readonly Vec2[],
  spacing = FLOOR_MARK_SPACING,
  start = FLOOR_MARK_START,
): FloorMark[] {
  const marks: FloorMark[] = [];
  let next = start;
  let walked = 0;
  let last: FloorMark | undefined;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as Vec2;
    const b = path[i] as Vec2;
    const length = distance2(a, b);
    if (length === 0) continue;
    const heading = headingOf({ x: b.x - a.x, z: b.z - a.z });
    while (next <= walked + length) {
      const t = (next - walked) / length;
      marks.push({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z), heading });
      next += spacing;
    }
    walked += length;
    last = { x: b.x, z: b.z, heading };
  }
  // The end mark, unless a mark already lies within half a spacing of the end.
  const end = marks[marks.length - 1];
  if (last !== undefined && (end === undefined || distance2(end, last) > spacing / 2)) {
    marks.push(last);
  }
  return marks;
}

/**
 * The Floor_Guide of the frame: the path from `from` to the panel pose of the Selected_Item, or
 * null where no Selected_Item is placed or the camera is within FLOOR_GUIDE_MIN_DISTANCE of its
 * panel pose (criterion 7).
 */
export function floorGuideFor(
  state: DisplayedState,
  geometry: HallGeometry,
  selection: Selection,
  from: Vec2,
): Vec2[] | null {
  const pose = selectedPanelPose(state, geometry, selection);
  if (pose === undefined) return null;
  if (distance2(from, toFloor(pose.position)) <= FLOOR_GUIDE_MIN_DISTANCE) return null;
  return floorGuide(geometry, from, pose);
}

/** The pose that faces the panel of the Selected_Item, as its Go_To_Control faces it. */
function selectedPanelPose(
  state: DisplayedState,
  geometry: HallGeometry,
  selection: Selection,
): Pose | undefined {
  if (selection.kind !== "item") return undefined;
  const target = panelTargetOf(state, selection.key);
  return target === undefined ? undefined : facePanel(geometry, target.equipment, target.face);
}

/** What the layer draws from; null while no Data_Hall is drawn. */
export interface FloorGuideSource {
  state: DisplayedState;
  geometry: HallGeometry;
  selection: Selection;
}

export interface FloorGuideLayerOptions {
  /** The scene that the marks join, normally `HallRenderer.scene`. */
  scene: Object3D;
  source(): FloorGuideSource | null;
}

/** A chevron lying on the floor, pointing along +z (heading 0). */
function chevronGeometry(): ShapeGeometry {
  const shape = new Shape();
  shape.moveTo(0, 0.16);
  shape.lineTo(0.22, -0.06);
  shape.lineTo(0.14, -0.14);
  shape.lineTo(0, 0);
  shape.lineTo(-0.14, -0.14);
  shape.lineTo(-0.22, -0.06);
  shape.closePath();
  // The shape's +y becomes the floor's +z.
  return new ShapeGeometry(shape).rotateX(Math.PI / 2);
}

export class FloorGuideLayer implements RenderLayer {
  readonly #options: FloorGuideLayerOptions;
  readonly #geometry = chevronGeometry();
  readonly #material = new MeshBasicMaterial({
    color: HIGHLIGHT_COLOURS.selected,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
  #mesh: InstancedMesh | null = null;
  /** The inputs of the drawn marks, so an unchanged frame keeps them. */
  #drawn: {
    geometry: HallGeometry;
    state: DisplayedState;
    selected: ItemKey | null;
    version: number;
    from: Vec2;
  } | null = null;
  #marks: readonly FloorMark[] = [];

  constructor(options: FloorGuideLayerOptions) {
    this.#options = options;
  }

  /** The marks drawn by the last update, for the tests. */
  get marks(): readonly FloorMark[] {
    return this.#marks;
  }

  update(frame: FrameContext): void {
    const source = this.#options.source();
    const from = toFloor(frame.camera.pose.position);
    const selected = source?.selection.kind === "item" ? source.selection.key : null;
    const drawn = this.#drawn;
    if (
      source !== null &&
      drawn !== null &&
      drawn.geometry === source.geometry &&
      drawn.state === source.state &&
      drawn.selected === selected &&
      drawn.version === source.state.version &&
      drawn.from.x === from.x &&
      drawn.from.z === from.z
    ) {
      return;
    }
    if (source === null) {
      this.#drawn = null;
      this.#setMarks([]);
      return;
    }
    this.#drawn = {
      geometry: source.geometry,
      state: source.state,
      selected,
      version: source.state.version,
      from,
    };
    const path = floorGuideFor(source.state, source.geometry, source.selection, from);
    this.#setMarks(path === null ? [] : floorGuideMarks(path));
  }

  dispose(): void {
    this.#removeMesh();
    this.#geometry.dispose();
    this.#material.dispose();
  }

  #setMarks(marks: readonly FloorMark[]): void {
    this.#marks = marks;
    if (marks.length === 0) {
      if (this.#mesh !== null) this.#mesh.visible = false;
      return;
    }
    let mesh = this.#mesh;
    if (mesh === null || mesh.instanceMatrix.count < marks.length) {
      this.#removeMesh();
      mesh = new InstancedMesh(this.#geometry, this.#material, Math.max(64, marks.length * 2));
      mesh.raycast = () => {};
      mesh.frustumCulled = false;
      mesh.name = "floor-guide";
      this.#options.scene.add(mesh);
      this.#mesh = mesh;
    }
    const matrix = new Matrix4();
    const rotation = new Matrix4();
    marks.forEach((mark, i) => {
      matrix.makeTranslation(mark.x, FLOOR_MARK_HEIGHT, mark.z);
      matrix.multiply(rotation.makeRotationY(mark.heading));
      mesh.setMatrixAt(i, matrix);
    });
    mesh.count = marks.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.visible = true;
  }

  #removeMesh(): void {
    if (this.#mesh === null) return;
    this.#options.scene.remove(this.#mesh);
    this.#mesh.dispose();
    this.#mesh = null;
  }
}
