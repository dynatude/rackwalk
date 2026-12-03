import { ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { FACE_DETAIL_UNIFORMS } from "../../renderer/face-shapes.js";
import {
  GENERIC_EXTENSION_NAME,
  GENERIC_FACE_STYLE,
  GENERIC_KIND_TAG,
  PROVIDER_TYPE_FIELD,
  SEALED_UNIT_PATTERNS,
  STORAGE_KIND_TAG,
} from "./appearances.js";
import { CATEGORY_ICONS } from "./category-icons.js";
import {
  createGenericFaceMaterial,
  createKindTagMaterial,
  GENERIC_THREE_PART,
  genericFaceVariant,
  rasterizeCategoryIcon,
} from "./three-appearances.js";

describe("GENERIC_THREE_PART", () => {
  it("provides the generic face style and the single-border Kind_Tag plate as materials (Req 5.1; hall-polish Req 33.5)", () => {
    expect(GENERIC_THREE_PART.extension).toBe(GENERIC_EXTENSION_NAME);
    const face = GENERIC_THREE_PART.faceStyles?.[GENERIC_FACE_STYLE]?.();
    const tag = GENERIC_THREE_PART.markerPatterns?.[GENERIC_KIND_TAG.pattern]?.();
    expect(GENERIC_KIND_TAG.pattern).toBe("single-border-tag");
    expect(face).toBeInstanceOf(ShaderMaterial);
    expect(tag).toBeInstanceOf(ShaderMaterial);
    expect((tag as ShaderMaterial).uniforms.lines?.value).toBe(1);
    // A Sealed_Unit is closed: neither its face nor its Kind_Tag plate cuts anything out.
    expect((tag as ShaderMaterial).fragmentShader).not.toContain("discard");
    expect((face as ShaderMaterial).fragmentShader).not.toContain("discard");
    face?.dispose();
    tag?.dispose();
  });

  it("provides the storage Kind_Tag plate with a double border, on both faces (Req 12.2; hall-polish Req 33.5)", () => {
    expect(STORAGE_KIND_TAG.pattern).toBe("double-border-tag");
    expect(STORAGE_KIND_TAG.faces).toEqual(["front", "rear"]);
    expect(GENERIC_KIND_TAG.faces).toEqual(["front", "rear"]);
    const tag = GENERIC_THREE_PART.markerPatterns?.[STORAGE_KIND_TAG.pattern]?.() as ShaderMaterial;
    expect(tag).toBeInstanceOf(ShaderMaterial);
    expect(tag.uniforms.lines?.value).toBe(2);
    expect(tag.fragmentShader).toContain("rwFootprint");
    tag.dispose();
    const single = createKindTagMaterial(1) as ShaderMaterial;
    const double = createKindTagMaterial(2) as ShaderMaterial;
    // One shader, so the two plates differ only by their number of border lines.
    expect(single.fragmentShader).toBe(double.fragmentShader);
    expect(single.uniforms.lines?.value).not.toBe(double.uniforms.lines?.value);
    single.dispose();
    double.dispose();
  });

  it("picks the face variant's Resource_Category from the provider type (Req 3.4, 3.6; hall-polish Req 33.6)", () => {
    expect(genericFaceVariant(GENERIC_FACE_STYLE, { [PROVIDER_TYPE_FIELD]: "rds:db" })).toBe(
      "database",
    );
    expect(genericFaceVariant(GENERIC_FACE_STYLE, { [PROVIDER_TYPE_FIELD]: "ec2:volume" })).toBe(
      "storage",
    );
    expect(genericFaceVariant(GENERIC_FACE_STYLE, { [PROVIDER_TYPE_FIELD]: "no:such" })).toBe(
      "other",
    );
    expect(genericFaceVariant(GENERIC_FACE_STYLE, undefined)).toBe("other");
    expect(GENERIC_THREE_PART.faceVariant).toBe(genericFaceVariant);
  });

  it("draws the storage pattern as flat print, kept in the Reduced_Detail_Mode, from coverage (Req 3.5, 3.11, 9.9; hall-polish Req 33.2)", () => {
    const storage = createGenericFaceMaterial({
      features: [SEALED_UNIT_PATTERNS.storage],
      variant: "storage",
    }) as ShaderMaterial;
    // The three stacked bands, solid and not fine detail.
    expect(storage.uniforms.rwFeatureCount?.value).toBe(3);
    expect((storage.uniforms.rwFeatureCells?.value as number[] | undefined)?.slice(0, 12)).toEqual([
      1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0,
    ]);
    expect(storage.uniforms.rwReducedDetail).toBe(FACE_DETAIL_UNIFORMS.rwReducedDetail);
    expect(storage.fragmentShader).toContain("fwidth");
    expect(storage.fragmentShader).not.toMatch(/edge\s*>=\s*inset/);
    storage.dispose();
  });

  it("draws the face without its Resource_Category_Icon where the page has no 2D canvas (Req 3.7)", () => {
    // Node has no `document`, so nothing is rasterized and the shader leaves the icon out.
    expect(rasterizeCategoryIcon(CATEGORY_ICONS.database)).toBeUndefined();
    const face = createGenericFaceMaterial({
      features: [SEALED_UNIT_PATTERNS.database],
      variant: "database",
    }) as ShaderMaterial;
    expect(face.uniforms.rwHasIcon?.value).toBe(0);
    expect(face.uniforms.rwIconMap?.value).toBeNull();
    face.dispose();
  });
});
