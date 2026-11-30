// The Hall_Renderer: the canvas, the WebGL 2 context, the frame loop, and the render target
// (hall-view design.md, "Hall_Renderer (three.js, impure)" and design choices 2, 16, and 17;
// Requirement 1, criterion 1; Requirement 8, criteria 1 and 4; Assumption 5). Impure and kept thin:
// the lens and the camera conversion are in `camera.ts`, the sizes, samples, and the WebGL 2 check
// in `viewport.ts`, the paused clock in `frame-clock.ts`, and the low-frame-rate detector in
// `../perf/fps-trigger.ts`, all pure and tested without WebGL.
//
// Each frame: the clock and the `FpsMonitor` take the `requestAnimationFrame` timestamp, the
// three.js camera takes the draw-set camera of the current pose, every layer updates for the
// frame, the scene is drawn into the render target, and the render target is copied to the
// canvas. The render target is multisampled, and the Reduced_Detail_Mode swaps it for one without
// samples (design choice 16); the context's own `antialias` stays off. The render target stores
// sRGB, so the copy reads linear colour and writes the canvas in sRGB.
//
// While the tab is hidden the loop stops requesting frames, the clock pauses, and the monitor
// excludes the hidden time (design choice 17). When the monitor reports ten consecutive seconds
// under 20 frames per second, `onLowFrameRate` is called; the caller makes the once-per-Session
// offer through `ReducedDetailOffer`.
//
// The layers of tasks 15.2 to 15.5 add their objects to `scene` and implement `RenderLayer`.
//
// `HallSync` applies the store's hall events to those layers (task 15.6; design choices 4 and 25;
// Requirement 6, criteria 1 to 3; Requirement 8, criterion 3). A new displayed state places the
// whole Data_Hall and rebuilds every layer. A change set is planned by the pure `planHallChange`
// (`hall-change-plan.ts`): it re-places only the changed Rows and Racks (`rePlaceHall`), and each
// layer's `rebuild` gets the named keys and what moved, so an update is shown in the next frame
// without reloading the Data_Hall. `HallSync` never moves the camera; `onGeometry` hands each new
// geometry to the caller, which clamps the camera into the new Walkable_Area (Requirement 6,
// criterion 9).

import type { ExtensionDeclarationPublic } from "@rackwalk/contract";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  type IUniform,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import type { AppStore, HallEvent } from "../app/store.js";
import type { FaceFurnitureTable } from "../geometry/face-layout.js";
import {
  type GeometryOptions,
  type HallGeometry,
  type Pose,
  placeHall,
} from "../geometry/place-hall.js";
import type { Rect } from "../geometry/vec.js";
import { FpsMonitor } from "../perf/fps-trigger.js";
import type { Camera } from "../render-model/draw-set.js";
import type { DisplayedState, HallChangeSet } from "../state/displayed-state.js";
import { hallCamera, threeCameraParams } from "./camera.js";
import type { ComponentLayer } from "./component-layer.js";
import type { EquipmentHall, EquipmentLayer } from "./equipment-layer.js";
import { FrameClock } from "./frame-clock.js";
import { buildGlyphAtlas, type GlyphAtlas } from "./glyph-atlas.js";
import { planHallChange } from "./hall-change-plan.js";
import type { HighlightLayer } from "./highlight-layer.js";
import type { LinkLayer } from "./link-layer.js";
import type { StaticHallLayer } from "./static-hall.js";
import { drawingBufferSize, requireWebGL2, targetSamples } from "./viewport.js";

/** What a layer receives for each frame it draws. */
export interface FrameContext {
  /** The draw-set camera of the frame (`hallCamera`). */
  camera: Camera;
  /** The paused clock time, in milliseconds (`FrameClock`). */
  time: number;
  delta: number;
  reducedDetail: boolean;
}

/** A part of the hall drawing, such as the static hall or the Equipment. */
export interface RenderLayer {
  /** Updates the layer's objects in `HallRenderer.scene` for one frame. */
  update(frame: FrameContext): void;
  dispose(): void;
}

