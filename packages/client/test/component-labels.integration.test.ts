// HallSync with the real EquipmentLayer and ComponentLayer on a three.js Scene, for the fixed
// VM_Server and Host_Server label cases (tasks.md of bugfix component-labels-and-marker-overlap,
// task 6.9; Requirements 2.1 and 3.2): the Component layer's text mesh holds the glyphs of every
// Component label, its material has polygon offset 3, the face text material has none, and a new
// declarations value re-places the geometry with the new face furniture table.
import { signal } from "@preact/signals";
import type { ExtensionDeclarationPublic } from "@rackwalk/contract";
import { DataTexture, InstancedMesh, type Object3D, RedFormat, Scene, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";
import type { HallEvent, HallEventListener } from "../src/app/store.js";
import { COMPUTE_CLIENT_PART } from "../src/extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../src/extensions/compute/three-appearances.js";
import { NETWORK_CLIENT_PART } from "../src/extensions/network/appearances.js";
import { NETWORK_THREE_PART } from "../src/extensions/network/three-appearances.js";
import { componentFace } from "../src/geometry/component-position.js";
import { headingOf } from "../src/geometry/vec.js";
import { buildAppearanceRegistry } from "../src/render-model/appearances.js";
import { componentInstance } from "../src/render-model/component-instances.js";
import type { RenderSettings } from "../src/render-model/draw-set.js";
import { faceFurnitureTable } from "../src/render-model/face-furniture.js";
import { COMPONENT_LABEL_POLYGON_OFFSET, ComponentLayer } from "../src/renderer/component-layer.js";
import { EquipmentLayer } from "../src/renderer/equipment-layer.js";
import type { GlyphAtlas } from "../src/renderer/glyph-atlas.js";
import { atlasTextMeasure, labelInstances } from "../src/renderer/glyph-layout.js";
import { HallSync } from "../src/renderer/hall-renderer.js";
import { fromLayoutAndState } from "../src/state/displayed-state.js";
import { COMPUTE_PUBLIC_DECLARATION } from "./support/arb/declarations.js";
import { cameraAt } from "./support/arb/geometry.js";
import { fixedHallResponse, LABEL_CASE_DECLARATION, labelCases } from "./support/fixed-hall.js";
import { fixedAtlasLayout } from "./support/glyph-atlas.js";

/** The text materials (those that sample the glyph atlas) of the object's instanced meshes. */
function textMeshes(root: Object3D): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  root.traverse((object) => {
    if (object instanceof InstancedMesh && object.material instanceof ShaderMaterial) {
      if ("atlas" in object.material.uniforms) out.push(object);
    }
  });
  return out;
}

const cases = labelCases().filter((c) => /^(VM|Host)_Server/.test(c.name));

describe("HallSync with the Equipment and Component layers", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, labelCase) => {
    const atlasLayout = fixedAtlasLayout();
    const texture = new DataTexture(
      new Uint8Array(atlasLayout.width * atlasLayout.height),
      atlasLayout.width,
      atlasLayout.height,
      RedFormat,
    );
    const glyphs: GlyphAtlas = {
      layout: atlasLayout,
      texture,
      edge: 0.75,
      dispose: () => texture.dispose(),
    };
    const measure = atlasTextMeasure(atlasLayout);
    const { registry } = buildAppearanceRegistry([COMPUTE_CLIENT_PART, NETWORK_CLIENT_PART]);
    const declarations = signal<readonly ExtensionDeclarationPublic[]>([
      COMPUTE_PUBLIC_DECLARATION,
      LABEL_CASE_DECLARATION,
    ]);
    const state = fromLayoutAndState(
      fixedHallResponse(labelCase.rows, { components: labelCase.components }),
    );
    const settings = (): RenderSettings => ({
      effectiveDrawDistance: 10,
      layersOn: new Set([LABEL_CASE_DECLARATION.name]),
      reducedDetail: false,
      declarations: declarations.peek(),
    });

    const scene = new Scene();
    const equipment = new EquipmentLayer({
      scene,
      glyphs,
      registry,
      threeParts: [COMPUTE_THREE_PART, NETWORK_THREE_PART],
      reducedMotion: () => false,
    });
    let sync: HallSync | undefined;
    const components = new ComponentLayer({
      parent: scene,
      glyphs,
      source: () => {
        const geometry = sync?.geometry ?? null;
        return geometry === null ? null : { state, geometry, settings: settings(), registry };
      },
    });
    const idle = { setHall: () => undefined, rebuild: () => [] };
    const listeners = new Set<HallEventListener>();
    sync = new HallSync({
      store: {
        onHallEvent: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        declarations,
      },
      layers: { staticHall: idle, equipment, components, links: idle, highlights: idle },
      faceFurniture: (d) => faceFurnitureTable(d, registry, measure),
    });
    const event: HallEvent = { kind: "loaded", state };
    for (const listener of listeners) listener(event);

    const first = sync.geometry;
    expect(first?.options.faceFurniture).toBe(
      faceFurnitureTable(declarations.peek(), registry, measure),
    );

    // A camera 1.5 m in front of the face that holds the Components, facing it.
    const firstKey = labelCase.components[0]?.key;
    const placed =
      first === null || firstKey === undefined ? undefined : componentFace(first, state, firstKey);
    expect(placed).toBeDefined();
    if (first === null || placed === undefined) return;
    const { center, normal } = placed.face;
    const camera = cameraAt(
      { x: center.x + 1.5 * normal.x, y: center.y, z: center.z + 1.5 * normal.z },
      headingOf({ x: -normal.x, y: 0, z: -normal.z }),
    );
    const frame = { camera, time: 0, delta: 16, reducedDetail: false };
    equipment.update(frame);
    components.update(frame);

    // The text mesh holds the glyphs of every Component label, with polygon offset 3.
    const context = { declarations: declarations.peek(), registry };
    let glyphCount = 0;
    for (const component of labelCase.components) {
      const label = componentInstance(state, first, component.key, context)?.label;
      expect(label).toBeDefined();
      if (label !== undefined) glyphCount += labelInstances(atlasLayout, [label]).count;
    }
    expect(glyphCount).toBeGreaterThan(0);
    const [componentText] = textMeshes(components.object);
    expect(textMeshes(components.object)).toHaveLength(1);
    expect(componentText?.count).toBe(glyphCount);
    const material = componentText?.material as ShaderMaterial;
    expect(COMPONENT_LABEL_POLYGON_OFFSET).toBe(3);
    expect(material.polygonOffset).toBe(true);
    expect(material.polygonOffsetFactor).toBe(-3);
    expect(material.polygonOffsetUnits).toBe(-3);

    // The face text of the Equipment has no polygon offset.
    const faceText = textMeshes(equipment.object);
    expect(faceText.length).toBeGreaterThan(0);
    for (const mesh of faceText) {
      expect((mesh.material as ShaderMaterial).polygonOffset).toBe(false);
    }

    // A new declarations value re-places the geometry with that value's table.
    const next = [COMPUTE_PUBLIC_DECLARATION, LABEL_CASE_DECLARATION];
    declarations.value = next;
    const second = sync.geometry;
    expect(second).not.toBe(first);
    expect(second?.options.faceFurniture).toBe(faceFurnitureTable(next, registry, measure));
    expect(second?.options.faceFurniture).not.toBe(first.options.faceFurniture);

    sync.dispose();
    components.dispose();
    equipment.dispose();
    glyphs.dispose();
  });
});
