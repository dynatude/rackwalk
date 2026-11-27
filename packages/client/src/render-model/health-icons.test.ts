import { SEVERITY_ORDER } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  HEALTH_ICON,
  HEALTH_ICON_GLSL,
  HEALTH_ICON_INDEX,
  HEALTH_ICON_SHAPE,
  HEALTH_ICON_SHAPES,
} from "./health-icons.js";

describe("the Health_State icon table", () => {
  it("gives each Health_State its own shape: circle, triangle, cross, diamond (Req 3.4)", () => {
    expect(HEALTH_ICON_SHAPE).toEqual({
      Healthy: "circle",
      Degraded: "triangle",
      Critical: "cross",
      Unknown: "diamond",
    });
    expect(new Set(SEVERITY_ORDER.map((s) => HEALTH_ICON_SHAPE[s])).size).toBe(4);
  });

  it("indexes each shape by its position in the shape list", () => {
    HEALTH_ICON_SHAPES.forEach((shape, i) => {
      expect(HEALTH_ICON_INDEX[shape]).toBe(i);
    });
    for (const state of SEVERITY_ORDER) {
      expect(HEALTH_ICON_SHAPES[HEALTH_ICON[state]]).toBe(HEALTH_ICON_SHAPE[state]);
    }
  });

  it("gives the shaders one distance function with a branch below each index but the last", () => {
    expect(HEALTH_ICON_GLSL).toContain("float healthIconDistance(vec2 p, float icon)");
    for (const index of [0, 1, 2]) expect(HEALTH_ICON_GLSL).toContain(`icon < ${index}.5`);
  });
});
