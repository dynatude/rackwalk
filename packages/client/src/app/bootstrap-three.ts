// The three.js renderer of the Rackwalk_Client (hall-view tasks.md, task 17.1; design choices 2 and
// 9): the `RendererFactory` that `main.ts` hands to `bootstrap`. It creates the Hall_Renderer on the
// canvas, which throws a `WebGL2UnavailableError` without WebGL 2 (Assumption 5), and its layers in
// drawing order: the static hall, the Equipment with the three.js parts of the client parts, the
// Components with the marker shapes of those parts (network-topology design choice 12), the Links,
// and the highlights. `HallSync` in `bootstrap.ts` keeps the layers on the store's displayed state;
// each layer reads the frame's state, geometry, and settings through the context.
import type { BufferGeometry } from "three";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { GENERIC_THREE_PART } from "../extensions/generic/three-appearances.js";
import { NETWORK_THREE_PART } from "../extensions/network/three-appearances.js";
import { ComponentLayer, type HallDrawSource } from "../renderer/component-layer.js";
import { EquipmentLayer, type ThreeAppearancePart } from "../renderer/equipment-layer.js";
import { atlasTextMeasure } from "../renderer/glyph-layout.js";
import { HallRenderer } from "../renderer/hall-renderer.js";
import { HighlightLayer, storeHighlightSource } from "../renderer/highlight-layer.js";
import { LinkLayer } from "../renderer/link-layer.js";
import { StaticHallLayer } from "../renderer/static-hall.js";
import type { HallRendererHandle, RendererContext, RendererFactory } from "./bootstrap.js";

/** The three.js parts of the registered client parts, in the order of their registration. */
const THREE_PARTS: readonly ThreeAppearancePart[] = [
  COMPUTE_THREE_PART,
  GENERIC_THREE_PART,
  NETWORK_THREE_PART,
];

/** The marker shape of a Component marker style from the first part that gives one. */
function componentMarkerGeometry(markerStyle: string): BufferGeometry | undefined {
  const create = THREE_PARTS.find((part) => part.componentMarkers?.[markerStyle])
    ?.componentMarkers?.[markerStyle];
  return create?.();
}

/** The Hall_Renderer and its layers; see the file header. */
export const createThreeRenderer: RendererFactory = (
  context: RendererContext,
): HallRendererHandle => {
  const { store, registry } = context;
  const renderer = new HallRenderer({
    canvas: context.canvas,
    pose: context.pose,
    hallBounds: () => context.geometry()?.bounds ?? null,
    onLowFrameRate: context.onLowFrameRate,
    reducedDetail: context.settings.get().reducedDetailMode,
  });

  const drawSource = (): HallDrawSource | null => {
    const state = store.displayed.peek();
    const geometry = context.geometry();
    if (state === null || geometry === null || geometry.dataHallId !== state.dataHallId) {
      return null;
    }
    return { state, geometry, settings: context.renderSettings(), registry };
  };

  const staticHall = new StaticHallLayer({
    scene: renderer.scene,
    glyphs: renderer.glyphs,
    reducedMotion: context.reducedMotion,
  });
  const equipment = new EquipmentLayer({
    scene: renderer.scene,
    glyphs: renderer.glyphs,
    registry,
    threeParts: THREE_PARTS,
    reducedMotion: context.reducedMotion,
    cullSettings: context.renderSettings,
  });
  const components = new ComponentLayer({
    parent: renderer.scene,
    glyphs: renderer.glyphs,
    source: drawSource,
    markerGeometry: componentMarkerGeometry,
  });
  const links = new LinkLayer({ parent: renderer.scene, source: drawSource });
  const highlights = new HighlightLayer({
    parent: renderer.scene,
    source: storeHighlightSource(
      store,
      context.geometry,
      () => context.renderSettings().effectiveDrawDistance,
    ),
  });
  for (const layer of [staticHall, equipment, components, links, highlights]) {
    renderer.addLayer(layer);
  }

  return {
    layers: { staticHall, equipment, components, links, highlights },
    setReducedDetail: (on) => renderer.setReducedDetail(on),
    start: () => renderer.start(),
    dispose: () => renderer.dispose(),
    textMeasure: atlasTextMeasure(renderer.glyphs.layout),
  };
};
