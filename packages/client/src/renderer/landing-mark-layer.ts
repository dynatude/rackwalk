// The Landing_Mark layer (hall-polish tasks.md, task 54.4; design choice 49; Requirement 45,
// criteria 7 and 8): a ring on the floor at the point where the walk of a click would end, not the
// clicked point, while the pointer rests on a floor point that a click would walk to and no pointer
// button is held. The input controller computes that point with the same `clickLandingPoint` as
// the click (`input-controller.ts`), so the mark shows the pose that the click reaches (Property
// 62); `bootstrap.ts` marks the frame need dirty when the point changes, so the mark shows from the
// next frame and leaves with the pointer.
//
// The mark is Decoration: it takes no pick (its mesh's `raycast` does nothing, and the floor pick
// of `pick.ts` counts it as floor), no tooltip, no highlight, and no keyboard focus, none of which
// the layer offers. It is still, so it has no animation whether or not reduced motion is requested,
// and the Reduced_Detail_Mode keeps it as it is.
import { DoubleSide, Mesh, MeshBasicMaterial, type Object3D, RingGeometry } from "three";
import type { Vec2 } from "../geometry/vec.js";
import {
  LANDING_MARK_COLOUR,
  LANDING_MARK_INNER_RADIUS,
  LANDING_MARK_OUTER_RADIUS,
} from "../render-model/floor-marks.js";
import type { RenderLayer } from "./hall-renderer.js";

// The ring's radii and colour live in `render-model/floor-marks.ts`, which the Legend reads too.
export { LANDING_MARK_INNER_RADIUS, LANDING_MARK_OUTER_RADIUS };

/** The height of the ring above the floor, in metres, as the Floor_Guide's marks. */
const LANDING_MARK_HEIGHT = 0.012;

export interface LandingMarkLayerOptions {
  /** The scene that the mark joins, normally `HallRenderer.scene`. */
  scene: Object3D;
  /** The floor point where the walk of a click would end, or null while no mark is shown. */
  point(): Vec2 | null;
}

export class LandingMarkLayer implements RenderLayer {
  readonly #options: LandingMarkLayerOptions;
  readonly #mesh: Mesh<RingGeometry, MeshBasicMaterial>;
  #shown: Vec2 | null = null;

  constructor(options: LandingMarkLayerOptions) {
    this.#options = options;
    // A flat ring in the floor plane: RingGeometry lies in xy, rotated to xz.
    const geometry = new RingGeometry(LANDING_MARK_INNER_RADIUS, LANDING_MARK_OUTER_RADIUS, 40);
    geometry.rotateX(-Math.PI / 2);
    const material = new MeshBasicMaterial({
      color: LANDING_MARK_COLOUR,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    });
    const mesh = new Mesh(geometry, material);
    mesh.name = "landing-mark";
    mesh.raycast = () => {};
    mesh.visible = false;
    options.scene.add(mesh);
    this.#mesh = mesh;
  }

  /** The floor point at which the mark is drawn, or null while it is hidden; for the tests. */
  get shown(): Vec2 | null {
    return this.#shown;
  }

  /** The mesh of the mark, for the tests. */
  get mesh(): Object3D {
    return this.#mesh;
  }

  update(): void {
    const point = this.#options.point();
    if (point === null) {
      this.#shown = null;
      this.#mesh.visible = false;
      return;
    }
    this.#shown = { x: point.x, z: point.z };
    this.#mesh.position.set(point.x, LANDING_MARK_HEIGHT, point.z);
    this.#mesh.visible = true;
  }

  dispose(): void {
    this.#options.scene.remove(this.#mesh);
    this.#mesh.geometry.dispose();
    this.#mesh.material.dispose();
  }
}
