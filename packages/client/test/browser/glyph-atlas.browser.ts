// The browser checks of the glyph atlases and the font metrics table (hall-polish tasks.md, task
// 17.3; design.md, design choice 10; Requirement 9, criteria 1, 3, and 9). They run in headless
// Chromium through `vitest.browser.config.ts`, with the bundled IBM Plex Sans loaded by
// `loadBundledFonts`, because tiny-sdf and `measureText` need a real canvas and a real font.
//
// The checks:
// - Mip levels 1 to 3. Each glyph of the Medium and the Bold atlas of `buildGlyphAtlases` is drawn
//   with WebGL 2 from its own atlas rectangle, as `TextQuads` draws it, at an explicit mip level
//   and with the SDF edge test of the text shader, after the glyph's own cell is cleared at every
//   level. Whatever ink is left could only come from a neighbouring glyph, so none may be left. A
//   control draws each glyph with its cell in place and expects ink at level 1.
// - Font metrics. `plexBoldWidthEm` of every atlas character, every kerning pair of the table, and
//   a sample of labels matches `measureText` with the loaded Bold 700 within 0.5 percent, against
//   the larger of the kerned and the unkerned measured width, as the table defines its width.
import { beforeAll, describe, expect, it } from "vitest";
import { PLEX_BOLD_KERNING, plexBoldWidthEm } from "../../src/render-model/font-metrics.js";
import { BUNDLED_FONT_STACK, loadBundledFonts } from "../../src/renderer/fonts.js";
import {
  buildGlyphAtlases,
  type GlyphAtlas,
  type GlyphAtlases,
} from "../../src/renderer/glyph-atlas.js";
import {
  ATLAS_CELL_GRID,
  ATLAS_CHARSET,
  ATLAS_MIP_LEVELS,
  type AtlasMipLevel,
} from "../../src/renderer/glyph-layout.js";

let fontFamily = "";

beforeAll(async () => {
  fontFamily = await loadBundledFonts({
    FontFace,
    fonts: document.fonts,
    logger: { warn: (message) => console.warn(message) },
  });
});

