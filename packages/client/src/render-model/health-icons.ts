// The Health_State icon shapes of the Hall_Renderer (hall-view tasks.md, task 15.5; Requirement 3,
// criteria 4 and 18). Pure data: no `three`, no DOM (design choice 3). The one table of icon shapes
// that every drawing of a Health_State icon reads: the icon beside each Status_LED
// (`equipment-instances.ts`), the icon in front of each Rack_Beacon's light band
// (`static-hall.ts`), and the icon on each drawn Component (`component-instances.ts`), so that one
// Health_State has one shape everywhere and Users tell the Health_States apart without colour
// perception:
// - Healthy: a circle;
// - Degraded: a triangle;
// - Critical: a cross;
// - Unknown: a diamond.
//
// The icon index of a Health_State is the position of its shape in `HEALTH_ICON_SHAPES`; the
// instance buffers carry that index. The shaders that draw an icon from its index, the Rack_Beacon
// icons and the Component icons, share `HEALTH_ICON_GLSL`, a signed distance function over the
// square from -1 to 1, so they cut the same shapes. The Equipment layer builds one flat mesh per
// shape instead (`renderer/equipment-layer.ts`, `createHealthIconGeometry`), keyed by the same
// shape names.
import type { HealthState } from "@rackwalk/contract";

export type HealthIconShape = "circle" | "triangle" | "cross" | "diamond";

/** The icon shapes, in the order of their indices. */
export const HEALTH_ICON_SHAPES: readonly HealthIconShape[] = [
  "circle",
  "triangle",
  "cross",
  "diamond",
];

/** The icon shape of each Health_State (Requirement 3, criteria 4 and 18). */
export const HEALTH_ICON_SHAPE: Readonly<Record<HealthState, HealthIconShape>> = {
  Healthy: "circle",
  Degraded: "triangle",
  Critical: "cross",
  Unknown: "diamond",
};

/** The index of each icon shape in `HEALTH_ICON_SHAPES`, as the instance buffers carry it. */
export const HEALTH_ICON_INDEX: Readonly<Record<HealthIconShape, number>> = {
  circle: 0,
  triangle: 1,
  cross: 2,
  diamond: 3,
};

/** The icon index of each Health_State: the index of its shape. */
export const HEALTH_ICON: Readonly<Record<HealthState, number>> = {
  Healthy: HEALTH_ICON_INDEX[HEALTH_ICON_SHAPE.Healthy],
  Degraded: HEALTH_ICON_INDEX[HEALTH_ICON_SHAPE.Degraded],
  Critical: HEALTH_ICON_INDEX[HEALTH_ICON_SHAPE.Critical],
  Unknown: HEALTH_ICON_INDEX[HEALTH_ICON_SHAPE.Unknown],
};

/**
 * GLSL: `float healthIconDistance(vec2 p, float icon)`, the signed distance from `p`, in the
 * square from -1 to 1, to the icon shape of index `icon`: negative inside. The branches follow
 * `HEALTH_ICON_INDEX`: 0 circle, 1 triangle, 2 cross, 3 diamond.
 */
export const HEALTH_ICON_GLSL = /* glsl */ `
float healthIconBox(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}
float healthIconTriangle(vec2 p, float r) {
  const float k = 1.7320508;
  p.x = abs(p.x) - r;
  p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -2.0 * r, 0.0);
  return -length(p) * sign(p.y);
}
float healthIconDistance(vec2 p, float icon) {
  if (icon < ${HEALTH_ICON_INDEX.circle}.5) return length(p) - 0.8;
  if (icon < ${HEALTH_ICON_INDEX.triangle}.5) return healthIconTriangle(p + vec2(0.0, 0.245), 0.85);
  if (icon < ${HEALTH_ICON_INDEX.cross}.5) {
    vec2 r = vec2(p.x + p.y, p.y - p.x) * 0.70710678;
    return min(healthIconBox(r, vec2(0.9, 0.22)), healthIconBox(r, vec2(0.22, 0.9)));
  }
  return (abs(p.x) + abs(p.y) - 0.85) * 0.70710678;
}
`;
