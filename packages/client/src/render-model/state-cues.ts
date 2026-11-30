// The Component state-cue symbols and their glyphs (network-topology design choice 12;
// Requirement 10, criteria 4 and 5). Pure data: no `three`, no DOM.
//
// A `ComponentAppearance.stateCue` (`appearances.ts`) names a field of the Component and, for each
// value of the field, one of the cue symbols below, which the Hall_Renderer draws beside the
// Component's Health_State icon (`component-instances.ts`, `renderer/component-layer.ts`). The
// registry leaves out a Component appearance that names any other symbol, so every registered cue
// has a glyph to draw.
//
// Each symbol's shape differs from the Health_State icon shapes of `health-icons.ts` (circle,
// triangle, cross, diamond), so a state cue never reads as a Health_State:
// - `chevron-up`: an upward chevron, open below;
// - `chevron-down`: a downward chevron, open above;
// - `dash`: one short horizontal bar;
// - `double-bar`: two parallel vertical bars;
// - `slash`: one diagonal stroke;
// - `hourglass`: two filled triangles meeting at their tips.
//
// The cue-glyph table `CUE_GLYPHS` gives each symbol's shape as primitives in the square from -1
// to 1, the square that the Health_State icons use: strokes (line segments with round ends) and
// convex polygons. `CUE_GLYPH_GLSL` is generated from the table, a signed distance function in the
// form of `HEALTH_ICON_GLSL`, so the shader cuts exactly the shapes of the table, and
// `cueGlyphDistance` evaluates the same function on the CPU. The instance buffers carry a glyph's
// index in `CUE_SYMBOLS`.

/** The cue symbols, in the order of their indices. */
export const CUE_SYMBOLS = [
  "chevron-up",
  "chevron-down",
  "dash",
  "double-bar",
  "slash",
  "hourglass",
] as const;

/** A cue symbol that the Hall_Renderer can draw beside a Component's Health_State icon. */
export type CueSymbol = (typeof CUE_SYMBOLS)[number];

const CUE_SYMBOL_SET: ReadonlySet<string> = new Set(CUE_SYMBOLS);

/** Whether the name is a cue symbol that the Hall_Renderer can draw. */
export function isCueSymbol(name: string): name is CueSymbol {
  return CUE_SYMBOL_SET.has(name);
}

// ---- The cue-glyph table ----------------------------------------------------------------------

/** A point of the glyph square, from -1 to 1 on each axis, `y` up. */
export type CuePoint = readonly [x: number, y: number];

/** A line segment with round ends: the points within `radius` of the segment. */
export interface CueStroke {
  readonly kind: "stroke";
  readonly from: CuePoint;
  readonly to: CuePoint;
  readonly radius: number;
}

/** A filled convex polygon, its corners in counter-clockwise order. */
export interface CuePolygon {
  readonly kind: "polygon";
  readonly points: readonly CuePoint[];
}

export type CuePrimitive = CueStroke | CuePolygon;

/** The shape of one cue symbol: the union of its primitives. */
export interface CueGlyph {
  readonly primitives: readonly CuePrimitive[];
}

/** The stroke radius of the line glyphs. */
export const CUE_STROKE_RADIUS = 0.16;

function stroke(from: CuePoint, to: CuePoint, radius = CUE_STROKE_RADIUS): CueStroke {
  return { kind: "stroke", from, to, radius };
}

/** The glyph of each cue symbol (see the file header). */
export const CUE_GLYPHS: Readonly<Record<CueSymbol, CueGlyph>> = {
  "chevron-up": {
    primitives: [stroke([-0.65, -0.3], [0, 0.35]), stroke([0, 0.35], [0.65, -0.3])],
  },
  "chevron-down": {
    primitives: [stroke([-0.65, 0.3], [0, -0.35]), stroke([0, -0.35], [0.65, 0.3])],
  },
  dash: { primitives: [stroke([-0.65, 0], [0.65, 0], 0.18)] },
  "double-bar": {
    primitives: [stroke([-0.35, -0.65], [-0.35, 0.65]), stroke([0.35, -0.65], [0.35, 0.65])],
  },
  slash: { primitives: [stroke([-0.5, -0.7], [0.5, 0.7])] },
  hourglass: {
    primitives: [
      {
        kind: "polygon",
        points: [
          [-0.65, 0.75],
          [0, -0.04],
          [0.65, 0.75],
        ],
      },
      {
        kind: "polygon",
        points: [
          [-0.65, -0.75],
          [0.65, -0.75],
          [0, 0.04],
        ],
      },
    ],
  },
};

