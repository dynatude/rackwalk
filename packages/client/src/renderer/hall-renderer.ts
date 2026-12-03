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
// The loop draws on demand (hall-polish task 16.4; Architecture, "The frame loop becomes
// on-demand"; Requirement 21, criteria 1 to 5). The caller marks the frame dirty (`markDirty`) when
// an input of a frame changes and reports the start and end of each animation (`setAnimating`,
// which marks the frame dirty at both). Each refresh asks the `FrameNeed` whether a frame is
// wanted, draws only such a frame, and hands the answer to the `DetectorFeed`, which feeds the
// monitor only the frames of continuous drawing in a visible tab. A refresh is also wanted when a
// Critical indicator that the last drawn frame showed blinking (`RenderLayer.blinking`) changes its
// blink phase. The tab's visibility goes to the `FrameClock` and to the `DetectorFeed`; resizing,
// a layer added or removed, the Reduced_Detail_Mode, and a shown tab mark the frame dirty here.
//
// The layers of tasks 15.2 to 15.5 add their objects to `scene` and implement `RenderLayer`.
//
// The clear colour is the fog colour of `render-model/shading.ts`, and before each draw every
// material of the scene gets the fog and the `LIGHTING` block of `lighting.ts` (hall-polish task
// 13.3), which takes the frame's projection and target size. The shadow map stays off: the
// lighting is shader terms only, and each Rack and Equipment mesh is drawn once (design choice 8).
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
import { DetectorFeed } from "../perf/detector-feed.js";
import { FpsMonitor } from "../perf/fps-trigger.js";
import { type Animation, FrameNeed } from "../perf/frame-need.js";
import type { Camera } from "../render-model/draw-set.js";
import { criticalLedLit } from "../render-model/equipment-instances.js";
import { FOG_COLOUR } from "../render-model/shading.js";
import type { DisplayedState, HallChangeSet } from "../state/displayed-state.js";
import type { BlockMarkLayer } from "./block-mark-layer.js";
import { hallCamera, threeCameraParams } from "./camera.js";
import type { ComponentLayer } from "./component-layer.js";
import type { DecorationLayer } from "./decoration-layer.js";
import type { EquipmentHall, EquipmentLayer } from "./equipment-layer.js";
import { type FacePaint, uploadFacePaintLevels } from "./face-paint.js";
import { FrameClock } from "./frame-clock.js";
import { buildGlyphAtlases, type GlyphAtlas, type GlyphAtlases } from "./glyph-atlas.js";
import { planHallChange } from "./hall-change-plan.js";
import type { HighlightLayer } from "./highlight-layer.js";
import { installHallLighting, updateLightingView } from "./lighting.js";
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
  /** The drawing buffer height in pixels, for the size laws of `text-size.ts`; absent: 1080. */
  viewportHeight?: number;
}

/** A part of the hall drawing, such as the static hall or the Equipment. */
export interface RenderLayer {
  /** Updates the layer's objects in `HallRenderer.scene` for one frame. */
  update(frame: FrameContext): void;
  dispose(): void;
  /**
   * Whether the layer's last update drew a Critical indicator that blinks, so the frame loop draws
   * at each blink phase change (hall-polish Requirement 21, criterion 3); absent: none.
   */
  blinking?(): boolean;
  /**
   * The clock time of the next Text_Window scroll step after the layer's last update, or `null`
   * for none, so the frame loop draws a frame only at each step (hall-polish Requirement 31,
   * criterion 6; Requirement 46, criterion 6); absent: none.
   */
  nextStepAt?(): number | null;
  /**
   * The clock time of the next level of a Power_Button's Pending pulse, or of the end of its press
   * form, after the layer's last update, or `null` for none, so the frame loop draws a frame only
   * there (hall-polish Requirement 36, criterion 8; Requirement 37, criterion 5; Requirement 46,
   * criterion 6); absent: none.
   */
  nextPulseStepAt?(): number | null;
}

