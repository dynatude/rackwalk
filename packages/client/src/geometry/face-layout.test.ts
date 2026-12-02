// Unit tests of the shared face layout (bugfix component-labels-and-marker-overlap, design.md,
// Unit Tests). The constants are recomputed for the 0.480 m Equipment face between the Rack posts
// (hall-polish, decisions item 16); the bugfix measured them on the former 0.6 m face.
import type { KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  BOUND_TEXT_MEASURE,
  COMPONENT_CLEARANCE,
  DEFAULT_FACE_FURNITURE,
  type FaceFurniture,
  faceLayout,
  furniturePositions,
  type TextMeasure,
} from "./face-layout.js";
import { RACK_FRAME } from "./place-hall.js";

const W = RACK_FRAME.equipmentWidth;
const H = 0.0889; // a 2U face, tall enough for the marker text's full 30 mm em
const SIZE = { width: W, height: H };
const kind = (name: string) => name as KindName;

describe("furniturePositions", () => {
  it("gives the positions on a 0.480 m face", () => {
    const p = furniturePositions(W, H);
    expect(p.size).toBe(0.02);
    expect(p.ledU - p.size / 2).toBeCloseTo(-0.228, 12);
    expect(p.ledU + p.size / 2).toBeCloseTo(-0.208, 12);
    expect(p.iconU - p.size / 2).toBeCloseTo(-0.202, 12);
    expect(p.iconU + p.size / 2).toBeCloseTo(-0.182, 12);
    expect(p.bandU - 0.04).toBeCloseTo(-0.176, 12);
    expect(p.bandU + 0.04).toBeCloseTo(-0.096, 12);
    expect(p.markerTextU).toBeCloseTo(-0.09, 12);
    expect(p.powerU - p.size / 2).toBeCloseTo(0.208, 12);
    expect(p.powerU + p.size / 2).toBeCloseTo(0.228, 12);
    expect(p.labelU).toBeCloseTo(0.096, 12);
    expect(p.textHeight(0.03)).toBe(0.03);
  });
});

describe("faceLayout with DEFAULT_FACE_FURNITURE", () => {
  const area = (k: string, face: "front" | "rear") =>
    faceLayout(SIZE, DEFAULT_FACE_FURNITURE.of(kind(k), face), DEFAULT_FACE_FURNITURE.measure);

  it("reserves the VM_Marker on a VM_Server rear", () => {
    const layout = area("VM_Server", "rear");
    // Right of the bound extent of "VM" (−0.093 to −0.027 at 30 mm em) widened by the clearance,
    // to the right edge margin.
    expect(layout.area?.u0).toBeCloseTo(-0.021, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
    expect(layout.area?.v0).toBeCloseTo(-0.4 * H, 12);
    expect(layout.area?.v1).toBeCloseTo(0.4 * H, 12);
    expect(layout.labelOverlap).toBe(false);
  });

  it("also reserves the Power_Indicator and its '?' text on a VM_Server front", () => {
    const layout = area("VM_Server", "front");
    expect(layout.area?.u0).toBeCloseTo(-0.021, 12);
    // The quad (0.208 to 0.228) and the bound extent of "?" at 24 mm em (±0.0144 about 0.218),
    // widened by the clearance.
    expect(layout.area?.u1).toBeCloseTo(0.218 - 0.0144 - COMPONENT_CLEARANCE, 12);
  });

  it("reserves only the Status_LED and the icon on a Host_Server face", () => {
    for (const face of ["front", "rear"] as const) {
      const layout = area("Host_Server", face);
      expect(layout.area?.u0).toBeCloseTo(-0.176, 12);
      expect(layout.area?.u1).toBeCloseTo(0.228, 12);
    }
  });
});

describe("faceLayout with a face label", () => {
  const plain = (text: string): FaceFurniture => ({
    marker: undefined,
    power: false,
    label: { kind: "text", text },
  });

  it("takes the wider part of the free space beside a plain-unit label", () => {
    // "Switch_Equipment": 16 code points at 25 mm em, 0.405 m with the bound, centred at 0.096.
    const layout = faceLayout(SIZE, plain("Switch_Equipment"), BOUND_TEXT_MEASURE);
    expect(layout.area?.u0).toBeCloseTo(-0.176, 12);
    expect(layout.area?.u1).toBeCloseTo(0.096 - 0.2025 - COMPONENT_CLEARANCE, 12);
  });

  it("takes the right part when it is the wider one", () => {
    const leftHeavy: TextMeasure = {
      extent: () => ({ left: -0.25, right: 0.01 }),
      boundWidth: BOUND_TEXT_MEASURE.boundWidth,
    };
    const layout = faceLayout(SIZE, plain("x"), leftHeavy);
    expect(layout.area?.u0).toBeCloseTo(0.096 + 0.01 + COMPONENT_CLEARANCE, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
  });

  it("reserves a field label at the 16-code-point bound", () => {
    const layout = faceLayout(
      SIZE,
      { marker: undefined, power: false, label: { kind: "field" } },
      BOUND_TEXT_MEASURE,
    );
    expect(layout.area?.u1).toBeCloseTo(0.096 - 0.2025 - COMPONENT_CLEARANCE, 12);
  });

  it("falls back to ignoring the face label when no free interval remains", () => {
    const huge: TextMeasure = {
      extent: (text) => (text === "x" ? { left: -10, right: 10 } : { left: 0, right: 0 }),
      boundWidth: BOUND_TEXT_MEASURE.boundWidth,
    };
    const layout = faceLayout(SIZE, plain("x"), huge);
    expect(layout.labelOverlap).toBe(true);
    expect(layout.area?.u0).toBeCloseTo(-0.176, 12);
    expect(layout.area?.u1).toBeCloseTo(0.228, 12);
  });

  it("gives an empty area, not the whole face, when nothing is free even without the label", () => {
    // A shape feature across the whole face height and width, as on a face its features fill.
    const filled: FaceFurniture = {
      marker: undefined,
      power: false,
      label: { kind: "text", text: "x" },
      shapes: [{ u0: -0.5, u1: 0.5, v0: -0.5, v1: 0.5 }],
    };
    const layout = faceLayout(SIZE, filled, BOUND_TEXT_MEASURE);
    expect(layout.area).toBeUndefined();
    expect(layout.labelOverlap).toBe(false);
  });
});