const VERTEX = `#version 300 es
uniform vec4 uvRect;
out vec2 vUv;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vUv = mix(uvRect.xy, uvRect.zw, corner);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

// The edge test of the text shader in `glyph-atlas.ts`, at an explicit level.
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D atlas;
uniform float edge;
uniform float lod;
in vec2 vUv;
out vec4 color;
void main() {
  float distance = textureLod(atlas, vUv, lod).r;
  float width = max(fwidth(distance), 1e-4);
  float alpha = smoothstep(edge - width, edge + width, distance);
  color = vec4(alpha >= 0.01 ? 1.0 : 0.0, 0.0, 0.0, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type) as WebGLShader;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "shader did not compile");
  }
  return shader;
}

interface Failure {
  weight: string;
  char: string;
  level: number;
  inkPixels: number;
}

/** Draws every glyph of one atlas from its cleared cell at levels 1 to 3 and counts the ink. */
function neighbourInk(gl: WebGL2RenderingContext, weight: string, atlas: GlyphAtlas) {
  const levels = atlas.texture.mipmaps as unknown as AtlasMipLevel[];
  expect(levels).toHaveLength(ATLAS_MIP_LEVELS);
  const { width: atlasWidth, height: atlasHeight } = atlas.layout;

  const program = gl.createProgram() as WebGLProgram;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, "atlas"), 0);
  gl.uniform1f(gl.getUniformLocation(program, "edge"), atlas.edge);
  const uvRect = gl.getUniformLocation(program, "uvRect");
  const lod = gl.getUniformLocation(program, "lod");

  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  levels.forEach((level, n) => {
    gl.texImage2D(
      gl.TEXTURE_2D,
      n,
      gl.R8,
      level.width,
      level.height,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      level.data,
    );
  });
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, ATLAS_MIP_LEVELS - 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const zeros = new Uint8Array(atlasWidth * atlasHeight);
  const snap = (v: number) => Math.ceil(v / ATLAS_CELL_GRID) * ATLAS_CELL_GRID;
  /** Writes the glyph's cell at every level, cleared or as built. */
  const writeCell = (x: number, y: number, w: number, h: number, clear: boolean) => {
    levels.forEach((level, n) => {
      const [lx, ly, lw, lh] = [x >> n, y >> n, w >> n, h >> n];
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, clear ? 0 : level.width);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, clear ? 0 : lx);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, clear ? 0 : ly);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        n,
        lx,
        ly,
        lw,
        lh,
        gl.RED,
        gl.UNSIGNED_BYTE,
        clear ? zeros : level.data,
      );
    });
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  };
  const pixels = new Uint8Array(4 * 128 * 128);
  /** Draws the glyph's atlas rectangle over w × h pixels at `level` and counts the ink pixels. */
  const draw = (w: number, h: number, level: number): number => {
    gl.viewport(0, 0, w, h);
    gl.uniform1f(lod, level);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let ink = 0;
    for (let i = 0; i < w * h; i += 1) if ((pixels[4 * i] as number) > 127) ink += 1;
    return ink;
  };

  const failures: Failure[] = [];
  const noOwnInk: string[] = [];
  let checked = 0;
  for (const [char, glyph] of atlas.layout.glyphs) {
    if (glyph.empty) continue;
    expect(glyph.width).toBeLessThanOrEqual(128);
    expect(glyph.height).toBeLessThanOrEqual(128);
    gl.uniform4f(
      uvRect,
      glyph.x / atlasWidth,
      glyph.y / atlasHeight,
      (glyph.x + glyph.width) / atlasWidth,
      (glyph.y + glyph.height) / atlasHeight,
    );
    if (draw(glyph.width, glyph.height, 1) === 0) noOwnInk.push(char);
    const cellW = snap(glyph.width);
    const cellH = snap(glyph.height);
    writeCell(glyph.x, glyph.y, cellW, cellH, true);
    for (let level = 1; level < ATLAS_MIP_LEVELS; level += 1) {
      const inkPixels = draw(glyph.width, glyph.height, level);
      if (inkPixels > 0) failures.push({ weight, char, level, inkPixels });
    }
    writeCell(glyph.x, glyph.y, cellW, cellH, false);
    checked += 1;
  }
  gl.deleteTexture(texture);
  gl.deleteProgram(program);
  return { failures, noOwnInk, checked };
}

describe("glyph atlas mip levels 1 to 3 (Req 9.1, 9.9)", () => {
  it("draws no ink of a neighbouring glyph in the Medium and the Bold atlas", () => {
    expect(fontFamily).toBe(BUNDLED_FONT_STACK);
    const atlases: GlyphAtlases = buildGlyphAtlases({ fontFamily });
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const gl = canvas.getContext("webgl2", { antialias: false });
    expect(gl, "WebGL 2 is available").not.toBeNull();
    try {
      for (const weight of ["medium", "bold"] as const) {
        const { failures, noOwnInk, checked } = neighbourInk(
          gl as WebGL2RenderingContext,
          weight,
          atlases[weight],
        );
        expect(checked).toBeGreaterThan(150);
        expect(noOwnInk, `${weight} glyphs without ink at level 1`).toEqual([]);
        expect(failures, `${weight} glyphs with a neighbour's ink`).toEqual([]);
      }
    } finally {
      atlases.medium.dispose();
      atlases.bold.dispose();
    }
    // About 1,500 synchronous `readPixels`: under a second alone, but past the 15-second default
    // while the other browser files share the GPU process.
  }, 120_000);
});

describe("font-metrics.ts against measureText (Req 9.3)", () => {
  it("matches the loaded IBM Plex Sans Bold within 0.5 percent", () => {
    expect(fontFamily).toBe(BUNDLED_FONT_STACK);
    expect(document.fonts.check('700 16px "IBM Plex Sans"')).toBe(true);
    const size = 200;
    const ctx = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    ctx.font = `700 ${size}px ${BUNDLED_FONT_STACK}`;
    // The atlas draws each character as its own glyph, so no ligature (such as the font's "fi")
    // may replace two characters here: a non-zero letter spacing turns optional ligatures off.
    const spacing = 0.001;
    ctx.letterSpacing = `${spacing}px`;
    const measure = (text: string): number => {
      const extra = spacing * Array.from(text).length;
      ctx.fontKerning = "none";
      const unkerned = ctx.measureText(text).width - extra;
      ctx.fontKerning = "normal";
      const kerned = ctx.measureText(text).width - extra;
      return Math.max(unkerned, kerned);
    };
    const samples = [
      ...Array.from(ATLAS_CHARSET),
      ...Object.keys(PLEX_BOLD_KERNING),
      "R1-01",
      "R12-20",
      "A03",
      "B-07",
      "Row 7",
      "Row 12 · eu-west-1a",
      "AVATAR",
      "WAVE",
      "Tokyo",
      "LT-AY",
      "1234567890",
      "Hall Zürich Ølstykke",
      "Ýÿ Àà",
    ];
    const mismatches: { text: string; table: number; measured: number }[] = [];
    for (const text of samples) {
      const table = plexBoldWidthEm(text) * size;
      const measured = measure(text);
      if (Math.abs(table - measured) > 0.005 * measured) {
        mismatches.push({
          text,
          table: Number(table.toFixed(2)),
          measured: Number(measured.toFixed(2)),
        });
      }
    }
    expect(
      mismatches.slice(0, 30),
      `${mismatches.length} of ${samples.length} strings differ`,
    ).toEqual([]);
  });
});
