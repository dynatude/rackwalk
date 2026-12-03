import { describe, expect, it } from "vitest";
import {
  HOST_DRIVE_BAY_HANDLES,
  HOST_DRIVE_BAY_LIGHTS,
  HOST_DRIVE_BAYS,
  HOST_SERVER_APPEARANCE,
} from "../extensions/compute/appearances.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import type { ShapeFeature } from "../render-model/appearances.js";
import {
  FACE_DETAIL_UNIFORMS,
  FACE_FEATURES_GLSL,
  faceFeatureEntries,
  faceFeatureUniforms,
  MAX_FACE_FEATURE_RECTS,
  setFaceReducedDetail,
} from "./face-shapes.js";
import { srgbHexToLinear } from "./glyph-layout.js";

describe("faceFeatureEntries", () => {
  it("gives every rectangle of the features in order, with its colour, cells, fill, and fine flag", () => {
    const features = HOST_SERVER_APPEARANCE.features ?? [];
    const entries = faceFeatureEntries(features);
    expect(entries.map((e) => e.rect)).toEqual(
      features.flatMap((f) => f.rects.map((r) => [r.u0, r.v0, r.u1, r.v1])),
    );
    // The Host_Server ends with its eight drive bays: the bay outlines, then a handle bar and a
    // corner light in each bay, the lights in the one neutral light colour (hall-polish task 59.1;
    // Requirement 29, criteria 8 and 11).
    const bayParts = [
      { feature: HOST_DRIVE_BAYS, outline: true },
      { feature: HOST_DRIVE_BAY_HANDLES, outline: false },
      { feature: HOST_DRIVE_BAY_LIGHTS, outline: false },
    ];
    expect(HOST_DRIVE_BAY_LIGHTS.colour).toBe(HALL_COLOURS.patternLight);
    expect(entries.slice(-3)).toEqual(
      bayParts.map(({ feature, outline }) => {
        const r = feature.rects[0];
        return {
          rect: [r?.u0, r?.v0, r?.u1, r?.v1],
          colour: srgbHexToLinear(feature.colour),
          columns: 8,
          rows: 1,
          outline,
          fineDetail: true,
        };
      }),
    );
    expect(entries.slice(0, -3).every((e) => !e.fineDetail && !e.outline)).toBe(true);
  });

  it("keeps at most the rectangles that the shader holds", () => {
    const many: ShapeFeature = {
      name: "many",
      rects: Array.from({ length: MAX_FACE_FEATURE_RECTS + 3 }, () => ({
        u0: 0,
        u1: 0.1,
        v0: 0,
        v1: 0.1,
      })),
      colour: "#000000",
      fill: "solid",
      faces: ["front"],
    };
    expect(faceFeatureEntries([many])).toHaveLength(MAX_FACE_FEATURE_RECTS);
    expect(faceFeatureUniforms([many]).rwFeatureCount?.value).toBe(MAX_FACE_FEATURE_RECTS);
  });
});

describe("the Reduced_Detail branch", () => {
  it("is one shared switch that skips the fine-detail features (Req 3.11)", () => {
    const a = faceFeatureUniforms([]);
    const b = faceFeatureUniforms(HOST_SERVER_APPEARANCE.features ?? []);
    expect(a.rwReducedDetail).toBe(FACE_DETAIL_UNIFORMS.rwReducedDetail);
    expect(b.rwReducedDetail).toBe(FACE_DETAIL_UNIFORMS.rwReducedDetail);
    setFaceReducedDetail(true);
    expect(b.rwReducedDetail?.value).toBe(1);
    setFaceReducedDetail(false);
    expect(b.rwReducedDetail?.value).toBe(0);
    expect(FACE_FEATURES_GLSL).toContain(
      "if (rwReducedDetail > 0.5 && rwFeatureCells[i].w > 0.5) continue;",
    );
    // The features are laid over the plate by their coverage of the pixel's footprint (Req 9.9).
    expect(FACE_FEATURES_GLSL).toContain("rwFootprint(p)");
    expect(FACE_FEATURES_GLSL).toContain("rwFeatureCoverage(i, p, w, faceSize)");
  });
});