/** The index of each cue symbol in `CUE_SYMBOLS`, as the instance buffers carry it. */
export const CUE_SYMBOL_INDEX: Readonly<Record<CueSymbol, number>> = Object.fromEntries(
  CUE_SYMBOLS.map((symbol, index) => [symbol, index]),
) as Record<CueSymbol, number>;

// ---- Distance on the CPU ----------------------------------------------------------------------

function strokeDistance(p: CuePoint, s: CueStroke): number {
  const [ax, ay] = s.from;
  const bx = s.to[0] - ax;
  const by = s.to[1] - ay;
  const px = p[0] - ax;
  const py = p[1] - ay;
  const h = Math.min(1, Math.max(0, (px * bx + py * by) / (bx * bx + by * by)));
  return Math.hypot(px - bx * h, py - by * h) - s.radius;
}

/** The signed distance from `p` to the line through `a` and `b`, positive on the right of a→b. */
function edgeDistance(p: CuePoint, a: CuePoint, b: CuePoint): number {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  return ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / Math.hypot(ex, ey);
}

function polygonDistance(p: CuePoint, polygon: CuePolygon): number {
  let d = Number.NEGATIVE_INFINITY;
  polygon.points.forEach((a, i) => {
    const b = polygon.points[(i + 1) % polygon.points.length] as CuePoint;
    d = Math.max(d, edgeDistance(p, a, b));
  });
  return d;
}

function primitiveDistance(p: CuePoint, primitive: CuePrimitive): number {
  return primitive.kind === "stroke" ? strokeDistance(p, primitive) : polygonDistance(p, primitive);
}

/**
 * The distance from `p`, in the square from -1 to 1, to the glyph of the symbol: negative inside,
 * as `CUE_GLYPH_GLSL` computes it. Exact for strokes; for polygons the largest edge distance,
 * which has the exact sign.
 */
export function cueGlyphDistance(p: CuePoint, symbol: CueSymbol): number {
  let d = Number.POSITIVE_INFINITY;
  for (const primitive of CUE_GLYPHS[symbol].primitives) {
    d = Math.min(d, primitiveDistance(p, primitive));
  }
  return d;
}

// ---- Distance in the shader -------------------------------------------------------------------

/** A GLSL float literal. */
function glslFloat(n: number): string {
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}

function glslPoint([x, y]: CuePoint): string {
  return `vec2(${glslFloat(x)}, ${glslFloat(y)})`;
}

function glslPrimitive(primitive: CuePrimitive): string {
  if (primitive.kind === "stroke") {
    const { from, to, radius } = primitive;
    return `cueStroke(p, ${glslPoint(from)}, ${glslPoint(to)}, ${glslFloat(radius)})`;
  }
  const edges = primitive.points.map((a, i) => {
    const b = primitive.points[(i + 1) % primitive.points.length] as CuePoint;
    return `cueEdge(p, ${glslPoint(a)}, ${glslPoint(b)})`;
  });
  return edges.reduce((acc, edge) => `max(${acc}, ${edge})`);
}

function glslGlyph(glyph: CueGlyph): string {
  return glyph.primitives.map(glslPrimitive).reduce((acc, d) => `min(${acc}, ${d})`);
}

/**
 * GLSL: `float cueGlyphDistance(vec2 p, float cue)`, the signed distance from `p`, in the square
 * from -1 to 1, to the glyph of index `cue` in `CUE_SYMBOLS`: negative inside, positive for an
 * index outside the table. Generated from `CUE_GLYPHS`.
 */
export const CUE_GLYPH_GLSL = /* glsl */ `
float cueStroke(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
float cueEdge(vec2 p, vec2 a, vec2 b) {
  vec2 e = b - a;
  return dot(p - a, normalize(vec2(e.y, -e.x)));
}
float cueGlyphDistance(vec2 p, float cue) {
  if (cue < -0.5) return 1.0;
${CUE_SYMBOLS.map(
  (symbol, index) => `  if (cue < ${index}.5) return ${glslGlyph(CUE_GLYPHS[symbol])};`,
).join("\n")}
  return 1.0;
}
`;
