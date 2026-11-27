// The canvas size, the render-target samples, and the WebGL 2 requirement of the Hall_Renderer
// (hall-view design.md, design choices 2 and 16; Assumption 5). Pure apart from the one
// `getContext` call of `requireWebGL2` on the canvas it is given: no `three`, no globals.

/** The multisample count of the render target, as in the rendering spike (4× MSAA). */
export const MSAA_SAMPLES = 4;

/**
 * The highest device pixel ratio drawn at. A display with a higher ratio is drawn at this ratio
 * and scaled up by the browser, which keeps the pixel count of a 4K display at that of 2× scaling.
 */
export const MAX_PIXEL_RATIO = 2;

/**
 * The multisample count of the render target: 0 while the Reduced_Detail_Mode is on, which drops
 * multisample anti-aliasing (design choice 16), and `MSAA_SAMPLES` otherwise.
 */
export function targetSamples(reducedDetail: boolean): number {
  return reducedDetail ? 0 : MSAA_SAMPLES;
}

/** The drawing-buffer size, in device pixels, of a canvas shown `cssWidth` × `cssHeight`. */
export interface DrawingBufferSize {
  width: number;
  height: number;
  /** The device pixels per CSS pixel actually drawn. */
  pixelRatio: number;
}

export function drawingBufferSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
): DrawingBufferSize {
  const ratio =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? Math.min(devicePixelRatio, MAX_PIXEL_RATIO)
      : 1;
  const size = (css: number): number =>
    Number.isFinite(css) && css > 0 ? Math.max(1, Math.round(css * ratio)) : 1;
  return { width: size(cssWidth), height: size(cssHeight), pixelRatio: ratio };
}

/** Thrown when the browser gives no WebGL 2 context, which the Hall_View requires (Assumption 5). */
export class WebGL2UnavailableError extends Error {
  constructor() {
    super("The 3D view needs WebGL 2, which this browser did not provide.");
    this.name = "WebGL2UnavailableError";
  }
}

/** The part of a canvas that `requireWebGL2` uses. */
export interface WebGL2Canvas {
  getContext(contextId: "webgl2", options?: WebGLContextAttributes): WebGL2RenderingContext | null;
}

/**
 * The context attributes of the Hall_View. The context's own `antialias` is off: multisampling is
 * done by the render target, which the Reduced_Detail_Mode can swap (design choice 16). The default
 * framebuffer only receives the copy of the render target, so it needs no depth or stencil buffer.
 */
export const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: "high-performance",
};

/** The WebGL 2 context of `canvas`, or a `WebGL2UnavailableError` when there is none. */
export function requireWebGL2(canvas: WebGL2Canvas): WebGL2RenderingContext {
  let context: WebGL2RenderingContext | null = null;
  try {
    context = canvas.getContext("webgl2", CONTEXT_ATTRIBUTES);
  } catch {
    context = null;
  }
  if (context === null) throw new WebGL2UnavailableError();
  return context;
}