export interface HallRendererOptions {
  canvas: HTMLCanvasElement;
  /** The camera pose of the current frame, from the Navigation_Controller. */
  pose(): Pose;
  /** The floor inside the walls of the open Data_Hall, or `null` when none is open. */
  hallBounds(): Rect | null;
  /** Called once, when ten consecutive seconds of visible time are each under 20 frames per second. */
  onLowFrameRate(): void;
  reducedDetail?: boolean;
  /** The clear colour behind the hall, `#rrggbb`. */
  background?: string;
}

const COPY_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COPY_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D source;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(source, vUv);
#include <colorspace_fragment>
}
`;

/** One triangle that covers the whole clip space, for the copy to the canvas. */
function fullScreenTriangle(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return geometry;
}

export class HallRenderer {
  readonly scene = new Scene();
  /** The glyph atlas, built once at load and shared by every label layer. */
  readonly glyphs: GlyphAtlas;
  readonly #options: HallRendererOptions;
  readonly #renderer: WebGLRenderer;
  readonly #camera = new PerspectiveCamera();
  readonly #copyScene = new Scene();
  readonly #copyCamera = new OrthographicCamera();
  readonly #copyMaterial: ShaderMaterial;
  readonly #copyGeometry = fullScreenTriangle();
  readonly #clock = new FrameClock();
  readonly #monitor = new FpsMonitor();
  readonly #layers: RenderLayer[] = [];
  readonly #resizeObserver: ResizeObserver;
  #target: WebGLRenderTarget;
  #reducedDetail: boolean;
  #width = 1;
  #height = 1;
  #frameRequest: number | null = null;
  #running = false;
  #disposed = false;

  /** Throws a `WebGL2UnavailableError` when the browser gives no WebGL 2 context (Assumption 5). */
  constructor(options: HallRendererOptions) {
    this.#options = options;
    const context = requireWebGL2(options.canvas);
    // three.js types `context` as WebGL 1 only; since r163 it requires and uses WebGL 2.
    this.#renderer = new WebGLRenderer({
      canvas: options.canvas,
      context: context as unknown as WebGLRenderingContext,
      antialias: false,
    });
    this.#renderer.setPixelRatio(1);
    this.#renderer.outputColorSpace = SRGBColorSpace;
    // Yaw about the world vertical first, then the pitch about the camera's own right axis
    // (`camera.ts`, `threeCameraParams`).
    this.#camera.rotation.order = "YXZ";
    this.scene.background = new Color(options.background ?? "#1b1f24");
    this.#reducedDetail = options.reducedDetail ?? false;
    this.#target = this.#createTarget();
    this.#copyMaterial = new ShaderMaterial({
      uniforms: { source: { value: this.#target.texture } },
      vertexShader: COPY_VERTEX_SHADER,
      fragmentShader: COPY_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });
    const copy = new Mesh(this.#copyGeometry, this.#copyMaterial);
    copy.frustumCulled = false;
    this.#copyScene.add(copy);
    this.glyphs = buildGlyphAtlas();
    this.#resizeObserver = new ResizeObserver(() => this.#resize());
    this.#resizeObserver.observe(options.canvas);
    this.#resize();
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    if (document.hidden) this.#onVisibilityChange();
  }

  get reducedDetail(): boolean {
    return this.#reducedDetail;
  }

  /** Swaps the render target for one with or without multisampling (design choice 16). */
  setReducedDetail(on: boolean): void {
    if (on === this.#reducedDetail || this.#disposed) return;
    this.#reducedDetail = on;
    if (this.#target.samples === targetSamples(on)) return;
    this.#target.dispose();
    this.#target = this.#createTarget();
    (this.#copyMaterial.uniforms.source as IUniform).value = this.#target.texture;
  }

  addLayer(layer: RenderLayer): void {
    this.#layers.push(layer);
  }

  removeLayer(layer: RenderLayer): void {
    const index = this.#layers.indexOf(layer);
    if (index >= 0) this.#layers.splice(index, 1);
  }

  /** Starts the frame loop. */
  start(): void {
    if (this.#running || this.#disposed) return;
    this.#running = true;
    this.#request();
  }

  /** Stops the frame loop; `start` resumes it. */
  stop(): void {
    this.#running = false;
    this.#cancel();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.stop();
    this.#disposed = true;
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    this.#resizeObserver.disconnect();
    for (const layer of this.#layers.splice(0)) layer.dispose();
    this.glyphs.dispose();
    this.#target.dispose();
    this.#copyMaterial.dispose();
    this.#copyGeometry.dispose();
    this.#renderer.dispose();
  }

  #createTarget(): WebGLRenderTarget {
    return new WebGLRenderTarget(this.#width, this.#height, {
      samples: targetSamples(this.#reducedDetail),
      colorSpace: SRGBColorSpace,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  #resize(): void {
    const canvas = this.#options.canvas;
    const size = drawingBufferSize(
      canvas.clientWidth,
      canvas.clientHeight,
      window.devicePixelRatio,
    );
    if (size.width === this.#width && size.height === this.#height) return;
    this.#width = size.width;
    this.#height = size.height;
    // The canvas's CSS size comes from the page; only the drawing buffer is set here.
    this.#renderer.setSize(size.width, size.height, false);
    this.#target.setSize(size.width, size.height);
  }

  readonly #onVisibilityChange = (): void => {
    const now = performance.now();
    if (document.hidden) {
      this.#clock.hide(now);
      this.#monitor.hide(now);
      this.#cancel();
    } else {
      this.#clock.show(now);
      this.#monitor.show(now);
      if (this.#running) this.#request();
    }
  };

  #request(): void {
    if (this.#frameRequest === null && !this.#clock.hidden) {
      this.#frameRequest = requestAnimationFrame(this.#tick);
    }
  }

  #cancel(): void {
    if (this.#frameRequest !== null) cancelAnimationFrame(this.#frameRequest);
    this.#frameRequest = null;
  }

  readonly #tick = (timestamp: number): void => {
    this.#frameRequest = null;
    if (!this.#running) return;
    const frameTime = this.#clock.frame(timestamp);
    if (frameTime !== null) {
      if (this.#monitor.frame(timestamp)) this.#options.onLowFrameRate();
      this.#draw(frameTime.time, frameTime.delta);
    }
    this.#request();
  };

  #draw(time: number, delta: number): void {
    const camera = hallCamera(
      this.#options.pose(),
      this.#width / this.#height,
      this.#options.hallBounds(),
    );
    this.#applyCamera(camera);
    const frame: FrameContext = { camera, time, delta, reducedDetail: this.#reducedDetail };
    for (const layer of this.#layers) layer.update(frame);
    this.#renderer.setRenderTarget(this.#target);
    this.#renderer.render(this.scene, this.#camera);
    this.#renderer.setRenderTarget(null);
    this.#renderer.render(this.#copyScene, this.#copyCamera);
  }

  #applyCamera(camera: Camera): void {
    const p = threeCameraParams(camera);
    const three = this.#camera;
    three.position.set(p.position.x, p.position.y, p.position.z);
    three.rotation.set(p.pitch, p.yaw, 0);
    if (
      three.fov !== p.fov ||
      three.aspect !== p.aspect ||
      three.near !== p.near ||
      three.far !== p.far
    ) {
      three.fov = p.fov;
      three.aspect = p.aspect;
      three.near = p.near;
      three.far = p.far;
      three.updateProjectionMatrix();
    }
  }
}

// ---- Hall events (task 15.6) --------------------------------------------------------------------

/** The layers that the hall events reach, as tasks 15.2 to 15.5 build them. */
export interface HallSyncLayers {
  staticHall: Pick<StaticHallLayer, "setHall" | "rebuild">;
  equipment: Pick<EquipmentLayer, "setHall" | "rebuild">;
  components: Pick<ComponentLayer, "rebuild">;
  links: Pick<LinkLayer, "rebuild">;
  highlights: Pick<HighlightLayer, "rebuild">;
}

export interface HallSyncOptions {
  store: Pick<AppStore, "onHallEvent" | "declarations">;
  layers: HallSyncLayers;
  /** The options of `placeHall` for every Data_Hall. */
  geometryOptions?: Partial<GeometryOptions>;
  /**
   * The face furniture table for the given declarations, the one the Component layer draws with
   * (design.md of bugfix component-labels-and-marker-overlap, section 7). Must return the same
   * table object for the same declarations, because `rePlaceHall` compares tables by identity.
   * Without it, the geometry uses `DEFAULT_FACE_FURNITURE`.
   */
  faceFurniture?(declarations: readonly ExtensionDeclarationPublic[]): FaceFurnitureTable;
  /**
   * Called after the geometry of the open Data_Hall was replaced, with `null` once it closed. The
   * caller clamps the camera into the new Walkable_Area (Requirement 6, criterion 9).
   */
  onGeometry?(geometry: HallGeometry | null, previous: HallGeometry | null): void;
}

/**
 * Keeps the layers of the Hall_Renderer on the store's displayed state (see the file header). The
 * Component, Link, and highlight sources read `geometry`, the geometry of the open Data_Hall.
 */
export class HallSync {
  readonly #options: HallSyncOptions;
  readonly #unsubscribe: () => void;
  #state: DisplayedState | null = null;
  #geometry: HallGeometry | null = null;

  constructor(options: HallSyncOptions) {
    this.#options = options;
    const offHall = options.store.onHallEvent((event) => this.#onEvent(event));
    if (options.faceFurniture === undefined) {
      this.#unsubscribe = offHall;
      return;
    }
    // A new declarations value gives a new table: reload the open Data_Hall's geometry, so the
    // positions never use an older table than the one the Component layer draws with.
    let first = true;
    const offDeclarations = options.store.declarations.subscribe(() => {
      if (first) {
        first = false;
        return;
      }
      if (this.#state !== null) this.#load(this.#state);
    });
    this.#unsubscribe = () => {
      offHall();
      offDeclarations();
    };
  }

  /** The options of `placeHall`, with the face furniture table of the current declarations. */
  #geometryOptions(): Partial<GeometryOptions> | undefined {
    const { faceFurniture, geometryOptions } = this.#options;
    if (faceFurniture === undefined) return geometryOptions;
    return {
      ...geometryOptions,
      faceFurniture: faceFurniture(this.#options.store.declarations.peek()),
    };
  }

  /** The geometry of the open Data_Hall, or `null` while none is drawn. */
  get geometry(): HallGeometry | null {
    return this.#geometry;
  }

  dispose(): void {
    this.#unsubscribe();
  }

  #onEvent(event: HallEvent): void {
    switch (event.kind) {
      case "loaded":
        this.#load(event.state);
        return;
      case "changed":
        if (event.state === this.#state && this.#geometry?.dataHallId === event.state.dataHallId) {
          this.#change(event.state, event.changes);
        } else {
          this.#load(event.state);
        }
        return;
      case "closed":
        if (this.#state?.dataHallId === event.dataHallId) this.#close(this.#state);
        return;
    }
  }

  #load(state: DisplayedState): void {
    const previous = this.#geometry;
    const geometry = placeHall(state.layout, this.#geometryOptions());
    this.#state = state;
    this.#geometry = geometry;
    const { layers } = this.#options;
    layers.staticHall.setHall(geometry, state);
    layers.equipment.setHall(this.#equipmentHall(state, geometry));
    // The Component and Link layers start over on a new state object by themselves.
    layers.highlights.rebuild();
    this.#options.onGeometry?.(geometry, previous);
  }

  #change(state: DisplayedState, changes: HallChangeSet): void {
    const previous = this.#geometry;
    const plan = planHallChange(previous, state, changes, this.#geometryOptions());
    this.#geometry = plan.geometry;
    const { layers } = this.#options;
    if (plan.staticHall) layers.staticHall.setHall(plan.geometry, state);
    else if (plan.beacons.size > 0) layers.staticHall.rebuild(plan.beacons, state);
    layers.equipment.rebuild(plan.equipment, this.#equipmentHall(state, plan.geometry));
    layers.components.rebuild(plan.components);
    layers.links.rebuild(plan.links);
    layers.highlights.rebuild();
    if (plan.geometry !== previous) this.#options.onGeometry?.(plan.geometry, previous);
  }

  #close(state: DisplayedState): void {
    const previous = this.#geometry;
    this.#state = null;
    this.#geometry = null;
    const { layers } = this.#options;
    layers.staticHall.setHall(null, state);
    layers.equipment.setHall(null);
    layers.highlights.rebuild();
    this.#options.onGeometry?.(null, previous);
  }

  #equipmentHall(state: DisplayedState, geometry: HallGeometry): EquipmentHall {
    return { state, geometry, declarations: this.#options.store.declarations.peek() };
  }
}
