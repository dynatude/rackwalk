import { ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { FACE_DETAIL_UNIFORMS } from "../../renderer/face-shapes.js";
import {
  DISK_SHELF_VARIANT,
  GENERIC_BADGE,
  GENERIC_EXTENSION_NAME,
  GENERIC_FACE_STYLE,
  GENERIC_MARKER,
  GENERIC_STORAGE_MARKER,
  PROVIDER_TYPE_FIELD,
} from "./appearances.js";
import { CATEGORY_ICONS } from "./category-icons.js";
import {
  createDotGridBandMaterial,
  createGenericFaceMaterial,
  createStackedBarBandMaterial,
  GENERIC_THREE_PART,
  genericFaceVariant,
  rasterizeCategoryIcon,
} from "./three-appearances.js";

describe("GENERIC_THREE_PART", () => {
  it("provides the generic face style and the dot-grid-band marker as materials (Req 5.1)", () => {
    expect(GENERIC_THREE_PART.extension).toBe(GENERIC_EXTENSION_NAME);
    const face = GENERIC_THREE_PART.faceStyles?.[GENERIC_FACE_STYLE]?.();
    const dots = GENERIC_THREE_PART.markerPatterns?.[GENERIC_MARKER.pattern]?.();
    expect(GENERIC_MARKER.pattern).toBe("dot-grid-band");
    expect(face).toBeInstanceOf(ShaderMaterial);
    expect(dots).toBeInstanceOf(ShaderMaterial);
    expect((dots as ShaderMaterial).fragmentShader).toContain("discard");
    expect((face as ShaderMaterial).fragmentShader).not.toContain("discard");
    face?.dispose();
    dots?.dispose();
  });

  it("provides the storage marker's stacked-bar-band as a material (Req 12.2)", () => {
    const factory = GENERIC_THREE_PART.markerPatterns?.[GENERIC_STORAGE_MARKER.pattern];
    expect(GENERIC_STORAGE_MARKER.pattern).toBe("stacked-bar-band");
    expect(factory).toBe(createStackedBarBandMaterial);
    const bars = factory?.() as ShaderMaterial;
    expect(bars).toBeInstanceOf(ShaderMaterial);
    expect(bars.transparent).toBe(true);
    expect(bars.fragmentShader).toContain("rwFootprint");
    expect(bars.fragmentShader).toContain("discard");
    bars.dispose();
  });

  it("picks the badge icon's Resource_Category from the provider type (Req 3.4, 3.6)", () => {
    expect(genericFaceVariant(GENERIC_FACE_STYLE, { [PROVIDER_TYPE_FIELD]: "rds:db" })).toBe(
      "database",
    );
    expect(genericFaceVariant(GENERIC_FACE_STYLE, { [PROVIDER_TYPE_FIELD]: "no:such" })).toBe(
      "other",
    );
    expect(genericFaceVariant(GENERIC_FACE_STYLE, undefined)).toBe("other");
    expect(GENERIC_THREE_PART.faceVariant).toBe(genericFaceVariant);
  });

  it("draws the badge and the drive sleds, the sleds behind the Reduced_Detail branch (Req 3.4, 3.5, 3.11)", () => {
    const shelf = createGenericFaceMaterial({
      features: DISK_SHELF_VARIANT.features,
      variant: "storage",
    }) as ShaderMaterial;
    // The badge, then the six sled outlines, marked fine detail.
    expect(shelf.uniforms.rwFeatureCount?.value).toBe(2);
    expect((shelf.uniforms.rwFeatureCells?.value as number[] | undefined)?.slice(0, 8)).toEqual([
      1, 1, 0, 0, 6, 1, 1, 1,
    ]);
    expect(shelf.uniforms.rwReducedDetail).toBe(FACE_DETAIL_UNIFORMS.rwReducedDetail);
    expect(shelf.fragmentShader).toContain("fwidth");
    expect(shelf.fragmentShader).not.toMatch(/edge\s*>=\s*inset/);
    shelf.dispose();
    const dots = createDotGridBandMaterial() as ShaderMaterial;
    expect(dots.fragmentShader).toContain("fwidth");
    expect(dots.fragmentShader).not.toMatch(/length\(cell\)\s*</);
    expect(dots.transparent).toBe(true);
    dots.dispose();
  });

  it("draws the badge without its icon where the page has no 2D canvas (Req 3.7)", () => {
    // Node has no `document`, so nothing is rasterized and the shader leaves the icon out.
    expect(rasterizeCategoryIcon(CATEGORY_ICONS.database)).toBeUndefined();
    const badge = createGenericFaceMaterial({
      features: [GENERIC_BADGE],
      variant: "database",
    }) as ShaderMaterial;
    expect(badge.uniforms.rwHasIcon?.value).toBe(0);
    expect(badge.uniforms.rwIconMap?.value).toBeNull();
    badge.dispose();
  });
});
