import type { EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type PlaneRect, vec3 } from "../geometry/vec.js";
import type { Selection } from "../selection/types.js";
import { cameraSideFace, outlineFor } from "./camera-side.js";

// A unit of a Row that faces -z: front face at z = 1.216, rear face at z = 1.984 (halfway 1.6).
const face = (z: number, nz: number): PlaneRect => ({
  center: vec3(3.9, 0.35, z),
  normal: vec3(0, 0, nz),
  right: vec3(-nz, 0, 0),
  up: vec3(0, 1, 0),
  width: 0.48,
  height: 0.176,
});
const unit = { frontFace: face(1.216, -1), rearFace: face(1.984, 1) };

describe("cameraSideFace", () => {
  it("gives the front in the front aisle and the rear in the rear aisle", () => {
    expect(cameraSideFace(unit, vec3(3.9, 1.6, 0))).toBe("front");
    expect(cameraSideFace(unit, vec3(3.9, 1.6, 3))).toBe("rear");
  });

  it("flips at the plane halfway between the faces, the plane itself giving the front", () => {
    expect(cameraSideFace(unit, vec3(3.9, 1.6, 1.6))).toBe("front");
    expect(cameraSideFace(unit, vec3(3.9, 1.6, 1.6001))).toBe("rear");
    expect(cameraSideFace(unit, vec3(3.9, 1.6, 1.5999))).toBe("front");
  });

  it("chooses by side at the Row ends and from above", () => {
    expect(cameraSideFace(unit, vec3(-20, 1.6, 1.5))).toBe("front");
    expect(cameraSideFace(unit, vec3(40, 1.6, 1.7))).toBe("rear");
    expect(cameraSideFace(unit, vec3(3.9, 30, 1.4))).toBe("front");
    expect(cameraSideFace(unit, vec3(3.9, 30, 1.8))).toBe("rear");
  });
});

describe("outlineFor", () => {
  const a = "vm:a" as EntityKey;
  const b = "vm:b" as EntityKey;
  const none: Selection = { kind: "none" };
  const selA: Selection = { kind: "item", key: a };

  it("gives the heavier Selected_Item highlight to a focused Selected_Item with the flag set", () => {
    expect(outlineFor(a, { key: a }, { key: a, face: "front" }, true, selA)).toBe("selected-heavy");
  });

  it("gives the Selected_Item highlight to the Selected_Item otherwise, also under the pointer", () => {
    expect(outlineFor(a, { key: a, face: "front" }, { key: a, face: "front" }, false, selA)).toBe(
      "selected",
    );
    expect(outlineFor(a, null, { key: b }, true, selA)).toBe("selected");
  });

  it("gives the Focus_Outline to a focused unit that is not selected, also under the pointer", () => {
    expect(outlineFor(a, { key: a }, { key: a, face: "rear" }, true, none)).toBe("focus");
    expect(outlineFor(a, null, { key: a }, true, { kind: "item", key: b })).toBe("focus");
  });

  it("gives the Hover_Outline only where nothing else applies", () => {
    expect(outlineFor(a, { key: a, face: "front" }, { key: a }, false, none)).toBe("hover");
    expect(outlineFor(a, { key: a }, null, true, none)).toBe("hover");
  });

  it("gives none to a unit not under the pointer, not shown focused, and not selected", () => {
    expect(outlineFor(a, { key: b }, { key: a }, false, none)).toBeNull();
    expect(outlineFor(a, null, null, true, { kind: "group", key: a })).toBeNull();
  });
});
