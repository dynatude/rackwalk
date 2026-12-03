// The three.js renderer of the Rackwalk_Client (hall-view tasks.md, task 17.1; design choices 2 and
// 9): the `RendererFactory` that `main.ts` hands to `bootstrap`. It creates the Hall_Renderer on the
// canvas, which throws a `WebGL2UnavailableError` without WebGL 2 (Assumption 5), and its layers in
// drawing order: the static hall, the Equipment with the three.js parts of the client parts, the
// Components with the marker shapes of those parts (network-topology design choice 12), the Links,
// and the highlights. `HallSync` in `bootstrap.ts` keeps the layers on the store's displayed state;
// each layer reads the frame's state, geometry, and settings through the context. `main.ts` awaits
// `loadThreeRenderer`, which loads the bundled font before any glyph atlas is built (hall-polish
// tasks.md, task 12.1).
import type { BufferGeometry } from "three";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { GENERIC_THREE_PART } from "../extensions/generic/three-appearances.js";
import { NETWORK_THREE_PART } from "../extensions/network/three-appearances.js";
import { BlockMarkLayer } from "../renderer/block-mark-layer.js";
import { ComponentLayer, type HallDrawSource } from "../renderer/component-layer.js";
import { DecorationLayer } from "../renderer/decoration-layer.js";
import { EquipmentLayer, type ThreeAppearancePart } from "../renderer/equipment-layer.js";
import { FloorGuideLayer } from "../renderer/floor-guide-layer.js";
import { type FontFaceLike, type FontLoadEnv, loadBundledFonts } from "../renderer/fonts.js";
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

/**
 * Loads the bundled font and then gives the renderer factory whose glyph atlas uses it, or the
 * fallback stack where a weight failed to load (hall-polish design choice 10; Error Handling).
 * Never rejects, so the hall opens either way.
 */
export async function loadThreeRenderer<F extends FontFaceLike>(
  env: FontLoadEnv<F>,
): Promise<RendererFactory> {
  return threeRenderer(await loadBundledFonts(env));
}

/** The Hall_Renderer and its layers, with the glyph atlas in `fontFamily`; see the file header. */
export function threeRenderer(fontFamily: string): RendererFactory {
  return (context) => createThreeRenderer(context, fontFamily);
}

function createThreeRenderer(context: RendererContext, fontFamily: string): HallRendererHandle {
  const { store, registry } = context;
  const renderer = new HallRenderer({
    canvas: context.canvas,
    pose: context.pose,
    hallBounds: () => context.geometry()?.bounds ?? null,
    fovY: context.fovY,
    onLowFrameRate: context.onLowFrameRate,
    reducedDetail: context.settings.get().reducedDetailMode,
    fontFamily,
  });

  // The Dimmed_Items of the Filter (hall-polish task 20.6), which each layer reads every frame.
  const dimming = () => store.dimming.peek();
  // Whether the Activity_Values are stale (hall-polish task 32.6), which each layer reads every frame.
  const activityStale = () => store.activityStale.peek();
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
    glyphs: renderer.atlases,
    reducedMotion: context.reducedMotion,
    registry,
    declarations: () => store.declarations.peek(),
    renderSettings: context.renderSettings,
    dimming,
    // The Rack tops take their block's `rackTop` tone in the Overhead_View (hall-polish task 42.2).
    overheadView: () => context.overheadView?.() === true,
  });
  const decoration = new DecorationLayer({
    scene: renderer.scene,
    glyphs: renderer.atlases,
    renderSettings: context.renderSettings,
    overheadView: () => context.overheadView?.() === true,
    // The door opens during the Arrival_Transition (hall-polish Req 10.6, task 21.3).
    doorOpen: () => context.doorOpen?.() ?? 0,
  });
  // The block outlines and floor names (hall-polish task 41.5).
  const blockMarks = new BlockMarkLayer({
    scene: renderer.scene,
    glyphs: renderer.atlases,
    markDirty: () => renderer.markDirty(),
    // The Rack-top texts are drawn only in the Overhead_View (hall-polish task 42.3).
    overheadView: () => context.overheadView?.() === true,
  });
  const equipment = new EquipmentLayer({
    scene: renderer.scene,
    glyphs: renderer.glyphs,
    registry,
    threeParts: THREE_PARTS,
    reducedMotion: context.reducedMotion,
    cullSettings: context.renderSettings,
    dimming,
    activityStale,
  });
  const components = new ComponentLayer({
    parent: renderer.scene,
    glyphs: renderer.glyphs,
    source: drawSource,
    markerGeometry: componentMarkerGeometry,
    dimming,
    activityStale,
  });
  const highlightSource = storeHighlightSource(
    store,
    context.geometry,
    () => context.renderSettings().effectiveDrawDistance,
    context.outlines,
    { reducedMotion: context.reducedMotion, cullSettings: context.renderSettings },
  );
  // In the Overhead_View the Links outside the highlights are dimmed (hall-polish task 43.3).
  const links = new LinkLayer({
    parent: renderer.scene,
    source: drawSource,
    dimming,
    overheadView: () => context.overheadView?.() === true,
    highlights: highlightSource,
    markDirty: () => renderer.markDirty(),
  });
  // The Floor_Guide to the Selected_Item (hall-polish task 20.3). Its inputs, the camera pose, the
  // selection, and the hall, each mark the frame dirty in `bootstrap.ts` (task 16.4).
  const floorGuide = new FloorGuideLayer({
    scene: renderer.scene,
    source: () => {
      const frame = drawSource();
      return frame === null
        ? null
        : { state: frame.state, geometry: frame.geometry, selection: store.selection.peek() };
    },
  });
  const highlights = new HighlightLayer({
    parent: renderer.scene,
    source: highlightSource,
    // The Change_Pulse is an animation of the on-demand frame loop (hall-polish task 16.4).
    onPulse: (running) => renderer.setAnimating("change-pulse", running),
  });
  for (const layer of [
    staticHall,
    decoration,
    blockMarks,
    equipment,
    components,
    links,
    floorGuide,
    highlights,
  ]) {
    renderer.addLayer(layer);
  }

  return {
    layers: { staticHall, decoration, blockMarks, equipment, components, links, highlights },
    setReducedDetail: (on) => renderer.setReducedDetail(on),
    markDirty: () => renderer.markDirty(),
    setAnimating: (animation, on) => renderer.setAnimating(animation, on),
    start: () => renderer.start(),
    drawCalls: () => renderer.drawCalls,
    animating: (animation) => renderer.animating(animation),
    captureFrame: () => renderer.captureFrame(),
    dispose: () => renderer.dispose(),
    textMeasure: atlasTextMeasure(renderer.glyphs.layout),
  };
}
