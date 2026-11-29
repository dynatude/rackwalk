import { ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { GENERIC_EXTENSION_NAME, GENERIC_FACE_STYLE, GENERIC_MARKER } from "./appearances.js";
import { GENERIC_THREE_PART } from "./three-appearances.js";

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
});
