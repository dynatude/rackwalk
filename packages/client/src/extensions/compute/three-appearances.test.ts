import { Box3, type BufferAttribute, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { POWER_SYMBOL_SHAPES } from "../../render-model/equipment-instances.js";
import {
  FACE_DETAIL_UNIFORMS,
  faceFeatureEntries,
  faceFeatureUniforms,
} from "../../renderer/face-shapes.js";
import {
  HOST_SERVER_APPEARANCE,
  SERVER_FACE_STYLE,
  VM_MARKER,
  VM_SERVER_APPEARANCE,
} from "./appearances.js";
import {
  COMPUTE_THREE_PART,
  createKindTagPlateMaterial,
  createPowerSymbolGeometry,
  createServerFaceMaterial,
} from "./three-appearances.js";

describe("COMPUTE_THREE_PART", () => {
  it("provides the server face style and the VM_Marker's plain Kind_Tag plate (Req 32.1)", () => {
    expect(VM_MARKER.pattern).toBe("plain-tag");
    const server = COMPUTE_THREE_PART.faceStyles?.[SERVER_FACE_STYLE]?.();
    const tag = COMPUTE_THREE_PART.markerPatterns?.[VM_MARKER.pattern]?.();
    expect(server).toBeInstanceOf(ShaderMaterial);
    expect(tag).toBeInstanceOf(ShaderMaterial);
    // The Kind_Tag plate is an opaque plate without a hatch: nothing is cut out of it.
    expect((tag as ShaderMaterial).fragmentShader).not.toContain("discard");
    expect((tag as ShaderMaterial).transparent).toBe(false);
    server?.dispose();
    tag?.dispose();
  });

  it("draws the host and VM features, the fine ones behind the Reduced_Detail branch (Req 3.1, 3.2, 3.11)", () => {
    for (const appearance of [HOST_SERVER_APPEARANCE, VM_SERVER_APPEARANCE]) {
      const features = appearance.features ?? [];
      const material = createServerFaceMaterial({ features, variant: "" }) as ShaderMaterial;
      expect(material.uniforms.rwFeatureCount?.value).toBe(faceFeatureEntries(features).length);
      expect(material.uniforms.rwFeatureCells?.value).toEqual(
        faceFeatureUniforms(features).rwFeatureCells?.value,
      );
      // Every face material shares the one Reduced_Detail switch.
      expect(material.uniforms.rwReducedDetail).toBe(FACE_DETAIL_UNIFORMS.rwReducedDetail);
      expect(material.fragmentShader).toContain("rwDrawFeatures(colour, local, vSize)");
      material.dispose();
    }
    // Without features, the face draws the bevel alone.
    const bare = createServerFaceMaterial() as ShaderMaterial;
    expect(bare.uniforms.rwFeatureCount?.value).toBe(0);
    bare.dispose();
  });

  it("evaluates the bevel and the Kind_Tag edge from their coverage of each pixel (Req 9.9)", () => {
    const server = createServerFaceMaterial() as ShaderMaterial;
    const tag = createKindTagPlateMaterial() as ShaderMaterial;
    for (const material of [server, tag]) {
      expect(material.fragmentShader).toContain("fwidth");
      // No hard comparison of a pattern distance against a width.
      expect(material.fragmentShader).not.toMatch(/<\s*(bevel|outline|duty|edgeWidth)\b/);
      expect(material.fragmentShader).not.toMatch(/fract\([^)]*\)\s*</);
    }
    server.dispose();
    tag.dispose();
  });
});

describe("createPowerSymbolGeometry", () => {
  it("gives each Power_Indicator symbol its own flat shape within the unit square", () => {
    const vertexCounts = new Set<number>();
    for (const shape of POWER_SYMBOL_SHAPES) {
      const geometry = createPowerSymbolGeometry(shape);
      const box = new Box3().setFromBufferAttribute(
        geometry.getAttribute("position") as BufferAttribute,
      );
      expect(box.min.x).toBeGreaterThanOrEqual(-0.5);
      expect(box.max.x).toBeLessThanOrEqual(0.5);
      expect(box.min.y).toBeGreaterThanOrEqual(-0.5);
      expect(box.max.y).toBeLessThanOrEqual(0.5);
      expect(box.max.z - box.min.z).toBe(0);
      vertexCounts.add(geometry.getAttribute("position").count);
      geometry.dispose();
    }
    expect(vertexCounts.size).toBe(POWER_SYMBOL_SHAPES.length);
  });
});
