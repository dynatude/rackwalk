// @vitest-environment happy-dom
//
// Unit tests of the on-demand frame loop of the Hall_Renderer (hall-polish tasks.md, task 16.5;
// Requirement 21, criteria 1 to 5): an idle view draws nothing, a Critical blink draws 2 frames per
// second, a change set draws at the next refresh, a walk draws at every refresh, and an idle period
// followed by one frame does not offer the Reduced_Detail_Mode.
//
// `requestAnimationFrame` is faked, and each refresh is run by hand with its timestamp, which is the
// clock of the loop. As in `lighting.test.ts`, `WebGLRenderer` is replaced by a recorder of its
// draws and the glyph atlases by atlases without glyphs; the frame loop itself is the real code.
import { signal } from "@preact/signals";
import type { ExtensionDeclarationPublic } from "@rackwalk/contract";
import { DataTexture, type Object3D } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import type { HallEventListener } from "../app/store.js";
import { vec3 } from "../geometry/vec.js";
import { emptyChangeSet } from "../state/displayed-state.js";
import type { GlyphAtlas, GlyphAtlases } from "./glyph-atlas.js";
import { HallRenderer, HallSync, type RenderLayer } from "./hall-renderer.js";

const recorded = vi.hoisted(() => ({ renderers: [] as { renders: Object3D[] }[] }));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class RecordingWebGLRenderer {
    shadowMap = { enabled: false, autoUpdate: true, type: actual.PCFShadowMap };
    outputColorSpace = "";
    renders: Object3D[] = [];
    /** three.js's per-render counters, which the Hall_Renderer reads for its draw calls. */
    info = { render: { calls: 0 } };
    constructor() {
      recorded.renderers.push(this);
    }
    setPixelRatio(): void {}
    setSize(): void {}
    setRenderTarget(): void {}
    render(scene: Object3D): void {
      this.renders.push(scene);
    }
    dispose(): void {}
  }
  return { ...actual, WebGLRenderer: RecordingWebGLRenderer };
});

function emptyAtlas(): GlyphAtlas {
  const texture = new DataTexture(new Uint8Array(1), 1, 1);
  return {
    layout: { fontSize: 32, width: 1, height: 1, glyphs: new Map() },
    texture,
    edge: 0.75,
    dispose: () => texture.dispose(),
  };
}

vi.mock("./glyph-atlas.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./glyph-atlas.js")>();
  return {
    ...actual,
    buildGlyphAtlases: (): GlyphAtlases => ({
      medium: emptyAtlas(),
      bold: emptyAtlas(),
      mono: emptyAtlas(),
    }),
  };
});

/** The refresh period of the fake display, in milliseconds (100 Hz, so timestamps are integers). */
const STEP = 10;

function setup() {
  let pending: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    pending = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    pending = null;
  });
  const canvas = {
    getContext: () => ({}),
    clientWidth: 320,
    clientHeight: 180,
  } as unknown as HTMLCanvasElement;
  const onLowFrameRate = vi.fn();
  const renderer = new HallRenderer({
    canvas,
    pose: () => ({ position: vec3(1.5, 1.6, 0.2), heading: 0, pitch: 0 }),
    hallBounds: () => null,
    onLowFrameRate,
  });
  const recorder = recorded.renderers.at(-1) as { renders: Object3D[] };
  let now = 0;
  /** Runs the refreshes up to `until`, one every `STEP`; returns the frames drawn in them. */
  const runUntil = (until: number): number => {
    const before = recorder.renders.filter((s) => s === renderer.scene).length;
    while (now < until) {
      now += STEP;
      const cb = pending;
      pending = null;
      cb?.(now);
    }
    return recorder.renders.filter((s) => s === renderer.scene).length - before;
  };
  renderer.start();
  // The first refresh draws the frame that the start asks for.
  expect(runUntil(STEP)).toBe(1);
  return { renderer, runUntil, onLowFrameRate, time: () => now };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the on-demand frame loop of the Hall_Renderer (Requirement 21)", () => {
  it("draws nothing while the view is idle", () => {
    const { renderer, runUntil } = setup();
    renderer.addLayer({ update: () => {}, dispose: () => {} });
    expect(runUntil(2 * STEP)).toBe(1);
    expect(runUntil(5_000)).toBe(0);
    renderer.dispose();
  });

  it("draws 2 frames per second for a blinking Critical indicator", () => {
    const { renderer, runUntil } = setup();
    const layer: RenderLayer = { update: () => {}, dispose: () => {}, blinking: () => true };
    renderer.addLayer(layer);
    // The frame that the new layer asks for shows the blink; the clock time is then 10 ms.
    expect(runUntil(2 * STEP)).toBe(1);
    // The blink phase changes at every half second: 500, 1000, ..., 3000 ms of clock time.
    expect(runUntil(3_010)).toBe(6);
    expect(runUntil(5_010)).toBe(4);
    renderer.dispose();
  });

  it("draws a change set at the next refresh, through HallSync", () => {
    const { renderer, runUntil } = setup();
    const listeners = new Set<HallEventListener>();
    const noop = () => {};
    const sync = new HallSync({
      store: {
        onHallEvent: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        declarations: signal<readonly ExtensionDeclarationPublic[]>([]),
      },
      layers: {
        staticHall: { setHall: noop, rebuild: noop },
        equipment: { setHall: noop, rebuild: () => [] },
        components: { rebuild: noop },
        links: { rebuild: noop },
        highlights: { rebuild: noop },
      },
      onApplied: () => renderer.markDirty(),
    });
    const { state } = fixedHall([
      { id: "row-1", racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [] }] },
    ]);
    for (const listener of listeners) listener({ kind: "loaded", state });
    expect(runUntil(2 * STEP)).toBe(1);
    expect(runUntil(1_000)).toBe(0);

    for (const listener of listeners) {
      listener({ kind: "changed", state, changes: emptyChangeSet() });
    }
    expect(runUntil(1_000 + STEP)).toBe(1);
    expect(runUntil(2_000)).toBe(0);
    sync.dispose();
    renderer.dispose();
  });

  it("draws at every refresh while the camera walks, and the last pose once it stops", () => {
    const { renderer, runUntil } = setup();
    renderer.setAnimating("camera-move", true);
    expect(runUntil(1_000 + STEP)).toBe(100);
    renderer.setAnimating("camera-move", false);
    expect(runUntil(1_000 + 2 * STEP)).toBe(1);
    expect(runUntil(2_000)).toBe(0);
    renderer.dispose();
  });

  it("does not offer the Reduced_Detail_Mode after 10 idle seconds and one frame", () => {
    const { renderer, runUntil, onLowFrameRate, time } = setup();
    expect(runUntil(10_000 + STEP)).toBe(0);
    renderer.markDirty();
    expect(runUntil(time() + STEP)).toBe(1);
    expect(runUntil(time() + 1_000)).toBe(0);
    expect(onLowFrameRate).not.toHaveBeenCalled();
    renderer.dispose();
  });
});