export interface HallRendererOptions {
  canvas: HTMLCanvasElement;
  /** The camera pose of the current frame, from the Navigation_Controller. */
  pose(): Pose;
  /** The floor inside the walls of the open Data_Hall, or `null` when none is open. */
  hallBounds(): Rect | null;
  /**
   * The vertical field of view of the current frame in radians, narrowed by the zoom
   * (hall-polish Req 15.6 to 15.8); absent: HALL_FOV_Y.
   */
  fovY?(): number;
  /** Called once, when ten consecutive seconds of visible time are each under 20 frames per second. */
  onLowFrameRate(): void;
  reducedDetail?: boolean;
  /** The font family of the glyph atlas, loaded before the renderer is created (`fonts.ts`). */
  fontFamily?: string;
  /** The font family of the Mono atlas, loaded with `fontFamily` (design choice 36). */
  monoFontFamily?: string;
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
  /**
   * The Medium and the Bold glyph atlas, built once at load in `fontFamily` and shared by every
   * label layer (hall-polish design choice 10), and the Mono atlas in `monoFontFamily` for the
   * names on Equipment faces (design choice 36).
   */
  readonly atlases: GlyphAtlases;
  /** The Medium atlas, which every label layer but the static hall draws with. */
  get glyphs(): GlyphAtlas {
    return this.atlases.medium;
  }

  /**
   * Uploads the painted Face_Designs with their mip levels 1 and on, which three.js does not upload
   * for a `DataArrayTexture` (`uploadFacePaintLevels`; hall-polish task 60.2). Call once, before
   * the first frame that draws the Equipment.
   */
  uploadFacePaint(paint: FacePaint): void {
    uploadFacePaintLevels(this.#renderer, paint);
  }
  readonly #options: HallRendererOptions;
  readonly #renderer: WebGLRenderer;
  readonly #camera = new PerspectiveCamera();
  readonly #copyScene = new Scene();
  readonly #copyCamera = new OrthographicCamera();
  readonly #copyMaterial: ShaderMaterial;
  readonly #copyGeometry = fullScreenTriangle();
  readonly #clock = new FrameClock();
  readonly #need = new FrameNeed();
  readonly #feed = new DetectorFeed(new FpsMonitor());
  /** The animations that run, as `setAnimating` reported them, with the count of their sources. */
  readonly #animations = new Map<Animation, number>();
  /** Whether the last drawn frame showed a blinking Critical indicator. */
  #blinking = false;
  /** The blink phase of the last drawn frame (`criticalLedLit`). */
  #drawnPhase = true;
  /** The clock time of the last drawn frame, or `null` before the first. */
  #drawnTime: number | null = null;
  readonly #layers: RenderLayer[] = [];
  readonly #resizeObserver: ResizeObserver;
  #target: WebGLRenderTarget;
  #reducedDetail: boolean;
  #drawCalls = 0;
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
    // The clear colour is the fog colour, so far surfaces fade into it (hall-polish Requirement 5,
    // criterion 10).
    this.scene.background = new Color(FOG_COLOUR);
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
    this.atlases = buildGlyphAtlases({
      ...(options.fontFamily === undefined ? {} : { fontFamily: options.fontFamily }),
      ...(options.monoFontFamily === undefined ? {} : { monoFontFamily: options.monoFontFamily }),
    });
    this.#resizeObserver = new ResizeObserver(() => this.#resize());
    this.#resizeObserver.observe(options.canvas);
    this.#resize();
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    if (document.hidden) this.#onVisibilityChange();
  }

  get reducedDetail(): boolean {
    return this.#reducedDetail;
  }

  /**
   * The draw calls of the last drawn frame, the scene pass and the copy pass, from the renderer's
   * counters (`renderer.info.render.calls`; hall-polish Requirement 27, criterion 5); 0 before the
   * first frame.
   */
  get drawCalls(): number {
    return this.#drawCalls;
  }

  /** Whether at least one source runs `animation` (`setAnimating`). */
  animating(animation: Animation): boolean {
    return this.#animations.has(animation);
  }

