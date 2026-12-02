// How every network look reaches a material (task 9.7). The face style and the Switch marker
// pattern have materials of their own in `NETWORK_THREE_PART`. The `port` and `interface` marker
// styles give shapes only: the Component layer draws every marker shape with its one marker
// material. The cue glyphs and the `cable` line style have no network material either: the
// Component layer draws every cue glyph with one material cut from the shared cue-glyph table
// (`CUE_GLYPH_GLSL`), and the Link layer draws every Link with an appearance as one ribbon material
// (`LINK_PATTERN_GLSL`), whatever its line style. So these tests check that the network's glyphs
// are entries of the shared table that the shader is generated from, and that the cable resolves to
// the ribbon style that the Link layer's material draws.
import type { KindName } from "@rackwalk/contract";
import { Box3, type BufferAttribute, Group, Mesh, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import { buildAppearanceRegistry, resolveAppearance } from "../../render-model/appearances.js";
import { LINK_PATTERN_GLSL, linkStyle } from "../../render-model/link-instances.js";
import { CUE_GLYPH_GLSL, CUE_GLYPHS, CUE_SYMBOL_INDEX } from "../../render-model/state-cues.js";
import { FACE_DETAIL_UNIFORMS } from "../../renderer/face-shapes.js";
import { LinkLayer } from "../../renderer/link-layer.js";
import {
  CONNECTION_STATE_SYMBOLS,
  INTERFACE_MARKER_STYLE,
  LINK_STATE_SYMBOLS,
  NETWORK_APPEARANCE_IDS,
  NETWORK_CLIENT_PART,
  NETWORK_EXTENSION_NAME,
  PORT_MARKER_STYLE,
  SWITCH_FACE_STYLE,
  SWITCH_MARKER,
  SWITCH_PORT_OUTLINES,
  VIRTUAL_SWITCH_MARKER_VARIANT,
} from "./appearances.js";
import {
  createDashedPortRowBandMaterial,
  createPortRowBandMaterial,
  createSwitchFaceMaterial,
  NETWORK_CUE_GLYPHS,
  NETWORK_THREE_PART,
} from "./three-appearances.js";

describe("NETWORK_THREE_PART", () => {
  it("provides the switch face style and the port-row-band marker as materials (Req 10.2)", () => {
    expect(NETWORK_THREE_PART.extension).toBe(NETWORK_EXTENSION_NAME);
    const face = NETWORK_THREE_PART.faceStyles?.[SWITCH_FACE_STYLE]?.();
    const band = NETWORK_THREE_PART.markerPatterns?.[SWITCH_MARKER.pattern]?.();
    expect(SWITCH_MARKER.pattern).toBe("port-row-band");
    expect(face).toBeInstanceOf(ShaderMaterial);
    expect(band).toBeInstanceOf(ShaderMaterial);
    expect((band as ShaderMaterial).fragmentShader).toContain("discard");
    expect((face as ShaderMaterial).fragmentShader).not.toContain("discard");
    face?.dispose();
    band?.dispose();
  });

  it("resolves the Virtual_Switch marker's dashed-port-row-band to a dashed band material (Req 10.12)", () => {
    const pattern = VIRTUAL_SWITCH_MARKER_VARIANT.marker.pattern;
    expect(pattern).toBe("dashed-port-row-band");
    const factory = NETWORK_THREE_PART.markerPatterns?.[pattern];
    expect(factory).toBe(createDashedPortRowBandMaterial);
    const dashed = factory?.() as ShaderMaterial;
    const solid = createPortRowBandMaterial() as ShaderMaterial;
    expect(dashed).toBeInstanceOf(ShaderMaterial);
    expect(dashed.fragmentShader).toContain("dashPeriod");
    expect(solid.fragmentShader).not.toContain("dashPeriod");
    dashed.dispose();
    solid.dispose();
  });

  it("draws the switch's port outlines behind the Reduced_Detail branch, from coverage (Req 3.3, 3.11, 9.9)", () => {
    const features = [SWITCH_PORT_OUTLINES];
    const face = createSwitchFaceMaterial({ features, variant: "" }) as ShaderMaterial;
    const band = createPortRowBandMaterial() as ShaderMaterial;
    // One rectangle of 16 × 2 outline cells, marked fine detail.
    expect(face.uniforms.rwFeatureCount?.value).toBe(1);
    expect((face.uniforms.rwFeatureCells?.value as number[] | undefined)?.slice(0, 4)).toEqual([
      16, 2, 1, 1,
    ]);
    expect(face.uniforms.rwReducedDetail).toBe(FACE_DETAIL_UNIFORMS.rwReducedDetail);
    for (const material of [face, band]) {
      expect(material.fragmentShader).toContain("fwidth");
      expect(material.fragmentShader).not.toMatch(/<\s*(lineWidth|outline|halfSize)\b/);
      expect(material.fragmentShader).not.toMatch(/fromEdge|box\s*</);
    }
    expect(band.transparent).toBe(true);
    face.dispose();
    band.dispose();
  });

  it("gives the port and interface markers their own shapes within the unit box (Req 10.4, 10.5)", () => {
    // The corners of each outline on the front face (z = 0.5), as "x,y" texts.
    const outlines: string[][] = [];
    for (const style of [PORT_MARKER_STYLE, INTERFACE_MARKER_STYLE]) {
      const geometry = NETWORK_THREE_PART.componentMarkers?.[style]?.();
      if (geometry === undefined) throw new Error(`no marker shape for ${style}`);
      const position = geometry.getAttribute("position") as BufferAttribute;
      const box = new Box3().setFromBufferAttribute(position);
      expect(box.min.toArray()).toEqual([-0.5, -0.5, -0.5]);
      expect(box.max.toArray()).toEqual([0.5, 0.5, 0.5]);
      const front = new Set<string>();
      for (let i = 0; i < position.count; i++) {
        if (position.getZ(i) === 0.5) front.add(`${position.getX(i)},${position.getY(i)}`);
      }
      outlines.push([...front].sort());
      geometry.dispose();
    }
    const [portOutline, interfaceOutline] = outlines;
    // Neither is the default box, whose front face has only the four corners of the square.
    expect(portOutline?.length).toBeGreaterThan(4);
    expect(interfaceOutline?.length).toBeGreaterThan(4);
    expect(portOutline).not.toEqual(interfaceOutline);
  });

  it("draws every network cue glyph from the shared cue-glyph table (Req 10.4, 10.5)", () => {
    const symbols = new Set([
      ...Object.values(LINK_STATE_SYMBOLS),
      ...Object.values(CONNECTION_STATE_SYMBOLS),
    ]);
    expect(new Set(Object.keys(NETWORK_CUE_GLYPHS))).toEqual(symbols);
    for (const symbol of symbols) {
      expect(NETWORK_CUE_GLYPHS[symbol]).toBe(CUE_GLYPHS[symbol]);
      // The one cue material of the Component layer compiles a branch for each symbol's index.
      expect(CUE_GLYPH_GLSL).toContain(`if (cue < ${CUE_SYMBOL_INDEX[symbol]}.5) return `);
    }
  });

  it("draws the cable line style with the Link layer's ribbon material (Req 10.6, 10.7)", () => {
    const { registry } = buildAppearanceRegistry([NETWORK_CLIENT_PART]);
    const resolved = resolveAppearance(
      {
        category: "link",
        kind: {
          name: "Network_Cable" as KindName,
          appearanceId: NETWORK_APPEARANCE_IDS.networkCable,
        },
      },
      registry,
    );
    expect(resolved.source).toBe("appearance");
    expect(linkStyle(resolved.source, false).style).toBe("ribbon");

    const parent = new Group();
    const layer = new LinkLayer({ parent, source: () => null });
    const mesh = layer.object.children.find((child) => child instanceof Mesh);
    expect(mesh).toBeInstanceOf(Mesh);
    const material = (mesh as Mesh).material;
    expect(material).toBeInstanceOf(ShaderMaterial);
    expect((material as ShaderMaterial).fragmentShader).toContain(LINK_PATTERN_GLSL);
    layer.dispose();
  });
});
