import { describe, expect, it } from "vitest";
import {
  CONTEXT_ATTRIBUTES,
  drawingBufferSize,
  MAX_PIXEL_RATIO,
  MSAA_SAMPLES,
  requireWebGL2,
  targetSamples,
  WebGL2UnavailableError,
} from "./viewport.js";

describe("targetSamples", () => {
  it("multisamples unless the Reduced_Detail_Mode is on", () => {
    expect(targetSamples(false)).toBe(MSAA_SAMPLES);
    expect(MSAA_SAMPLES).toBe(4);
    expect(targetSamples(true)).toBe(0);
  });
});

describe("drawingBufferSize", () => {
  it("scales the CSS size by the device pixel ratio", () => {
    expect(drawingBufferSize(1920, 1080, 1)).toEqual({ width: 1920, height: 1080, pixelRatio: 1 });
    expect(drawingBufferSize(800, 600, 1.5)).toEqual({ width: 1200, height: 900, pixelRatio: 1.5 });
  });

  it("caps the ratio and never returns an empty buffer", () => {
    expect(drawingBufferSize(1000, 500, 3).pixelRatio).toBe(MAX_PIXEL_RATIO);
    expect(drawingBufferSize(0, Number.NaN, Number.NaN)).toEqual({
      width: 1,
      height: 1,
      pixelRatio: 1,
    });
  });
});

describe("requireWebGL2", () => {
  it("returns the WebGL 2 context, created without the context's own antialiasing", () => {
    const context = {} as WebGL2RenderingContext;
    let asked: WebGLContextAttributes | undefined;
    const canvas = {
      getContext: (id: "webgl2", options?: WebGLContextAttributes) => {
        asked = options;
        return id === "webgl2" ? context : null;
      },
    };
    expect(requireWebGL2(canvas)).toBe(context);
    expect(asked).toBe(CONTEXT_ATTRIBUTES);
    expect(asked?.antialias).toBe(false);
  });

  it("throws WebGL2UnavailableError when the browser gives no context or throws", () => {
    expect(() => requireWebGL2({ getContext: () => null })).toThrow(WebGL2UnavailableError);
    expect(() =>
      requireWebGL2({
        getContext: () => {
          throw new Error("blocked");
        },
      }),
    ).toThrow(WebGL2UnavailableError);
  });
});
