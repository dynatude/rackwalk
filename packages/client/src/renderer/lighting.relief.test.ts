// Unit tests of the Relief_Highlight (hall-polish tasks.md, task 60.3; design choice 41;
// Requirement 38, criteria 6 to 9; decisions item 104): it is strongest where the normal bisects
// the directions to the camera and to a Light_Fixture, so it moves with the camera; it is full to
// 3 m and none from 6 m; `rwLighting` at 0 (Base_Lighting, the Reduced_Detail_Mode) leaves it out;
// every Status_LED keeps 3:1 against its bezel window with the whole highlight added; and the face
// shader computes it from the shared `LIGHTING` block, in the same draw.
import { type DataArrayTexture, PerspectiveCamera } from "three";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { contrastRatio } from "../a11y/contrast.js";
import { HEALTH_COLOURS, HEALTH_COLOURS_HIGH_CONTRAST } from "../overlays/palette.js";
import { STATUS_LED_BEZEL_COLOUR } from "../render-model/equipment-instances.js";
import { fromLinearRgb, toLinearRgb } from "../render-model/shading.js";
import { createFacePaintMaterial } from "./face-material.js";
import type { FacePaint } from "./face-paint.js";
import {
  LIGHTING,
  nearestFixtureLines,
  RELIEF_FIXTURE_COUNT,
  RELIEF_GAIN,
  reliefFade,
  reliefHighlight,
  setLightField,
  updateLightingView,
} from "./lighting.js";

const OUT = { x: 0, y: 0, z: 1 };

afterEach(() => {
  setLightField(null);
});

describe("reliefFade", () => {
  it("is full to 3 m, linear between, and none from 6 m", () => {
    expect(reliefFade(0)).toBe(1);
    expect(reliefFade(3)).toBe(1);
    expect(reliefFade(4.5)).toBeCloseTo(0.5, 12);
    expect(reliefFade(6)).toBe(0);
    expect(reliefFade(20)).toBe(0);
  });
});

describe("reliefHighlight", () => {
  it("is strongest where the normal bisects the directions to the camera and the light", () => {
    const toCamera = { x: 1, y: 0, z: 1 };
    const toLight = { x: -1, y: 0, z: 1 };
    const bisecting = reliefHighlight(OUT, toCamera, toLight, 1, 1);
    expect(bisecting).toBeCloseTo(RELIEF_GAIN, 12);
    const tilted = reliefHighlight({ x: 0.3, y: 0, z: 1 }, toCamera, toLight, 1, 1);
    expect(tilted).toBeLessThan(bisecting);
  });

  it("moves as the camera moves", () => {
    const edge = { x: 0, y: 0.6, z: 0.8 };
    const toLight = { x: 0, y: 1, z: 0.2 };
    const low = reliefHighlight(edge, { x: 0, y: -0.2, z: 1 }, toLight, 1, 1);
    const high = reliefHighlight(edge, { x: 0, y: 0.6, z: 1 }, toLight, 1, 1);
    expect(high).not.toBeCloseTo(low, 6);
  });

  it("scales with the edge strength and is none on flat face", () => {
    const v = { x: 0, y: 0, z: 1 };
    expect(reliefHighlight(OUT, v, v, 0, 1)).toBe(0);
    expect(reliefHighlight(OUT, v, v, 0.5, 1)).toBeCloseTo(RELIEF_GAIN / 2, 12);
  });

  it("fades with the distance to the camera", () => {
    const v = { x: 0, y: 0, z: 1 };
    expect(reliefHighlight(OUT, v, v, 1, 4.5)).toBeCloseTo(RELIEF_GAIN / 2, 12);
    expect(reliefHighlight(OUT, v, v, 1, 6)).toBe(0);
  });

  it("is left out while rwLighting is 0", () => {
    const v = { x: 0, y: 0, z: 1 };
    expect(reliefHighlight(OUT, v, v, 1, 1, 0)).toBe(0);
  });
});

describe("the Status_LED with the Relief_Highlight", () => {
  it("keeps 3:1 against its bezel window with the whole highlight added", () => {
    const bezel = toLinearRgb(STATUS_LED_BEZEL_COLOUR);
    const lit = fromLinearRgb({
      r: bezel.r + RELIEF_GAIN,
      g: bezel.g + RELIEF_GAIN,
      b: bezel.b + RELIEF_GAIN,
    });
    for (const led of [
      ...Object.values(HEALTH_COLOURS),
      ...Object.values(HEALTH_COLOURS_HIGH_CONTRAST),
    ]) {
      expect(contrastRatio(led, lit), led).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("the Light_Fixtures of the Relief_Highlight", () => {
  it("takes the lines nearest the camera, nearest first", () => {
    const lines = [0, 5, 2, 9].map((z) => ({ ax: 0, az: z, bx: 10, bz: z }));
    const nearest = nearestFixtureLines(lines, 5, 1.5, 2);
    expect(nearest.map((l) => l.az)).toEqual([2, 0]);
  });

  it("writes the nearest Light_Fixtures of the open Data_Hall each frame, and none without one", () => {
    const { geometry } = fixedHall([
      { id: "row-1", racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [] }] },
    ]);
    const fixtures = geometry.decoration.lightFixtures;
    expect(fixtures.length).toBeGreaterThan(0);
    setLightField(geometry);
    const camera = new PerspectiveCamera(60, 16 / 9, 0.05, 500);
    const first = fixtures[0];
    if (first === undefined) throw new Error("no fixture");
    camera.position.set(first.from.x, 1.6, first.from.z);
    updateLightingView(camera, 320, 180);
    const u = LIGHTING.uniforms;
    expect(u.rwReliefFixtureCount.value).toBe(Math.min(fixtures.length, RELIEF_FIXTURE_COUNT));
    const written = u.rwReliefFixtures.value[0];
    // The nearest line is at distance 0 from the camera's floor point.
    const nearest = nearestFixtureLines(
      fixtures.map(({ from, to }) => ({ ax: from.x, az: from.z, bx: to.x, bz: to.z })),
      first.from.x,
      first.from.z,
      1,
    )[0];
    expect([written?.x, written?.y, written?.z, written?.w]).toEqual([
      nearest?.ax,
      nearest?.az,
      nearest?.bx,
      nearest?.bz,
    ]);
    setLightField(null);
    updateLightingView(camera, 320, 180);
    expect(u.rwReliefFixtureCount.value).toBe(0);
  });
});

describe("the face shader", () => {
  it("adds the Relief_Highlight from the normal layer and the shared LIGHTING block", () => {
    const paint = {
      texture: {} as DataArrayTexture,
      reducedTones: new Float32Array(16),
      layerCount: 4,
    } as unknown as FacePaint;
    const material = createFacePaintMaterial(paint);
    expect(material.fragmentShader).toContain("rwRelief(vWorld, normal, relief.a)");
    expect(material.fragmentShader).toContain("layer + 1");
    // The same uniform objects, so the Reduced_Detail_Mode's write of rwLighting reaches it.
    expect(material.uniforms.rwLighting).toBe(LIGHTING.uniforms.rwLighting);
    expect(material.uniforms.rwReliefFixtures).toBe(LIGHTING.uniforms.rwReliefFixtures);
    expect(material.uniforms.rwReliefFixtureCount).toBe(LIGHTING.uniforms.rwReliefFixtureCount);
    material.dispose();
  });
});
