import { Box3, type BufferAttribute, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { POWER_SYMBOL_SHAPES } from "../../render-model/equipment-instances.js";
import { SERVER_FACE_STYLE, VM_MARKER } from "./appearances.js";
import { COMPUTE_THREE_PART, createPowerSymbolGeometry } from "./three-appearances.js";

describe("COMPUTE_THREE_PART", () => {
  it("provides the server face style and the VM_Marker's hatch band", () => {
    const server = COMPUTE_THREE_PART.faceStyles?.[SERVER_FACE_STYLE]?.();
    const hatch = COMPUTE_THREE_PART.markerPatterns?.[VM_MARKER.pattern]?.();
    expect(server).toBeInstanceOf(ShaderMaterial);
    expect(hatch).toBeInstanceOf(ShaderMaterial);
    expect((hatch as ShaderMaterial).fragmentShader).toContain("discard");
    server?.dispose();
    hatch?.dispose();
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