  /** Swaps the render target for one with or without multisampling (design choice 16). */
  setReducedDetail(on: boolean): void {
    if (on === this.#reducedDetail || this.#disposed) return;
    this.#reducedDetail = on;
    this.#need.markDirty();
    if (this.#target.samples === targetSamples(on)) return;
    this.#target.dispose();
    this.#target = this.#createTarget();
    (this.#copyMaterial.uniforms.source as IUniform).value = this.#target.texture;
  }

  addLayer(layer: RenderLayer): void {
    this.#layers.push(layer);
    this.#need.markDirty();
  }

  removeLayer(layer: RenderLayer): void {
    const index = this.#layers.indexOf(layer);
    if (index >= 0) this.#layers.splice(index, 1);
    this.#need.markDirty();
  }

  /** An input of the frame changed: the next refresh draws a frame (Requirement 21, criterion 2). */
  markDirty(): void {
    this.#need.markDirty();
  }

  /**
   * One source of `animation` started (`on`) or ended. The animation runs while any source runs
   * it, and its start and its end mark the frame dirty, so its last state is drawn (Requirement 21,
   * criterion 4).
   */
  setAnimating(animation: Animation, on: boolean): void {
    const sources = this.#animations.get(animation) ?? 0;
    const next = on ? sources + 1 : Math.max(0, sources - 1);
    if (next === sources) return;
    if (next === 0) this.#animations.delete(animation);
    else this.#animations.set(animation, next);
    if ((sources === 0) !== (next === 0)) this.#need.setAnimating(animation, next > 0);
    this.#need.markDirty();
  }

  /**
   * Draws the current frame and reads it as a PNG at the drawing buffer's resolution (hall-polish
   * Requirement 20, criterion 4). The draw and `toBlob` run in one task: the context keeps no
   * drawing buffer between frames (`preserveDrawingBuffer` is off), and `toBlob` copies the canvas
   * bitmap when it is called, so the buffer is still filled. The canvas holds the Hall_View alone;
   * the Overlay_Panels are DOM and are not in it. Resolves null when the browser gives no image.
   */
  captureFrame(): Promise<Blob | null> {
    if (this.#disposed) return Promise.resolve(null);
    // The time of the last drawn frame and no delta, so no animation steps for the picture.
    this.#draw(this.#drawnTime ?? 0, 0);
    const canvas = this.#options.canvas;
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }

  /** Starts the frame loop. */
  start(): void {
    if (this.#running || this.#disposed) return;
    this.#running = true;
    this.#need.markDirty();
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
    this.atlases.medium.dispose();
    this.atlases.bold.dispose();
    this.atlases.mono.dispose();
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
    this.#need.markDirty();
  }

  readonly #onVisibilityChange = (): void => {
    const now = performance.now();
    if (document.hidden) {
      this.#clock.hide(now);
      this.#feed.tabHidden(now, true);
      this.#cancel();
    } else {
      this.#clock.show(now);
      this.#feed.tabHidden(now, false);
      this.#need.markDirty();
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
      const { time } = frameTime;
      const phase = criticalLedLit(time, false);
      const refresh = this.#need.refresh(this.#blinking && phase !== this.#drawnPhase, time);
      if (refresh.wanted) {
        // Cleared before the draw, so an input that changes during the draw is drawn next.
        this.#need.tookFrame();
        this.#draw(time, this.#drawnTime === null ? 0 : time - this.#drawnTime);
        this.#drawnTime = time;
        this.#drawnPhase = phase;
        this.#blinking = this.#layers.some((layer) => layer.blinking?.() === true);
        this.#scheduleTextScroll();
      }
      if (this.#feed.refresh(timestamp, refresh, refresh.wanted)) this.#options.onLowFrameRate();
    }
    this.#request();
  };

  /**
   * The `text-scroll` animation of the frame need, from the layers' next scroll step after the
   * drawn frame: it runs while a step is ahead and wants a frame only at that step (hall-polish
   * Requirement 46, criterion 6).
   */
  #scheduleTextScroll(): void {
    let next: number | null = null;
    let pulse: number | null = null;
    for (const layer of this.#layers) {
      const at = layer.nextStepAt?.() ?? null;
      if (at !== null && (next === null || at < next)) next = at;
      // The `power-pulse` animation likewise (hall-polish task 62.4).
      const pulseAt = layer.nextPulseStepAt?.() ?? null;
      if (pulseAt !== null && (pulse === null || pulseAt < pulse)) pulse = pulseAt;
    }
    this.#need.setAnimating("text-scroll", next !== null);
    this.#need.setNextStep("text-scroll", next);
    this.#need.setAnimating("power-pulse", pulse !== null);
    this.#need.setNextStep("power-pulse", pulse);
  }

  #draw(time: number, delta: number): void {
    const camera = hallCamera(
      this.#options.pose(),
      this.#width / this.#height,
      this.#options.hallBounds(),
      this.#options.fovY?.(),
    );
    this.#applyCamera(camera);
    const frame: FrameContext = {
      camera,
      time,
      delta,
      reducedDetail: this.#reducedDetail,
      viewportHeight: this.#height,
    };
    for (const layer of this.#layers) layer.update(frame);
    // Every material of the scene takes the fog and the `LIGHTING` block (`lighting.ts`).
    installHallLighting(this.scene);
    updateLightingView(this.#camera, this.#width, this.#height);
    this.#renderer.setRenderTarget(this.#target);
    this.#renderer.render(this.scene, this.#camera);
    // `renderer.info` resets at each `render`, so the frame's count is the sum of both passes.
    const sceneCalls = this.#renderer.info.render.calls;
    this.#renderer.setRenderTarget(null);
    this.#renderer.render(this.#copyScene, this.#copyCamera);
    this.#drawCalls = sceneCalls + this.#renderer.info.render.calls;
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
  /** The room around the Racks (hall-polish task 13.2); built again with the static hall. */
  decoration?: Pick<DecorationLayer, "setHall">;
  /** The block outlines and floor names (hall-polish task 41.5); built again with each geometry. */
  blockMarks?: Pick<BlockMarkLayer, "setHall">;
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
  /**
   * Called after each load, change set, and close has reached the layers, so the caller marks the
   * frame dirty (hall-polish Requirement 21, criterion 1).
   */
  onApplied?(): void;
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

  /**
   * The options of `placeHall`, with the Racks_Per_Row of the displayed state and the face
   * furniture table of the current declarations.
   */
  #geometryOptions(state: DisplayedState): Partial<GeometryOptions> {
    const { faceFurniture, geometryOptions } = this.#options;
    return {
      ...geometryOptions,
      racksPerRow: state.racksPerRow,
      ...(faceFurniture === undefined
        ? {}
        : { faceFurniture: faceFurniture(this.#options.store.declarations.peek()) }),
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
          this.#options.onApplied?.();
        } else {
          this.#load(event.state);
        }
        return;
      case "closed":
        if (this.#state?.dataHallId === event.dataHallId) {
          this.#close(this.#state);
          this.#options.onApplied?.();
        }
        return;
    }
  }

  #load(state: DisplayedState): void {
    this.#loadLayers(state);
    this.#options.onApplied?.();
  }

  #loadLayers(state: DisplayedState): void {
    const previous = this.#geometry;
    const geometry = placeHall(state.layout, this.#geometryOptions(state));
    this.#state = state;
    this.#geometry = geometry;
    const { layers } = this.#options;
    layers.staticHall.setHall(geometry, state);
    layers.decoration?.setHall(geometry);
    layers.blockMarks?.setHall(geometry);
    layers.equipment.setHall(this.#equipmentHall(state, geometry));
    // The Component and Link layers start over on a new state object by themselves.
    layers.highlights.rebuild();
    this.#options.onGeometry?.(geometry, previous);
  }

  #change(state: DisplayedState, changes: HallChangeSet): void {
    const previous = this.#geometry;
    const plan = planHallChange(previous, state, changes, this.#geometryOptions(state));
    this.#geometry = plan.geometry;
    const { layers } = this.#options;
    if (plan.staticHall) {
      layers.staticHall.setHall(plan.geometry, state);
      layers.decoration?.setHall(plan.geometry);
    } else if (plan.beacons.size > 0) layers.staticHall.rebuild(plan.beacons, state);
    if (plan.staticHall || plan.geometry !== previous) layers.blockMarks?.setHall(plan.geometry);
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
    layers.decoration?.setHall(null);
    layers.blockMarks?.setHall(null);
    layers.equipment.setHall(null);
    layers.highlights.rebuild();
    this.#options.onGeometry?.(null, previous);
  }

  #equipmentHall(state: DisplayedState, geometry: HallGeometry): EquipmentHall {
    return { state, geometry, declarations: this.#options.store.declarations.peek() };
  }
}
